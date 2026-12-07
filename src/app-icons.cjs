'use strict';
// Main windows and page pop-ups use fixed app icons. MiniBrowser's DevTools and tray icons
// follow the shared light/dark button.
const path = require('node:path');

const ext = process.platform === 'win32' ? '.ico' : '.png';
const ROOT = path.join(__dirname, '..');
const FILES = {
  mini: { light: path.join(ROOT, 'assets', 'icon' + ext), dark: path.join(ROOT, 'assets', 'icon' + ext) },
  work: { light: path.join(ROOT, 'work', 'build', 'work-icon-v3' + ext), dark: path.join(ROOT, 'work', 'build', 'work-icon-v3' + ext) },
  // Drawn alone in the title bar's text colour, as Work's `</>` (scripts/icon.cjs).
  miniDevTools: { light: path.join(ROOT, 'assets', 'mini-devtools-light' + ext), dark: path.join(ROOT, 'assets', 'mini-devtools-dark' + ext) },
  // The same for every window with the system's title bar: Work's `</>` (its pop-ups), Dreaming's
  // brain (the memory setup), MiniBrowser's window (its pop-ups, as miniDevTools).
  workGlyph: { light: path.join(ROOT, 'assets', 'devtools-light' + ext), dark: path.join(ROOT, 'assets', 'devtools-dark' + ext) },
  dreamingGlyph: { light: path.join(ROOT, 'dreaming', 'build', 'dreaming-glyph-light' + ext), dark: path.join(ROOT, 'dreaming', 'build', 'dreaming-glyph-dark' + ext) },
  tray: { light: path.join(ROOT, 'assets', 'icon.ico'), dark: path.join(ROOT, 'assets', 'tray-dark.ico') },
  // Work's tray (its Chat window): its app icon, or a near-white `</>` for a dark theme (scripts/icon.cjs).
  workTray: { light: path.join(ROOT, 'work', 'build', 'work-icon-v3.ico'), dark: path.join(ROOT, 'assets', 'work-tray-dark.ico') },
  // A Work Remote window's (`work-r`): Work Remote's radio tower, on a white tile or in near-white (scripts/icon.cjs).
  remoteTray: { light: path.join(ROOT, 'assets', 'remote-tray-light.ico'), dark: path.join(ROOT, 'assets', 'remote-tray-dark.ico') },
};

// The Work Remote app (scripts/remote-installer.cjs): its window and taskbar icon is the radio tower's tile.
function useRemoteApp() { FILES.work = { light: FILES.remoteTray.light, dark: FILES.remoteTray.light }; }

let dark = false;
const windows = new Map(), listeners = new Set();
const appIcon = (kind) => FILES[kind][dark ? 'dark' : 'light'];

// Gives `win` the icon of `kind` ('mini', 'work', or 'miniDevTools') now and whenever the button is pressed.
function followTheme(win, kind) {
  if (!win || win.isDestroyed()) return win;
  windows.set(win, kind);
  win.setIcon(appIcon(kind));
  win.once('closed', () => windows.delete(win));
  return win;
}
function setDark(value) {
  if (dark === (value === true)) return;
  dark = value === true;
  for (const [win, kind] of windows) if (!win.isDestroyed()) win.setIcon(appIcon(kind));
  for (const listener of listeners) { try { listener(); } catch (error) { console.error(error); } }
}
const onChange = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };

module.exports = { useRemoteApp, appIcon, followTheme, setDark, onChange, isDark: () => dark };
