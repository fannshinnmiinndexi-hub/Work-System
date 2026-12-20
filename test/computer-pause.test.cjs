'use strict';
// Her own mouse and keyboard only pause an agent (user-pause.cjs): computer use waits until she has been
// away for 15 seconds, sends nothing stale afterwards, and only Stop stops it. The desktop helper and
// Electron are stand-ins here, so nothing moves on this PC; the waits are real.
const assert = require('node:assert/strict');
const { test, describe } = require('node:test');
const Module = require('node:module');
const { setTimeout: delay } = require('node:timers/promises');
const { PAUSE_MS, holdFor, pausedAt, untilAway } = require('../work/electron/user-pause.cjs');

test('the rule: free 15 seconds after her last input, or still paused at the limit', async () => {
  let now = 1000, at = 900;
  const clock = { now: () => now, sleep: async ms => { now += ms; if (now < 9000) at = now; } }; // she goes on until 9000
  assert.equal(await untilAway(() => at, { limit: 60000, ...clock }), true);
  assert.ok(now - at >= PAUSE_MS && now - at < PAUSE_MS + 300, `${now - at} ms after her last input`);
  at = now;
  assert.equal(await untilAway(() => at, { limit: 5000, ...clock }), false);
  assert.equal(pausedAt(0), false);
  await assert.rejects(untilAway(() => now, { ...clock, check: () => { throw new Error('gone'); } }), /gone/);
  assert.ok(holdFor('codex.exe') < 60000, 'Codex ends a call at 60 s');
  assert.ok(holdFor('Claude.exe') > 60000);
});

function setup() {
  const sent = [], requests = [];
  let onEvent, onInput, stopClick, next = null;
  const notepad = { hwnd: 5, pid: 9, appPid: 9, exe: 'C:\\Windows\\notepad.exe', app: 'Notepad', title: 'Note', x: 0, y: 0, width: 800, height: 600, minimized: false };
  const replies = {
    windows: () => ({ windows: [notepad] }), displays: () => ({ displays: [{ x: 0, y: 0, width: 1920, height: 1080 }] }),
    'capture-window': () => ({ png: 'cG5n', x: 0, y: 0, width: 800, height: 600, regionX: 0, regionY: 0, regionWidth: 800, regionHeight: 600, frameWidth: 800, frameHeight: 600, scale: 1, hidden: [] }),
    watch: () => ({ watching: true, hooked: true }), front: () => ({}),
    inspect: () => ({ snapshot: 1, elements: [{ ref: 1, depth: 0, role: 'CheckBox', name: 'Wrap', rect: [1, 1, 5, 5] }], truncated: false }),
    act: () => ({ element: { ref: 1, depth: 0, role: 'CheckBox', name: 'Wrap', rect: [1, 1, 5, 5] } }),
    pointer: () => ({ app: 'Notepad', exe: notepad.exe }), key: () => ({ app: 'Notepad', pressed: 1 }), type: a => ({ app: 'Notepad', typed: a.text.length }),
  };
  const helper = { close() {}, async request(name, args = {}) {
    requests.push([name, args]);
    if (['pointer', 'key', 'type', 'act'].includes(name) && !args.aim) {
      if (next) { const r = next; next = null; return r; }
      sent.push(name);
    }
    return replies[name](args);
  } };
  const listeners = new Map();
  class BrowserWindow {
    constructor() { this.webContents = { on() {}, setWindowOpenHandler() {}, send: (_c, data) => { this.shown = data; BrowserWindow.last = this; }, mainFrame: {} }; }
    setAlwaysOnTop() {} on() {} async loadFile() {} setBounds() {} isDestroyed() { return false; } isVisible() { return false; } showInactive() {} hide() { this.shown = null; } destroy() {}
  }
  const electron = { app: { isPackaged: true }, BrowserWindow, ipcMain: { on: (c, f) => listeners.set(c, f), handle() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), screenToDipPoint: p => p } };
  const load = Module._load, file = require.resolve('../work/electron/computer.cjs');
  Module._load = function (request, ...rest) {
    if (request === 'electron') return electron;
    if (request === './computer-helper.cjs') return { createHelper: (_exe, opts) => { onEvent = opts.onEvent; return helper; } };
    return load.call(this, request, ...rest);
  };
  delete require.cache[file];
  let createComputer;
  try { ({ createComputer } = require(file)); } finally { Module._load = load; }
  const computer = createComputer({ state: { read: () => ({ computerUse: true, computerApproveAll: true }), write() {} }, appearance: () => ({ colours: { work: { bg: '#fff', vars: {} } } }),
    terminals: { terminalForToken: token => ({ id: token }), onInput: f => { onInput = f; } }, workExecutable: 'C:\\x\\Work.exe' });
  const record = { win: { isDestroyed: () => false }, workspace: 'C:\\project' };
  const call = command => computer.call({ record, token: 'a', agent: 'claude.exe' }, command);
  return { computer, sent, requests, call, her: () => onEvent({ event: 'user', input: 'mouse' }), typeToAgent: () => onInput('a', 'go on'),
    interrupt: r => { next = { interrupted: true, ...r }; },
    popup: () => BrowserWindow.last?.shown?.rows?.[0],
    stop: () => { const w = BrowserWindow.last; listeners.get('computer-control:stop')({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, w.shown.rows[0].key); } };
}
async function started() {
  const t = setup();
  await t.call({ action: 'request-access', apps: ['Notepad'], reason: 'A test.', level: 'use' });
  await t.call({ action: 'screenshot', window: 5 });
  assert.match(await t.call({ action: 'keys', tool: 'key', text: 'Tab' }), /^Pressed Tab/);
  return t;
}
const click = { action: 'pointer', tool: 'left_click', coordinate: [10, 10] };

