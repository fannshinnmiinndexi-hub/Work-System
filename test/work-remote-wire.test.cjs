
'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const { createRelay } = require('../scripts/work-remote-relay.cjs');
const { hostId, codeFor, parseCode, clientHello, hostHello, registrationProof } = require('../work/electron/remote-wire.cjs');
const { relayUrl, connectRelay } = require('../work/electron/remote-transport.cjs');

test('the client checks host identity and handshake freshness before encrypting credentials', () => {
  const host = generateKeyPairSync('ed25519').privateKey;
  const other = generateKeyPairSync('ed25519').privateKey;
  const route = hostId(host);
  const account = 'abcdefghijk12345';
  assert.deepEqual(parseCode(codeFor(route, account)), { route, account });
  const client = clientHello(route);
  assert.throws(() => client.accept(hostHello(other, client.greeting).reply), /identity/);
  const { reply, channel } = hostHello(host, client.greeting);
  assert.throws(() => clientHello(route).accept(reply), /signature/);
  const peer = client.accept(reply);
  const secret = { password: 'test password' };
  const frame = peer.seal(secret);
  assert(!frame.includes(secret.password));
  assert.throws(() => channel.open((frame[0] === 'a' ? 'b' : 'a') + frame.slice(1)));
  assert.deepEqual(channel.open(frame), secret);
  assert.throws(() => channel.open(frame));
  assert.throws(() => peer.open(frame)); // directional keys
  assert.deepEqual(peer.open(channel.seal({ ok: true })), { ok: true });
  assert.throws(() => relayUrl('http://192.0.2.1'), /HTTPS/);
});

test('WR2 codes name only a single trycloudflare.com label and fit the 112-character field', () => {
  const route = hostId(generateKeyPairSync('ed25519').privateKey);
  const account = 'abcdefghijk12345';
  const tunnel = label => 'https://' + label + '.trycloudflare.com';
  assert.equal(codeFor(route, account), ['WR1', route, account].join('.'));
  assert.equal(codeFor(route, account, 'http://127.0.0.1:8854'), ['WR1', route, account].join('.'));
  for (const label of ['a', 'quick-tunnel-42', 'x'.repeat(63)]) {
    const code = codeFor(route, account, tunnel(label));
    assert.equal(code, ['WR2', route, account, label].join('.'));
    assert.deepEqual(parseCode(code), { route, account, endpoint: tunnel(label) });
    if (code.length <= 109) assert.deepEqual(parseCode('  ' + code + '\n'), parseCode(code));
  }
  const longest = codeFor(route, account, tunnel('x'.repeat(63)));
  assert.equal(longest.length, 112);
  assert.equal(parseCode(longest + ' '), null); // length is checked before trimming, as in the form

  // A host on any other address gets a WR1 code; it never puts that address in the code.
  for (const base of ['https://relay.example.com', 'http://a.trycloudflare.com', 'https://a.trycloudflare.com:8443',
    'https://a.trycloudflare.com/x', 'https://a.b.trycloudflare.com', 'https://A.trycloudflare.com', 'https://trycloudflare.com',
    'https://a.trycloudflare.com.example.com', 'https://' + 'x'.repeat(64) + '.trycloudflare.com']) {
    assert.equal(codeFor(route, account, base), ['WR1', route, account].join('.'), base);
  }
  // Codes a client must refuse rather than contact.
  for (const label of ['', 'A', '-a', 'a-', 'a_b', 'a.b', 'x'.repeat(64), 'a.trycloudflare.com', 'a:80', 'a/b', 'a@b', '%61']) {
    assert.equal(parseCode(['WR2', route, account, label].join('.')), null, label);
  }
  for (const code of [['WR1', route, account, 'a'], ['WR2', route, account], ['WR3', route, account, 'a'],
    ['WR2', route.slice(1), account, 'a'], ['WR2', route, account + 'x', 'a'], ['WR2', route, account, 'a', 'b']]) {
    assert.equal(parseCode(code.join('.')), null, code.join('.'));
  }
  assert.equal(parseCode(null), null);
});

test('local relay pairs two outbound peers and removes a terminated client', { timeout: 15000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const url = 'http://127.0.0.1:' + relay.server.address().port;
  const identity = generateKeyPairSync('ed25519').privateKey;
  const route = hostId(identity);
  const host = await connectRelay(url, '/register', route, undefined, nonce => registrationProof(identity, route, nonce));
  let client;
  try {
    let sawLeave;
    const left = new Promise(resolve => { sawLeave = resolve; });
    let secure;
    const hostPoll = host.poll(async message => {
      if (message.type === 'leave') return sawLeave();
      if (message.type !== 'frame') return;
      if (!secure) {
        const { reply, channel } = hostHello(identity, JSON.parse(message.frame));
        secure = channel;
        await host.send(JSON.stringify(reply), message.peer);
      } else {
        assert.deepEqual(secure.open(message.frame), { type: 'probe' });
        await host.send(secure.seal({ type: 'result' }), message.peer);
      }
    });
    hostPoll.catch(() => {});
    client = await connectRelay(url, '/join', route);
    const hello = clientHello(route);
    await client.send(JSON.stringify(hello.greeting));
    let peer;
    const clientPoll = client.poll(async ({ frame }) => {
      if (!peer) {
        peer = hello.accept(JSON.parse(frame));
        await client.send(peer.seal({ type: 'probe' }));
      } else {
        assert.deepEqual(peer.open(frame), { type: 'result' });
        await client.close();
      }
    });
    await Promise.race([clientPoll, hostPoll]);
    await Promise.race([left, hostPoll]);
  } finally {
    await client?.close();
    await host.close();
    await relay.close();
  }
});
