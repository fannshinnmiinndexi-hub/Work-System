// The clear layer that shows a Work menu above a MiniBrowser page: it only receives
// the menu and reports the chosen row.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('menuOverlay', {
  onShow: (cb) => ipcRenderer.on('menu:show', (_e, data) => cb(data)),
  choose: (index) => ipcRenderer.send('menu:choose', index),
});
