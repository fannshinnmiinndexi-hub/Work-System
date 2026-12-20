// Work — Electron main process (fully local, no network services). Its parts: state.cjs (saved
// state), files.cjs (files panel), terminals.cjs, servers.cjs (dev servers), agent-bridge.cjs
// (agent browser tools), agents.cjs (registering them), native-mini-tab.cjs (MiniBrowser tabs in Work).
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, Menu, Tray, nativeTheme, session, screen, shell, powerSaveBlocker } = require('electron');
const net = require('node:net');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { createStateStore } = require('./state.cjs');
const { createRemoteRoutes } = require('./remote-routing.cjs');
const { createRemoteWorkspace } = require('./remote-workspace.cjs');
const { createRemoteBrowser } = require('./remote-browser.cjs');
const { createDirect } = require('./remote-direct.cjs');
const { readPiece } = require('./file-pieces.cjs');
const { SCHEME: PREVIEW_SCHEME, PRIVILEGED: PREVIEW_PRIVILEGES } = require('./remote-preview.cjs');
const { startFiles } = require('./files.cjs');
const { startTerminals, defaultShell, whichSync, remotePaste, fitRemoteImage, REMOTE_IMAGE_BASE64 } = require('./terminals.cjs');
const { findClaude, NO_CLAUDE } = require('./claude-cli.cjs');
const { createManager } = require('./claude-manager.cjs');
const { createChatSessions, chatSession, REMOTE_READ, REMOTE_FIRST } = require('./chat-sessions.cjs');
const { createChatPlugins } = require('./chat-plugins.cjs');
const chatProfile = require('./chat-profile.cjs');
const { pasteImages } = require('./paste-images.cjs');
const { startDevServers } = require('./servers.cjs');
const { startAgentBridge } = require('./agent-bridge.cjs');
const { createMiniAgent } = require('./mini-agent.cjs');
const { followDownload } = require('./agent-downloads.cjs');
const { createAgentFrames, createTurns } = require('./agent-frame.cjs');
const { startAgents } = require('./agents.cjs');
const { createComputer } = require('./computer.cjs');
const { createSignIn } = require('./sign-in.cjs');
const { createPage } = require('./browser-view.cjs');
const { createBrowserPermissions } = require('./browser-permissions.cjs');
const { createTerminalNotifications } = require('./terminal-notifications.cjs');
const { createTasks } = require('./tasks.cjs');
const { createAgentSessions } = require('./agent-sessions.cjs');
const { setPageTheme } = require('../../src/page-theme.cjs');
const { reserveDownload } = require('../../src/downloads.cjs');
const themes = require('../../src/themes.cjs');
const appIcons = require('../../src/app-icons.cjs');

// remoteOnly: the Work Remote app (scripts/remote-installer.cjs), the controller side alone: no host
// accounts, no MiniBrowser, no Dreaming, no agent tools of its own (src/app/main.cjs decides).
function startWork({ hosted, workExecutable, initialLaunch, workData: testData, remoteOnly = false }) {
if (!hosted) throw new Error('Work must run in the shared host.');
if (remoteOnly) appIcons.useRemoteApp();
const workData = testData || (process.env.WORK_USER_DATA ? path.resolve(process.env.WORK_USER_DATA) : path.join(app.getPath('appData'), 'WorkSpace'));
fs.mkdirSync(workData, { recursive: true });
// A Work on disposable test data: its own agent pipe, and it leaves the agents' settings alone.
const isolated = !!(testData || process.env.WORK_USER_DATA);

const isWin = process.platform === 'win32';
let nativeMini, dreaming;
// Work's scripts on disk (outside the ASAR when installed): PowerShell helpers and the browser connector.
const SCRIPTS = path.join(app.isPackaged ? path.join(path.dirname(workExecutable), 'resources', 'app.asar.unpacked', 'work') : path.join(__dirname, '..'), 'scripts');
const state = createStateStore(workData);
let tasks = null; // the task list's window and clock (tasks.cjs), made below
// Both apps' icons follow the saved choice from the start (see applyTheme).
appIcons.setDark(state.read().theme === 'dark');

// One light/dark choice for Work and MiniBrowser: either app's button sets it, and every window
// and page of both apps follows (src/page-theme.cjs). Work's state keeps it; the colours are in
// src/themes.cjs. Here, Work's pages are those in its browser panel.
function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') { nativeTheme.themeSource = theme; appIcons.setDark(theme === 'dark'); }
  for (const record of windows.values()) for (const page of record.browserPages.values()) pageTheme(page.content, theme);
  // Electron reports no change of its own for this, so the tools windows are told here.
  for (const win of devToolsWindows) if (!win.isDestroyed()) win.setIcon(devToolsIcon());
}
function pageTheme(wc, theme = state.read().theme) {
  if (!wc.isDestroyed()) setPageTheme(wc, theme === 'dark');
}
const themeListeners = new Set();
function appearance() {
  const dark = state.read().theme === 'dark';
  return { theme: dark ? 'dark' : 'light', colours: { work: themes.palette('work', dark), mini: themes.palette('mini', dark) } };
}
function setAppearance({ theme } = {}) {
  if (theme !== 'dark' && theme !== 'light') return;
  applyTheme(theme);
  if (state.read().theme === theme) return;
  state.write({ theme });
  notifications.themeChanged();
  tasks?.themeChanged();
  const now = appearance();
  for (const r of windows.values()) if (!r.win.isDestroyed()) { r.win.setBackgroundColor(now.colours.work.bg); r.win.webContents.send('app:theme', now); }
  phoneLink?.eventAll('app:theme', [now]);
  for (const listener of themeListeners) { try { listener(now); } catch (error) { console.error(error); } }
}

// `work` in a terminal runs Work.exe itself (it comes before work.cmd on PATH), so the folder is
// --workspace, else a folder argument, else the folder Work was started in.
function parseArgs(argv, cwd) {
  const value = (name) => { const pre = `--${name}=`; const a = argv.find((x) => x.startsWith(pre)); return a ? a.slice(pre.length) : undefined; };
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const positional = argv.slice(process.defaultApp ? 2 : 1).find((a) => !a.startsWith('-'));
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const given = value('workspace') || positional;
  const folder = given ? path.resolve(cwd || process.cwd(), given) : launchFolder(cwd);
  // A file (Explorer's Open with, setup's registration): its folder, with the file open (file: the whole path).
  // Only a plain local path, as MiniBrowser takes (no share, device path or alternate stream).
  if (positional && !value('workspace') && /^[a-z]:\\/i.test(folder) && !folder.slice(2).includes(':') && isFile(folder)) {
    return { workspace: path.dirname(folder), open: path.basename(folder), file: folder, url: value('url'), remote: argv.includes('--remote') };
  }
  // --remote: open Work Remote's launch screen (`work-remote`, `work-r`; Chat is local only, no `chat-r`).
  // --chat: open in Chat with nothing open (`chat`); so does a start with no folder (Start
  // menu, Explorer): her ask, "the default page is always chat page with nothing open". `work` in a
  // terminal (a folder) opens Work with Files, as always.
  // The Work Remote app has no folder of its own: what it shows is the host's.
  const workspace = folder && isDir(folder) && !remoteOnly ? folder : undefined;
  const remote = argv.includes('--remote') || remoteOnly;
  const chat = argv.includes('--chat') || (!workspace && !remote && !value('url'));
  // --sign-in: Windows starting Work as she signs in (sign-in.cjs): hidden in the tray, nothing opened.
  if (argv.includes('--sign-in') && !remoteOnly) return { signIn: true, chat: true };
  return { workspace, url: value('url'), open: value('open'), remote, ...(chat ? { chat: true } : {}) };
}

// A window whose folder holds this file (the nearest), to open it in.
function windowHolding(file) {
  const inside = (dir) => { const rel = path.relative(dir, file); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
  return [...windows.values()].filter((r) => !r.tray && r.workspace && r.loaded && inside(r.workspace)) // temporary windows only
    .sort((a, b) => b.workspace.length - a.workspace.length)[0];
}

// Shortcuts and Explorer start Work in its install folder (or the Windows folder): no folder then.
function launchFolder(cwd) {
  if (!cwd) return undefined;
  const dir = path.resolve(cwd).toLowerCase();
  const skip = [path.dirname(workExecutable), process.env.SystemRoot || 'C:\\Windows'].map((p) => path.resolve(p).toLowerCase());
  return skip.some((s) => dir === s || dir.startsWith(s + path.sep)) ? undefined : path.resolve(cwd);
}

// After `work` in a terminal opened Work, type `exit` into that terminal so it closes (her wish).
// Work's own terminals stay; non-shell parents (Explorer, agents) are left alone by the script.
function closeLauncherTerminal(pid, win) {
  if (!isWin || !Number.isInteger(pid) || pid <= 0 || !win || terminals.windowOfPid(pid) !== undefined) return;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let requested = false;
  const afterShow = () => {
    if (requested) return;
    requested = true;
    // The GUI launcher exits first; give the original shell time to return to
    // its prompt before typing exit. Don't touch it if Work never opened.
    setTimeout(() => {
      if (win.isDestroyed() || !win.isVisible()) return;
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(SCRIPTS, 'close-terminal.ps1'), '-ShellPid', String(pid)], { windowsHide: true, timeout: 5000 }, () => {});
    }, 350);
  };
  if (win.isVisible()) afterShow();
  else win.once('show', afterShow);
}

// ---------- windows ----------
// Each window belongs to one folder: { win, args, workspace, activeBrowserId }, keyed by BrowserWindow id.
const windows = new Map();
let phoneLink = null; // Work Chat Android's phones (phone-link.cjs), once set up below
let lastWorkWindow;
const DEFAULT_SIZE = { width: 1350, height: 810 };
const MIN_SIZE = [720, 480];
const recordOf = (sender) => { const w = BrowserWindow.fromWebContents(sender); return w?.webContents === sender ? windows.get(w.id) : undefined; };
const WORK_PAGE = path.join(__dirname, '..', 'dist-renderer', 'index.html');
const WORK_DEV_URL = !app.isPackaged && process.env.CW_DEV_SERVER_URL === 'http://127.0.0.1:5173/'
  ? process.env.CW_DEV_SERVER_URL : '';
