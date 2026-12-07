'use strict';

// Chat's conversation list: Pin / Unpin and Mark as read / unread in the ⋯ menu, the same menu on
// right-click, and pinning by dragging a row to Pinned (and back down to unpin).
// Work from source on throwaway data: a fixture folder and home with two made-up conversations.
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

test('Chat pins conversations (menu, right-click, dragging) and marks them read or unread', { timeout: 90000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-list-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data]) fs.mkdirSync(dir, { recursive: true });
  // Two conversations of this folder, written before Work starts (so read).
  const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  const line = (text) => JSON.stringify({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), cwd: folder, message: { role: 'user', content: text } }) + '\n';
  const ids = { rivers: randomUUID(), lakes: randomUUID() };
  fs.writeFileSync(path.join(projects, ids.rivers + '.jsonl'), line('Tell me about rivers'));
  fs.writeFileSync(path.join(projects, ids.lakes + '.jsonl'), line('Tell me about lakes'));
  const past = new Date(Date.now() - 3600e3);
  for (const id of Object.values(ids)) fs.utimesSync(path.join(projects, id + '.jsonl'), past, past);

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
    const row = (name) => page.locator('.chat-row', { hasText: name });
    await until(async () => (await row('rivers').count()) === 1 && (await row('lakes').count()) === 1, 'The two conversations are not listed.');
    const pinnedTitles = () => page.locator('.chat-pins .chat-row-title').allTextContents();
    assert.equal(await page.locator('.chat-pins').isVisible(), false, 'Pinned shows with nothing pinned.');

    // Right-click: the ⋯ menu, at the pointer. Pin.
    const menuLabels = () => page.locator('.popup-menu .popup-item span:not(.popup-hint)').allTextContents();
    await row('rivers').click({ button: 'right' });
    await page.locator('.popup-menu').waitFor();
    const labels = await menuLabels();
    for (const l of ['Pin', 'Mark as unread', 'Fork', 'Archive']) assert.ok(labels.includes(l), l + ' in ' + JSON.stringify(labels));
    await page.locator('.popup-menu .popup-item', { hasText: 'Pin' }).click();
    await until(async () => JSON.stringify(await pinnedTitles()) === '["Tell me about rivers"]', 'Not pinned from the menu.');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('cw.chat.pinned'))), [ids.rivers]);

    // The ⋯ button: Unpin.
    await row('rivers').hover();
    await row('rivers').locator('.chat-row-more').click();
    await page.locator('.popup-menu .popup-item', { hasText: 'Unpin' }).click();
    await until(async () => (await pinnedTitles()).length === 0, 'Not unpinned from the menu.');
    // Clicking the ⋯ button again closes its menu; the next click opens it again (also after an item was chosen).
    const more = row('rivers').locator('.chat-row-more');
    const menuOpen = () => page.locator('.popup-menu:not(.leaving)').count();
    await row('rivers').hover();
    await more.click();
    await until(async () => (await menuOpen()) === 1, 'The ⋯ menu did not open after an item was chosen.');
    await more.click();
    await until(async () => (await menuOpen()) === 0, 'Clicking ⋯ again did not close its menu.');
    await page.waitForTimeout(700);
    await more.click();
    await until(async () => (await menuOpen()) === 1, 'The ⋯ menu did not open again.');
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    await page.mouse.click(size[0] * 0.6, size[1] * 0.5);
    await until(async () => (await menuOpen()) === 0, 'The ⋯ menu did not close on a click outside.');

    // Dragging: lakes up to Pinned (shown while dragging), then back down to unpin it.
    const drag = async (from, to) => {
      const a = await from.boundingBox();
      await page.mouse.move(a.x + 40, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + 44, a.y + a.height / 2 + 4, { steps: 3 });
      await to().waitFor({ state: 'visible' });
      const b = await to().boundingBox();
      await page.mouse.move(b.x + 30, b.y + b.height / 2, { steps: 8 });
      await page.mouse.up();
    };
    await drag(row('lakes'), () => page.locator('.chat-pins'));
    await until(async () => JSON.stringify(await pinnedTitles()) === '["Tell me about lakes"]', 'Not pinned by dragging.');
    await drag(page.locator('.chat-pins .chat-row'), () => page.locator('.chat-rest .chat-side-label'));
    await until(async () => (await pinnedTitles()).length === 0, 'Not unpinned by dragging back.');

    // Unread: new lines after it was last read; Mark as read; Mark as unread.
    const isUnread = (name) => row(name).evaluate(el => el.classList.contains('unread'));
    assert.equal(await isUnread('lakes'), false);
    fs.appendFileSync(path.join(projects, ids.lakes + '.jsonl'), line('And seas?'));
    await page.evaluate(() => window.__app.chat.refreshList());
    await until(() => isUnread('lakes'), 'New lines did not make it unread.');
    // Changed just now: the "may be open elsewhere" dot, which a click hides without opening it.
    const elseDot = row('lakes').locator('.chat-dot-btn');
    await elseDot.waitFor();
    await elseDot.click();
    await until(async () => (await elseDot.count()) === 0, 'The grey dot did not go.');
    assert.equal(await row('lakes').evaluate(el => el.classList.contains('on')), false, 'Clicking the dot opened the conversation.');
    await row('lakes').click({ button: 'right' });
    await page.locator('.popup-menu .popup-item', { hasText: 'Mark as read' }).click();
    await until(async () => !(await isUnread('lakes')), 'Mark as read did nothing.');
    await row('rivers').click({ button: 'right' });
    await page.locator('.popup-menu .popup-item', { hasText: 'Mark as unread' }).click();
    await until(() => isUnread('rivers'), 'Mark as unread did nothing.');
    // Opening it reads it.
    await row('rivers').click();
    await until(async () => !(await isUnread('rivers')), 'Opening it did not mark it read.');

    // The start page's modes, dragged into her own order (her ask, 2026-12-07), kept for the next
    // time; "full session" in lower case, as the others.
    await page.evaluate(async () => {
      const c = window.__app.chat;
      c.newConversation(); localStorage.removeItem('cw.chat.modeOrder');
      const m = await c.loadModes(); // this test's Claude Code has one mode: two more to order
      c.modes = { ...m, presets: [...m.presets, { ...m.presets[0], id: 'lite', label: 'lite' }, { ...m.presets[0], id: 'minimal', label: 'minimal' }] };
    });
    const chip = page.locator('.chat-home button[title^="The Claude Code manager mode"]');
    await chip.click();
    const items = page.locator('.popup-menu .popup-item');
    const names = async () => (await items.allTextContents()).map((t) => t.trim());
    const before = await names();
    assert.ok(before.length >= 2 && before.includes('full session'), 'Modes: ' + JSON.stringify(before));
    const a = await items.nth(0).boundingBox(), b = await items.nth(before.length - 1).boundingBox();
    await page.mouse.move(a.x + 30, a.y + a.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + 30, a.y + a.height / 2 + ((b.y + b.height * 0.9 - a.y - a.height / 2) * i) / 8);
    await page.mouse.up();
    const moved = [...before.slice(1), before[0]];
    await until(async () => JSON.stringify(await names()) === JSON.stringify(moved), 'The dragged mode did not move to the end: ' + JSON.stringify(await names()));
    assert.equal(await page.evaluate(() => window.__app.chat.choice.mode || ''), '', 'Dragging picked a mode.');
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 300);
    await chip.click();
    assert.deepEqual(await names(), moved, 'The order was not kept.');
    await page.evaluate(() => localStorage.removeItem('cw.chat.modeOrder'));
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 300);

    // The folder picker: an X takes a folder she opened before off the list (her ask, 2026-12-07).
    const kept = await page.evaluate(() => localStorage.getItem('cw.chat.folders'));
    await page.evaluate(() => localStorage.setItem('cw.chat.folders', JSON.stringify(['C:/nowhere/never-used', 'C:/nowhere/kept'])));
    await page.locator('.chat-home button[title^="The folder Claude Code starts in"]').click();
    const unused = page.locator('.popup-menu .popup-item', { hasText: 'never-used' });
    await until(async () => (await unused.count()) === 1, 'The folder picker did not list the folders: ' + await page.evaluate(() => document.querySelector('.popup-menu')?.innerText ?? 'no menu'), 5000);
    await unused.hover();
    await unused.locator('.chat-folder-forget').click();
    await until(async () => (await unused.count()) === 0, 'The X did not take the folder off the list.');
    assert.equal(await page.locator('.popup-menu .popup-item', { hasText: 'kept' }).count(), 1, 'The X closed the list or took another folder.');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('cw.chat.folders'))), ['C:/nowhere/kept']);
    await page.keyboard.press('Escape');
    await page.evaluate((k) => (k === null ? localStorage.removeItem('cw.chat.folders') : localStorage.setItem('cw.chat.folders', k)), kept);
  } catch (error) {
    throw new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true });
  }
});
