'use strict';

// Work Remote previews (remote-preview.cjs): the work-remote-file: answers, with byte ranges, read
// from the host piece by piece (file-pieces.cjs, through a fake connection). Temporary folders only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const test = require('node:test');
const { readPiece } = require('../work/electron/file-pieces.cjs');
const { createPreviews, typeOf, PAGE_TYPES } = require('../work/electron/remote-preview.cjs');

const request = (url, headers = {}, method = 'GET') => ({ url, method, headers: new Headers(headers) });
const bytesOf = async response => Buffer.from(await response.arrayBuffer());

function fixture() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'work-remote-preview-'));
  return { dir, done: () => {
    if (!path.basename(dir).startsWith('work-remote-preview-')) throw new Error('Fixture path changed');
    fs.rmSync(dir, { recursive: true, force: true });
  } };
}

test('a preview answers whole files and byte ranges, piece by piece', async () => {
  const f = fixture();
  try {
    const video = path.join(f.dir, 'clip.webm');
    const data = crypto.randomBytes(700 * 1024 + 5);
    fs.writeFileSync(video, data);
    const calls = [];
    let live = true;
    const previews = createPreviews({
      piece: 64 * 1024,
      alive: () => live,
      fetch: (_record, file, offset, length) => { calls.push([offset, length]); return readPiece(f.dir, file, offset, length); },
    });
    const url = previews.url('window', video);
    assert.match(url, /^work-remote-file:\/\/[0-9a-f]{32}\/[A-Za-z0-9_-]+\/clip\.webm$/);
    assert.equal(previews.url('window', video), url, 'one address per window and session');
    assert.equal(previews.url('window', path.join(f.dir, 'notes.txt')), null, 'only the kinds Work previews');

    let response = await previews.handle(request(url));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'video/webm');
    assert.equal(response.headers.get('content-length'), String(data.length));
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(await bytesOf(response), data);
    assert(calls.every(([, length]) => length <= 64 * 1024), 'never more than a piece per call');

    // A seek: only the pieces it needs.
    calls.length = 0;
    response = await previews.handle(request(url, { range: 'bytes=600000-600099' }));
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), `bytes 600000-600099/${data.length}`);
    assert.deepEqual(await bytesOf(response), data.subarray(600000, 600100));
    assert.deepEqual(calls, [[0, 0], [600000, 100]]);
    response = await previews.handle(request(url, { range: 'bytes=700000-' }));
    assert.deepEqual(await bytesOf(response), data.subarray(700000));
    response = await previews.handle(request(url, { range: 'bytes=-10' }));
    assert.equal(response.headers.get('content-range'), `bytes ${data.length - 10}-${data.length - 1}/${data.length}`);
    assert.deepEqual(await bytesOf(response), data.subarray(-10));
    response = await previews.handle(request(url, { range: `bytes=${data.length}-` }));
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), `bytes */${data.length}`);
    response = await previews.handle(request(url, {}, 'HEAD'));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');

    // A cancelled stream stops asking for pieces.
    calls.length = 0;
    response = await previews.handle(request(url));
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert(calls.length <= 5, 'a cancelled preview went on fetching: ' + calls.length);

    // The file changes while it streams: the stream fails rather than mixing two versions.
    response = await previews.handle(request(url));
    fs.appendFileSync(video, 'more');
    await assert.rejects(bytesOf(response), /changed on the host|terminated/);

    // Another token, a session that ended, or a forgotten window: nothing.
    assert.equal((await previews.handle(request(url.replace(/\/\/[0-9a-f]+\//, '//' + '0'.repeat(32) + '/')))).status, 404);
    live = false;
    assert.equal((await previews.handle(request(url))).status, 404);
    live = true;
    previews.forget('window');
    assert.equal((await previews.handle(request(url))).status, 404);
    assert.notEqual(previews.url('window', video), url, 'a new session, a new address');
  } finally { f.done(); }
});

test('a preview refuses other kinds of file, other methods and the host’s refusals', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.dir, 'secret.env'), 'KEY=1');
    fs.writeFileSync(path.join(f.dir, 'empty.mp3'), '');
    const previews = createPreviews({ alive: () => true, fetch: (_r, file, offset, length) => readPiece(path.join(f.dir, 'shared'), file, offset, length) });
    fs.mkdirSync(path.join(f.dir, 'shared'));
    fs.writeFileSync(path.join(f.dir, 'shared', 'song.mp3'), 'ID3');
    const token = new URL(previews.url('window', path.join(f.dir, 'shared', 'song.mp3'))).hostname;
    const address = file => `work-remote-file://${token}/${Buffer.from(file).toString('base64url')}/x`;
    let response = await previews.handle(request(address(path.join(f.dir, 'secret.env'))));
    assert.equal(response.status, 404);
    assert.match(await response.text(), /isn’t previewed/);
    response = await previews.handle(request(address(path.join(f.dir, 'empty.mp3'))));
    assert.equal(response.status, 404);
    assert.match(await response.text(), /Not a file in this folder/, 'the host keeps to its folder');
    assert.equal((await previews.handle(request(address(path.join(f.dir, 'shared', 'song.mp3')), {}, 'POST'))).status, 405);
    assert.equal((await previews.handle(request(`work-remote-file://${token}/not*base64/x.mp3`))).status, 404);
    response = await previews.handle(request(address(path.join(f.dir, 'shared', 'song.mp3'))));
    assert.equal(response.headers.get('content-type'), 'audio/mpeg');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), 'ID3');
    for (const [file, type] of [['a.PNG', 'image/png'], ['b.jpeg', 'image/jpeg'], ['c.pdf', 'application/pdf'], ['d.mp4', 'video/mp4'],
      ['e.wav', 'audio/wav'], ['f.svg', null], ['g.html', null], ['h', null]]) assert.equal(typeOf(file), type, file);
  } finally { f.done(); }
});

