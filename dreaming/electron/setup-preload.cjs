'use strict';
// The memory setup window's only way to the main process (setup-window.cjs).
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld('setup', {
  list: () => call('setup:list'),
  add: () => call('setup:add'),
  make: () => call('setup:new'),
  prepare: folders => call('setup:prepare', folders),
  apply: folders => call('setup:apply', folders),
  openDreaming: folder => call('setup:open-dreaming', folder),
  close: () => call('setup:close'),
});
