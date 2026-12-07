
'use strict';

// The Work network (work/electron/remote-network.cjs). The first tests use a stand-in for EasyTier;
// the last runs the real one (fetched by scripts/easytier-bundle.cjs, skipped until it has been),
// with both PCs on this PC's 127.0.0.1 and no shared nodes, STUN or hole punching: nothing leaves this PC.
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { mkdtempSync, mkdirSync, rmSync, realpathSync, readFileSync } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const {
  createWorkNetwork, easytierArgs, networkCode, parseNetworkCode, newHome, newMember, HOME, NETWORK_ERROR,
} = require('../work/electron/remote-network.cjs');
const { storeRemoteAccounts } = require('../work/electron/remote-accounts.cjs');
const { createRemoteRoutes } = require('../work/electron/remote-routing.cjs');
const { createRemoteService } = require('../work/electron/remote-service.cjs');
const bundle = require('../scripts/easytier-bundle.cjs');

const same = (a, b) => !!a && a === b;
// Marks what it encrypts, so a test can tell a stored secret from a plain one.
const safe = {
  isEncryptionAvailable: () => true,
  encryptString: s => Buffer.from('sealed:' + Buffer.from(s).toString('base64')),
  decryptString: b => Buffer.from(b.toString().replace(/^sealed:/, ''), 'base64').toString(),
};
const tempRoot = t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'work-network-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error(what); await delay(20); }
}
// A stand-in for easytier-core.exe: records each start and can be made to stop.
function fakeSpawn() {
  const children = [];
  const spawn = (binary, args, options) => {
    const child = Object.assign(new EventEmitter(), { args, env: options.env, pid: 0, exitCode: null, killed: false });
    child.kill = () => { child.killed = true; child.exitCode = 1; setImmediate(() => child.emit('exit', 1)); return true; };
    child.crash = () => { child.exitCode = 3; child.emit('exit', 3); };
    children.push(child);
    return child;
  };
  return { spawn, children };
}
const memoryStore = (network, nodes = []) => ({ network: () => network && { ...network }, settings: () => ({ nodes: [...nodes] }), set(n) { network = n; }, nodes(list) { nodes = list; } });

test('pair codes round-trip, and anything else is refused', () => {
  const home = newHome();
  const parsed = parseNetworkCode(' ' + networkCode(home) + ' ');
  assert.deepEqual(parsed, { name: home.name, secret: home.secret, port: home.port });
  const member = newMember(parsed);
  assert.equal(member.role, 'member');
  assert.match(member.address, /^10\.147\.([1-9]\d?|1\d\d|2[0-4]\d|25[0-4])\.([1-9]\d?|1\d\d|2[0-4]\d|25[0-4])$/);
  assert.notEqual(member.address, HOME);
  for (const bad of ['', 'WN1', networkCode(home) + '.1', networkCode({ ...home, port: 80 }), networkCode({ ...home, name: 'ABCDEFGHIJ' }),
    networkCode({ ...home, secret: home.secret.slice(1) }), 'WR1.' + 'a'.repeat(27) + '.b', 'WN2' + networkCode(home).slice(3)]) {
    assert.equal(parseNetworkCode(bad), null, bad);
  }
});

