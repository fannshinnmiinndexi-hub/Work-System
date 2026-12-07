'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('computerControl', {
  onShow: fn => ipcRenderer.on('computer-control:show', (_event, data) => fn(data)),
  stop: key => ipcRenderer.send('computer-control:stop', Number(key)),
  size: height => ipcRenderer.send('computer-control:size', Number(height)),
});
