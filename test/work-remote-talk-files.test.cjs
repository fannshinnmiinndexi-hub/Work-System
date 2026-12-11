'use strict';

// Files in Work Remote's chat (work/electron/remote-talk-files.cjs), the host's end and the PC in
// control's wired together in one process: the host reads only what it offered, and only until it was
// fetched; both ways save the file whole in the receiving PC's folder; more than three at once wait
// their turn; one waiting can be cancelled, and the host hears so.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { createTalkFiles } = require('../work/electron/remote-talk-files.cjs');

const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function until(check, why, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await check(); if (v) return v; await delay(20); }
  throw new Error(why);
}

function pair() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-talk-files-'));
  const dirs = Object.fromEntries(['hostIn', 'clientIn', 'hostFiles', 'clientFiles', 'temp'].map(n => [n, path.join(tmp, n)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const side = () => ({ lines: [], states: new Map() });
  const H = side(), C = side();
  const hostRecord = {}, clientRecord = {};
  const changes = (S) => (record, id, patch) => {
    const line = S.lines.find(l => l.file?.id === id);
    if (line) Object.assign(line.file, patch);
    S.states.set(id, { ...(S.states.get(id) || {}), ...patch });
  };
  let client;
  const host = createTalkFiles({
    call: () => { throw new Error('The host calls no one.'); },
    tell: (_record, line) => { const copy = { ...line, file: { ...line.file, state: 'progress', received: 0 } }; C.lines.push(copy); client.fetch(clientRecord, copy.file); },
    heard: (_record, line) => H.lines.push(line), changed: changes(H), folder: () => dirs.hostIn, temp: dirs.temp,
  });
  client = createTalkFiles({
    call: (_record, name, args) => host.hostAction(hostRecord, name, args),
    tell: () => { throw new Error('The PC in control tells through calls.'); },
    heard: (_record, line) => C.lines.push(line), changed: changes(C), folder: () => dirs.clientIn, temp: dirs.temp,
  });
  return { tmp, dirs, H, C, host, client, hostRecord, clientRecord };
}

test('Work Remote chat files: both ways, whole, in the receiving PC’s folder', async () => {
  const p = pair();
  try {
    const big = path.join(p.dirs.clientFiles, 'big.bin');
    fs.writeFileSync(big, randomBytes(1024 * 1024 + 7)); // several pieces
    p.client.send(p.clientRecord, 'control', [big]);
    const id = await until(() => p.C.lines.find(l => l.file?.name === 'big.bin')?.file.id, 'No line for the file sent.');
    await until(() => p.C.states.get(id)?.state === 'done' && p.H.states.get(id)?.state === 'done', 'The upload did not finish on both sides.');
    assert.equal(sha(path.join(p.dirs.hostIn, 'big.bin')), sha(big));
    assert.equal(p.H.lines.find(l => l.file?.id === id).side, 'control');

    const report = path.join(p.dirs.hostFiles, 'report.txt');
    fs.writeFileSync(report, 'from the host');
    const [offer] = p.host.send(p.hostRecord, 'host', [report]);
    await until(() => p.C.states.get(offer)?.state === 'done' && p.H.states.get(offer)?.state === 'done', 'The host’s file did not arrive.');
    assert.equal(fs.readFileSync(path.join(p.dirs.clientIn, 'report.txt'), 'utf8'), 'from the host');
    // Fetched: the offer ends. Nothing else of the host's can be read either.
    await assert.rejects(p.host.hostAction(p.hostRecord, 'talk:piece', [offer, 0, 10]), /no longer offered/);
    await assert.rejects(p.host.hostAction(p.hostRecord, 'talk:piece', ['0'.repeat(32), 0, 10]), /no longer offered/);
    await assert.rejects(p.host.hostAction(p.hostRecord, 'talk:piece', ['../etc', 0, 10]), /Not a file of this chat/);
    // A folder isn't sent.
    assert.throws(() => p.host.send(p.hostRecord, 'host', [p.dirs.hostFiles]), /is a folder/);
    // A pasted picture is kept, then sent.
    await p.client.paste(p.clientRecord, 'control', Buffer.from('not really a png').toString('base64'), 'image/png');
    await until(() => fs.readdirSync(p.dirs.hostIn).some(n => /^Pasted image .*\.png$/.test(n)), 'The pasted picture did not arrive.');
  } finally {
    fs.rmSync(p.tmp, { recursive: true, force: true });
  }
});

test('Work Remote chat files: more than three wait their turn; one waiting can be cancelled', async () => {
  const p = pair();
  try {
    const files = Array.from({ length: 6 }, (_, i) => {
      const f = path.join(p.dirs.hostFiles, `file ${i}.bin`);
      fs.writeFileSync(f, randomBytes(400 * 1024));
      return f;
    });
    const ids = p.host.send(p.hostRecord, 'host', files);
    assert.equal(ids.length, 6);
    // The last one is still waiting: cancelled from the PC in control, the host hears it.
    assert.equal(await p.client.cancel(p.clientRecord, 'control', ids[5]), true);
    await until(() => p.H.states.get(ids[5])?.state === 'cancelled', 'The host was not told of the cancel.');
    await until(() => ids.slice(0, 5).every(id => p.C.states.get(id)?.state === 'done'), 'Not all of the files arrived (the next started before the last let go of its place?).');
    for (const f of files.slice(0, 5)) assert.equal(sha(path.join(p.dirs.clientIn, path.basename(f))), sha(f));
    assert.equal(fs.existsSync(path.join(p.dirs.clientIn, 'file 5.bin')), false);
    assert.equal(p.C.states.get(ids[5]).state, 'cancelled');
  } finally {
    fs.rmSync(p.tmp, { recursive: true, force: true });
  }
});
