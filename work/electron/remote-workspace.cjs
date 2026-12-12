
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app, dialog, nativeImage, safeStorage, shell } = require('electron');
const { storeRemoteAccounts } = require('./remote-accounts.cjs');
const { createRemoteService } = require('./remote-service.cjs');
const { createWorkNetwork } = require('./remote-network.cjs');
const { createDownloads } = require('./remote-download.cjs');
const { createUploadHost, createUploads } = require('./remote-upload.cjs');
const { createPreviews } = require('./remote-preview.cjs');
const { createTalkFiles, validId: validFileId } = require('./remote-talk-files.cjs');
const { within, filesWithin, FILE_ARGS, readFits } = require('./confine.cjs');
const { shownHistory } = require('./terminal-history.cjs');

// Calls the PC in control forwards to the host.
const COMPATIBLE = new Set([
  'fs:read', 'fs:read-piece', 'fs:readdir', 'fs:list-all', 'fs:kinds', 'fs:search', 'fs:write',
  'fs:create', 'fs:rename', 'fs:trash', 'fs:place', 'fs:move-to',
  'pty:spawn', 'pty:attach', 'pty:resize', 'pty:write', 'pty:kill', 'pty:paste-image',
  'servers:list', 'servers:launch', 'servers:stop', 'servers:ensure-file',
  // Chat: Claude Code, its conversations, settings, plugins and modes are the host's.
  'chat:list', 'chat:read', 'chat:usage', 'chat:commands', 'chat:settings', 'chat:plugins', 'chat:plugins-available',
  'chat:plugin', 'chat:servers', 'chat:server', 'chat:image', 'chat:keep-awake', 'chat:profile', 'chat:set-profile',
  'claude-manager:load', 'claude-manager:save', 'claude-manager:replace', 'claude-manager:create-prompt', 'claude-manager:commands',
  'claude-manager:create-command', 'claude-manager:rename-mode', 'claude-manager:delete-mode',
  'claude-manager:rename-command', 'claude-manager:delete-command', 'claude-manager:launch',
  // Claude's browser tools: the host's, where Claude runs. (Computer use, Dreaming and MiniBrowser
  // stay out of Work Remote.)
  'agents:status', 'agents:set',
]);
// Calls that can take longer than one may wait (Claude Code's plugin commands): the host starts
// them, and this PC asks until they're done (callSlow).
const SLOW = new Set(['chat:plugins', 'chat:plugin']);
// The browser's pages are the host's: the PC in control sees pictures of them and sends her input
// (remote-browser.cjs, src/remote/browser-mirror.js). Its own pages, set aside during a session,
// still answer these.
const LOCAL_IN_REMOTE = new Set(['browser:view', 'browser:active', 'browser:place', 'browser:devtools',
  // Voice typing (Win+H) types into this PC's window.
  'dictation:start']);
const LOCAL_EVENTS = new Set(['browser:view-state', 'browser:open-tab']);
const RESULTS = new Set(['fs:changed', 'pty:data', 'pty:exit']);
// While the host has control (3.1.2), the PC that handed it over watches: only these of its calls go
// through (reads; the browser's pictures, not her input), and nothing of the host's changes for it.
const WATCH = new Set(['fs:read', 'fs:read-piece', 'fs:readdir', 'fs:list-all', 'fs:kinds', 'fs:search', 'pty:attach',
  'servers:list', 'chat:list', 'chat:read', 'chat:usage', 'chat:commands', 'chat:settings', 'chat:plugins-available', 'chat:profile',
  'chat:servers', 'claude-manager:load', 'claude-manager:commands', 'agents:status']);
