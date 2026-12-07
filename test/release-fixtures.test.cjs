'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { copyPayload } = require('../scripts/memory-payload.cjs');

test('vendor refresh rejects an unverified asset before touching source or installed vendor files', () => {
  const root = newRuntimeFixture('vendor-sync-'), source = path.join(root, 'source'), target = path.join(root, 'target');
  const name = Object.keys(require('../scripts/memory-payload.json').vendor)[0];
  for (const dir of [source, target]) fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(source, name), 'not the approved asset');
  fs.writeFileSync(path.join(target, name), 'kept');
  fs.writeFileSync(path.join(target, 'local-notes.md'), 'untracked work');
  assert.throws(() => copyPayload(source, target, true), /checksum mismatch/);
  assert.equal(fs.readFileSync(path.join(target, name), 'utf8'), 'kept');
  assert.equal(fs.readFileSync(path.join(target, 'local-notes.md'), 'utf8'), 'untracked work');
});

test('only the successful child removes its own test profile', () => {
  const root = newRuntimeFixture('profile-cleanup-'), exe = path.join(root, 'stub.exe');
  fs.writeFileSync(exe, '');
  const allocate = code => {
    const result = spawnSync(process.execPath, ['-e',
      'console.log(require(process.argv[1]).newTestProfile(process.argv[2])); process.exitCode = Number(process.argv[3]);',
      require.resolve('../scripts/test-runtime.cjs'), exe, String(code)], { encoding: 'utf8' });
    assert.equal(result.status, code, result.stderr);
    const id = result.stdout.trim(); assert.match(id, /^[a-f0-9-]{36}$/);
    return path.join(root, '.mini-browser', 'tests', id);
  };
  const failed = allocate(1);
  assert.equal(fs.existsSync(allocate(0)), false);
  assert.equal(fs.existsSync(failed), true);
});
