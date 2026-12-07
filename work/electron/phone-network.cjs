'use strict';
// Work Chat Android from other networks (another Wi-Fi, mobile data): a private EasyTier network of its own
// (https://github.com/EasyTier/EasyTier, LGPL-3.0, the same easytier-core as the Work network's,
// remote-network.cjs), apart from Work Remote's. This PC is 10.148.0.1 in it, in no-TUN mode (no
// administrator rights, driver or adapter), and lets the network reach one port: Work Chat Android's
// (phone.cjs), which takes only its app, over TLS, with its key. The phone runs easytier-core too
// (android/src/.../Line.java) and forwards its own 127.0.0.1 to here. Shared nodes run by EasyTier's
// community introduce the two; they connect directly when they can, otherwise through those nodes,
// which see only TLS.
const crypto = require('node:crypto');
const { spawn: spawnProcess } = require('node:child_process');
const fs = require('node:fs');
const { DEFAULT_NODES, endStale, freePort, lastError } = require('./remote-network.cjs');

const ADDRESS = '10.148.0.1';
const RESTARTS = 5;
const STEADY = 60e3;
const newNetwork = () => ({ name: 'wchat-' + crypto.randomBytes(5).toString('hex'), secret: crypto.randomBytes(18).toString('base64url') });
const valid = (n) => !!n && /^wchat-[0-9a-f]{10}$/.test(n.name) && /^[A-Za-z0-9_-]{24}$/.test(n.secret);

function args({ name }, port, rpc, nodes) {
  const a = ['--no-tun', '--network-name', name, '--ipv4', ADDRESS + '/16', '--hostname', 'work-chat-pc',
    '--listeners', 'tcp://0.0.0.0:0', 'udp://0.0.0.0:0', '--tcp-whitelist', String(port), '--udp-whitelist', '0',
    '--relay-network-whitelist', name, '--rpc-portal', '127.0.0.1:' + rpc, '--rpc-portal-whitelist', '127.0.0.1/32',
    '--console-log-level', 'warn'];
  for (const node of nodes) a.push('--peers', node);
  return a;
}

// binary: easytier-core.exe (missing: no other networks). pidFile: an EasyTier left by a Work that crashed.
function createPhoneNetwork({ binary, pidFile, spawn = spawnProcess, nodes = () => DEFAULT_NODES, restartDelay = 3000, steady = STEADY }) {
  let run = null; // { network, port, child, running, error, restarts, stopped }
  let staleChecked = false;
  const available = () => !!binary && fs.existsSync(binary);

  async function launch(current) {
    if (current.stopped || current.running) return;
    if (!staleChecked) { staleChecked = true; endStale(pidFile); }
    const rpc = await freePort();
    if (current.stopped) return;
    let output = '';
    const child = spawn(binary, args(current.network, current.port, rpc, nodes()), {
      env: { ...process.env, ET_NETWORK_SECRET: current.network.secret }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    current.child = child;
    current.running = true;
    const startedAt = Date.now();
    const keep = (chunk) => { output = (output + chunk).slice(-4000); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    if (pidFile && child.pid) { try { fs.writeFileSync(pidFile, String(child.pid)); } catch {} }
    let ended = false;
    const end = (message) => {
      if (ended) return;
      ended = true;
      if (current.child === child) current.running = false;
      if (pidFile && child.pid) { try { if (fs.readFileSync(pidFile, 'utf8') === String(child.pid)) fs.unlinkSync(pidFile); } catch {} }
      if (current.stopped || current.child !== child) return;
      current.error = message;
      // A run that held a minute starts the count again: five stops over days don't leave it off for good.
      if (Date.now() - startedAt > steady) current.restarts = 0;
      if (current.restarts++ < RESTARTS) setTimeout(() => { if (run === current && !current.stopped) launch(current).catch((e) => { current.error = e.message; }); }, restartDelay).unref?.();
    };
    child.on('error', (e) => end('EasyTier could not start: ' + e.message));
    child.on('exit', (code) => end(`EasyTier stopped (exit code ${code}). ${lastError(output)}`.trim()));
  }

  function stop() {
    const current = run;
    run = null;
    if (!current) return;
    current.stopped = true;
    current.running = false;
    if (current.child && current.child.exitCode === null && !current.child.killed) current.child.kill();
  }

  return {
    available,
    newNetwork, valid,
    // On for this network and port (Work Chat Android's); the same again changes nothing.
    async start(network, port) {
      if (!available() || !valid(network)) return this.status();
      if (run && run.network.name === network.name && run.port === port && !run.stopped) return this.status();
      stop();
      run = { network, port, running: false, error: null, restarts: 0, stopped: false };
      await launch(run).catch((e) => { if (run) run.error = e.message; });
      return this.status();
    },
    stop,
    status: () => ({ available: available(), on: !!run, running: !!run?.running, error: run?.error || null }),
    // What the phone needs to join (it goes in the QR code's fragment, never over the network).
    join: (network, port) => (valid(network) ? { n: network.name, s: network.secret, a: ADDRESS, p: port, peers: nodes() } : null),
  };
}

module.exports = { createPhoneNetwork, ADDRESS };
