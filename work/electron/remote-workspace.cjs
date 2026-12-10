
'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app, dialog, safeStorage, shell } = require('electron');
const { storeRemoteAccounts } = require('./remote-accounts.cjs');
const { createRemoteService } = require('./remote-service.cjs');
const { createWorkNetwork } = require('./remote-network.cjs');
const { createDownloads } = require('./remote-download.cjs');
const { createUploadHost, createUploads } = require('./remote-upload.cjs');
const { createPreviews } = require('./remote-preview.cjs');
const { within, filesWithin, FILE_ARGS, readFits } = require('./confine.cjs');

// Calls the PC in control forwards to the host.
const COMPATIBLE = new Set([
  'fs:read', 'fs:read-piece', 'fs:readdir', 'fs:list-all', 'fs:kinds', 'fs:search', 'fs:write',
  'fs:create', 'fs:rename', 'fs:trash', 'fs:place', 'fs:move-to',
  'pty:spawn', 'pty:attach', 'pty:resize', 'pty:write', 'pty:kill', 'pty:paste-image',
  'servers:list', 'servers:launch', 'servers:stop', 'servers:ensure-file',
  // Chat: Claude Code, its conversations, settings, plugins and modes are the host's.
  'chat:list', 'chat:read', 'chat:usage', 'chat:commands', 'chat:settings', 'chat:plugins', 'chat:plugins-available',
  'chat:plugin', 'chat:servers', 'chat:server', 'chat:image', 'chat:keep-awake', 'chat:profile', 'chat:set-profile',
  'claude-manager:load', 'claude-manager:save', 'claude-manager:create-prompt', 'claude-manager:commands',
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
  const modes = new WeakMap(); // record -> its last mode (onState)
  const jobs = new Map(); // SLOW calls running on this host: id -> { record, done, value, error }
  function send(record, channel, ...args) {
    if (record && !record.win.isDestroyed()) record.win.webContents.send(channel, ...args);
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
  const talkLine = (line, side) => line && line.side === side && talkText(line.text) === line.text && line.text &&
    Number.isFinite(line.at) ? { side, text: line.text, at: line.at } : null;
  function heard(record, line) {
    const t = talkOf(record);
    t.lines.push(line);
    if (t.lines.length > 200) t.lines.shift();
    send(record, 'remote:talk', line);
    return line;
  }
  const store = () => storeRemoteAccounts(workData, safeStorage, sameDir);
  const backend = () => service ??= (accounts => createRemoteService({
    routes, store: accounts, direct,
    network: easytier ? createWorkNetwork({ store: accounts, binary: easytier, pidFile: path.join(workData, 'work-network.pid') }) : null,
    onState(record, state) {
      // A session starts (this window controls another PC, or is controlled): its pop-ups from before go.
      const before = modes.get(record);
      modes.set(record, state.mode);
      if (state.mode !== before && (state.mode === 'remote' || state.mode === 'controlled')) { talks.delete(record); controlStarted(record); }
      if (state.mode !== 'controlled' && talks.has(record)) talkOf(record).typing = false;
      if (state.mode !== 'remote') { previews.forget(record); endPages(record); }
      if (state.mode !== 'controlled') {
        uploadHost.closeAll(record);
        for (const [id, job] of jobs) if (job.record === record) jobs.delete(id);
        controlEnded(record);
      }
      if (state.mode === 'controlled') lock(record);
      else if (state.mode === 'local') record.menuDone?.(null);
      send(record, 'remote:state', state);
    },
    onEvent(record, data) {
      if (data.type === 'snapshot') send(record, 'remote:snapshot', data.value);
      else if (RESULTS.has(data.channel) && Array.isArray(data.args)) send(record, data.channel, ...data.args);
      else if (data.type === 'talk' && mode(record) === 'remote') { const line = talkLine(data.line, 'host'); if (line) heard(record, line); }
    },
    async snapshot(record) {
      const snapshot = await view(record, 'snapshot');
      return { ...snapshot, output: terminals().remoteHistory(record.win.id) };
    },
    async action(record, name, args, valid) {
      if (!valid() || record.win.isDestroyed()) throw new Error('Work Remote is disconnected.');
      if (name === 'view') return view(record, 'apply', { ...args[0], output: terminals().remoteHistory(record.win.id) }, false);
      if (name.startsWith('upload:')) return uploadHost.action(record, name, args);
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
    async chooseDownloads(record) {
      const choice = await dialog.showOpenDialog(record.win, {
        title: 'Downloads from Work Remote go to', defaultPath: downloadFolder(), properties: ['openDirectory', 'createDirectory'],
      });
      if (choice.canceled || !choice.filePaths[0]) return null;
      backend().saveSettings({ downloads: choice.filePaths[0] });
      return downloadFolder();
    },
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
  // The chat's calls, from either side; the host's work while it is controlled.
  const TALK = {
    async say(record, text) {
      const clean = talkText(text);
      if (!clean) throw new Error('Nothing to send.');
      if (controlled(record)) {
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
  };
  return {
    mode, controlled, gated, blocksLocal, blocksWindow,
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
      if (!record?.remoteEnabled || controlled(record) || record.closing) throw new Error('Work Remote is unavailable in this window.');
      if (['createAccount', 'share', 'login', 'disconnect', 'state'].includes(name)) return backend()[name](record, ...args);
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
    closeRequested(record) { downloads.cancelWindow(record); uploads.cancelWindow(record); service?.endControl(record); service?.disconnect(record); },
    closeWindow: (record, reason) => {
      downloads.cancelWindow(record);
      uploads.cancelWindow(record);
      uploadHost.closeAll(record);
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
