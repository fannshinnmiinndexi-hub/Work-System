
'use strict';

// Direct links (remote-direct.cjs) as the service uses them, with an in-memory stand-in for WebRTC:
// the move from relay to direct keeps messages in order, a host can refuse, a link that never opens
// leaves the session on the relay, and a link that drops ends the session. The real WebRTC helper
// is exercised by test:remote.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { mkdtempSync, mkdirSync, rmSync, realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { createRelay } = require('../work/electron/remote-relay.cjs');
const { storeRemoteAccounts } = require('../work/electron/remote-accounts.cjs');
const { createRemoteRoutes } = require('../work/electron/remote-routing.cjs');
const { createRemoteService } = require('../work/electron/remote-service.cjs');
const { connectRelay } = require('../work/electron/remote-transport.cjs');

// Pairs an offer with the answer that names it. Opens both ends a moment after the answer, delivers
// frames almost at once (faster than the relay, so a missing hold would reorder), and can fail.
function fakeDirect({ neverOpen = false } = {}) {
  const offers = new Map();
  const links = [];
  let n = 0;
  const stats = { sent: 0 };
  function end(link) {
    if (link.closed) return;
    link.closed = true;
    setImmediate(() => link.h.onClose());
  }
  function open({ role, ...h }) {
    const link = { h, other: null, closed: false };
    links.push(link);
    link.api = {
      signal(data) {
        if (link.closed) return;
        if (data.description?.type === 'offer') {
          const offer = offers.get(data.description.sdp);
          if (!offer) return;
          link.other = offer;
          offer.other = link;
          setImmediate(() => h.onSignal({ description: { type: 'answer', sdp: data.description.sdp } }));
        } else if (data.description?.type === 'answer' && link.other && !neverOpen) {
          setTimeout(() => { if (!link.closed) link.h.onOpen(); if (!link.other.closed) link.other.h.onOpen(); }, 5);
        }
      },
      send(frame) {
        if (link.closed || !link.other) return Promise.reject(new Error('closed'));
        stats.sent++;
        const other = link.other;
        setImmediate(() => { if (!other.closed) other.h.onMessage(frame); });
        return Promise.resolve();
      },
      close() { end(link); },
    };
    if (role === 'offer') {
      const token = 'fake-offer-' + ++n;
      offers.set(token, link);
      setImmediate(() => h.onSignal({ description: { type: 'offer', sdp: token } }));
      setImmediate(() => h.onSignal({ candidate: { candidate: 'candidate:1 1 udp 1 192.0.2.1 9 typ host', sdpMid: '0', sdpMLineIndex: 0 } }));
    }
    return link.api;
  }
  // The network drops: both ends close.
  const drop = () => { for (const link of links) end(link); };
  return { open, stats, drop };
}

// A slow relay, as through a tunnel: each message is handed over `poll` ms late (by default 50,
// so direct frames sent after the switch marker arrive before it), and each request to send
// takes `send` ms longer. `sends` counts the requests. 0 is no wait at all: a timer of 0 ms takes up
// to 16, and a large batch then outlasted this relay's 2 s lease.
const slowRelay = ({ poll = 50, send = 0, sends = { count: 0 } } = {}) => (base, ...rest) => connectRelay(base, ...rest).then(link => ({
  ...link,
  poll: onMessage => link.poll(async message => { if (poll) await delay(poll); return onMessage(message); }),
  send: async (...args) => { sends.count++; await delay(send); return link.send(...args); },
}));

