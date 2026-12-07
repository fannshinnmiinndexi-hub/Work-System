
'use strict';

// Public-relay protections (work/electron/remote-relay.cjs) and the host's password throttle.
// Everything runs on loopback with a fake clock; source addresses are simulated with CF-Connecting-IP.
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const { createRelay } = require('../work/electron/remote-relay.cjs');
const { hostId, registrationProof, verifyRegistration } = require('../work/electron/remote-wire.cjs');
const { createAttemptThrottle } = require('../work/electron/remote-throttle.cjs');

async function start(options) {
  const clock = { t: 1_000_000 };
  const relay = createRelay({ poll: 100, lease: 60000, now: () => clock.t, ...options });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const url = 'http://127.0.0.1:' + relay.server.address().port;
  const post = async (path, { data, token, ip } = {}) => {
    const response = await fetch(url + path, {
      method: 'POST',
      headers: {
        ...(data ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(ip ? { 'CF-Connecting-IP': ip } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const host = () => {
    const key = generateKeyPairSync('ed25519').privateKey;
    return { key, route: hostId(key) };
  };
  const register = async ({ key, route }, ip) => {
    const { body } = await post('/challenge', { ip });
    return post('/register', { ip, data: { route, nonce: body.nonce, ...registrationProof(key, route, body.nonce) } });
  };
  const join = (route, ip) => post('/join', { ip, data: { route } });
  return { relay, clock, url, post, host, register, join };
}

test('registration proof: only the route key\'s owner can claim a route, once per fresh challenge', { timeout: 15000 }, async () => {
  const { relay, clock, post, host, register } = await start();
  try {
    const owner = host(), stranger = host();
    // The old first-come claim with just a route is refused.
    assert.equal((await post('/register', { data: { route: owner.route } })).status, 403);
    // A stranger's valid key doesn't match the owner's route.
    let { body: { nonce } } = await post('/challenge');
    assert.match(nonce, /^[A-Za-z0-9_-]{32}$/);
    const forged = { route: owner.route, nonce, ...registrationProof(stranger.key, owner.route, nonce) };
    assert.equal(verifyRegistration(forged), false);
    assert.equal((await post('/register', { data: forged })).status, 403);
    // That attempt spent the nonce, so a correct proof on it is refused too.
    assert.equal((await post('/register', { data: { route: owner.route, nonce, ...registrationProof(owner.key, owner.route, nonce) } })).status, 403);
    // A nonce the relay never issued.
    nonce = 'n'.repeat(32);
    assert.equal((await post('/register', { data: { route: owner.route, nonce, ...registrationProof(owner.key, owner.route, nonce) } })).status, 403);
    // A signature over another route or nonce.
    ({ body: { nonce } } = await post('/challenge'));
    assert.equal((await post('/register', { data: { route: owner.route, nonce, ...registrationProof(owner.key, owner.route, 'x'.repeat(32)) } })).status, 403);
    // An expired challenge.
    ({ body: { nonce } } = await post('/challenge'));
    clock.t += 30001;
    assert.equal((await post('/register', { data: { route: owner.route, nonce, ...registrationProof(owner.key, owner.route, nonce) } })).status, 403);

    const first = await register(owner);
    assert.equal(first.status, 200);
    // The stranger still can't take the route while the owner holds it.
    ({ body: { nonce } } = await post('/challenge'));
    assert.equal((await post('/register', { data: { route: owner.route, nonce, ...registrationProof(stranger.key, owner.route, nonce) } })).status, 403);
    // A restarted owner replaces its own stale endpoint instead of waiting out the lease.
    const second = await register(owner);
    assert.equal(second.status, 200);
    assert.notEqual(second.body.token, first.body.token);
    assert.equal((await post('/poll', { token: first.body.token })).status, 410);
    assert.equal((await post('/leave', { token: second.body.token })).status, 200);
  } finally {
    await relay.close();
  }
});

test('joins are limited per source and per route, and recover after the window', { timeout: 15000 }, async () => {
  const seen = [];
  const { relay, clock, host, register, join } = await start({
    lease: 10 * 60000, // the host doesn't poll here; keep it registered across the window
    log: entry => seen.push(entry),
    trustProxy: 'cloudflare', limits: { joinsPerSource: 3, joinsPerRoute: 5, peers: 100, perSource: 100 },
  });
  try {
    const owner = host();
    assert.equal((await register(owner)).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await join(owner.route, '198.51.100.1')).status, 200);
    assert.equal((await join(owner.route, '198.51.100.1')).status, 429, 'fourth join from one source');
    // Scanning for routes that don't exist costs the source too.
    assert.equal((await join(host().route, '198.51.100.1')).status, 429);
    assert.equal((await join(host().route, '198.51.100.2')).status, 404);
    // Other sources aren't blocked by the first one's budget, until the route's own budget is spent.
    assert.equal((await join(owner.route, '198.51.100.2')).status, 200);
    assert.equal((await join(owner.route, '198.51.100.3')).status, 200);
    assert.equal((await join(owner.route, '198.51.100.4')).status, 429, 'sixth join on one route');
    // Both budgets come back after the window.
    clock.t += 60000;
    relay.sweep();
    assert.equal((await join(owner.route, '198.51.100.1')).status, 200);
    assert.equal((await join(owner.route, '198.51.100.4')).status, 200);
    // The opt-in log shows the forwarded source and the outcome, and nothing about routes.
    assert.deepEqual(seen.find(e => e.status === 429), { path: '/join', source: '198.51.100.1', status: 429 });
    assert.equal(seen.filter(e => e.path === '/join').length, 11);
  } finally {
    await relay.close();
  }
});

test('one source gets a fair share of the endpoint caps, and only behind a trusted proxy is the header believed', { timeout: 15000 }, async () => {
  const proxied = await start({ trustProxy: 'cloudflare', limits: { perSource: 2, peers: 100, joinsPerSource: 100, joinsPerRoute: 100 } });
  try {
    const owner = proxied.host();
    assert.equal((await proxied.register(owner, '203.0.113.9')).status, 200);
    const a = await proxied.join(owner.route, '198.51.100.1');
    assert.equal(a.status, 200);
    assert.equal((await proxied.join(owner.route, '198.51.100.1')).status, 200);
    assert.equal((await proxied.join(owner.route, '198.51.100.1')).status, 429, 'third endpoint for one source');
    assert.equal((await proxied.register(proxied.host(), '198.51.100.1')).status, 429, 'hosts count toward the share too');
    assert.equal((await proxied.join(owner.route, '198.51.100.2')).status, 200);
    // Leaving frees the share.
    assert.equal((await proxied.post('/leave', { token: a.body.token })).status, 200);
    assert.equal((await proxied.join(owner.route, '198.51.100.1')).status, 200);
  } finally {
    await proxied.relay.close();
  }
  const direct = await start({ limits: { perSource: 2, peers: 100, joinsPerSource: 100, joinsPerRoute: 100 } });
  try {
    const owner = direct.host();
    assert.equal((await direct.register(owner, '203.0.113.9')).status, 200);
    // Without trustProxy, a client can't pick a new source per request: these are all 127.0.0.1.
    assert.equal((await direct.join(owner.route, '198.51.100.1')).status, 200);
    assert.equal((await direct.join(owner.route, '198.51.100.2')).status, 429);
  } finally {
    await direct.relay.close();
  }
});

test('challenges are limited per source and in total', { timeout: 15000 }, async () => {
  const { relay, clock, post } = await start({ trustProxy: 'cloudflare', limits: { challengesPerSource: 2, challenges: 3 } });
  try {
    assert.equal((await post('/challenge', { ip: '198.51.100.1' })).status, 200);
    assert.equal((await post('/challenge', { ip: '198.51.100.1' })).status, 200);
    assert.equal((await post('/challenge', { ip: '198.51.100.1' })).status, 429);
    assert.equal((await post('/challenge', { ip: '198.51.100.2' })).status, 200);
    assert.equal((await post('/challenge', { ip: '198.51.100.3' })).status, 429, 'outstanding challenges are capped');
    clock.t += 60000;
    relay.sweep();
    assert.equal((await post('/challenge', { ip: '198.51.100.3' })).status, 200);
  } finally {
    await relay.close();
  }
});

test('transport limits: a slow but moving response gets through, a stalled one fails, and big uploads get more time', { timeout: 15000 }, async () => {
  const http = require('node:http');
  const { relayRequest } = require('../work/electron/remote-transport.cjs');
  const server = http.createServer(async (req, res) => {
    for await (const _ of req); // read the upload
    const reply = JSON.stringify({ ok: true, pad: 'x'.repeat(50) });
    if (req.url === '/late') await new Promise(r => setTimeout(r, 600));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/stall') { res.write(reply.slice(0, 10)); return; } // never finishes
    for (let i = 0; i < reply.length; i += 10) {
      res.write(reply.slice(i, i + 10));
      await new Promise(r => setTimeout(r, 100)); // about 0.6 s in all, never 0.25 s idle
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const limits = { wait: 300, idle: 250, minRate: 1000 };
  try {
    // Longer than both limits in total, but it keeps arriving.
    assert.equal((await relayRequest(base, '/slow', { limits })).ok, true);
    await assert.rejects(relayRequest(base, '/stall', { limits }), /timed out/);
    // A response that starts after 0.6 s: too late for a small request...
    await assert.rejects(relayRequest(base, '/late', { limits }), /timed out/);
    // ...but in time for a 1 kB upload, which at 1000 bytes/s earns another second.
    assert.equal((await relayRequest(base, '/late', { limits, data: { frame: 'f'.repeat(1000) } })).ok, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the relay keeps an endpoint while its request is in flight, and takes slow uploads above a minimum rate', { timeout: 15000 }, async () => {
  const http = require('node:http');
  const { relay, clock, url, post, host, register, join } = await start({ poll: 600, lease: 1000, grace: 300, minRate: 1000 });
  try {
    const owner = host();
    const hostToken = (await register(owner)).body.token;
    const { body: { token } } = await join(owner.route);
    assert.equal((await post('/poll', { token: hostToken })).body.type, 'join'); // so the next host poll waits
    // Both leases run out while their polls are held open; the endpoints survive and are renewed after.
    const polls = [post('/poll', { token: hostToken }), post('/poll', { token })];
    await new Promise(r => setTimeout(r, 100));
    clock.t += 5000;
    relay.sweep();
    for (const { status } of await Promise.all(polls)) assert.equal(status, 200);
    relay.sweep();
    assert.equal((await post('/send', { token, data: { frame: 'kept' } })).status, 200);
    // Without a request in flight, an expired lease is removed as before.
    clock.t += 5000;
    relay.sweep();
    assert.equal((await post('/poll', { token })).status, 410);

    // Uploads: about 1500 bytes/s passes a 1000 bytes/s minimum after the 0.3 s grace; 100 bytes/s fails.
    assert.equal((await register(owner)).status, 200);
    const { body: { token: peer } } = await join(owner.route);
    const trickle = (bytesPerTick, ticks) => new Promise((resolve, reject) => {
      const frame = 'f'.repeat(bytesPerTick * ticks);
      const payload = JSON.stringify({ frame });
      const req = http.request(url + '/send', { method: 'POST', headers: { Authorization: 'Bearer ' + peer, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', () => resolve('dropped'));
      let i = 0;
      const step = () => {
        const end = i + Math.ceil(payload.length / ticks);
        req.write(payload.slice(i, end));
        i = end;
        if (i < payload.length) setTimeout(step, 100); else req.end();
      };
      step();
    });
    assert.equal(await trickle(150, 12), 200);
    assert.notEqual(await trickle(10, 12), 200); // 400, or the connection dropped mid-upload
  } finally {
    await relay.close();
  }
});

test('password throttle: free attempts, then doubling backoff with a cap; success and time clear it', () => {
  const clock = { t: 0 };
  const attempts = createAttemptThrottle({ free: 3, base: 1000, max: 8000, forget: 60000, now: () => clock.t });
  const fail = key => { assert.equal(attempts.begin(key), true); attempts.end(key, false); };
  fail('a'); fail('a');
  assert.equal(attempts.wait('a'), 0);
  fail('a');
  assert.equal(attempts.wait('a'), 1000);
  assert.equal(attempts.begin('a'), false);
  assert.equal(attempts.begin('b'), true, 'accounts are separate');
  attempts.end('b', true);
  clock.t += 1000;
  fail('a');
  assert.equal(attempts.wait('a'), 2000);
  for (const expected of [4000, 8000, 8000]) {
    clock.t += attempts.wait('a');
    fail('a');
    assert.equal(attempts.wait('a'), expected);
  }
  clock.t += attempts.wait('a');
  assert.equal(attempts.begin('a'), true);
  attempts.end('a', true);
  assert.equal(attempts.wait('a'), 0);
  assert.equal(attempts.size, 0);

  // Only one check at a time per account.
  assert.equal(attempts.begin('c'), true);
  assert.equal(attempts.begin('c'), false);
  attempts.end('c', false);
  assert.equal(attempts.begin('c'), true);
  attempts.end('c', false);
  // Failures are forgotten after a quiet period.
  clock.t += 60000;
  fail('c');
  assert.equal(attempts.wait('c'), 0);
  fail('c');
  assert.equal(attempts.wait('c'), 0, 'two failures after a reset are still free');
});

test('a batched poll takes every waiting message in order, up to one request\'s worth', { timeout: 15000 }, async () => {
  const { relay, post, host, register, join } = await start();
  try {
    const owner = host();
    const { body: { token: hostToken } } = await register(owner);
    const { body: { token } } = await join(owner.route);
    assert.equal((await post('/poll', { token: hostToken })).body.type, 'join');
    for (const frame of ['a', 'b', 'c']) assert.equal((await post('/send', { token, data: { frame } })).status, 200);
    assert.equal((await post('/poll', { token: hostToken })).body.frame, 'a', 'a plain poll still takes one');
    assert.deepEqual((await post('/poll?batch=1', { token: hostToken })).body.map(m => m.frame), ['b', 'c']);
    // Two 5 MB frames don't fit one 8 MB response, so they come one per poll.
    const big = 'x'.repeat(5 * 1024 * 1024);
    for (let i = 0; i < 2; i++) assert.equal((await post('/send', { token, data: { frame: big } })).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await post('/poll?batch=1', { token: hostToken })).body.length, 1);
    assert.equal((await post('/poll?batch=1', { token: hostToken })).body, null, 'an idle poll ends empty');
  } finally {
    await relay.close();
  }
});
