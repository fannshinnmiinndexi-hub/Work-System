'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('miniBrowser', Object.freeze({
  getState: () => ipcRenderer.invoke('browser:state'),
  navigate: (address) => ipcRenderer.invoke('browser:navigate', address),
  openInWork: id => ipcRenderer.invoke('browser:open-in-work', id),
  back: () => ipcRenderer.invoke('browser:action', 'back'),
  forward: () => ipcRenderer.invoke('browser:action', 'forward'),
  reload: () => ipcRenderer.invoke('browser:action', 'reload'),
  retry: () => ipcRenderer.invoke('browser:action', 'retry'),
  pin: () => ipcRenderer.invoke('browser:action', 'pin'),
  pageDark: () => ipcRenderer.invoke('browser:action', 'page-dark'),
  home: () => ipcRenderer.invoke('browser:action', 'home'),
  bookmark: () => ipcRenderer.invoke('browser:action', 'bookmark'),
  toggleUI: () => ipcRenderer.invoke('browser:action', 'toggle-ui'),
  resizePreset: preset => ipcRenderer.invoke('browser:action', preset === 'phone' ? 'phone-size' : 'film-size'),
  minimize: () => ipcRenderer.invoke('browser:action', 'minimize'),
  maximize: () => ipcRenderer.invoke('browser:action', 'maximize'),
  close: () => ipcRenderer.invoke('browser:action', 'close'),
  restoreTabs: () => ipcRenderer.invoke('browser:action', 'restore-tabs'),
  dismissRestore: () => ipcRenderer.invoke('browser:action', 'dismiss-restore'),
  newTab: () => ipcRenderer.invoke('browser:tab', 'new'),
  tab: (command, id) => ipcRenderer.invoke('browser:tab', command, id),
  ui: (command, value) => ipcRenderer.invoke('browser:ui', command, value),
  suggest: (text, anchor) => ipcRenderer.invoke('browser:suggest', text, anchor),
  password: (command, id) => ipcRenderer.invoke('browser:password', command, id),
  form: (command, id) => ipcRenderer.invoke('browser:form', command, id),
  clearData: (choices) => ipcRenderer.invoke('browser:clear-data', choices),
  selectTab: (id) => ipcRenderer.invoke('browser:tab', 'select', id),
  closeTab: (id) => ipcRenderer.invoke('browser:tab', 'close', id),
  find: (command, text) => ipcRenderer.invoke('browser:find', command, text),
  zoom: (command) => ipcRenderer.invoke('browser:zoom', command),
  download: (command, id) => ipcRenderer.invoke('browser:download', command, id),
  downloadsPanel: (open) => ipcRenderer.invoke('browser:downloads-panel', open),
  startTabDrag: (id) => ipcRenderer.invoke('browser:tab-drag-start', id),
  endTabDrag: (token, cancel) => ipcRenderer.invoke('browser:tab-drag-end', token, cancel),
  holdChrome: (hold) => ipcRenderer.invoke('browser:chrome-hold', hold),
  peekBars: () => ipcRenderer.invoke('browser:bars-peek'),
  barsPainted: (token) => ipcRenderer.invoke('browser:bars-painted', token),
  addBookmark: (address, title) => ipcRenderer.invoke('browser:bookmark', 'add', address, title),
  removeBookmark: (address) => ipcRenderer.invoke('browser:bookmark', 'remove', address),
  editBookmark: (original, address, title) => ipcRenderer.invoke('browser:bookmark', 'edit', original, address, title),
  reorderBookmarks: (urls) => ipcRenderer.invoke('browser:bookmark', 'reorder', urls),
  reorderProfiles: (ids) => ipcRenderer.invoke('browser:profile', 'reorder', ids),
  createProfile: (name) => ipcRenderer.invoke('browser:profile', 'create', null, name),
  switchProfile: (id) => ipcRenderer.invoke('browser:profile', 'switch', id),
  renameProfile: (id, name) => ipcRenderer.invoke('browser:profile', 'rename', id, name),
  setProfilePicture: (id, picture) => ipcRenderer.invoke('browser:profile', 'picture', id, picture),
  deleteProfile: (id) => ipcRenderer.invoke('browser:profile', 'delete', id),
  profilePanel: (open, height) => ipcRenderer.invoke('browser:profile-panel', open, height),
  sitePanel: (open) => ipcRenderer.invoke('browser:site-panel', open),
  respondPermission: (...args) => ipcRenderer.invoke('browser:permission-response', ...args),
  updatePermission: (...args) => ipcRenderer.invoke('browser:permission-update', ...args),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onFocusAddress: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('browser:focus-address', listener);
    return () => ipcRenderer.removeListener('browser:focus-address', listener);
  },
  onFocusFind: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('browser:focus-find', listener);
    return () => ipcRenderer.removeListener('browser:focus-find', listener);
  }
}));

// Native file drops are accepted by browser chrome, not by website frames. A
// site can still handle its own file drops normally (e.g. an upload form).
window.addEventListener('dragover', event => {
  if (event.isTrusted && event.dataTransfer?.types.includes('Files')) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
});
window.addEventListener('drop', event => {
  if (!event.isTrusted || !event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  const files = Array.from(event.dataTransfer.files, file => webUtils.getPathForFile(file)).filter(Boolean);
  if (files.length) ipcRenderer.invoke('browser:drop-files', files).catch(() => {});
});