const METHODS = new Set(['accounts', 'accountFor', 'history', 'stopSharing', 'changePassword', 'deleteAccount', 'forget',
  'settings', 'saveSettings', 'createNetwork', 'joinNetwork', 'leaveNetwork']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const inside = (root, file) => {
  if (typeof root !== 'string' || typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const rel = path.relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// easytier: the path of easytier-core.exe, for the Work network (remote-network.cjs).
// endPages(record): a session this window controlled ended (its pop-ups go).
// controlEnded(record): no one controls this window now (main lets go of what the session kept on).
// controlStarted(record): this window starts controlling another PC, or being controlled.
// browser: the host's end of the browser (remote-browser.cjs).
// chatFolder(id): the folder a conversation runs in, or null (chat-sessions.cjs folderOf).
function createRemoteWorkspace({ routes, workData, sameDir, run, terminals, lock, direct, easytier, endPages = () => {},
  controlEnded = () => {}, controlStarted = () => {}, browser = null, chatFolder = () => null }) {
  let service;
  // Share at sign-in: how long until it tries again (shareAgain); tests make it short.
  const shareRetry = process.env.MINI_BROWSER_TEST === '1' && Number(process.env.WORK_REMOTE_SHARE_RETRY)
    ? [Number(process.env.WORK_REMOTE_SHARE_RETRY)] : [5000, 15000, 30000, 60000];
  const modes = new WeakMap(); // record -> its last mode (onState)
  const stallAsking = new WeakSet(); // windows asked about a late answer now
  const jobs = new Map(); // SLOW calls running on this host: id -> { record, done, value, error }
  function send(record, channel, ...args) {
    if (record && !record.win.isDestroyed()) record.win.webContents.send(channel, ...args);
  }
  // The other PC asks for control: its card shows in this window, which flashes in the taskbar
  // while it isn't the one in front (her report: no one saw the question).
  function asked(record) {
    send(record, 'remote:control', { type: 'control', ask: true });
    flash(record);
  }
  function flash(record) {
    const { win } = record;
    if (win.isDestroyed() || win.isFocused() || !win.isVisible()) return;
    win.flashFrame(true);
    win.once('focus', () => { if (!win.isDestroyed()) win.flashFrame(false); });
  }
  function view(record, method, ...args) {
    // Only fixed methods of Work's trusted renderer. Peer data is serialized as values, not source.
    return record.win.webContents.executeJavaScript(
      'window.__app.remoteWorkspace.' + method + '(...JSON.parse(' + JSON.stringify(JSON.stringify(args)) + '))');
  }
  // The chat between the two PCs of a session (src/remote/talk.js): its lines, kept in memory while
  // the window is open; a new session starts empty. typing: the host's person is in the chat's box,
  // so its keys get past the lock (main.cjs).
  const talks = new WeakMap(); // record -> { lines: [{ side: 'host' | 'control', text, at }], typing }
  const talkOf = record => { let t = talks.get(record); if (!t) talks.set(record, t = { lines: [], typing: false }); return t; };
  const talkText = text => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim().slice(0, 2000) : '');
  // A pointer position from either side (src/remote/pointer.js): a part of the window and how far
  // across it; or gone, when it left the window.
  const cleanPointer = p => {
    if (!p || typeof p !== 'object') return null;
    if (p.gone === true) return { gone: true };
    const key = typeof p.key === 'string' && /^(?:[a-z][a-z-]{0,30}|turn:\d{1,16})$/.test(p.key) ? p.key : null;
    const n = v => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(2, Math.round(v * 10000) / 10000)) : null);
    const fx = n(p.fx), fy = n(p.fy);
    if (!key || fx === null || fy === null) return null;
    return { key, fx, fy, ...(p.click === true ? { click: true } : {}) };
  };
  const inSession = record => ['remote', 'controlled', 'viewed'].includes(mode(record));
  // A line from the other PC: words, or a file (its id, name and size; remote-talk-files.cjs).
  const talkFile = file => (file && validFileId(file.id) && typeof file.name === 'string' && file.name && file.name.length <= 260 &&
    Number.isSafeInteger(file.size) && file.size >= 0 ? { id: file.id, name: file.name, size: file.size } : null);
  const talkLine = (line, side) => {
    if (!line || line.side !== side || !Number.isFinite(line.at)) return null;
    if (line.file) { const file = talkFile(line.file); return file ? { side, at: line.at, file } : null; }
    return talkText(line.text) === line.text && line.text ? { side, text: line.text, at: line.at } : null;
  };
  function heard(record, line) {
    const t = talkOf(record);
    t.lines.push(line);
    if (t.lines.length > 200) t.lines.shift();
    send(record, 'remote:talk', line);
    return line;
  }
  // Share at sign-in (Settings › Remote; her ask, 2026-12-12): a window Work opened for an account when
  // she signed in to Windows shares its folder by itself. The network may not be up yet, and a sleep or a
  // dropped line ends a share, so it tries again (after 5 s, then up to a minute apart) until it is shared.
  // Stop sharing, another folder, a deleted account or the switch turned off ends that, as does using the
  // window to control another PC. Only main says which account (record.args.share), never the page.
  const kept = new Map(); // record -> { id, tries, timer }
  function dropKept(record) { clearTimeout(kept.get(record)?.timer); kept.delete(record); }
  function shareAgain(record) {
    const k = kept.get(record);
    if (!k) return;
    clearTimeout(k.timer);
    k.timer = setTimeout(() => shareKept(record), shareRetry[Math.min(k.tries++, shareRetry.length - 1)]);
  }
  async function shareKept(record) {
    const k = kept.get(record);
    if (!k) return;
    if (record.closing || record.win.isDestroyed() || !backend().signInAccounts().some(a => a.id === k.id && a.signIn)) { dropKept(record); return; }
    if (mode(record) !== 'local') return; // shared meanwhile
    try { await backend().share(record, k.id); k.tries = 0; }
    catch (error) { console.error('Share at sign-in:', error.message); if (kept.get(record) === k) shareAgain(record); }
  }
  function shareAtSignIn(record) {
    const id = record.args?.share;
    if (!id || kept.has(record)) return false;
    kept.set(record, { id, tries: 0, timer: null });
    shareKept(record).catch(console.error);
    return true;
  }
  function keptState(record, state) {
    if (!kept.has(record)) return;
    if (state.mode === 'remote') dropKept(record);
    else if (state.mode === 'local') { if (state.reason === 'lost') shareAgain(record); else dropKept(record); }
  }
  const store = () => storeRemoteAccounts(workData, safeStorage, sameDir);
  const backend = () => service ??= (accounts => createRemoteService({
    routes, store: accounts, direct,
    // Tests only: a shorter wait for a late answer (remote-service.cjs ANSWER_WAIT).
    answerWait: (process.env.MINI_BROWSER_TEST === '1' && Number(process.env.WORK_REMOTE_ANSWER_WAIT)) || undefined,
    network: easytier ? createWorkNetwork({ store: accounts, binary: easytier, pidFile: path.join(workData, 'work-network.pid') }) : null,
    onState(record, state) {
      // A session starts (this window controls another PC, or is controlled): its pop-ups from before go.
      const before = modes.get(record);
      modes.set(record, state.mode);
      // Control handed over within a session (controlled <-> viewed) starts nothing new.
      const hosting = m => m === 'controlled' || m === 'viewed';
      if ((state.mode === 'remote' && before !== 'remote') || (hosting(state.mode) && !hosting(before))) { talks.delete(record); controlStarted(record); }
      if (!hosting(state.mode)) views.delete(record);
      if (!hosting(state.mode) && state.mode !== 'remote') talkFiles.closeAll(record); // the session ended: its files stop
      if (state.mode !== 'controlled' && talks.has(record)) talkOf(record).typing = false;
      if (state.mode === 'viewed' && before === 'controlled') views.set(record, new Set(terminals().remoteHistory(record.win.id).map(([id]) => id)));
      if (state.mode !== 'remote') { previews.forget(record); endPages(record); }
      if (state.mode !== 'controlled') {
        uploadHost.closeAll(record);
        for (const [id, job] of jobs) if (job.record === record) jobs.delete(id);
        controlEnded(record);
      }
      if (state.mode === 'controlled') lock(record);
      else if (state.mode === 'local') record.menuDone?.(null);
      send(record, 'remote:state', state);
      keptState(record, state);
      // A late answer: stop or wait? (remote-service.cjs ANSWER_WAIT). Flashes once each time it asks.
      const asking = !!state.stalled?.asking;
      if (asking && !stallAsking.has(record)) flash(record);
      if (asking) stallAsking.add(record); else stallAsking.delete(record);
    },
    onEvent(record, data) {
      if (data.type === 'pointer') { const value = cleanPointer(data.value); if (value && inSession(record)) send(record, 'remote:pointer', value); return; }
      if (data.type === 'snapshot') send(record, 'remote:snapshot', data.value);
      else if (data.type === 'control' && data.ask) asked(record);
      else if (data.type === 'control') send(record, 'remote:control', data);
      else if (data.type === 'view' && mode(record) === 'remote' && data.value && typeof data.value === 'object') send(record, 'remote:host-view', data.value);
      else if (RESULTS.has(data.channel) && Array.isArray(data.args)) send(record, data.channel, ...data.args);
      else if (data.type === 'talk' && mode(record) === 'remote') {
        const line = talkLine(data.line, 'host');
        if (!line) return;
        if (line.file) Object.assign(line.file, { state: 'progress', received: 0 }); // coming: saved here by itself
        heard(record, line);
        if (line.file) talkFiles.fetch(record, line.file);
      }
    },
    // What the PC in control starts from: this window's state and its terminals, each one's output or,
    // once that was cut, its screen here, with the size it was drawn at (terminal-history.cjs).
    async snapshot(record) {
      const snapshot = await view(record, 'snapshot');
      const entries = terminals().remoteHistory(record.win.id);
      const { output, drawn } = await shownHistory(entries, entries.map(([id]) => id), cut => view(record, 'screens', cut));
      return { ...snapshot, output: [...output], drawn: [...drawn].map(([id, [cols, rows]]) => [id, cols, rows]) };
    },
    async action(record, name, args, valid) {
      if (!valid() || record.win.isDestroyed()) throw new Error('Work Remote is disconnected.');
      if (name === 'control') return controlAsked(record, args[0]);
      // The host has control: the other PC watches (WATCH), its browser's pictures at the host's size.
      if (mode(record) === 'viewed') {
        // A view the PC in control sent as it handed control over, before it knew: stale, and dropped.
        // (Refused, it made that PC end the session: workspace.js flush disconnects on an error.)
        if (name === 'view') return false;
        if (name === 'browser' && browser && args?.[0] === 'frame') return browser.action(record, view, ['frame', args[1], args[2]]);
        if (name !== 'talk' && name !== 'job' && !name.startsWith('talk:') && !WATCH.has(name)) throw new Error(`${service?.state(record).device || 'The host'} has control now. Ask for it to do this.`);
      }
      if (name === 'view') return view(record, 'apply', { ...args[0], output: terminals().remoteHistory(record.win.id) }, false);
      if (name.startsWith('upload:')) return uploadHost.action(record, name, args);
      if (name.startsWith('talk:')) return talkFiles.hostAction(record, name, args);
      if (name === 'browser' && browser) return browser.action(record, view, args);
      if (name === 'talk') {
        const text = talkText(args[0]);
        if (!text) throw new Error('Nothing to send.');
        return heard(record, { side: 'control', text, at: Date.now() });
      }
      if (name === 'job') {
        const id = String(args[0]), job = jobs.get(id);
        if (!job || job.record !== record) throw new Error('The host lost this request.');
        if (!job.done) return { pending: true };
        jobs.delete(id);
        if (job.error) throw new Error(job.error);
        return { value: job.value };
      }
      if (!COMPATIBLE.has(name)) throw new Error('This action is not available through Work Remote.');
      if (!Array.isArray(args)) args = [];
      // The shared folder holds (3.0): Files, and the conversations read, resumed or forked, only
      // there, links and junctions followed (confine.cjs). Terminals and Claude Code run as the host's
      // user, in that folder: not a sandbox.
      if (Object.hasOwn(FILE_ARGS, name) && !filesWithin([record.workspace].filter(Boolean), name, args)) {
        throw new Error('Only the shared folder’s files are open through Work Remote.');
      }
      const ours = id => { const f = typeof id === 'string' ? chatFolder(id) : null; return !!f && within(record.workspace, f); };
      // A conversation is read only once its folder is known to be the shared one. One with no folder
      // known yet (new: its transcript not written, or not indexed yet) answers as missing, unread, as a
      // conversation with no transcript does, and Chat asks again; one known to be elsewhere is refused.
      if (name === 'chat:read' && !ours(args[0])) {
        if (typeof args[0] === 'string' && chatFolder(args[0])) throw new Error('That conversation isn’t in the shared folder.');
        return { missing: true };
      }
      if (name === 'fs:read') await readFits(args[0]);
      if (name === 'pty:spawn') args = [{ ...args[0], cwd: record.workspace }];
      // Chat's Claude Code starts in the shared folder, as a terminal does, with only its folders
      // added. A conversation picked up again (resumed, forked) keeps its own folder on the host (one in
      // the shared folder), where Claude Code keeps its transcript. The Claude Code manager's
      // own launch has no session: main starts it in the shared folder.
      if (name === 'claude-manager:launch' && args[2] && typeof args[2] === 'object') {
        const session = args[2];
        const addDirs = Array.isArray(session.addDirs) ? session.addDirs.filter(dir => inside(record.workspace, dir) && within(record.workspace, dir)) : undefined;
        const again = session.resume === true || session.forkFrom != null;
        if (again && !ours(session.resume === true ? session.id : session.forkFrom)) throw new Error('That conversation isn’t in the shared folder.');
        const cwd = again && typeof session.cwd === 'string' && within(record.workspace, session.cwd) ? session.cwd : record.workspace;
        args = [args[0], args[1], { ...session, cwd, addDirs: addDirs?.length ? addDirs : undefined }];
      }
      if (SLOW.has(name)) {
        if (jobs.size >= 16) throw new Error('Work Remote is busy. Try again in a moment.');
        const id = randomUUID(), job = { record, done: false };
        jobs.set(id, job);
        Promise.resolve().then(() => run(record, name, args)).then(value => { job.value = value; }, error => { job.error = String(error?.message || error); })
          .finally(() => { job.done = true; });
        return { job: id };
      }
      const result = await run(record, name, args);
      if (name === 'fs:write' && result?.revision && !record.win.isDestroyed()) {
        await view(record, 'saved', args[0], args[1], result.revision);
      }
      // A conversation started from afar: the host's Chat takes it in at once, not with the next view
      // update (the link could drop before it, leaving Claude Code running here with no tab).
      const session = args[2];
      if (name === 'claude-manager:launch' && session && Number.isSafeInteger(result?.id) && !record.win.isDestroyed()) {
        const chat = session.chat && typeof session.chat === 'object' ? session.chat : {}; // Chat's own (chat.js launchInfo)
        await view(record, 'adoptChat', { ...chat, id: session.id, ptyId: result.id, account: session.account || '',
          cwd: session.cwd, permission: session.permissionMode || '', forkFrom: session.forkFrom || null, started: session.resume === true,
          config: args[0] && typeof args[0] === 'object' ? args[0] : null }).catch(() => {});
      }
      return result;
    },
  }))(store());
  const mode = record => service?.state(record).mode || 'local';
  const controlled = record => mode(record) === 'controlled';
  const viewing = record => mode(record) === 'remote' && !!service?.state(record).viewing;
  // On the host, while it has control: the terminals the watching PC has (it was given their output).
  const views = new WeakMap();
  // The PC in control's side of control (control:give, ask, refuse), on the host.
  function controlAsked(record, what) {
    if (what === 'give' && controlled(record)) return service.setDriver(record, 'host');
    if (what === 'ask' && mode(record) === 'viewed') { asked(record); return true; }
    if (what === 'refuse' && controlled(record)) { send(record, 'remote:control', { type: 'control', refused: true }); return true; }
    throw new Error('That isn’t possible now.');
  }
  const gated = record => !!(record?.remoteEnabled && !record.closing && mode(record) === 'local');
  // Workspace actions (files, terminals, pages, state): while this window controls another PC they
  // would reach this PC's own, so they are refused here, or forwarded to the host.
  const blocksLocal = record => !!record && (controlled(record) || gated(record) || mode(record) === 'remote');
  // Window actions (zoom, text zoom, pin, book mode, hidden bars): they change only this window, so
  // they work while it controls another PC, and are refused only while it is controlled or gated.
  const blocksWindow = record => !!record && (controlled(record) || gated(record));
  // Downloads of the host's files, on the PC in control (remote-download.cjs).
  const downloadFolder = () => backend().settings().downloads || app.getPath('downloads');
  const piece = (record, file, offset, length) => backend().call(record, 'fs:read-piece', file, offset, length);
  const downloads = createDownloads({ fetch: piece, folder: downloadFolder, send: (record, event) => send(record, 'remote:download', event) });
  // Uploads of this PC's files into the host's folder (remote-upload.cjs): this PC's end sends
  // them, the host's end writes them inside the shared folder only.
  const uploads = createUploads({ call: (record, name, args) => backend().call(record, name, ...args), send: (record, event) => send(record, 'remote:upload', event) });
  const uploadHost = createUploadHost({ root: record => record.workspace });
  // Files in the chat between the two PCs, either way (remote-talk-files.cjs). They are saved in the
  // same folder as downloads: one folder on each PC for what Work Remote brings (Downloads by default).
  function fileChanged(record, id, patch) {
    const line = talks.get(record)?.lines.find(l => l.file?.id === id);
    if (line) Object.assign(line.file, patch);
    send(record, 'remote:talk-file', { id, ...patch });
  }
  // A small picture of an image file, for its line (nativeImage reads PNG, JPEG, GIF, BMP and ICO).
  const thumbnail = file => {
    try {
      if (typeof file !== 'string' || !/\.(png|jpe?g|gif|bmp|ico|webp)$/i.test(file) || fs.statSync(file).size > 20 * 1024 * 1024) return null;
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const scale = Math.min(1, 240 / width, 240 / height);
      return (scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }) : image).toDataURL();
    } catch { return null; }
  };
  const talkFiles = createTalkFiles({
    call: (record, name, args) => backend().call(record, name, ...args),
    tell: (record, line) => service?.event(record, { type: 'talk', line }),
    heard, changed: fileChanged, folder: () => downloadFolder(), thumbnail,
    temp: path.join(app.getPath('temp'), 'Work Remote chat'),
  });
  // This PC's side in the chat: the host's or the PC in control's.
  const talkSide = record => {
    const m = mode(record);
    if (m === 'controlled' || m === 'viewed') return 'host';
    if (m === 'remote') return 'control';
    throw new Error('Work Remote is not connected.');
  };
  // This side, if the other PC takes files (a Work before 3.2 doesn't).
  const filesSide = record => {
    const side = talkSide(record);
    if (!service?.supports(record, 'talk-files')) {
      const other = side === 'host' ? service?.state(record).controller : service?.state(record).session?.host;
      throw new Error(`${other || 'The other PC'} has an older Work, which can’t take files in the chat. Update it to 3.2 or later.`);
    }
    return side;
  };
  const talkFileOf = (record, id) => talks.get(record)?.lines.find(l => l.file?.id === id)?.file || null;
  // Where downloads and received files go, chosen from either side (the pill's menu, the chat's).
  async function chooseFolder(record) {
    const choice = await dialog.showOpenDialog(record.win, {
      title: 'Files from Work Remote go to', defaultPath: downloadFolder(), properties: ['openDirectory', 'createDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return null;
    backend().saveSettings({ downloads: choice.filePaths[0] });
    return downloadFolder();
  }
  // Previews of the host's images, video, audio and PDFs (remote-preview.cjs).
  const inControl = record => mode(record) === 'remote' && !record.win.isDestroyed();
  const previews = createPreviews({ fetch: piece, alive: inControl });
  // Starting one of the host's dev servers can take up to 30 s, longer than a call may wait, so the
  // host starts it and this PC asks until it answers.
  async function startServer(record, name) {
    const started = await backend().call(record, 'servers:launch', name);
    if (started?.url || started?.error) return started;
    const end = Date.now() + 40000;
    while (Date.now() < end && mode(record) === 'remote') {
      await sleep(500);
      const server = (await backend().call(record, 'servers:list'))?.servers?.find(s => s.name === name);
      if (!server) return { error: `No server named "${name}" on the host.` };
      if (server.error) return { error: server.error };
      if (server.state === 'running' || server.state === 'running-elsewhere') return { url: server.url };
    }
    return { error: `"${name}" did not answer on the host.` };
  }
  // A SLOW call: started on the host, then asked about until it's done (an install can take minutes).
  async function callSlow(record, name, args) {
    const started = await backend().call(record, name, ...args);
    if (typeof started?.job !== 'string') throw new Error('The host could not start this.');
    const end = Date.now() + 330000;
    while (Date.now() < end) {
      await sleep(500);
      if (mode(record) !== 'remote') throw new Error('Work Remote is not connected.');
      const answer = await backend().call(record, 'job', started.job);
      if (!answer?.pending) return answer?.value;
    }
    throw new Error('The host did not finish in time.');
  }
  // Methods for the window of the PC in control: previews, downloads and their folder, uploads.
  const IN_CONTROL = {
    // The host's browser: its tabs and pictures, and her input into its pages.
    browser(record, ...args) {
      if (mode(record) !== 'remote') throw new Error('Work Remote is not connected.');
      return backend().call(record, 'browser', ...args);
    },
    previewUrl(record, file) {
      if (mode(record) !== 'remote') throw new Error('Work Remote is not connected.');
      return previews.url(record, file);
    },
    download(record, file) {
      if (mode(record) !== 'remote') throw new Error('Downloads come from a PC you control through Work Remote.');
      return downloads.start(record, file);
    },
    cancelDownload: (_record, id) => downloads.cancel(id),
    showDownload(_record, id) {
      const file = downloads.saved(id);
      if (file) shell.showItemInFolder(file);
      return !!file;
    },
    downloadFolder: () => downloadFolder(),
    chooseDownloads: record => chooseFolder(record),
    // file: a path on this PC; folder: one on the host, where it goes.
    upload(record, file, folder) {
      if (mode(record) !== 'remote') throw new Error('Uploads go to a PC you control through Work Remote.');
      return uploads.start(record, file, folder);
    },
    cancelUpload: (_record, id) => uploads.cancel(id),
    // This PC's files to upload, from its own file picker: their paths, or [] if none were chosen.
    async chooseUploads(record) {
      if (mode(record) !== 'remote') throw new Error('Uploads go to a PC you control through Work Remote.');
      const choice = await dialog.showOpenDialog(record.win, {
        title: `Upload to ${service?.state(record).session?.host || 'the host'}`, defaultPath: app.getPath('documents'), properties: ['openFile', 'multiSelections'],
      });
      return choice.canceled ? [] : choice.filePaths;
    },
  };
  // Control within a session, from either side (3.1.2): give it to the other PC, ask the other for it,
  // or say no to its asking; on the host, end the session. The side with control decides.
  const CONTROL = {
    async control(record, what) {
      const m = mode(record);
      if (m === 'remote') {
        if (!['give', 'ask', 'refuse'].includes(what)) throw new Error('Invalid control.');
        return backend().call(record, 'control', what);
      }
      if (m === 'viewed' && what === 'give') return backend().setDriver(record, 'control');
      if (m === 'viewed' && what === 'refuse') return backend().tellControl(record, { refused: true });
      if (m === 'controlled' && what === 'ask') return backend().tellControl(record, { ask: true });
      if ((m === 'viewed' || m === 'controlled') && what === 'end') { backend().endControl(record); return true; }
      throw new Error('That isn’t possible now.');
    },
    // The host's window as it changes while it has control, for the PC watching (src/remote/workspace.js
    // hostFlush): terminals and conversations new to it come with their output.
    async hostView(record, delta) {
      if (mode(record) !== 'viewed' || !delta || typeof delta !== 'object') return false;
      const known = views.get(record) || new Set();
      views.set(record, known);
      const ids = [...(Array.isArray(delta.terms) ? delta.terms : []), ...(Array.isArray(delta.chats) ? delta.chats : [])]
        .map(t => t?.ptyId).filter(id => Number.isSafeInteger(id) && !known.has(id));
      const value = { ...delta, sizes: terminals().sizes(record.win.id) };
      if (ids.length) {
        const { output, drawn } = await shownHistory(terminals().remoteHistory(record.win.id), ids, cut => view(record, 'screens', cut));
        for (const id of ids) known.add(id);
        value.output = [...output];
        value.drawn = [...drawn].map(([id, [cols, rows]]) => [id, cols, rows]);
      }
      service?.event(record, { type: 'view', value });
      return true;
    },
  };
  // The chat's calls, from either side; the host's work while it is controlled.
  const TALK = {
    async say(record, text) {
      const clean = talkText(text);
      if (!clean) throw new Error('Nothing to send.');
      if (controlled(record) || mode(record) === 'viewed') {
        const line = heard(record, { side: 'host', text: clean, at: Date.now() });
        service?.event(record, { type: 'talk', line });
        return line;
      }
      if (mode(record) !== 'remote') throw new Error('Work Remote is not connected.');
      const line = talkLine(await backend().call(record, 'talk', clean), 'control');
      if (!line) throw new Error('The host did not take the message.');
      return heard(record, line);
    },
    talk: record => talkOf(record).lines,
    typing(record, on) { talkOf(record).typing = !!on && controlled(record); return true; },
    // Files (remote-talk-files.cjs): this PC's sent into the chat, a pasted picture, one stopped,
    // one opened or shown in its folder (the copy on this PC), and where received ones go.
    talkSend: (record, files) => talkFiles.send(record, filesSide(record), files),
    talkPaste: (record, data, type) => talkFiles.paste(record, filesSide(record), data, type),
    talkCancel: (record, id) => talkFiles.cancel(record, talkSide(record), id),
    async talkChoose(record) {
      const side = talkSide(record);
      const other = side === 'host' ? service?.state(record).controller : service?.state(record).session?.host;
      const choice = await dialog.showOpenDialog(record.win, {
        title: `Send to ${other || 'the other PC'}`, defaultPath: app.getPath('documents'), properties: ['openFile', 'multiSelections'],
      });
      return choice.canceled ? [] : choice.filePaths;
    },
    async talkOpen(record, id) {
      const file = talkFileOf(record, id), where = file?.path || file?.local;
      if (!where || !fs.existsSync(where)) throw new Error('That file isn’t on this PC any more.');
      const error = await shell.openPath(where);
      if (error) throw new Error(error);
      return true;
    },
    talkShow(record, id) {
      const file = talkFileOf(record, id), where = file?.path || file?.local;
      if (!where || !fs.existsSync(where)) throw new Error('That file isn’t on this PC any more.');
      shell.showItemInFolder(where);
      return true;
    },
    talkFolder: () => downloadFolder(),
    talkChooseFolder: record => chooseFolder(record),
    async talkOpenFolder() { const error = await shell.openPath(downloadFolder()); if (error) throw new Error(error); return true; },
  };
  return {
    mode, controlled, gated, blocksLocal, blocksWindow, viewing,
    // While this PC watches the host (it gave control): what it may still ask of the host.
    watches: name => WATCH.has(name),
    // The host's person is typing in the chat (main.cjs lets those keys past the lock).
    talkTyping: record => !!talks.get(record)?.typing && controlled(record),
    forwards: name => COMPATIBLE.has(name),
    slow: name => SLOW.has(name),
    callSlow,
    // The folder shared with this window while it controls another PC (its pop-ups name it).
    sessionFolder: record => (mode(record) === 'remote' ? service?.state(record).session?.folder : undefined),
    // Answered on this PC even while it controls another (its own browser panel).
    localInRemote: name => LOCAL_IN_REMOTE.has(name),
    call: (record, name, args) => backend().call(record, name, ...args),
    // Work Chat Android's direct link goes by this PC's Connection settings, as a host's does
    // (phone.cjs): its STUN servers, or null when it takes no direct links.
    phoneDirect: () => { const s = (service || store()).settings(); return s.connection === 'direct' ? s.stun : null; },
    startServer,
    method(record, name, args) {
      if (Object.hasOwn(TALK, name) && record?.remoteEnabled && !record.closing) return TALK[name](record, ...args);
      if (Object.hasOwn(CONTROL, name) && record?.remoteEnabled && !record.closing) return CONTROL[name](record, ...args);
      if (mode(record) === 'viewed') throw new Error('Work Remote is unavailable in this window.');
      if (!record?.remoteEnabled || controlled(record) || record.closing) throw new Error('Work Remote is unavailable in this window.');
      if (['createAccount', 'share', 'login', 'disconnect', 'keepWaiting', 'state'].includes(name)) return backend()[name](record, ...args);
      if (name === 'shareAtSignIn') return shareAtSignIn(record);
      if (Object.hasOwn(IN_CONTROL, name)) return IN_CONTROL[name](record, ...args);
      if (!METHODS.has(name)) throw new Error('Unknown Work Remote method.');
      return backend()[name](...args);
    },
    send(record, channel, ...args) {
      // Ignore this PC's local watcher / PTYs during mirroring; its own browser pages still report.
      if (mode(record) === 'remote' && !LOCAL_EVENTS.has(channel)) return;
      send(record, channel, ...args);
      if (record && RESULTS.has(channel)) service?.event(record, { channel, args });
    },
    // Settings › Remote: this PC's accounts with their Share at sign-in, and what Work opens for them then.
    signInAccounts: () => backend().signInAccounts(),
    setSignIn: (id, on) => backend().setSignIn(id, on),
    closeRequested(record) { dropKept(record); downloads.cancelWindow(record); uploads.cancelWindow(record); talkFiles.closeAll(record); service?.endControl(record); service?.disconnect(record); },
    // This side's pointer over its window, to the other PC of the session (src/remote/pointer.js).
    pointer(record, p) {
      const value = cleanPointer(p);
      if (value && record?.remoteEnabled && !record.closing && inSession(record)) service?.pointer(record, value);
    },
    closeWindow: (record, reason) => {
      downloads.cancelWindow(record);
      uploads.cancelWindow(record);
      uploadHost.closeAll(record);
      talkFiles.closeAll(record);
      previews.forget(record);
      service?.closeWindow(record, reason);
    },
    // For protocol.handle(SCHEME): previews on Work's session (main.cjs).
    previewHandler: request => previews.handle(request),
    // At launch: a PC in a Work network rejoins it, so it's reachable before anyone signs in.
    startNetwork() { try { backend().startNetwork(); } catch (error) { console.error('Work network:', error.message); } },
    shutdown: () => { const done = service?.shutdown(); direct?.shutdown(); return done; },
  };
}

module.exports = { COMPATIBLE, SLOW, createRemoteWorkspace };
