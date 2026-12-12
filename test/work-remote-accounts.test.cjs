
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const test = require('node:test');
const { storeRemoteAccounts } = require('../work/electron/remote-accounts.cjs');
const { createRemoteRoutes } = require('../work/electron/remote-routing.cjs');

const same = (a, b) => !!a && a === b;

test('account existence does not share a window, and changing folders revokes a route', () => {
  const routes = createRemoteRoutes(same);
  const record = { workspace: 'one' };
  const account = { id: 'abc', folder: 'one' };
  const events = [];
  assert.throws(() => routes.share(record, account), /work-remote/);
  routes.enable(record);
  routes.share(record, account, reason => events.push(reason));
  routes.setWorkspace(record, 'one');
  assert.equal(routes.get(account.id).record, record);
  routes.setWorkspace(record, 'two');
  assert.equal(routes.get(account.id), undefined);
  assert.deepEqual(events, ['not-shared']);
  assert.throws(() => routes.share(record, account), /work-remote/);
});

test('connection settings have safe defaults, reject bad values, and persist', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-store-'));
  const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  try {
    let store = storeRemoteAccounts(dir, storage, same);
    assert.deepEqual(store.settings(), { connection: 'direct', relay: '', stun: ['stun.chat.bilibili.com:3478', 'stun.hitv.com:3478'],
      nodes: ['tcp://easytier.weiai.org.cn:11010', 'tcp://183.230.36.171:11010'], downloads: '' });
    store.settings().stun.push('mutated');
    assert.equal(store.settings().stun.length, 2, 'callers get a copy');
    for (const bad of [{ connection: 'p2p' }, { relay: 'http://relay.example.com' }, { relay: 'ftp://x' }, { relay: 'https://u:p@x.example' },
      { stun: 'a b c d e' }, { stun: 'bad_host:1' }, { stun: 'host:99999' }, { stun: '-x.example' },
      { downloads: 'relative\\folder' }, { downloads: 'C:\\' + 'x'.repeat(1100) }]) {
      assert.throws(() => store.saveSettings(bad), Error, JSON.stringify(bad));
    }
    assert.deepEqual(store.settings().connection, 'direct', 'a rejected save changes nothing');
    store.saveSettings({ connection: 'relay', relay: ' https://relay.example.com/ ', stun: 'stun.example.com, stun2.example.com:5349',
      downloads: ' D:\\From the host ' });
    store = storeRemoteAccounts(dir, storage, same);
    const nodes = ['tcp://easytier.weiai.org.cn:11010', 'tcp://183.230.36.171:11010'];
    assert.deepEqual(store.settings(), { connection: 'relay', relay: 'https://relay.example.com', stun: ['stun.example.com', 'stun2.example.com:5349'], nodes,
      downloads: 'D:\\From the host' });
    // A save from the connection settings screen leaves the download folder as it was.
    store.saveSettings({ relay: '', stun: [] });
    assert.equal(store.settings().downloads, 'D:\\From the host');
    store.saveSettings({ downloads: '' });
    assert.deepEqual(store.settings(), { connection: 'relay', relay: '', stun: [], nodes, downloads: '' });
  } finally {
    if (fs.realpathSync(dir) !== dir || !path.basename(dir).startsWith('work-remote-store-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a history entry is replaced, not duplicated, when only the tunnel label changes', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-store-'));
  const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  try {
    const store = storeRemoteAccounts(dir, storage, same);
    const route = 'R'.repeat(27), account = 'a'.repeat(16), other = 'b'.repeat(16);
    const entry = (code, password) => ({ code, host: 'host', folder: 'one', account: 'A', password });
    store.remember(entry(['WR2', route, account, 'first-tunnel'].join('.'), 'first password'));
    const [first] = store.history();
    store.remember(entry(['WR2', route, account, 'second-tunnel'].join('.'), 'second password'));
    assert.equal(store.history().length, 1);
    assert.equal(store.history()[0].id, first.id);
    const saved = store.credentials(first.id);
    assert.equal(saved.code, ['WR2', route, account, 'second-tunnel'].join('.'));
    assert.equal(saved.password, 'second password');
    store.remember(entry(['WR1', route, account].join('.'), 'third password'));
    assert.equal(store.history().length, 1); // moving from a tunnel to a configured relay is the same host
    store.remember(entry(['WR2', route, other, 'second-tunnel'].join('.'), 'other password'));
    assert.equal(store.history().length, 2); // another account on the same host is its own entry
  } finally {
    if (fs.realpathSync(dir) !== dir || !path.basename(dir).startsWith('work-remote-store-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('host only persists a salted hash; client history returns metadata and saves only an encrypted password', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-store-'));
  // This deliberately isn't a substitute for an Electron safeStorage integration test.
  const key = crypto.randomBytes(32);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    },
  };
  try {
    let store = storeRemoteAccounts(dir, storage, same);
    const password = 'fixture password';
    const a = await store.create('one', 'A', password);
    assert.equal(await store.matches(a, 'A', password), true);
    assert.equal(await store.matches(a, 'A', 'bad password'), false);
    assert.equal(await store.matches(undefined, 'A', password), false);
    assert.equal(await store.matches(a, 'B', password), false);
    await assert.rejects(store.create('one', 'A', password), /already/);
    const identity = key => crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
    const publicKey = identity(store.identity());
    store.remember({ code: 'code', host: 'test', folder: 'one', account: 'A', password });
    const raw = fs.readFileSync(path.join(dir, 'remote.json'), 'utf8');
    assert(!raw.includes(password) && !raw.includes('PRIVATE KEY'));
    store = storeRemoteAccounts(dir, storage, same);
    assert.deepEqual(identity(store.identity()), publicKey);
    assert.deepEqual(Object.keys(store.accounts()[0]), ['id', 'folder', 'name', 'created']);
    // Share at sign-in: off until she turns it on, kept on disk, and off again without a trace.
    const sharedId = store.accounts()[0].id;
    assert.equal(store.signIn(sharedId), false);
    store.setSignIn(sharedId, true);
    assert.equal(store.signIn(sharedId), true);
    assert.equal(storeRemoteAccounts(dir, storage, same).signIn(sharedId), true, 'Not kept on disk.');
    store.setSignIn(sharedId, false);
    assert.equal(store.signIn(sharedId), false);
    assert.throws(() => store.setSignIn('missing', true), /no longer exists/);
    const [entry] = store.history();
    assert.deepEqual(Object.keys(entry), ['id', 'host', 'folder', 'account', 'lastUsed']);
    assert.equal(store.credentials(entry.id).password, password);
    await store.changePassword(a.id, 'new fixture password');
    assert.equal(await store.matches(store.get(a.id), 'A', password), false);
    store.deleteAccount(a.id);
    store.forget(entry.id);
    assert.deepEqual(store.accounts(), []);
    assert.deepEqual(store.history(), []);
  } finally {
    if (fs.realpathSync(dir) !== dir || !path.basename(dir).startsWith('work-remote-store-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
