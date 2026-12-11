'use strict';
// Work Chat Android on the PC (work/electron/phone.cjs, phone-cert.cjs, phone-link.cjs): plain http gives
// only the download page, the app and what this PC is; Chat, its files and its WebSocket only over
// https with this PC's own certificate and the key; what a phone may ask, and what a sync tells it.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const tls = require('node:tls');
const https = require('node:https');
const path = require('node:path');
const phone = require('../work/electron/phone.cjs');
const { makeCert, fingerprintOf } = require('../work/electron/phone-cert.cjs');
const { createPhoneLink, storeKey } = require('../work/electron/phone-link.cjs');

// Over https to this PC's certificate, as the app trusts it: by its fingerprint (android Line.java).
function get(url, { fp, method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, rejectUnauthorized: false, agent: false }, (res) => {
      const peer = res.socket.getPeerCertificate();
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const got = crypto.createHash('sha256').update(peer.raw).digest('base64url');
        if (fp && got !== fp) return reject(new Error('Another certificate.'));
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), fp: got });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the certificate: this PC’s own, made here, as the app reads it', () => {
  const c = makeCert();
  const x = new crypto.X509Certificate(c.cert);
  assert.ok(x.verify(x.publicKey), 'self-signed');
  assert.equal(x.ca, false);
  assert.match(x.subjectAltName, /work-chat/);
  assert.ok(new Date(x.validTo) - Date.now() > 9 * 365 * 86400000);
  assert.equal(c.fp, fingerprintOf(c.cert));
  assert.equal(c.fp, crypto.createHash('sha256').update(x.raw).digest('base64url'));
});

// Its serial from random bytes starting 00 05 (1 in 256 did): written 00 05 … it was "illegal padding" and
// the certificate didn't load. Now it loads, its serial positive, whatever the bytes.
test('the certificate loads whatever its random serial starts with', () => {
  const real = crypto.randomBytes;
  for (const first of [0x00, 0x80, 0xff]) {
    crypto.randomBytes = (n) => { const b = real(n); if (n === 16) { b[0] = first; b[1] = 5; } return b; };
    let c;
    try { c = makeCert(); } finally { crypto.randomBytes = real; }
    const x = new crypto.X509Certificate(c.cert);
    assert.ok(x.verify(x.publicKey), 'starting ' + first);
    assert.ok(!/^0/.test(x.serialNumber) && /^[4-7]/.test(x.serialNumber), x.serialNumber);
  }
});

test('plain http: the download page, the app and what this PC is, with the code; nothing of Chat', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-'));
  const apk = path.join(dir, 'Work-Chat-9.9.9.apk');
  fs.writeFileSync(apk, Buffer.from('PK fake apk'));
  const st = await phone.start({ apk, version: '9.9.9', join: { n: 'wchat-0123456789', s: 'x'.repeat(24), a: '10.148.0.1', p: 1, peers: ['tcp://a:1', 'tcp://b:2'] } });
  try {
    assert.equal(st.on, true);
    assert.match(st.code, /^[0-9a-f]{32}$/);
    assert.match(st.key, /^[0-9a-f]{32}$/);
    assert.notEqual(st.key, st.code);
    // The QR code: the download page, with the key, the fingerprint and the way in from elsewhere after #.
    for (const l of st.links) {
      const [page, fragment] = l.url.split('#');
      assert.equal(page, `http://${l.address}:${st.port}/chat-android/${st.code}/`);
      const f = new URLSearchParams(fragment);
      assert.deepEqual([f.get('k'), f.get('f'), f.get('n'), f.get('a'), f.get('peers')], [st.key, st.fp, 'wchat-0123456789', '10.148.0.1', 'tcp://a:1,tcp://b:2']);
    }
    const base = `http://127.0.0.1:${st.port}/chat-android/`;
    const page = await (await fetch(base + st.code + '/')).text();
    assert.match(page, /Download the app/);
    assert.doesNotMatch(page, new RegExp(st.key), 'The key never crosses the network.');
    // "Open in Work Chat": made on the phone from the fragment.
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)[1];
    const a = { href: '', remove() { this.removed = true; } };
    const scan = { hidden: true };
    const run = (hash) => new Function('location', 'document', 'URLSearchParams', script)(
      { hash, host: '192.168.1.5:' + st.port, pathname: `/chat-android/${st.code}/`, origin: 'http://192.168.1.5:' + st.port },
      { getElementById: (id) => (id === 'connect' ? a : scan) }, URLSearchParams);
    run('#' + st.links[0]?.url.split('#')[1]);
    const q = new URLSearchParams(a.href.replace('workchat://connect?', ''));
    assert.equal(q.get('u'), `https://192.168.1.5:${st.port}/chat-android/${st.key}/`);
    assert.equal(q.get('d'), `http://192.168.1.5:${st.port}/chat-android/${st.code}/`);
    assert.equal(q.get('f'), st.fp);
    assert.equal(q.get('s'), 'x'.repeat(24));
    run('');
    assert.ok(a.removed && !scan.hidden, 'Without the code’s fragment: scan it.');

    const got = await fetch(base + st.code + '/Work-Chat-9.9.9.apk');
    assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(Buffer.from(await got.arrayBuffer()).toString(), 'PK fake apk');
    const hello = await fetch(base + st.code + '/hello');
    assert.deepEqual({ ...(await hello.json()), pc: 'x' }, { app: 'work-chat', pc: 'x', version: '9.9.9', chat: false });
    assert.equal((await fetch(base + 'wrongcode/')).status, 404, 'no code, nothing');
    assert.equal((await fetch(base + st.key + '/hello')).status, 404, 'the key only over https');
    assert.equal((await fetch(base + st.code + '/../../etc')).status, 404);
    assert.equal((await fetch(base + st.code + '/app/')).status, 404, 'no Chat over http');
    // https: the key, this PC's certificate.
    const h = await get(`https://127.0.0.1:${st.port}/chat-android/${st.key}/hello`, { fp: st.fp });
    assert.equal(h.status, 200);
    assert.equal(JSON.parse(h.body).chat, false, 'no Chat without a link');
    assert.equal((await get(`https://127.0.0.1:${st.port}/chat-android/${st.code}/hello`)).status, 404, 'not with the code');
  } finally { phone.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(phone.status().on, false);
});

