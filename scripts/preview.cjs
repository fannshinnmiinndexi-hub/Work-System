'use strict';
// Preview the windows' design from source, without building the installer: Vite dev servers for
// Work (5173) and Dreaming (5174), live reload on save, and the app in dev mode on them. Source
// runs share one host, so both servers start (or are reused) and the host knows both, whichever
// window opens first; a second preview hands its window to the running one.
//   node scripts/preview.cjs            Work, with throwaway data in .cache/preview-data
//   node scripts/preview.cjs dreaming   Dreaming, on the REAL memory (live status). Pass
//                                       --memory=<.dreaming folder> to choose it, else the
//                                       last one used (saved in .dreaming-app) is opened.
// scripts/preview-console.cjs uses the same parts.
const { spawn, execFileSync } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const root = path.join(__dirname, '..');
const SERVERS = { work: 5173, dreaming: 5174 };

// MiniBrowser's form practice page (scripts/form-practice.html), on 5175: a server of its own, as
// saving and filling need a page from loopback. A form sent there gets "Thanks".
const PRACTICE = 'http://127.0.0.1:5175/';
async function practice() {
  if (await listening(5175)) return null;
  const page = path.join(__dirname, 'form-practice.html');
  const http = require('node:http');
  const s = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method === 'POST' || req.url.startsWith('/thanks')) { req.resume(); return res.end('<!doctype html><meta charset="utf-8"><title>Thanks</title><p>Thanks (nothing was kept). <a href="/">Back to the practice page</a></p>'); }
    res.end(fs.readFileSync(page));
  }).listen(5175, '127.0.0.1');
  s.unref();
  return s;
}

function previewEnv() {
  const env = { ...process.env,
    CW_DEV_SERVER_URL: 'http://127.0.0.1:5173/', DG_DEV_SERVER_URL: 'http://127.0.0.1:5174/',
    WORK_USER_DATA: path.join(root, '.cache', 'preview-data') };
  fs.mkdirSync(env.WORK_USER_DATA, { recursive: true });
  // The task list: a throwaway one in %TEMP% (preview-tasks.cjs), never hers.
  try { Object.assign(env, require('./preview-tasks.cjs').previewTasks({ workData: env.WORK_USER_DATA })); }
  catch (e) { console.warn('No task list in the preview:', e.message); }
  // Work's pop-ups for Claude Code in its terminals come through work-mcp.exe, which a source run
  // lacks: built here from mcp/work-mcp.cs when missing or older (main.cjs alertHelper).
  try {
    const exe = path.join(root, '.cache', 'preview-bin', 'work-mcp.exe');
    const source = path.join(root, 'mcp', 'work-mcp.cs');
    if (!fs.existsSync(exe) || fs.statSync(exe).mtimeMs < fs.statSync(source).mtimeMs) {
      fs.mkdirSync(path.dirname(exe), { recursive: true });
      require('./compile-mcp.cjs')(exe);
    }
    env.WORK_PREVIEW_MCP = exe;
  } catch (e) { console.warn('No work-mcp.exe for the preview (Claude Code in its terminals won’t pop up):', e.message); }
  return env;
}

// Dreaming: the memory folder last used (.dreaming-app keeps it), since a launch naming only a
// Python would open none; and, a source run having no bundled Python, the installed Work System's
// when none is saved or given.
function appArgs(target, args = []) {
  args = [...args];
  if (target === 'dreaming') {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(path.join(root, '.dreaming-app', 'state.json'), 'utf8')); } catch {}
    if (!args.some(a => a.startsWith('--memory=')) && saved.memory) args.push(`--memory=${saved.memory}`);
    const python = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Work', 'resources', 'python', 'python.exe');
    if (!args.some(a => a.startsWith('--python=')) && !(saved.python && fs.existsSync(saved.python)) && fs.existsSync(python)) args.push(`--python=${python}`);
  }
  return [`--mode=${target}`, ...args];
}

const listening = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

// Starts the dev server unless one is serving already; returns its process, or null when reused.
async function server(name, stdio = 'inherit') {
  const port = SERVERS[name];
  if (await listening(port)) return null;
  const vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
    '--config', `${name}/vite.config.mjs`, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, stdio, windowsHide: true });
  for (let tries = 0; !(await listening(port)); tries++) {
    if (tries > 150 || vite.exitCode !== null) { vite.kill(); throw new Error(`The ${name} dev server did not start.`); }
    await new Promise(r => setTimeout(r, 200));
  }
  return vite;
}

function launch(target, args, stdio = 'inherit') {
  return spawn(process.execPath, [path.join(__dirname, 'start.cjs'), ...appArgs(target, args)],
    { cwd: root, env: previewEnv(), stdio, windowsHide: true });
}

// The running source host (Electron from node_modules, not a helper process), or 0.
function hostPid() {
  if (process.platform !== 'win32') return 0;
  const exe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe').replace(/'/g, "''");
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -eq '${exe}' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1).ProcessId`],
      { encoding: 'utf8', windowsHide: true });
    return Number(out.trim()) || 0;
  } catch { return 0; }
}
function stopHost() {
  const pid = hostPid();
  if (pid) try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  return pid;
}

module.exports = { root, SERVERS, PRACTICE, practice, listening, server, launch, hostPid, stopHost };

if (require.main === module) {
  const args = process.argv.slice(2);
  const target = args[0] === 'dreaming' ? 'dreaming' : 'work';
  if (args[0] === 'dreaming' || args[0] === 'work') args.shift();
  const started = [];
  const stop = () => started.forEach(s => s.kill());
  (async () => {
    for (const name of Object.keys(SERVERS)) { const s = await server(name); if (s) started.push(s); }
    await practice();
    const app = launch(target, args);
    // Stop the servers this run started when its app ends; a handed-off launch started none.
    app.on('exit', code => { stop(); process.exitCode = code ?? 0; });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { app.kill(); stop(); });
  })().catch(error => { console.error(error.message); stop(); process.exitCode = 1; });
}
