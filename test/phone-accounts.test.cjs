'use strict';
// Work Chat Android's accounts, pair code and folder access (2.6.44): work/electron/phone-accounts.cjs,
// phone-pair.cjs, the account checks in phone-link.cjs and the sign-in in phone.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { createPhoneAccounts, allows, within } = require('../work/electron/phone-accounts.cjs');
const pair = require('../work/electron/phone-pair.cjs');
const { createPhoneLink } = require('../work/electron/phone-link.cjs');
const { createAttemptThrottle } = require('../work/electron/remote-throttle.cjs');
const phone = require('../work/electron/phone.cjs');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'phone-acc-'));

test('pair code: the seed, the certificate and the port, typed loosely', () => {
  const seed = pair.newSeed();
  const fp = Buffer.alloc(32, 7).toString('base64url');
  const code = pair.pairCode(seed, fp, 8872);
  assert.match(code, /^WC(-[0-9A-HJKMNP-TV-Z]{1,4})+$/);
  for (const typed of [code, code.toLowerCase(), code.replace(/-/g, ' '), ' ' + code.replace(/0/g, 'O') + ' ']) {
    const r = pair.parsePairCode(typed);
    assert.deepEqual(r && [r.seed, r.port], [seed, 8872], typed);
    assert.ok(fp.startsWith(r.fp));
  }
  assert.equal(pair.parsePairCode(code.slice(0, -2)), null, 'a code cut short');
  assert.equal(pair.parsePairCode('hello'), null);
  // The key and network the phone makes from it are the PC's (Pair.java does the same HMACs).
  const d = pair.derive(seed);
  assert.match(d.key, /^[0-9a-f]{32}$/);
  assert.match(d.network.name, /^wchat-[0-9a-f]{10}$/);
  assert.match(d.network.secret, /^[A-Za-z0-9_-]{24}$/);
  assert.deepEqual(pair.derive(seed), d);
  // A known vector, so Pair.java can be checked against it.
  assert.deepEqual(pair.derive('00112233445566778899').key, require('node:crypto').createHmac('sha256', Buffer.from('00112233445566778899', 'hex')).update('work-chat key').digest('hex').slice(0, 32));
});

test('folders an account may open: the ones picked and what is inside, any case', () => {
  const access = { full: false, folders: ['E:\\Work\\Notes'] };
  assert.ok(allows(access, 'E:\\Work\\Notes'));
  assert.ok(allows(access, 'e:\\work\\notes\\a\\b'));
  assert.ok(!allows(access, 'E:\\Work'));
  assert.ok(!allows(access, 'E:\\Work\\Notes2'));
  assert.ok(!allows(access, 'E:\\Work\\Notes\\..\\Secret'));
  assert.ok(!allows(access, 'relative'));
  assert.ok(allows({ full: true, folders: [] }, 'C:\\anything'));
  assert.ok(within('C:\\a', 'C:\\a\\'));
});

