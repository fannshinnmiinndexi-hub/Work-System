'use strict';
// Dreaming: the memory app of Work System. One window of its own, with its own taskbar entry and
// icon, in the host Work and MiniBrowser share; it follows their light/dark choice. The memory is
// the Python program of a .dreaming folder, reached through memory.cjs; nothing here reads the
// memory itself.
const { app, BrowserWindow, ipcMain, dialog, shell, screen, Menu, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createStateStore } = require('../../work/electron/state.cjs');
const { createMemory, checkFolder, checkPython } = require('./memory.cjs');
const memorySetup = require('./memory-setup.cjs');
const { openSetupWindow } = require('./setup-window.cjs');
const { appDetailsFor } = require('../../src/devtools.cjs');

const isWin = process.platform === 'win32';
const ICON = path.join(__dirname, '..', 'build', isWin ? 'dreaming.ico' : 'dreaming.png');
const PAGE = path.join(__dirname, '..', 'dist-renderer', 'index.html');
// `npm run preview:dreaming`: the page from Vite's dev server, live on save (source runs only).
const DEV_URL = !app.isPackaged && process.env.DG_DEV_SERVER_URL === 'http://127.0.0.1:5174/' ? process.env.DG_DEV_SERVER_URL : '';
const DEFAULT_SIZE = { width: 1280, height: 800 };
const MIN_SIZE = [720, 480];

function argValue(argv, name) {
  const pre = `--${name}=`;
  const a = (argv || []).find(x => typeof x === 'string' && x.startsWith(pre));
  return a ? a.slice(pre.length).replace(/^"(.*)"$/, '$1') : undefined;
}

