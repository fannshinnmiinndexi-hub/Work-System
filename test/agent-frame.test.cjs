'use strict';
// The border around an agent's work (agent-frame.cjs): when an agent has finished its reply or waits for
// her, by what its terminal does (createTurns), what the border then says (viewOf), and where the ring goes.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createTurns, viewOf, ringAt, shortName } = require('../work/electron/agent-frame.cjs');

function setup() {
  const seen = { at: Date.now(), busyAt: 0, doneAt: 0, typedAt: 0 };
  const state = { gone: false, asked: { question: false, askedAt: 0 } };
  const said = [];
  const turns = createTurns({ terminals: { activity: () => (state.gone ? undefined : seen) }, asking: async () => state.asked,
    changed: (token, now, why) => said.push(why ? `${now} ${why}` : now), quiet: 150, settle: 40, every: 20 });
  return { seen, state, turns, said };
}

test('it lasts while the terminal keeps drawing, and ends once when it goes quiet', async () => {
  const { seen, turns, said } = setup();
  const ended = [];
  await turns.during('a', async () => turns.hold('a', 'computer', how => ended.push(how)));
  for (let i = 0; i < 12; i++) { await delay(30); seen.at = Date.now(); }
  assert.deepEqual(ended, [], 'Still working');
  await delay(400);
  assert.deepEqual(ended, ['done']);
  assert.deepEqual(said, [], 'It never waited');
  turns.close();
});

test('a tool call going on is work, however quiet the terminal', async () => {
  const { turns } = setup();
  let ended = 0;
  await turns.during('a', async () => { turns.hold('a', 'computer', () => ended++); await delay(400); assert.equal(ended, 0); });
  await delay(400);
  assert.equal(ended, 1);
  turns.close();
});

test('Claude Code saying it is done ends it, with a status line still drawing', async () => {
  const { seen, turns } = setup();
  const ended = [];
  await turns.during('a', async () => turns.hold('a', 'computer', how => ended.push(how)));
  await delay(20);
  seen.at = seen.doneAt = Date.now();
  for (let i = 0; i < 6; i++) { await delay(20); seen.at = Date.now(); }
  assert.deepEqual(ended, ['done']);
  turns.close();
});

test('a closed terminal ends it; a dropped hold never runs; each key ends by itself', async () => {
  const { state, turns } = setup();
  const ended = [];
  await turns.during('a', async () => { turns.hold('a', 'computer', () => ended.push('computer')); turns.hold('a', 'browser 1', how => ended.push('browser ' + how)); });
  turns.drop('a', 'computer');
  state.gone = true;
  await delay(80);
  assert.deepEqual(ended, ['browser gone']);
  turns.close();
});

// Her ask (2026-12-13): amber while it waits for her, where the blue used to go as if it were done.
test('a question on its screen is waiting, not finished, however long; answered, it works on', async () => {
  const { seen, state, turns, said } = setup();
  const ended = [];
  await turns.during('a', async () => turns.hold('a', 'computer', how => ended.push(how)));
  seen.doneAt = Date.now(); // Claude Code's title stands still while it asks, too
  state.asked = { question: true, askedAt: 0 };
  await delay(400);
  assert.deepEqual([said, ended], [['waiting question'], []]);
  state.asked = { question: false, askedAt: 0 };
  seen.typedAt = Date.now();
  for (let i = 0; i < 8; i++) { await delay(20); seen.at = Date.now(); }
  assert.deepEqual([said, ended], [['waiting question', 'working'], []], 'The title from before her answer counts no more');
  await delay(400);
  assert.deepEqual(ended, ['done']);
  turns.close();
});

test('an alert that asks for something is waiting too, until she types there or the agent works again', async () => {
  const { seen, state, turns, said } = setup();
  await turns.during('a', async () => turns.hold('a', 'computer', () => {}));
  await delay(30);
  state.asked = { question: false, askedAt: Date.now() };
  await delay(60);
  assert.deepEqual(said, ['waiting question']);
  seen.typedAt = Date.now();
  await delay(60);
  assert.deepEqual(said.at(-1), 'working');
  state.asked = { question: false, askedAt: Date.now() };
  await delay(60);
  assert.equal(said.at(-1), 'waiting question');
  seen.busyAt = Date.now() + 1;
  await delay(60);
  assert.equal(said.at(-1), 'working');
  turns.close();
});

test("Work's own question is waiting for as long as it is up; one before any action shows nothing", async () => {
  const { turns, said } = setup();
  assert.equal(await turns.during('a', () => turns.waiting('a', 'ok', async () => { await delay(60); return 'yes'; })), 'yes');
  assert.deepEqual(said, [], 'No border yet, so none to turn amber');
  await turns.during('a', async () => {
    turns.hold('a', 'browser 1', () => {});
    await turns.waiting('a', 'sign-in', () => delay(300));
  });
  assert.deepEqual(said, ['waiting sign-in', 'working']);
  turns.close();
});

test('the label names the agent and what it uses, those waiting first; alike ones by folder', () => {
  const agent = (name, doing, more) => ({ name, folder: 'project', doing, state: 'working', ...more });
  assert.deepEqual(viewOf([agent('Claude', 'is using Notepad')]), { state: 'working', lines: ['Claude is using Notepad'] });
  assert.deepEqual(viewOf([agent('Claude', 'is using Notepad'), agent('Codex', 'is using Paint', { state: 'waiting', why: 'question' })]),
    { state: 'waiting', lines: ['Codex is waiting for you', 'Claude is using Notepad'] });
  assert.deepEqual(viewOf([agent('Claude', 'is using Notepad'), agent('Claude', 'is using Paint', { folder: 'music' })]).lines,
    ['Claude (project) is using Notepad', 'Claude (music) is using Paint']);
  assert.deepEqual(viewOf([agent('Claude', 'is using the browser', { state: 'waiting', why: 'sign-in' })]).lines, ['Claude needs you to sign in']);
  assert.deepEqual(viewOf(['A', 'B', 'C', 'D'].map(name => agent(name, 'is using Paint'))).lines, ['A is using Paint', 'B is using Paint', 'and 2 more']);
  assert.deepEqual([shortName('Claude.exe'), shortName('codex.exe'), shortName('node.exe'), shortName()], ['Claude', 'Codex', 'An agent', 'An agent']);
});

test('the ring goes around a control, and is a circle at the point when its size is unknown or too large', () => {
  assert.deepEqual(ringAt([50, 20], [10, 10, 80, 20]), { x: 5, y: 5, width: 90, height: 30 });
  const circle = { x: 27, y: -3, width: 46, height: 46, round: true };
  assert.deepEqual(ringAt([50, 20]), circle);
  assert.deepEqual(ringAt([50, 20], [0, 0, 900, 700]), circle);
  assert.deepEqual(ringAt([50, 20], [50, 20, 1, 1]), circle);
});
