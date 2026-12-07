
'use strict';

// The Work network: a private EasyTier network (https://github.com/EasyTier/EasyTier, LGPL-3.0)
// that carries only Work Remote, so two PCs need no relay address, tunnel or server of their own.
// EasyTier runs in no-TUN mode: no administrator rights, driver or network adapter, and no other
// program on either PC can use it. The home PC runs the relay on its 127.0.0.1 and lets the network
// reach that one port; every other PC reaches it through a port forward on its own 127.0.0.1, which
// Work Remote then uses as its relay. Shared nodes, run by EasyTier's community, introduce the PCs;
// they connect directly when they can, otherwise through those nodes. Work Remote's own sign-in and
// encryption run on top, so a node passing traffic on sees only sealed frames.
//
// In no-TUN mode a node delivers whatever reaches its network address to its own 127.0.0.1, so the
// whitelists matter: without them, any PC in the network could reach every loopback-only service on
// the others. The home PC admits only the relay's port; the others admit nothing.
const net = require('node:net');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn: spawnProcess, execFileSync } = require('node:child_process');
const { createRelay } = require('./remote-relay.cjs');

const HOME = '10.147.0.1';
const PREFIX = 16;
// Community shared nodes that were up and answering from China on 2026-12-01
// (https://info.qtet.cn/uptime/easytier). Volunteers run them, so each PC's list can be changed.
const DEFAULT_NODES = Object.freeze(['tcp://easytier.weiai.org.cn:11010', 'tcp://183.230.36.171:11010']);
const nodePattern = /^(tcp|udp|ws|wss|quic):\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(\d{1,5}))?\/?$/;
const CODE = /^WN1\.([0-9a-f]{10})\.([A-Za-z0-9_-]{24})\.(\d{4,5})$/;
const READY_WAIT = 30000; // how long a PC waits for the home PC's relay to answer through the network
const RESTARTS = 5; // EasyTier restarts after it stops on its own, before Work gives up until the next use
const NETWORK_ERROR = "Can't reach the home PC through the Work network. Work has to be open there.";

const validNode = node => {
  const m = nodePattern.exec(node);
  return !!m && (m[3] === undefined || (Number(m[3]) > 0 && Number(m[3]) <= 65535));
};
const loopback = node => /^[a-z]+:\/\/(127\.\d+\.\d+\.\d+|localhost)(:|\/|$)/i.test(node);

// The pair code: what a second PC needs to join, given once. It is a secret; anyone holding it
// can join the network, though they still need a Work account's name and password to sign in.
const networkCode = ({ name, secret, port }) => ['WN1', name, secret, port].join('.');
function parseNetworkCode(code) {
  const m = CODE.exec(String(code ?? '').trim());
  if (!m || Number(m[3]) < 1024 || Number(m[3]) > 65535) return null;
  return { name: m[1], secret: m[2], port: Number(m[3]) };
}
const newHome = () => ({
  role: 'home', name: crypto.randomBytes(5).toString('hex'), secret: crypto.randomBytes(18).toString('base64url'),
  port: crypto.randomInt(20000, 40000),
});
// Members pick an address at random; with a handful of PCs, a clash is very unlikely.
const newMember = code => ({ role: 'member', ...code, address: `10.147.${crypto.randomInt(1, 255)}.${crypto.randomInt(1, 255)}` });