// The client's way to the relay, as through a tunnel from another network: each request waits
// `ms` before it is passed on. The host keeps a direct way, as when it runs the relay itself.
async function laggyProxy(t, target, ms) {
  const server = http.createServer((req, res) => {
    const body = [];
    req.on('data', chunk => body.push(chunk));
    req.on('end', () => setTimeout(() => {
      const out = http.request(target + req.url, { method: req.method, headers: req.headers }, reply => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      });
      out.on('error', () => res.destroy());
      res.on('close', () => out.destroy());
      out.end(Buffer.concat(body));
    }, ms));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, { hostDirect, clientDirect, hostSettings, directWait, slow, clientLag } = {}) {
  const relay = createRelay({ poll: 100, lease: 2000 });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const endpoint = 'http://127.0.0.1:' + relay.server.address().port;
  const clientEndpoint = clientLag ? await laggyProxy(t, endpoint, clientLag) : endpoint;
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-remote-direct-'));
  const same = (a, b) => !!a && a === b;
  const safe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const make = (device, direct, endpoint) => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const routes = createRemoteRoutes(same);
    const record = { workspace: device, log: [] };
    routes.enable(record);
    const states = [];
    const events = [];
    const store = storeRemoteAccounts(dir, safe, same);
    const service = createRemoteService({
      store, routes, endpoint, device, direct, directWait, connect: slowRelay(slow),
      onState: (_r, s) => states.push(s), snapshot: r => ({ log: [...r.log] }),
      action: (r, name, args) => { if (name === 'append') r.log.push(args[0]); return r.log.length; },
      onEvent: (_r, event) => events.push(event),
    });
    return { service, record, store, states, events };
  };
  const H = make('host', hostDirect, endpoint), C = make('client', clientDirect, clientEndpoint);
  if (hostSettings) H.store.saveSettings(hostSettings);
  t.after(async () => {
    await Promise.all([H.service.shutdown(), C.service.shutdown()]);
    await relay.close();
    if (realpathSync(root) !== root || !path.basename(root).startsWith('work-remote-direct-')) throw new Error('Fixture path changed');
    rmSync(root, { recursive: true, force: true });
  });
  const password = 'fixture password';
  const account = await H.service.createAccount(H.record, { name: 'workspace', password });
  const { code } = await H.service.share(H.record, account.id);
  const login = () => C.service.login(C.record, { code, account: 'workspace', password });
  const until = async (check, what, ms = 3000) => {
    for (let i = 0; i < ms / 20; i++) { if (check()) return; await delay(20); }
    assert.fail(what + ': ' + JSON.stringify([H.service.state(H.record), C.service.state(C.record)]));
  };
  return { H, C, login, until };
}

test('a session moves onto the direct link without losing or reordering messages', { timeout: 20000 }, async t => {
  const direct = fakeDirect();
  const { H, C, login, until } = await fixture(t, { hostDirect: direct, clientDirect: direct });
  assert.equal((await login()).ok, true);
  assert.equal(C.service.state(C.record).link, 'relay');
  // Calls keep flowing, unawaited, while the switch happens: the first go on the relay, later ones
  // on the direct link, which here is much faster, so they'd overtake without the hold.
  // At most 40 in flight: the service refuses a 65th outstanding call.
  const calls = [];
  let after = 0, settled = 0;
  for (let i = 0; after < 20; i++) {
    while (calls.length - settled >= 40) await delay(2);
    assert(i < 1500 && C.service.state(C.record).mode === 'remote', 'The session ended or never went direct');
    calls.push(C.service.call(C.record, 'append', i).finally(() => { settled++; }));
    if (C.service.state(C.record).link === 'direct') after++;
    await delay(2);
  }
  const results = await Promise.all(calls);
  assert.deepEqual(H.record.log, calls.map((_, i) => i));
  assert.deepEqual(results, calls.map((_, i) => i + 1));
  await until(() => C.service.state(C.record).link === 'direct' && H.service.state(H.record).link === 'direct', 'Did not go direct');
  const sent = direct.stats.sent;
  assert.equal(await C.service.call(C.record, 'append', 'after'), calls.length + 1);
  assert(direct.stats.sent >= sent + 2, 'the call and its result use the direct link');
  // Host events reach the client over the direct link too.
  H.service.event(H.record, { channel: 'pty:data', args: ['x'] });
  await until(() => C.events.some(e => e.channel === 'pty:data'), 'Event did not arrive');
  assert.equal(C.states.at(-1).link, 'direct');
  assert(H.states.some(s => s.mode === 'controlled' && s.link === 'direct'), 'the host is told it went direct');
});

test('a host set to relay only refuses, and the session stays on the relay', { timeout: 20000 }, async t => {
  const direct = fakeDirect();
  const { H, C, login } = await fixture(t, { hostDirect: direct, clientDirect: direct, hostSettings: { connection: 'relay' } });
  assert.equal((await login()).ok, true);
  await delay(300);
  assert.equal(await C.service.call(C.record, 'append', 'a'), 1);
  assert.equal(C.service.state(C.record).link, 'relay');
  assert.equal(H.service.state(H.record).link, 'relay');
  assert.equal(direct.stats.sent, 0);
});

test('a link that never opens leaves the session on the relay', { timeout: 20000 }, async t => {
  const direct = fakeDirect({ neverOpen: true });
  const { H, C, login } = await fixture(t, { hostDirect: direct, clientDirect: direct, directWait: 300 });
  assert.equal((await login()).ok, true);
  await delay(700);
  assert.equal(await C.service.call(C.record, 'append', 'a'), 1);
  assert.equal(C.service.state(C.record).link, 'relay');
  assert.equal(H.service.state(H.record).mode, 'controlled');
});

