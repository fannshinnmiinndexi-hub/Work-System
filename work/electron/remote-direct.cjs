'use strict';

// Direct links for Work Remote, the RustDesk way: after a login over the relay, the two PCs try
// a WebRTC data channel between them, and the session moves onto it if it opens. WebRTC lives in
// the renderer, so the connections run in one hidden, sandboxed helper window
// (remote-direct.html), created on first use and closed when no link needs it.
//
// open({ role, iceServers, maxFrame, onSignal, onOpen, onMessage, onClose }) returns
// { signal(data), send(frame), close() }. role is 'offer' (the client) or 'answer' (the host).
// Work Chat Android's line uses it too (phone.cjs), the phone making the offer.
const path = require('node:path');
const { BrowserWindow, ipcMain } = require('electron');

function createDirect() {
  const links = new Map(); // id -> handlers
  let win = null;
  let ready = null;
  let next = 0;
  let idle;

  function helper() {
    clearTimeout(idle);
    if (win && !win.isDestroyed()) return ready;
    const current = win = new BrowserWindow({
      show: false, width: 200, height: 100, skipTaskbar: true, focusable: false,
      webPreferences: {
        preload: path.join(__dirname, 'remote-direct-preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      },
    });
    current.webContents.on('will-navigate', event => event.preventDefault());
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('render-process-gone', () => current.destroy());
    current.on('closed', () => {
      if (win !== current) return;
      win = null;
      for (const id of [...links.keys()]) ended(id);
    });
    ready = current.loadFile(path.join(__dirname, 'remote-direct.html'));
    return ready;
  }
  function command(message) {
    helper().then(() => { if (win && !win.isDestroyed()) win.webContents.send('direct:command', message); })
      .catch(() => ended(message.id));
  }
  function ended(id) {
    const link = links.get(id);
    if (!link) return;
    links.delete(id);
    link.onClose();
    if (!links.size) {
      clearTimeout(idle);
      idle = setTimeout(() => { if (!links.size && win && !win.isDestroyed()) win.destroy(); }, 5000);
      idle.unref?.();
    }
  }

  const listener = (event, message) => {
    if (!win || event.sender !== win.webContents || !message || typeof message !== 'object') return;
    const link = links.get(message.id);
    if (!link) return;
    if (message.type === 'signal') link.onSignal(message.data);
    else if (message.type === 'open') link.onOpen();
    else if (message.type === 'message' && typeof message.data === 'string') link.onMessage(message.data);
    else if (message.type === 'closed') ended(message.id);
  };
  ipcMain.on('direct:event', listener);

  return {
    open({ role, iceServers, maxFrame, onSignal, onOpen, onMessage, onClose }) {
      const id = ++next;
      links.set(id, { onSignal, onOpen, onMessage, onClose });
      command({ type: 'create', id, role, iceServers, maxFrame });
      return {
        signal: data => { if (links.has(id)) command({ type: 'signal', id, data }); },
        send: frame => {
          if (!links.has(id)) return Promise.reject(new Error('The direct link is closed.'));
          command({ type: 'send', id, frame });
          return Promise.resolve();
        },
        close: () => { if (links.has(id)) { command({ type: 'close', id }); ended(id); } },
      };
    },
    shutdown() {
      ipcMain.removeListener('direct:event', listener);
      for (const id of [...links.keys()]) ended(id);
      clearTimeout(idle);
      if (win && !win.isDestroyed()) win.destroy();
      win = null;
    },
  };
}

module.exports = { createDirect };
