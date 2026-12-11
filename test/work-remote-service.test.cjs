
'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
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
const { parseCode } = require('../work/electron/remote-wire.cjs');
const { createAttemptThrottle } = require('../work/electron/remote-throttle.cjs');

for (const { name, hostEndpoint, publicEndpoint, registers } of [
  { name: 'reaching its relay through the tunnel', hostEndpoint: 'https://fixture-tunnel.trycloudflare.com',
    registers: 'https://fixture-tunnel.trycloudflare.com' },
  { name: 'reaching its relay locally and advertising the tunnel', hostEndpoint: 'http://127.0.0.1:1',
    publicEndpoint: 'https://fixture-tunnel.trycloudflare.com', registers: 'http://127.0.0.1:1' },
]) test(`a WR2 code makes the client join through the host's tunnel, not its own relay setting (host ${name})`, { timeout: 15000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const local = 'http://127.0.0.1:' + relay.server.address().port;
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-remote-service-'));
  const same = (a, b) => !!a && a === b;
  const safe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const tunnel = 'https://fixture-tunnel.trycloudflare.com';
  const calls = [];
  // Nothing leaves this PC: every address is recorded, then served by the loopback relay.
  const connect = (base, ...rest) => { calls.push([base, rest[0]]); return connectRelay(local, ...rest); };
  const make = (device, endpoint, advertise) => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const routes = createRemoteRoutes(same);
    const record = { workspace: device };
    routes.enable(record);
    const service = createRemoteService({
      store: storeRemoteAccounts(dir, safe, same), routes, endpoint, publicEndpoint: advertise, device, connect,
      onState() {}, snapshot: () => ({}), action() {}, onEvent() {},
    });
    return { service, record };
  };
  const H = make('host', hostEndpoint, publicEndpoint), C = make('client', 'http://127.0.0.1:9');
  try {
    const account = await H.service.createAccount(H.record, { name: 'workspace', password: 'fixture password' });
    const { code } = await H.service.share(H.record, account.id);
    assert.match(code, /^WR2\./);
    assert.equal(parseCode(code).endpoint, tunnel);
    assert.deepEqual(calls, [[registers, '/register']]);
    const result = await C.service.login(C.record, { code, account: 'workspace', password: 'fixture password' });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[1], [tunnel, '/join']);
    assert.equal(calls.length, 2);
  } finally {
    await Promise.all([H.service.shutdown(), C.service.shutdown()]);
    await relay.close();
    if (realpathSync(root) !== root || !path.basename(root).startsWith('work-remote-service-')) throw new Error('Fixture path changed');
    rmSync(root, { recursive: true, force: true });
  }
});

test('the host refuses throttled password attempts before scrypt, and a relay join limit reads as wait', { timeout: 20000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000, limits: { joinsPerSource: 7 } });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const endpoint = 'http://127.0.0.1:' + relay.server.address().port;
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-remote-service-'));
  const same = (a, b) => !!a && a === b;
  const safe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const clock = { t: 0 };
  let hashes = 0;
  const make = (device, extra = {}) => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const routes = createRemoteRoutes(same);
    const record = { workspace: device };
    routes.enable(record);
    const store = storeRemoteAccounts(dir, safe, same);
    const counted = { ...store, matches: (...args) => { hashes++; return store.matches(...args); } };
    const service = createRemoteService({
      store: counted, routes, endpoint, device, onState() {}, snapshot: () => ({}), action() {}, onEvent() {}, ...extra,
    });
    return { service, record };
  };
  const H = make('host', { attempts: createAttemptThrottle({ free: 2, base: 1000, now: () => clock.t }) });
  const C = make('client');
  try {
    const password = 'fixture password';
    const account = await H.service.createAccount(H.record, { name: 'workspace', password });
    const { code } = await H.service.share(H.record, account.id);
    const wrong = { code, account: 'workspace', password: 'wrong password' };
    assert.deepEqual(await C.service.login(C.record, wrong), { ok: false, error: 'password' });
    assert.deepEqual(await C.service.login(C.record, wrong), { ok: false, error: 'password' });
    assert.equal(hashes, 2);
    // In backoff, even the right password is refused, and no hash runs.
    assert.deepEqual(await C.service.login(C.record, { ...wrong, password }), { ok: false, error: 'wait' });
    assert.equal(hashes, 2);
    // Unknown account ids have their own bucket, so they don't lock the real account or reveal it.
    const unknown = code.replace(account.id, 'u'.repeat(16));
    assert.deepEqual(await C.service.login(C.record, { ...wrong, code: unknown }), { ok: false, error: 'password' });
    assert.equal(hashes, 3);
    clock.t += 1000;
    assert.equal((await C.service.login(C.record, { ...wrong, password })).ok, true);
    assert.equal(hashes, 4);
    C.service.disconnect(C.record);
    // The relay allows this source 7 joins; the success above was the 5th.
    for (let i = 0; i < 2; i++) assert.deepEqual(await C.service.login(C.record, wrong), { ok: false, error: 'password' });
    clock.t += 3600000; // the host's backoff is over, so the next refusal can only be the relay's
    assert.deepEqual(await C.service.login(C.record, wrong), { ok: false, error: 'wait' });
    assert.equal(hashes, 6);
  } finally {
    await Promise.all([H.service.shutdown(), C.service.shutdown()]);
    await relay.close();
    if (realpathSync(root) !== root || !path.basename(root).startsWith('work-remote-service-')) throw new Error('Fixture path changed');
    rmSync(root, { recursive: true, force: true });
  }
});