function startDreaming({ work, mini, dataDirectory, executable, initialLaunch }) {
  fs.mkdirSync(dataDirectory, { recursive: true });
  const settings = createStateStore(dataDirectory);
  const appDetails = () => appDetailsFor('local.dreaming', 'Dreaming', ICON, executable, 'dreaming');
  let win = null, memory = null, memoryState = { ok: false, error: '' }, initialTonight = null;
  let generation = 0;

  const send = (channel, value) => { if (win && !win.isDestroyed()) win.webContents.send(channel, value); };
  const own = event => !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => { if (!own(event)) throw new Error('Untrusted Dreaming request.'); return fn(event, ...args); });

  // The memory folder and Python: from the `dreaming` command, else the last ones used.
  // Work System's own Python (resources/python) when none was given or the one saved is gone.
  const pythonOr = python => checkPython(python) ? python : memorySetup.parts().python;
  function useMemory(folder, python, restart = false) {
    python = pythonOr(python);
    const checked = checkFolder(folder);
    if (checked.error) return checked.error;
    if (!checkPython(python)) return 'Dreaming needs Python: run `dreaming` once from the memory folder in a terminal.';
    if (!restart && memory && memory.folder === checked.folder && memory.python === python) return '';
    memory?.stop();
    const id = ++generation;
    initialTonight = null;
    const m = memory = createMemory({ folder: checked.folder, python, onState: state => {
      if (memory !== m) return;
      memoryState = { folder: m.folder, generation: id, ...state };
      send('dg:memory', memoryState);
    } });
    memoryState = { folder: m.folder, generation: id, ok: false, error: '' };
    send('dg:memory', memoryState);
    m.start().catch(() => {});
    const saved = settings.read();
    if (saved.memory !== checked.folder || saved.python !== python) settings.write({ memory: checked.folder, python });
    return '';
  }
  function fromLaunch(argv) {
    const folder = argValue(argv, 'memory'), python = argValue(argv, 'python');
    if (folder || python) return useMemory(folder, python || settings.read().python);
    if (memory) return '';
    const saved = settings.read();
    if (saved.memory) return useMemory(saved.memory, saved.python);
    // Nothing opened yet: the first memory set up on this account (by its agents' start hooks).
    const found = memorySetup.findMemories()[0];
    return found ? useMemory(found, saved.python) : 'Choose your memory folder: the .dreaming folder, or the folder holding it.';
  }

  // Every launch opens at the default size, centered on the screen under the cursor (as Work's
  // windows do): nothing of an earlier window's size, place or maximizing is kept.
  function bounds() {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(DEFAULT_SIZE.width, area.width), height = Math.min(DEFAULT_SIZE.height, area.height);
    return { width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) };
  }

  let startError = '', textZoom = false, book = false;
  const clampZoom = level => Math.max(-3, Math.min(4, Number(level) || 0));
  function prefetchTonight() {
    if (startError || !memory || initialTonight?.memory === memory) return;
    // The first read can run while Electron starts the renderer. Consume it once; reloads
    // and memory switches always read afresh, and a rejected prefetch cannot go unhandled.
    const result = memory.call('tonight');
    result.catch(() => {});
    initialTonight = { memory, result };
  }
  function createWindow() {
    textZoom = false; book = false;
    const look = work.theme.get();
    win = new BrowserWindow({
      ...bounds(), minWidth: MIN_SIZE[0], minHeight: MIN_SIZE[1], frame: false, show: false,
      backgroundColor: look.colours.work.bg, title: 'Dreaming', icon: ICON,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    if (appDetails()) win.setAppDetails(appDetails());
    const w = win;
    w.webContents.on('will-navigate', event => event.preventDefault());
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    w.webContents.on('will-attach-webview', event => event.preventDefault());
    // Ctrl + / Ctrl - zoom the window, Ctrl 0 resets it, as in Work. With text zoom on (the Aa
    // button), they size only the reading text; the page does that.
    w.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
      const step = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[input.code];
      if (step === undefined) return;
      event.preventDefault();
      if (textZoom) { send('dg:text-zoom', step); return; }
      w.webContents.setZoomLevel(step === 0 ? 0 : clampZoom(w.webContents.getZoomLevel() + step * 0.5));
    });
    w.on('maximize', () => {
      send('win:state', { maximized: true });
      // Maximizing ends book mode, as in Work: a maximized window has no 4:3 shape to keep.
      if (book) { book = false; w.setAspectRatio(0); w.setMinimumSize(...MIN_SIZE); send('dg:book', false); }
    });
    w.on('unmaximize', () => send('win:state', { maximized: false }));
    w.on('closed', () => {
      if (win === w) win = null;
      memory?.stop(); memory = null; initialTonight = null;
      mini?.quitIfIdle();
    });
    w.once('ready-to-show', () => w.show());
    const query = { theme: look.theme, bg: look.colours.work.bg };
    w.dreamingLoaded = DEV_URL ? w.loadURL(`${DEV_URL}?${new URLSearchParams(query)}`) : w.loadFile(PAGE, { query });
    w.dreamingLoaded.catch(error => { console.error(error); if (!w.isDestroyed()) w.close(); });
    if (process.env.CW_DEVTOOLS) w.webContents.openDevTools({ mode: 'detach' });
    return w;
  }

  let setupWin = null;
  function openSetup() {
    if (setupWin && !setupWin.isDestroyed()) { setupWin.show(); setupWin.focus(); return setupWin; }
    setupWin = openSetupWindow({ look: work.theme.get(), appDetails: appDetails(), extra: [settings.read().memory].filter(Boolean),
      onOpenDreaming: async folder => {
        const error = useMemory(folder, memorySetup.parts().python, true);
        if (error) throw new Error(error);
        startError = '';
        await open({}, true).dreamingLoaded;
      } });
    setupWin.on('closed', () => { setupWin = null; if (!win || win.isDestroyed()) mini?.quitIfIdle(); });
    return setupWin;
  }

  function open({ argv = [], terminal = 0 } = {}, prepared = false) {
    // --memory-setup: the memory setup window instead of Dreaming's.
    if (argv.includes('--memory-setup')) return openSetup();
    if (!prepared) startError = fromLaunch(argv);
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      send('dg:memory', startError ? { ...memoryState, ok: false, error: startError } : memoryState);
    } else {
      prefetchTonight();
      createWindow();
    }
    // `dreaming` in a terminal: that terminal closes once the window shows, as for `work`.
    if (terminal) work.closeLauncherTerminal?.(terminal, win);
    return win;
  }

  work.theme.onChange(look => { if (win && !win.isDestroyed()) { win.setBackgroundColor(look.colours.work.bg); send('dg:theme', look); } });

  // ---------- the page's requests ----------
  handle('dg:info', () => ({
    platform: process.platform, version: app.getVersion(), appearance: work.theme.get(),
    memory: memory ? memoryState : { folder: '', ok: false, error: startError },
    prefs: settings.read().prefs || {},
  }));
  handle('dg:call', (_e, name, args) => {
    if (!memory) throw new Error(startError || 'Choose your memory folder first.');
    if (typeof name !== 'string') throw new Error('Not a call.');
    if (name === 'tonight' && initialTonight?.memory === memory) {
      const { result } = initialTonight;
      initialTonight = null;
      return result;
    }
    return memory.call(name, args);
  });
  handle('dg:theme', (_e, theme) => { if (theme === 'dark' || theme === 'light') work.theme.set({ theme }); });
  handle('dg:restart-memory', () => {
    if (!memory) throw new Error('Choose a memory folder first.');
    const error = useMemory(memory.folder, memory.python, true);
    if (error) throw new Error(error);
  });
  handle('dg:prefs', (_e, prefs) => { if (prefs && typeof prefs === 'object' && JSON.stringify(prefs).length < 100000) settings.write({ prefs }); });
  handle('dg:pick-memory', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose your memory folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    const error = useMemory(r.filePaths[0], settings.read().python);
    if (error) return { error };
    startError = '';
    return { folder: memory.folder };
  });
  // Turning text zoom on hands the window's zoom to the text, as in Work; off hands it back.
  handle('dg:text-zoom-mode', (_e, on, level) => {
    textZoom = !!on;
    if (on) { const was = win.webContents.getZoomLevel(); win.webContents.setZoomLevel(0); return was; }
    win.webContents.setZoomLevel(clampZoom(level));
    return 0;
  });
  // A right-click menu, native as Work's: the page sends the items (labels only) and gets back the
  // id of the one chosen, or null.
  const menuItems = (items, choose, depth = 0) => (Array.isArray(items) ? items.slice(0, 40) : []).map(it => {
    if (it === '-') return { type: 'separator' };
    if (!it || typeof it.label !== 'string') return null;
    const item = { label: it.label.slice(0, 120), enabled: it.enabled !== false, accelerator: typeof it.key === 'string' ? it.key : undefined, registerAccelerator: false };
    if (depth < 1 && Array.isArray(it.submenu)) item.submenu = menuItems(it.submenu, choose, depth + 1);
    else item.click = () => choose(String(it.id));
    return item;
  }).filter(Boolean);
  handle('dg:menu', (_e, items) => new Promise(resolve => {
    let done = false;
    const choose = id => { if (!done) { done = true; resolve(id); } };
    const template = menuItems(items, choose);
    if (!template.length || !win) return resolve(null);
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => choose(null), 100) });
  }));
  // A file of the memory: its full path, shown in Explorer, or opened in its app. Only inside the
  // memory folder's profile, diary and milestones.
  // A path inside one of those areas, or null. rel '' (or a folder): the folder itself, when dirOk.
  const AREAS = { profile: 'profile', diary: 'diary', milestones: 'milestones', people: 'profile/people' };
  function inArea(area, rel, dirOk = false) {
    if (!memory || typeof rel !== 'string' || !AREAS[area]) return null;
    const base = path.resolve(memory.folder, AREAS[area]), file = path.resolve(base, rel);
    if (!(file.startsWith(base + path.sep) || (dirOk && file === base)) || !fs.existsSync(file)) return null;
    return file;
  }
  handle('dg:file', (_e, action, area, rel) => {
    const file = inArea(area, rel);
    if (!file) return null;
    if (action === 'reveal') shell.showItemInFolder(file);
    else if (action === 'open') shell.openPath(file);
    return file;
  });
  // The profile as folders: its folders, and its files that aren't Markdown (the memory system
  // lists those), without people/ (its own view) and .history folders. Paths use '/'.
  handle('dg:profile-entries', async () => {
    const base = inArea('profile', '', true), dirs = [], files = [];
    if (!base) return { dirs, files };
    const walk = async rel => {
      let ents = [];
      try { ents = await fs.promises.readdir(path.join(base, rel), { withFileTypes: true }); } catch { return; }
      for (const d of ents) {
        if (dirs.length + files.length >= 5000) return;
        if (d.name.startsWith('.') || (!rel && d.name === 'people')) continue;
        const r = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) { dirs.push(r); await walk(r); }
        else if (!/\.md$/i.test(d.name)) files.push(r);
      }
    };
    await walk('');
    return { dirs, files };
  });
  // Pictures for the Detail panel: one at full size, or a folder's as thumbnails, as data: URLs
  // (the page may load those, also from the dev server).
  const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', svg: 'image/svg+xml' };
  const typeOf = file => IMAGE[path.extname(file).slice(1).toLowerCase()];
  handle('dg:image', async (_e, area, rel) => {
    const file = inArea(area, rel), type = file && typeOf(file);
    if (!type) return null;
    const st = await fs.promises.stat(file);
    if (st.size > 40 * 1024 * 1024) throw new Error('This picture is over 40 MB: open it with its own app.');
    const img = type !== 'image/svg+xml' && nativeImage.createFromPath(file);
    return { src: `data:${type};base64,${(await fs.promises.readFile(file)).toString('base64')}`, size: st.size,
      ...(img && !img.isEmpty() ? img.getSize() : {}) };
  });
  // Any other file of the area, as plain text when it is text (no NUL in its first 8 KB, as Work decides).
  handle('dg:text', async (_e, area, rel) => {
    const file = inArea(area, rel);
    if (!file || !fs.statSync(file).isFile()) return null;
    const st = await fs.promises.stat(file);
    if (st.size > 5 * 1024 * 1024) return { tooLarge: true, size: st.size };
    const buf = await fs.promises.readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return { binary: true, size: st.size };
    return { text: buf.toString('utf8').replace(/^﻿/, ''), size: st.size };
  });
  handle('dg:thumbs', async (_e, area, rel) => {
    const dir = inArea(area, rel, true);
    if (!dir || !fs.statSync(dir).isDirectory()) return [];
    const names = (await fs.promises.readdir(dir, { withFileTypes: true }))
      .filter(d => d.isFile() && typeOf(d.name)).map(d => d.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 300);
    const prefix = rel ? rel.replace(/\/+$/, '') + '/' : '';
    return Promise.all(names.map(async name => {
      const file = path.join(dir, name);
      let src = '';
      try { src = (await nativeImage.createThumbnailFromPath(file, { width: 320, height: 320 })).toDataURL(); }
      catch { const img = nativeImage.createFromPath(file); if (!img.isEmpty()) src = img.resize({ width: 320 }).toDataURL(); }
      return { rel: prefix + name, name, src };
    }));
  });
  // Book mode, as Work's: a 4:3 window, 80% of the screen's height, centered. Off: the default size, centered.
  handle('dg:book', (_e, on) => {
    if (!win || win.isFullScreen()) return book;
    if (win.isMaximized()) win.unmaximize();
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    let width, height;
    if (on) {
      height = Math.round(area.height * 0.8);
      width = Math.round(height * 4 / 3);
      if (width > area.width) { width = area.width; height = Math.round(width * 3 / 4); }
      win.setMinimumSize(640, 480);
    } else {
      win.setAspectRatio(0);
      win.setMinimumSize(...MIN_SIZE);
      width = Math.min(DEFAULT_SIZE.width, area.width);
      height = Math.min(DEFAULT_SIZE.height, area.height);
    }
    win.setBounds({ x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height });
    if (on) win.setAspectRatio(4 / 3);
    book = !!on;
    return book;
  });
  // Settings › Memory setup: the setup window (no longer opened by Work System's setup when it ends).
  handle('dg:memory-setup', () => { openSetup(); });
  handle('dg:pin', () => { win.setAlwaysOnTop(!win.isAlwaysOnTop()); return win.isAlwaysOnTop(); });
  handle('dg:open-folder', (_e, which) => {
    if (!memory) return;
    const folders = { memory: '', profile: 'profile', people: 'profile/people', diary: 'diary', milestones: 'milestones', dreams: 'dreams' };
    if (!Object.hasOwn(folders, which)) return;
    const target = path.resolve(memory.folder, folders[which]);
    if (fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) shell.openPath(target);
  });

  if (initialLaunch) {
    if (!initialLaunch.argv.includes('--memory-setup')) {
      startError = fromLaunch(initialLaunch.argv);
      prefetchTonight();
    }
    app.whenReady().then(() => open(initialLaunch, true)).catch(console.error);
  }
  app.on('will-quit', () => memory?.stop());

  const controller = { open: options => app.whenReady().then(() => open(options)), hasWindows: () => (!!win && !win.isDestroyed()) || (!!setupWin && !setupWin.isDestroyed()) };
  work.attachDreaming(controller);
  return controller;
}

module.exports = { startDreaming, argValue };
