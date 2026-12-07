'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('computerApproval', {
  onShow: fn => ipcRenderer.on('computer-approval:show', (_event, data) => fn(data)),
  answer: (id, allow) => ipcRenderer.send('computer-approval:answer', id, allow === true),
  size: (id, height) => ipcRenderer.send('computer-approval:size', id, Number(height)),
});
