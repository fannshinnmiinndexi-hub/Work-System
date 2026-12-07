'use strict';

// Work Remote downloads: the host's piece reader (file-pieces.cjs) and the PC in control's
// download (remote-download.cjs), joined by a fake connection. Temporary folders only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { readPiece } = require('../work/electron/file-pieces.cjs');
const { createDownloads, safeName } = require('../work/electron/remote-download.cjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-download-'));
  const host = path.join(dir, 'host'), saved = path.join(dir, 'saved');
  fs.mkdirSync(host);
  return { dir, host, saved, done: () => {
    if (!path.basename(dir).startsWith('work-remote-download-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  } };
}

// The PC in control's side, fetching through readPiece. hook(offset) may delay or fail a piece.
function client(f, { piece = 64 * 1024, hook } = {}) {
  const events = [];
  let inflight = 0, most = 0;
  const downloads = createDownloads({
    piece,
    folder: () => f.saved,
    send: (_record, event) => events.push(event),
    async fetch(_record, file, offset, length) {
      inflight++; most = Math.max(most, inflight);
      try {
        await hook?.(offset);
        return await readPiece(f.host, file, offset, length);
      } finally { inflight--; }
    },
  });
  const finished = id => new Promise((resolve, reject) => {
    const end = Date.now() + 20000;
    (function wait() {
      const last = events.filter(e => e.id === id).at(-1);
      if (last && ['done', 'failed', 'cancelled'].includes(last.state) && !downloads.running()) return resolve(last);
      if (Date.now() > end) return reject(new Error('The download did not finish.'));
      setTimeout(wait, 10);
    })();
  });
  return { downloads, events, finished, most: () => most };
}
const files = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

test('the host reads pieces only inside its folder', async () => {
  const f = fixture();
  try {
    const file = path.join(f.host, 'a.bin');
    const data = crypto.randomBytes(5000);
    fs.writeFileSync(file, data);
    const head = await readPiece(f.host, file, 0, 4096);
    assert.deepEqual(Buffer.from(head.data, 'base64'), data.subarray(0, 4096));
    assert.equal(head.size, 5000);
    assert.equal(typeof head.modified, 'number');
    assert.deepEqual(Buffer.from((await readPiece(f.host, file, 4096, 4096)).data, 'base64'), data.subarray(4096));
    assert.equal((await readPiece(f.host, file, 9000, 10)).data, '', 'past the end: nothing');

    const outside = path.join(f.dir, 'outside.txt');
    fs.writeFileSync(outside, 'not shared');
    await assert.rejects(readPiece(f.host, outside, 0, 10), /Not a file in this folder/);
    await assert.rejects(readPiece(f.host, path.join(f.host, '..', 'outside.txt'), 0, 10), /Not a file in this folder/);
    await assert.rejects(readPiece(f.host + '-other', outside, 0, 10), /no longer on the host|Not a file/);
    // A junction inside the folder that leads out of it.
    fs.mkdirSync(path.join(f.dir, 'elsewhere'));
    fs.writeFileSync(path.join(f.dir, 'elsewhere', 'secret.txt'), 'secret');
    fs.symlinkSync(path.join(f.dir, 'elsewhere'), path.join(f.host, 'link'), 'junction');
    await assert.rejects(readPiece(f.host, path.join(f.host, 'link', 'secret.txt'), 0, 10), /Not a file in this folder/);

    await assert.rejects(readPiece(f.host, f.host, 0, 10), /Not a file in this folder/);
    fs.mkdirSync(path.join(f.host, 'sub'));
    await assert.rejects(readPiece(f.host, path.join(f.host, 'sub'), 0, 10), /Only files/);
    await assert.rejects(readPiece(f.host, path.join(f.host, 'gone.txt'), 0, 10), /no longer on the host/);
    for (const [offset, length] of [[-1, 10], [0, 2 * 1024 * 1024], [0.5, 10], ['0', 10]]) {
      await assert.rejects(readPiece(f.host, file, offset, length), /Not a valid piece/);
    }
    await assert.rejects(readPiece(f.host, 'a.bin', 0, 10), /Not a file in this folder/, 'only absolute paths');
  } finally { f.done(); }
});

test('a download arrives whole, under a free name, and leaves nothing else', async () => {
  const f = fixture();
  try {
    const data = crypto.randomBytes(1_000_000 + 123);
    fs.writeFileSync(path.join(f.host, 'photo.jpg'), data);
    fs.writeFileSync(path.join(f.host, 'empty.txt'), '');
    const c = client(f);
    const first = c.downloads.start('window', path.join(f.host, 'photo.jpg'));
    assert.equal(first.name, 'photo.jpg');
    const done = await c.finished(first.id);
    assert.equal(done.state, 'done');
    assert.equal(done.path, path.join(f.saved, 'photo.jpg'));
    assert.deepEqual(fs.readFileSync(done.path), data);
    const progress = c.events.filter(e => e.id === first.id && e.state === 'progress');
    assert(progress.length >= 1 && progress[0].size === data.length);
    assert.equal(c.downloads.saved(first.id), done.path);

    // The same name again: "photo (1).jpg", then "photo (2).jpg"; the first is untouched.
    for (const expected of ['photo (1).jpg', 'photo (2).jpg']) {
      const again = await c.finished(c.downloads.start('window', path.join(f.host, 'photo.jpg')).id);
      assert.equal(path.basename(again.path), expected);
      assert.deepEqual(fs.readFileSync(again.path), data);
    }
    const empty = await c.finished(c.downloads.start('window', path.join(f.host, 'empty.txt')).id);
    assert.equal(empty.state, 'done');
    assert.equal(fs.statSync(empty.path).size, 0);
    assert.deepEqual(files(f.saved), ['empty.txt', 'photo (1).jpg', 'photo (2).jpg', 'photo.jpg']);
  } finally { f.done(); }
});

test('a large download keeps a bounded number of pieces in flight', async () => {
  const f = fixture();
  try {
    const data = crypto.randomBytes(24 * 1024 * 1024);
    fs.writeFileSync(path.join(f.host, 'big.bin'), data);
    const c = client(f, { piece: 64 * 1024, hook: () => delay(2) });
    const done = await c.finished(c.downloads.start('window', path.join(f.host, 'big.bin')).id);
    assert.equal(done.state, 'done');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(done.path)).digest('hex'),
      crypto.createHash('sha256').update(data).digest('hex'));
    assert(c.most() > 1, 'a fast link should fetch several pieces at once');
    assert(c.most() <= 8, 'never more than 8 pieces at once, so memory stays flat');
  } finally { f.done(); }
});

test('cancel, a dropped connection, or a file changing on the host leave no partial file', async () => {
  const f = fixture();
  try {
    const file = path.join(f.host, 'video.mp4');
    fs.writeFileSync(file, crypto.randomBytes(2 * 1024 * 1024));

    // Cancel while pieces are on their way.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let c = client(f, { hook: offset => (offset >= 256 * 1024 ? gate : delay(1)) });
    let { id } = c.downloads.start('window', file);
    while (!c.events.some(e => e.id === id && e.state === 'progress')) await delay(5);
    await delay(50);
    const cancelled = c.downloads.cancel(id);
    release();
    assert.equal(await cancelled, true);
    assert.equal(c.events.filter(e => e.id === id).at(-1).state, 'cancelled');
    assert(!c.events.some(e => e.id === id && e.state === 'done'));
    assert.deepEqual(files(f.saved), []);

    // The connection drops on the fourth piece.
    c = client(f, { hook: offset => { if (offset >= 3 * 64 * 1024) throw new Error('Work Remote disconnected.'); } });
    ({ id } = c.downloads.start('window', file));
    let end = await c.finished(id);
    assert.equal(end.state, 'failed');
    assert.equal(end.error, 'Work Remote disconnected.');
    assert.deepEqual(files(f.saved), []);

    // The file changes on the host halfway.
    c = client(f, { hook: async offset => { if (offset === 5 * 64 * 1024) fs.appendFileSync(file, 'more'); } });
    ({ id } = c.downloads.start('window', file));
    end = await c.finished(id);
    assert.equal(end.state, 'failed');
    assert.match(end.error, /changed on the host/);
    assert.deepEqual(files(f.saved), []);

    // A window that closes stops its downloads without messages.
    c = client(f, { hook: () => delay(20) });
    ({ id } = c.downloads.start('closing window', file));
    await delay(30);
    await c.downloads.cancelWindow('closing window');
    assert(!c.events.some(e => e.id === id && ['done', 'failed', 'cancelled'].includes(e.state)));
    assert.deepEqual(files(f.saved), []);
  } finally { f.done(); }
});

test('names from the host are made safe, and a window runs at most three downloads', async () => {
  assert.equal(safeName('C:\\work\\report.pdf'), 'report.pdf');
  assert.equal(safeName('/home/x/notes.txt'), 'notes.txt');
  assert.equal(safeName('a:b*c?.txt'), 'a_b_c_.txt');
  assert.equal(safeName('CON.txt'), '_CON.txt');
  assert.equal(safeName('trailing. '), 'trailing');
  assert.equal(safeName(''), 'download');
  assert.equal(safeName('..'), 'download');
  const long = safeName('x'.repeat(300) + '.tar.gz');
  assert(long.length <= 180 && long.endsWith('.gz'));

  const f = fixture();
  try {
    const file = path.join(f.host, 'slow.bin');
    fs.writeFileSync(file, crypto.randomBytes(512 * 1024));
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const c = client(f, { hook: () => gate });
    const ids = [1, 2, 3].map(() => c.downloads.start('window', file).id);
    assert.throws(() => c.downloads.start('window', file), /3 downloads are already running/);
    assert.doesNotThrow(() => ids.push(c.downloads.start('another window', file).id));
    release();
    for (const id of ids) assert.equal((await c.finished(id)).state, 'done');
    assert.deepEqual(files(f.saved), ['slow (1).bin', 'slow (2).bin', 'slow (3).bin', 'slow.bin']);
  } finally { f.done(); }
});