test('live host gates credentials, accepts one controller, and reconnects with a fresh snapshot', { timeout: 15000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const endpoint = 'http://127.0.0.1:' + relay.server.address().port;
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-remote-service-'));
  const same = (a, b) => !!a && a === b;
  // The Electron integration must separately verify safeStorage; this stub only exercises the protocol.
  const safe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const make = device => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const routes = createRemoteRoutes(same);
    const record = { workspace: device, draft: '', writes: 0 };
    const events = [];
    const service = createRemoteService({
      store: storeRemoteAccounts(dir, safe, same), routes, endpoint, device, onState() {},
      snapshot: r => ({ draft: r.draft }),
      action: (r, name, args, valid) => {
        if (name === 'edit' && valid()) r.draft = args[0];
        if (name === 'save' && valid()) return ++r.writes;
      },
      onEvent: (_r, event) => events.push(event),
    });
    return { service, record, routes, events };
  };
  const H = make('host'), C = make('client'), D = make('second');
  try {
    const h = H.record, c = C.record, d = D.record;
    const password = 'fixture password';
    await assert.rejects(H.service.createAccount(h, { name: 'workspace', password }), /work-remote/);
    for (const side of [H, C, D]) side.routes.enable(side.record);
    const first = await H.service.createAccount(h, { name: 'workspace', password });
    const { code } = await H.service.share(h, first.id);
    const login = { code, account: 'workspace', password };
    assert.deepEqual(await C.service.login(c, { ...login, password: 'wrong password' }), { ok: false, error: 'password' });
    H.service.stopSharing(first.id);
    assert.deepEqual(await C.service.login(c, login), { ok: false, error: 'not-shared' });

    await H.service.share(h, first.id);
    h.draft = 'before takeover';
    assert.deepEqual(await C.service.login(c, login), { ok: true, host: 'host', folder: 'host', account: 'workspace' });
    assert.deepEqual(C.events.at(-1), { type: 'snapshot', value: { draft: 'before takeover' } });
    assert.equal(H.service.state(h).mode, 'controlled');
    assert.deepEqual(await D.service.login(d, login), { ok: false, error: 'in-use' });
    await C.service.call(c, 'edit', 'last draft');
    assert.equal(h.draft, 'last draft');
    assert.equal(await C.service.call(c, 'save'), 1);
    // 3.2: each side tells the other what it takes; pointers go both ways, the newest kept while one waits.
    assert.equal(H.service.supports(h, 'pointer') && C.service.supports(c, 'talk-files'), true);
    assert.equal(H.service.supports(h, 'something-new'), false);
    for (let i = 1; i <= 5; i++) C.service.pointer(c, { key: 'titlebar', fx: i / 10, fy: 0.5 });
    H.service.pointer(h, { key: 'window', fx: 0.25, fy: 0.75 });
    for (let i = 0; i < 100 && !(H.events.some(e => e.type === 'pointer' && e.value.fx === 0.5) && C.events.some(e => e.type === 'pointer')); i++) await delay(20);
    const seen = H.events.filter(e => e.type === 'pointer').map(e => e.value.fx);
    assert.equal(seen.at(-1), 0.5, 'The host did not get the newest pointer: ' + seen);
    assert.ok(seen.length < 5, 'Every pointer went, none replaced: ' + seen);
    assert.deepEqual(C.events.find(e => e.type === 'pointer'), { type: 'pointer', value: { key: 'window', fx: 0.25, fy: 0.75 } });
    // A pointer never breaks the session.
    await C.service.call(c, 'edit', 'last draft');
    assert.equal(H.service.state(h).mode, 'controlled');

    const waitModes = async (host, client) => {
      for (let i = 0; i < 100; i++) {
        if (H.service.state(h).mode === host && C.service.state(c).mode === client) return;
        await delay(20);
      }
      assert.fail('Mode did not return: ' + JSON.stringify([H.service.state(h), C.service.state(c)]));
    };
    const { id: entryId } = C.service.history()[0];
    relay.dropClients();
    await waitModes('shared', 'local');
    assert.equal((await C.service.login(c, { entryId })).ok, true);
    assert.deepEqual(C.events.at(-1), { type: 'snapshot', value: { draft: 'last draft' } });
    assert.equal(h.writes, 1);

    H.routes.setWorkspace(h, 'other');
    await waitModes('local', 'local');
    assert.deepEqual(await C.service.login(c, { entryId }), { ok: false, error: 'not-shared' });
    h.workspace = 'host';
    await H.service.share(h, first.id);
    assert.equal((await C.service.login(c, { entryId })).ok, true);
    H.service.deleteAccount(first.id);
    await waitModes('local', 'local');
    assert.deepEqual(await C.service.login(c, { entryId }), { ok: false, error: 'deleted' });
    assert.deepEqual(await C.service.login(c, login), { ok: false, error: 'password' });
  } finally {
    await Promise.all([H.service.shutdown(), C.service.shutdown(), D.service.shutdown()]);
    await relay.close();
    if (realpathSync(root) !== root || !path.basename(root).startsWith('work-remote-service-')) throw new Error('Fixture path changed');
    rmSync(root, { recursive: true, force: true });
  }
});

