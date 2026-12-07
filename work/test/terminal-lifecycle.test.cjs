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