test("EasyTier's command line keeps the secret off it and admits only the relay, and only on the home PC", () => {
  const home = { ...newHome(), port: 31234 };
  const common = { listeners: ['tcp://0.0.0.0:0', 'udp://0.0.0.0:0'], rpc: 40000 };
  const h = easytierArgs(home, { ...common, nodes: ['tcp://node.example:11010'] });
  const m = easytierArgs(newMember({ name: home.name, secret: home.secret, port: home.port }), { ...common, nodes: ['tcp://node.example:11010'], forward: 41000 });
  const value = (args, flag) => args[args.indexOf(flag) + 1];
  for (const args of [h, m]) {
    assert.ok(!args.some(a => a.includes(home.secret)), 'the secret is on the command line');
    assert.ok(args.includes('--no-tun'));
    assert.equal(value(args, '--network-name'), 'work-' + home.name);
    assert.equal(value(args, '--udp-whitelist'), '0');
    assert.equal(value(args, '--relay-network-whitelist'), 'work-' + home.name);
    assert.equal(value(args, '--rpc-portal'), '127.0.0.1:40000');
    assert.equal(value(args, '--rpc-portal-whitelist'), '127.0.0.1/32');
    assert.equal(value(args, '--peers'), 'tcp://node.example:11010');
    assert.ok(!args.includes('--bind-device'));
  }
  assert.equal(value(h, '--tcp-whitelist'), '31234');
  assert.equal(value(h, '--ipv4'), HOME + '/16');
  assert.ok(!h.includes('--port-forward'));
  assert.equal(value(m, '--tcp-whitelist'), '0');
  assert.equal(value(m, '--port-forward'), `tcp://127.0.0.1:41000/${HOME}:31234`);
  assert.deepEqual(easytierArgs(home, { ...common, nodes: ['tcp://127.0.0.1:5000'] }).slice(-4), ['--bind-device', 'false', '--peers', 'tcp://127.0.0.1:5000']);
});

test('the home PC runs the relay and EasyTier; a crash or new nodes restart EasyTier alone', { timeout: 15000 }, async t => {
  const network = { ...newHome(), port: await freePort() };
  const store = memoryStore(network, ['tcp://a.example:11010']);
  const { spawn, children } = fakeSpawn();
  const work = createWorkNetwork({ store, binary: process.execPath, spawn, restartDelay: 10 });
  t.after(() => work.stop());
  const url = await work.endpoint();
  assert.equal(url, 'http://127.0.0.1:' + network.port);
  assert.equal(children.length, 1);
  assert.equal(children[0].env.ET_NETWORK_SECRET, network.secret);
  const challenge = async () => (await fetch(url + '/challenge', { method: 'POST' })).status;
  assert.equal(await challenge(), 200);
  assert.deepEqual(work.status(), { role: 'home', name: network.name, code: networkCode(network), running: true, reached: null, error: null });

  children[0].crash();
  assert.match(work.status().error, /EasyTier stopped \(exit code 3\)/);
  await until(() => children.length === 2 && work.status().running, 'EasyTier was not started again after it stopped.');
  assert.equal(await challenge(), 200);

  store.nodes(['tcp://b.example:11010']);
  assert.equal(await work.endpoint(), url);
  assert.equal(children.length, 3);
  assert.ok(children[1].killed);
  assert.ok(children[2].args.includes('tcp://b.example:11010'));
  assert.equal(await challenge(), 200, 'new nodes restarted the relay');

  await work.stop();
  assert.ok(children[2].killed);
  await assert.rejects(fetch(url + '/challenge', { method: 'POST' }));
  assert.equal(work.status().running, false);
});

test('a member that cannot reach the home PC gets a network error, and Work Remote says so at sign-in', { timeout: 15000 }, async t => {
  const network = newMember({ name: 'abcdef0123', secret: 'x'.repeat(24), port: await freePort() });
  const store = memoryStore(network);
  const { spawn, children } = fakeSpawn();
  const work = createWorkNetwork({ store, binary: process.execPath, spawn, readyWait: 300 });
  t.after(() => work.stop());
  await assert.rejects(work.endpoint(), error => error.network === true && error.message === NETWORK_ERROR);
  assert.equal(children.length, 1);
  assert.match(children[0].args.join(' '), new RegExp(`--port-forward tcp://127\\.0\\.0\\.1:\\d+/${HOME.replace(/\./g, '\\.')}:${network.port}`));
  assert.equal(work.status().reached, false);

  const root = tempRoot(t);
  const accounts = storeRemoteAccounts(root, safe, same);
  accounts.setNetwork(network);
  const routes = createRemoteRoutes(same);
  const record = { workspace: 'client' };
  routes.enable(record);
  const service = createRemoteService({
    store: accounts, routes, network: work, onState() {}, onEvent() {}, snapshot: () => ({}), action: () => null,
  });
  t.after(() => service.shutdown());
  const code = 'WR1.' + 'A'.repeat(27) + '.' + 'B'.repeat(16);
  const saved = process.env.WORK_REMOTE_RELAY;
  delete process.env.WORK_REMOTE_RELAY;
  t.after(() => { if (saved !== undefined) process.env.WORK_REMOTE_RELAY = saved; });
  assert.deepEqual(await service.login(record, { code, account: 'a', password: 'fixture password' }), { ok: false, error: 'network' });
  assert.equal(service.state(record).mode, 'local');
});