const trustedWorkUrl = WORK_DEV_URL || pathToFileURL(WORK_PAGE).href;
const delegated = Symbol('Work Remote action');
const fromPhone = Symbol('Work Chat Android action'); // with delegated: her own phone (phone-link.cjs), not another PC
function ownRecord(event) {
  if (event[delegated]) return event[delegated];
  const frame = event.senderFrame;
  return frame && frame === event.sender.mainFrame && frame.url.split(/[?#]/)[0] === trustedWorkUrl
    ? recordOf(event.sender) : undefined;
}
const isAppWindow = event => !!ownRecord(event);
const sameDir = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

const remoteRoutes = createRemoteRoutes(sameDir);
const workHandlers = new Map();
// The host's pages, for the PC in control to see and use, and what the host would ask on its own
// screen, asked there instead (remote-browser.cjs).
const remoteBrowser = createRemoteBrowser({
  // Work's own pages only: MiniBrowser's tabs moved into Work stay out of Work Remote.
  pageFor: (record, id) => record.browserPages.get(id) || null,
  pagesOf: record => [...record.browserPages.values()],
  controlled: record => remote.controlled(record),
  folderOf: record => record.workspace,
});
// A question for the PC in control of this window, or null when no one controls it.
const remoteAsk = (record, question) => (record && remote.controlled(record) ? remoteBrowser.ask(record, question) : null);
// EasyTier for the Work network and Work Chat Android's: in resources when installed; from a source run, the
// copy that scripts/easytier-bundle.cjs fetches (missing until it has run, and then the network is unavailable).
const EASYTIER = app.isPackaged ? path.join(path.dirname(workExecutable), 'resources', 'easytier', 'easytier-core.exe')
  : require('../../scripts/easytier-bundle.cjs').core;
// WebRTC direct links, in one hidden helper window: Work Remote's sessions and Work Chat Android's line.
const direct = createDirect();
const remote = createRemoteWorkspace({
  routes: remoteRoutes, workData, sameDir, terminals: () => terminals, direct,
  browser: remoteBrowser, chatFolder: id => chats.folderOf(id),
  endPages(record) {
    // Pop-ups for the host's terminals and Chat go with the session.
    if (remoteAlerts.delete(record.win.id)) notifications.closeWindow(record.win.id);
  },
  easytier: EASYTIER,
  lock(record) {
    record.menuDone?.(null);
    const contents = [record.win.webContents, ...[...record.browserPages.values(), ...record.nativeTabs.values()].map(p => p.content)];
    for (const page of contents) {
      const tools = page[Symbol.for('mdfx03.devtools-window')];
      if (tools && !tools.isDestroyed()) tools.destroy();
      else if (!page.isDestroyed()) page.closeDevTools();
    }
  },
  // Pop-ups from before the session are this PC's own, not news for the session: they go (the
  // host's would say it has alerts while controlled; the PC in control's could share keys with the host's).
  controlStarted(record) { remoteAlerts.delete(record.win.id); notifications.closeWindow(record.win.id); },
  // Chat's keep-awake for the PC that controlled this one is let go (chat:keep-awake).
  controlEnded(record) {
    remoteBrowser.release(record);
    if (!record.win.isDestroyed()) releaseAwake('remote:' + record.win.webContents.id);
  },
  run(record, channel, args) {
    if (!workHandlers.has(channel)) throw new Error('Unknown Work action.');
    return workHandlers.get(channel)({ sender: record.win.webContents, [delegated]: record }, ...args);
  },
});

// A folder of the tray window behind the one on screen comes forward in its place (showUnit); a
// hidden one (a Work Remote window in its tray) fades in.
function focusWindow(w) {
  const r = windows.get(w.id);
  if (r?.tray && r !== trayShown) return showUnit(r);
  if (!w.isVisible()) return showFaded(w);
  if (w.isMinimized()) w.restore(); w.show(); w.focus();
}

// ---------- fades ----------
// Her ask (2026-12-05): a window shown or hidden fades, "without interrupting the sight", instead of
// popping up or vanishing; then (the same day) fades were too slow, and switching folders has to be
// instant (showUnit). The whole window's opacity runs to its end in FADE_MS (Windows draws a
// frameless window's opacity as one, browser pages included). A fade turned round half-way (shown
// again while hiding) goes back from where it is.
const FADE_MS = 90;
function fadeWindow(win, to, done) {
  if (!win || win.isDestroyed()) return void done?.();
  clearInterval(win.workFade);
  const from = win.getOpacity(), start = Date.now();
  if (Math.abs(from - to) < 0.01) { win.setOpacity(to); return void done?.(); }
  win.workFade = setInterval(() => {
    if (win.isDestroyed()) { clearInterval(win.workFade); return; }
    const t = Math.min(1, (Date.now() - start) / FADE_MS), eased = 1 - (1 - t) * (1 - t);
    win.setOpacity(from + (to - from) * eased);
    if (t >= 1) { clearInterval(win.workFade); win.workFade = null; done?.(); }
  }, 15);
}
// Shown and in front, fading in.
function showFaded(win) {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.setOpacity(0);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  fadeWindow(win, 1);
}
// Faded out, then hidden (its opacity back to whole for the next time it shows).
function hideFaded(win) {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  fadeWindow(win, 0, () => { if (!win.isDestroyed()) { win.hide(); win.setOpacity(1); } });
}

// Work's own icon and taskbar entry, also for windows opened inside MiniBrowser's process.
// On Windows the .ico, so the taskbar picks a size drawn for it instead of shrinking a big PNG.
const WORK_ICON = path.join(__dirname, '..', 'build', isWin ? 'work-icon-v3.ico' : 'work-icon-v3.png');
const pageLog = require('./page-log.cjs');
const { toggleDevTools, appDetailsFor } = require('../../src/devtools.cjs');
const workAppDetails = () => remoteOnly
  ? appDetailsFor('local.mdfx03.work-remote', 'Work Remote', path.join(__dirname, '..', '..', 'assets', isWin ? 'remote-tray-light.ico' : 'remote-tray-light.png'), workExecutable, 'work')
  : appDetailsFor('local.claude-workspace', 'Work', WORK_ICON, workExecutable, 'work');
// F12 or the browser menu: developer tools for a page in Work, also a page moved from MiniBrowser.
// Its title bar has the `</>` of Work's own, in the frame's text colour, and changes with the
// light/dark choice; the taskbar keeps Work's app icon (appDetails).
const devToolsIcon = () => path.join(__dirname, '..', '..', 'assets', 'devtools-' + (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') + (isWin ? '.ico' : '.png'));
const devToolsWindows = new Set();
function pageDevTools(content) {
  const opened = toggleDevTools(content, { icon: devToolsIcon(), appDetails: workAppDetails(), title: 'Developer Tools — Work' });
  const win = opened && content[Symbol.for('mdfx03.devtools-window')];
  if (win) { devToolsWindows.add(win); win.once('closed', () => devToolsWindows.delete(win)); }
  return opened;
}
const isF12 = input => input.type === 'keyDown' && input.code === 'F12' && !input.control && !input.alt && !input.meta && !input.shift;

// The browser panel is a one-time browser: each window's pages share an in-memory session of
// that window's own (each folder its own browser), which never touches the disk and is wiped when
// the window closes. No sign-ins, cookies, storage or cache outlive that.
const BROWSER_PARTITION = 'work-browser';
const browserPermissions = createBrowserPermissions(windows, { remoteAsk: (record, q) => remoteAsk(record, q), controlled: record => remote.controlled(record) });
function workBrowserSession(record) {
  if (!record.browserSession) {
    const s = session.fromPartition(`${BROWSER_PARTITION}-${record.win.id}`);
    browserPermissions.bind(s);
    s.on('will-download', (event, item, contents) => saveDownload(event, item, contents));
    watchDownloads(s);
    record.browserSession = s;
  }
  return record.browserSession;
}
// Downloads from this window's tabs (Work's own and profile tabs), for browser_tabs downloads: where
// each was saved, once it's done. Kept per window, the last 50.
const watchedSessions = new WeakSet();
function watchDownloads(s) {
  if (!s || watchedSessions.has(s)) return;
  watchedSessions.add(s);
  s.on('will-download', (_event, item, contents) => {
    const record = contents && [...windows.values()].find(r => r.browserPages?.has(contents.id) || r.nativeTabs?.has(contents.id));
    if (!record) return;
    const entry = followDownload(item, { key: browserOf(record, contents.id) });
    (record.agentDownloads ||= []).push(entry);
    if (record.agentDownloads.length > 50) record.agentDownloads.shift();
    const counts = record.downloadCounts ||= new Map(); // for each session's browser
    counts.set(entry.key, (counts.get(entry.key) || 0) + 1);
  });
}
// A download from Work's own tabs is saved without a dialog (her ask, 2026-12-12: "every download
// needs a save dialog ... so it do not need me clicking every time"): into her Downloads folder, as
// MiniBrowser saves, named as the site gives it and numbered beside a file already there, with the
// mark of the web. On a controlled host it goes into the shared folder instead (no one there to
// answer a dialog); the PC in control is told, and can fetch it from the files panel.
function saveDownload(event, item, contents) {
  const record = contents && [...windows.values()].find(r => r.browserPages?.has(contents.id) || r.nativeTabs?.has(contents.id));
  const shared = record && remote.controlled(record) && record.workspace;
  let file;
  try { file = reserveDownload(shared ? record.workspace : app.getPath('downloads'), item.getFilename() || 'download'); }
  catch { event.preventDefault(); return; }
  item.setSavePath(file);
  let referrer = '';
  try { referrer = contents?.getURL() || ''; } catch {}
  item.once('done', (_e, state) => {
    if (state === 'completed') {
      try { fs.writeFileSync(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${item.getURL()}\r\nReferrerUrl=${referrer}\r\n`, 'utf8'); } catch {}
    } else { try { fs.unlinkSync(file); } catch {} }
    if (shared) remoteAsk(record, { kind: 'notice',
      text: state === 'completed' ? `Downloaded ${path.basename(file)} into the host’s folder.` : `The download of ${path.basename(file)} didn’t finish.` });
  });
}
function forgetBrowsing(record) {
  if (!windows.size) browserPermissions.clear();
  const s = record.browserSession;
  if (!s) return;
  record.browserSession = null;
  Promise.all([s.clearData(), s.clearAuthCache(), s.clearCache()]).catch(() => {});
  s.clearHostResolverCache();
}

function enableRemote(record) {
  if (record.tray) return; // Chat's tray window is local only
  remoteRoutes.enable(record);
  record.args.remote = true;
  record.win.webContents.send('app:remote');
  remoteTray(record);
}

// ---------- Work Remote windows (`work-r`, `work-remote`) ----------
// Her design (2026-12-05): Chat is local only, and the one way to Chat through Work Remote is a
// `work-r` window: Chat there has its one folder. Each has a tray icon of its own (the radio tower of
// Work Remote's screen): its X hides it there and the session goes on; Open brings it back, Exit ends
// it. Several are numbered as files are: "Work Remote", "Work Remote (2)"…
const remoteIcons = new Map(); // record -> { icon, n }
function showRemote(record) { showFaded(record.win); }
async function exitRemote(record) {
  if (record.chatBusy) {
    const { response } = await dialog.showMessageBox({ type: 'warning', title: 'Work Remote', noLink: true,
      buttons: ['Exit', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Claude is still working here.', detail: 'Exiting ends the session.' });
    if (response !== 0) return;
  }
  if (record.win.isDestroyed()) return;
  record.exiting = true;
  record.win.close();
  // Its close prompt (unsaved files, the session) answered Cancel: back in sight, and X hides it again.
  setTimeout(() => { if (!record.win.isDestroyed()) { record.exiting = false; showRemote(record); } }, 1500);
}
function remoteTray(record) {
  if (record.tray || remoteIcons.has(record) || record.win.isDestroyed()) return;
  const used = new Set([...remoteIcons.values()].map((x) => x.n));
  let n = 1;
  while (used.has(n)) n++;
  const name = n === 1 ? 'Work Remote' : `Work Remote (${n})`;
  const icon = new Tray(appIcons.appIcon('remoteTray'));
  icon.setToolTip(name);
  const menu = () => icon.setContextMenu(Menu.buildFromTemplate([
    ...(record.workspace ? [{ label: path.basename(record.workspace) || record.workspace, enabled: false }, { type: 'separator' }] : []),
    { label: 'Open', click: () => showRemote(record) }, { type: 'separator' },
    { label: 'Exit', click: () => exitRemote(record).catch(console.error) }]));
  menu();
  icon.on('click', () => showRemote(record));
  icon.on('double-click', () => showRemote(record));
  remoteIcons.set(record, { icon, n, name, menu });
}
appIcons.onChange(() => { for (const { icon } of remoteIcons.values()) icon.setImage(appIcons.appIcon('remoteTray')); });
function dropRemoteTray(record) {
  const x = remoteIcons.get(record);
  if (!x) return;
  x.icon.destroy();
  remoteIcons.delete(record);
}

// Open a folder in a temporary window (`work`, Files' Open folder, Open with): focus the one that
// already has it, else open a new one. The tray window's folders are apart (openTray).
function openWorkspace(args) {
  const existing = args.workspace && [...windows.values()].find((r) => !r.tray && sameDir(r.workspace, args.workspace));
  if (existing) {
    focusWindow(existing.win);
    if (args.remote) enableRemote(existing);
    return existing.win;
  }
  return createWindow(args);
}

// ---------- the tray window (Chat) ----------
// Her design (2026-12-05): `chat` and Start open the tray window. It's one window on
// screen, but each folder of Chat's sidebar is a window of its own behind it (its own browser,
// terminals, files and Claude Code), shown one at a time in the same place (showUnit). Its X hides
// it to the tray, where everything runs on; the tray's Exit closes it (exitTray). Windows from
// `work`, Files' Open folder and Open with are temporary: their X closes them, and they have no Chat.
let trayShown = null; // the folder on screen, or the last one shown before the window went to the tray
let trayIcon = null;
let appQuitting = false;
const trayUnits = () => [...windows.values()].filter((r) => r.tray && !r.win.isDestroyed());

// `record` takes the place of the folder on screen: the same size and place, then that one hides.
// A window's next painted frame (two, so the one after a change is on screen); at most `ms` waited,
// as a hidden or busy page may not paint.
function painted(win, ms = 150) {
  const frame = win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))', true).catch(() => 0);
  return Promise.race([frame, new Promise((r) => setTimeout(r, ms))]);
}

// A folder's window in place of the one on screen, at once (her ask, 2026-12-05: "folder switching
// should be instant"). It shows see-through over the old one until it has painted, so the frame it
// had when hidden never flashes; then it's whole and the old one hides.
function showUnit(record) {
  const win = record.win;
  if (win.isDestroyed()) return;
  const cur = trayShown && trayShown !== record && !trayShown.win.isDestroyed() ? trayShown : null;
  if (cur) {
    // Within 2 px it stays: display scaling rounds a set size a pixel up or down, which would add up swap after swap.
    const to = cur.win.getNormalBounds(), at = win.getNormalBounds();
    if (['x', 'y', 'width', 'height'].some((k) => Math.abs(to[k] - at[k]) > 2)) win.setBounds(to);
    if (cur.win.isMaximized()) win.maximize(); else if (win.isMaximized()) win.unmaximize();
  }
  trayShown = record;
  const old = cur?.win.isVisible() ? cur.win : null;
  if (!old) { showFaded(win); ensureTray(); return; } // from the tray, nothing on screen: it fades in
  clearInterval(win.workFade);
  if (!win.isVisible()) win.setOpacity(0);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  painted(win).then(() => {
    if (win.isDestroyed() || trayShown !== record) return;
    win.setOpacity(1);
    if (!old.isDestroyed() && trayShown !== cur) { clearInterval(old.workFade); old.hide(); old.setOpacity(1); }
  });
  ensureTray();
}

// A folder's window brought forward on a conversation: told which first, shown once it has drawn it
// (or after `ms`), so the screen it had before (often Chat's start page) doesn't flash first.
const chatDrawn = new Map(); // webContents id -> resolve
ipcMain.on('app:chat-shown', (e) => { chatDrawn.get(e.sender.id)?.(); });
function whenChatDrawn(record, ms) {
  const id = record.win.webContents.id;
  chatDrawn.get(id)?.();
  return new Promise((resolve) => {
    const done = () => { if (chatDrawn.get(id) === done) chatDrawn.delete(id); clearTimeout(t); resolve(); };
    const t = setTimeout(done, ms);
    chatDrawn.set(id, done);
  });
}

// `chat`, Start: the tray window comes back (from the tray too), on the launch's folder if
// it has one; a folder it doesn't have yet opens behind it, or in the folder on screen if that has none.
function openTray(args) {
  const units = trayUnits();
  const cur = trayShown && !trayShown.win.isDestroyed() ? trayShown : units[0];
  let unit = args.workspace ? units.find((r) => sameDir(r.workspace, args.workspace)) : cur;
  if (!unit && args.workspace && cur && !cur.workspace && cur.loaded) {
    unit = cur;
    cur.win.webContents.send('app:chat', { root: args.workspace });
  }
  // Chat is local only (her rule, 2026-12-05): the tray window takes no Work Remote; that's `work-r`'s.
  if (!unit) return createWindow({ ...args, remote: false, chat: true });
  showUnit(unit);
  return unit.win;
}

function reopenTray() {
  const cur = trayShown && !trayShown.win.isDestroyed() ? trayShown : trayUnits()[0];
  if (cur) showUnit(cur); else createWindow({ chat: true });
}

// X on the tray window: every folder of it hides; nothing stops.
function hideTray() { for (const r of trayUnits()) { if (r.win.isVisible()) hideFaded(r.win); } }

// The tray's Exit: the tray window and all its folders close (temporary windows stay), after asking
// if Claude is still working in any (chat.js reports it: app:chat-busy).
async function exitTray() {
  const busy = trayUnits().reduce((n, r) => n + (r.chatBusy || 0), 0);
  if (busy) {
    const { response } = await dialog.showMessageBox({ type: 'warning', title: 'Work Chat', noLink: true,
      buttons: ['Exit', 'Cancel'], defaultId: 1, cancelId: 1,
      message: busy === 1 ? 'Claude is still working in a conversation.' : `Claude is still working in ${busy} conversations.`,
      detail: 'Exiting stops it.' });
    if (response !== 0) return;
  }
  for (const r of trayUnits()) { r.exiting = true; r.win.close(); }
}

// As MiniBrowser's: Work's icon on a light theme, a light `</>` on a dark one (the shared light/dark button).
appIcons.onChange(() => { if (trayIcon) trayIcon.setImage(appIcons.appIcon('workTray')); });
function ensureTray() {
  if (trayIcon || !trayUnits().length) return;
  trayIcon = new Tray(appIcons.appIcon('workTray'));
  trayIcon.setToolTip('Work Chat');
  trayIcon.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Work Chat', click: reopenTray }, { type: 'separator' },
    { label: 'Exit', click: () => exitTray().catch(console.error) }]));
  trayIcon.on('click', reopenTray);
  trayIcon.on('double-click', reopenTray);
}
// The folders with a window of the tray window, for Chat's sidebar to light them (her ask: "only
// activated folders are lighted. The ones that are never clicked stay dark").
const unitFolders = () => trayUnits().map((r) => r.workspace).filter(Boolean);
function unitsChanged() {
  const list = unitFolders();
  for (const r of trayUnits()) if (r.loaded) { r.win.webContents.send('app:units', list); phoneLink?.event(r, 'app:units', [list]); }
}
ipcMain.handle('app:units', (e) => (ownRecord(e)?.tray ? unitFolders() : [])); // read-only, also while Work Remote uses the window
function dropTrayIfDone() {
  if (trayUnits().length) return;
  trayIcon?.destroy(); trayIcon = null; trayShown = null;
}

function createWindow(args = {}) {
  const from = BrowserWindow.getFocusedWindow() || [...windows.values()].pop()?.win;
  const pos = from && !from.isMaximized() ? { x: from.getPosition()[0] + 30, y: from.getPosition()[1] + 30 } : {};
  const win = new BrowserWindow({
    ...DEFAULT_SIZE,
    ...pos,
    minWidth: MIN_SIZE[0],
    minHeight: MIN_SIZE[1],
    frame: false,
    // Shown only after its first paint (below): Windows otherwise flashes the bare window white first.
    show: false,
    // The saved theme's background, so a dark Work doesn't flash white while it loads.
    backgroundColor: appearance().colours.work.bg,
    title: remoteOnly ? 'Work Remote' : 'Work',
    icon: appIcons.appIcon('work'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // On, but only fields that ask for it check spelling (Chat's boxes); the rest say spellcheck="false".
      spellcheck: true,
      // Its browser pages also run on when Work is hidden (see browser-view.cjs).
      backgroundThrottling: false,
    },
  });
  if (workAppDetails()) win.setAppDetails(workAppDetails());
  appIcons.followTheme(win, 'work');
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setSpellCheckerLanguages(['en-US']);
  const id = win.id;
  // tray: a folder of the tray window (openTray), opened in Chat; else a temporary window.
  const record = { win, args, workspace: args.workspace, activeBrowserId: null, loaded: false, nativeTabs: new Map(),
    browserPages: new Map(), tray: args.chat === true };
  if (args.remote && !record.tray) { remoteRoutes.enable(record); remoteTray(record); } // Chat's tray window is local only
  // A controlled window takes no keys, but for the host's person typing in the Work Remote chat:
  // plain keys and the editing shortcuts only (src/remote/remote.js keeps them in the chat's box).
  const chatKey = input => remote.talkTyping(record) && !input.alt && !input.meta &&
    (!input.control || /^[acvxyz]$/i.test(input.key)) && !/^F\d+$/.test(input.key);
  win.webContents.on('before-input-event', (event, input) => { if (remote.controlled(record) && !chatKey(input)) event.preventDefault(); });
  win.webContents.on('context-menu', (_event, params) => spellingMenu(record, params));
  if (state.read().spellcheck === false) win.webContents.session.setSpellCheckerEnabled(false); // the text menu's Check spelling
  windows.set(id, record);
  tasks?.workOpened();
  win.on('focus', () => { lastWorkWindow = id; });
  win.webContents.once('did-finish-load', () => { record.loaded = true; if (record.tray) unitsChanged(); });
  win.webContents.on('did-start-navigation', event => {
    if (record.loaded && event.isMainFrame && !event.isSameDocument) {
      remote.closeWindow(record, 'lost');
      releaseNativeTabs(record);
      closeBrowserPages(record);
    }
  });
  win.webContents.on('render-process-gone', () => {
    remote.closeWindow(record, 'lost');
    releaseNativeTabs(record);
    closeBrowserPages(record);
  });
  if (WORK_DEV_URL) {
    win.loadURL(WORK_DEV_URL);
  } else {
    // Without a saved theme yet (first start of this version), the page falls back to its own stored one.
    const { theme } = state.read();
    win.loadFile(WORK_PAGE, theme ? { query: { theme, bg: appearance().colours.work.bg } } : {});
  }
  // Fading in, not popping up; a folder's window opened from Chat on a conversation, once it has drawn it.
  const drawn = record.tray && args.chatOpen ? whenChatDrawn(record, 1500) : null;
  // hidden: a folder's window opened for Chat on the phone (phone-link.cjs); it waits in the tray.
  win.once('ready-to-show', () => (args.hidden ? ensureTray() : record.tray ? (drawn || Promise.resolve()).then(() => showUnit(record)) : showFaded(win)));
  win.on('maximize', () => {
    // Maximizing ends book mode: a maximized window has no 4:3 shape to keep.
    if (record.book) { record.book = false; win.setAspectRatio(0); win.setMinimumSize(...MIN_SIZE); win.webContents.send('win:book', false); }
    win.webContents.send('win:state', { maximized: true });
  });
  win.on('unmaximize', () => win.webContents.send('win:state', { maximized: false }));
  win.on('close', event => {
    // The tray window hides to the tray, all its folders with it (the tray's Exit closes it); a
    // Work Remote window to its own tray icon, the session going on (its Exit ends it).
    if (record.tray && !record.exiting && !appQuitting) { event.preventDefault(); hideTray(); return; }
    if (remoteIcons.has(record) && !record.exiting && !appQuitting) { event.preventDefault(); hideFaded(win); return; }
    const client = remote.mode(record) === 'remote';
    // A window that closes fades out first (once; a close prompt answered Cancel brings it back:
    // will-prevent-unload). The PC in control's own close asks first, in sight.
    if (!client && !appQuitting && !record.faded && win.isVisible()) {
      event.preventDefault();
      record.faded = true;
      fadeWindow(win, 0, () => { if (!win.isDestroyed()) win.close(); });
      return;
    }
    record.closing = true;
    remote.closeRequested(record);
    if (client) {
      // Restore this PC's own drafts before asking how to close. The host's drafts never close here.
      event.preventDefault();
      win.webContents.send('win:close-requested');
    }
  });
  win.webContents.on('will-prevent-unload', () => {
    // Something to ask before closing (unsaved files, the session): the window back in sight for it.
    if (record.faded) { record.faded = false; fadeWindow(win, 1); }
    if (!record.closing) return;
    win.webContents.send('win:close-requested');
  });
  win.on('closed', () => {
    remote.closeWindow(record);
    phoneLink?.closeWindow(record);
    browserPermissions.cancel(record);
    notifications.closeWindow(id);
    terminals.closeWindow(id);
    servers.stopWindowServers(id);
    clearInterval(record.barsTimer);
    record.menuDone?.(null);
    if (record.menuView && !record.menuView.webContents.isDestroyed()) record.menuView.webContents.close();
    releaseNativeTabs(record);
    closeBrowserPages(record);
    windows.delete(id);
    if (!windows.size) tasks?.workClosed();
    forgetBrowsing(record);
    if (trayShown === record) trayShown = null;
    if (record.tray) unitsChanged();
    dropTrayIfDone();
    dropRemoteTray(record);
    quitIfIdle();
  });
  if (process.env.CW_DEVTOOLS) pageDevTools(win.webContents);
  return win;
}

// Ctrl + / Ctrl - zoom a whole window (its browser pages too), Ctrl 0 resets it.
// With text zoom on (the Aa button), they size only the text in the files panel; the page does that.
// The window's own keys come by IPC; keys typed inside a browser page are caught here.
const clampZoom = (level) => Math.max(-3, Math.min(4, Number(level) || 0));
function setWindowZoom(host, level) {
  host.setZoomLevel(level);
  const record = recordOf(host);
  for (const page of record?.browserPages.values() || []) if (!page.content.isDestroyed()) page.content.setZoomLevel(level);
}
function zoomWindow(host, step) {
  const record = windows.get(BrowserWindow.fromWebContents(host)?.id);
  if (record?.textZoom) { host.send('win:text-zoom', step); return; }
  setWindowZoom(host, step === 0 ? 0 : clampZoom(host.getZoomLevel() + step * 0.5));
}
function windowKey(event, input, host) {
  // Pages take keys on the PC in control too: its browser panel is its own.
  if (host && remote.blocksWindow(recordOf(host))) { event.preventDefault(); return; }
  if (!host || input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
  // Ctrl+Shift+H hides or shows the top bars, also while a browser page has the keys.
  if (input.shift && input.code === 'KeyH') { event.preventDefault(); host.send('win:toggle-bars'); return; }
  if (input.shift && input.code === 'KeyP') { event.preventDefault(); const w = BrowserWindow.fromWebContents(host); if (w) togglePin(w); return; }
  const step = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[input.code];
  if (step === undefined) return;
  event.preventDefault();
  zoomWindow(host, step);
}
ipcMain.on('win:zoom', (e, step) => { if (isAppWindow(e) && !remote.blocksWindow(ownRecord(e)) && [-1, 0, 1].includes(step)) zoomWindow(e.sender, step); });
// Turning text zoom on hands the window's zoom to the text, so the reading size stays and the
// bars go back to normal; turning it off hands it back. Each returns the level for the other side.
ipcMain.handle('win:text-zoom-mode', (e, on, level) => {
  const record = ownRecord(e);
  if (!record || remote.blocksWindow(record)) return 0;
  record.textZoom = !!on;
  if (on) { const was = e.sender.getZoomLevel(); setWindowZoom(e.sender, 0); return was; }
  setWindowZoom(e.sender, clampZoom(level));
  return 0;
});

// Book mode: a 4:3 window, 80% of the screen's height, centered. Off: the default size, centered.
function setBookMode(record, on) {
  const win = record.win;
  if (win.isFullScreen()) return !!record.book;
  if (win.isMaximized()) win.unmaximize();
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  let width, height;
  if (on) {
    height = Math.round(area.height * 0.8);
    width = Math.round(height * 4 / 3);
    if (width > area.width) { width = area.width; height = Math.round(width * 3 / 4); }
    win.setMinimumSize(640, 480);
  } else {
    win.setAspectRatio(0);
    win.setMinimumSize(...MIN_SIZE);
    width = Math.min(DEFAULT_SIZE.width, area.width);
    height = Math.min(DEFAULT_SIZE.height, area.height);
  }
  win.setBounds({ x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height });
  if (on) win.setAspectRatio(4 / 3);
  record.book = !!on;
  return record.book;
}
// Pin: keep the window above other windows (as in MiniBrowser). Ctrl+Shift+P or the pin button.
function togglePin(win) {
  win.setAlwaysOnTop(!win.isAlwaysOnTop());
  win.webContents.send('win:pinned', win.isAlwaysOnTop());
  return win.isAlwaysOnTop();
}
ipcMain.handle('win:pin', (e) => { const r = ownRecord(e); return r && !remote.blocksWindow(r) ? togglePin(r.win) : false; });
ipcMain.handle('win:book',(e, on) => { const r = ownRecord(e); return r && !remote.blocksWindow(r) ? setBookMode(r, !!on) : false; });
// Files, terminals, state and the shell answer only a Work window's own page, never a page inside it.
// Chat's reads too: a controlled host's Chat follows what the PC in control does in it (chat.js follow).
const readOnly = new Set(['app:info', 'fs:readdir', 'fs:read', 'fs:read-piece', 'fs:list-all', 'fs:search', 'fs:kinds', 'servers:list',
  'chat:list', 'chat:read', 'chat:settings', 'chat:usage', 'chat:commands', 'chat:profile', 'chat:plugins', 'chat:plugins-available',
  'agents:status']);
// A controlled host's browser panel opens, moves between and closes its pages for the PC in
// control (remote-browser.cjs) and for Claude's tools; its own keyboard and mouse stay locked.
const HOST_BROWSER = new Set(['browser:view', 'browser:sets', 'agent:panel']);
function handleWork(channel, fn) {
  workHandlers.set(channel, fn);
  ipcMain.handle(channel, (e, ...args) => {
    const r = ownRecord(e);
    if (!r) throw new Error('Untrusted Work request.');
    const mode = remote.mode(r);
    // Watching the host (control handed to it): only reads reach it; this PC's own browser still works.
    if (mode === 'remote' && remote.viewing(r) && !remote.localInRemote(channel) && (remote.forwards(channel) || remote.slow(channel) || ['chat:image', 'servers:start', 'pty:clipboard'].includes(channel)) && !remote.watches(channel)) {
      throw new Error('The host has control now. Ask for it to do this.');
    }
    if (mode === 'remote' && remote.slow(channel)) return remote.callSlow(r, channel, args);
    // An image attached in Chat: its bytes go as base64 (a call's arguments travel as JSON), made
    // small enough for one message.
    if (mode === 'remote' && channel === 'chat:image') {
      const bytes = args[0] instanceof Uint8Array && args[0].length <= 64 * 1024 * 1024 ? fitRemoteImage(Buffer.from(args[0])) : null;
      return bytes ? remote.call(r, channel, [bytes.toString('base64')]) : null;
    }
    if (mode === 'remote' && remote.forwards(channel)) return remote.call(r, channel, args);
    if (mode === 'remote' && remote.localInRemote(channel)) return fn(e, ...args);
    // A host's dev server: started there, and asked about until it answers.
    if (mode === 'remote' && channel === 'servers:start') return remote.startServer(r, String(args[0]));
    // A paste in the host's terminal takes this PC's clipboard (terminals.cjs).
    if (mode === 'remote' && channel === 'pty:clipboard') {
      return remotePaste(args[1], png => remote.call(r, 'pty:paste-image', [args[0], png]));
    }
    const startup = channel === 'state:set' && Object.keys(args[0] ?? {}).length === 1 && sameDir(r.workspace, args[0]?.lastWorkspace);
    if (remote.blocksLocal(r) && !readOnly.has(channel) && !(startup && remote.gated(r)) && !(remote.controlled(r) && HOST_BROWSER.has(channel))) {
      throw new Error('Work Remote is using this window.');
    }
    return fn(e, ...args);
  });
}
function onWork(channel, fn) {
  workHandlers.set(channel, fn);
  ipcMain.on(channel, (e, ...args) => {
    const r = ownRecord(e);
    if (!r) return;
    // The host's terminals and Chat alert here, on the PC in control (remoteNotify); a terminal
    // closed from here takes its pop-up with it.
    if (remote.mode(r) === 'remote' && channel === 'pty:notify') return remoteNotify(r, ...args);
    if (remote.mode(r) === 'remote' && channel === 'pty:answered') return answeredAlert(r, args[0], args[1] === true);
    if (remote.mode(r) === 'remote' && channel === 'pty:kill' && remoteAlerts.has(r.win.id)) notifications.closeTerminal(r.win.id, args[0]);
    if (remote.mode(r) === 'remote' && remote.forwards(channel)) {
      if (remote.viewing(r) && !remote.watches(channel)) return; // watching: its typing and sizes stay here
      remote.call(r, channel, args).catch(() => {});
    } else if (remote.mode(r) === 'remote' && remote.localInRemote(channel)) fn(e, ...args);
    else if (!remote.blocksLocal(r) || (remote.controlled(r) && HOST_BROWSER.has(channel)) || (channel === 'browser:place' && (remote.controlled(r) || !args[1]))) fn(e, ...args);
  });
}
// The Work Remote app is only the controller: the host's side (accounts, sharing, making a network) is refused.
const HOST_ONLY = new Set(['accounts', 'accountFor', 'createAccount', 'share', 'stopSharing', 'changePassword', 'deleteAccount', 'createNetwork']);
for (const name of ['accounts', 'accountFor', 'history', 'createAccount', 'share', 'stopSharing', 'changePassword',
  'deleteAccount', 'forget', 'login', 'disconnect', 'keepWaiting', 'state', 'settings', 'saveSettings', 'createNetwork', 'joinNetwork', 'leaveNetwork',
  'download', 'cancelDownload', 'showDownload', 'downloadFolder', 'chooseDownloads', 'upload', 'cancelUpload', 'chooseUploads', 'previewUrl', 'browser',
  'say', 'talk', 'typing', 'control', 'hostView', 'talkSend', 'talkPaste', 'talkCancel', 'talkChoose', 'talkOpen', 'talkShow', 'talkFolder',
  'talkChooseFolder', 'talkOpenFolder', 'shareAtSignIn']) {
  ipcMain.handle('remote:' + name, (e, ...args) => {
    if (remoteOnly && HOST_ONLY.has(name)) throw new Error('This is the Work Remote app: it controls another PC and shares nothing.');
    return remote.method(ownRecord(e), name, args);
  });
}
// This window's pointer, for the other PC of its session (src/remote/pointer.js): no answer.
ipcMain.on('remote:pointer', (e, p) => { const r = ownRecord(e); if (r) remote.pointer(r, p); });
ipcMain.handle('remote:view', (e, data) => {
  const r = ownRecord(e);
  if (!r || remote.mode(r) !== 'remote') throw new Error('Work Remote is not connected.');
  if (remote.viewing(r)) return false; // the host has control: its view comes here, not this one's there
  return remote.call(r, 'view', [data]);
});

// Hidden bars: a MiniBrowser page above Work's HTML hides the top edge from the page's own
// mouse events, so the edge is watched here: on it, the title bar peeks; 650 ms away from
// the title bar, it goes again (as in MiniBrowser).
ipcMain.on('win:bars-hidden', (e, hidden, height) => {
  const record = ownRecord(e);
  if (!record || remote.blocksWindow(record)) return;
  clearInterval(record.barsTimer);
  record.barsTimer = null;
  if (!hidden) return;
  const barHeight = Number.isFinite(height) ? Math.max(0, Math.min(200, height)) : 38;
  let peeking = false, lastNear = 0;
  record.barsTimer = setInterval(() => {
    const { win } = record;
    if (win.isDestroyed()) { clearInterval(record.barsTimer); return; }
    if (win.isMinimized() || !win.isFocused()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getContentBounds();
    const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height;
    const y = cursor.y - bounds.y;
    if (inside && y <= 6 && !peeking) { peeking = true; lastNear = Date.now(); win.webContents.send('win:peek', true); }
    else if (peeking) {
      if (inside && y <= barHeight * win.webContents.getZoomFactor() + 8) lastNear = Date.now();
      else if (Date.now() - lastNear > 650 && !record.menuDone) { peeking = false; win.webContents.send('win:peek', false); }
    }
  }, 100);
});

// Right-click in a text field: on a misspelled word (only Chat's boxes check spelling) its fixes
// first, then the edit rows: Cut, Copy, Paste, Select all (her ask: no Paste on right-click in
// Chat's box). Not in the terminal or the code editor, which keep their own right-click: their
// text areas are xterm's and Monaco's. params.spellcheckEnabled reads false even in a checked field
// (Electron 2026-12), so the word decides.
const PLAIN_FIELD = `(() => { const a = document.activeElement;
  return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|url|email|password|number|)$/i.test(a.type)))
    && !a.closest('.xterm, .monaco-editor'); })()`;
async function spellingMenu(record, params) {
  const { win } = record;
  if (!params.isEditable || remote.controlled(record)) return;
  const wc = win.webContents;
  const word = params.misspelledWord;
  if (!word && !(await wc.executeJavaScript(PLAIN_FIELD).catch(() => false))) return;
  if (win.isDestroyed()) return;
  const flags = params.editFlags;
  const rows = [];
  if (word) {
    const fixes = params.dictionarySuggestions.slice(0, 5);
    rows.push(...fixes.map(fix => ({ label: fix, click: () => wc.replaceMisspelling(fix) })));
    if (!fixes.length) rows.push({ label: 'No suggestions', enabled: false });
    rows.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(word) }, { type: 'separator' });
  }
  // As her template (Windows' own text menu): Undo, Redo; Cut, Copy, Paste; Select All; Check spelling.
  const checking = wc.session.isSpellCheckerEnabled();
  rows.push(
    { label: 'Undo', accelerator: 'Ctrl+Z', enabled: flags.canUndo, click: () => wc.undo() },
    { label: 'Redo', accelerator: 'Ctrl+Y', enabled: flags.canRedo, click: () => wc.redo() },
    { type: 'separator' },
    { label: 'Cut', accelerator: 'Ctrl+X', enabled: flags.canCut, click: () => wc.cut() },
    { label: 'Copy', accelerator: 'Ctrl+C', enabled: flags.canCopy, click: () => wc.copy() },
    { label: 'Paste', accelerator: 'Ctrl+V', enabled: flags.canPaste, click: () => wc.paste() },
    { type: 'separator' },
    { label: 'Select All', accelerator: 'Ctrl+A', enabled: flags.canSelectAll, click: () => wc.selectAll() },
    { type: 'separator' },
    // Kept in Work's state, so it holds after a restart (applied as each window opens).
    { label: 'Check spelling', type: 'checkbox', checked: checking, click: () => { wc.session.setSpellCheckerEnabled(!checking); state.write({ spellcheck: !checking }); } },
  );
  Menu.buildFromTemplate(rows).popup({ window: win });
}

// Work menus over a MiniBrowser page: drawn in a clear view above the page, so the page
// stays live under the menu. The view is Work's own page; it reports the chosen row.
async function showMenuOverlay(record, data) {
  const { win } = record;
  let view = record.menuView;
  if (!view || view.webContents.isDestroyed()) {
    view = record.menuView = new WebContentsView({ webPreferences: {
      preload: path.join(__dirname, 'menu-overlay-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
    view.setBackgroundColor('#00000000');
    blockNativeInput(view.webContents, record);
    view.webContents.on('will-navigate', (event) => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    record.menuLoaded = view.webContents.loadFile(path.join(__dirname, 'menu-overlay.html'));
    const close = () => record.menuDone?.(null);
    win.on('blur', close);
    win.on('resize', close);
  }
  record.menuDone?.(null);
  await record.menuLoaded;
  if (win.isDestroyed() || remote.blocksWindow(record)) return null;
  return new Promise((resolve) => {
    const done = (choice) => {
      if (record.menuDone !== done) return;
      record.menuDone = null;
      if (!win.isDestroyed()) {
        try { win.contentView.removeChildView(view); } catch {}
        win.webContents.focus();
      }
      resolve(choice);
    };
    record.menuDone = done;
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
    view.webContents.setZoomFactor(win.webContents.getZoomFactor());
    win.contentView.addChildView(view); // last, so above the page
    view.webContents.send('menu:show', { html: String(data.html), css: String(data.css), dark: !!data.dark });
    view.webContents.focus();
  });
}
ipcMain.handle('menu:overlay', (e, data) => {
  const record = ownRecord(e);
  if (!record || remote.blocksWindow(record) || !data || typeof data.html !== 'string' || typeof data.css !== 'string') return null;
  return showMenuOverlay(record, data);
});
ipcMain.on('menu:choose', (e, index) => {
  for (const record of windows.values()) {
    if (!remote.blocksWindow(record) && record.menuView?.webContents === e.sender && e.senderFrame === e.sender.mainFrame) record.menuDone?.(Number.isInteger(index) ? index : null);
  }
});

// MiniBrowser's tray decides when the shared host ends; the Work Remote app has no MiniBrowser, so it ends with its last window.
function quitIfIdle() {
  if (!remoteOnly) nativeMini?.quitIfIdle();
  else if (!windows.size) app.quit();
}

// Settings › General and Remote (her ask, 2026-12-12): what a start at sign-in opens, and whether it shows.
function openAtSignIn() {
  const { signInShow, signInRemoteShow } = state.read();
  const there = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  // Work Remote's first, so Work Chat ends up in front when both show.
  let accounts = [];
  try { accounts = remote.signInAccounts().filter((a) => a.signIn && there(a.folder)); } catch (error) { console.error('Share at sign-in:', error.message); }
  for (const a of accounts) createWindow({ workspace: a.folder, remote: true, share: a.id, hidden: signInRemoteShow !== true });
  createWindow({ chat: true, hidden: signInShow !== true });
}

function openFromLaunch(argv, workingDirectory, data) {
  const args = Array.isArray(data?.argv) ? parseArgs(data.argv, data.cwd) : parseArgs(argv, workingDirectory);
  let win;
  // At sign-in: the tray window, hidden (its tray icon brings it) unless Settings › General shows it, and a
  // Work Remote window for each account with Share at sign-in (Settings › Remote), each in its own tray icon
  // unless that shows too. If Work is already running, nothing.
  if (args.signIn) { if (!windows.size) openAtSignIn(); return; }
  const holder = args.file && windowHolding(args.file);
  if (holder) { win = holder.win; focusWindow(win); win.webContents.send('app:open-file', args.file); }
  else if (args.chat) win = openTray(args); // `chat`, Start
  else if (args.workspace) win = openWorkspace(args); // `work`, `work-r`, Open with: temporary windows
  else if (args.remote) { // the Work Remote app has one window: a launch with no folder brings it back
    const open = remoteOnly && [...windows.values()].find((r) => !r.win.isDestroyed());
    if (open) { win = open.win; showRemote(open); } else win = createWindow(args);
  }
  else { const r = [...windows.values()].filter((x) => !x.tray).pop(); if (r) { win = r.win; focusWindow(win); } else win = openTray(args); }
  // `work`, `work-remote`, `work-r` and `chat` close the terminal they ran in once the window shows.
  closeLauncherTerminal(data?.ppid, win);
}

// Only Work chrome can move a live tab. MCP can act on the tab once it is moved,
// but cannot request the move. (browser_profiles opens a new tab in a profile and moves
// that one, openProfileTab; it never takes a tab she has open.)
function miniCaller(event) {
  const record = ownRecord(event);
  if (!record) throw new Error('Untrusted Work browser request.');
  return record;
}

const canMoveNativeTab = tab => !!tab && !tab.workDock && tab.mode === 'page' &&
  !tab.content.isDestroyed() && /^https?:\/\//.test(tab.content.getURL());

function releaseNativeTabs(record) {
  for (const moved of record.nativeTabs.values()) moved.release();
}

function closeBrowserPages(record) {
  for (const page of record.browserPages.values()) page.close();
}

onWork('browser:devtools', (e, id) => {
  const { browserPages, nativeTabs } = ownRecord(e);
  const target = (browserPages.get(id) || nativeTabs.get(id))?.content;
  if (target && !target.isDestroyed()) pageDevTools(target);
});
// The browsers of this window, one for each session that uses one (browser.js tellMain): which one the
// panel shows, and each one's pages, with the one showing in it (active) and the one its agent uses (agent).
onWork('browser:sets', (e, value) => {
  const record = ownRecord(e);
  if (!value || !Array.isArray(value.sets)) return;
  const id = n => (Number.isSafeInteger(n) ? n : null);
  record.browsers = new Map(value.sets.map(s => [String(s.key), { active: id(s.active), agent: id(s.agent), pages: new Set(s.pages) }]));
  record.shownBrowser = String(value.shown);
  const active = record.browsers.get(record.shownBrowser)?.active ?? null;
  if (active !== record.activeBrowserId) browserPermissions.cancel(record);
  record.activeBrowserId = record.browserPages.has(active) || record.nativeTabs.has(active) ? active : null;
  agentFrames.refresh(record);
});
// The session whose browser holds this page.
const browserOf = (record, id) => [...record.browsers || []].find(([, b]) => b.pages.has(id))?.[0];
onWork('browser:place', (e, id, rect, selected) => ownRecord(e).browserPages.get(id)?.place(rect, selected === true));

handleWork('browser:view', (event, action, id, value, focus) => {
  const record = miniCaller(event);
  if (action === 'create') {
    // While this window controls another PC, every page is the host's (remote-browser.cjs, shown as
    // pictures): none opens here, on this PC's network.
    if (remote.mode(record) === 'remote') throw new Error('While you control another PC, the browser shows its pages.');
    const session = workBrowserSession(record);
    pageLog.watchSession(session);
    const page = createPage(record, { session, onTheme: pageTheme,
      send: (channel, ...args) => remote.send(record, channel, ...args),
      onKey: (page, e, input, host) => {
        if (page.workAgentInput || page.workRemoteInput) return;
        if (isF12(input)) { e.preventDefault(); pageDevTools(page); }
        else windowKey(e, input, host);
      } });
    blockNativeInput(page.content, record);
    pageLog.watch(page.content);
    return page.content.id;
  }
  const page = record.browserPages.get(id);
  if (action === 'close') return page?.close();
  if (action === 'snapshot') return page?.content.capturePage().then(image => image.isEmpty() ? null : 'data:image/jpeg;base64,' + image.toJPEG(90).toString('base64'));
  return page?.command(action, value, focus === true);
});

// A tab opened from a link on a page in Work follows it into Work as another
// Work tab, once its first page has loaded far enough to have an address.
function followNativeTab(record, tab, opener) {
  const move = () => {
    if (record.win.isDestroyed() || !windows.has(record.win.id) || !canMoveNativeTab(tab)) return;
    try { moveNativeTab(record, tab, true, { opener }); } catch (error) { console.error('Could not move the new tab into Work:', error.message); }
  };
  if (canMoveNativeTab(tab)) move();
  else if (!tab.content.isDestroyed()) tab.content.once('did-navigate', move);
}

function nativeCallbacks(record, id, tab) {
  const send = (channel, value) => { if (!record.win.isDestroyed()) record.win.webContents.send(channel, value); };
  return {
    record,
    publish: state => send('mini-browser:native-state', state),
    returned: () => {
      record.nativeInput?.get(id)?.();
      record.nativeInput?.delete(id);
      if (!record.nativeTabs.delete(id)) return;
      if (record.activeBrowserId === id) record.activeBrowserId = null;
      for (const b of record.browsers?.values() || []) if (b.pages.delete(id)) { if (b.active === id) b.active = null; if (b.agent === id) b.agent = null; }
      send('mini-browser:native-returned', id);
      // A tab browser_profiles opened goes when it comes back to a MiniBrowser window she doesn't see.
      nativeMini?.returnedFromWork?.(tab);
    },
    opened: created => followNativeTab(record, created, id),
    selected: () => send('mini-browser:native-select', id),
  };
}

// A page takes no input while a remote PC controls the window (or the gate shows). On the PC in
// control its pages are its own and take input as usual.
function blockNativeInput(content, record) {
  // Input from the PC in control (remote-browser.cjs) and Claude's browser tools (agent-bridge.cjs
  // acting) goes through: CDP mouse events reach before-mouse-event too.
  const block = event => { if (remote.blocksWindow(record) && !content.workRemoteInput && !content.workAgentInput) event.preventDefault(); };
  // Her own press, wheel or key in the page: an agent using it waits (user-pause.cjs). Moving over it
  // isn't using it.
  const USES = new Set(['mouseDown', 'mouseWheel', 'keyDown', 'rawKeyDown']);
  const watchUser = (event, input) => { if (!event.defaultPrevented && !content.workAgentSending && USES.has(input?.type)) content.workUserAt = Date.now(); };
  content.prependListener('before-input-event', watchUser);
  content.prependListener('before-mouse-event', watchUser);
  content.prependListener('before-input-event', block);
  content.prependListener('before-mouse-event', block);
  return () => {
    content.removeListener('before-input-event', watchUser);
    content.removeListener('before-mouse-event', watchUser);
    content.removeListener('before-input-event', block);
    content.removeListener('before-mouse-event', block);
  };
}
// `to`: the browser it goes into, by its session (key) or by the page that opened it (opener); else the one shown.
function moveNativeTab(record, tab, keepOthers = false, to = {}) {
  if (!record || record.win.isDestroyed()) throw new Error('Open a Work window first.');
  if (remote.blocksLocal(record)) throw new Error('Work Remote is using this window.');
  if (!canMoveNativeTab(tab)) throw new Error('Open a website in MiniBrowser first.');
  const id = tab.content.id;
  watchDownloads(tab.content.session);
  const moved = require('./native-mini-tab.cjs').moveTab(tab, record.win, nativeCallbacks(record, id, tab),
    // F12 on the moved page (MiniBrowser sees the key): Work's developer tools, with Work's icon.
    { devTools: page => !remote.blocksLocal(record) && pageDevTools(page), appDetails: workAppDetails() });
  // Tabs already in Work stay: each Open in Work adds a tab.
  (record.nativeInput ??= new Map()).set(id, blockNativeInput(tab.content, record));
  record.nativeTabs.set(id, moved);
  // Open in Work shows the page alone, without the files panel; a tab that follows a link leaves the layout as it is.
  record.win.webContents.send('mini-browser:native-moved', { ...moved.state(), browserOnly: !keepOthers, ...to });
  if (!keepOthers) focusWindow(record.win);
}

// browser_profiles (agent-bridge.cjs): MiniBrowser's profiles, and a new tab in one of them, with
// its sign-ins, moved into this window's browser panel as a link's tab follows its page into Work:
// once it has an address, without opening the panel or taking focus. Only new tabs: one she has
// open in MiniBrowser is never taken.
function miniProfiles() {
  if (remoteOnly || !nativeMini?.profileList) throw new Error('MiniBrowser is not available in this Work.');
  return nativeMini;
}
async function openProfileTab(record, profile, url, key) {
  const mini = miniProfiles();
  if (record.win.isDestroyed()) throw new Error('Open a Work window first.');
  if (remote.blocksLocal(record) || remote.mode(record) === 'remote') throw new Error('Work Remote is using this window.');
  const { tab, profile: chosen } = await mini.openProfileTab(profile, url);
  try {
    await new Promise((resolve, reject) => {
      const content = tab.content;
      let timer;
      const done = error => {
        clearTimeout(timer);
        content.removeListener('did-navigate', loaded);
        content.removeListener('did-fail-load', failed);
        content.removeListener('destroyed', gone);
        if (error) reject(error); else resolve();
      };
      const loaded = () => done();
      const failed = (_event, code, description, _url, mainFrame) => {
        if (mainFrame && code !== -3) done(new Error(`The page could not be opened (${description || code}).`));
      };
      const gone = () => done(new Error('The tab closed before its page opened.'));
      if (canMoveNativeTab(tab)) return resolve();
      if (content.isDestroyed()) return reject(new Error('The tab closed before its page opened.'));
      timer = setTimeout(() => done(new Error('The page did not open within 30 seconds.')), 30000);
      content.on('did-navigate', loaded);
      content.on('did-fail-load', failed);
      content.once('destroyed', gone);
    });
    if (record.win.isDestroyed() || !windows.has(record.win.id)) throw new Error('The Work window closed.');
    moveNativeTab(record, tab, true, { key });
  } catch (error) {
    // The tab was only for Work: it doesn't stay behind in MiniBrowser.
    if (!tab.workDock && !tab.content.isDestroyed() && tab.owner.items.includes(tab)) {
      tab.owner.close(tab.id, { focus: false }).catch(() => {});
    }
    throw error;
  }
  return { id: tab.content.id, profile: chosen };
}

ipcMain.handle('mini-browser:native', async (event, action, args) => {
  const record = miniCaller(event);
  if (remoteOnly) return action === 'current' ? [] : null; // no MiniBrowser in the Work Remote app
  if (!nativeMini) throw new Error('MiniBrowser is not ready.');
  if (action === 'current') return [...record.nativeTabs.values()].map(tab => tab.state());
  if (remote.blocksLocal(record)) return;
  if (action === 'status') {
    const tab = nativeMini.pickTab(true);
    return { taken: record.nativeTabs.has(record.activeBrowserId) ? record.activeBrowserId : null,
      available: nativeMini.hasWindows(true), canTake: canMoveNativeTab(tab) };
  }
  if (action === 'take') return moveNativeTab(record, nativeMini.pickTab(true));
  // Open MiniBrowser (no window of it showing): its window at the default 3:4 size, centred about a
  // third of the screen's width from its right edge (the screen of this Work window).
  // With a file (Open in MiniBrowser, from the files menu): that file in a MiniBrowser tab.
  if (action === 'open-mini') {
    const b = record.win.getBounds();
    const file = typeof args?.file === 'string' && path.isAbsolute(args.file) && fs.statSync(args.file, { throwIfNoEntry: false })?.isFile() ? pathToFileURL(args.file).href : undefined;
    const showing = nativeMini.hasWindows(true);
    const area = screen.getDisplayMatching(b).workArea;
    return nativeMini.open({ defaultSize: !showing, near: { x: area.x + Math.round(area.width * 2 / 3), y: area.y + Math.round(area.height / 2) }, url: file });
  }
  if (action === 'return-all') return releaseNativeTabs(record);
  if (action === 'return') return record.nativeTabs.get(args?.id)?.release(args.focus === true);
  if (action === 'snapshot') return record.nativeTabs.get(args?.id)?.snapshot();
  if (action === 'close') return record.nativeTabs.get(args?.id)?.close();
  if (['back', 'forward', 'reload', 'stop', 'navigate'].includes(action)) return record.nativeTabs.get(args?.id)?.command(action, args.value);
});
ipcMain.on('mini-browser:native-place', (event, id, rect, selected) => {
  if (!nativeMini) return;
  try {
    const record = miniCaller(event);
    // Hiding is always allowed (a session sets this window's MiniBrowser tabs aside).
    if ((remote.gated(record) || remote.mode(record) === 'remote') && rect) return;
    const tab = record.nativeTabs.get(id);
    if (!tab) return;
    tab.place(rect, selected);
  } catch { /* Untrusted sender or closed tab. */ }
});

// ---------- window controls ----------
// Work and Dreaming share these controls. A browser view is not window chrome.
const senderWindow = (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || (recordOf(e.sender) && !ownRecord(e))) return undefined;
  return win?.webContents === e.sender ? win : undefined;
};
ipcMain.on('win:minimize', (e) => senderWindow(e)?.minimize());
ipcMain.on('win:toggle-maximize', (e) => { const w = senderWindow(e); if (!w) return; w.isMaximized() ? w.unmaximize() : w.maximize(); });
ipcMain.on('win:close', (e) => senderWindow(e)?.close());
onWork('win:cancel-close', e => { ownRecord(e).closing = false; });
handleWork('win:confirm-close', async (e, files) => {
  const { win } = ownRecord(e);
  const listed = files.slice(0, 8);
  if (files.length > listed.length) listed.push(`… and ${files.length - listed.length} more`);
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', title: 'Work', message: 'Save changes before closing Work?', detail: listed.join('\n'),
    buttons: ['Save', 'Discard', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
  });
  return ['save', 'discard', 'cancel'][response];
});
ipcMain.handle('win:is-maximized', (e) => !!senderWindow(e)?.isMaximized());

// ---------- app / state ----------
handleWork('app:info', (e) => {
  const args = ownRecord(e)?.args || {};
  return {
    platform: process.platform,
    home: os.homedir(),
    sep: path.sep,
    argWorkspace: args.workspace,
    argUrl: args.url,
    argOpen: args.open,
    argRemote: !!args.remote,
    argShare: !!args.share, // opened at sign-in to share its folder (Settings › Remote)
    remoteOnly, // the Work Remote app: nothing of the host's side, MiniBrowser or Dreaming
    argChat: args.chat === true,
    argChatOpen: args.chat === true ? args.chatOpen || null : null,
    argTray: !!ownRecord(e)?.tray, // the tray window has Chat; a temporary window doesn't, but for `work-r`'s (argRemote)
    // No saved state here: the page reads none, and phones get this reply (it held Work Chat Android's keys).
    appearance: appearance(),
    shell: defaultShell().file,
    ptyAvailable: terminals.available(),
  };
});
handleWork('state:set', (e, patch) => {
  const record = ownRecord(e);
  if (typeof patch?.lastWorkspace === 'string' && path.isAbsolute(patch.lastWorkspace)) {
    const was = record.workspace;
    remoteRoutes.setWorkspace(record, patch.lastWorkspace);
    if (record.tray && !sameDir(was, record.workspace)) unitsChanged(); // a folder-less one took a folder
    remoteIcons.get(record)?.menu(); // its tray menu names the folder
  }
  // Computer use changes only through computer:set, which also ends its approvals.
  // So do work_session's switch and its list of conversations (agent-sessions.cjs), and MiniBrowser's
  // switch for agents, which only MiniBrowser's own menu sets (mini-agent.cjs).
  const { theme, palette, computerUse, agentSessionsOutside, agentSessions: _started, agentMiniBrowser: _mini, ...rest } = patch || {};
  if (theme) setAppearance({ theme });
  return state.write(rest);
});
// Start Dreaming (Work's … menus): its window, with the memory folder it used last.
handleWork('dreaming:open', () => { if (!remoteOnly) dreaming?.open({}); });
// opts.chat: from Chat (each folder its own window); the folder's window opens (or comes forward) in
// Chat, on opts.session (a conversation of that folder, read with opts.account's profile) or a new
// conversation (opts.fresh).
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
ipcMain.handle('app:open-window', (e, folder, opts) => {
  if (!isAppWindow(e) || remote.blocksLocal(ownRecord(e)) || typeof folder !== 'string') return;
  const chat = opts?.chat === true;
  const open = chat ? { session: CHAT_ID.test(String(opts.session || '')) ? String(opts.session) : null,
    account: opts.account === 'claudee' ? 'claudee' : '', fresh: opts.fresh === true, side: opts.side === true } : null;
  // From the tray window's Chat: that folder's window behind it comes forward in its place, or opens there.
  if (chat && ownRecord(e).tray) {
    const unit = trayUnits().find((r) => sameDir(r.workspace, folder));
    if (unit) { const drawn = whenChatDrawn(unit, 400); unit.win.webContents.send('app:chat', open); drawn.then(() => showUnit(unit)); }
    else createWindow({ workspace: folder, chat: true, chatOpen: open });
    return;
  }
  // Files' Open folder (and anything from a temporary window): a temporary window.
  openWorkspace({ workspace: folder });
});
// Files' ⋯ › Set as default app: Windows Settings' Default apps page for Work (registered by setup as
// "Work" in RegisteredApplications); only the user can choose a default there. This PC's own Settings.
ipcMain.handle('app:default-apps', async (e) => {
  const r = ownRecord(e);
  if (!r || remote.blocksWindow(r) || !isWin) return false;
  try { await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Work'); }
  catch { await shell.openExternal('ms-settings:defaultapps').catch(() => {}); }
  return true;
});
// How many conversations Claude is working in, in this window (chat.js), for the tray's Exit to ask.
ipcMain.on('app:chat-busy', (e, n) => { const r = ownRecord(e); if (r) r.chatBusy = Number.isInteger(n) && n > 0 ? n : 0; });

// ---------- files, terminals, dev servers, agent tools ----------
const servers = startDevServers({ recordOf: ownRecord, handleWork });
const notifications = createTerminalNotifications({ appearance, openTerminal(win, id) {
  focusWindow(win);
  win.webContents.send('pty:open', id);
}, openWindow: focusWindow });
// `looking`: its terminal or conversation is in view; that counts only in the window she is in.
function answeredAlert(record, id, looking) {
  if (!looking || lookedAt(record.win)) notifications.answered(record.win.id, id);
}
const lookedAt = win => win.isFocused() && !win.isMinimized();
// The task list (task-manager/DESIGN.md): its floating window (Ctrl+Alt+T), its clock, runs and Check as
// Work Chat conversations in a folder's window (phoneUnit: opened hidden in the tray if it has none).
// Not in Work Remote's lite app; on test data only with WORK_TASKS_DREAMING (tasks.cjs findList).
// Memory setup is Dreaming's, which Work Remote doesn't ship: loaded only here, in the full app.
const openChatOn = (unit, open) => { const drawn = whenChatDrawn(unit, 400); unit.win.webContents.send('app:chat', open); drawn.then(() => showUnit(unit)); };
if (!remoteOnly) tasks = createTasks({ state, appearance, isolated, packaged: app.isPackaged,
  memorySetup: require('../../dreaming/electron/memory-setup.cjs'),
  chatIn: (folder) => phoneUnit(folder), openChat: openChatOn });
const terminals = startTerminals({
  handleWork, onWork, ownRecord, env: windowId => ({ ...bridge.env(windowId), ...typedClaudeAlerts() }), agentBin: path.join(SCRIPTS, 'agent-bin'),
  // No pop-up for a terminal she's looking at: in view, in the focused, unminimized window.
  notify: (record, id, title, kind, inView, chat) => {
    if (inView && record.win.isFocused() && !record.win.isMinimized()) return;
    if (notifications.add(record.win, id, record.workspace, title, kind, chat)) ringTerminal(record, kind, chat);
  },
  answered: answeredAlert,
  closeAlert: notifications.closeTerminal,
  // A terminal's output and end go to its window, and to the phones showing that window's Chat.
  monitor: (record, channel, ...args) => { remote.send(record, channel, ...args); phoneLink?.event(record, channel, args); },
  resized: (record, id, cols, rows) => phoneLink?.event(record, 'pty:size', [id, cols, rows]),
});
// Work Remote, on the PC in control: the host's terminals and Chat conversations alert here, where
// she is; their output (with Claude Code's alerts) comes to this window, which tells main as its own
// terminals do. Named by the host's folder; they go when the session ends (endPages).
const remoteAlerts = new Set(); // ids of windows with such pop-ups
function remoteNotify(record, id, title, kind, inView, chat) {
  if (!Number.isSafeInteger(id) || id < 1 || typeof title !== 'string') return;
  if (inView === true && record.win.isFocused() && !record.win.isMinimized()) return;
  remoteAlerts.add(record.win.id);
  if (notifications.add(record.win, id, remote.sessionFolder(record) || record.workspace, title, kind, chat === true)) ringTerminal(record, kind, chat === true);
}
// A terminal's pop-up came up: its window plays Chat's sound, if her settings want it (terminal.js).
// Chat's own pop-ups ring from Chat, which decides them itself.
function ringTerminal(record, kind, chat) {
  if (!chat && !record.win.isDestroyed()) record.win.webContents.send('pty:ring', kind);
}
// Work itself asks her something for an agent: to use an app (computer.cjs, a pop-up of its own, which
// only rings here), or to sign in on a page (the bar over it, and a pop-up here). By Chat's settings.
const alertsOn = record => record.win.webContents.executeJavaScript("!!window.__app?.chat?.wants('permission')").catch(() => false);
async function ringFor(record) { if (!record.win.isDestroyed() && await alertsOn(record)) ringTerminal(record, 'permission', false); }
function handing(record, text, id) {
  const { win } = record;
  let over = false, close = () => {};
  const seen = () => { if (!id) close(); };
  win.on('focus', seen);
  // With no `id` the window was just brought up: in front now, the bar is what she sees. Else she is in
  // another conversation or terminal, and the pop-up goes once she is in this one (browser.js meet).
  Promise.all([alertsOn(record), new Promise(resolve => setTimeout(resolve, id ? 0 : 600))]).then(([on]) => {
    if (over || !on || win.isDestroyed()) return;
    ringTerminal(record, 'permission', false);
    if (id || !lookedAt(win)) close = notifications.handoff(win, text, id);
  });
  return () => { over = true; if (!win.isDestroyed()) win.removeListener('focus', seen); close(); };
}
// Tests and ordinary isolated windows must not touch the owner's Claude files.
// The opt-in preview reads the real catalog but cannot save modes or commands.
const previewClaude = !app.isPackaged && process.env.WORK_PREVIEW_CLAUDE_MANAGER === '1';
const claudeHome = isolated && !previewClaude ? path.join(workData, 'claude-fixture') : os.homedir();
const claudeManager = createManager({ workData, readOnly: isolated, trashItem: file => shell.trashItem(file), home: claudeHome });
// Her modes' files name skills, commands and plugins added since as off (not in previews and tests: readOnly).
if (!remoteOnly && isWin) app.whenReady().then(() => claudeManager.keepInSync());
const claudeWorkspace = e => ownRecord(e).workspace;
// Chat: the folder's Claude Code conversations and plan usage, read-only (chat-sessions.cjs), in
// the profile Chat's settings pick: '' (~/.claude) or 'claudee' (~/.claudee, as claudee commands use).
const chats = createChatSessions({ home: claudeHome });
const chatAccount = a => (a === 'claudee' ? 'claudee' : '');
// Through Work Remote, shorter first words (the whole list travels in one call).
// folder: another of Chat's sidebar folders (a local folder that exists), else the window's own.
// Through Work Remote, only the host's shared folder; her phone has the sidebar's folders as the PC's Chat
// (her 2026-12-06 report: the phone's other folders showed no conversations).
const sideFolder = (e, folder) => {
  if ((e[delegated] && !e[fromPhone]) || typeof folder !== 'string' || !path.isAbsolute(folder)) return claudeWorkspace(e);
  try { return fs.statSync(folder).isDirectory() ? path.resolve(folder) : claudeWorkspace(e); } catch { return claudeWorkspace(e); }
};
handleWork('chat:list', (e, account, folder) => {
  const list = chats.list(sideFolder(e, folder), chatAccount(account));
  return e[delegated] ? list.map(c => ({ ...c, first: c.first.map(t => t.slice(0, REMOTE_FIRST)) })) : list;
});
// A conversation by its ID, in any folder and either profile (the sidebar's search). Only on this PC
// itself: through Work Remote or a phone it would look in the wrong PC's transcripts, so it finds nothing.
handleWork('chat:find', (e, id) => {
  if (e[delegated] || remote.mode(ownRecord(e)) === 'remote') return null;
  return chats.find(id);
});
// Through Work Remote, a smaller piece at a time (one message carries it).
// Through Work Remote a piece at most REMOTE_READ; to her phone (Work Chat Android, compressed on its way:
// phone.cjs) PHONE_READ, without what Chat doesn't draw and older tool images (chat-sessions.cjs phoneLine),
// so a long conversation opens in a few round trips, not a hundred.
const PHONE_READ = 1024 * 1024;
// now: this PC's clock, so a phone or a PC in control can put the transcript's times on its own (chat.js hostClock).
handleWork('chat:read', (e, id, from, account) => ({ ...chats.read(claudeWorkspace(e), id, from, chatAccount(account), e[delegated] ? (e[fromPhone] ? PHONE_READ : REMOTE_READ) : undefined, !!e[fromPhone]), now: Date.now() }));
handleWork('chat:usage', (_e, account) => chats.usage(chatAccount(account)));
handleWork('chat:commands', (e, account) => chats.commands(claudeWorkspace(e), chatAccount(account)));
// connected: a disposable Work (tests, a preview) reads a fixture, not Claude Code's own files,
// so Chat can't follow what Claude Code writes; the opt-in preview can.
// deepseek: claude-deepseek-env.cmd is there, so Chat offers DeepSeek.
// claude: Claude Code is on this PC (Chat's home says how to get it when it isn't).
handleWork('chat:settings', (_e, account) => ({ ...chats.settings(chatAccount(account)), deepseek: claudeManager.hasDeepSeek(),
  claude: !!findClaude({ home: claudeHome }), connected: !isolated || previewClaude }));
// Chat's general settings from the .dreaming over the window's folder (chat-profile.cjs). A disposable
// Work, the connected preview and the tests included, looks only in its own folder, never above: its
// test folders sit under the owner's, whose .dreaming must stay out of reach.
const profileOpts = { ownOnly: isolated };
handleWork('chat:profile', (e) => chatProfile.read(claudeWorkspace(e), profileOpts));
// Work Chat Android (phone.cjs): its download page on the home network, from Settings › Remote, and Chat
// on the phone (phone-link.cjs): each phone acts as one folder's window of Work Chat. On or off and its
// code are kept (state chatAndroid), so the phone she set up still reaches this PC after a restart.
const phone = require('./phone.cjs');
const { createPhoneLink } = require('./phone-link.cjs');
const phonePair = require('./phone-pair.cjs');
const { createPhoneAccounts, allows: phoneAllows } = require('./phone-accounts.cjs');
// Work Chat Android's accounts (Settings › Remote): who may sign in from a phone, and which folders each opens.
const phoneAccounts = createPhoneAccounts({ file: path.join(workData, 'chat-android-accounts.json'),
  onChange: (id, phoneId) => phoneLink?.closeAccount(id, phoneId) });
// Work Chat's window for this folder ('' the one on screen, else the first), opened hidden in the tray
// if it has none; ready once its page has Chat. access: what the phone's account may open; a folder
// it can't, or none asked, goes to the first it can (a window open on one, else its first folder).
async function phoneUnit(folder, access = { full: true }) {
  let want = typeof folder === 'string' && path.isAbsolute(folder) ? folder : '';
  const units = trayUnits();
  if (want && !phoneAllows(access, want)) want = '';
  if (!want && !access.full) {
    const shown = trayShown && !trayShown.win.isDestroyed() && phoneAllows(access, trayShown.workspace) ? trayShown : null;
    const open = shown || units.find((u) => phoneAllows(access, u.workspace));
    want = open ? open.workspace : access.folders.find((f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } }) || '';
    if (!want) throw new Error('None of this phone’s folders is on the PC.');
  }
  let r = want ? units.find((u) => sameDir(u.workspace, want)) : (trayShown && !trayShown.win.isDestroyed() ? trayShown : units[0]);
  // Full access on a PC with no Chat window yet (a first run): the folder Work had last, else the home
  // folder. A window with no folder had no Chat for the phone.
  if (!r && !want) {
    const isDir = (d) => { try { return typeof d === 'string' && path.isAbsolute(d) && fs.statSync(d).isDirectory(); } catch { return false; } };
    const last = state.read().lastWorkspace;
    want = isDir(last) ? last : os.homedir();
  }
  if (!r) {
    if (want && !(() => { try { return fs.statSync(want).isDirectory(); } catch { return false; } })()) throw new Error('That folder isn’t on the PC any more.');
    r = windows.get(createWindow({ ...(want ? { workspace: want } : {}), chat: true, hidden: true }).id);
  }
  for (const end = Date.now() + 20000; Date.now() < end;) {
    if (r.win.isDestroyed()) throw new Error('Work Chat’s window closed on the PC.');
    if (r.loaded && await r.win.webContents.executeJavaScript('!!(window.__app && window.__app.chat && window.__app.phoneHost)').catch(() => false)) return r;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Work Chat didn’t open on the PC.');
}
const PHONE_VIEW = new Set(['usage', 'screens', 'state', 'getStore', 'setStore', 'forget', 'adopt', 'turn', 'release', 'addTerm', 'closeTerm']);
phoneLink = createPhoneLink({
  accounts: phoneAccounts,
  unit: phoneUnit,
  units: () => unitFolders(),
  run(record, channel, args) {
    if (!workHandlers.has(channel)) throw new Error('Unknown Work action.');
    return workHandlers.get(channel)({ sender: record.win.webContents, [delegated]: record, [fromPhone]: true }, ...args);
  },
  // Only fixed methods of Work's own page (src/phone.js phoneHost); the phone's data goes as values, not source.
  view(record, method, ...args) {
    if (!PHONE_VIEW.has(method)) throw new Error('Unknown phone view method.');
    return record.win.webContents.executeJavaScript('window.__app.phoneHost.' + method + '(...JSON.parse(' + JSON.stringify(JSON.stringify(args)) + '))');
  },
  info: (record) => workHandlers.get('app:info')({ sender: record.win.webContents, [delegated]: record }),
  chatFolder: (id) => chats.folderOf(id),
  sizes: (record) => terminals.sizes(record.win.id),
  history: (record) => terminals.remoteHistory(record.win.id),
  toWindow: (record, channel, ...args) => { if (!record.win.isDestroyed()) record.win.webContents.send(channel, ...args); },
  pcName: () => os.hostname(),
  // The window's pages, as pictures on the phone, and her input there (remote-browser.cjs, as through
  // Work Remote; what a page asks, it asks on the PC).
  // `key`: the conversation the phone shows, whose browser it sees, whatever the PC shows.
  browser: (record, args, key) => remoteBrowser.action(record, (r, method, ...rest) => {
    if (!['browserPages', 'browser'].includes(method)) throw new Error('Unknown browser view method.');
    if (typeof key === 'string') { rest.unshift(key); method += 'Of'; }
    return r.win.webContents.executeJavaScript('window.__app.remoteWorkspace.' + method + '(...JSON.parse(' + JSON.stringify(JSON.stringify(rest)) + '))');
  }, Array.isArray(args) ? args : []),
});
// From other networks: the PC's own EasyTier network for its phone (phone-network.cjs), on with
// Work Chat Android when this Work has EasyTier.
const phoneNet = require('./phone-network.cjs').createPhoneNetwork({
  binary: EASYTIER, pidFile: path.join(workData, 'chat-android-network.pid') });
const phoneOpts = () => {
  const version = require(path.join(__dirname, '..', '..', 'package.json')).version;
  const saved = state.read().chatAndroid || {};
  return { version, apk: phone.findApk(process.resourcesPath, path.join(__dirname, '..', '..'), version),
    app: path.dirname(WORK_PAGE), link: phoneLink, code: saved.code, seed: saved.seed, tls: saved.tls, port: saved.port,
    direct, directStun: () => remote.phoneDirect() };
};
// Work Chat Android on: its server, then its network, and what the QR code and the pair code carry for
// both. The key and the network come from one seed (phone-pair.cjs), so the pair code can give them.
// Kept (state chatAndroid), so the phone she set up still reaches this PC after a restart.
async function phoneStart() {
  const st = await phone.start(phoneOpts());
  const network = phoneNet.available() ? phonePair.derive(st.seed).network : undefined;
  if (network) await phoneNet.start(network, st.port);
  state.write({ chatAndroid: { on: true, code: st.code, seed: st.seed, tls: st.tls, port: st.port } });
  return phoneStatus(phone.setJoin(network ? phoneNet.join(network, st.port) : null));
}
// What Settings shows: never the certificate's private key or the seed (the pair code has it).
function phoneStatus(st = phone.status()) {
  const { tls, seed, ...rest } = st;
  return { ...rest, far: rest.on ? phoneNet.status() : null };
}
async function phoneOn(on) {
  if (!on) {
    phoneLink.closeAll();
    phoneNet.stop();
    state.write({ chatAndroid: { on: false } }); // its code, key, certificate and network go: turned on again, it makes new ones
    return phoneStatus(phone.stop());
  }
  return phoneStart();
}
handleWork('phone:status', () => (phone.status().on ? phoneStatus() : { ...phoneStatus(), version: phoneOpts().version, apk: !!phoneOpts().apk }));
handleWork('phone:set', (e, on) => phoneOn(!!on));
// Settings › Remote's manager: Work Chat Android's accounts, each with its access and its phones. Only
// this PC's own windows, never through Work Remote or from a phone.
const ownPhoneAsk = (e) => { if (e[delegated]) throw new Error('Work Chat Android’s accounts are set on the PC.'); };
handleWork('phone:accounts', (e) => { ownPhoneAsk(e); return phoneAccounts.list(phoneLink.online()); });
handleWork('phone:account-save', async (e, a) => {
  ownPhoneAsk(e);
  await phoneAccounts.save(a && typeof a === 'object' ? { id: a.id, name: a.name, password: a.password, access: a.access, folders: a.folders } : {});
  return phoneAccounts.list(phoneLink.online());
});
handleWork('phone:account-delete', (e, id) => { ownPhoneAsk(e); phoneAccounts.remove(String(id)); return phoneAccounts.list(phoneLink.online()); });
handleWork('phone:sign-out', (e, id, phoneId) => { ownPhoneAsk(e); phoneAccounts.signOut(String(id), String(phoneId)); return phoneAccounts.list(phoneLink.online()); });
if (state.read().chatAndroid?.on) phoneStart().catch((error) => console.error('Work Chat Android:', error.message));
app.on('will-quit', () => { phoneLink.closeAll(); phoneNet.stop(); phone.stop(); });
handleWork('chat:set-profile', (e, patch) => chatProfile.write(claudeWorkspace(e), patch, profileOpts));
// Chat's Plugins and Connectors cards (chat-plugins.cjs): Claude Code's own settings, so a
// disposable Work that isn't connected only reads its fixture.
const chatPlugins = createChatPlugins({ home: claudeHome, claude: () => findClaude({ home: claudeHome }), readOnly: isolated && !previewClaude });
handleWork('chat:plugins', (_e, account) => chatPlugins.installed(chatAccount(account)));
handleWork('chat:plugins-available', (_e, account) => chatPlugins.available(chatAccount(account)));
handleWork('chat:plugin', (_e, account, action, id) => chatPlugins.plugin(chatAccount(account), action, id));
handleWork('chat:servers', (e, account) => chatPlugins.servers(chatAccount(account), claudeWorkspace(e)));
handleWork('chat:server', (e, account, name, on) => chatPlugins.setServer(chatAccount(account), claudeWorkspace(e), name, on === true));
// An image she attached in Chat (pasted or dropped): a temp PNG whose path, pasted on its own, Claude
// Code takes as an image, as from its terminal (paste-images.cjs). Saved just before it's pasted, and
// kept a minute: a message can hold many, so up to 100 at once (as many as one request to Claude
// takes), 512 MB in all.
const chatImages = pasteImages({ files: 100, bytes: 512 * 1024 * 1024 });
// Through Work Remote it comes as base64 (the PC in control fitted it, as a terminal paste).
const chatImageBytes = bytes => (bytes instanceof Uint8Array ? Buffer.from(bytes)
  : typeof bytes === 'string' && bytes.length <= REMOTE_IMAGE_BASE64 ? Buffer.from(bytes, 'base64') : null);
handleWork('chat:image', (_e, bytes) => { const png = chatImageBytes(bytes); return png ? chatImages.saveBytes(png).catch(() => null) : null; });
// Chat's "Keep the computer awake while Claude works": while a window says Claude works, the computer
// doesn't sleep (the screen still may). One blocker per window, gone with it. Asked for through Work
// Remote, the host's: one of its own for the session, let go when the session ends (controlEnded).
const chatAwake = new Map(); // webContents id, or 'remote:' + it -> powerSaveBlocker id
function releaseAwake(id) { const b = chatAwake.get(id); if (b != null) { powerSaveBlocker.stop(b); chatAwake.delete(id); } }
handleWork('chat:keep-awake', (e, on) => {
  const id = (e[delegated] ? 'remote:' : '') + e.sender.id, had = chatAwake.get(id);
  if (on === true && had == null) {
    chatAwake.set(id, powerSaveBlocker.start('prevent-app-suspension'));
    e.sender.once('destroyed', () => releaseAwake(id));
  } else if (on !== true && had != null) releaseAwake(id);
  return chatAwake.has(id);
});
app.on('will-quit', () => chatImages.close());
// Chat's launch request is checked by chat-sessions.cjs chatSession: IDs, models, efforts, modes, folders.
handleWork('claude-manager:load', e => claudeManager.load(claudeWorkspace(e)));
handleWork('claude-manager:save', (e, preset) => claudeManager.savePreset(preset, claudeWorkspace(e)));
handleWork('claude-manager:replace', (e, preset) => claudeManager.replaceMode(preset, claudeWorkspace(e)));
handleWork('claude-manager:create-prompt', (e, request) => claudeManager.createPrompt(request, claudeWorkspace(e)));
handleWork('claude-manager:commands', () => claudeManager.commands());
handleWork('claude-manager:create-command', (e, request) => claudeManager.createCommand(request, claudeWorkspace(e)));
handleWork('claude-manager:rename-mode', (e, request) => claudeManager.renameMode(request, claudeWorkspace(e)));
handleWork('claude-manager:delete-mode', (e, request) => claudeManager.deleteMode(request, claudeWorkspace(e)));
handleWork('claude-manager:rename-command', (e, request) => claudeManager.renameCommand(request, claudeWorkspace(e)));
handleWork('claude-manager:delete-command', (e, request) => claudeManager.deleteCommand(request, claudeWorkspace(e)));
// What Claude Code's hooks run for Work's pop-ups (--terminal-alert): the work-mcp.exe beside Work.
// A source run has none there; the preview (scripts/preview.cjs) builds one into .cache and names
// it in WORK_PREVIEW_MCP, honoured only unpackaged. Only these launch hooks use it: agents.cjs never
// registers it with her agents.
// Without it (a preview console started before that), a source run finds or builds the same one.
let builtHelper = null;
const alertHelper = () => {
  const own = path.join(path.dirname(workExecutable), 'work-mcp.exe');
  if (app.isPackaged || fs.existsSync(own)) return own;
  const named = process.env.WORK_PREVIEW_MCP;
  if (named && path.isAbsolute(named) && fs.existsSync(named)) return named;
  const repo = path.join(__dirname, '..', '..');
  const built = path.join(repo, '.cache', 'preview-bin', 'work-mcp.exe');
  if (fs.existsSync(built)) return built;
  if (builtHelper === null) {
    try { fs.mkdirSync(path.dirname(built), { recursive: true }); require(path.join(repo, 'scripts', 'compile-mcp.cjs'))(built); builtHelper = built; }
    catch (error) { builtHelper = ''; console.warn('No work-mcp.exe for terminal pop-ups:', error.message); }
  }
  return builtHelper || own;
};
// The same pop-ups for Claude Code typed in a Work terminal (claude, claudee): scripts/agent-bin's
// wrappers pass this file as --settings. Its hooks join hers; nothing of hers is written.
let typedAlerts = null;
const typedClaudeAlerts = () => {
  if (typedAlerts === null) {
    typedAlerts = {};
    try {
      const helper = alertHelper();
      if (fs.existsSync(helper)) {
        const alert = kind => ({ type: 'command', command: helper, args: ['--terminal-alert', kind], timeout: 5 });
        const file = path.join(workData, 'terminal-claude-alerts.json');
        fs.writeFileSync(file, JSON.stringify({ hooks: {
          PermissionRequest: [{ hooks: [alert('permission')] }],
          Stop: [{ hooks: [alert('reply')] }],
          Notification: [{ matcher: 'elicitation_dialog|elicitation_url_dialog', hooks: [alert('permission')] }],
        } }, null, 2));
        typedAlerts = { WORK_CLAUDE_ALERTS: file };
      }
    } catch (error) { console.warn('No pop-ups for Claude Code typed in a terminal:', error.message); }
  }
  return typedAlerts;
};
handleWork('claude-manager:launch', (e, config, size, session) => {
  if (!isWin) throw new Error('Claude Code manager launch is supported on Windows.');
  const cli = findClaude({ home: claudeHome });
  if (!cli) throw new Error(NO_CLAUDE);
  const own = chatSession(session);
  const cwd = own?.cwd || claudeWorkspace(e) || os.homedir();
  const launch = claudeManager.prepareLaunch(config, cwd, alertHelper(), own);
  if (launch.file === 'claude.exe') { launch.file = cli.file; launch.args = [...cli.prefix, ...launch.args]; }
  try { return terminals.spawn(e, { cwd, cols: size?.cols, rows: size?.rows }, launch); }
  catch (error) { launch.cleanup(); throw error; }
});
// Computer use (the work-computer tools): off until she turns it on in the browser panel's … menu.
// The border while an agent uses the computer or a panel of Work's (agent-frame.cjs). Work's page says
// where a panel in use is, and whether an agent's terminal asks her something.
// A browser's border shows only while the panel shows that session's browser.
const agentFrames = createAgentFrames({ shows: (record, name, who) => name !== 'browser' || who.key === undefined || who.key === record.shownBrowser });
const agentTurns = createTurns({ terminals,
  asking: async token => {
    const at = terminals.terminalForToken(token), win = at && windows.get(at.windowId)?.win;
    return win && !win.isDestroyed() ? win.webContents.executeJavaScript(`window.__app?.agentAsking?.(${at.id})`) : null;
  },
  changed: (token, state, why) => { agentFrames.state(token, state, why); computer.waiting(token, state === 'waiting'); } });
onWork('agent:panel', (e, name, rect) => agentFrames.placePanel(ownRecord(e), name, rect));
const computer = createComputer({ state, appearance, terminals, workExecutable, frames: agentFrames, turns: agentTurns, asks: ringFor,
  inRemote: record => remote.controlled(record) || remote.mode(record) === 'remote' });
// Start at sign-in (Settings › General): the Run key in the installed Work, a state field elsewhere.
const signIn = createSignIn({ app, state, workExecutable, real: app.isPackaged && !isolated && !remoteOnly && isWin });
handleWork('app:sign-in', (e) => { if (e[delegated]) throw new Error('Only on this PC.'); return signIn.get(); });
handleWork('app:set-sign-in', (e, on) => { if (e[delegated]) throw new Error('Only on this PC.'); return signIn.set(on === true); });
// What a start at sign-in opens and shows (openAtSignIn). The Work Remote app has no accounts.
function signInOptions() {
  let accounts = [];
  if (!remoteOnly) {
    try { accounts = remote.signInAccounts().map(({ id, name, folder, sharing, signIn: share }) => ({ id, name, folder, sharing, share })); }
    catch (error) { console.error('Work accounts:', error.message); } // a damaged remote.json leaves General's switches working
  }
  return { on: signIn.get(), show: state.read().signInShow === true, remoteShow: state.read().signInRemoteShow === true, accounts };
}
handleWork('app:sign-in-options', (e) => { if (e[delegated]) throw new Error('Only on this PC.'); return signInOptions(); });
handleWork('app:set-sign-in-options', (e, patch) => {
  if (e[delegated]) throw new Error('Only on this PC.');
  if (typeof patch?.show === 'boolean') state.write({ signInShow: patch.show });
  if (typeof patch?.remoteShow === 'boolean') state.write({ signInRemoteShow: patch.remoteShow });
  if (typeof patch?.account === 'string' && typeof patch.share === 'boolean' && !remoteOnly) remote.setSignIn(patch.account, patch.share);
  return signInOptions();
});
// The task list's switch (Settings › General): agents may do all she can in it. This PC's only.
handleWork('tasks:agents', (e) => { if (e[delegated]) throw new Error('Only on this PC.'); return tasks?.available() ? tasks.agentsAll() : null; });
handleWork('tasks:set-agents', (e, on) => { if (e[delegated]) throw new Error('Only on this PC.'); if (!tasks) throw new Error('There is no task list here.'); return tasks.setAgentsAll(on === true); });
handleWork('computer:status', () => computer.status());
handleWork('computer:set', (e, on) => computer.setEnabled(on === true));
handleWork('computer:clear-approvals', () => computer.clearApprovals());
handleWork('computer:settings', () => computer.settings());
handleWork('computer:set-settings', (e, patch) => computer.setSettings({
  neverShare: Array.isArray(patch?.neverShare) ? patch.neverShare.slice(0, 100).map(String) : undefined,
  notNow: Array.isArray(patch?.notNow) ? patch.notNow.slice(0, 100).map(String) : undefined,
  browserUse: typeof patch?.browserUse === 'boolean' ? patch.browserUse : undefined,
  approveAll: typeof patch?.approveAll === 'boolean' ? patch.approveAll : undefined,
}));
handleWork('computer:running-apps', () => computer.runningApps());
handleWork('computer:log', () => computer.log());
handleWork('computer:clear-log', () => computer.clearLog());
// Claude's browser and computer-use tools work through Work Remote too: Claude Code runs on the host,
// and acts on the host's pages and screen while another PC controls it (her ask, 2026-12-03).
// work_session: agents start Work Chat conversations, from outside Work too when she turned it on.
const agentSessions = remoteOnly ? null : createAgentSessions({ state, chatIn: (folder) => phoneUnit(folder), openChat: openChatOn, find: (id) => chats.find(id) });
handleWork('sessions:outside', (e) => (e[delegated] || !agentSessions ? null : agentSessions.outside()));
handleWork('sessions:set-outside', (e, on) => { if (e[delegated] || !agentSessions) throw new Error('Only on this PC.'); return agentSessions.setOutside(on === true); });
// Claude Code outside Work uses MiniBrowser, once she lets it in MiniBrowser's … menu.
const miniAgent = remoteOnly ? null : createMiniAgent({ mini: () => nativeMini, state, frames: agentFrames,
  idle: (process.env.MINI_BROWSER_TEST === '1' && Number(process.env.MINI_AGENT_IDLE)) || undefined });
const bridge = startAgentBridge({ miniAgent, workData, fixture: isolated ? workData : undefined, scripts: SCRIPTS, windows, terminals, servers,
  computer, frames: agentFrames, turns: agentTurns, handing, profiles: { list: () => miniProfiles().profileList(), open: openProfileTab, bookmarks: (p, q) => miniProfiles().profileBookmarks(p, q) },
  taskWindow: () => tasks, sessions: agentSessions, reveal: (record) => { if (record.win.isMinimized()) record.win.restore(); record.win.show(); record.win.focus(); } });
const files = startFiles({ handleWork, isAppWindow, senderWindow, sameDir, scripts: SCRIPTS,
  canOperate: e => !remote.blocksLocal(recordOf(e.sender)),
  canWatch: (e, folder) => { const r = ownRecord(e); return remote.mode(r) !== 'remote' && (!remote.blocksLocal(r) || sameDir(r?.workspace, folder)); },
  // A file changed in the window's folder: told to the window, and to the phones showing its Chat.
  monitor: (record, channel, ...args) => { remote.send(record, channel, ...args); phoneLink?.event(record, channel, args); }, recordOf,
});
// A piece of a file in the window's folder, for Work Remote's downloads (file-pieces.cjs).
handleWork('fs:read-piece', (e, file, offset, length) => readPiece(ownRecord(e).workspace, file, offset, length));
const agents = startAgents({ workExecutable, isolated, state, windows, trusted: event => miniCaller(event), handle: handleWork }); // through Work Remote too

let choosingFolder = false;
async function moveToWork(tab) {
      await workReady;
      if (choosingFolder) throw new Error('Choose a folder in Work first.');
      const preferred = windows.get(lastWorkWindow);
      const record = preferred?.workspace ? preferred : [...windows.values()].reverse().find(item => item.workspace);
      if (record) return moveNativeTab(record, tab);

      // The folder Work last opened is used again, as long as it still exists.
      const remembered = state.read().lastWorkspace;
      let known = false;
      try { known = typeof remembered === 'string' && fs.statSync(remembered).isDirectory(); } catch {}
      if (known) {
        const target = openWorkspace({ workspace: remembered });
        return moveNativeTab(windows.get(target.id), tab);
      }

      // Same empty-window flow as the shortcut, but keep both windows in the
      // shared host so MiniBrowser can hand off the original WebContents.
      const empty = (preferred || [...windows.values()].at(-1))?.win || createWindow();
      choosingFolder = true;
      try {
        focusWindow(empty);
        const workspace = await files.pickWorkspaceFolder(empty);
        if (!workspace) return;
        if (!canMoveNativeTab(tab) || tab.owner.active !== tab || tab.owner.window.isDestroyed()) return;
        const target = openWorkspace({ workspace });
        moveNativeTab(windows.get(target.id), tab);
        if (target !== empty && !empty.isDestroyed() && !windows.get(empty.id)?.workspace) empty.close();
      } finally {
        choosingFolder = false;
      }
}
// Protect the data if an old Work install is still running during migration.
let workspaceLease;
const workReady = app.whenReady().then(async () => {
  if (isWin) {
    workspaceLease = net.createServer(socket => socket.destroy());
    const hash = crypto.createHash('sha256').update(workData.toLowerCase()).digest('hex').slice(0, 20);
    await new Promise((resolve, reject) => {
      workspaceLease.once('error', reject);
      workspaceLease.listen('\\\\.\\pipe\\mdfx-work-data-' + hash, resolve);
    }).catch(error => {
      if (error.code === 'EADDRINUSE') throw new Error('Quit the other Work instance first, then reopen Work.');
      throw error;
    });
  }
  if (!remoteOnly) await bridge.start(); // the agents' browser tools are the host's, through Work Remote
  // Work Remote's previews of the host's files, for Work's own pages (their session only).
  session.defaultSession.protocol.handle(PREVIEW_SCHEME, remote.previewHandler);
  Menu.setApplicationMenu(null);
  applyTheme(state.read().theme);
  if (initialLaunch) openFromLaunch(initialLaunch.argv, initialLaunch.cwd, initialLaunch);
  remote.startNetwork();
  // A Work running on separate test data leaves the agents' settings alone.
  if (app.isPackaged && !isolated && !remoteOnly) {
    agents.registerAgents().catch(console.error);
    if (miniAgent.on()) agents.registerMini().catch(console.error);
  }
});
workReady.catch(error => {
  if (initialLaunch) {
    dialog.showErrorBox('Could not open Work', error.message);
    quitIfIdle();
  } else console.error(error);
});
app.on('before-quit', () => { appQuitting = true; notifications.close(); computer.close(); agentTurns.close(); agentFrames.close(); tasks?.close(); });
app.on('will-quit', () => {
  remote.shutdown();
  servers.stopAll();
  bridge.close();
  workspaceLease?.close();
});
// Tests only (the installed edition refuses MINI_BROWSER_TEST): the tray, which a test can't click.
if (process.env.MINI_BROWSER_TEST === '1') {
  global.__workTray = {
    state: () => ({ icon: !!trayIcon, shown: trayShown?.win.id ?? null, tooltip: trayIcon ? 'Work Chat' : null,
      image: trayIcon ? appIcons.appIcon('workTray') : null, units: trayUnits().map((r) => ({ id: r.win.id, workspace: r.workspace || '', visible: r.win.isVisible() })),
      remote: [...remoteIcons].filter(([r]) => !r.win.isDestroyed()).map(([r, x]) => ({ id: r.win.id, name: x.name, workspace: r.workspace || '', visible: r.win.isVisible(), image: appIcons.appIcon('remoteTray') })) }),
    click: reopenTray, exit: () => exitTray(),
    remoteClick: (id) => { const r = windows.get(id); if (r) showRemote(r); },
    remoteExit: (id) => { const r = windows.get(id); if (r) return exitRemote(r); },
    sameBrowser: (a, b) => { const x = windows.get(a)?.browserSession, y = windows.get(b)?.browserSession; return !!x && x === y; },
    hasBrowser: (id) => !!windows.get(id)?.browserSession,
  };
  // The task list's window, pop-ups and clock (tasks.cjs).
  global.__workTasks = tasks && { ...tasks.test, toggle: tasks.toggle, tick: tasks.tick, error: tasks.error, agentWindow: tasks.agentWindow };
}
return {
  moveToWork,
  // Schemes Work needs registered as privileged; the host makes Electron's one call for them all.
  schemes: [PREVIEW_PRIVILEGES],
  attachMini: controller => { nativeMini = controller; },
  // MiniBrowser's "Let Claude use MiniBrowser": turning it on also gives Claude Code the tools (agents.cjs).
  agents: { on: () => !!miniAgent?.on(), set: value => { if (miniAgent?.set(value) && app.isPackaged && !isolated) agents.registerMini().catch(console.error); } },
  // `minibrowser` / `mini-` in a terminal: that terminal closes once MiniBrowser shows, as for `work`.
  closeLauncherTerminal: (pid, win) => closeLauncherTerminal(pid, win),
  attachDreaming: controller => { dreaming = controller; },
  // MiniBrowser's tray Exit and its quit check ask this: with Work's or Dreaming's windows open,
  // it closes only its own windows and the host stays.
  hasWindows: () => windows.size > 0 || !!dreaming?.hasWindows(),
  theme: {
    saved: () => state.read().theme,
    // { theme: 'light' | 'dark', colours: { work, mini } }
    get: () => appearance(),
    // set({ theme })
    set: setAppearance,
    onChange: listener => { themeListeners.add(listener); return () => themeListeners.delete(listener); },
  },
  openFromLaunch: (argv, cwd, launch) => workReady.then(() => openFromLaunch(argv, cwd, launch)),
};
}

module.exports = { startWork };
