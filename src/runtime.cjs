'use strict';

const { app, BrowserWindow, ipcMain, protocol, session, screen, safeStorage, Tray, Menu, dialog, webContents, net, shell } = require('electron');
const appIcons = require('./app-icons.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { BookmarkStore } = require('./bookmarks.cjs');
const { ProfileStore } = require('./profiles.cjs');
const { PermissionManager } = require('./permissions.cjs');
const { BookmarkIcons } = require('./bookmark-icons.cjs');
const { rasterizeIcon } = require('./icon-decoder.cjs');
const { Downloads } = require('./downloads.cjs');
const { TabRestore } = require('./tab-restore.cjs');
const { ProfileData } = require('./profile-data.cjs');
const { PasswordStore, loginOrigin } = require('./passwords.cjs');
const { FormStore } = require('./autofill.cjs');
const { isWebUrl, isPageUrl, isPlainTextFile } = require('./navigation.cjs');
const { setPageTheme } = require('./page-theme.cjs');
const { profileCommands } = require('./profile-commands.cjs');
const { tabDrag } = require('./tab-drag.cjs');
const { DEFAULT_APPS, externalApps } = require('./external-apps.cjs');
const { FILE_GROUPS, localFileUrl, previewText, previewSvg, isSvgFile } = require('./local-files.cjs');

function startMiniBrowser({ dataDirectory, testing: hidden, installed, work: workHost, openInitialWindow, initialUrl, initialFile, initialTerminal = 0 }) {
const moveToWork = workHost.moveToWork;
if (hidden) { const directory = path.join(dataDirectory, 'downloads'); fs.mkdirSync(directory, { recursive: true }); app.setPath('downloads', directory); }
const profiles = new ProfileStore(dataDirectory, hidden);
if (profiles.recoveryRoot) dataDirectory = profiles.directory;
const restoredTabs = new TabRestore(profiles);
profiles.cleanupDeleted();

// Electron takes one call for the whole app: MiniBrowser's scheme and those Work asks for.
protocol.registerSchemesAsPrivileged([
  { scheme: 'mini', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ...(workHost?.schemes || []),
]);

const { createBrowserWindow, defaultBounds } = require('./browser-window.cjs');

const windows = new Map();
let iconDecoderReady, lastFocusedWindow;
const bookmarkStores = new Map();
const dataStores = new Map(), passwordStores = new Map(), formStores = new Map();
let tray, ensureTray = () => {};
function dataFor(id) {
  if (!dataStores.has(id)) dataStores.set(id, new ProfileData(profiles.bookmarkDirectory(id)));
  return dataStores.get(id);
}
function passwordsFor(id) {
  if (!passwordStores.has(id)) passwordStores.set(id, new PasswordStore(profiles.bookmarkDirectory(id), safeStorage));
  return passwordStores.get(id);
}
function formsFor(id) {
  if (!formStores.has(id)) formStores.set(id, new FormStore(profiles.bookmarkDirectory(id), safeStorage));
  return formStores.get(id);
}
const configuredSessions = new WeakSet();
// While a profile action or a tab move runs, windows and other moves wait.
const busy = { profiles: false };
let quitting = false;
// Light/dark (sun/moon button) is one choice shared with Work: either app's button sets it, and
// both follow (src/page-theme.cjs). Work keeps the choice.
const isDark = () => workHost.theme.get().theme === 'dark';
// Before 2.1 MiniBrowser kept its own choice; bring it over once if Work has none yet.
if (workHost.theme.saved() === undefined) {
  try { if (JSON.parse(fs.readFileSync(path.join(dataDirectory, 'appearance.json'), 'utf8')).pageDark === true) workHost.theme.set({ theme: 'dark' }); } catch {}
}
const pageTheme = content => setPageTheme(content, isDark());
workHost.theme.onChange(() => {
  for (const item of windows.values()) for (const tab of item.tabs.items) if (tab.mode === 'page') pageTheme(tab.content);
  for (const content of webContents.getAllWebContents()) if (content.miniBrowserOwnerTab) pageTheme(content);
  publishAll();
});
// Tabs and their pop-ups. The theme is set when a page starts loading, so it paints dark from the
// start, and again once it commits.
const themed = content => !!content.miniBrowserOwnerTab || !!ownerOf(content);
app.on('web-contents-created', (_event, content) => {
  content.on('did-start-navigation', (_e, _url, inPage, mainFrame) => { if (mainFrame && !inPage && themed(content)) pageTheme(content); });
  content.on('did-navigate', () => { if (themed(content)) pageTheme(content); });
});
// Tray Exit while Work (sharing this process) has windows: only MiniBrowser's windows close.
let exitingMini = false;
function saveForRestore() {
  for (const id of openProfiles()) {
    const group = [...windows.values()].filter(item => item.profileId === id);
    restoredTabs.save(id, group, group.find(item => item.window.isFocused()) || group.at(-1));
  }
  for (const data of dataStores.values()) { try { data.flush(); } catch (error) { console.error('Could not save history:', error.message); } }
}
function exitMini() {
  if (!workHost?.hasWindows?.()) { app.quit(); return; }
  saveForRestore();
  exitingMini = true;
  tray?.destroy(); tray = null;
  for (const item of [...windows.values()]) if (!item.window.isDestroyed()) item.window.close();
  if (!windows.size) exitingMini = false;
}
app.on('before-quit', () => {
  if (quitting) return;
  if (!exitingMini) saveForRestore();
  quitting = true;
});
function openProfiles() { return [...new Set([...windows.values()].map((item) => item.profileId))]; }
function publishAll() { for (const controller of windows.values()) controller.publish(); }
function iconDecoder() {
  if (!iconDecoderReady) {
    // Dreaming and Work can start without a MiniBrowser window or a bookmark to decode.
    const window = new BrowserWindow({ show: false, width: 1, height: 1, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, devTools: false } });
    const content = window.webContents;
    content.setWindowOpenHandler(() => ({ action: 'deny' }));
    content.on('will-navigate', event => { if (event.url !== 'mini://icon-decoder/') event.preventDefault(); });
    content.on('will-attach-webview', event => event.preventDefault());
    content.setBackgroundThrottling(false);
    window.once('closed', () => { iconDecoderReady = null; });
    iconDecoderReady = window.loadURL('mini://icon-decoder/').then(() => content).catch(error => {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    });
  }
  return iconDecoderReady;
}
const icons = new BookmarkIcons(publishAll, { renderImage: async (browsingSession, source) => {
  const content = await iconDecoder();
  if (content.isDestroyed()) return null;
  return content.executeJavaScript(`(${rasterizeIcon.toString()})(${JSON.stringify(source)})`);
} });
function bookmarksFor(id) {
  if (!bookmarkStores.has(id)) {
    const directory = profiles.bookmarkDirectory(id);
    fs.mkdirSync(directory, { recursive: true });
    bookmarkStores.set(id, new BookmarkStore(directory));
  }
  return bookmarkStores.get(id);
}
function ownerOf(content) {
  return [...windows.values()].find((controller) => controller.tabs.items.some((tab) => tab.content === content));
}
const downloads = new Downloads(content => {
  if (!content || content.isDestroyed()) return;
  const owner = ownerOf(content);
  if (owner) return owner;
  const parent = BrowserWindow.fromWebContents(content)?.getParentWindow();
  return [...windows.values()].find(item => item.window === parent);
});
const requestApp = externalApps({ app, dialog, shell });
function openApp(tab, content, url, details) {
  if (process.platform === 'win32') requestApp(tab, content, url, details).catch(() => {});
}
const access = new PermissionManager({ profiles, testing: hidden, ownerOf, publishAll,
  allWindows: () => [...windows.values()] });
function browsingSessionFor(id) {
  const browsingSession = session.fromPartition(profiles.partition(id));
  if (!configuredSessions.has(browsingSession)) {
    configuredSessions.add(browsingSession);
    const userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
    browsingSession.setUserAgent(userAgent, 'en-US,en');
    browsingSession.setSpellCheckerLanguages(['en-US']);
    // Native popup documents can initialize before their WebContents UA override.
    app.userAgentFallback = userAgent;
    browsingSession.setPermissionCheckHandler((...args) => access.check(id, ...args));
    browsingSession.setPermissionRequestHandler((content, permission, callback, details) => {
      if (permission !== 'openExternal') return access.request(id, content, permission, callback, details);
      callback(false); // Never let Chromium launch an external handler directly.
      if (!content || content.isDestroyed() || !details?.requestingUrl) return;
      const tab = content.miniBrowserOwnerTab || ownerOf(content)?.tabs.items.find(tab => tab.content === content);
      if (tab && ownerOf(tab.content)?.profileId === id) {
        openApp(tab, content, details.externalURL, details);
      }
    });
    browsingSession.setDisplayMediaRequestHandler((request, callback) => access.share(id, request, callback));
    browsingSession.setDevicePermissionHandler(() => false);
    browsingSession.on('will-download', (event, item, content) => downloads.start(id, event, item, content));
    // Local Markdown and other text files open as plain text instead of downloading.
    browsingSession.protocol.handle('file', async (request) => {
      const forward = () => net.fetch(request, { bypassCustomProtocolHandlers: true });
      try {
        if (isPlainTextFile(request.url)) return await previewText(request.url);
        if (isSvgFile(request.url)) return await previewSvg(request.url, forward);
        return forward();
      } catch {
        return new Response('File could not be opened.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    });
  }
  return browsingSession;
}
function windowBounds(origin, point) {
  // A launch: the default 3:4 window, centred on the screen under the cursor (not the last size).
  if (!origin && !point) {
    if (hidden) return {};
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    return defaultBounds({ x: area.x + area.width / 2, y: area.y + area.height / 2 });
  }
  const previous = origin?.window.getNormalBounds() || { width: 480, height: 640, x: 80, y: 80 };
  const area = screen.getDisplayNearestPoint(point || { x: previous.x, y: previous.y }).workArea;
  const width = Math.min(previous.width, area.width), height = Math.min(previous.height, area.height);
  return { width, height,
    x: Math.max(area.x, Math.min(point ? point.x - 70 : previous.x + 28, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(point ? point.y - 44 : previous.y + 28, area.y + area.height - height)) };
}
function openInTabs(item, urls) {
  for (const url of urls) {
    const tab = item.tabs.active;
    if (tab && tab.mode === 'welcome' && !tab.url && !tab.workDock) item.tabs.load(url, tab);
    else item.tabs.create(url);
  }
}
async function openLocalFiles(item, paths) {
  try {
    if (item.busy() || !Array.isArray(paths) || paths.length > 20) throw new Error('Open up to 20 files at once.');
    const urls = await Promise.all(paths.map(localFileUrl));
    if (!item.window.isDestroyed() && !item.busy()) openInTabs(item, urls);
  } catch (error) {
    if (!item.window.isDestroyed() && item.tabs.active) {
      item.tabs.active.notice = error.message;
      item.tabs.changed();
    }
  }
}
const filePickers = new WeakSet();
async function pickLocalFiles(item) {
  if (filePickers.has(item) || item.busy()) return;
  filePickers.add(item);
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(item.window, {
      title: 'Open local files', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Supported files', extensions: FILE_GROUPS.flatMap(group => group.extensions) }, ...FILE_GROUPS],
    });
    if (!canceled && !item.window.isDestroyed()) await openLocalFiles(item, filePaths);
  } finally { filePickers.delete(item); }
}
async function createWindow(id, origin, point, empty = false, bounds = windowBounds(origin, point), background = false) {
  ensureTray();
  let tabSaveTimer;
  const saveTabs = () => {
    if (tabSaveTimer) return;
    tabSaveTimer = setTimeout(() => {
      tabSaveTimer = null;
      const group = [...windows.values()].filter(item => item.profileId === id);
      restoredTabs.save(id, group, group.find(item => item.window.isFocused()) || group.at(-1));
    }, 900);
    tabSaveTimer.unref?.();
  };
  const controller = await createBrowserWindow({ profileId: id, bookmarks: bookmarksFor(id), profiles,
    data: dataFor(id), passwords: passwordsFor(id), forms: formsFor(id), quit: exitMini,
    browsingSession: browsingSessionFor(id), hidden, dataDirectory, bounds, empty, background,
    agentUse: () => !!workHost.agents?.on(),
    canOpenInWork: typeof moveToWork === 'function', pageDark: isDark, togglePageDark: () => workHost.theme.set({ theme: isDark() ? 'light' : 'dark' }),
    appearance: () => workHost.theme.get(),
    isBusy: () => busy.profiles, openProfiles, publishAll, access, icons, downloads, openApp, pickLocalFiles,
    // The last visible window hides to the tray instead of closing; others close as before.
    keepOnClose: (item) => !quitting && !exitingMini && (!hidden || process.env.MINI_BROWSER_TEST_KEEP_ON_CLOSE === '1') && ![...windows.values()].some(other => other !== item && !other.window.isDestroyed() && other.window.isVisible()),
    restore: !empty && !openProfiles().includes(id) ? restoredTabs.read(id) : null,
    onChanged: saveTabs,
    onClosing: (item) => {
      clearTimeout(tabSaveTimer); tabSaveTimer = null;
      try { dataFor(id).flush(); } catch (error) { console.error('Could not save history:', error.message); }
      if (!quitting && !exitingMini && item.tabs.items.length) restoredTabs.save(id,
        [...windows.values()].filter(other => other.profileId === id), item);
    },
    onCreated: (item) => {
      item.shellId = item.window.webContents.id; windows.set(item.shellId, item);
      item.window.webContents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape') drag.escape(item);
      });
    },
    onClosed: (item) => {
      downloads.close(item);
      windows.delete(item.shellId);
      if (!windows.size) { exitingMini = false; quitIfIdle(); }
      drag.forget(item);
      publishAll();
    },
    onFocused: (item) => {
      lastFocusedWindow = item;
      if (!quitting && !busy.profiles && profiles.active().id !== item.profileId) {
        try { profiles.select(item.profileId); } catch (error) { console.error(error.message); }
      }
    }
  });
  // A newly opened profile is the one restored on the next launch (not one opened for Work's tools).
  if (!background) profiles.select(id);
  publishAll();
  return controller;
}
// Closing the source panel refocuses its page, which on Windows reactivates the source window.
function bringToFront(target) {
  if (hidden || target.window.isDestroyed()) return;
  if (target.window.isMinimized()) target.window.restore();
  target.window.show(); target.window.moveTop(); target.window.focus();
}
const profileCommand = profileCommands({ windows, profiles, busy, createWindow, bringToFront, publishAll,
  stores: { data: dataStores, bookmarks: bookmarkStores, passwords: passwordStores, forms: formStores }, browsingSessionFor, access });
const drag = tabDrag({ windows, busy, createWindow, bringToFront, publishAll });
function caller(event) {
  const item = [...windows.values()].find(item => event.sender === item.window.webContents || event.sender === item.overlayContent || event.sender === item.barsContent);
  const expected = event.sender === item?.overlayContent ? 'mini://app/index.html?overlay=1' : event.sender === item?.barsContent ? 'mini://app/index.html?bars=1' : 'mini://app/index.html';
  if (!item || item.window.isDestroyed() || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== expected) {
    throw new Error('Untrusted browser request.');
  }
  return item;
}
// Her own use of a page from the bars: an agent there waits (Work's user-pause.cjs).
const USES = { navigate: true, tab: true, action: ['back', 'forward', 'reload', 'retry', 'home'] };
function handle(channel, callback) {
  ipcMain.handle(`browser:${channel}`, async (event, ...args) => {
    const source = caller(event);
    try { return await callback(source, ...args); }
    catch (error) { return { ok: false, error: error.message }; }
    finally {
      if (USES[channel] === true || USES[channel]?.includes(args[0])) { const page = source.tabs.active?.content; if (page) page.workUserAt = Date.now(); }
      for (const controller of windows.values()) controller.flush();
    }
  });
}
handle('state', (item) => { item.flush(); return item.state; });
handle('navigate', (item, address) => item.navigate(address));
if (moveToWork) handle('open-in-work', async (item, id) => {
  const tab = typeof id === 'string' ? item.tabs.get(id) : item.tabs.active;
  if (tab?.workDock?.recover) {
    tab.workDock.recover();
    return { ok: true };
  }
  if (!tab || tab.workDock || item.busy() || tab.mode !== 'page' || !isWebUrl(tab.content.getURL())) throw new Error('Open a website in this tab first.');
  if (tab !== item.tabs.active) item.tabs.select(tab.id);
  await moveToWork(tab);
  return { ok: true };
});
handle('action', (item, command) => item.action(command));
// Theme in the … menu: one colour theme for MiniBrowser and Work.
handle('tab', (item, command, id) => item.tabCommand(command, id));
handle('find', (item, ...args) => item.find(...args));
handle('zoom', (item, command) => item.zoom(command));
handle('download', (item, command, id) => downloads.command(item, command, id));
handle('downloads-panel', (item, open) => item.downloadPanel(open));
handle('bookmark', (item, ...args) => item.bookmark(...args));
handle('profile', profileCommand);
handle('profile-panel', (item, open, height) => item.panel(open, height));
handle('site-panel', (item, open) => item.accessPanel(open));
handle('permission-response', (item, ...args) => access.respond(item, ...args));
handle('permission-update', (item, ...args) => access.update(item, ...args));
handle('chrome-hold', (item, hold) => item.hold(hold));
handle('bars-peek', (item) => item.peekBars());
handle('bars-painted', (item, token) => item.barsPainted(token));
handle('tab-drag-start', drag.start);
handle('tab-drag-end', drag.finish);
handle('drop-files', (item, paths) => openLocalFiles(item, paths));
handle('ui', async (item, command, value) => {
  if (command === 'agent-use') { workHost.agents?.set(value === true); publishAll(); return { ok: true }; }
  if (command === 'open-file') { item.ui('close'); await pickLocalFiles(item); return { ok: true }; }
  if (command !== 'default-browser') return item.ui(command, value);
  item.ui('close');
  if (process.platform !== 'win32' || !installed) throw new Error('Install Work System to select MiniBrowser in Windows Default apps.');
  await shell.openExternal(DEFAULT_APPS);
  return { ok: true };
});
handle('suggest', (item, text, anchor) => item.suggest(text, anchor));
handle('password', (item, command, id) => item.password(command, id));
handle('form', (item, command, id) => item.form(command, id));
handle('clear-data', async (item, choices) => {
  const result = await item.clearData(choices);
  for (const other of windows.values()) if (other.profileId === item.profileId) other.resetPrivateData(choices);
  publishAll(); return result;
});
function pageCaller(event) {
  const item = ownerOf(event.sender), tab = item?.tabs.items.find(tab => tab.content === event.sender);
  if (!tab || item.busy() || item.tabs.active !== tab || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame
    || loginOrigin(event.senderFrame.url) !== loginOrigin(event.sender.getURL()) || !loginOrigin(event.sender.getURL())) return null;
  return { item, tab };
}
ipcMain.on('browser:login-submit', (event, login) => {
  const owner = pageCaller(event);
  if (!owner || !login || typeof login.username !== 'string' || login.username.length > 1024 || typeof login.password !== 'string' || !login.password || login.password.length > 8192) return;
  owner.tab.loginCandidate = { ...login, origin: loginOrigin(event.sender.getURL()), expires: Date.now() + 60000 };
});
// A submitted email or card: offered to save once the page reports again (gone on, or staying).
ipcMain.on('browser:form-submit', (event, submit) => {
  const owner = pageCaller(event);
  if (!owner || !submit || !['email', 'card', 'address'].includes(submit.kind)) return;
  const next = formsFor(owner.item.profileId).candidate(submit.kind, submit.value);
  if (next) owner.tab.formCandidates = [...(owner.tab.formCandidates || []).filter(c => c.kind !== next.kind), { ...next, origin: loginOrigin(event.sender.getURL()), expires: Date.now() + 60000 }];
});
ipcMain.on('browser:fill-focus', (event, info) => { const owner = pageCaller(event); if (owner && ['login', 'email', 'card', 'address'].includes(info?.kind)) owner.item.offerFill(owner.tab, info.kind); });
ipcMain.on('browser:login-page', (event, info) => { const owner = pageCaller(event); if (owner && info && typeof info.hasPassword === 'boolean') owner.item.loginPage(owner.tab, info); });
ipcMain.on('browser:page-activity', event => {
  const item = ownerOf(event.sender);
  if (item?.tabs.active?.content === event.sender && event.senderFrame === event.sender.mainFrame && isWebUrl(event.sender.getURL())) item.pageActivity();
  else if (item && event.sender.miniBrowserOwnerTab && event.senderFrame === event.sender.mainFrame && isWebUrl(event.sender.getURL())) event.sender.miniBrowserOwnerTab.lastUserActivation = Date.now();
});

function openWindows(visibleOnly) {
  return [...windows.values()].filter(({ window }) => !window.isDestroyed()
    && (!visibleOnly || window.isVisible() || window.isMinimized()));
}
function pickTab(visibleOnly = false) {
  const candidates = openWindows(visibleOnly);
  const source = candidates.find(item => item.window.isFocused())
    || candidates.find(item => item === lastFocusedWindow)
    || candidates.filter(item => item.profileId === profiles.active().id).at(-1);
  return source?.tabs.active;
}
// Work's browser_profiles tool: MiniBrowser's profiles, and a new tab in one of them that goes to
// Work's browser panel with that profile's sign-ins. The tab opens in a window of the profile
// without being selected or taking focus; with none open, in a hidden one (as a window hidden to
// the tray), which shows only if she opens MiniBrowser.
function profileList() {
  const active = profiles.active().id;
  return profiles.list().map(({ id, name }) => ({ id, name, active: id === active,
    windows: openWindows().filter(item => item.profileId === id).length }));
}
function findProfile(wanted) {
  if (wanted == null || String(wanted).trim() === '') return profiles.active();
  const text = String(wanted).trim(), list = profiles.list();
  const byId = list.find(p => p.id === text);
  if (byId) return byId;
  const byName = list.filter(p => p.name.toLowerCase() === text.toLowerCase());
  if (byName.length === 1) return byName[0];
  throw new Error(`${byName.length ? 'Several' : 'No'} MiniBrowser profiles are named "${text}". Profiles: ${list.map(p => `${p.name} (${p.id})`).join(', ')}.`);
}
// Work's browser_profiles bookmarks: a profile's bookmarks, names and addresses only, read only.
async function profileBookmarks(wanted, query) {
  await ready;
  const profile = findProfile(wanted);
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = bookmarksFor(profile.id).list().map(b => ({ name: b.title || '', url: b.url }));
  const hits = words.length ? all.filter(b => words.every(w => (b.name + ' ' + b.url).toLowerCase().includes(w))) : all;
  return { profile: { id: profile.id, name: profile.name }, total: hits.length, bookmarks: hits.slice(0, 200) };
}
const openingHidden = new Map();
async function openProfileTab(wanted, url) {
  await ready;
  if (typeof url !== 'string' || !isWebUrl(url)) throw new Error('Use an http or https website address.');
  if (busy.profiles) throw new Error('MiniBrowser is changing profiles. Try again in a moment.');
  const profile = findProfile(wanted);
  const own = openWindows().filter(item => item.profileId === profile.id && !item.busy());
  let item = own.find(other => other === lastFocusedWindow) || own.find(other => other.window.isVisible()) || own.at(-1);
  if (!item) {
    // One hidden window per profile, also when two calls come at once.
    let opening = openingHidden.get(profile.id);
    if (!opening) {
      opening = createWindow(profile.id, undefined, undefined, true, undefined, true)
        .then(async created => { await created.ready; return created; })
        .finally(() => openingHidden.delete(profile.id));
      openingHidden.set(profile.id, opening);
    }
    item = await opening;
  }
  if (item.window.isDestroyed() || busy.profiles) throw new Error('MiniBrowser\'s window closed. Try again.');
  const tab = item.tabs.create(url, false);
  tab.agentOpened = true;
  return { tab, profile: { id: profile.id, name: profile.name } };
}
// A tab for an agent outside Work (Work's mini-agent.cjs): empty, in a window of the agent's own, which shows
// without taking the focus. `own`: the tab lists (BrowserTabs) of the windows it has.
async function openAgentTab(wanted, own) {
  await ready;
  if (busy.profiles) throw new Error('MiniBrowser is changing profiles. Try again in a moment.');
  const profile = findProfile(wanted);
  let item = openWindows().find(other => other.profileId === profile.id && own.includes(other.tabs));
  if (!item) {
    const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const size = { width: Math.min(1120, width - 48), height: Math.min(820, height - 48) };
    item = await createWindow(profile.id, undefined, undefined, true, { ...size, x: x + width - size.width - 24, y: y + height - size.height - 24 }, true);
    await item.ready;
    if (item.window.isDestroyed()) throw new Error('MiniBrowser\'s window closed. Try again.');
    if (!hidden) item.window.showInactive();
  }
  const tab = item.tabs.create(null, false);
  tab.agentOpened = true;
  return { tab, profile: { id: profile.id, name: profile.name } };
}
// A tab opened for Work that comes back from it (its Work window closed) to a window she doesn't
// see is closed: nothing here would show it.
function returnedFromWork(tab) {
  if (!tab?.agentOpened) return;
  setImmediate(() => {
    const item = [...windows.values()].find(other => other.tabs === tab.owner);
    if (!item || item.window.isDestroyed() || tab.workDock || !item.tabs.items.includes(tab)) return;
    if (item.window.isVisible() || item.window.isMinimized()) return;
    item.tabs.close(tab.id, { focus: false }).catch(error => console.error('Could not close the tab:', error.message));
  });
}
let openingWindow;
// Opened from a terminal: the window maximized, and that terminal closed once it shows (as Work
// closes the terminal that ran `work`; terminals inside Work stay).
function fromTerminal(item, pid) {
  if (hidden || item.window.isDestroyed()) return;
  if (item.window.isMinimized()) item.window.restore();
  item.window.maximize();
  bringToFront(item);
  workHost.closeLauncherTerminal?.(pid, item.window);
}
// `defaultSize` (Work's "Open MiniBrowser"): the window at its default 3:4 size, centred on `near`.
// `url` (Work's "Open in MiniBrowser"): a website or local file, in the empty new tab or a new one.
// `terminal` (the `minibrowser` / `mini-` command): see fromTerminal.
async function openWindow({ defaultSize = false, near, url, files, terminal } = {}) {
  if (defaultSize && !near) {   // a launch: centred on the screen under the cursor
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    near = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  }
  const find = () => [...windows.values()].find(item => item.profileId === profiles.active().id && !item.window.isDestroyed());
  let current = find();
  if (current) {
    if (defaultSize && !current.window.isVisible()) current.defaultSize(near);
    // Also a window hidden to the tray: the Start entry or a second launch brings it back.
    bringToFront(current);
  } else {
    openingWindow ||= createWindow(profiles.active().id, undefined, undefined, false, defaultSize ? defaultBounds(near) : undefined)
      .then(item => item.ready).finally(() => { openingWindow = null; });
    await openingWindow;
    current = find();
  }
  if (terminal && current) fromTerminal(current, terminal);
  if (!current) return;
  if (files) await openLocalFiles(current, files);
  else if (url && isPageUrl(url)) openInTabs(current, [url]);
}
const ready = app.whenReady().then(async () => {
  const assets = { '/index.html': ['index.html', 'text/html'], '/styles.css': ['styles.css', 'text/css'], '/tokens.css': ['tokens.css', 'text/css'], '/colours.css': ['colours.css', 'text/css'], '/renderer.js': ['renderer.js', 'text/javascript'] };
  protocol.handle('mini', (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'icon-decoder' && url.pathname === '/' && request.method === 'GET') return new Response('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; script-src \'none\'; object-src \'none\'; base-uri \'none\'"><title>Icon decoder</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; img-src data:; script-src 'none'; object-src 'none'; base-uri 'none'" } });
    const asset = url.hostname === 'app' && assets[url.pathname];
    if (!asset || request.method !== 'GET') return new Response('Not found', { status: 404 });
    return new Response(fs.readFileSync(path.join(__dirname, 'ui', asset[0])), { headers: {
      'Content-Type': `${asset[1]}; charset=utf-8`,
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'"
    } });
  });
  if (!hidden) {
    const reopen = async () => {
      const current = [...windows.values()].find(item => item.profileId === profiles.active().id);
      if (current) { current.window.restore(); current.window.show(); current.window.focus(); }
      else await (await createWindow(profiles.active().id)).ready;
    };
    const trayMenu = () => tray?.setContextMenu(Menu.buildFromTemplate([{ label: 'Open MiniBrowser', click: () => reopen().catch(console.error) },
      { type: 'separator' }, { label: 'Exit', click: exitMini }]));
    // Exit with Work open removes the tray icon; the next MiniBrowser window brings it back.
    // The tray follows the light/dark button, as the windows do: in dark, a light outline
    // (tray-dark.ico) instead of the white tile.
    appIcons.onChange(() => { if (tray) tray.setImage(appIcons.appIcon('tray')); });
    ensureTray = () => {
      if (tray) return;
      tray = new Tray(appIcons.appIcon('tray'));
      tray.setToolTip('MiniBrowser');
      trayMenu();
      tray.on('double-click', () => reopen().catch(console.error));
    };
  }
  if (openInitialWindow) {
    const item = await createWindow(profiles.active().id);
    await item.ready;
    if (initialFile) await openLocalFiles(item, [initialFile]);
    else if (initialUrl) await openWindow({ url: initialUrl });
    else if (initialTerminal) fromTerminal(item, initialTerminal);
  }
  if (profiles.notice) dialog.showErrorBox('MiniBrowser data problem', profiles.notice);
});
ready.catch(error => { console.error(error); app.quit(); });
app.on('window-all-closed', () => {});
app.on('will-quit', () => { tray?.destroy(); try { profiles.dispose(); } catch (error) { console.error('Recovery cleanup:', error.message); } });
function quitIfIdle() { if (!quitting && !tray && !openWindows().length && !workHost.hasWindows()) app.quit(); }
const controller = { open: options => ready.then(() => openWindow(options)), pickTab, hasWindows: visibleOnly => !!openWindows(visibleOnly).length, quitIfIdle,
  profileList, openProfileTab, openAgentTab, profileBookmarks, returnedFromWork };
workHost.attachMini(controller);
return controller;
}

module.exports = { startMiniBrowser };

