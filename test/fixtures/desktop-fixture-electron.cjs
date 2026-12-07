'use strict';
// A Chromium window with known text styles for the computer-use helper test
// (test/computer-helper.test.cjs). Arguments: title x y width height userDataFolder.
// Prints "ready <hwnd>" once shown.
const { app, BrowserWindow } = require('electron');

const [title, x, y, width, height, data] = process.argv.slice(-6);
app.setPath('userData', data);
app.whenReady().then(() => {
  const win = new BrowserWindow({ x: +x, y: +y, width: +width, height: +height, title, alwaysOnTop: true,
    backgroundColor: '#f4efe6', show: false, webPreferences: { sandbox: true } });
  win.on('page-title-updated', event => event.preventDefault());
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html lang="en"><body style="margin:24px;background:#f4efe6">
    <h1 style="font:600 28px Georgia;color:#d97757;margin:0 0 12px">Fixture heading</h1>
    <p style="font:16px 'Segoe UI';color:#333333">Fixture paragraph</p>
    <button>Fixture web button</button></body></html>`));
  win.once('ready-to-show', () => {
    win.show();
    console.log('ready ' + win.getNativeWindowHandle().readBigUInt64LE());
  });
});
app.on('window-all-closed', () => app.quit());
