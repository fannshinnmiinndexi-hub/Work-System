// Dreaming's page sees only this: window controls, the shared light/dark choice, its own saved
// preferences and layout, and calls to the memory (checked again in the main process).
const { contextBridge, ipcRenderer } = require('electron');

const on = (ch, cb) => { const f = (_e, ...a) => cb(...a); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };

contextBridge.exposeInMainWorld('dg', {
  info: () => ipcRenderer.invoke('dg:info'),
  call: (name, args) => ipcRenderer.invoke('dg:call', name, args),
  pickMemory: () => ipcRenderer.invoke('dg:pick-memory'),
  restartMemory: () => ipcRenderer.invoke('dg:restart-memory'),
  memorySetup: () => ipcRenderer.invoke('dg:memory-setup'),
  openFolder: (which) => ipcRenderer.invoke('dg:open-folder', which),
  setTheme: (theme) => ipcRenderer.invoke('dg:theme', theme),
  savePrefs: (prefs) => ipcRenderer.invoke('dg:prefs', prefs),
  onTheme: (cb) => on('dg:theme', cb),
  menu: (items) => ipcRenderer.invoke('dg:menu', items),
  file: (action, area, rel) => ipcRenderer.invoke('dg:file', action, area, rel),
  profileEntries: () => ipcRenderer.invoke('dg:profile-entries'),
  image: (area, rel) => ipcRenderer.invoke('dg:image', area, rel),
  thumbs: (area, rel) => ipcRenderer.invoke('dg:thumbs', area, rel),
  text: (area, rel) => ipcRenderer.invoke('dg:text', area, rel),
  book: (on) => ipcRenderer.invoke('dg:book', on),
  onBook: (cb) => on('dg:book', cb),
  textZoomMode: (on, level) => ipcRenderer.invoke('dg:text-zoom-mode', on, level),
  onTextZoom: (cb) => on('dg:text-zoom', cb),
  onMemory: (cb) => on('dg:memory', cb),
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
    close: () => ipcRenderer.send('win:close'),
    pin: () => ipcRenderer.invoke('dg:pin'),
    onState: (cb) => on('win:state', cb),
  },
});
