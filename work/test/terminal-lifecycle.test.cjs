'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('a shell that prints and exits before attach delivers both events once, to its tab only', () => {
  const handlers = new Map(), sent = [];
  const p = { _agent: {}, onData(cb) { cb('ready'); }, onExit(cb) { cb({ exitCode: 7 }); } };
  const owner = { id: 1, isDestroyed: () => false, send: (...args) => sent.push(args) };
  const load = Module._load;
  try {
    Module._load = function (name, ...args) {
      if (name === 'electron') return { BrowserWindow: { fromWebContents: sender => sender } };
      if (name === '@lydell/node-pty') return { spawn: () => p };
      return load.call(this, name, ...args);
    };
    const register = (name, fn) => handlers.set(name, fn);
    require('../electron/terminals.cjs').startTerminals({
      handleWork: register, onWork: register, ownRecord: e => ({ win: e.sender }), env: () => ({}),
    });
  } finally { Module._load = load; }
  const event = { sender: owner };
  const { id } = handlers.get('pty:spawn')(event, { waitForAttach: true });
  const attach = handlers.get('pty:attach');
  attach({ sender: { id: 2 } }, id);
  assert.deepEqual(sent, []);
  attach(event, id);
  attach(event, id);
  assert.deepEqual(sent, [['pty:data', id, 'ready'], ['pty:exit', id, 7]]);
});

test('keeps valid clipboard PNGs only for their owning terminal', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { pasteImages } = require('../electron/paste-images.cjs');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'work-paste-test-'));
  const store = pasteImages({ dir });
  t.after(() => { store.close(); fs.rmdirSync(dir); });
  const png = fs.readFileSync(path.join(__dirname, '../build/work-icon-v3.png'));
  const item = data => ({ getType: async type => {
    assert.equal(type, 'image/png');
    return new Blob([data]);
  } });
  assert.equal(await store.save(item('not a PNG')), null);
  const file = await store.save(item(png));
  assert.equal(path.dirname(file), dir);
  assert.deepEqual(fs.readFileSync(file), png);
  // Bytes from the PC in control (Work Remote): the same checks.
  assert.equal(await store.saveBytes(Buffer.from('not a PNG')), null);
  assert.equal(await store.saveBytes('a string'), null);
  const sent = await store.saveBytes(png);
  assert.deepEqual(fs.readFileSync(sent), png);
  store.close();
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(sent), false);
  assert.equal(await store.save(item(png)), null);
  assert.equal(await store.saveBytes(png), null);
});

// Her report, 2026-12-11: a Chat message's 9th image was "Couldn't attach" (8 at most). A terminal's
// store still keeps 8; Chat's takes as many as it's given room for, by count and by bytes, and a file
// gone gives its room back.
test('pasted images: a terminal keeps 8 at once, Chat as many as its limits allow', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { pasteImages } = require('../electron/paste-images.cjs');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'work-paste-test-'));
  const png = fs.readFileSync(path.join(__dirname, '../build/work-icon-v3.png'));
  const terminal = pasteImages({ dir });
  const chat = pasteImages({ dir, files: 20, bytes: png.length * 15 });
  const short = pasteImages({ dir, lifetime: 150, files: 2 });
  t.after(() => { terminal.close(); chat.close(); short.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const terminalFiles = [];
  for (let i = 0; i < 9; i++) terminalFiles.push(await terminal.saveBytes(png));
  assert.equal(terminalFiles.filter(Boolean).length, 8, 'A terminal keeps 8 at once.');
  // Saved at once, as a remote PC's could be: 15 fit the bytes, the rest are refused.
  const chatFiles = await Promise.all(Array.from({ length: 18 }, () => chat.saveBytes(png)));
  assert.equal(chatFiles.filter(Boolean).length, 15, 'Chat keeps what its bytes allow.');
  assert.equal(new Set(chatFiles.filter(Boolean)).size, 15);
  // A file gone after its minute (here 150 ms) gives its room back.
  assert.ok(await short.saveBytes(png)); assert.ok(await short.saveBytes(png));
  assert.equal(await short.saveBytes(png), null);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(await short.saveBytes(png), 'No room once the first files were gone.');
  // Refused ones leave nothing behind: in the folder, only the files kept.
  assert.equal(fs.readdirSync(dir).length, 8 + 15 + 1);
});
