'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('terminalNotification', {
  onShow: fn => ipcRenderer.on('terminal-notification:show', (_event, data) => fn(data)),
  action: name => ipcRenderer.send('terminal-notification:action', name),
  fit: height => ipcRenderer.send('terminal-notification:fit', height), // what it says, measured
});