test('the host’s local pages: addresses under its folder, so relative links resolve, and nothing outside', async () => {
  const f = fixture();
  try {
    const root = path.join(f.dir, 'site');
    fs.mkdirSync(path.join(root, 'css'), { recursive: true });
    fs.writeFileSync(path.join(root, 'index.html'), '<link rel="stylesheet" href="css/main.css"><h1>Home</h1>');
    fs.writeFileSync(path.join(root, 'css', 'main.css'), 'h1 { color: teal }');
    fs.writeFileSync(path.join(f.dir, 'outside.html'), 'not shared');
    const pages = createPreviews({ alive: () => true, types: PAGE_TYPES, root: () => root,
      fetch: (_r, file, offset, length) => readPiece(root, file, offset, length) });
    const page = pages.url('window', path.join(root, 'index.html'));
    assert.match(page, /^work-remote-file:\/\/[0-9a-f]{32}\/index\.html$/);
    assert.equal(pages.url('window', path.join(f.dir, 'outside.html')), null, 'only files in the host’s folder');
    let response = await pages.handle(request(page));
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await response.text(), /<h1>Home<\/h1>/);
    // The stylesheet's relative address, as the browser resolves it.
    const css = new URL('css/main.css', page).href;
    response = await pages.handle(request(css));
    assert.equal(response.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.equal(await response.text(), 'h1 { color: teal }');
    assert.equal(pages.file('window', css), path.join(root, 'css', 'main.css'), 'the address bar shows the host’s file');
    // A folder address means its index.html.
    assert.match(await (await pages.handle(request(new URL('./', page).href))).text(), /Home/);
    // Ways out of the folder lead nowhere.
    const token = new URL(page).hostname;
    for (const way of ['%2e%2e/outside.html', '..%5Coutside.html', 'css/..%2F..%2Foutside.html', 'C%3A%5Cx.html']) {
      response = await pages.handle(request(`work-remote-file://${token}/${way}`));
      assert.equal(response.status, 404, way);
      assert.doesNotMatch(await response.text(), /not shared/, way);
    }
    assert.equal(pages.file('another window', page), null);
  } finally { f.done(); }
});