test('what she paired before is kept (code, seed and its key, certificate); new ones otherwise', async () => {
  const kept = { code: 'ab'.repeat(16), seed: 'cd'.repeat(10), tls: makeCert() };
  const pair = require('../work/electron/phone-pair.cjs');
  try {
    const st = await phone.start({ version: '1.0.0', ...kept });
    assert.deepEqual([st.code, st.seed, st.key, st.fp], [kept.code, kept.seed, pair.derive(kept.seed).key, kept.tls.fp]);
    assert.equal((await get(`https://127.0.0.1:${st.port}/chat-android/${st.key}/hello`)).fp, kept.tls.fp);
    // The pair code gives the phone the same: the seed, the certificate's first 12 bytes, the port.
    const code = pair.parsePairCode(st.pair);
    assert.deepEqual([code.seed, code.port], [kept.seed, st.port]);
    assert.ok(st.fp.startsWith(code.fp) && code.fp.length === 16);
    phone.stop();
    // The port she paired on comes first, so the pair code still holds after a restart (3.0: with
    // 8871 taken for a moment it moved to 8872, and the phone lost the PC).
    const onKept = await phone.start({ version: '1.0.0', ...kept, port: 8879 });
    assert.equal(onKept.port, 8879);
    assert.equal(pair.parsePairCode(onKept.pair).port, 8879);
    phone.stop();
    const fresh = await phone.start({ version: '1.0.0', code: 'not-a-code', seed: 'nor-a-seed', tls: { key: 'x', cert: 'y' } });
    assert.match(fresh.code, /^[0-9a-f]{32}$/);
    assert.notEqual(fresh.code, kept.code);
    assert.notEqual(fresh.key, st.key);
    assert.equal(fresh.fp, fingerprintOf(fresh.tls.cert), 'a broken certificate: a new one');
  } finally { phone.stop(); }
});

