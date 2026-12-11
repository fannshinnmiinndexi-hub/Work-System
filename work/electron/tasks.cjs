'use strict';
// The task list's window, clock and runs (task-manager/DESIGN.md "The window", "When an item's time
// comes"). The list itself is the .dreaming folder's (taskman, through `bin/tasktool.py --pipe`): every
// change goes there, and its log says who made it. Work keeps the clock: what is due fires while Work
// runs; nothing fires while it's closed, and what was missed shows once, as one note. An item an agent
// owes starts as a Work Chat conversation in its folder (or the folder holding the .dreaming), with its
// first message and the permissions she gave it; Check starts one that looks into an item.
//
// Which list: WORK_TASKS_DREAMING (and WORK_TASKS_PYTHON) for previews and tests, which never use a
// real one; the installed Work, the memory set up on this account (Dreaming's setup) and its Python.
const { BrowserWindow, ipcMain, screen, globalShortcut, dialog, powerMonitor } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const TICK_MS = 20000;
const SIZE = { width: 360, height: 560 };
const BUBBLE = 52; // the window folded to a round icon (her ask: "-" to collapse it, taking little space)
// An item's sound: Work's chime, or an audio file of hers (taskman checks.py AUDIO_TYPES).
const AUDIO = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm)$/i;
const soundUrl = (sound) => (typeof sound === 'string' && AUDIO.test(sound) && fs.existsSync(sound) ? pathToFileURL(sound).href : null);
// Shows or hides the window from anywhere. Not Alt+H: her habit app, which this list replaces, holds it
// while both run (and Office's ribbon uses it). If another app holds this one too, the window can't be
// hidden (no way back) and opens with Work.
const SHORTCUT = 'Ctrl+Alt+T';
let shortcutOn = false;
const PERMISSIONS = new Set(['ask', 'acceptEdits', 'auto', 'bypass']);
const pad = (n) => String(n).padStart(2, '0');
// Local time, to the minute, as the list's times are written ("2026-12-11T17:00").
const localMinute = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const localSecond = (d = new Date()) => localMinute(d) + ':' + pad(d.getSeconds());

// The list to use, or { error } saying why there's none.
function findList({ isolated, packaged, memorySetup }) {
  const env = process.env.WORK_TASKS_DREAMING;
  let dreaming = env ? path.resolve(env) : '', python = process.env.WORK_TASKS_PYTHON || '';
  if (!dreaming) {
    if (isolated || !packaged) return { error: 'No task list: this Work runs on test data.' };
    dreaming = memorySetup.findMemories()[0] || '';
    python = memorySetup.parts().python;
    if (!dreaming) return { error: 'No memory is set up on this account yet: the task list lives beside it (Dreaming).' };
  }
  if (!fs.existsSync(path.join(dreaming, 'bin', 'tasktool.py'))) {
    return { error: 'This memory has no task list yet: update it from Dreaming (its setup brings the task list).', dreaming };
  }
  if (!python || !fs.existsSync(python)) return { error: 'No Python for the task list.', dreaming };
  return { dreaming, python };
}

// One `tasktool --pipe`, started when first needed and again if it ends.
function createPipe({ dreaming, python }) {
  let child = null, buf = '', next = 1;
  const waiting = new Map();
  function start() {
    child = spawn(python, ['-X', 'utf8', path.join(dreaming, 'bin', 'tasktool.py'), '--pipe', '--dreaming', dreaming],
      { cwd: dreaming, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        const w = waiting.get(msg.id);
        if (!w) continue;
        waiting.delete(msg.id);
        if ('error' in msg) w.reject(Object.assign(new Error(msg.error), { status: msg.status }));
        else w.resolve(msg.result);
      }
    });
    child.stderr.on('data', () => {});
    const gone = () => {
      if (!child) return;
      child = null; buf = '';
      for (const w of waiting.values()) w.reject(new Error('The task list stopped.'));
      waiting.clear();
    };
    child.on('exit', gone);
    child.on('error', gone);
  }
  return {
    call(name, args = {}) {
      if (!child) start();
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { if (waiting.delete(id)) reject(new Error('The task list didn’t answer.')); }, 20000);
        waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
        child.stdin.write(JSON.stringify({ id, call: name, args }) + '\n');
      });
    },
    stop() { if (child) { child.stdin.end(); child.kill(); child = null; } },
  };
}

