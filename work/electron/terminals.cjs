'use strict';
// Terminals (node-pty). Each terminal belongs to the Work window that opened it and answers only
// that window.
const { BrowserWindow, clipboard, nativeImage, utilityProcess } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { pasteImages } = require('./paste-images.cjs');

const isWin = process.platform === 'win32';

// What the user typed into a terminal, without the terminal's own reports (focus, mouse, keys
// that only move the cursor).
const typed = data => String(data).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1bO./g, '')
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '').length > 0;

function whichSync(cmd) {
  try {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const where = path.join(system, 'System32', 'where.exe');
    const out = execFileSync(isWin ? where : 'which', [isWin ? '$PATH:' + cmd : cmd], {
      encoding: 'utf8', cwd: isWin ? path.dirname(where) : undefined,
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    return out.split(/\r?\n/).find(file => path.isAbsolute(file)) || null;
  } catch { return null; }
}

function defaultShell() {
  if (process.env.CLAUDE_WORKSPACE_SHELL) return { file: process.env.CLAUDE_WORKSPACE_SHELL, args: [] };
  if (isWin) {
    const pwsh = whichSync('pwsh.exe') || whichSync('pwsh');
    if (pwsh) return { file: pwsh, args: ['-NoLogo'] };
    return { file: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] };
  }
  return { file: process.env.SHELL || whichSync('bash') || '/bin/sh', args: [] };
}

function useHardenedPtyCleanup(terminal) {
  // node-pty 1.1 uses child_process.fork for ConPTY cleanup. That would launch
  // the GUI again with RunAsNode off. Replace only its per-terminal process query.
  terminal._agent._getConsoleProcessList = () => new Promise(resolve => {
    const fallback = [terminal.pid];
    let child;
    try {
      child = utilityProcess.fork(path.join(__dirname, 'pty-console-list.cjs'), [String(terminal.pid)]);
    } catch { resolve(fallback); return; }
    const timeout = setTimeout(() => { child.kill(); resolve(fallback); }, 2000);
    child.once('message', pids => {
      clearTimeout(timeout);
      resolve(Array.isArray(pids) ? pids.filter(pid => Number.isInteger(pid) && pid > 0 && pid !== process.pid) : fallback);
      child.kill();
    });
    child.once('exit', () => { clearTimeout(timeout); resolve(fallback); });
  });
}

// Work Remote: a pasted image travels to the host in one message. Sealed, it grows by about
// three quarters, and the relay takes 8 MB, so a PNG over 4 MB is scaled down to fit first.
const REMOTE_IMAGE = 4 * 1024 * 1024;
const REMOTE_IMAGE_BASE64 = Math.ceil(REMOTE_IMAGE / 3) * 4;
const HISTORY = 65536; // what each terminal keeps of its output for the other side (remoteHistory)
const REMOTE_IMAGE_ONLY = 'Through Work Remote, images paste only into Claude Code.';
const REMOTE_IMAGE_LARGE = 'This image is too large to paste through Work Remote.';

function fitRemoteImage(png) {
  if (png.length <= REMOTE_IMAGE) return png;
  let image = nativeImage.createFromBuffer(png);
  for (let i = 0; i < 4 && !image.isEmpty(); i++) {
    const { width } = image.getSize();
    const scale = Math.sqrt(REMOTE_IMAGE / png.length) * 0.9;
    image = image.resize({ width: Math.max(1, Math.floor(width * scale)), quality: 'best' });
    png = image.toPNG();
    if (png.length <= REMOTE_IMAGE) return png;
  }
  return null;
}

// Work Remote, on the PC in control: a terminal paste takes this PC's clipboard, the one the user
// copied to, never the host's. Text goes to the host's terminal as typing does. An image for
// Claude goes to the host with sendImage(base64), which answers { imagePath } on the host. Other
// programs read images from their own PC's clipboard, which a remote paste can't reach.
async function remotePaste(mode, sendImage) {
  if (mode === 'claude' || mode === 'claude-image') {
    const item = (await clipboard.read().catch(() => [])).find(item => item.types.includes('image/png'));
    if (item) {
      const blob = await item.getType('image/png');
      const png = blob.size && blob.size <= 64 * 1024 * 1024 ? fitRemoteImage(Buffer.from(await blob.arrayBuffer())) : null;
      if (!png) return { notice: REMOTE_IMAGE_LARGE };
      return await sendImage(png.toString('base64')) || { notice: 'The host could not take this image.' };
    }
    if (mode === 'claude-image') return null;
  }
  const text = await clipboard.readText();
  if (text || mode === 'text') return { text };
  return await clipboard.has('image/png') ? { notice: REMOTE_IMAGE_ONLY } : null;
}

// `env(windowId)`: what a terminal of that window adds to the environment (the agent browser tools).
// `agentBin`: a folder put first on the terminals' PATH (Work's `codex`).
// `resized(record, id, cols, rows)`: a terminal took a new size (Chat on the phone follows it, phone-link.cjs).
function startTerminals({ handleWork, onWork, ownRecord, env, agentBin, notify, answered, closeAlert, monitor, resized }) {
  let pty = null;
  try { pty = require('@lydell/node-pty'); } catch (e) { console.error('[pty] failed to load node-pty:', e.message); }

  const ptys = new Map(); // id -> { p, windowId }
  // Told of what the user types into a terminal (by its token): computer use lifts a stop then.
  const inputListeners = new Set();
  let ptySeq = 0;
  const ownPty = (e, id) => { const entry = ptys.get(id); return entry && entry.windowId === ownRecord(e)?.win.id ? entry : undefined; };

  function spawn(e, { cwd, cols, rows, waitForAttach }, launch) {
    if (!pty) throw new Error('node-pty is not available. See README (native module).');
    const owner = e.sender;
    const windowId = BrowserWindow.fromWebContents(owner)?.id;
    const sh = launch || defaultShell();
    const workdir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    // CLAUDE_CODE_NO_FLICKER=1: Claude Code's fullscreen renderer (input fixed at the bottom), also after it was auto-disabled.
    const token = randomBytes(32).toString('hex');
    const termEnv = { ...process.env, CLAUDE_CODE_NO_FLICKER: process.env.CLAUDE_CODE_NO_FLICKER ?? '1', TERM: 'xterm-256color', COLORTERM: 'truecolor', ...launch?.env, ...env(windowId), WORKSPACE_BROWSER_TOKEN: token };
    // Work's own commands first on PATH (scripts/agent-bin: `codex` without its shared server, so
    // its tools run in this terminal). Windows names the variable Path or PATH: keep its own name.
    if (agentBin && fs.existsSync(agentBin)) {
      const key = Object.keys(termEnv).find(k => k.toUpperCase() === 'PATH') || 'PATH';
      termEnv[key] = agentBin + path.delimiter + (termEnv[key] || '');
    }
    const p = pty.spawn(sh.file, sh.args, {
      name: 'xterm-256color',
      cols: Number.isInteger(cols) && cols >= 2 && cols <= 1000 ? cols : 80,
      rows: Number.isInteger(rows) && rows >= 1 && rows <= 1000 ? rows : 24,
      cwd: workdir,
      env: termEnv,
      useConpty: isWin ? true : undefined,
    });
    if (isWin) useHardenedPtyCleanup(p);
    const id = ++ptySeq;
    // A launched command can print or exit before the renderer gets its ID.
    // Queue those events until its new terminal tab is ready.
    const entry = { p, windowId, token, output: '', queue: launch || waitForAttach === true ? [] : null };
    const record = ownRecord(e);
    ptys.set(id, entry);
    const send = (channel, payload) => {
      if (!ptys.has(id)) return;
      if (channel === 'pty:data') {
        entry.lastOutput = Date.now();
        // Claude Code's title: a moving dot (braille) while it works, ✳ when it's done. The ✳ counts
        // only after a dot was seen: an older one showed ✳ all along.
        for (const [, title] of String(payload).matchAll(/\x1b\][02];([^\x07\x1b]*)/g)) {
          if (/^[\u2800-\u28ff]/.test(title)) { if (!entry.titleBusy) entry.busyAt = Date.now(); entry.titleBusy = true; }
          else if (title.startsWith('✳') && entry.titleBusy) { entry.titleBusy = false; entry.doneAt = Date.now(); }
        }
        entry.output += payload;
        // Its last 64 KB; once cut, the other side draws it from this PC's screen instead (cut).
        if (entry.output.length > HISTORY) { entry.output = entry.output.slice(-HISTORY); entry.cut = true; }
      }
      if (entry.queue) entry.queue.push([channel, payload]);
      else if (!owner.isDestroyed()) (monitor || ((_r, ...args) => owner.send(...args)))(record, channel, id, payload);
    };
    p.onData(d => send('pty:data', d));
    p.onExit(({ exitCode }) => {
      try { launch?.cleanup?.(); } catch (error) { console.error('[pty] launch cleanup:', error.message); }
      entry.exited = true;
      entry.images?.close();
      send('pty:exit', exitCode);
    });
    return { id, shell: path.basename(sh.file) };
  }
  handleWork('pty:spawn', (e, size) => spawn(e, size));
  // Which of these terminals still run (Chat, after a Work Remote session, for its own: their exits
  // didn't reach it meanwhile).
  handleWork('pty:alive', (e, ids) => (Array.isArray(ids) ? ids.slice(0, 200) : []).filter(id => { const entry = ownPty(e, id); return !!entry && !entry.exited; }));
  handleWork('pty:clipboard', async (e, id, mode) => {
    const entry = ownPty(e, id);
    if (!entry || entry.exited) return null;
    if (isWin && (mode === 'claude' || mode === 'claude-image')) {
      const item = (await clipboard.read().catch(() => [])).find(item => item.types.includes('image/png'));
      if (item) {
        if (entry.exited || ownPty(e, id) !== entry) return null;
        entry.images ??= pasteImages();
        const imagePath = await entry.images.save(item).catch(() => null);
        return imagePath ? { imagePath } : { image: true };
      }
    }
    if (mode === 'claude-image') return { image: true }; // forward native Alt+V
    const text = await clipboard.readText();
    if (text || mode === 'text') return { text };
    return await clipboard.has('image/png') ? { image: true } : null;
  });
  // Work Remote, on the host: a PNG pasted on the PC in control, for this terminal's Claude.
  handleWork('pty:paste-image', async (e, id, data) => {
    const entry = ownPty(e, id);
    if (!entry || entry.exited || typeof data !== 'string' || data.length > REMOTE_IMAGE_BASE64) return null;
    entry.images ??= pasteImages();
    const imagePath = await entry.images.saveBytes(Buffer.from(data, 'base64')).catch(() => null);
    return imagePath ? { imagePath } : null;
  });
  onWork('pty:attach', (e, id) => {
    const entry = ownPty(e, id);
    if (!entry?.queue) return;
    for (const [channel, payload] of entry.queue) (monitor || ((_r, ...args) => e.sender.send(...args)))(ownRecord(e), channel, id, payload);
    entry.queue = null;
  });
  onWork('pty:notify', (e, id, title, kind, inView, chat) => { if (ownPty(e, id)) notify(ownRecord(e), id, title, kind, inView === true, chat === true); });
  onWork('pty:answered', (e, id, looking) => { if (ownPty(e, id)) answered(ownRecord(e), id, looking === true); });
  onWork('pty:write', (e, id, data) => {
    const entry = ownPty(e, id);
    if (!entry || entry.exited) return;
    entry.p.write(data);
    if (typed(data)) entry.typedAt = Date.now();
    for (const listener of inputListeners) { try { listener(entry.token, data); } catch (error) { console.error('[pty] input listener:', error.message); } }
  });
  onWork('pty:resize', (e, id, cols, rows) => {
    const entry = ownPty(e, id);
    if (!entry || entry.exited) return;
    try { entry.p.resize(Math.max(cols, 2), Math.max(rows, 1)); } catch { return; }
    resized?.(ownRecord(e), id, entry.p.cols, entry.p.rows);
  });
  onWork('pty:kill', (e, id) => {
    const entry = ownPty(e, id);
    if (!entry) return;
    ptys.delete(id);
    entry.images?.close();
    closeAlert(entry.windowId, id);
    if (!entry.exited) { try { entry.p.kill(); } catch {} }
  });

  return {
    spawn,
    // [[id, output, cut]] of one window's terminals: each one's last output, whole unless cut. A cut
    // one's lost its start, as a Claude Code drawing in place had its box's rules (3.1.2): the other
    // side draws it from this PC's screen (terminal.js screens), this output only failing that.
    remoteHistory: windowId => [...ptys.entries()].filter(([, e]) => e.windowId === windowId).map(([id, e]) => [id, e.output, !!e.cut]),
    // Each live terminal's size, [[id, cols, rows]], of one window.
    sizes: windowId => [...ptys.entries()].filter(([, e]) => e.windowId === windowId && !e.exited).map(([id, e]) => [id, e.p.cols, e.p.rows]),
    available: () => !!pty,
    windowForToken: token => [...ptys.values()].find(entry => entry.token === token && !entry.exited)?.windowId,
    // The live terminal with this token, or undefined: computer use keeps approvals per terminal.
    terminalForToken(token) {
      for (const [id, entry] of ptys) if (entry.token === token && !entry.exited) return { id, windowId: entry.windowId };
      return undefined;
    },
    // When the live terminal with this token last wrote, when its Claude Code last said it started
    // working and was done, and when she last typed there; undefined once it's gone (agent-frame.cjs createTurns).
    activity(token) {
      for (const entry of ptys.values()) if (entry.token === token && !entry.exited) return { at: entry.lastOutput || 0, busyAt: entry.busyAt || 0, doneAt: entry.doneAt || 0, typedAt: entry.typedAt || 0 };
      return undefined;
    },
    onInput(listener) { inputListeners.add(listener); return () => inputListeners.delete(listener); },
    // The window of the terminal with this process ID, or undefined.
    windowOfPid: pid => [...ptys.values()].find(entry => !entry.exited && entry.p.pid === pid)?.windowId,
    closeWindow(windowId) {
      for (const [id, entry] of ptys) if (entry.windowId === windowId) {
        ptys.delete(id);
        entry.images?.close();
        if (!entry.exited) { try { entry.p.kill(); } catch {} }
      }
    },
  };
}

module.exports = { startTerminals, typed, whichSync, defaultShell, remotePaste, fitRemoteImage, REMOTE_IMAGE, REMOTE_IMAGE_BASE64 };
