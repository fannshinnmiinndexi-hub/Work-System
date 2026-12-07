'use strict';

// Work Remote uploads: the PC in control's sender and the host's receiver (remote-upload.cjs),
// joined by a fake connection. Temporary folders only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createUploadHost, createUploads, isUploadTemp } = require('../work/electron/remote-upload.cjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-upload-'));
  const host = path.join(dir, 'host'), local = path.join(dir, 'local');
  fs.mkdirSync(host);
  fs.mkdirSync(local);
  return { dir, host, local, done: () => {
    if (!path.basename(dir).startsWith('work-remote-upload-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  } };
}

// Both ends, the host's folder being f.host for every window. hook(name, args) may delay or fail a call.
function pair(f, { piece = 64 * 1024, hook } = {}) {
  const host = createUploadHost({ root: () => f.host });
  const events = [];
  let inflight = 0, most = 0;
  const uploads = createUploads({
    piece,
    send: (_record, event) => events.push(event),
    async call(record, name, args) {
      const counted = name === 'upload:piece';
      if (counted) { inflight++; most = Math.max(most, inflight); }
      try {
        await hook?.(name, args);
        // As over the wire: values only.
        return await host.action(record, name, JSON.parse(JSON.stringify(args)));
      } finally { if (counted) inflight--; }
    },
  });
  const finished = id => new Promise((resolve, reject) => {
    const end = Date.now() + 20000;
    (function wait() {
      const last = events.filter(e => e.id === id).at(-1);
      if (last && ['done', 'failed', 'cancelled'].includes(last.state) && !uploads.running()) return resolve(last);
      if (Date.now() > end) return reject(new Error('The upload did not finish.'));
      setTimeout(wait, 10);
    })();
  });
  return { host, uploads, events, finished, most: () => most };
}
const files = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
const local = (f, name, data) => { const file = path.join(f.local, name); fs.writeFileSync(file, data); return file; };

test('an upload arrives whole, under a free name, and leaves nothing else', async () => {
  const f = fixture();
  try {
    const data = crypto.randomBytes(1_000_000 + 123);
    const photo = local(f, 'photo.jpg', data);
    const c = pair(f);
    const first = c.uploads.start('window', photo, f.host);
    assert.equal(first.name, 'photo.jpg');
    const done = await c.finished(first.id);
    assert.equal(done.state, 'done', done.error);
    assert.equal(done.upload, true);
    assert.equal(done.path, path.join(f.host, 'photo.jpg'));
    assert.deepEqual(fs.readFileSync(done.path), data);
    assert(c.events.some(e => e.id === first.id && e.state === 'progress' && e.size === data.length));

    // The same name again: "photo (1).jpg", then "photo (2).jpg"; the first is untouched.
    for (const expected of ['photo (1).jpg', 'photo (2).jpg']) {
      const again = await c.finished(c.uploads.start('window', photo, f.host).id);
      assert.equal(path.basename(again.path), expected);
      assert.deepEqual(fs.readFileSync(again.path), data);
    }
    // An empty file, into a sub-folder.
    fs.mkdirSync(path.join(f.host, 'sub'));
    const empty = await c.finished(c.uploads.start('window', local(f, 'empty.txt', ''), path.join(f.host, 'sub')).id);
    assert.equal(empty.state, 'done', empty.error);
    assert.equal(empty.path, path.join(f.host, 'sub', 'empty.txt'));
    assert.equal(fs.statSync(empty.path).size, 0);
    assert.deepEqual(files(f.host), ['photo (1).jpg', 'photo (2).jpg', 'photo.jpg', 'sub']);
    assert.equal(c.host.count('window'), 0);
  } finally { f.done(); }
});

test('a large upload keeps a bounded number of pieces in flight', async () => {
  const f = fixture();
  try {
    const data = crypto.randomBytes(24 * 1024 * 1024);
    const big = local(f, 'big.bin', data);
    const c = pair(f, { hook: name => (name === 'upload:piece' ? delay(2) : null) });
    const done = await c.finished(c.uploads.start('window', big, f.host).id);
    assert.equal(done.state, 'done', done.error);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(done.path)).digest('hex'),
      crypto.createHash('sha256').update(data).digest('hex'));
    assert(c.most() > 1, 'a fast link should send several pieces at once');
    assert(c.most() <= 8, 'never more than 8 pieces at once, so memory stays flat');
  } finally { f.done(); }
});

test('cancel, a dropped connection, a file changing here, or the session ending leave nothing on the host', async () => {
  const f = fixture();
  try {
    const file = local(f, 'video.mp4', crypto.randomBytes(2 * 1024 * 1024));

    // Cancel while pieces are on their way.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let c = pair(f, { hook: (name, args) => (name === 'upload:piece' && args[1] >= 256 * 1024 ? gate : null) });
    let { id } = c.uploads.start('window', file, f.host);
    while (!c.events.some(e => e.id === id && e.state === 'progress' && e.received > 0)) await delay(5);
    assert.equal(files(f.host).filter(isUploadTemp).length, 1, 'a hidden temporary file while it comes');
    const cancelled = c.uploads.cancel(id);
    release();
    assert.equal(await cancelled, true);
    assert.equal(c.events.filter(e => e.id === id).at(-1).state, 'cancelled');
    assert.deepEqual(files(f.host), []);
    assert.equal(c.host.count('window'), 0);

    // The connection drops on the fourth piece: the host removes what came when the session ends.
    c = pair(f, { hook: (name, args) => { if (name === 'upload:piece' && args[1] >= 3 * 64 * 1024) throw new Error('Work Remote disconnected.'); } });
    ({ id } = c.uploads.start('window', file, f.host));
    let end = await c.finished(id);
    assert.equal(end.state, 'failed');
    assert.equal(end.error, 'Work Remote disconnected.');
    assert.deepEqual(files(f.host), []);

    // The session ends on the host while an upload is open there.
    c = pair(f, { hook: name => (name === 'upload:piece' ? delay(20) : null) });
    ({ id } = c.uploads.start('window', file, f.host));
    while (!c.host.count('window')) await delay(5);
    await c.host.closeAll('window');
    end = await c.finished(id);
    assert.equal(end.state, 'failed');
    assert.match(end.error, /no longer on the host/);
    assert.deepEqual(files(f.host), []);

    // The file changes on this PC halfway.
    c = pair(f, { hook: (name, args) => { if (name === 'upload:piece' && args[1] === 5 * 64 * 1024) fs.appendFileSync(file, 'more'); } });
    ({ id } = c.uploads.start('window', file, f.host));
    end = await c.finished(id);
    assert.equal(end.state, 'failed');
    assert.match(end.error, /changed on this PC/);
    assert.deepEqual(files(f.host), []);

    // A window that closes stops its uploads without messages.
    c = pair(f, { hook: () => delay(20) });
    ({ id } = c.uploads.start('closing window', file, f.host));
    await delay(30);
    await c.uploads.cancelWindow('closing window');
    assert(!c.events.some(e => e.id === id && ['done', 'failed', 'cancelled'].includes(e.state)));
    assert.deepEqual(files(f.host), []);
  } finally { f.done(); }
});

test('the host takes uploads only into its folder, and only whole, valid pieces', async () => {
  const f = fixture();
  try {
    const file = local(f, 'a.txt', 'hello');
    const c = pair(f);
    // Outside the shared folder, by path or through a junction.
    fs.mkdirSync(path.join(f.dir, 'elsewhere'));
    fs.symlinkSync(path.join(f.dir, 'elsewhere'), path.join(f.host, 'link'), 'junction');
    for (const dir of [f.dir, path.join(f.host, '..'), path.join(f.dir, 'elsewhere'), path.join(f.host, 'link')]) {
      const end = await c.finished(c.uploads.start('window', file, dir).id);
      assert.equal(end.state, 'failed');
      assert.match(end.error, /only into the shared folder/);
    }
    assert.deepEqual(files(path.join(f.dir, 'elsewhere')), []);
    let end = await c.finished(c.uploads.start('window', file, path.join(f.host, 'gone')).id);
    assert.match(end.error, /no longer on the host/);
    end = await c.finished(c.uploads.start('window', file, 'relative').id);
    assert.match(end.error, /Choose a folder on the host/);

    // Names are made safe on the host.
    const odd = path.join(f.local, 'CON.txt');
    fs.writeFileSync(odd, 'x');
    end = await c.finished(c.uploads.start('window', odd, f.host).id);
    assert.equal(path.basename(end.path), '_CON.txt');

    // Straight to the host's end: bad ids, pieces, and an end before every piece came.
    const h = createUploadHost({ root: () => f.host });
    const id = 'a'.repeat(32);
    assert.throws(() => h.action('w', 'upload:begin', ['nope', f.host, 'x.bin', 10, 4]), /Not an upload/);
    await assert.rejects(h.action('w', 'upload:begin', [id, f.host, 'x.bin', 10, 2 * 1024 * 1024]), /Not a valid upload/);
    await h.action('w', 'upload:begin', [id, f.host, 'x.bin', 10, 4]);
    await assert.rejects(h.action('w', 'upload:begin', [id, f.host, 'x.bin', 10, 4]), /already started/);
    const b64 = s => Buffer.from(s).toString('base64');
    await assert.rejects(h.action('w', 'upload:piece', [id, 2, b64('abcd')]), /Not a valid piece/, 'not at a piece boundary');
    await assert.rejects(h.action('w', 'upload:piece', [id, 0, b64('abc')]), /Not a valid piece/, 'short');
    await assert.rejects(h.action('w', 'upload:piece', [id, 8, b64('ijkl')]), /Not a valid piece/, 'past the end');
    await h.action('w', 'upload:piece', [id, 0, b64('abcd')]);
    await assert.rejects(h.action('w', 'upload:piece', [id, 0, b64('abcd')]), /Not a valid piece/, 'twice');
    await assert.rejects(h.action('w', 'upload:end', [id]), /Not all of the file/);
    await h.action('w', 'upload:piece', [id, 8, b64('ij')]);
    await h.action('w', 'upload:piece', [id, 4, b64('efgh')]);
    assert.equal(await h.action('w', 'upload:end', [id]), path.join(f.host, 'x.bin'));
    assert.equal(fs.readFileSync(path.join(f.host, 'x.bin'), 'utf8'), 'abcdefghij');
    await assert.rejects(h.action('w', 'upload:piece', [id, 0, b64('abcd')]), /no longer on the host/);
    assert.throws(() => h.action('w', 'upload:other', [id]), /Unknown upload action/);
    // Another window's uploads are its own.
    const other = 'b'.repeat(32);
    await h.action('w', 'upload:begin', [other, f.host, 'y.bin', 4, 4]);
    await assert.rejects(h.action('another', 'upload:piece', [other, 0, b64('abcd')]), /no longer on the host/);
    await h.closeAll('w');
    assert.equal(files(f.host).filter(isUploadTemp).length, 0);
  } finally { f.done(); }
});

test('folders are refused, and a window runs at most three uploads', async () => {
  const f = fixture();
  try {
    const c = pair(f);
    assert.throws(() => c.uploads.start('window', f.local, f.host), /is a folder/);
    assert.throws(() => c.uploads.start('window', path.join(f.local, 'gone.txt'), f.host), /no longer on this PC/);
    assert.throws(() => c.uploads.start('window', 'relative.txt', f.host), /Choose a file/);

    const file = local(f, 'slow.bin', crypto.randomBytes(512 * 1024));
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const slow = pair(f, { hook: () => gate });
    const ids = [1, 2, 3].map(() => slow.uploads.start('window', file, f.host).id);
    assert.throws(() => slow.uploads.start('window', file, f.host), /3 uploads are already running/);
    assert.doesNotThrow(() => ids.push(slow.uploads.start('another window', file, f.host).id));
    release();
    for (const id of ids) assert.equal((await slow.finished(id)).state, 'done');
    assert.deepEqual(files(f.host), ['slow (1).bin', 'slow (2).bin', 'slow (3).bin', 'slow.bin']);
  } finally { f.done(); }
});
