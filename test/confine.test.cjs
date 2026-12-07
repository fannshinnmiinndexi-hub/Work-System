'use strict';
// Folder limits that hold (work/electron/confine.cjs), for Work Chat Android's accounts and Work Remote's
// shared folder: paths compared where they really are, links and junctions followed. Temporary folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { within, filesWithin, realOf, readFits, WIRE_READ } = require('../work/electron/confine.cjs');

test('inside a folder: where a path really is, a new file by its folder, case aside', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'confine-')));
  try {
    const home = path.join(root, 'Home'), out = path.join(root, 'Out');
    fs.mkdirSync(path.join(home, 'sub'), { recursive: true });
    fs.mkdirSync(out);
    fs.symlinkSync(out, path.join(home, 'door'), 'junction');
    assert.equal(within(home, home), true);
    assert.equal(within(home, path.join(home, 'sub', 'x.txt')), true, 'a file not there yet, by its folder');
    assert.equal(within(home, path.join(home, 'new', 'deeper', 'x.txt')), true);
    assert.equal(within(home.toUpperCase(), path.join(home, 'sub')), true);
    assert.equal(within(home, path.join(home, 'door')), false, 'a junction out');
    assert.equal(within(home, path.join(home, 'door', 'x.txt')), false);
    assert.equal(within(home, path.join(home, 'sub', '..', '..', 'Out')), false);
    assert.equal(within(home, root), false);
    assert.equal(within(home, 'relative\path'), false);
    // Reached through a junction to it, a folder is itself.
    fs.symlinkSync(home, path.join(root, 'alias'), 'junction');
    assert.equal(within(path.join(root, 'alias'), path.join(home, 'sub')), true);
    assert.equal(realOf(path.join(root, 'alias', 'sub', 'new.txt')).toLowerCase(), path.join(home, 'sub', 'new.txt').toLowerCase());

    assert.equal(filesWithin([home], 'fs:read', [path.join(home, 'sub', 'a.txt')]), true);
    assert.equal(filesWithin([home], 'fs:kinds', [[path.join(home, 'a'), path.join(out, 'b')]]), false, 'each of a list');
    assert.equal(filesWithin([home], 'fs:kinds', [[]]), false);
    assert.equal(filesWithin([home], 'fs:place', [path.join(home, 'a'), path.join(home, 'door'), true]), false);
    assert.equal(filesWithin([home], 'fs:rename', [path.join(home, 'a.txt'), 'b.txt']), true, 'the second is a name');
    for (const name of ['..', '.', '', '..\b', 'x/y']) assert.equal(filesWithin([home], 'fs:rename', [path.join(home, 'a.txt'), name]), false, name);
    assert.equal(filesWithin([home], 'fs:unknown', ['x']), false);
    assert.equal(filesWithin([out, home], 'fs:read', [path.join(out, 'x')]), true, 'any of the folders');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a whole file read from another device: up to 4 MB, a bigger one is downloaded instead', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'confine-read-'));
  try {
    const small = path.join(root, 'small.txt'), big = path.join(root, 'big.log');
    fs.writeFileSync(small, 'hello');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, WIRE_READ + 1);
    await readFits(small);
    await readFits(path.join(root, 'missing.txt')); // fs:read itself says it isn't there
    await assert.rejects(readFits(big), /too large to open from another device.*Download it/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
