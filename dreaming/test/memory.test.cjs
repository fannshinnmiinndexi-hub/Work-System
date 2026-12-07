'use strict';
// Dreaming's way to the memory (dreaming/electron/memory.cjs), on the fake memory system in
// dreaming/test/fixture. Needs Python on PATH (or PYTHON); skipped without it.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createMemory, checkFolder, checkPython, CALLS } = require('../electron/memory.cjs');

function findPython() {
  if (process.env.PYTHON && fs.existsSync(process.env.PYTHON)) return process.env.PYTHON;
  try { return execFileSync('where', ['python'], { encoding: 'utf8' }).split(/\r?\n/).find(p => /python\.exe$/i.test(p) && !/WindowsApps/i.test(p)); } catch { return undefined; }
}
const python = findPython();
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dreaming-memory-'));
  fs.cpSync(path.join(__dirname, 'fixture'), dir, { recursive: true });
  return dir;
}

test('a memory folder holds bin/memtool.py, also as the .dreaming inside a folder', () => {
  const dir = fixture();
  assert.equal(checkFolder(dir).folder, dir);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dreaming-parent-'));
  fs.cpSync(dir, path.join(parent, '.dreaming'), { recursive: true });
  assert.equal(checkFolder(parent).folder, path.join(parent, '.dreaming'));
  assert.match(checkFolder(os.tmpdir()).error, /no memory system/);
  assert.ok(checkFolder('relative\\path').error);
  assert.ok(checkFolder(undefined).error);
});

test('every call the pages make and the memory system answers is on the list', () => {
  const src = path.join(__dirname, '..', 'src');
  const files = fs.readdirSync(src, { recursive: true }).filter(f => f.endsWith('.js')).map(f => fs.readFileSync(path.join(src, f), 'utf8'));
  const used = new Set(files.flatMap(t => [...t.matchAll(/\b(?:call|act)\((?:[^,()]*,\s*)?'([a-z/-]+)'/g)].map(m => m[1])));
  const api = fs.readFileSync(path.join(__dirname, '..', '..', 'memory-system', 'memsys', 'api.py'), 'utf8');
  const served = new Set([...api.slice(api.indexOf('\nGET = {')).matchAll(/"([a-z/-]+)":/g)].map(m => m[1]));
  assert.ok(used.has('suggestions') && used.has('suggestion/decide'));
  for (const name of used) {
    assert.ok(CALLS.has(name), `${name} is called by a page but not on memory.cjs's list`);
    assert.ok(served.has(name === 'evaluate/run' ? 'evaluate' : name), `${name} is called by a page but the memory system has no such call`);
  }
});

test('only a Python executable is accepted', () => {
  assert.equal(checkPython('C:\\Windows\\System32\\cmd.exe'), false);
  assert.equal(checkPython('python.exe'), false);
  if (python) assert.equal(checkPython(python), true);
});

test('calls go through the pipe; names off the list never reach it', { skip: !python && 'no Python' }, async () => {
  const dir = fixture();
  const states = [];
  const memory = createMemory({ folder: dir, python, onState: s => states.push(s) });
  try {
    const [status, person] = await Promise.all([memory.call('status', {}), memory.call('person', { slug: 'mira' })]);
    assert.equal(status.fixes, 1);
    assert.equal(person.also[0], '米拉');
    assert.deepEqual(states.at(-1), { ok: true });
    await assert.rejects(memory.call('crash', {}), /No crash/);
    await assert.rejects(memory.call('status', [1]), /Not a call/);
    await assert.rejects(memory.call('milestones/history', {}), /has no milestones\/history/); // on the list, but this memory has no such call
    await memory.call('person/archive', { slug: 'mira', archived: true });
    const writes = fs.readFileSync(path.join(dir, 'writes.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(writes, [{ call: 'person/archive', args: { slug: 'mira', archived: true } }]);
    assert.ok(!CALLS.has('crash'));
  } finally { memory.stop(); }
  await assert.rejects(memory.call('status', {}), /closed/);
});

test('a folder whose program does not start says why', { skip: !python && 'no Python' }, async () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'bin', 'memtool.py'), 'raise SystemExit("broken on purpose")\n');
  const memory = createMemory({ folder: dir, python });
  await assert.rejects(memory.call('status', {}), /broken on purpose/);
  memory.stop();
});

