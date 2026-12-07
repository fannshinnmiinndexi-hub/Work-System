'use strict';

// Chat's messages fade in when new and out when they go (chat.js fadeIn, fadeOut, ghost): nothing
// fades when a conversation is opened; a new reply does; a redraw during its fade goes on from there;
// one that goes leaves a fading copy in its place. Work from source on throwaway data, no Claude Code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const root = path.resolve(__dirname, '..');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error(why);
}

test('Chat fades messages in and out, never on opening a conversation', { timeout: 90000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-fade-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data]) fs.mkdirSync(dir, { recursive: true });
  const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  const at = (s) => new Date(Date.now() - 3600e3 + s * 1000).toISOString();
  const lines = [
    { type: 'user', uuid: randomUUID(), timestamp: at(0), cwd: folder, message: { role: 'user', content: 'Tell me about rivers' } },
    { type: 'assistant', uuid: randomUUID(), timestamp: at(5), cwd: folder, message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Rivers run to the sea.' }] } },
  ];
  const id = randomUUID();
  fs.writeFileSync(path.join(projects, id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--workspace=' + folder], env });
  app.process().stderr.on('data', chunk => logs.push(chunk.toString().trim()));
  try {
    const page = await until(async () => app.windows().find(p => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat), 'Chat did not load.');
    await page.evaluate(() => { window.__app.setChat(true); window.__app.chat.setSide(true, false); }); // the sidebar starts shut
    await page.locator('.chat-row', { hasText: 'rivers' }).click();
    await page.locator('.chat-agent', { hasText: 'Rivers run to the sea.' }).waitFor();
    const fading = () => page.locator('.chat-turns .chat-in').count();
    assert.equal(await fading(), 0, 'Opening a conversation faded its messages.');

    // A new reply: it fades in; a redraw during the fade keeps it going, from where it was.
    const add = (text) => page.evaluate((text) => {
      const chat = window.__app.chat, S = chat.current;
      S.t.entries.push({ kind: 'agent', text, ts: new Date().toISOString(), uuid: '' });
      chat.render();
    }, text);
    await page.evaluate(() => {
      const S = window.__app.chat.current;
      S.t.entries.push({ kind: 'user', text: 'And lakes?', ts: new Date(Date.now() - 600e3).toISOString(), uuid: 'u-lakes' });
      window.__app.chat.render();
    });
    await add('Lakes stay.');
    const reply = page.locator('.chat-turns > .chat-agent', { hasText: 'Lakes stay.' });
    assert.equal(await reply.evaluate((el) => el.classList.contains('chat-in')), true, 'A new reply did not fade in.');
    assert.equal(await page.locator('.chat-turns > .chat-user', { hasText: 'And lakes?' }).evaluate((el) => el.classList.contains('chat-in')), true,
      'A message of hers not sent from Chat did not fade in.');
    await delay(80);
    // A redraw during the fade keeps the element as it is (chat.js render, placeChildren): the fade goes on.
    await reply.evaluate((el) => { el.marked = true; });
    await page.evaluate(() => window.__app.chat.render());
    assert.deepEqual(await reply.evaluate((el) => [el.marked === true, el.classList.contains('chat-in'), el.getAnimations().map((a) => Math.round(a.currentTime) >= 60)]), [true, true, [true]],
      'A redraw during the fade started it again or cut it.');
    await delay(400);
    await page.evaluate(() => window.__app.chat.render());
    assert.equal(await fading(), 0, 'A message still fades after its fade.');

    // A block drawn before is kept while it's unchanged, and drawn again once it changes (a reply's text
    // growing, a call's result coming in).
    const first = page.locator('.chat-turns > .chat-agent', { hasText: 'Rivers run to the sea.' });
    await first.evaluate((el) => { el.marked = true; });
    await page.evaluate(() => window.__app.chat.render());
    assert.equal(await first.evaluate((el) => el.marked === true), true, 'An unchanged block was built again.');
    await page.evaluate(() => {
      const chat = window.__app.chat, e = chat.current.t.entries.find((x) => x.kind === 'agent' && x.text === 'Lakes stay.');
      e.text = 'Lakes stay, mostly.';
      chat.render();
    });
    await page.locator('.chat-turns > .chat-agent', { hasText: 'Lakes stay, mostly.' }).waitFor({ timeout: 2000 });
    assert.equal(await first.evaluate((el) => el.marked === true), true, 'A change in one block rebuilt another.');
    await page.evaluate(() => {
      const chat = window.__app.chat;
      chat.current.t.entries.find((x) => x.kind === 'agent' && x.text === 'Lakes stay, mostly.').text = 'Lakes stay.';
      chat.render();
    });

    // A paragraph added to the reply fades in alone.
    await page.evaluate(() => {
      const chat = window.__app.chat;
      chat.current.t.entries.push({ kind: 'agent', text: 'Seas are wide.', ts: new Date().toISOString(), uuid: '' });
      chat.render();
    });
    assert.deepEqual(await reply.evaluate((el) => [el.classList.contains('chat-in'), [...el.querySelectorAll(':scope > .chat-md')].map((p) => p.classList.contains('chat-in'))]),
      [false, [false, true]], 'Only the new paragraph fades in.');

    // What goes fades out in its place; the space closes at once.
    await page.evaluate(() => {
      const chat = window.__app.chat;
      chat.current.t.entries.splice(-3);
      chat.render();
    });
    assert.equal(await page.locator('.chat-turns > .chat-agent', { hasText: 'Lakes stay.' }).count(), 0);
    assert.ok(await page.locator('.chat-col > .chat-ghost', { hasText: 'Lakes stay.' }).count() >= 1, 'No fading copy of the reply that went.');
    await until(async () => (await page.locator('.chat-ghost').count()) === 0, 'The fading copies stayed.', 2000);

    // Chapters: a dash per message of hers at the left, their first lines on hover; a click goes there.
    await page.evaluate(() => {
      const chat = window.__app.chat, S = chat.current, at = (m) => new Date(Date.now() - m * 60e3).toISOString();
      for (let i = 1; i <= 2; i++) S.t.entries.push({ kind: 'user', text: `Chapter question ${i}`, ts: at(5 - i), uuid: 'u-ch' + i },
        { kind: 'agent', text: Array(30).fill(`A long answer, part ${i}.`).join('\n\n'), ts: at(5 - i), uuid: '' });
      chat.render();
    });
    const chapters = await page.evaluate(() => ({ dashes: document.querySelectorAll('.chat-rail .md-dash').length,
      items: [...document.querySelectorAll('.chat-rail .md-outline-text')].map((e) => e.textContent) }));
    assert.equal(chapters.dashes, chapters.items.length);
    assert.ok(chapters.items.includes('Chapter question 1') && chapters.items.includes('Chapter question 2'), JSON.stringify(chapters.items));
    if (process.env.CHAT_SHOT) {
      await page.locator('.chat-rail').hover({ position: { x: 14, y: 46 } }).catch(() => {});
      await delay(300);
      await page.screenshot({ path: process.env.CHAT_SHOT });
    }
    const before = await page.evaluate(() => window.__app.chat.scroller.scrollTop);
    await page.evaluate(() => [...document.querySelectorAll('.chat-rail .md-outline-item')].find((e) => e.textContent === 'Chapter question 1').click());
    await until(() => page.evaluate((b) => Math.abs(window.__app.chat.scroller.scrollTop - b) > 50, before), 'A chapter click did not move the view.', 3000);
    await until(() => page.evaluate(() => {
      const el = [...document.querySelectorAll('.chat-turns > .chat-user')].find((u) => u.textContent.includes('Chapter question 1'));
      const top = el.getBoundingClientRect().top - window.__app.chat.scroller.getBoundingClientRect().top;
      return top >= 0 && top < 60;
    }), 'The chapter did not come to the top.', 3000);

    // A rewind puts her message back in the box with its pictures, not only its text.
    const back = await page.evaluate(async () => {
      const chat = window.__app.chat, S = chat.current;
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      S.t.entries.push({ kind: 'user', text: '[Image #7] Look at this', ts: new Date().toISOString(), uuid: 'u-pic' },
        { kind: 'image', src: png, ts: new Date().toISOString(), uuid: 'u-pic' });
      chat.render();
      const b = { type: 'user', uuid: 'u-pic', parts: S.t.entries.filter((e) => e.uuid === 'u-pic') };
      chat.cutAt(S, b);
      const a = chat.input.attach;
      return { text: chat.input.value, kinds: a.map((x) => x.kind), blob: a[0]?.blob?.size || 0, type: a[0]?.blob?.type };
    });
    assert.deepEqual(back, { text: 'Look at this', kinds: ['image'], blob: 70, type: 'image/png' }, 'Rewind lost the picture: ' + JSON.stringify(back));
    await page.evaluate(() => { const ta = window.__app.chat.input; ta.value = ''; ta.attach = []; window.__app.chat.renderChips(ta); });

    // Background tasks: an MCP task's × takes its row off, and it stays off through redraws.
    await page.evaluate(() => {
      const chat = window.__app.chat, S = chat.current;
      chat.isLive = () => true;
      S.startedAt = Date.now() - 60e3;
      S.t.meta.tasks = { k1: { id: 'k1', tool: 't1', kind: 'shell', status: 'running', ts: new Date().toISOString(), title: 'npm test', command: 'npm test', output: '', mcp: true } };
      chat.render();
    });
    const task = page.locator('.chat-tasks .chat-task', { hasText: 'npm test' });
    await task.waitFor();
    await task.getByRole('button', { name: /Close/ }).click();
    await until(async () => (await task.count()) === 0, 'The × did not close the task.', 3000);
    await page.evaluate(() => { window.__app.chat.render(); window.__app.chat.renderTasks(); });
    await delay(1000); // the tick redraws it too
    assert.equal(await task.count(), 0, 'The closed task came back.');
    assert.equal(await page.locator('.chat-tasks').isVisible(), false, 'The empty list still shows.');
  } catch (error) {
    throw new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true });
  }
});