// Her ask (2026-12-11): an answer over 15 s late doesn't end the session; the PC in control asks to stop or
// wait, and waiting, checks every few minutes (here 0.2 s and 0.4 s): something heard, it waits on; nothing, it asks again.
test('a late answer asks to stop or wait, and waiting, asks again only when nothing was heard', { timeout: 20000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const endpoint = 'http://127.0.0.1:' + relay.server.address().port;
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-remote-service-'));
  const same = (a, b) => !!a && a === b;
  const safe = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const states = [];
  const make = (device, extra = {}) => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const routes = createRemoteRoutes(same);
    const record = { workspace: device };
    const service = createRemoteService({
      store: storeRemoteAccounts(dir, safe, same), routes, endpoint, device, snapshot: () => ({}),
      onState: (_r, state) => { if (device === 'client') states.push(state); },
      action: (_r, name, args) => (name === 'slow' ? delay(args[0]).then(() => 'done') : 'quick'),
      onEvent() {}, ...extra,
    });
    routes.enable(record);
    return { service, record };
  };
  const H = make('host'), C = make('client', { answerWait: 200, recheckWait: 400 });
  const h = H.record, c = C.record;
  const until = async (what, ok) => {
    for (let i = 0; i < 200; i++) { if (ok()) return; await delay(10); }
    assert.fail(what + ': ' + JSON.stringify(C.service.state(c)));
  };
  try {
    const account = await H.service.createAccount(h, { name: 'workspace', password: 'fixture password' });
    const { code } = await H.service.share(h, account.id);
    assert.equal((await C.service.login(c, { code, account: 'workspace', password: 'fixture password' })).ok, true);
    assert.equal(C.service.state(c).stalled, null);

    // Late: asked, not dropped. She waits; the answer comes; the question goes and the session stays.
    const slow = C.service.call(c, 'slow', 700);
    await until('not asked', () => C.service.state(c).stalled?.asking === true);
    assert.deepEqual(C.service.state(c).stalled, { asking: true, after: 0.2, recheck: 0 });
    assert.equal(C.service.state(c).mode, 'remote');
    assert.equal(C.service.keepWaiting(c).stalled.asking, false);
    assert.equal(await slow, 'done');
    assert.equal(C.service.state(c).stalled, null);
    assert.equal(states.at(-1).stalled, null, 'The window was not told the answer came');
    assert.equal(await C.service.call(c, 'quick'), 'quick');

    // Late, and the host says nothing more: after the check it asks again. Stop ends the session.
    const silent = C.service.call(c, 'slow', 5000);
    await until('not asked', () => C.service.state(c).stalled?.asking === true);
    C.service.keepWaiting(c);
    assert.equal(C.service.state(c).stalled.asking, false);
    // While the host still sends (its terminals, say), the line is alive: two checks pass without asking.
    for (let i = 0; i < 9; i++) { H.service.event(h, { channel: 'tick', args: [i] }); await delay(100); }
    assert.equal(C.service.state(c).stalled.asking, false, 'Asked again though the host was heard');
    await until('not asked again', () => C.service.state(c).stalled?.asking === true);
    C.service.disconnect(c);
    await assert.rejects(silent, /disconnected/);
    assert.equal(C.service.state(c).mode, 'local');
    assert.equal(C.service.state(c).stalled, null);
  } finally {
    await Promise.all([H.service.shutdown(), C.service.shutdown()]);
    await relay.close();
    if (realpathSync(root) !== root || !path.basename(root).startsWith('work-remote-service-')) throw new Error('Fixture path changed');
    rmSync(root, { recursive: true, force: true });
  }
});
