'use strict';

// Work Remote's direct-link helper (remote-direct.html): commands from main in, events out. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('direct', {
  onCommand: cb => ipcRenderer.on('direct:command', (_event, command) => cb(command)),
  emit: event => ipcRenderer.send('direct:event', event),
});
