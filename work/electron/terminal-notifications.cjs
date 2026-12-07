'use strict';

const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');

function createTerminalNotifications({ appearance, openTerminal }) {
  const alerts = new Map();
  let popup;
  let loaded;
  let timer;
  let shown;
  let closing = false;

  function current() { return alerts.values().next().value; }
  function dismiss(item) {
    if (item && alerts.get(item.key) === item) alerts.delete(item.key);
    void render();
  }
  async function render() {
    if (closing) return;
    clearTimeout(timer);
    const item = current();
    if (!item) { popup?.hide(); shown = null; return; }
    if (!popup) {
      popup = new BrowserWindow({
        width: 352, height: 108, frame: false, show: false, alwaysOnTop: true, skipTaskbar: true,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        backgroundColor: appearance().colours.work.bg,
        webPreferences: { preload: path.join(__dirname, 'terminal-notification-preload.cjs'), sandbox: true },
      });
      popup.webContents.on('will-navigate', event => event.preventDefault());
      popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      popup.on('closed', () => { popup = null; shown = null; });
      loaded = popup.loadFile(path.join(__dirname, 'terminal-notification.html'));
    }
    const window = popup;
    try { await loaded; } catch { window.destroy(); return; }
    if (popup !== window || window.isDestroyed() || current() !== item) return;
    if (item.win.isDestroyed()) { dismiss(item); return; }
    const display = screen.getDisplayMatching(item.win.getNormalBounds()).workArea;
    const [width, height] = window.getSize();
    window.setPosition(display.x + display.width - width - 16, display.y + display.height - height - 16);
    window.webContents.send('terminal-notification:show', {
      title: item.title, label: item.label, button: item.button, colors: appearance().colours.work.vars,
    });
    if (!window.isVisible()) window.showInactive();
    shown = item;
    timer = setTimeout(() => dismiss(item), item.kind === 'permission' ? 20000 : 7500);
  }
  ipcMain.on('terminal-notification:action', (event, action) => {
    if (!popup || event.sender !== popup.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const item = shown;
    if (action === 'open' && item && !item.win.isDestroyed()) openTerminal(item.win, item.id);
    if (action === 'open' || action === 'dismiss') dismiss(item);
  });

  return {
    // chat: from a Chat conversation; its button opens the conversation in Chat.
    // Returns whether it was added (not one already there, or one too many).
    add(win, id, workspace, terminal, kind, chat = false) {
      if (closing) return false;
      const key = win.id + ':' + id;
      if (alerts.get(key)?.kind === kind) return false;
      const titles = { permission: 'Approval requested', complete: 'Task complete', reply: 'Reply ready', notice: 'Terminal notification' };
      if (!Object.hasOwn(titles, kind)) return false;
      const label = [workspace && path.basename(workspace), typeof terminal === 'string' && terminal.slice(0, 80)].filter(Boolean).join(' · ');
      if (alerts.size >= 20 && !alerts.has(key)) return false;
      alerts.set(key, { key, win, id, label, kind, title: titles[kind], button: chat ? 'Open Work Chat' : 'Open terminal' });
      if (current()?.key === key) void render();
      return true;
    },
    closeTerminal(windowId, id) { const item = alerts.get(windowId + ':' + id); if (item) dismiss(item); },
    closeWindow(id) {
      for (const [key, item] of alerts) if (item.win.id === id) alerts.delete(key);
      void render();
    },
    themeChanged() { if (shown) void render(); },
    close() {
      closing = true;
      clearTimeout(timer);
      alerts.clear();
      popup?.destroy();
    },
  };
}

module.exports = { createTerminalNotifications };
