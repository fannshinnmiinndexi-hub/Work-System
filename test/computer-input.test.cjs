'use strict';
// Computer use's real input (mcp/work-desktop.cs) in a fixture window: clicks, typing in any
// language, keys, and password fields refused. THIS MOVES THE REAL POINTER AND TYPES for a few
// seconds: run it only while nobody is using the PC (or in a disposable account), and don't touch
// the mouse or keyboard meanwhile, or the watch test sees it. `npm.cmd run test:computer-input`.
// The stops by her own mouse and keyboard can't be tested here (Windows marks all sent input as
// sent), so they're checked by hand: see computer-use-plan.md.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { compileDesktop } = require('../scripts/compile-mcp.cjs');
const { createHelper } = require('../work/electron/computer-helper.cjs');

const dir = newRuntimeFixture('computer-input-');
const children = [];
const events = [];
let helper, A, output = '';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(50);
  }
}

before(async () => {
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  compileDesktop(path.join(dir, 'work-desktop.exe'));
  execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + path.join(dir, 'desktop-fixture.exe'), path.join(__dirname, 'fixtures', 'desktop-fixture.cs')], { stdio: 'inherit', windowsHide: true });
  helper = createHelper(path.join(dir, 'work-desktop.exe'), { onEvent: event => events.push(event) });
  const child = spawn(path.join(dir, 'desktop-fixture.exe'), ['Computer input fixture', '#2368ac', '80', '80', '560', '380'], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  child.stdout.on('data', data => { output += data; });
  const hwnd = await until(() => Number(/ready (\d+)/.exec(output)?.[1]) || 0, 'The fixture did not show.', 30000);
  await delay(500);
  A = (await helper.request('windows')).windows.find(w => w.hwnd === hwnd);
});

after(() => {
  helper?.close();
  for (const child of children) try { child.kill(); } catch {}
});

const allow = () => ({ allow: [A.exe], hidePids: [] });
async function controls() {
  const { elements } = await helper.request('inspect', { hwnd: A.hwnd });
  return {
    centre(name) {
      const e = elements.find(x => x.name === name);
      return { x: e.rect[0] + Math.round(e.rect[2] / 2), y: e.rect[1] + Math.round(e.rect[3] / 2) };
    },
    value: name => elements.find(x => x.name === name)?.value,
  };
}

test('a click presses the button and names what it hit', async () => {
  await helper.request('watch', { on: true, reset: true });
  const ui = await controls();
  const click = await helper.request('pointer', { op: 'click', ...ui.centre('Fixture action'), ...allow() });
  assert.equal(click.done, true);
  assert.deepEqual([click.hit.role, click.hit.name], ['Button', 'Fixture action']);
  await until(() => /clicked/.test(output), 'The button did not run its click handler.');
});

test('typing reaches the focused field in any language; keys edit it', async () => {
  const ui = await controls();
  await helper.request('pointer', { op: 'click', ...ui.centre('Fixture note'), ...allow() });
  assert.equal((await helper.request('key', { chords: [{ mods: [0x11], char: 'a' }], ...allow() })).done, true);
  const typed = await helper.request('type', { text: 'Hello 你好, Fangxin!!', ...allow() });
  assert.equal(typed.typed, 'Hello 你好, Fangxin!!'.length);
  await until(async () => (await controls()).value('Fixture note') === 'Hello 你好, Fangxin!!', 'The text did not arrive.');
  await helper.request('key', { chords: [{ mods: [], vk: 0x08 }, { mods: [], vk: 0x08 }], ...allow() });
  await until(async () => (await controls()).value('Fixture note') === 'Hello 你好, Fangxin', 'BackSpace did not edit the text.');
});

test('a password field takes no typing, only keys that move', async () => {
  const ui = await controls();
  const click = await helper.request('pointer', { op: 'click', ...ui.centre('Fixture password'), ...allow() });
  assert.equal(click.hit.password, true);
  assert.equal((await helper.request('type', { text: 'leak', ...allow() })).refused, 'password');
  assert.equal((await helper.request('key', { chords: [{ mods: [], char: 'x' }], textual: true, ...allow() })).refused, 'password');
  assert.equal((await helper.request('key', { chords: [{ mods: [], vk: 0x09 }], textual: false, ...allow() })).done, true, 'Tab moves on');
  // Nor when a Tab in the text leads into it.
  await helper.request('pointer', { op: 'click', ...ui.centre('Fixture note'), ...allow() });
  const into = await helper.request('type', { text: 'a\tleak', ...allow() });
  assert.deepEqual([into.refused, into.typed], ['password', 2]);
});

// Windows 11's Notepad looks each character up late: sent ahead, they turned into copies of the last.
test('Notepad gets every character as typed', { timeout: 120000 }, async t => {
  const notepads = async () => (await helper.request('windows')).windows.filter(w => /\\notepad\.exe$/i.test(w.exe));
  if ((await notepads()).length) return t.skip('Notepad is open: close it first, so the test stays out of its tabs.');
  const name = 'work-typing-' + process.pid + '.txt', file = path.join(dir, name);
  fs.writeFileSync(file, '');
  spawn('notepad.exe', [file], { stdio: 'ignore' }).unref();
  const pad = await until(async () => (await notepads()).find(w => w.title.includes(name)), 'Notepad did not show the test file.', 20000);
  const use = { allow: [pad.exe], hidePids: [], bring: pad.hwnd };
  const press = (...chords) => helper.request('key', { chords, ...use });
  const titled = async () => (await notepads()).find(w => w.hwnd === pad.hwnd)?.title.includes(name);
  await delay(1500);
  try {
    const lines = ['Typed by the agent. 你好', 'Is this right?  "Quoted" 1122, 好好学习 😀 ok', 'The quick brown fox jumps over the lazy dog. '.repeat(8) + 'end'];
    for (let round = 0; round < 3; round++) {
      for (const text of [...lines, lines.join('\n')]) {
        assert.ok(await titled(), 'The test file is the tab in front');
        assert.equal((await press({ mods: [0x11], char: 'a' }, { mods: [], vk: 0x2E })).done, true);
        const began = Date.now();
        const typed = await helper.request('type', { text, ...use }, 60000);
        assert.deepEqual([typed.typed, typed.differs], [text.length, undefined]);
        t.diagnostic(`${text.length} characters in ${Date.now() - began} ms`);
        await press({ mods: [0x11], char: 's' });
        await until(() => fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n') === text, 'Notepad did not save what was typed: ' + JSON.stringify(fs.readFileSync(file, 'utf8')));
      }
    }
  } finally {
    // Saved and closed, so Notepad doesn't bring the test's tab back next time.
    if (await titled()) { await press({ mods: [0x11], char: 's' }); await delay(500); await press({ mods: [0x11], char: 'w' }); }
  }
});

test('a held key is released, and sent input is never taken for the user', async () => {
  const ui = await controls();
  await helper.request('pointer', { op: 'click', ...ui.centre('Fixture note'), ...allow() });
  const started = Date.now();
  await helper.request('key', { chords: [{ mods: [], vk: 0x27 }], hold: 400, ...allow() });
  assert.ok(Date.now() - started >= 380, 'Held for the time asked');
  await helper.request('pointer', { op: 'scroll', ...ui.centre('Fixture list'), direction: 'down', amount: 2, ...allow() });
  await helper.request('pointer', { op: 'drag', ...ui.centre('Fixture note'), x2: ui.centre('Fixture note').x + 40, y2: ui.centre('Fixture note').y, ...allow() });
  await delay(300);
  assert.deepEqual(events, [], 'No user event from Work\'s own input');
  await helper.request('watch', { on: false });
});
