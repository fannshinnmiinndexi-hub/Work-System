'use strict';
// Dev servers registered in <folder>/.work/launch.json and <folder>/.claude/launch.json.
// A server Work started belongs to the window that started it and stops when that window closes.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');

const isWin = process.platform === 'win32';

function startDevServers({ recordOf, handleWork }) {
  const servers = new Map(); // `${windowId}|${name}` -> { child, port, output: [lines], error, ready }
  const launchFile = (folder) => path.join(folder, '.work', 'launch.json');
  // Both files are read, .work first: a name in both uses the .work entry.
  const launchFiles = (folder) => ['.work', '.claude'].map((dir) => path.join(folder, dir, 'launch.json'));

  function readLaunch(folder) {
    if (!folder) return { configs: [], files: [] };
    const configs = [], files = [], errors = [];
    for (const file of launchFiles(folder)) {
      let data;
      try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (e) {
        if (e.code !== 'ENOENT') { files.push(file); errors.push(`${path.basename(path.dirname(file))}/launch.json: ${e.message}`); }
        continue;
      }
      files.push(file);
      for (const c of Array.isArray(data?.configurations) ? data.configurations : []) {
        if (c && typeof c.name === 'string' && Number.isInteger(Number(c.port)) && Number(c.port) >= 1 && Number(c.port) <= 65535 && !configs.some((x) => x.name === c.name)) {
          configs.push({ ...c, port: Number(c.port) });
        }
      }
    }
    return { file: files[0] || launchFile(folder), files, configs, error: errors.join('\n') || null };
  }

  const serverUrl = (c) => (typeof c.url === 'string' && /^https?:\/\//i.test(c.url) ? c.url : `http://localhost:${c.port}`);

  // Something answers on the port (IPv4 or IPv6 localhost).
  function portOpen(port) {
    const one = (host) => new Promise((resolve) => {
      const s = net.connect({ host, port });
      const done = (ok) => { s.destroy(); resolve(ok); };
      s.setTimeout(400, () => done(false));
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
    });
    return Promise.all([one('127.0.0.1'), one('::1')]).then((r) => r.some(Boolean));
  }

  async function listServers(record) {
    const { file, files = [], configs, error } = readLaunch(record?.workspace);
    const list = await Promise.all(configs.map(async (c) => {
      const own = servers.get(`${record.win.id}|${c.name}`);
      const state = own && !own.error ? (own.ready ? 'running' : 'starting') : (await portOpen(c.port)) ? 'running-elsewhere' : 'stopped';
      return { name: c.name, port: c.port, url: serverUrl(c), state, error: own?.error || null };
    }));
    return { file: file || null, files, error: error || null, servers: list };
  }

  // On Windows, find the real file for a bare command (python -> python.exe, npm -> npm.cmd).
  function resolveCommand(cmd) {
    if (!isWin || path.extname(cmd)) return cmd;
    try {
      const all = execFileSync('where', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).filter(Boolean);
      return all.find((p) => /\.(exe|com)$/i.test(p)) || all.find((p) => /\.(cmd|bat)$/i.test(p)) || cmd;
    } catch { return cmd; }
  }

  function killTree(child) {
    if (!child?.pid || child.exitCode !== null) return;
    if (isWin) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else try { child.kill(); } catch {}
  }

  // Start a registered server (unless something already answers on its port) and wait until it answers.
  async function startServer(record, name) {
    if (!record?.workspace) throw new Error('Open a workspace folder before starting a dev server.');
    const { configs, error } = readLaunch(record?.workspace);
    const c = configs.find((x) => x.name === name);
    if (!c) throw new Error(error || `No server named "${name}" in .work/launch.json or .claude/launch.json.`);
    const key = `${record.win.id}|${c.name}`;
    const own = servers.get(key);
    if (own && !own.error) return own.started;
    const entry = { child: null, port: c.port, output: [], error: null, ready: false };
    servers.set(key, entry);
    entry.started = launchServer(record, name, c, key, entry).catch(error => {
      entry.error = error.message;
      throw error;
    });
    return entry.started;
  }

  async function launchServer(record, name, c, key, entry) {
    const portTaken = await portOpen(c.port);
    if (entry.stopping) throw new Error(`"${name}" was stopped before it answered.`);
    if (portTaken) {
      if (servers.get(key) === entry) servers.delete(key);
      return { url: serverUrl(c), already: true };
    }
    if (!c.runtimeExecutable) throw new Error(`"${name}" has no runtimeExecutable, so Work can't start it.`);
    const file = resolveCommand(String(c.runtimeExecutable));
    const args = (Array.isArray(c.runtimeArgs) ? c.runtimeArgs : []).map(String);
    const useShell = isWin && /\.(cmd|bat)$/i.test(file);
    const q = (s) => (useShell ? `"${s.replace(/"/g, '""')}"` : s);
    const cwd = c.cwd ? path.resolve(record.workspace, String(c.cwd)) : record.workspace;
    const child = spawn(q(file), args.map(q), { cwd, env: { ...process.env, ...(c.env || {}) }, windowsHide: true, shell: useShell, stdio: ['ignore', 'pipe', 'pipe'] });
    entry.child = child;
    const keep = (chunk) => { entry.output.push(...String(chunk).split(/\r?\n/).filter(Boolean)); if (entry.output.length > 200) entry.output.splice(0, entry.output.length - 200); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const tail = () => (entry.output.length ? '\n' + entry.output.slice(-12).join('\n') : '');
    await new Promise((resolve, reject) => {
      const fail = (msg) => { entry.error = msg; reject(new Error(msg)); };
      child.once('error', (e) => fail(`Could not start "${name}": ${e.message}`));
      child.once('exit', (code) => {
        if (entry.stopping) return;
        if (!entry.ready && !entry.error) fail(`"${name}" stopped before it answered (exit code ${code}).${tail()}`);
        else if (entry.ready && servers.get(key) === entry) servers.delete(key);
      });
      const deadline = Date.now() + 30000;
      const poll = async () => {
        if (entry.stopping) return fail(`"${name}" was stopped before it answered.`);
        if (entry.error || child.exitCode !== null) return;
        const ready = await portOpen(c.port);
        if (entry.stopping) return fail(`"${name}" was stopped before it answered.`);
        if (entry.error || child.exitCode !== null) return;
        if (ready) { entry.ready = true; return resolve(); }
        if (Date.now() > deadline) { killTree(child); return fail(`"${name}" did not answer on port ${c.port} within 30 seconds.${tail()}`); }
        setTimeout(poll, 300);
      };
      setTimeout(poll, 200);
    });
    return { url: serverUrl(c) };
  }

  // Resolves once the server's process has ended (at most 5 s), so the list shows it stopped.
  function stopServer(record, name) {
    const key = `${record.win.id}|${name}`;
    const own = servers.get(key);
    if (!own) return false;
    own.stopping = true;
    servers.delete(key);
    if (!own.child?.pid || own.child.exitCode !== null) return true;
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(true); };
      const timer = setTimeout(done, 5000);
      own.child.once('exit', done);
      killTree(own.child);
    });
  }
  function stopWindowServers(windowId) {
    for (const [key, own] of servers) if (key.startsWith(`${windowId}|`)) { own.stopping = true; killTree(own.child); servers.delete(key); }
  }

  handleWork('servers:list', (e) => { const r = recordOf(e); return r ? listServers(r) : { servers: [] }; });
  handleWork('servers:start', async (e, name) => {
    const r = recordOf(e);
    if (!r) return { error: 'No window' };
    try { return await startServer(r, String(name)); } catch (err) { return { error: err.message }; }
  });
  // Through Work Remote: starts the server without waiting for it to answer (a call may wait only
  // 15 s); the PC in control then asks servers:list until it runs. A quick answer (it already runs,
  // or it can't start) comes back at once.
  handleWork('servers:launch', async (e, name) => {
    const r = recordOf(e);
    if (!r) return { error: 'No window' };
    const started = startServer(r, String(name)).catch(err => ({ error: err.message }));
    return Promise.race([started, new Promise(resolve => setTimeout(() => resolve({ starting: true }), 300))]);
  });
  handleWork('servers:stop', (e, name) => { const r = recordOf(e); return r ? stopServer(r, String(name)) : false; });
  // Returns the launch.json to edit (.work's, else .claude's); creates .work's when the folder has neither.
  handleWork('servers:ensure-file', (e, wanted) => {
    const r = recordOf(e);
    if (!r?.workspace) return null;
    const known = launchFiles(r.workspace);
    const file = known.includes(wanted) && fs.existsSync(wanted) ? wanted : known.find((f) => fs.existsSync(f)) || launchFile(r.workspace);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ version: '0.0.1', configurations: [] }, null, 2) + '\n', { flag: 'wx' });
    }
    return file;
  });

  return { listServers, startServer, stopWindowServers,
    // The launch.json ports of a window's folder (Work Remote opens only these to the PC in control).
    ports: record => readLaunch(record?.workspace).configs.map((c) => c.port),
    stopAll() { for (const own of servers.values()) { own.stopping = true; killTree(own.child); } } };
}

module.exports = { startDevServers };