// At the same time: each waits out its own 15 seconds.
describe('computer use', { concurrency: true }, () => {
test('her mouse pauses it; after 15 quiet seconds it looks again instead of clicking blind, and goes on', async () => {
  const t = await started();
  t.her();
  const began = Date.now();
  const waiting = t.call(click);
  await delay(5000);
  assert.equal(t.popup().paused, true, 'The pop-up says it is paused');
  t.her(); // she's still at it: the 15 seconds start again
  const reply = await waiting;
  assert.ok(Date.now() - began >= 19900, `It went on after ${Date.now() - began} ms`);
  assert.match(reply.caption, /nothing was sent.*go on now/s);
  assert.ok(reply.png, 'With the screen as it is now');
  assert.deepEqual(t.sent, ['key'], 'The old click was never sent');
  assert.deepEqual(t.requests.filter(([name]) => name === 'watch').at(-1)[1], { on: true, reset: true }, 'The helper lets input through again');
  assert.equal(t.popup().paused, false);
  assert.match(await t.call(click), /^Clicked/);
  assert.equal(t.computer.status().control, 'Claude Code');
  t.computer.clearApprovals();
});

test('her hand in the middle of typing: it says how much was typed, and types nothing again', async () => {
  const t = await started();
  t.interrupt({ began: true, typed: 4 });
  const reply = await t.call({ action: 'keys', tool: 'type', text: 'Hello you' });
  assert.match(reply.caption, /the first 4 of 9 characters were typed.*only the rest/s);
  assert.deepEqual(t.sent, ['key']);
  t.computer.clearApprovals();
});

test('Stop stops it also while it is paused, until she types in its terminal', async () => {
  const t = await started();
  t.her();
  const waiting = assert.rejects(t.call(click), /The user stopped you/);
  await delay(300);
  t.stop();
  await waiting;
  await assert.rejects(t.call(click), /The user stopped you/);
  t.typeToAgent();
  await delay(PAUSE_MS);
  await t.call({ action: 'screenshot', window: 5 });
  assert.match(await t.call(click), /^Clicked/);
  t.computer.clearApprovals();
});
});
