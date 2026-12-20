'use strict';
// The border that says an agent is at work, so she doesn't interrupt it (her ask, 2026-12-13): around
// every screen while one uses the computer, around a panel of Work's (Browser, Terminal, Files) while
// one works there. It comes with the agent's first action and goes when the agent finishes its reply,
// or is stopped. Its colour says what it needs from her: blue, working; amber, waiting for her; one
// soft green pulse, finished. Its label names each agent and what it uses, and a ring lands where an
// agent is about to click.
// The windows never take the mouse or the focus. The screens' are left out of screenshots, so agents
// see the apps as they are; the helper skips click-through windows when it covers others (Covered).
const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

const FADE = 550; // agent-frame.html's fade, and a little
const DONE = 2300; // its green pulse, then the fade
const LAND = 380; // its ring: the time to land, before the press
const RING_WAIT = 700; // for a border that is only just coming up
const PANELS = new Set(['browser', 'terminal', 'files']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// "Claude is using Notepad" (her example), not "Claude Code".
const NAMES = { 'claude.exe': 'Claude', 'codex.exe': 'Codex', 'grok.exe': 'Grok' };
const shortName = exe => NAMES[String(exe || '').toLowerCase()] || 'An agent';

const short = text => text.length > 60 ? text.slice(0, 59) + '…' : text; // an app's or a folder's name can be long
const WAITS = { question: 'is waiting for you', ok: 'needs your OK', 'sign-in': 'needs you to sign in' };
const LINES = 3;
// What a border shows: its colour, and a line for each agent in it, those waiting for her first.
// `agents`: [{ name, folder, doing, state, why }]. Two of the same name are told apart by their folder.
function viewOf(agents) {
  const waiting = agents.filter(a => a.state === 'waiting');
  const alike = a => agents.some(b => b !== a && b.name === a.name && b.folder !== a.folder);
  const lines = [...new Set([...waiting, ...agents.filter(a => a.state !== 'waiting')]
    .map(a => `${a.name}${alike(a) && a.folder ? ` (${short(a.folder)})` : ''} ${a.state === 'waiting' ? WAITS[a.why] || WAITS.question : short(a.doing)}`))];
  return { state: waiting.length ? 'waiting' : 'working', lines: lines.length > LINES ? [...lines.slice(0, LINES - 1), `and ${lines.length - LINES + 1} more`] : lines };
}

// The ring's place: around the control, or, when that's unknown, very large or a sliver, a circle at the point.
function ringAt([x, y], box) {
  const around = box && box[2] >= 8 && box[3] >= 8 && box[2] <= 460 && box[3] <= 170;
  return around ? { x: box[0] - 5, y: box[1] - 5, width: box[2] + 10, height: box[3] + 10 } : { x: x - 23, y: y - 23, width: 46, height: 46, round: true };
}

const tell = (win, call, value) => win.webContents.executeJavaScript(`${call}(${value === undefined ? '' : JSON.stringify(value)})`).catch(() => {});

function frameWindow(kind, bounds, view, parent) {
  const win = new BrowserWindow({
    ...bounds, ...(parent ? { parent } : {}), show: false, frame: false, transparent: true, hasShadow: false, thickFrame: false,
    focusable: false, skipTaskbar: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, enableLargerThanScreen: true, alwaysOnTop: !parent,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setIgnoreMouseEvents(true);
  win.agentFrame = true; // not a pop-up of the window it sits on
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (!parent) { win.setAlwaysOnTop(true, 'floating'); win.setContentProtection(true); }
  win.view = view;
  win.loadFile(path.join(__dirname, 'agent-frame.html'), { hash: kind }).then(() => {
    if (win.isDestroyed() || win.leaving) return;
    win.setBounds(win.wanted || bounds); // again: a display's scale can change the first size
    tell(win, 'show', win.view);
    win.ready = true;
    win.showInactive();
  }).catch(() => { if (!win.isDestroyed()) win.destroy(); });
  return win;
}
function setView(win, view) {
  if (JSON.stringify(win.view) === JSON.stringify(view)) return;
  win.view = view;
  if (win.ready) tell(win, 'show', view);
}
// `done`: the label of its green pulse; without it, it only fades.
function leave(win, done) {
  if (win.isDestroyed() || win.leaving) return;
  win.leaving = true;
  if (!win.isVisible()) { win.destroy(); return; }
  if (done) tell(win, 'done', done);
  else tell(win, 'leave');
  setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, done ? DONE : FADE);
}

// A ring in a border's window, at `place` in the screen's own (device-independent) pixels. Resolves once it has
// landed, true; or at once, false, if there's no border to show it in.
async function ring(find, place) {
  for (const end = Date.now() + RING_WAIT; !find()?.ready && Date.now() < end;) await sleep(30);
  const win = find();
  if (!win?.ready || win.isDestroyed() || win.leaving || !win.isVisible()) return false;
  const b = win.getBounds();
  await Promise.race([tell(win, 'ring', { ...place, x: place.x - b.x, y: place.y - b.y, of: b.width }), sleep(300)]);
  await sleep(LAND);
  return true;
}

// `shows(record, name, who)`: whether what this agent uses is what its panel shows now (a session's own browser may not be).
function createAgentFrames({ shows = () => true } = {}) {
  let screens = new Map(); // display id -> window
  const onScreen = new Map(); // terminal token -> { name, folder, doing }: the agents using the computer
  const records = new Map(); // Work window's record -> { panels: Map(name -> { rect, win, agents }), sync }
  const states = new Map(); // terminal token -> { state: 'waiting', why }; none: working
  const viewFor = agents => viewOf([...agents].map(([token, who]) => ({ state: 'working', ...who, ...states.get(token) })));
  const doneFor = who => [`${who.name} is done`];

  // `done`: the last agent here finished, and this is its green pulse's label.
  function syncScreens(done) {
    const now = new Map(onScreen.size ? screen.getAllDisplays().map(d => [d.id, d.bounds]) : []);
    const view = viewFor(onScreen);
    for (const [id, win] of screens) if (!now.has(id) || win.isDestroyed()) { leave(win, done); screens.delete(id); }
    for (const [id, bounds] of now) {
      const win = screens.get(id);
      if (!win) screens.set(id, frameWindow('screen', bounds, view));
      else { win.wanted = bounds; win.setBounds(bounds); setView(win, view); }
    }
  }
  // Followed from the first time on: `screen` can't be used before the app is ready.
  const DISPLAYS = ['display-added', 'display-removed', 'display-metrics-changed'];
  const displaysChanged = () => { if (onScreen.size) syncScreens(); };
  let following = false;

  // Over a panel while it shows: its place comes from Work's page (agent-panels.js), and the window's
  // own moves are followed here.
  function syncPanel(record, name) {
    const entry = records.get(record)?.panels.get(name);
    if (!entry) return;
    const host = record.win;
    const { rect } = entry;
    const agents = [...entry.agents].filter(([, who]) => shows(record, name, who));
    if (entry.win?.isDestroyed()) entry.win = null;
    if (host.isDestroyed() || !rect || !agents.length || !host.isVisible() || host.isMinimized()) {
      if (entry.win) { entry.win.destroy(); entry.win = null; }
      return;
    }
    const area = host.getContentBounds(), zoom = host.webContents.getZoomFactor();
    const bounds = { x: Math.round(area.x + rect.x * zoom), y: Math.round(area.y + rect.y * zoom), width: Math.round(rect.width * zoom), height: Math.round(rect.height * zoom) };
    if (bounds.width < 40 || bounds.height < 40) return;
    if (!entry.win) entry.win = frameWindow('panel-' + name, bounds, viewFor(agents), host);
    entry.win.wanted = bounds;
    entry.win.setBounds(bounds);
    setView(entry.win, viewFor(agents));
  }
  const FOLLOWED = ['move', 'resize', 'show', 'hide', 'minimize', 'restore', 'maximize', 'unmaximize'];
  const tellPage = record => {
    if (!record.win.isDestroyed()) record.win.webContents.executeJavaScript(`window.__app?.agentPanels?.using(${JSON.stringify([...records.get(record)?.panels.keys() || []])})`).catch(() => {});
  };
  function enterPanel(record, name) {
    let at = records.get(record);
    if (!at) {
      at = { panels: new Map(), sync: () => { for (const panel of at.panels.keys()) syncPanel(record, panel); } };
      records.set(record, at);
      for (const event of FOLLOWED) record.win.on(event, at.sync);
    }
    const entry = { rect: null, win: null, agents: new Map() };
    at.panels.set(name, entry);
    return entry;
  }
  function leavePanel(record, name, done) {
    const at = records.get(record), entry = at?.panels.get(name);
    if (!entry) return;
    at.panels.delete(name);
    if (!at.panels.size) {
      records.delete(record);
      if (!record.win.isDestroyed()) for (const event of FOLLOWED) record.win.removeListener(event, at.sync);
    }
    if (entry.win) leave(entry.win, done);
    tellPage(record);
  }

  return {
    // An agent (by its terminal's token) uses the computer: `who` is { name, folder, doing }. Null: no
    // longer, and `how` is 'done' when it finished its reply.
    screen(token, who, how) {
      const before = onScreen.get(token);
      if (!who && !before) return;
      if (who) onScreen.set(token, who); else onScreen.delete(token);
      if (!following) { following = true; for (const event of DISPLAYS) screen.on(event, displaysChanged); }
      syncScreens(how === 'done' && doneFor(before));
    },
    // The same for a panel of a Work window: 'browser', 'terminal' or 'files'.
    panel(record, name, token, who, how) {
      if (!PANELS.has(name)) throw new Error('No such panel: ' + name);
      if (record.win.isDestroyed()) { records.delete(record); return; }
      let entry = records.get(record)?.panels.get(name);
      if (who) {
        const first = !entry;
        entry ||= enterPanel(record, name);
        entry.agents.set(token, who);
        if (first) tellPage(record); else syncPanel(record, name);
        return;
      }
      const before = entry?.agents.get(token);
      if (!before) return;
      entry.agents.delete(token);
      if (entry.agents.size) syncPanel(record, name);
      else leavePanel(record, name, how === 'done' && doneFor(before));
    },
    // What an agent needs from her: 'waiting' (why: question, ok or sign-in), else 'working'.
    state(token, state, why) {
      if (state === 'waiting') states.set(token, { state, why }); else if (!states.delete(token)) return;
      if (onScreen.has(token)) syncScreens();
      for (const [record, at] of records) for (const [name, entry] of at.panels) if (entry.agents.has(token)) syncPanel(record, name);
    },
    // The panel shows another session's browser.
    refresh(record) { for (const name of records.get(record)?.panels.keys() || []) syncPanel(record, name); },
    placePanel(record, name, rect) {
      const entry = records.get(record)?.panels.get(name);
      if (!entry) return;
      entry.rect = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ? rect : null;
      syncPanel(record, name);
    },
    // Where an agent is about to press: a point and the control's box [x, y, width, height], in the screen's physical pixels.
    ringOnScreen(point, box) {
      const at = screen.screenToDipPoint({ x: Math.round(point[0]), y: Math.round(point[1]) });
      const b = box && screen.screenToDipRect(null, { x: Math.round(box[0]), y: Math.round(box[1]), width: Math.round(box[2]), height: Math.round(box[3]) });
      const display = screen.getDisplayNearestPoint(at);
      return ring(() => screens.get(display.id), ringAt([at.x, at.y], b && [b.x, b.y, b.width, b.height]));
    },
    // The same in a panel, from the corner of the Work window's content.
    async ringOnPanel(record, name, point, box) {
      const entry = records.get(record)?.panels.get(name);
      if (!entry || record.win.isDestroyed() || !record.win.isVisible() || record.win.isMinimized()) return false;
      const area = record.win.getContentBounds(), place = ringAt(point, box);
      return ring(() => entry.win, { ...place, x: place.x + area.x, y: place.y + area.y });
    },
    close() {
      if (following) for (const event of DISPLAYS) screen.removeListener(event, displaysChanged);
      for (const win of screens.values()) if (!win.isDestroyed()) win.destroy();
      screens = new Map();
      onScreen.clear();
      for (const at of records.values()) for (const entry of at.panels.values()) if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
      records.clear();
    },
  };
}

// An agent's turn, from its first action until it has finished its reply, by its terminal: agents
// redraw a spinner there all the while they work and go quiet when they stop, or wait for her answer.
// Claude Code says it in the title too (a moving dot while it works, ✳ when done), which a status line
// that keeps redrawing can't hide. Whether it waits for her is read from its screen (`asking`, which
// gives { question, askedAt }: a question there now, and its last alert asking for something), or said
// by Work's own questions (waiting). `changed(token, 'working' or 'waiting', why)`.
const QUIET = 5000, SETTLE = 300, ANSWER = 1500;
function createTurns({ terminals, asking = async () => null, changed = () => {}, quiet = QUIET, settle = SETTLE, every = 500 }) {
  const turns = new Map(); // terminal token -> { began, calls, last, waits, state, held: Map(key -> ended) }
  let timer = null, checking = false;
  const turnOf = token => turns.get(token) || turns.set(token, { began: Date.now(), calls: 0, last: Date.now(), waits: new Map(), state: 'working', held: new Map() }).get(token);
  function start() { timer ||= setInterval(check, every); }
  function say(token, turn, state, why) {
    if (turn.state === state && turn.why === why) return;
    turn.state = state;
    turn.why = why;
    changed(token, state, why);
  }
  function end(token, turn, how) {
    turns.delete(token);
    for (const ended of turn.held.values()) ended(how);
    say(token, turn, 'working');
  }
  async function look(token, turn) {
    if (!terminals.activity(token)) return end(token, turn, 'gone');
    if (!turn.held.size) { if (!turn.calls) end(token, turn, 'done'); return; }
    let asked = null;
    if (!turn.waits.size) {
      asked = await Promise.race([asking(token).catch(() => undefined), sleep(ANSWER)]);
      if (turns.get(token) !== turn) return;
      if (asked === undefined && turn.state === 'waiting') return; // Work's page is busy: as it was
    }
    const seen = terminals.activity(token);
    if (!seen) return end(token, turn, 'gone');
    const why = [...turn.waits.values()][0]
      || (asked && (asked.question || asked.askedAt > Math.max(turn.began, seen.typedAt || 0, seen.busyAt || 0)) ? 'question' : null);
    const now = Date.now();
    if (why) { turn.last = now; return say(token, turn, 'waiting', why); }
    if (turn.state === 'waiting') turn.last = now; // she answered: what it does counts from here
    say(token, turn, 'working');
    if (turn.calls) return;
    if (seen.doneAt > turn.last) { if (now - seen.doneAt >= settle) end(token, turn, 'done'); } // settle: a question may still be being drawn
    else if (now - Math.max(turn.last, seen.at) > quiet) end(token, turn, 'done');
  }
  async function check() {
    if (checking) return;
    checking = true;
    try { await Promise.all([...turns].map(([token, turn]) => look(token, turn))); }
    catch (error) { console.error('[agent-frame]', error.message); }
    finally { checking = false; }
    if (!turns.size) { clearInterval(timer); timer = null; }
  }
  return {
    // Around each tool call of a terminal's agent.
    async during(token, run) {
      const turn = turnOf(token);
      turn.calls++;
      start();
      try { return await run(); }
      finally { turn.calls--; turn.last = Date.now(); }
    },
    // While Work itself asks her something for this agent: a sign-in, an app, whether now is a good time.
    async waiting(token, why, run) {
      const turn = turnOf(token), key = {};
      turn.waits.set(key, why);
      start();
      if (turn.held.size) say(token, turn, 'waiting', why);
      try { return await run(); }
      finally {
        turn.waits.delete(key);
        turn.last = Date.now();
        if (!turn.waits.size && turns.get(token) === turn) say(token, turn, 'working');
      }
    },
    // `ended(how)` runs once, when the agent in this terminal finishes ('done') or its terminal closes
    // ('gone'); the same key again keeps the first.
    hold(token, key, ended) {
      const turn = turnOf(token);
      if (!turn.held.has(key)) turn.held.set(key, ended);
      start();
    },
    drop(token, key) { turns.get(token)?.held.delete(key); },
    close() { clearInterval(timer); turns.clear(); },
  };
}

module.exports = { createAgentFrames, createTurns, viewOf, ringAt, shortName };
