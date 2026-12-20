const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (ch, cb) => { const f = (_e, ...a) => cb(...a); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };

contextBridge.exposeInMainWorld('cw', {
  remote: {
    ...Object.fromEntries(['accounts', 'accountFor', 'history', 'createAccount', 'share', 'stopSharing',
      'changePassword', 'deleteAccount', 'forget', 'login', 'disconnect', 'keepWaiting', 'state', 'view', 'settings', 'saveSettings',
      'createNetwork', 'joinNetwork', 'leaveNetwork', 'download', 'cancelDownload', 'showDownload', 'downloadFolder', 'chooseDownloads', 'upload', 'cancelUpload', 'chooseUploads', 'previewUrl', 'browser', 'say', 'talk', 'typing', 'control', 'hostView',
      'talkSend', 'talkPaste', 'talkCancel', 'talkChoose', 'talkOpen', 'talkShow', 'talkFolder', 'talkChooseFolder', 'talkOpenFolder']
      .map(name => [name, (...args) => ipcRenderer.invoke('remote:' + name, ...args)])),
    shareAtSignIn: () => ipcRenderer.invoke('remote:shareAtSignIn'), // this window was opened at sign-in to share its folder
    pointer: (p) => ipcRenderer.send('remote:pointer', p), // this window's pointer, for the other PC (pointer.js)
    onPointer: cb => on('remote:pointer', cb), // the other PC's
    onTalkFile: cb => on('remote:talk-file', cb), // a file in the chat: its progress, done, failed
    onState: cb => on('remote:state', cb),
    onDownload: cb => on('remote:download', cb),
    onUpload: cb => on('remote:upload', cb),
    onSnapshot: cb => on('remote:snapshot', cb),
    onTalk: cb => on('remote:talk', cb),
    onControl: cb => on('remote:control', cb), // control asked for, or refused (3.1.2)
    onHostView: cb => on('remote:host-view', cb), // the host's window, while it has control
  },
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
    close: () => ipcRenderer.send('win:close'),
    cancelClose: () => ipcRenderer.send('win:cancel-close'),
    onCloseRequested: (cb) => on('win:close-requested', cb),
    confirmClose: (files) => ipcRenderer.invoke('win:confirm-close', files),
    zoom: (step) => ipcRenderer.send('win:zoom', step),
    isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
    onState: (cb) => on('win:state', cb),
    textZoomMode: (enabled, level) => ipcRenderer.invoke('win:text-zoom-mode', enabled, level),
    onTextZoom: (cb) => on('win:text-zoom', cb),
    book: (enabled) => ipcRenderer.invoke('win:book', enabled),
    onBook: (cb) => on('win:book', cb),
    onToggleBars: (cb) => on('win:toggle-bars', cb),
    pin: () => ipcRenderer.invoke('win:pin'),
    onPinned: (cb) => on('win:pinned', cb),
    // Hidden bars: the main process watches the top edge, also above a MiniBrowser page.
    barsHidden: (hidden, height) => ipcRenderer.send('win:bars-hidden', hidden, height),
    onPeek: (cb) => on('win:peek', cb),
  },
  // A Work menu drawn above a MiniBrowser page; resolves to the chosen row, or null.
  menu: { show: (data) => ipcRenderer.invoke('menu:overlay', data) },
  agents: { status: () => ipcRenderer.invoke('agents:status'), set: (name, action, server) => ipcRenderer.invoke('agents:set', name, action, server) },
  // Where a panel an agent uses is, for the border around it (agent-panels.js, agent-frame.cjs).
  agentPanel: (name, rect) => ipcRenderer.send('agent:panel', name, rect),
  // Agent tools' switch: work_session for agents outside Work's terminals (agent-sessions.cjs).
  sessions: { outside: () => ipcRenderer.invoke('sessions:outside'), setOutside: (on) => ipcRenderer.invoke('sessions:set-outside', on === true) },
  computer: {
    status: () => ipcRenderer.invoke('computer:status'), set: (on) => ipcRenderer.invoke('computer:set', on === true),
    clearApprovals: () => ipcRenderer.invoke('computer:clear-approvals'),
    settings: () => ipcRenderer.invoke('computer:settings'), setSettings: (patch) => ipcRenderer.invoke('computer:set-settings', patch),
    runningApps: () => ipcRenderer.invoke('computer:running-apps'),
    log: () => ipcRenderer.invoke('computer:log'), clearLog: () => ipcRenderer.invoke('computer:clear-log'),
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    setState: (patch) => ipcRenderer.invoke('state:set', patch),
    openWindow: (folder, opts) => ipcRenderer.invoke('app:open-window', folder, opts),
    onChat: (cb) => on('app:chat', cb),
    chatBusy: (n) => ipcRenderer.send('app:chat-busy', n),
    chatShown: () => ipcRenderer.send('app:chat-shown'), // the conversation asked for is drawn: the window can show
    units: () => ipcRenderer.invoke('app:units'),
    // Start Work when she signs in to Windows (sign-in.cjs).
    signIn: () => ipcRenderer.invoke('app:sign-in'), setSignIn: (on) => ipcRenderer.invoke('app:set-sign-in', on === true),
    // What it does then: { on, show, remoteShow, accounts }; the patch is { show }, { remoteShow } or { account, share }.
    signInOptions: () => ipcRenderer.invoke('app:sign-in-options'), setSignInOptions: (patch) => ipcRenderer.invoke('app:set-sign-in-options', patch),
    // The task list's switch: agents may do all she can in it (tasks.cjs; null when there is no list).
    taskAgents: () => ipcRenderer.invoke('tasks:agents'), setTaskAgents: (on) => ipcRenderer.invoke('tasks:set-agents', on === true),
    defaultApps: () => ipcRenderer.invoke('app:default-apps'),
    onUnits: (cb) => on('app:units', cb),
    onOpenFile: (cb) => on('app:open-file', cb),
    onToast: (cb) => on('app:toast', cb),
    // --remote on a folder whose window is already open: show Work Remote there.
    onRemote: (cb) => on('app:remote', cb),
    // Light/dark set from MiniBrowser (or another Work window).
    onTheme: (cb) => on('app:theme', cb),
    dictate: () => ipcRenderer.invoke('dictation:start'),
  },
  fs: {
    pickFolder: () => ipcRenderer.invoke('fs:pick-folder'),
    readdir: (d) => ipcRenderer.invoke('fs:readdir', d),
    listAll: (root) => ipcRenderer.invoke('fs:list-all', root),
    search: (root, q) => ipcRenderer.invoke('fs:search', root, q),
    read: (f) => ipcRenderer.invoke('fs:read', f),
    readPiece: (f, offset, length) => ipcRenderer.invoke('fs:read-piece', f, offset, length),
    kinds: (paths) => ipcRenderer.invoke('fs:kinds', paths),
    write: (f, c, revision) => ipcRenderer.invoke('fs:write', f, c, revision),
    saveCopy: (f, c) => ipcRenderer.invoke('fs:save-copy', f, c),
    create: (f, isDir) => ipcRenderer.invoke('fs:create', f, isDir),
    rename: (f, name) => ipcRenderer.invoke('fs:rename', f, name),
    trash: (f) => ipcRenderer.invoke('fs:trash', f),
    place: (f, dir, copy) => ipcRenderer.invoke('fs:place', f, dir, copy),
    moveTo: (f, to) => ipcRenderer.invoke('fs:move-to', f, to),
    restore: (paths) => ipcRenderer.invoke('fs:restore', paths),
    pathForFile: (file) => webUtils.getPathForFile(file),
    watch: (root) => ipcRenderer.send('fs:watch', root),
    onChanged: (cb) => on('fs:changed', cb),
    onTreeAction: (cb) => on('fs:tree-action', cb),
    reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
    contextMenu: (p, root, info) => ipcRenderer.send('fs:context-menu', p, root, info),
    tabMenu: (p, root, hasText, kept, tabCount, hasRight) => ipcRenderer.send('fs:tab-menu', p, root, hasText, kept, tabCount, hasRight),
    onTabAction: (cb) => on('fs:tab-action', cb),
    openExternal: (p) => ipcRenderer.invoke('fs:open-external', p),
  },
  claudeManager: {
    load: () => ipcRenderer.invoke('claude-manager:load'),
    launch: (config, size, session) => ipcRenderer.invoke('claude-manager:launch', config, size, session),
    savePreset: (preset) => ipcRenderer.invoke('claude-manager:save', preset),
    replaceMode: (preset) => ipcRenderer.invoke('claude-manager:replace', preset),
    createPrompt: (request) => ipcRenderer.invoke('claude-manager:create-prompt', request),
    commands: () => ipcRenderer.invoke('claude-manager:commands'),
    createCommand: (request) => ipcRenderer.invoke('claude-manager:create-command', request),
    renameMode: (request) => ipcRenderer.invoke('claude-manager:rename-mode', request),
    deleteMode: (request) => ipcRenderer.invoke('claude-manager:delete-mode', request),
    renameCommand: (request) => ipcRenderer.invoke('claude-manager:rename-command', request),
    deleteCommand: (request) => ipcRenderer.invoke('claude-manager:delete-command', request),
  },
  // Chat: Claude Code's conversations for this window's folder, read-only.
  chat: {
    // account: Claude Code's profile, '' (~/.claude) or 'claudee' (~/.claudee).
    list: (account, folder) => ipcRenderer.invoke('chat:list', account, folder),
    find: (id) => ipcRenderer.invoke('chat:find', id), // a conversation by its ID: { id, folder, account, entry } or null
    read: (id, from, account) => ipcRenderer.invoke('chat:read', id, from, account),
    usage: (account) => ipcRenderer.invoke('chat:usage', account),
    commands: (account) => ipcRenderer.invoke('chat:commands', account), // her skills and commands, her plugins'
    settings: (account) => ipcRenderer.invoke('chat:settings', account),
    // Claude Code's plugins and MCP servers (the + menu's cards); changes go to its own settings.
    plugins: (account) => ipcRenderer.invoke('chat:plugins', account),
    pluginsAvailable: (account) => ipcRenderer.invoke('chat:plugins-available', account),
    plugin: (account, action, id) => ipcRenderer.invoke('chat:plugin', account, action, id), // enable, disable, install, uninstall
    servers: (account) => ipcRenderer.invoke('chat:servers', account),
    server: (account, name, on) => ipcRenderer.invoke('chat:server', account, name, on === true),
    image: (bytes) => ipcRenderer.invoke('chat:image', bytes), // a PNG's bytes -> its temp path, or null
    keepAwake: (on) => ipcRenderer.invoke('chat:keep-awake', on === true), // the computer doesn't sleep while Claude works
    // General settings from the .dreaming over this window's folder: { dir, settings } (dir null when none).
    profile: () => ipcRenderer.invoke('chat:profile'),
    // Work Chat Android: its download page on the home network (phone.cjs).
    phone: { status: () => ipcRenderer.invoke('phone:status'), set: (on) => ipcRenderer.invoke('phone:set', !!on),
      // Its accounts (Settings › Remote's manager).
      accounts: () => ipcRenderer.invoke('phone:accounts'), saveAccount: (a) => ipcRenderer.invoke('phone:account-save', a),
      deleteAccount: (id) => ipcRenderer.invoke('phone:account-delete', id), signOut: (id, phoneId) => ipcRenderer.invoke('phone:sign-out', id, phoneId) },
    setProfile: (patch) => ipcRenderer.invoke('chat:set-profile', patch),
  },
  pty: {
    attach: (id) => ipcRenderer.send('pty:attach', id),
    alive: (ids) => ipcRenderer.invoke('pty:alive', ids),
    spawn: (opts) => ipcRenderer.invoke('pty:spawn', opts),
    clipboard: (id, mode) => ipcRenderer.invoke('pty:clipboard', id, mode),
    write: (id, d) => ipcRenderer.send('pty:write', id, d),
    resize: (id, c, r) => ipcRenderer.send('pty:resize', id, c, r),
    kill: (id) => ipcRenderer.send('pty:kill', id),
    onData: (cb) => on('pty:data', cb),
    onExit: (cb) => on('pty:exit', cb),
    notify: (id, title, kind, inView, chat) => ipcRenderer.send('pty:notify', id, title, kind, inView === true, chat === true),
    // The agent alerted for was answered, or its terminal is in view: the pop-up goes.
    answered: (id, looking) => ipcRenderer.send('pty:answered', id, looking === true),
    onOpen: (cb) => on('pty:open', cb),
    onRing: (cb) => on('pty:ring', cb), // a terminal's pop-up came up: Chat's sound, by her settings
  },
  browser: {
    sets: (value) => ipcRenderer.send('browser:sets', value),
    devTools: (id) => ipcRenderer.send('browser:devtools', id),
    view: (action, id, value, focus) => ipcRenderer.invoke('browser:view', action, id, value, focus),
    place: (id, rect, selected) => ipcRenderer.send('browser:place', id, rect, selected),
    onState: (cb) => on('browser:view-state', cb),
    onOpenTab: (cb) => on('browser:open-tab', cb),
  },
  // Dreaming, the memory app: its own window (beside MiniBrowser's in the … menus).
  dreaming: { open: () => ipcRenderer.invoke('dreaming:open') },
  miniBrowser: {
    native: (action, args) => ipcRenderer.invoke('mini-browser:native', action, args),
    placeNative: (id, rect, selected) => ipcRenderer.send('mini-browser:native-place', id, rect, selected),
    onNativeState: (cb) => on('mini-browser:native-state', cb),
    onNativeMoved: (cb) => on('mini-browser:native-moved', cb),
    onNativeReturned: (cb) => on('mini-browser:native-returned', cb),
    onNativeSelect: (cb) => on('mini-browser:native-select', cb),
  },
  servers: {
    list: () => ipcRenderer.invoke('servers:list'),
    start: (name) => ipcRenderer.invoke('servers:start', name),
    stop: (name) => ipcRenderer.invoke('servers:stop', name),
    ensureFile: (wanted) => ipcRenderer.invoke('servers:ensure-file', wanted),
  },
});