test('the network is saved with its secret sealed, and shared nodes are checked', t => {
  const root = tempRoot(t);
  const accounts = storeRemoteAccounts(root, safe, same);
  assert.deepEqual(accounts.settings().nodes, ['tcp://easytier.weiai.org.cn:11010', 'tcp://183.230.36.171:11010']);
  const home = newHome();
  accounts.setNetwork(home);
  assert.ok(!readFileSync(path.join(root, 'remote.json'), 'utf8').includes(home.secret), 'the secret is stored in plain text');
  assert.deepEqual(storeRemoteAccounts(root, safe, same).network(), home);
  assert.deepEqual(accounts.saveSettings({ nodes: 'tcp://a.example:11010, udp://10.0.0.2:11010 wss://b.example' }).nodes,
    ['tcp://a.example:11010', 'udp://10.0.0.2:11010', 'wss://b.example']);
  for (const bad of ['http://a.example', 'tcp://a.example:0', 'tcp://a.example:70000', 'tcp://-bad:1', Array(9).fill('tcp://a.example:1').join(',')]) {
    assert.throws(() => accounts.saveSettings({ nodes: bad }), /shared nodes/, bad);
  }
  accounts.setNetwork(null);
  assert.equal(accounts.network(), null);
});

test('Work Remote makes, joins and leaves a network, one at a time', async t => {
  const root = tempRoot(t);
  const accounts = storeRemoteAccounts(root, safe, same);
  const calls = [];
  const network = { available: () => true, endpoint: async () => { calls.push('endpoint'); return null; }, stop: async () => { calls.push('stop'); },
    status: () => accounts.network() && { role: accounts.network().role, code: networkCode(accounts.network()) } };
  const service = createRemoteService({ store: accounts, routes: createRemoteRoutes(same), network, onState() {}, onEvent() {}, snapshot: () => ({}), action: () => null });
  const saved = process.env.WORK_REMOTE_RELAY;
  delete process.env.WORK_REMOTE_RELAY;
  t.after(() => { if (saved !== undefined) process.env.WORK_REMOTE_RELAY = saved; });
  assert.equal(service.settings().network, null);
  assert.equal(service.settings().networkAvailable, true);
  const made = service.createNetwork();
  assert.equal(made.network.role, 'home');
  assert.equal(made.relayInUse, 'the Work network');
  assert.throws(() => service.createNetwork(), /already in a Work network/);
  assert.throws(() => service.joinNetwork(made.network.code), /already in a Work network/);
  await service.leaveNetwork();
  assert.ok(calls.includes('stop'));
  assert.throws(() => service.joinNetwork('WN1.nonsense'), /pair code/);
  const joined = service.joinNetwork(made.network.code);
  assert.equal(joined.network.role, 'member');
  assert.equal(accounts.network().port, parseNetworkCode(made.network.code).port);
  const missing = createRemoteService({ store: accounts, routes: createRemoteRoutes(same), network: { ...network, available: () => false },
    onState() {}, onEvent() {}, snapshot: () => ({}), action: () => null });
  await missing.leaveNetwork();
  assert.throws(() => missing.createNetwork(), /isn’t available/);
});

