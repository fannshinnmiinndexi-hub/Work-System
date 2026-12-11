'use strict';
// Preview console: the desktop shortcut "Work System Preview" opens it. It starts both dev
// servers, opens Work and Dreaming from source (as npm run preview / preview:dreaming), and
// keeps them while it is open. One key each: open a window, restart after main-process
// changes, stop, quit. Closing it stops everything it started. Output goes to .cache/preview.log.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const preview = require('./preview.cjs');
// --claude: Work's Chat runs her real Claude Code, on her own ~/.claude settings and conversations
// (main.cjs previewClaude: it reads them; modes and commands can't be saved). The shortcut passes it.
const realClaude = process.argv.includes('--claude');
// --work: Work alone at the start (and on R), not Dreaming.
const workOnly = process.argv.includes('--work');
if (realClaude) process.env.WORK_PREVIEW_CLAUDE_MANAGER = '1';
// The task list starts over with its sample items, timed from now (preview-tasks.cjs, in %TEMP%).
let tasksNote = '';
try { require('./preview-tasks.cjs').previewTasks({ fresh: true, workData: path.join(preview.root, '.cache', 'preview-data') }); }
catch (e) { tasksNote = 'No task list: ' + e.message; }

const logFile = path.join(preview.root, '.cache', 'preview.log');
fs.mkdirSync(path.dirname(logFile), { recursive: true });
const log = fs.openSync(logFile, 'a');
const io = ['ignore', log, log];
const servers = [];
let note = '';

const wait = ms => new Promise(r => setTimeout(r, ms));
async function startServers() {
  for (const name of Object.keys(preview.SERVERS)) { const s = await preview.server(name, io); if (s) servers.push(s); }
  await preview.practice();
}
async function open(target, args = []) {
  await startServers();
  const had = preview.hostPid();
  preview.launch(target, args, io);
  // A first launch becomes the host; later ones hand their window to it and end.
  if (!had) for (let i = 0; i < 40 && !preview.hostPid(); i++) await wait(250);
}
async function status() {
  const up = await Promise.all(Object.values(preview.SERVERS).map(preview.listening));
  return { work: up[0], dreaming: up[1], host: preview.hostPid() };
}

async function draw() {
  const s = await status(), dot = on => (on ? '\x1b[32m● up\x1b[0m' : '\x1b[90m○ off\x1b[0m');
  process.stdout.write('\x1b[2J\x1b[H');
  console.log('  \x1b[1mWork System Preview\x1b[0m   (from source, live on save)\n');
  console.log(`  Dev servers   Work ${dot(s.work)}   Dreaming ${dot(s.dreaming)}`);
  console.log(`  App           ${s.host ? `\x1b[32m● running\x1b[0m (pid ${s.host})` : '\x1b[90m○ not running\x1b[0m'}`);
  console.log(realClaude
    ? '  Work uses throwaway data, but Chat runs your real Claude Code (~/.claude); Dreaming uses your real memory.\n'
    : '  Work uses throwaway data; Dreaming uses your real memory.\n');
  console.log('  Tasks (Ctrl+Alt+T): a throwaway list in ' + require('./preview-tasks.cjs').dreaming + (tasksNote ? '\n  ' + tasksNote : '') + '\n');
  console.log('  [W] Open Work        [D] Open Dreaming     [B] Both');
  console.log(`  [M] MiniBrowser        (form practice page: ${preview.PRACTICE})`);
  console.log('  [R] Restart          (after changes in work/electron or dreaming/electron)');
  console.log('  [S] Stop the app     [L] Show the log      [Q] Quit, stopping everything\n');
  if (note) console.log('  ' + note + '\n');
}

let busy = false;
async function act(what, fn) {
  if (busy) return;
  busy = true; note = what + '…'; await draw();
  try { await fn(); note = what + ': done.'; } catch (e) { note = `${what}: ${e.message}`; }
  busy = false; await draw();
}
async function both() { await open('work'); if (!workOnly) await open('dreaming'); }
function quit() {
  preview.stopHost();
  servers.forEach(s => s.kill());
  process.stdout.write('\x1b[2J\x1b[H');
  process.exit(0);
}

readline.emitKeypressEvents(process.stdin);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('keypress', (_s, key = {}) => {
  if (key.ctrl && key.name === 'c') return quit();
  const k = (key.name || '').toLowerCase();
  if (k === 'w') act('Opening Work', () => open('work'));
  else if (k === 'd') act('Opening Dreaming', () => open('dreaming'));
  else if (k === 'b') act('Opening both', both);
  else if (k === 'm') act('Opening MiniBrowser', () => open('mini'));
  else if (k === 'r') act('Restarting', async () => { preview.stopHost(); await wait(800); await both(); });
  else if (k === 's') act('Stopping the app', async () => { preview.stopHost(); });
  else if (k === 'l') spawn('notepad.exe', [logFile], { detached: true, stdio: 'ignore' }).unref();
  else if (k === 'q') quit();
});
// Closing the console window: stop what it started.
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, quit);
setInterval(() => { if (!busy) draw(); }, 5000);
act(workOnly ? 'Opening Work' : 'Opening Work and Dreaming', both);
