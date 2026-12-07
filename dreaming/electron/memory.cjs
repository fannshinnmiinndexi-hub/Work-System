'use strict';
// Dreaming's way to the memory: one `memtool --pipe` process of the .dreaming folder, started
// hidden, talking JSON lines on stdin/stdout (the folder's memsys/pipe.py). No port, no server:
// only this process can reach it. The calls are the folder's own list (api.py), and of those only
// the ones named in CALLS below pass, so the page can never ask for anything else.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CALLS = new Set([
  'status', 'tonight', 'fading', 'life/links', 'level', 'block', 'block/history', 'seal', 'search', 'search/keywords', 'log', 'dreams', 'dream', 'files', 'file',
  'milestones', 'milestones/prepare', 'milestones/show', 'milestones/history', 'skips', 'fixes', 'fix', 'evaluate', 'settings',
  'people', 'person', 'person/raw',
  'block/correct', 'block/public', 'block/seal', 'dream/delete', 'dreams/settings', 'milestones/save',
  'milestones/new', 'milestones/delete', 'unskip', 'fix/approve', 'fix/decline', 'doctor', 'settings/dry-run',
  'settings/fading', 'check', 'rollback/plan', 'rollback/do', 'update-undo/plan', 'update-undo/do',
  'rollback-undo/plan', 'rollback-undo/do', 'person/save', 'person/new', 'person/archive', 'suggestion/add',
  'suggestion/decline', 'suggestions', 'suggestion/decide', 'evaluate/run',
]);
// api.py's name for the evaluation run is `evaluate` on its POST side; the page says evaluate/run.
const RENAMED = { 'evaluate/run': 'evaluate' };
const POSTS = new Set(['evaluate/run']);

// A memory folder holds bin/memtool.py. Returns the folder, resolved, or an error message.
function checkFolder(folder) {
  if (typeof folder !== 'string' || !folder || !path.isAbsolute(folder)) return { error: 'Choose a memory folder.' };
  let dir = path.resolve(folder);
  if (!fs.existsSync(path.join(dir, 'bin', 'memtool.py')) && fs.existsSync(path.join(dir, '.dreaming', 'bin', 'memtool.py'))) dir = path.join(dir, '.dreaming');
  if (!fs.existsSync(path.join(dir, 'bin', 'memtool.py'))) return { error: `${folder} holds no memory system (no bin\\memtool.py).` };
  return { folder: dir };
}
function checkPython(python) {
  if (typeof python !== 'string' || !path.isAbsolute(python) || !/^pythonw?\.exe$|^python3?$/i.test(path.basename(python))) return false;
  try { return fs.statSync(python).isFile(); } catch { return false; }
}

const WRITES = new Set(['block/correct', 'block/public', 'block/seal', 'dream/delete', 'dreams/settings',
  'milestones/save', 'milestones/new', 'milestones/delete', 'unskip', 'fix/approve', 'fix/decline',
  'settings/fading', 'rollback/do', 'update-undo/do', 'rollback-undo/do', 'person/save', 'person/new',
  'person/archive', 'suggestion/add', 'suggestion/decline', 'suggestion/decide', 'evaluate/run']);
const LONG_CALLS = new Set([...WRITES, 'doctor', 'check', 'milestones/prepare', 'search']);

function createMemory({ folder, python, onState = () => {}, startupTimeout = 30000, requestTimeout = 30000, longTimeout = 180000 }) {
  let child = null, starting = null, nextId = 1, restarts = 0, stopped = false, lastError = '';
  const pending = new Map();
  let calls = new Set();

  function fail(message) {
    lastError = message;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    pending.clear();
  }

  function start() {
    if (starting) return starting;
    starting = new Promise((resolve, reject) => {
      const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
      for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[k];
      let proc;
      try {
        proc = spawn(python, ['-X', 'utf8', path.join(folder, 'bin', 'memtool.py'), '--pipe'], { cwd: folder, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) { starting = null; reject(error); return; }
      child = proc;
      let buffer = '', ready = false, timedOut = false, stderr = '';
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('The memory program did not start in time.'));
        proc.kill();
      }, startupTimeout);
      timer.unref?.();
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdin.on('error', error => { if (!stopped && child === proc) fail(error.message); });
      proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
      proc.stdout.on('data', chunk => {
        if (timedOut || stopped) return;
        buffer += chunk;
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          if (!ready) {
            if (msg && msg.ready) { clearTimeout(timer); ready = true; calls = new Set(msg.calls || []); lastError = ''; onState({ ok: true }); resolve(); }
            continue;
          }
          const wait = pending.get(msg?.id);
          if (!wait) continue;
          pending.delete(msg.id);
          clearTimeout(wait.timer);
          if ('error' in msg) { const e = new Error(String(msg.error)); e.status = msg.status; wait.reject(e); } else wait.resolve(msg.result);
        }
      });
      proc.on('error', error => { clearTimeout(timer); if (!ready) { starting = null; child = null; reject(error); } });
      proc.on('exit', code => {
        clearTimeout(timer);
        child = null; starting = null;
        const why = (stderr.trim().split(/\r?\n/).pop() || `memtool --pipe ended (${code})`).slice(0, 300);
        if (!ready) { reject(new Error(why)); return; }
        fail(stopped ? 'Dreaming closed the memory.' : 'The memory program stopped: ' + why);
        if (!stopped) onState({ ok: false, error: lastError });
      });
    });
    starting.catch(error => { lastError = error.message; onState({ ok: false, error: lastError }); });
    return starting;
  }

  async function call(name, args) {
    if (stopped) throw new Error('Dreaming closed the memory.');
    if (!CALLS.has(name)) throw new Error(`No ${name}.`);
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) throw new Error('Not a call.');
    // A program that stopped is started again once a minute at most; then the page says why.
    if (!child) {
      if (lastError && restarts >= 1) throw new Error(lastError);
      if (lastError) { restarts++; setTimeout(() => { restarts = 0; }, 60000).unref?.(); }
      await start();
    } else await starting;
    if (stopped || !child || !child.stdin.writable) throw new Error(lastError || 'The memory program stopped.');
    const real = RENAMED[name] || name;
    if (calls.size && !calls.has(real)) throw new Error(`This memory system has no ${real}; update it (python install.py).`);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const message = WRITES.has(name)
          ? 'The memory write timed out. Refresh to check whether it completed before trying again.'
          : 'The memory did not answer in time. Try again.';
        reject(new Error(message));
      }, LONG_CALLS.has(name) ? longTimeout : requestTimeout);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, call: real, args: args || {}, post: POSTS.has(name) }) + '\n');
    });
  }

  function stop() {
    stopped = true;
    if (child) { try { child.stdin.end(); } catch {} const c = child; setTimeout(() => { try { c.kill(); } catch {} }, 5000).unref?.(); }
    fail('Dreaming closed the memory.');
  }

  return { call, start, stop, folder, python, error: () => lastError };
}

module.exports = { createMemory, checkFolder, checkPython, CALLS };