test('two PCs sign in to Work Remote through a real EasyTier network, which reaches nothing else', {
  timeout: 90000, skip: !bundle.complete() && 'EasyTier is not fetched yet: run node scripts/easytier-bundle.cjs',
}, async t => {
  const root = tempRoot(t);
  const saved = process.env.WORK_REMOTE_RELAY;
  delete process.env.WORK_REMOTE_RELAY;
  t.after(() => { if (saved !== undefined) process.env.WORK_REMOTE_RELAY = saved; });
  // Loopback-only services that the network must not reach: on the home PC, and on the member.
  const hidden = http.createServer((req, res) => res.end('hidden')).listen(0, '127.0.0.1');
  await once(hidden, 'listening');
  t.after(() => hidden.close());
  const hiddenPort = hidden.address().port;
  // Everything stays on 127.0.0.1: the home PC listens there, the member dials it, and EasyTier
  // asks no STUN server and punches no holes.
  const quiet = ['--disable-udp-hole-punching', 'true', '--disable-tcp-hole-punching', 'true', '--disable-upnp', 'true', '--stun-servers'];
  const homeListen = await freePort();
  const probes = { home: await freePort(), member: await freePort() };
  const make = (device, nodes) => {
    const dir = path.join(root, device);
    mkdirSync(dir);
    const accounts = storeRemoteAccounts(dir, safe, same);
    accounts.saveSettings({ nodes });
    const routes = createRemoteRoutes(same);
    const record = { workspace: device, log: [] };
    routes.enable(record);
    const events = [];
    const pc = { accounts, record, events, extra: [] };
    pc.network = createWorkNetwork({
      store: accounts, binary: bundle.core, readyWait: 45000,
      listeners: device === 'home' ? [`tcp://127.0.0.1:${homeListen}`] : ['tcp://127.0.0.1:0'],
      extraArgs: () => [...pc.extra, ...quiet],
    });
    pc.service = createRemoteService({
      store: accounts, routes, network: pc.network, device,
      onState() {}, snapshot: r => ({ log: [...r.log] }), onEvent: (_r, e) => events.push(e),
      action: (r, name, args) => { if (name === 'append') r.log.push(args[0]); return r.log.length; },
    });
    t.after(() => pc.service.shutdown());
    return pc;
  };
  const home = make('home', []);
  const member = make('member', [`tcp://127.0.0.1:${homeListen}`]);
  const pairing = home.service.createNetwork().network.code;
  member.service.joinNetwork(pairing);
  // Each side also forwards a port to the other's hidden service: their whitelists must stop both.
  const memberAddress = member.accounts.network().address;
  home.extra.push('--port-forward', `tcp://127.0.0.1:${probes.home}/${memberAddress}:${hiddenPort}`);
  member.extra.push('--port-forward', `tcp://127.0.0.1:${probes.member}/${HOME}:${hiddenPort}`);
  // Making and joining started both ends already; sharing and signing in start them again with these.
  await Promise.all([home.network.stop(), member.network.stop()]);

  const account = await home.service.createAccount(home.record, { name: 'workspace', password: 'fixture password' });
  const { code } = await home.service.share(home.record, account.id);
  const login = await member.service.login(member.record, { code, account: 'workspace', password: 'fixture password' });
  assert.equal(login.ok, true, JSON.stringify(login));
  assert.equal(member.service.settings().network.reached, true);
  assert.equal(await member.service.call(member.record, 'append', 'through the Work network'), 1);
  assert.deepEqual(home.record.log, ['through the Work network']);
  home.service.event(home.record, { channel: 'pty:data', args: ['echo'] });
  await until(() => member.events.some(e => e.channel === 'pty:data'), 'A host event did not arrive through the network.');

  const blocked = async port => {
    try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(4000) }); return (await r.text()) !== 'hidden'; }
    catch { return true; }
  };
  assert.ok(await blocked(probes.member), "a member reached a loopback-only service on the home PC");
  assert.ok(await blocked(probes.home), "the home PC reached a loopback-only service on a member");
  assert.equal(await (await fetch(`http://127.0.0.1:${hiddenPort}/`)).text(), 'hidden', 'the hidden service is not running');
});