test('accounts: add, sign in, phones, access, sign out, a new password, delete', async () => {
  const dir = temp();
  const file = path.join(dir, 'accounts.json');
  const changed = [];
  try {
    const A = createPhoneAccounts({ file, onChange: (id, p) => changed.push([id, p]) });
    await assert.rejects(A.save({ name: 'x', password: 'short', access: 'full' }), /8 characters/);
    await assert.rejects(A.save({ name: '', password: 'longenough', access: 'full' }), /name/);
    await assert.rejects(A.save({ name: 'Mine', password: 'longenough', access: 'folders', folders: [] }), /at least one folder/);
    let list = await A.save({ name: 'Mine', password: 'longenough', access: 'full' });
    await assert.rejects(A.save({ name: 'mine', password: 'longenough2', access: 'full' }), /already/);
    list = await A.save({ name: 'Notes only', password: 'notespass', access: 'folders', folders: ['E:\\Notes', 'e:\\notes\\', 'relative'] });
    const notes = list.find((a) => a.name === 'Notes only');
    assert.deepEqual(notes.folders, [path.resolve('E:\\Notes')], 'kept once, absolute only');
    assert.ok(!fs.readFileSync(file, 'utf8').includes('notespass'), 'no password on disk');
    // Signing in.
    await assert.rejects(A.signIn('Mine', 'wrong-pass', 'P'), (e) => e.code === 'wrong');
    await assert.rejects(A.signIn('Nobody', 'longenough', 'P'), (e) => e.code === 'wrong');
    const s = await A.signIn('MINE', 'longenough', 'NTH-AN00');
    assert.equal(s.account.name, 'Mine');
    assert.deepEqual(s.account.access, { full: true, folders: [] });
    assert.ok(!fs.readFileSync(file, 'utf8').includes(s.token), 'only the token’s hash on disk');
    const who = A.check(s.token);
    assert.equal(who.name, 'Mine'); assert.equal(who.phone, 'NTH-AN00');
    assert.equal(A.check('x'.repeat(43)), null);
    // Kept across a restart.
    const B = createPhoneAccounts({ file });
    assert.equal(B.check(s.token).accountId, who.accountId);
    const n = await B.signIn('Notes only', 'notespass', 'Tablet');
    assert.deepEqual(B.check(n.token).access, { full: false, folders: [path.resolve('E:\\Notes')] });
    // The list shows phones, never a hash or a token.
    const shown = JSON.stringify(B.list(new Set([who.phoneId])));
    assert.ok(!shown.includes(s.token) && !/"hash"|"salt"|"token"/.test(shown));
    assert.equal(B.list(new Set([who.phoneId])).find((a) => a.name === 'Mine').phones[0].online, true);
    // Access changed: the account's phones are told (their lines end and come back with the new access).
    const C = createPhoneAccounts({ file, onChange: (id, p) => changed.push([id, p]) });
    await C.save({ id: who.accountId, access: 'folders', folders: ['D:\\Shared'] });
    assert.deepEqual(changed.at(-1), [who.accountId, undefined]);
    assert.deepEqual(C.check(s.token).access.folders, [path.resolve('D:\\Shared')], 'the token stays, the access follows');
    // One phone signed out.
    C.signOut(who.accountId, who.phoneId);
    assert.equal(C.check(s.token), null);
    assert.deepEqual(changed.at(-1), [who.accountId, who.phoneId]);
    // A new password signs its phones out.
    const again = await C.signIn('Notes only', 'notespass', 'Tablet 2');
    await C.save({ id: C.check(again.token).accountId, password: 'newpassword' });
    assert.equal(C.check(again.token), null);
    await assert.rejects(C.signIn('Notes only', 'notespass', 'P'), (e) => e.code === 'wrong');
    assert.ok(await C.signIn('Notes only', 'newpassword', 'P'));
    // Deleted.
    const id = C.list().find((a) => a.name === 'Notes only').id;
    C.remove(id);
    assert.deepEqual(changed.at(-1), [id, undefined]);
    await assert.rejects(C.signIn('Notes only', 'newpassword', 'P'), (e) => e.code === 'wrong');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('wrong passwords slow down, per account', async () => {
  const dir = temp();
  try {
    const A = createPhoneAccounts({ file: path.join(dir, 'a.json'), throttle: createAttemptThrottle({ free: 2, base: 60000 }) });
    await A.save({ name: 'Mine', password: 'longenough', access: 'full' });
    await assert.rejects(A.signIn('Mine', 'nope', 'P'), (e) => e.code === 'wrong');
    await assert.rejects(A.signIn('Mine', 'nope', 'P'), (e) => e.code === 'wrong');
    await assert.rejects(A.signIn('Mine', 'longenough', 'P'), (e) => e.code === 'wait' && e.wait > 0, 'even the right one waits');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a phone restricted to folders: its window, lists, picker, saved lists and conversations', async () => {
  const root = temp();
  const allowed = path.join(root, 'Allowed'), other = path.join(root, 'Other');
  fs.mkdirSync(path.join(allowed, 'sub'), { recursive: true });
  fs.mkdirSync(other);
  const record = { win: { isDestroyed: () => false }, workspace: allowed };
  const set = [];
  let store = { 'cw.chat.sideFolders': JSON.stringify([allowed, other]), 'cw.chat.folders': JSON.stringify([other, allowed]) };
  const asked = [];
  const access = { full: false, folders: [allowed] };
  const link = createPhoneLink({
    accounts: { check: (t) => (t === 'tok' ? { accountId: 'A', phoneId: 'P', name: 'Notes', access } : null) },
    units: () => [allowed, other],
    unit: async (folder, acc) => { asked.push([folder, acc]); return record; },
    run: async (r, ch, args) => (ch === 'claude-manager:launch' ? { id: 3 } : ['ran', ch, args]),
    view: async (r, method, ...args) => {
      if (method === 'state') return { chats: [], terms: [], store, looking: [] };
      if (method === 'getStore') return store[args[0]] ?? null;
      if (method === 'setStore') set.push(args);
      return true;
    },
    info: async () => ({ platform: 'win32' }),
    sizes: () => [], history: () => [], toWindow() {}, pcName: () => 'PC',
  });
  const events = [];
  let closed = 0;
  const s = await link.connect({ event: (ch, args) => events.push([ch, args]), close: () => closed++ }, { folder: other, token: 'tok' });
  assert.deepEqual(asked[0], [other, access], 'main picks a window it may open (phoneUnit)');
  assert.deepEqual(s.hello.info.phone.access, access);
  // Chat's saved lists come without the other folder.
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.sideFolders']), [allowed]);
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.folders']), [allowed]);
  // What it saves of them keeps the PC's others.
  await s.call('phone:store', ['cw.chat.sideFolders', JSON.stringify([path.join(allowed, 'sub'), allowed])]);
  assert.deepEqual(JSON.parse(set.at(-1)[1]), [path.join(allowed, 'sub'), allowed, other]);
  // Open folders: only its own; events too.
  assert.deepEqual(await s.call('app:units', []), [allowed]);
  link.event(record, 'app:units', [[allowed, other]]);
  assert.deepEqual(events.at(-1), ['app:units', [[allowed]]]);
  // Another folder's conversations, and one picked up there: refused.
  await assert.rejects(s.call('chat:list', ['', other]), /can’t open that folder/);
  assert.deepEqual(await s.call('chat:list', ['', path.join(allowed, 'sub')]), ['ran', 'chat:list', ['', path.join(allowed, 'sub')]]);
  await assert.rejects(s.call('claude-manager:launch', [{}, {}, { id: 'x', cwd: other }]), /can’t open that folder/);
  // The folder picker: its folders to start with, inside them only, no way above.
  const start = await s.call('phone:dirs', ['']);
  assert.deepEqual(start.dirs.map((d) => d.path), [allowed]);
  const inside = await s.call('phone:dirs', [allowed]);
  assert.deepEqual(inside.dirs.map((d) => d.name), ['sub']);
  assert.equal(inside.parent, '', 'not above its folder');
  assert.equal((await s.call('phone:dirs', [path.join(allowed, 'sub')])).parent, allowed);
  await assert.rejects(s.call('phone:dirs', [root]), /can’t open that folder/);
  await assert.rejects(s.call('phone:dirs', [other]), /can’t open that folder/);
  // Its account changed: its line ends.
  link.closeAccount('B');
  assert.equal(closed, 0);
  link.closeAccount('A', 'P');
  assert.equal(closed, 1);
  assert.equal(link.count(), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the PC’s sign-in over https: wrong, waiting, right', async () => {
  const signIns = [];
  const link = {
    connect: async () => ({ hello: {}, call: async () => null, close() {} }),
    async signIn(account, password, name) {
      signIns.push([account, name]);
      if (password === 'wait') throw Object.assign(new Error('Too many tries. Wait 9 s, then try again.'), { code: 'wait', wait: 9 });
      if (password !== 'right-pass') throw Object.assign(new Error('Wrong account or password.'), { code: 'wrong' });
      return { token: 't'.repeat(43), account: { name: account, access: { full: true, folders: [] } } };
    },
  };
  const st = await phone.start({ version: '1.0.0', link });
  const post = (body, pathPart = 'sign-in', method = 'POST') => new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: st.port, path: `/chat-android/${st.key}/${pathPart}`, method, rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    assert.equal((await post({ account: 'Mine', password: 'nope', phone: 'P' })).status, 401);
    const w = await post({ account: 'Mine', password: 'wait', phone: 'P' });
    assert.deepEqual([w.status, w.body.wait], [429, 9]);
    const ok = await post({ account: 'Mine', password: 'right-pass', phone: 'NTH-AN00' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.token.length, 43);
    assert.deepEqual(signIns.at(-1), ['Mine', 'NTH-AN00']);
    assert.equal((await post(undefined, 'sign-in', 'GET')).status, 405);
    // The hello over https tells the phone this PC's home addresses and port, for next time.
    const hello = await post(undefined, 'hello', 'GET');
    assert.equal(hello.body.signIn, true);
    assert.equal(hello.body.port, st.port);
    assert.ok(Array.isArray(hello.body.lan));
  } finally { phone.stop(); }
});

// 3.0: limits that hold. A phone restricted to a folder reaches nothing of another: not its
// conversations (by ID, in Chat's saved lists too), not the PC's panel terminals or a shell line into
// Claude Code, not a mode that doesn't ask, not what every folder shares, and not a junction out.
test('a restricted phone can’t reach past its folders: conversations, saved lists, terminals, settings, links', async () => {
  const root = fs.realpathSync(temp());
  const allowed = path.join(root, 'Allowed'), other = path.join(root, 'Other');
  fs.mkdirSync(allowed);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'secret.txt'), 'no');
  fs.writeFileSync(path.join(allowed, 'a.txt'), 'yes');
  const door = path.join(allowed, 'door');
  fs.symlinkSync(other, door, 'junction');
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', N = '33333333-3333-4333-8333-333333333333';
  const folders = { [A]: allowed, [B]: other };
  const record = { win: { isDestroyed: () => false }, workspace: allowed };
  let store = {
    'cw.chat.pinned': JSON.stringify([B, A]),
    'cw.chat.efforts': JSON.stringify({ [A]: 'high', [B]: 'low', [N]: 'max' }),
    'cw.chat.asides': JSON.stringify([{ id: N, parent: B, title: 'secret plan' }, { id: 'x', parent: A, title: 'mine' }]),
    'cw.chat.sideShut': JSON.stringify([other.toLowerCase(), allowed.toLowerCase()]),
    'cw.chat': JSON.stringify({ name: 'PC' }),
  };
  const ran = [];
  const link = createPhoneLink({
    accounts: { check: () => ({ accountId: 'A', phoneId: 'P', name: 'Notes', access: { full: false, folders: [allowed] } }) },
    units: () => [allowed], unit: async () => record,
    run: async (r, ch, args) => { ran.push([ch, args]); return ch === 'claude-manager:launch' ? { id: 9 } : 'ran'; },
    view: async (r, method, ...args) => {
      if (method === 'state') return { chats: [{ ptyId: 5 }], terms: [{ ptyId: 6 }], store, looking: [] };
      if (method === 'getStore') return store[args[0]] ?? null;
      if (method === 'setStore') store = { ...store, [args[0]]: args[1] };
      return true;
    },
    info: async () => ({ platform: 'win32', home: 'C:\\Users\\x', state: { chatAndroid: { tls: { key: 'PRIVATE KEY' } } } }),
    chatFolder: (id) => folders[id] ?? null,
    sizes: () => [], history: () => [[5, 'claude'], [6, 'shell']], toWindow() {}, pcName: () => 'PC',
  });
  const heard = [];
  const s = await link.connect({ event: (ch, args) => heard.push([ch, args]), close() {} }, { folder: allowed, token: 'tok' });
  assert.equal('state' in s.hello.info, false, 'nothing saved on the PC goes to a phone');
  assert.doesNotMatch(JSON.stringify(s.hello), /PRIVATE KEY/);

  // Chat's saved lists: its conversations (and one with no transcript yet), its folders.
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.pinned']), [A]);
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.efforts']), { [A]: 'high', [N]: 'max' });
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.asides']).map((r) => r.title), ['mine']);
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat.sideShut']), [allowed.toLowerCase()]);
  assert.deepEqual(JSON.parse(s.hello.store['cw.chat']), { name: 'PC' });
  // What it saves goes into the PC's, whose others stay where they were; it can't add another folder's.
  await s.call('phone:store', ['cw.chat.pinned', JSON.stringify([A, B])]);
  assert.deepEqual(JSON.parse(store['cw.chat.pinned']), [B, A]);
  await s.call('phone:store', ['cw.chat.efforts', JSON.stringify({ [A]: 'low' })]);
  assert.deepEqual(JSON.parse(store['cw.chat.efforts']), { [B]: 'low', [A]: 'low' });
  await s.call('phone:store', ['cw.chat.asides', null]);
  assert.deepEqual(JSON.parse(store['cw.chat.asides']).map((r) => r.title), ['secret plan']);

  // Conversations: read, resumed or forked only from its folders, started only in a mode that asks.
  await assert.rejects(s.call('chat:read', [B, 0, '']), /can’t open that folder/);
  assert.deepEqual(await s.call('chat:read', [N, 0, '']), { missing: true }, 'no transcript (a new one): missing, nothing read');
  assert.equal(await s.call('chat:read', [A, 0, '']), 'ran');
  await assert.rejects(s.call('claude-manager:launch', [{}, {}, { id: B, resume: true, cwd: allowed }]), /can’t open that folder/);
  await assert.rejects(s.call('claude-manager:launch', [{}, {}, { id: N, forkFrom: B, cwd: allowed }]), /can’t open that folder/);
  await assert.rejects(s.call('claude-manager:launch', [{}, {}, { id: N, cwd: allowed, addDirs: [other] }]), /can’t open that folder/);
  await assert.rejects(s.call('claude-manager:launch', [{}, {}, { id: N, cwd: door }]), /can’t open that folder/);
  await assert.rejects(s.call('claude-manager:launch', [{}, {}]), /can’t do that here/, 'the manager’s own start, with no conversation');
  await s.call('claude-manager:launch', [{}, {}, { id: N, forkFrom: A, cwd: allowed, permissionMode: 'bypassPermissions' }]);
  assert.equal(ran.at(-1)[1][2].permissionMode, 'default');
  await s.call('claude-manager:launch', [{}, {}, { id: N, cwd: allowed, permissionMode: 'plan' }]);
  assert.equal(ran.at(-1)[1][2].permissionMode, 'plan');

  // Terminals: Chat's Claude Code only, and no shell line into it.
  const sync = await s.call('phone:sync', [[], []]);
  assert.deepEqual(sync.terms, []);
  assert.deepEqual(sync.output, [[5, 'claude']]);
  await assert.rejects(s.call('phone:terminal', [{ cols: 40, rows: 20 }]), /can’t do that here/);
  await assert.rejects(s.call('pty:write', [6, 'dir\r']), /can’t do that here/);
  await assert.rejects(s.call('pty:attach', [6]), /can’t do that here/);
  await assert.rejects(s.call('pty:write', [5, '\x1b[200~!type secret.txt\x1b[201~']), /Shell lines/);
  await assert.rejects(s.call('pty:write', [5, '!']), /Shell lines/);
  assert.equal(await s.call('pty:write', [5, '\x1b[200~hello!\x1b[201~']), 'ran');
  link.event(record, 'pty:data', [6, 'shell output']);
  link.event(record, 'pty:data', [5, 'claude output']);
  assert.deepEqual(heard.filter(([ch]) => ch === 'pty:data').map(([, a]) => a[0]), [5]);

  // What reaches every folder: Claude Code's modes, plugins and MCP servers, Chat's profile, dev servers.
  for (const ch of ['claude-manager:save', 'claude-manager:delete-mode', 'chat:plugin', 'chat:server', 'chat:set-profile', 'servers:start']) {
    await assert.rejects(s.call(ch, []), /can’t do that here/, ch);
  }
  assert.equal(await s.call('chat:settings', ['']), 'ran', 'reading them is fine');

  // Files: a junction inside its folder doesn't lead out; a rename takes a name.
  await assert.rejects(s.call('fs:read', [path.join(door, 'secret.txt')]), /Only this folder’s files/);
  await assert.rejects(s.call('fs:readdir', [door]), /Only this folder’s files/);
  await assert.rejects(s.call('fs:place', [path.join(allowed, 'a.txt'), door, true]), /Only this folder’s files/);
  assert.equal(link.file(s.hello.info.phone.key, path.join(door, 'secret.txt')), null);
  assert.equal(link.folder(s.hello.info.phone.key, door), null);
  assert.deepEqual((await s.call('phone:dirs', [allowed])).dirs, []);
  assert.equal(await s.call('fs:rename', [path.join(allowed, 'a.txt'), 'b.txt']), 'ran');
  await assert.rejects(s.call('fs:rename', [path.join(allowed, 'a.txt'), '..']), /Only this folder’s files/);
  assert.equal(await s.call('fs:read', [path.join(allowed, 'a.txt')]), 'ran');
  fs.rmSync(root, { recursive: true, force: true });
});
