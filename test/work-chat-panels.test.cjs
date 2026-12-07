'use strict';

// Work and Chat show the same panels, none included (main.js setChat, applyChatLayout, restoreWorkLayout); a panel
// maximized in Chat covers the window; a panel's buttons stay in sight with many tabs; switching views
// leaves the conversation where it was (chat.js keepPlace); Copy turns into a tick and back; her message
// held at the top shows nothing of the turn before (placePin). Work from source on throwaway data, no Claude Code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const root = path.resolve(__dirname, '..');
const t0 = Date.now();
const step = (s) => { if (process.env.CHAT_PANELS_STEPS) console.log(((Date.now() - t0) / 1000).toFixed(1) + 's ' + s); };
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error(why);
}

test('Work and Chat share their panels, and switching keeps the conversation in place', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-panels-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data]) fs.mkdirSync(dir, { recursive: true });
  const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  const at = (s) => new Date(Date.now() - 3600e3 + s * 1000).toISOString();
  const lines = [];
  let parent = null;
  for (let i = 0; i < 30; i++) {
    const u = randomUUID(), a = randomUUID();
    lines.push({ type: 'user', uuid: u, parentUuid: parent, timestamp: at(i * 10), cwd: folder, message: { role: 'user', content: `Question ${i} about rivers` } });
    lines.push({ type: 'assistant', uuid: a, parentUuid: u, timestamp: at(i * 10 + 5), cwd: folder,
      message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: `Answer ${i}.\n\n` + 'Rivers run to the sea. '.repeat(30) }] } });
    parent = a;
  }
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
    await page.setViewportSize?.({ width: 1350, height: 810 }).catch(() => {});
    const panels = () => page.evaluate(() => window.__app.api.panels.map((p) => p.id).sort());

    // Work's panels come into Chat, and Chat's go back to Work.
    step("Work's panels come into Chat, and Chat's go back t");
    assert.deepEqual(await panels(), ['files']);
    await page.evaluate(() => { window.__app.setChat(true); window.__app.chat.setSide(true, false); }); // the sidebar starts shut
    assert.deepEqual(await panels(), ['files'], 'Chat did not show Work’s panel.');
    assert.equal(await page.evaluate(() => window.__app.chat.rightOpen), true, 'Chat’s right side stayed closed with a panel open.');
    await page.evaluate(() => { window.__app.addPanel('terminal'); window.__app.addPanel('browser', { focusBrowserAddress: false }); });
    assert.deepEqual(await panels(), ['browser', 'files', 'terminal'], 'Chat still keeps only two panels.');
    await page.evaluate(() => window.__app.setChat(false));
    assert.deepEqual(await panels(), ['browser', 'files', 'terminal'], 'Work did not get the panels opened in Chat.');
    await page.evaluate(() => window.__app.closePanel('browser'));
    await page.evaluate(() => window.__app.setChat(true));
    assert.deepEqual(await panels(), ['files', 'terminal'], 'A panel closed in Work stayed in Chat.');
    await page.evaluate(() => window.__app.closePanel('files'));
    await page.evaluate(() => window.__app.setChat(false));
    assert.deepEqual(await panels(), ['terminal'], 'A panel closed in Chat stayed in Work.');
    await page.evaluate(() => window.__app.setChat(true));
    // Completely in sync: Chat with no panels leaves Work with none, and Chat comes back with none (no empty Files).
    await page.evaluate(() => window.__app.closePanel('terminal'));
    assert.equal(await page.evaluate(() => window.__app.chat.rightOpen), false, 'Chat’s right side stayed open with no panel.');
    await page.evaluate(() => window.__app.setChat(false));
    assert.deepEqual(await panels(), [], 'Work kept a panel Chat had closed.');
    await page.evaluate(() => window.__app.setChat(true));
    assert.deepEqual(await panels(), [], 'Chat came back from Work with a panel.');
    assert.equal(await page.evaluate(() => window.__app.chat.rightOpen), false, 'Chat’s right side opened with nothing in it.');
    await page.evaluate(() => window.__app.addPanel('terminal'));

    // Many terminal tabs on Chat's narrow right: the panel's buttons stay inside it.
    step("Many terminal tabs on Chat's narrow right: the pan");
    for (let i = 0; i < 6; i++) await page.evaluate(() => window.__app.terminal.add({ focus: false }));
    await delay(400);
    const inside = await page.evaluate(() => {
      const head = window.__app.terminal.headerEl;
      const close = head.querySelector('button[aria-label="Close panel"]').getBoundingClientRect();
      const dock = document.getElementById('dock').getBoundingClientRect();
      return { close: close.right, dock: dock.right, width: close.width };
    });
    assert.ok(inside.width > 0 && inside.close <= inside.dock + 1, `Close panel out of sight: ${JSON.stringify(inside)}`);

    // Maximize in Chat: the panel covers the window; again, back to the right side.
    step("Maximize in Chat: the panel covers the window; aga");
    await page.evaluate(() => window.__app.toggleMaximize('terminal'));
    const wide = await page.evaluate(() => ({ dock: document.getElementById('dock').getBoundingClientRect().width, win: innerWidth, max: document.body.classList.contains('chat-right-max') }));
    assert.ok(wide.max && wide.dock >= wide.win - 2, `Maximize did not cover Chat: ${JSON.stringify(wide)}`);
    assert.equal(await page.evaluate(() => window.__app.terminal.headerEl.querySelector('button[aria-label="Restore panel"]') !== null), true, 'No Restore button.');
    await page.evaluate(() => window.__app.toggleMaximize('terminal'));
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-right-max')), false, 'Restore left it maximized.');

    // The model menu's Effort cards with a panel on the right: they open to the left, not under the panel.
    step('Effort cards beside the right panel');
    await page.evaluate(() => window.__app.chat.newConversation());
    await page.locator('.chat-home .chat-model:not(.chat-perm)').click();
    await page.locator('.chat-models .chat-menu-sub', { hasText: 'Effort' }).hover();
    await page.locator('.chat-models .chat-flyout.open').waitFor();
    const cards = await page.evaluate(() => {
      const fly = document.querySelector('.chat-models .chat-flyout.open').getBoundingClientRect();
      const menu = document.querySelector('.chat-models').getBoundingClientRect();
      const dock = document.getElementById('dock').getBoundingClientRect();
      return { flyLeft: fly.left, flyRight: fly.right, menuRight: menu.right, width: fly.width, dock: dock.left };
    });
    assert.ok(cards.menuRight + 6 + cards.width > cards.dock, 'No panel in the cards’ way here (the check would prove nothing): ' + JSON.stringify(cards));
    assert.ok(cards.flyRight <= cards.dock + 1 && cards.flyLeft >= 0, 'The Effort cards went under the right panel: ' + JSON.stringify(cards));
    await page.evaluate(() => window.__app.chat.closePop());

    // Work's widths after Chat (her report: panels opened in Chat came to Work squeezed). Work with Files
    // alone; a terminal opened in Chat comes to Work in Work's place for it, a third, Files keeping two.
    step("Work's widths after Chat");
    const widths = () => page.evaluate(() => {
      const dock = document.getElementById('dock').getBoundingClientRect().width;
      return { dock: Math.round(dock), ...Object.fromEntries(window.__app.api.panels.map((p) => [p.id, Math.round(p.group.element.getBoundingClientRect().width)])) };
    });
    await page.evaluate(() => { const a = window.__app; a.chatPanels = ['files']; a.applyChatLayout(); a.setChat(false); });
    await delay(300);
    assert.deepEqual(Object.keys(await widths()).filter((k) => k !== 'dock'), ['files']);
    await page.evaluate(() => { window.__app.setChat(true); window.__app.addPanel('terminal'); });
    await delay(300);
    await page.evaluate(() => window.__app.setChat(false));
    await delay(500);
    const w1 = await widths();
    assert.ok(Math.abs(w1.terminal - w1.dock / 3) < w1.dock * 0.06 && Math.abs(w1.files - (w1.dock * 2) / 3) < w1.dock * 0.06,
      'A panel from Chat squeezed Work’s: ' + JSON.stringify(w1));
    // Work's own arrangement, through Chat and back three times: the same widths.
    await page.evaluate(() => window.__app.api.getPanel('files').api.setSize({ width: 600 }));
    await delay(300);
    const w2 = await widths();
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__app.setChat(true)); await delay(200);
      await page.evaluate(() => window.__app.setChat(false)); await delay(300);
    }
    const w3 = await widths();
    assert.ok(Math.abs(w3.files - w2.files) <= 4 && Math.abs(w3.terminal - w2.terminal) <= 4, `Work's widths moved: ${JSON.stringify(w2)} → ${JSON.stringify(w3)}`);
    // Three from Chat into a Work that had Files alone: none squeezed (each at least a fifth).
    await page.evaluate(() => window.__app.closePanel('terminal'));
    await page.evaluate(() => { window.__app.setChat(true); window.__app.addPanel('browser', { focusBrowserAddress: false }); window.__app.addPanel('terminal'); });
    await delay(300);
    await page.evaluate(() => window.__app.setChat(false));
    await delay(500);
    const w4 = await widths();
    assert.ok(['files', 'browser', 'terminal'].every((k) => w4[k] >= w4.dock / 5), 'Three panels from Chat, one squeezed: ' + JSON.stringify(w4));
    await page.evaluate(() => window.__app.setChat(true));

    // A conversation scrolled to its middle stays there through Work and back.
    step("A conversation scrolled to its middle stays there ");
    await page.locator('.chat-row', { hasText: 'rivers' }).first().click();
    await page.locator('.chat-agent', { hasText: 'Answer 29.' }).waitFor();
    await delay(500);
    const middle = await page.evaluate(() => {
      const s = window.__app.chat.scroller;
      s.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) / 2);
      return s.scrollTop;
    });
    await delay(300);
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__app.setChat(false));
      await delay(250);
      await page.evaluate(() => window.__app.setChat(true));
      await delay(500);
    }
    const after = await page.evaluate(() => window.__app.chat.scroller.scrollTop);
    assert.ok(Math.abs(after - middle) <= 2, `The conversation moved from ${middle} to ${after} switching views.`);

    // Copy: a tick, then the copy icon again.
    step("Copy: a tick, then the copy icon again.");
    const copy = page.locator('.chat-agent.last .chat-copy');
    await copy.click();
    assert.equal(await copy.evaluate((b) => b.classList.contains('copied')), true, 'No tick after copying.');
    await delay(1600);
    assert.equal(await copy.evaluate((b) => b.classList.contains('copied')), false, 'The tick stayed.');

    // Her last message held at the top: nothing of the turn before shows above it.
    step("Her last message held at the top: nothing of the t");
    const gap = await page.evaluate(async () => {
      const chat = window.__app.chat;
      chat.pinned = chat.current; chat.pinMoved = false; chat.snapUntil = Date.now() + 400;
      chat.placePin(true);
      await new Promise((r) => setTimeout(r, 300));
      const s = chat.scroller.getBoundingClientRect();
      const mine = [...chat.turns.querySelectorAll(':scope > .chat-user')].at(-1);
      const before = chat.shownBefore(mine).getBoundingClientRect();
      return { before: before.bottom, top: s.top, mine: mine.getBoundingClientRect().top };
    });
    assert.ok(gap.before <= gap.top + 1 && gap.mine > gap.top, `The turn before shows above her message: ${JSON.stringify(gap)}`);
  } catch (error) {
    if (logs.length) console.error(logs.join('\n'));
    throw error;
  } finally {
    // Its terminals can hold up closing: at most 15 s, then the process tree goes.
    const pid = app.process().pid;
    const closed = await Promise.race([app.close().then(() => true, () => true), delay(15000).then(() => false)]);
    if (!closed) require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    // Windows may hold the profile a moment after its window goes.
    try { fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
});