function createTasks({ state, appearance, isolated, packaged, memorySetup, chatIn, openChat }) {
  const list = findList({ isolated, packaged, memorySetup });
  const pipe = list.error ? null : createPipe(list);
  let win = null, bubble = null, popup = null, popupLoaded = null, timer = null, watcher = null, closing = false, started = false;
  const pops = []; // pop-ups waiting their turn: { kind, item, at, lines }
  let showing = null;

  const call = (name, args) => (pipe ? pipe.call(name, args) : Promise.reject(new Error(list.error)));
  const saved = () => state.read().tasksWindow || {};
  const keep = (patch) => state.write({ tasksWindow: { ...saved(), ...patch } });
  const colours = () => { const c = appearance().colours.work; return { bg: c.bg, vars: c.vars, dark: appearance().theme === 'dark' }; };
  const send = (channel, value) => {
    for (const w of [win, bubble]) if (w && !w.isDestroyed()) w.webContents.send(channel, value);
  };

  // ---------- the window ----------
  function bounds() {
    const s = saved(), height = s.height || SIZE.height, width = s.width || SIZE.width;
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const r = { x: s.x, y: s.y, width, height };
      // On a screen still there: at least its title bar.
      if (screen.getAllDisplays().some((d) => { const a = d.workArea; return r.x + 40 < a.x + a.width && r.x + r.width - 40 > a.x && r.y >= a.y - 4 && r.y + 20 < a.y + a.height; })) return r;
    }
    const a = screen.getPrimaryDisplay().workArea;
    return { x: a.x + a.width - width - 24, y: a.y + 24, width, height };
  }
  function openWindow(show = true) {
    if (closing) return null;
    if (win && !win.isDestroyed()) { if (show && !win.isVisible()) win.showInactive(); return win; }
    const s = saved();
    win = new BrowserWindow({
      ...bounds(), minWidth: 280, minHeight: 200, frame: false, show: false, skipTaskbar: false, title: 'Tasks',
      alwaysOnTop: s.onTop !== false, resizable: true, maximizable: false, minimizable: true, fullscreenable: false,
      backgroundColor: colours().bg,
      webPreferences: { preload: path.join(__dirname, 'tasks-window-preload.cjs'), sandbox: true, contextIsolation: true },
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const keepBounds = () => { if (!win || win.isDestroyed() || win.isMinimized()) return; keep(win.getBounds()); };
    win.on('moved', keepBounds);
    win.on('resized', keepBounds);
    win.on('closed', () => { win = null; });
    win.loadFile(path.join(__dirname, 'tasks-window.html'));
    win.webContents.once('did-finish-load', () => { if (show && win && !closing) win.showInactive(); push(); });
    return win;
  }
  // ---------- folded to a round icon ----------
  const onScreen = (x, y, size) => screen.getAllDisplays().some((d) => { const a = d.workArea; return x >= a.x - 8 && y >= a.y - 8 && x + size <= a.x + a.width + 8 && y + size <= a.y + a.height + 8; });
  function bubbleAt() {
    const s = saved();
    if (Number.isFinite(s.bubbleX) && Number.isFinite(s.bubbleY) && onScreen(s.bubbleX, s.bubbleY, BUBBLE)) return { x: s.bubbleX, y: s.bubbleY };
    // At the window's top right corner, where its "-" was.
    const b = win && !win.isDestroyed() ? win.getBounds() : bounds();
    return { x: b.x + b.width - BUBBLE - 4, y: b.y + 4 };
  }
  function openBubble() {
    if (closing) return null;
    if (bubble && !bubble.isDestroyed()) return bubble;
    bubble = new BrowserWindow({
      ...bubbleAt(), width: BUBBLE, height: BUBBLE, frame: false, transparent: true, show: false, skipTaskbar: true, title: 'Tasks',
      alwaysOnTop: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, hasShadow: false,
      webPreferences: { preload: path.join(__dirname, 'tasks-window-preload.cjs'), sandbox: true, contextIsolation: true },
    });
    bubble.webContents.on('will-navigate', (e) => e.preventDefault());
    bubble.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    bubble.on('closed', () => { bubble = null; });
    bubble.loadFile(path.join(__dirname, 'task-bubble.html'));
    return bubble;
  }
  const folded = () => !!(bubble && !bubble.isDestroyed() && bubble.isVisible());
  function collapse() {
    const b = openBubble();
    if (!b) return windowState();
    const at = bubbleAt();
    b.setBounds({ ...at, width: BUBBLE, height: BUBBLE });
    const shown = () => { if (!closing && !b.isDestroyed()) b.showInactive(); };
    if (b.webContents.isLoading()) b.webContents.once('did-finish-load', () => { shown(); push(); }); else { shown(); push(); }
    if (win && !win.isDestroyed()) win.hide();
    keep({ open: true, collapsed: true, bubbleX: at.x, bubbleY: at.y });
    return windowState();
  }
  function expand(focus = true) {
    if (bubble && !bubble.isDestroyed()) bubble.hide();
    const w = openWindow(true);
    if (w && w.isMinimized()) w.restore();
    if (w && !w.webContents.isLoading()) { if (focus) { w.show(); w.focus(); } else w.showInactive(); }
    keep({ open: true, collapsed: false });
    return windowState();
  }
  function hideAll() {
    if (bubble && !bubble.isDestroyed()) bubble.hide();
    if (win && !win.isDestroyed()) win.hide();
    keep({ open: false });
    return windowState();
  }
  // What shows now: the window, the round icon, or nothing.
  function windowState() {
    if (folded()) return { showing: 'icon' };
    return { showing: win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? 'window' : 'hidden' };
  }
  function toggle() {
    if (folded()) { expand(true); return true; }
    if (!win || win.isDestroyed()) { openWindow(true); keep({ open: true, collapsed: false }); return true; }
    if (win.isVisible() && !win.isMinimized()) { win.hide(); keep({ open: false }); return false; }
    if (win.isMinimized()) win.restore();
    win.show(); win.focus(); keep({ open: true });
    return true;
  }

  // The list as the window shows it: the board, and why there's none.
  async function board() {
    if (!pipe) return { error: list.error };
    return { ...(await call('board', {})), folder: path.dirname(list.dreaming), dreaming: list.dreaming };
  }
  async function push() {
    if ((!win || win.isDestroyed()) && (!bubble || bubble.isDestroyed())) return;
    send('tasks:board', await board().catch((e) => ({ error: e.message })));
  }

  // ---------- pop-ups ----------
  function showPopup() {
    if (closing) return;
    const p = pops[0];
    if (!p) { if (popup && !popup.isDestroyed()) popup.hide(); showing = null; return; }
    if (!popup || popup.isDestroyed()) {
      popup = new BrowserWindow({ width: 360, height: 132, frame: false, show: false, alwaysOnTop: true, skipTaskbar: true, resizable: false,
        minimizable: false, maximizable: false, fullscreenable: false, backgroundColor: colours().bg,
        // Its chime plays with no click first (a reminder's sound).
        webPreferences: { preload: path.join(__dirname, 'tasks-window-preload.cjs'), sandbox: true, contextIsolation: true, autoplayPolicy: 'no-user-gesture-required' } });
      popup.webContents.on('will-navigate', (e) => e.preventDefault());
      popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      popup.on('closed', () => { popup = null; popupLoaded = null; showing = null; });
      popupLoaded = popup.loadFile(path.join(__dirname, 'task-popup.html'));
    }
    const w = popup;
    popupLoaded.then(() => {
      if (w.isDestroyed() || pops[0] !== p) return;
      showing = p;
      w.webContents.send('tasks:popup', { ...p, colours: colours(), soundUrl: soundUrl(p.item?.sound) });
      // It shows once the page has measured what it says (tasks:popup-fit); if it doesn't say, as it was.
      clearTimeout(fitLate);
      fitLate = setTimeout(() => place(w.getBounds().height), 800);
    }).catch(() => {});
  }
  let fitLate = null;
  // At the bottom right of the main screen, as tall as its text (within reason).
  function place(height) {
    clearTimeout(fitLate);
    const w = popup;
    if (!w || w.isDestroyed() || !showing) return;
    height = Math.max(72, Math.min(420, Math.round(height)));
    const a = screen.getPrimaryDisplay().workArea;
    w.setBounds({ x: a.x + a.width - 360 - 16, y: a.y + a.height - height - 16, width: 360, height });
    if (!w.isVisible()) w.showInactive();
  }
  function pop(p) {
    // The same reminder again while its last pop-up is still up: one is enough.
    if (p.item && pops.some((q) => q.item?.id === p.item.id && q.kind === p.kind)) return;
    if (pops.length >= 30) return;
    pops.push(p);
    if (pops.length === 1) showPopup();
  }
  function popped() { pops.shift(); showPopup(); }

  // ---------- runs and Check ----------
  const folderOf = (item) => (item.folder && fs.existsSync(item.folder) ? item.folder : path.dirname(list.dreaming));
  const memCommand = () => `"${list.python}" "${path.join(list.dreaming, 'bin', 'mem.py')}"`;
  async function startConversation(item, message, permission, show) {
    const unit = await chatIn(folderOf(item));
    const id = await unit.win.webContents.executeJavaScript(`window.__app.chat.startTask(${JSON.stringify({ message, permission, show: false })})`);
    if (show) openChat(unit, { session: id });
    return { id, unit };
  }
  // An agent's item at its time (or started by her, a missed one): its first message, and a line on
  // how to close it. Logged before it starts, so it never starts twice.
  async function run(item, due, by = 'work') {
    if (item.owner !== 'claude') throw new Error('Work Chat starts Claude Code only.');
    await call('ran', { id: item.id, due, by });
    const message = `${item.message || item.what}\n\n(From the task list, item ${item.id}. When it's done: ${memCommand()} task close ${item.id} --done)`;
    const { id, unit } = await startConversation(item, message, PERMISSIONS.has(item.permissions) ? item.permissions : 'ask', false);
    await call('ran', { id: item.id, due, by, conversation: id }).catch(() => {});
    pop({ kind: 'ran', item, at: due, conversation: id, folder: unit.workspace || folderOf(item) });
    push();
    return id;
  }
  async function check(item) {
    const lines = [item.what, item.note && `Note: ${item.note}`, item.check_by && `Check by: ${item.check_by.replace('T', ' ')}`].filter(Boolean);
    const message = `Find out where this item of my task list stands, and update it.\n\nItem ${item.id}: ${lines.join('\n')}\n\n`
      + `Look where it fits (this folder, its files, my memory), then update the list: ${memCommand()} task show ${item.id}, `
      + `then change or close it (--suggest if you're not sure I want the change). Tell me in a few lines what you found.`;
    return (await startConversation(item, message, 'ask', true)).id;
  }

  // ---------- the clock ----------
  async function tick(first = false) {
    if (!pipe || closing) return;
    const now = new Date(), since = state.read().tasksClock;
    state.write({ tasksClock: localSecond(now) });
    if (!since) return;
    let due = [];
    try { due = await call('due', { since, now: localSecond(now) }); } catch { return; }
    const items = new Map((await call('board', {}).catch(() => ({ items: [] }))).items.map((i) => [i.id, i]));
    const missed = [];
    for (const d of due) {
      const item = items.get(d.id);
      if (!item) continue;
      if (d.kind === 'run') { if (!d.late) run(item, d.at).catch((e) => pop({ kind: 'error', item, text: e.message })); continue; }
      if (d.late) missed.push(item);
      else pop({ kind: 'popup', item, at: d.at });
    }
    if (missed.length) pop({ kind: 'missed', lines: [...new Set(missed.map((i) => i.what))], at: since });
    if (first) {
      const waiting = (await call('board', {}).catch(() => ({ missed_runs: [] }))).missed_runs || [];
      if (waiting.length) pop({ kind: 'missed-runs', count: waiting.length });
    }
    push();
  }

  // ---------- from the window and pop-ups ----------
  const own = (e) => [win, bubble, popup].some((w) => w && !w.isDestroyed() && e.sender === w.webContents);
  const handle = (channel, fn) => ipcMain.handle(channel, (e, ...args) => { if (!own(e) || e.senderFrame !== e.sender.mainFrame) throw new Error('Untrusted task list request.'); return fn(e, ...args); });
  const CHANGES = new Set(['add', 'change', 'tick', 'untick', 'close', 'reopen', 'start', 'stop', 'accept', 'decline', 'skip']);
  handle('tasks:board', () => board());
  handle('tasks:colours', () => colours());
  handle('tasks:call', async (_e, name, args) => {
    if (!CHANGES.has(name) && name !== 'log' && name !== 'item') throw new Error('No ' + name + '.');
    const r = await call(name, args && typeof args === 'object' ? args : {});
    push();
    return r;
  });
  handle('tasks:run', async (_e, id, due) => run(await call('item', { id }), due, 'user'));
  handle('tasks:check', async (_e, id) => check(await call('item', { id })));
  handle('tasks:open', async (_e, folder, conversation) => {
    if (typeof conversation !== 'string' || typeof folder !== 'string') return;
    openChat(await chatIn(folder), { session: conversation });
  });
  handle('tasks:pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('tasks:pick-sound', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  // To hear an item's sound in the editor: its file's URL, if it's still there.
  handle('tasks:sound-url', (_e, sound) => soundUrl(sound));
  handle('tasks:window', (_e, what) => {
    // The round icon: a click opens the window again; a drag moves it, kept where it ends.
    if (what === 'expand') { expand(true); return {}; }
    if (what && typeof what === 'object' && Array.isArray(what.move) && bubble && !bubble.isDestroyed()) {
      const [dx, dy] = what.move.map((n) => Math.max(-4000, Math.min(4000, Math.round(Number(n) || 0))));
      const [x, y] = bubble.getPosition();
      bubble.setBounds({ x: x + dx, y: y + dy, width: BUBBLE, height: BUBBLE });
      return {};
    }
    if (what === 'moved' && bubble && !bubble.isDestroyed()) { const [x, y] = bubble.getPosition(); keep({ bubbleX: x, bubbleY: y }); return {}; }
    if (!win || win.isDestroyed()) return {};
    if (what === 'on-top') { const on = !win.isAlwaysOnTop(); win.setAlwaysOnTop(on); keep({ onTop: on }); }
    else if (what === 'hide' && shortcutOn) { win.hide(); keep({ open: false }); }
    else if (what === 'collapse') collapse();
    return { onTop: !!win?.isAlwaysOnTop(), shortcut: shortcutOn ? SHORTCUT : null };
  });
  handle('tasks:popup-fit', (_e, height) => { if (typeof height === 'number' && Number.isFinite(height)) place(height); });
  handle('tasks:popup', async (_e, action) => {
    const p = showing;
    if (!p) return;
    if (action === 'done' && p.item) {
      if (p.item.repeat === 'weekdays') await call('tick', { id: p.item.id, day: (p.at || localMinute()).slice(0, 10) }).catch(() => {});
      else if (p.item.repeat === 'once') await call('close', { id: p.item.id, state: 'done' }).catch(() => {});
    }
    if (action === 'stop' && p.item) await call('stop', { id: p.item.id }).catch(() => {});
    if (action === 'open' && p.conversation) openChat(await chatIn(p.folder), { session: p.conversation });
    if (action === 'tasks') toggle();
    popped();
    push();
  });

  function pause() {
    started = false;
    clearTimeout(fitLate);
    clearInterval(timer); timer = null;
    try { watcher?.close(); } catch {}
    watcher = null;
    if (shortcutOn) try { globalShortcut.unregister(SHORTCUT); } catch {}
    shortcutOn = false;
    powerMonitor.removeListener('resume', onResume);
    if (win && !win.isDestroyed()) win.destroy();
    if (bubble && !bubble.isDestroyed()) bubble.destroy();
    if (popup && !popup.isDestroyed()) popup.destroy();
    pops.length = 0;
  }
  const onResume = () => tick(false);

  return {
    available: () => !!pipe,
    error: () => list.error || '',
    list: () => ({ ...list }),
    // Work has its first window: the clock starts, the window opens (as she left it), the shortcut works.
    workOpened() {
      if (started || closing || !pipe) return;
      started = true;
      try { shortcutOn = globalShortcut.register(SHORTCUT, toggle); } catch { shortcutOn = false; }
      if (saved().open !== false || !shortcutOn) { if (saved().collapsed && shortcutOn) collapse(); else openWindow(true); }
      tick(true);
      timer = setInterval(() => tick(false), TICK_MS);
      powerMonitor.on('resume', onResume);
      try { watcher = fs.watch(path.join(list.dreaming, 'tasks'), { persistent: false }, () => { clearTimeout(watcher.t); watcher.t = setTimeout(push, 300); }); } catch {}
    },
    // Work's last window closed: the list's window and clock stop with it (they never keep Work
    // running; MiniBrowser may, and Work's next window starts them again).
    workClosed() { pause(); },
    themeChanged() { send('tasks:colours', colours()); if (popup && !popup.isDestroyed() && showing) popup.webContents.send('tasks:popup', { ...showing, colours: colours(), again: true }); },
    toggle,
    tick,
    // An agent's work_tasks (agent-bridge.cjs): the window shown (without taking the focus), folded
    // to its icon, or hidden; nothing else of hers moves.
    agentWindow(op) {
      if (!pipe) throw new Error(list.error || 'There is no task list here.');
      if (!started) throw new Error('The task list starts with Work\'s first window.');
      if (op === 'show') return expand(false);
      if (op === 'collapse') return collapse();
      if (op === 'hide') {
        if (!shortcutOn) throw new Error(`Hiding it needs ${SHORTCUT} to bring it back, and another app holds that shortcut.`);
        return hideAll();
      }
      if (op === 'status') return windowState();
      throw new Error('action must be show, collapse, hide or status.');
    },
    // Her switch (Settings › General): agents limited in the list, or able to do all she can. Kept in
    // the list's own log as her change, so `mem task` follows it.
    async agentsAll() { if (!pipe) return null; return (await call('settings', {})).settings?.agents === 'all'; },
    async setAgentsAll(on) {
      if (!pipe) throw new Error(list.error || 'There is no task list here.');
      const r = await call('settings', { agents: on ? 'all' : 'limited' });
      push();
      return r.settings?.agents === 'all';
    },
    close() {
      if (closing) return;
      pause();
      closing = true;
      pipe?.stop();
    },
    // Tests: what the window and pop-ups hold.
    test: { window: () => win, bubble: () => bubble, popup: () => popup, pops: () => pops.map((p) => ({ kind: p.kind, what: p.item?.what, lines: p.lines })), call, board, run, check },
  };
}

module.exports = { createTasks, findList, localMinute };