// A WebSocket over TLS, by hand (the test pins nothing else): frames masked, as a browser sends them.
function wss(port, pathname, origin) {
  return new Promise((resolve) => {
    const s = tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => s.write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${origin ? 'Origin: ' + origin + '\r\n' : ''}\r\n`));
    let buf = Buffer.alloc(0), head = null;
    const got = [];
    const ws = {
      status: '', got,
      send(obj) {
        const body = Buffer.from(JSON.stringify(obj)), mask = crypto.randomBytes(4), n = body.length;
        const len = n < 126 ? Buffer.from([0x80 | n]) : n < 65536 ? Buffer.from([0x80 | 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
        for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
        s.write(Buffer.concat([Buffer.from([0x81]), len, mask, body]));
      },
      next() { const n = got.length; return new Promise((r) => { const t = setInterval(() => { if (got.length > n) { clearInterval(t); r(got[n]); } }, 10); }); },
      close() { s.end(Buffer.from([0x88, 0x80, 0, 0, 0, 0])); },
    };
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!head) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        head = buf.subarray(0, end).toString();
        ws.status = head.split('\r\n')[0];
        buf = buf.subarray(end + 4);
        resolve(ws);
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, at = 2;
        if (len === 126) { len = buf.readUInt16BE(2); at = 4; } else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); at = 10; }
        if (buf.length < at + len) return;
        if ((buf[0] & 0x0f) === 1) got.push(JSON.parse(buf.subarray(at, at + len).toString()));
        buf = buf.subarray(at + len);
      }
    });
    s.on('error', () => resolve(ws));
    s.on('close', () => { if (!head) resolve(ws); });
    setTimeout(() => { if (!head) { s.destroy(); resolve(ws); } }, 2000);
  });
}

test('Work Chat’s page, its files and its WebSocket: over https, with the key, from the app’s own page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-app-'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-folder-'));
  fs.writeFileSync(path.join(folder, 'pic.png'), Buffer.from('not really a png'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), `<html><head><meta charset="UTF-8" /><meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'" />
<script type="module" crossorigin src="./assets/index-x.js"></script></head><body></body></html>`);
  fs.writeFileSync(path.join(dir, 'assets', 'index-x.js'), 'console.log(1)');
  const calls = [];
  let peer = null, closed = 0;
  const link = {
    async connect(p, { folder: f }) {
      peer = p;
      return { hello: { info: { folder: f }, store: { 'cw.chat': '{}' } }, async call(ch, args) { calls.push([ch, args]); if (ch === 'boom') throw new Error('No.'); return { ch, args }; }, close() { closed++; } };
    },
    file: (key, file) => (key === 'phone-key' && path.dirname(file) === folder ? file : null),
    folder: (key, d) => (key === 'phone-key' && d === folder ? d : null),
  };
  const st = await phone.start({ version: '1.0.0', app: dir, link });
  const at = `https://127.0.0.1:${st.port}`;
  const base = `${at}/chat-android/${st.key}/`;
  try {
    const html = (await get(base + 'app/', { fp: st.fp })).body.toString();
    assert.match(html, /window\.__phoneEntry = "\.\/assets\/index-x\.js"/, 'The app starts from the bridge.');
    assert.doesNotMatch(html, /<script type="module"/);
    assert.match(html, /connect-src 'self' ws: wss:/);
    assert.match((await get(base + 'app/phone-bridge.js')).body.toString(), /window\.cw = \{/);
    const js = await get(base + 'app/assets/index-x.js');
    assert.equal(js.body.toString(), 'console.log(1)');
    assert.match(js.headers['cache-control'], /immutable/);
    assert.equal((await get(base + 'app/assets/../../index.html')).status, 404);
    assert.equal(JSON.parse((await get(base + 'hello')).body).chat, true);

    // A file of the folder: with the phone's key, shown or downloaded; a piece of it for a video.
    const pic = path.join(folder, 'pic.png');
    const shown = await get(`${base}app/file?k=phone-key&p=${encodeURIComponent(pic)}`);
    assert.equal(shown.status, 200);
    assert.equal(shown.headers['content-type'], 'image/png');
    assert.match(shown.headers['content-security-policy'], /sandbox/);
    const piece = await get(`${base}app/file?k=phone-key&p=${encodeURIComponent(pic)}`, { headers: { range: 'bytes=4-6' } });
    assert.deepEqual([piece.status, piece.body.toString()], [206, 'rea']);
    assert.match((await get(`${base}app/file?k=phone-key&dl=1&p=${encodeURIComponent(pic)}`)).headers['content-disposition'], /^attachment; filename="pic.png"/);
    assert.equal((await get(`${base}app/file?k=wrong&p=${encodeURIComponent(pic)}`)).status, 404);
    // One uploaded: beside a free name, nothing left half-written.
    const put = (name, body, origin = `${at}`) => get(`${base}app/upload?k=phone-key&d=${encodeURIComponent(folder)}&n=${encodeURIComponent(name)}`,
      { method: 'PUT', body, headers: { 'content-length': Buffer.byteLength(body), origin } });
    assert.equal(JSON.parse((await put('pic.png', 'second')).body).path, path.join(folder, 'pic (2).png'));
    assert.equal(fs.readFileSync(path.join(folder, 'pic (2).png'), 'utf8'), 'second');
    assert.equal((await put('x.txt', 'x', 'https://evil.example')).status, 403);
    assert.equal((await get(`${base}app/upload?k=phone-key&d=${encodeURIComponent(os.tmpdir())}&n=x.txt`, { method: 'PUT', body: 'x', headers: { 'content-length': 1 } })).status, 403);
    assert.deepEqual(fs.readdirSync(folder).filter((n) => n.startsWith('.work-upload-')), []);

    const ws = await wss(st.port, `/chat-android/${st.key}/ws?folder=${encodeURIComponent('C:\\Fixture')}`, at);
    assert.match(ws.status, /101/);
    assert.deepEqual(await ws.next(), { t: 'hello', info: { folder: 'C:\\Fixture' }, store: { 'cw.chat': '{}' } });
    ws.send({ t: 'call', id: 1, ch: 'chat:list', args: ['', 'x'] });
    assert.deepEqual(await ws.next(), { t: 'reply', id: 1, value: { ch: 'chat:list', args: ['', 'x'] } });
    ws.send({ t: 'call', id: 2, ch: 'boom', args: [] });
    assert.deepEqual(await ws.next(), { t: 'reply', id: 2, error: 'No.' });
    const big = 'x'.repeat(200000); // a long message: the 64-bit length
    ws.send({ t: 'call', id: 3, ch: 'chat:image', args: [big] });
    assert.equal((await ws.next()).value.args[0].length, big.length);
    peer.event('pty:data', [7, 'hi']);
    assert.deepEqual(await ws.next(), { t: 'event', ch: 'pty:data', args: [7, 'hi'] });
    ws.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(closed, 1, 'The session ends with its socket.');

    // From another page (another origin), with the code, or over plain http: no WebSocket.
    assert.match((await wss(st.port, `/chat-android/${st.key}/ws`, 'https://evil.example')).status, /404/);
    assert.match((await wss(st.port, `/chat-android/${st.code}/ws`, at)).status, /404/);
    const plain = await fetch(`http://127.0.0.1:${st.port}/chat-android/${st.key}/ws`, { headers: { upgrade: 'websocket', connection: 'Upgrade' } }).then((r) => r.status, () => 0);
    assert.notEqual(plain, 101);
  } finally { phone.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the link: what a phone may ask, conversations it starts, and what a sync tells it', async () => {
  const win = { isDestroyed: () => false };
  const record = { win, workspace: 'C:\\F' };
  const ran = [], views = [], toWindow = [];
  let store = {}, looking = [];
  let chats = [{ id: 'a', ptyId: 4 }];
  const link = createPhoneLink({
    accounts: { check: (t) => (t === 'tok' ? { accountId: 'A', phoneId: 'P', name: 'Mine', access: { full: true, folders: [] } } : null) },
    units: () => ['C:\\F', 'D:\\G'],
    unit: async () => record,
    run: async (r, ch, args) => { ran.push([ch, args]); return ch === 'claude-manager:launch' ? { id: 9 } : 'ok'; },
    view: async (r, method, ...args) => {
      views.push([method, ...args]);
      if (method === 'state') return { chats, terms: [{ ptyId: 5, title: 'cmd' }], store, looking };
      if (method === 'addTerm') return { id: 6, title: 'cmd' };
      return true;
    },
    info: async () => ({ platform: 'win32', argWorkspace: 'C:\\F' }),
    sizes: () => [[4, 120, 30], [5, 80, 24]],
    history: () => [[4, 'screen'], [5, 'shell'], [6, 'new']],
    toWindow: (r, ...a) => toWindow.push(a),
    pcName: () => 'PC',
  });
  const events = [];
  await assert.rejects(link.connect({ event() {}, close() {} }, { folder: '' }), (e) => e.code === 'sign-in', 'No token: sign in first.');
  await assert.rejects(link.connect({ event() {}, close() {} }, { folder: '', token: 'old' }), /signed out/);
  const s = await link.connect({ event: (ch, args) => events.push([ch, args]), close() {} }, { folder: '', token: 'tok' });
  assert.equal(s.hello.info.phone.account, 'Mine');
  assert.deepEqual(await s.call('app:units', []), ['C:\\F', 'D:\\G'], 'Full access: every open folder.');
  assert.equal(s.hello.info.platform, 'phone');
  assert.equal(s.hello.info.phone.pc, 'PC');
  assert.equal(s.hello.info.phone.folder, 'C:\\F');
  const key = s.hello.info.phone.key;
  assert.match(key, /^[A-Za-z0-9_-]{24}$/);
  // Files: inside the folder only.
  assert.equal(await s.call('fs:write', ['C:\\F\\x.md', 'y', 'mtime']), 'ok');
  assert.deepEqual(ran.at(-1), ['fs:write', ['C:\\F\\x.md', 'y', 'mtime']], 'Every argument goes on.');
  await assert.rejects(s.call('fs:write', ['C:\\x', 'y']), /Only this folder/);
  await assert.rejects(s.call('fs:rename', ['C:\\F\\a', 'C:\\F\\..\\b']), /Only this folder/);
  await assert.rejects(s.call('fs:save-copy', ['C:\\F\\a']), /Not on the phone/);
  assert.equal(link.file(key, 'C:\\F\\a.png'), path.resolve('C:\\F\\a.png'));
  assert.equal(link.file(key, 'C:\\F'), null, 'not the folder itself');
  assert.equal(link.file(key, 'C:\\G\\a.png'), null);
  assert.equal(link.file('wrong', 'C:\\F\\a.png'), null);
  assert.equal(link.folder(key, 'C:\\F\\docs'), path.resolve('C:\\F\\docs'));
  // Terminals: the panel's are opened on the PC (at the phone's size); Chat's keep the PC's size.
  await assert.rejects(s.call('pty:spawn', [{}]), /Not on the phone/);
  assert.deepEqual(await s.call('phone:terminal', [{ cols: 40, rows: 30 }]), { id: 6, title: 'cmd', output: 'new' });
  assert.deepEqual(ran.at(-1), ['pty:resize', [6, 40, 30]]);
  assert.equal(await s.call('chat:list', ['', 'C:\\F']), 'ok');
  // Settings' store: only Chat's shared keys.
  assert.equal(await s.call('phone:store', ['cw.chat.side', 'hidden']), false);
  assert.equal(await s.call('phone:store', ['other', 'x']), false);
  assert.equal(await s.call('phone:store', ['cw.chat.pinned', '["a"]']), true);
  assert.deepEqual(views.at(-1).slice(0, 3), ['setStore', 'cw.chat.pinned', '["a"]']);
  // Started on the phone: the PC's Chat takes it in, at its size.
  assert.deepEqual(await s.call('claude-manager:launch', [{ preset: 'full' }, { cols: 80, rows: 24 }, { id: 'b', account: '', resume: false, chat: { title: 'Claude' } }]), { id: 9 });
  const adopt = views.find((v) => v[0] === 'adopt');
  assert.equal(adopt[1].id, 'b'); assert.equal(adopt[1].ptyId, 9); assert.equal(adopt[1].phone, true); assert.equal(adopt[1].title, 'Claude');
  // Ended on the phone: the PC's copy of its terminal ends too.
  await s.call('pty:kill', [4]);
  assert.deepEqual(toWindow.at(-1), ['pty:exit', 4, 0]);
  // A sync: the running conversations and terminals, the output of those the phone lacks, their sizes,
  // the store's changes, and what she looks at on each side.
  let r = await s.call('phone:sync', [[], ['a', 7]]);
  assert.deepEqual(r.output, [[4, 'screen'], [5, 'shell']]);
  assert.deepEqual(r.sizes, [[4, 120, 30], [5, 80, 24]]);
  assert.equal(r.store, undefined, 'Nothing new in the store.');
  assert.deepEqual(views.findLast((v) => v[0] === 'state').slice(2), [['a']], 'What she looks at on the phone, told to the PC.');
  store = { 'cw.chat': '{"name":"B"}' }; looking = ['a'];
  chats = [{ id: 'a', ptyId: 4 }];
  r = await s.call('phone:sync', [[4, 5]]);
  assert.deepEqual(r.output, [[4, ''], [5, '']], 'Terminals the phone has: no output again.');
  assert.deepEqual(r.store, { 'cw.chat': '{"name":"B"}' });
  assert.deepEqual(r.looking, ['a']);
  link.event(record, 'pty:data', [4, 'x']);
  assert.deepEqual(events.at(-1), ['pty:data', [4, 'x']]);
  assert.ok(storeKey('cw.chat.seen') && storeKey('cw.chat') && !storeKey('cw.chat.side') && !storeKey('cw.theme'));
});

test('from other networks: the PC’s own EasyTier network for its phone, letting in only Work Chat Android’s port', async () => {
  const { createPhoneNetwork, ADDRESS } = require('../work/electron/phone-network.cjs');
  const { EventEmitter } = require('node:events');
  const started = [];
  const spawn = (bin, args, opts) => {
    const child = Object.assign(new EventEmitter(), { pid: 0, exitCode: null, killed: false, stdout: new EventEmitter(), stderr: new EventEmitter() });
    child.kill = () => { child.killed = true; child.emit('exit', 0); };
    started.push({ bin, args, secret: opts.env.ET_NETWORK_SECRET, child });
    return child;
  };
  const pc = createPhoneNetwork({ binary: process.execPath, spawn, nodes: () => ['tcp://node.example:11010'] });
  const network = pc.newNetwork();
  assert.ok(pc.valid(network));
  assert.ok(!pc.valid({ name: 'work-x', secret: network.secret }), 'never the Work network’s');
  await pc.start(network, 8871);
  const [run] = started;
  const arg = (name) => run.args[run.args.indexOf(name) + 1];
  assert.ok(run.args.includes('--no-tun'), 'no adapter, no administrator rights');
  assert.equal(arg('--network-name'), network.name);
  assert.equal(run.secret, network.secret, 'the secret goes in the environment, not the command line');
  assert.ok(!run.args.includes(network.secret));
  assert.equal(arg('--ipv4'), ADDRESS + '/16');
  assert.equal(arg('--tcp-whitelist'), '8871');
  assert.equal(arg('--udp-whitelist'), '0');
  assert.equal(arg('--relay-network-whitelist'), network.name);
  assert.equal(arg('--peers'), 'tcp://node.example:11010');
  assert.equal(pc.status().running, true);
  await pc.start(network, 8871);
  assert.equal(started.length, 1, 'the same again changes nothing');
  assert.deepEqual(pc.join(network, 8871), { n: network.name, s: network.secret, a: ADDRESS, p: 8871, peers: ['tcp://node.example:11010'] });
  pc.stop();
  assert.equal(run.child.killed, true);
  assert.equal(pc.status().on, false);
  assert.equal(createPhoneNetwork({ binary: path.join(os.tmpdir(), 'no-easytier.exe') }).available(), false);
});

// Its restarts: five in a row, then it stays off; a run that held a while starts the count again.
test('EasyTier for the phone: restarted after a stop, five times in a row at most', async () => {
  const { createPhoneNetwork } = require('../work/electron/phone-network.cjs');
  const { EventEmitter } = require('node:events');
  const started = [];
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { pid: 0, exitCode: null, killed: false, stdout: new EventEmitter(), stderr: new EventEmitter() });
    child.kill = () => { child.killed = true; child.emit('exit', 0); };
    started.push(child);
    return child;
  };
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const pc = createPhoneNetwork({ binary: process.execPath, spawn, restartDelay: 0, steady: 1e9 });
  await pc.start(pc.newNetwork(), 8871);
  for (let i = 0; i < 7; i++) { started.at(-1).emit('exit', 1); await settle(); }
  assert.equal(started.length, 6, 'the first run and five restarts');
  assert.equal(pc.status().running, false);
  assert.match(pc.status().error, /EasyTier stopped \(exit code 1\)/);
  pc.stop();
  // A run that held (steady 0 here: every run) is restarted again and again.
  const again = createPhoneNetwork({ binary: process.execPath, spawn, restartDelay: 0, steady: 0 });
  started.length = 0;
  await again.start(again.newNetwork(), 8871);
  for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 2)); started.at(-1).emit('exit', 1); await settle(); }
  assert.equal(started.length, 9);
  assert.equal(again.status().running, true);
  again.stop();
});

// 3.0: the check code a link's pairing shows in the app (MainActivity.checkCode), and Settings under the QR code.
test('the check code: the certificate fingerprint’s first 4 bytes, as the app shows them', () => {
  const fp = Buffer.from([0x3f, 0xa2, 0x91, 0xc0, ...Array(28).fill(7)]).toString('base64url');
  assert.equal(phone.checkCode(fp), '3FA2 91C0');
  assert.equal(phone.checkCode(''), '');
});
