'use strict';
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { appIcon, followTheme } = require('./app-icons.cjs');

const MINI_ICON = path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
function appDetailsFor(appId, name, icon, executable, mode) {
  if (process.platform !== 'win32') return undefined;
  const command = '"' + executable + '"';
  return {
    appId, appIconPath: app.isPackaged ? executable : icon,
    relaunchCommand: app.isPackaged ? command : command + ' "' + path.join(__dirname, '..') + '" --mode=' + mode,
    relaunchDisplayName: name,
  };
}
const miniAppDetails = () => appDetailsFor('local.mini-browser', 'MiniBrowser', MINI_ICON,
  app.isPackaged ? path.join(path.dirname(process.execPath), 'Mini Browser.exe') : process.execPath, 'mini');

// Developer tools for a page, in a window of the app's own, so its title-bar and taskbar icon
// are the app's (Work shares this process and passes its own). F12 opens them; F12 again closes.
// With a tools window of one's own, Electron reports isDevToolsOpened() as false, so the
// windows are tracked on the page, under a key Work and MiniBrowser share (one process, and a
// tab can move between them).
const TOOLS = Symbol.for('mdfx03.devtools-window');
// Without an `icon`, MiniBrowser's, following the light/dark button.
function toggleDevTools(content, { icon, appDetails = miniAppDetails(), title = 'Developer Tools — MiniBrowser' } = {}) {
  if (!content || content.isDestroyed()) return false;
  const current = content[TOOLS];
  if (current && !current.isDestroyed()) { current.destroy(); return false; }
  if (content.isDevToolsOpened()) { content.closeDevTools(); return false; }
  const win = new BrowserWindow({ width: 1000, height: 720, minWidth: 400, minHeight: 300, title, icon: icon || appIcon('miniDevTools'), autoHideMenuBar: true, show: false });
  if (!icon) followTheme(win, 'miniDevTools');
  win.removeMenu();
  if (appDetails) win.setAppDetails(appDetails);
  content[TOOLS] = win;
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  win.once('closed', () => {
    if (!content.isDestroyed() && content[TOOLS] === win) delete content[TOOLS];
    content.removeListener('devtools-closed', close);
    content.removeListener('destroyed', close);
    if (!content.isDestroyed()) content.closeDevTools();
  });
  content.once('devtools-closed', close);
  content.once('destroyed', close);
  content.setDevToolsWebContents(win.webContents);
  content.openDevTools({ mode: 'detach' });
  win.show();
  return true;
}

// A tab shown in Work opens Work's tools (Work's icon); others open MiniBrowser's.
function tabDevTools(tab) {
  if (tab?.workDock?.devTools) return tab.workDock.devTools();
  return toggleDevTools(tab?.content);
}

module.exports = { toggleDevTools, tabDevTools, MINI_ICON, miniAppDetails, appDetailsFor };