test('a client without direct links (or set to relay) never asks for one', { timeout: 20000 }, async t => {
  const direct = fakeDirect();
  const { H, C, login } = await fixture(t, { hostDirect: direct, clientDirect: null });
  assert.equal((await login()).ok, true);
  await delay(300);
  assert.equal(await C.service.call(C.record, 'append', 'a'), 1);
  assert.equal(H.service.state(H.record).link, 'relay');
  assert.equal(direct.stats.sent, 0);
});

// A busy terminal makes many more messages than a tunnel makes round trips.
const outputs = events => events.filter(e => e.channel === 'pty:data').map(e => e.args[0]);
// About a thousand chunks a second, each in its own task (so each leaves as its own frame once direct).
function streamOutput(t, H, tick = () => {}) {
  const out = { n: 0, running: true };
  let last = 0;
  (async () => {
    while (out.running) {
      const now = performance.now();
      if (now - last >= 1) { last = now; H.service.event(H.record, { channel: 'pty:data', args: [out.n++] }); tick(); }
      await new Promise(resolve => setImmediate(resolve));
    }
  })();
  t.after(() => { out.running = false; });
  return out;
}

test('a burst of terminal output over a slow relay arrives whole and in order', { timeout: 20000 }, async t => {
  const sends = { count: 0 };
  const { H, C, login, until } = await fixture(t, { clientDirect: null, slow: { poll: 20, send: 100, sends } });
  assert.equal((await login()).ok, true);
  const before = sends.count;
  for (let i = 0; i < 400; i++) H.service.event(H.record, { channel: 'pty:data', args: [i] });
  await until(() => outputs(C.events).length === 400, 'Output did not all arrive');
  assert.deepEqual(outputs(C.events), [...Array(400).keys()]);
  assert(sends.count - before < 40, 'messages travel in batches, not one request each: ' + (sends.count - before));
  // Calls queued together are answered without a relay round trip each.
  const started = Date.now();
  const results = await Promise.all([...Array(30).keys()].map(i => C.service.call(C.record, 'append', i)));
  assert.deepEqual(results, [...Array(30).keys()].map(i => i + 1));
  assert(Date.now() - started < 3000, '30 calls took ' + (Date.now() - started) + ' ms');
  assert.equal(C.service.state(C.record).mode, 'remote');
});

test('a session on the relay keeps up with a stream of output when the client is far from the relay', { timeout: 20000 }, async t => {
  const { H, C, login, until } = await fixture(t, { clientDirect: null, slow: { poll: 0 }, clientLag: 300 });
  assert.equal((await login()).ok, true);
  const stream = streamOutput(t, H);
  await delay(2500);
  stream.running = false;
  const n = stream.n;
  await until(() => outputs(C.events).at(-1) === n - 1 || C.service.state(C.record).mode !== 'remote', 'Output did not all arrive', 6000);
  assert.equal(C.service.state(C.record).mode, 'remote', 'the session ended');
  assert.deepEqual(outputs(C.events), [...Array(n).keys()]);
});

test('the move onto the direct link survives a stream of output', { timeout: 20000 }, async t => {
  const direct = fakeDirect();
  const { H, C, login, until } = await fixture(t, { hostDirect: direct, clientDirect: direct, slow: { poll: 0 }, clientLag: 300 });
  let after = 0;
  const stream = streamOutput(t, H, () => { if (C.service.state(C.record).link === 'direct') after++; });
  assert.equal((await login()).ok, true);
  await until(() => after > 500 || C.service.state(C.record).mode !== 'remote', 'Did not go direct', 12000);
  stream.running = false;
  const n = stream.n;
  assert.equal(C.service.state(C.record).mode, 'remote', 'the session ended during the switch');
  await until(() => outputs(C.events).at(-1) === n - 1, 'Output did not all arrive', 6000);
  const got = outputs(C.events);
  assert.deepEqual(got, [...Array(got.length).keys()].map(i => i + got[0]), 'in order, none lost');
});

test('when the direct link drops, the session ends and the host gets control back', { timeout: 20000 }, async t => {
  const direct = fakeDirect();
  const { H, C, login, until } = await fixture(t, { hostDirect: direct, clientDirect: direct });
  assert.equal((await login()).ok, true);
  await until(() => C.service.state(C.record).link === 'direct' && H.service.state(H.record).link === 'direct', 'Did not go direct');
  direct.drop();
  await until(() => C.service.state(C.record).mode === 'local' && H.service.state(H.record).mode === 'shared', 'Did not end');
  assert.equal(C.states.at(-1).reason, 'lost');
  // Reconnecting works, with a fresh snapshot.
  assert.equal((await login()).ok, true);
  assert.deepEqual(C.events.at(-1), { type: 'snapshot', value: { log: [] } });
});
