'use strict';

const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');

const WIDTH = 352;

// An agent that waits for her: these stay until she answers, looks at it or dismisses them (her ask,
// 2026-12-20; they went after 20 seconds). The others go by themselves.
const WAITS = new Set(['permission', 'handoff']);

function createTerminalNotifications({ appearance, openTerminal, openWindow }) {
  const alerts = new Map();
  let popup;
  let loaded;
  let timer;
  let shown;
  let closing = false;
  let fitLate;
  let handoffs = 0;

  const waits = () => [...alerts.values()].filter(item => WAITS.has(item.kind));
  // News first, for its few seconds; then the latest agent that waits.
  function current() { return [...alerts.values()].find(item => !WAITS.has(item.kind)) || waits().at(-1); }
  // More than one waits: the pop-up says how many others.
  const others = item => waits().filter(x => x !== item).length;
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
        width: WIDTH, height: 108, frame: false, show: false, alwaysOnTop: true, skipTaskbar: true,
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
    shown = item;
    window.webContents.send('terminal-notification:show', {
      title: item.title, label: item.label, button: item.button, more: others(item), colors: appearance().colours.work.vars,
    });
    // It shows once the page has measured what it says (fit); if it doesn't say, at its first size.
    clearTimeout(fitLate);
    fitLate = setTimeout(() => place(108), 800);
    if (!WAITS.has(item.kind)) timer = setTimeout(() => dismiss(item), 7500);
  }
  // At the bottom right of its window's screen, as tall as its text: set each time it shows, at that
  // screen's scale (her report, 2026-12-11: the window came out taller than the card in it).
  function place(height) {
    clearTimeout(fitLate);
    const window = popup, item = shown;
    if (!window || window.isDestroyed() || !item || item.win.isDestroyed()) return;
    height = Math.max(60, Math.min(240, Math.round(height)));
    const display = screen.getDisplayMatching(item.win.getNormalBounds()).workArea;
    window.setBounds({ x: display.x + display.width - WIDTH - 16, y: display.y + display.height - height - 16, width: WIDTH, height });
    if (!window.isVisible()) window.showInactive();
  }
  ipcMain.on('terminal-notification:fit', (event, height) => {
    if (!popup || event.sender !== popup.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (typeof height === 'number' && Number.isFinite(height)) place(height);
  });
  ipcMain.on('terminal-notification:action', (event, action) => {
    if (!popup || event.sender !== popup.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const item = shown;
    if (action === 'open' && item && !item.win.isDestroyed()) { if (item.kind === 'handoff' && !item.id) openWindow(item.win); else openTerminal(item.win, item.id); }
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
      alerts.delete(key); // the latest, last
      alerts.set(key, { key, win, id, label, kind, title: titles[kind], button: chat ? 'Open Work Chat' : 'Open terminal' });
      if (current()?.key === key || WAITS.has(shown?.kind)) void render();
      return true;
    },
    // An agent handed her a browser page (browser_profiles handoff). Returns what takes the pop-up away.
    // `id`: the terminal whose agent it is, when she isn't there; the button goes to it.
    handoff(win, text, id) {
      if (closing) return () => {};
      const item = { key: `handoff:${win.id}:${++handoffs}`, win, id, label: text, kind: 'handoff', title: 'An agent waits for you in the browser', button: id ? 'Open the page' : 'Open Work' };
      alerts.set(item.key, item);
      void render();
      return () => dismiss(item);
    },
    // She answered the agent in this terminal, or looks at it: its pop-up has nothing more to say.
    answered(windowId, id) {
      for (const item of waits()) if (item.win.id === windowId && item.id === id) alerts.delete(item.key);
      if (shown && !alerts.has(shown.key) || WAITS.has(shown?.kind)) void render();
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
      clearTimeout(fitLate);
      alerts.clear();
      popup?.destroy();
    },
  };
}

module.exports = { createTerminalNotifications };