// EasyTier's command line. The secret is not on it: it goes in ET_NETWORK_SECRET, so other
// programs listing processes don't see it.
function easytierArgs(network, { nodes, listeners, rpc, forward }) {
  const home = network.role === 'home';
  const args = ['--no-tun', '--network-name', 'work-' + network.name,
    '--ipv4', (home ? HOME : network.address) + '/' + PREFIX, '--hostname', home ? 'work-home' : 'work-member',
    '--listeners', ...listeners,
    '--tcp-whitelist', home ? String(network.port) : '0', '--udp-whitelist', '0',
    // Shared-node traffic for other networks isn't relayed through this PC.
    '--relay-network-whitelist', 'work-' + network.name,
    '--rpc-portal', '127.0.0.1:' + rpc, '--rpc-portal-whitelist', '127.0.0.1/32',
    '--console-log-level', 'warn'];
  if (!home) args.push('--port-forward', `tcp://127.0.0.1:${forward}/${HOME}:${network.port}`);
  // By default EasyTier binds outgoing links to physical adapters, which can't reach 127.0.0.1.
  if (nodes.some(loopback)) args.push('--bind-device', 'false');
  for (const node of nodes) args.push('--peers', node);
  return args;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

// An EasyTier left running by a Work that crashed: ended before a new one starts, but only if
// that process is still EasyTier.
function endStale(pidFile) {
  if (!pidFile || process.platform !== 'win32') return;
  let pid;
  try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { return; }
  try {
    if (Number.isInteger(pid) && pid > 0) {
      const found = execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
      if (/^"easytier-core\.exe"/im.test(found)) execFileSync('taskkill.exe', ['/PID', String(pid), '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
}

const lastError = text => (text.trim().split(/\r?\n/).filter(line => /error|fail/i.test(line)).pop() || '').trim().slice(0, 300);

// store: network() (the saved network or null) and settings().nodes. binary: easytier-core.exe.
// listeners and extraArgs (a list, or a function giving one at each start) are for tests, which keep
// everything on 127.0.0.1.
function createWorkNetwork({ store, binary, pidFile, spawn = spawnProcess, readyWait = READY_WAIT, restartDelay = 3000,
  listeners = ['tcp://0.0.0.0:0', 'udp://0.0.0.0:0'], extraArgs = [] }) {
  let run = null; // { key, network, nodes, url, relay?, forward?, child, running, error, restarts, stopped }
  // Starting, changing and stopping happen one at a time, in the order asked.
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const available = () => !!binary && fs.existsSync(binary);
  let staleChecked = false;

  // One start at a time per run, whoever asks (first use, a restart after a crash, the next use).
  const relaunch = current => current.launching ??= launch(current).finally(() => { current.launching = null; });
  async function launch(current) {
    if (current.running || current.stopped) return;
    if (!available()) throw new Error('EasyTier is missing from this copy of Work.');
    if (!staleChecked) { staleChecked = true; endStale(pidFile); }
    const args = [...easytierArgs(current.network, { nodes: current.nodes, listeners, rpc: await freePort(), forward: current.forward }),
      ...(typeof extraArgs === 'function' ? extraArgs() : extraArgs)];
    if (current.stopped) return;
    let output = '';
    const child = spawn(binary, args, {
      env: { ...process.env, ET_NETWORK_SECRET: current.network.secret }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    current.child = child;
    current.running = true;
    const keep = chunk => { output = (output + chunk).slice(-4000); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    let ended = false;
    const end = message => {
      if (ended) return;
      ended = true;
      if (current.child === child) current.running = false;
      if (pidFile && child.pid) { try { if (fs.readFileSync(pidFile, 'utf8') === String(child.pid)) fs.unlinkSync(pidFile); } catch {} }
      if (current.stopped || current.child !== child) return;
      current.error = message;
      // Stopped on its own: start it again a few times, then wait for the next use.
      if (current.restarts++ < RESTARTS) {
        const timer = setTimeout(() => { if (!current.stopped && run === current) relaunch(current).catch(error => { current.error = error.message; }); }, restartDelay);
        timer.unref?.();
      }
    };
    child.on('error', error => end('EasyTier could not start: ' + error.message));
    child.on('exit', code => end(`EasyTier stopped (exit code ${code}). ${lastError(output)}`.trim()));
    if (pidFile && child.pid) { try { fs.writeFileSync(pidFile, String(child.pid)); } catch {} }
  }

  async function start(network, nodes, key) {
    const current = { key, network, nodes, error: null, running: false, restarts: 0, stopped: false };
    run = current;
    try {
      if (network.role === 'home') {
        current.relay = createRelay();
        await new Promise((resolve, reject) => {
          current.relay.server.once('error', reject);
          current.relay.server.listen(network.port, '127.0.0.1', resolve);
        });
        current.url = 'http://127.0.0.1:' + network.port;
      } else {
        current.forward = await freePort();
        current.url = 'http://127.0.0.1:' + current.forward;
      }
      await relaunch(current);
    } catch (error) {
      current.error = error.code === 'EADDRINUSE'
        ? `Port ${network.port} on this PC is in use, so the Work network's relay can't start.` : error.message;
      await halt(current);
      throw new Error(current.error);
    }
  }

  async function halt(current) {
    if (!current) return;
    current.stopped = true;
    current.running = false;
    if (current.child && current.child.exitCode === null && !current.child.killed) current.child.kill();
    if (pidFile && current.child?.pid) { try { if (fs.readFileSync(pidFile, 'utf8') === String(current.child.pid)) fs.unlinkSync(pidFile); } catch {} }
    await current.relay?.close().catch(() => {});
  }

  // The home PC's relay answers a plain GET with 405, so a GET through the forward shows the whole
  // path works without spending any of the relay's join or challenge limits.
  async function reachable(current) {
    const until = Date.now() + readyWait;
    while (Date.now() < until && run === current && !current.stopped) {
      try {
        const response = await fetch(current.url + '/', { signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        if (response.status === 405) return (current.reached = true);
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return (current.reached = false);
  }

  async function stop() { const current = run; run = null; await halt(current); }

  // A new EasyTier for the same run (new nodes, or after it stopped); the relay and forward stay.
  async function respawn(current) {
    await current.launching?.catch(() => {});
    const old = current.child;
    current.child = null;
    current.running = false;
    if (old && old.exitCode === null && !old.killed) old.kill();
    current.restarts = 0;
    current.error = null;
    await relaunch(current);
  }

  // The relay address Work Remote should use: null with no network saved, else this PC's end of the
  // network, started on first use. A different network starts afresh; new nodes, or an EasyTier
  // that has stopped, only restart EasyTier, so the home PC's relay and its shares carry on.
  async function ensure() {
    const network = store.network();
    if (!network) { await stop(); return null; }
    const nodes = store.settings().nodes;
    const key = JSON.stringify([network, nodes]);
    if (!run || run.stopped || JSON.stringify(run.network) !== JSON.stringify(network)) {
      await stop();
      await start(network, nodes, key);
    } else if (run.key !== key || !run.running) {
      run.key = key;
      run.nodes = nodes;
      await respawn(run);
    }
    return run;
  }
  async function endpoint() {
    const current = await serial(ensure);
    if (!current) return null;
    if (current.network.role === 'home') return current.url;
    if (!(await reachable(current))) throw Object.assign(new Error(current.running ? NETWORK_ERROR : current.error || NETWORK_ERROR), { network: true });
    return current.url;
  }

  return {
    available,
    endpoint,
    stop: () => serial(stop),
    status() {
      const network = store.network();
      if (!network) return null;
      const current = run && JSON.stringify(run.network) === JSON.stringify(network) ? run : null;
      return { role: network.role, name: network.name, code: networkCode(network), running: !!current?.running,
        // Members: whether the home PC's relay last answered through the network (null: not tried yet).
        reached: network.role === 'home' ? null : current?.reached ?? null, error: current?.error || null };
    },
  };
}

module.exports = {
  createWorkNetwork, easytierArgs, networkCode, parseNetworkCode, newHome, newMember, validNode, DEFAULT_NODES, HOME, NETWORK_ERROR,
  endStale, freePort, lastError,
};
