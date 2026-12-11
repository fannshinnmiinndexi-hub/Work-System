'use strict';
// The task list's window and its pop-ups (tasks.cjs): the list's calls, its window, and what Work sends them.
const { contextBridge, ipcRenderer } = require('electron');
const on = (channel, fn) => ipcRenderer.on(channel, (_e, value) => fn(value));
contextBridge.exposeInMainWorld('tasks', {
  board: () => ipcRenderer.invoke('tasks:board'),
  colours: () => ipcRenderer.invoke('tasks:colours'),
  call: (name, args) => ipcRenderer.invoke('tasks:call', name, args),
  run: (id, due) => ipcRenderer.invoke('tasks:run', id, due),
  check: (id) => ipcRenderer.invoke('tasks:check', id),
  open: (folder, conversation) => ipcRenderer.invoke('tasks:open', folder, conversation),
  pickFolder: () => ipcRenderer.invoke('tasks:pick-folder'),
  pickSound: () => ipcRenderer.invoke('tasks:pick-sound'),
  soundUrl: (sound) => ipcRenderer.invoke('tasks:sound-url', sound),
  window: (what) => ipcRenderer.invoke('tasks:window', what),
  popup: (action) => ipcRenderer.invoke('tasks:popup', action),
  fit: (height) => ipcRenderer.invoke('tasks:popup-fit', height),
  onBoard: (fn) => on('tasks:board', fn),
  onColours: (fn) => on('tasks:colours', fn),
  onPopup: (fn) => on('tasks:popup', fn),
});
