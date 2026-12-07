'use strict';
// The memory setup window (Dreaming.exe --memory-setup, which Work System's setup starts from its
// last page). Three steps: tick the memory folders to update (or add or make one), see what each
// folder's installer would change outside it, agree. Nothing outside the folders changes before that.
const { BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const setup = require('./memory-setup.cjs');

const appIcons = require('../../src/app-icons.cjs');

function openSetupWindow({ look, appDetails, extra = [], onOpenDreaming }) {
  // Its title bar has Dreaming's brain alone in the bar's text colour, light or dark, as Work's
  // `</>`; the taskbar keeps Dreaming's icon (appDetails).
  const win = new BrowserWindow({
    width: 760, height: 620, minWidth: 560, minHeight: 440, show: false, title: 'Set up your memory', icon: appIcons.appIcon('dreamingGlyph'),
    backgroundColor: look.colours.work.bg, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'setup-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  if (appDetails) win.setAppDetails(appDetails);
  appIcons.followTheme(win, 'dreamingGlyph');
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const own = e => !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
  const channels = [];
  const handle = (channel, fn) => {
    channels.push(channel);
    ipcMain.handle(channel, (e, ...a) => { if (!own(e)) throw new Error('Untrusted setup request.'); return fn(...a); });
  };
  // The folders the user chose in this window (added or new), on top of the ones found.
  const added = [], made = [], applied = new Set();
  const list = () => {
    const found = setup.findMemories([...extra, ...added]);
    const rows = setup.describe([...found, ...made.map(p => path.join(p, '.dreaming'))]);
    for (const r of rows) r.isNew = made.some(p => path.join(p, '.dreaming') === r.folder);
    return { available: setup.available(), version: setup.versionOf(setup.parts().system), rows };
  };
  handle('setup:list', () => list());
  handle('setup:add', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Add a memory folder: the .dreaming folder, or the folder holding it', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    const folder = setup.asMemory(r.filePaths[0]);
    if (!folder) return { error: `No memory folder in ${r.filePaths[0]}: choose a .dreaming folder, or the folder holding one.` };
    added.push(folder);
    return list();
  });
  handle('setup:new', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Make a new memory: choose the project folder it will serve', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { cancelled: true };
    const project = path.resolve(r.filePaths[0]);
    if (setup.asMemory(project)) return { error: `${project} has a memory already: it is added instead.`, ...(added.push(setup.asMemory(project)), list()) };
    if (path.basename(project).toLowerCase() === '.dreaming') return { error: 'Choose the project folder, not a .dreaming folder.' };
    if (!made.some(p => p.toLowerCase() === project.toLowerCase())) made.push(project);
    return list();
  });
  // Step 2: update the code of the ticked folders (making the new ones), then each one's dry run.
  handle('setup:prepare', async folders => {
    if (!Array.isArray(folders) || !folders.length) throw new Error('Tick a memory folder first.');
    const allowed = list().rows.map(r => r.folder);
    const out = [];
    for (const folder of folders) {
      if (!allowed.some(a => a === folder)) throw new Error('Not a folder in the list.');
      const index = made.findIndex(p => path.join(p, '.dreaming') === folder);
      let code;
      try {
        if (index >= 0) {
          setup.makeMemory(made[index]);
          made.splice(index, 1);
          added.push(folder);
          code = { folder, made: true };
        } else code = setup.updateCode(folder);
      } catch (error) {
        out.push({ folder, error: error.message });
        continue;
      }
      const dry = await setup.runInstall(folder, ['--dry-run']);
      out.push({ ...code, ok: dry.ok, plan: dry.out });
    }
    return out;
  });
  handle('setup:apply', async folders => {
    const allowed = list().rows.map(r => r.folder);
    const out = [];
    for (const folder of folders) {
      if (!allowed.some(a => a === folder)) throw new Error('Not a folder in the list.');
      const r = await setup.runInstall(folder, ['--yes']);
      if (r.ok) applied.add(folder);
      out.push(r);
    }
    return out;
  });
  handle('setup:open-dreaming', async folder => {
    if (!applied.has(folder)) throw new Error('Choose a memory folder whose setup succeeded.');
    await onOpenDreaming?.(folder);
    if (!win.isDestroyed()) win.close();
  });
  handle('setup:close', () => win.close());
  win.on('closed', () => { for (const c of channels) ipcMain.removeHandler(c); });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'setup.html'), { query: { theme: look.theme, bg: look.colours.work.bg } });
  return win;
}

module.exports = { openSetupWindow };