test('a pipe that never says ready times out rather than hanging startup', { skip: !python && 'no Python' }, async () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'bin', 'memtool.py'), 'import time\ntime.sleep(60)\n');
  const memory = createMemory({ folder: dir, python, startupTimeout: 150 });
  try { await assert.rejects(memory.call('status', {}), /did not start in time/); }
  finally { memory.stop(); }
});

test('a ready pipe bounds read and write requests it cannot answer', { skip: !python && 'no Python' }, async () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'bin', 'memtool.py'), [
    'import sys',
    'print(\'{"ready":true}\', flush=True)',
    'for line in sys.stdin: pass',
    '',
  ].join('\n'));
  const memory = createMemory({ folder: dir, python, requestTimeout: 100, longTimeout: 100 });
  try {
    await assert.rejects(memory.call('status'), /did not answer in time/);
    await assert.rejects(memory.call('person/archive', { slug: 'mira' }), /check whether it completed/);
  } finally { memory.stop(); }
});

test('memory setup rolls back a failed write and recovers a stopped update on retry', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dreaming-upgrade-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'bundle'), memory = path.join(root, 'memory');
  for (const dir of [source, memory, path.join(memory, 'store')]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(source, 'a.txt'), 'new code');
  fs.writeFileSync(path.join(source, 'b.txt'), 'new file');
  fs.writeFileSync(path.join(source, 'c.txt'), 'more new code');
  fs.writeFileSync(path.join(memory, 'a.txt'), 'old code');
  fs.writeFileSync(path.join(memory, 'c.txt'), 'more old code');
  fs.writeFileSync(path.join(memory, 'store', 'keep.txt'), 'memory data');
  const updater = require.resolve('../electron/memory-setup.cjs');
  const run = mode => spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs'), path = require('node:path');
    const [updater, memory, mode] = process.argv.slice(1);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === path.join(memory, 'c.txt') && from.includes(path.sep + 'new' + path.sep)) {
        if (mode === 'stop') process.exit(77);
        if (mode === 'fail') throw new Error('fixture write failure');
      }
      return rename(from, to);
    };
    try { console.log(JSON.stringify(require(updater).updateCode(memory))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `, updater, memory, mode], { env: { ...process.env, DREAMING_SETUP_SYSTEM: source }, encoding: 'utf8' });
  const original = () => {
    assert.equal(fs.readFileSync(path.join(memory, 'a.txt'), 'utf8'), 'old code');
    assert.equal(fs.readFileSync(path.join(memory, 'c.txt'), 'utf8'), 'more old code');
    assert.ok(!fs.existsSync(path.join(memory, 'b.txt')));
    assert.equal(fs.readFileSync(path.join(memory, 'store', 'keep.txt'), 'utf8'), 'memory data');
  };
  const failed = run('fail');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /fixture write failure/);
  original();
  const stopped = run('stop');
  assert.equal(stopped.status, 77, stopped.stderr);
  assert.equal(fs.readFileSync(path.join(memory, 'a.txt'), 'utf8'), 'new code');
  assert.ok(fs.existsSync(path.join(memory, 'b.txt')));
  assert.equal(run('fail').status, 1, 'retry first restores the originals, so a second failure rolls back to them');
  original();
  const succeeded = run('success');
  assert.equal(succeeded.status, 0, succeeded.stderr);
  const result = JSON.parse(succeeded.stdout);
  assert.equal(result.changed, 3);
  assert.equal(fs.readFileSync(path.join(result.backup, 'a.txt'), 'utf8'), 'old code');
  assert.equal(fs.readFileSync(path.join(memory, 'store', 'keep.txt'), 'utf8'), 'memory data');
});
