'use strict';

// The reply box under a quote (her ask of 2026-12-11, Work-Optimization-Plan item 3): it stays open while she
// clicks a path in a reply, clicks into Files or selects text in the terminal, so she can copy a path into it.
// It closes only on Esc, on Enter (the quote and her reply go to the message box), on a click on empty space,
// or when another conversation is opened. And a quote chip's With reply (item 1): the reply can be changed there,
// and closing keeps it; emptied, the chip is a plain quote. Real mouse and keys; Work from source on throwaway
// data, no Claude Code.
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

test('Work Chat: the reply box under a quote stays open until Esc, Enter, empty space or another conversation; With reply edits it', { timeout: 180000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-reply-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data, path.join(folder, 'sub')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(folder, 'notes.md'), '# Notes\n\none\ntwo\n');
  fs.writeFileSync(path.join(folder, 'sub', 'deep.txt'), 'a\nb\n');
  const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  const at = (s) => new Date(Date.now() - 600e3 + s * 1000).toISOString();
  const write = (id, question, answer, offset) => {
    const u = randomUUID(), a = randomUUID();
    fs.writeFileSync(path.join(projects, id + '.jsonl'), [
      { type: 'user', uuid: u, parentUuid: null, timestamp: at(offset), cwd: folder, message: { role: 'user', content: question } },
      { type: 'assistant', uuid: a, parentUuid: u, timestamp: at(offset + 5), cwd: folder, message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: answer }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  };
  const one = randomUUID(), two = randomUUID();
  write(one, 'What did you change?', 'The rivers chapter is rewritten from the start, with the maps redrawn.\n\n'
    + 'I changed `notes.md` and the folder `sub/` holds the rest.\n\nAsk if you want more.', 0);
  write(two, 'Another question', 'Another answer.', 60);

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--workspace=' + folder], env });
  app.process().stderr.on('data', (chunk) => logs.push(chunk.toString().trim()));
  try {
    const page = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat), 'Chat did not load.');
    await page.setViewportSize?.({ width: 1350, height: 810 }).catch(() => {});
    await page.evaluate(() => { window.__app.setChat(true); window.__app.chat.setSide(true, false); });
    await until(() => page.evaluate((ids) => ids.every((id) => window.__app.chat.list?.some((x) => x.id === id)), [one, two]), 'The conversations are not listed.');
    await page.evaluate((id) => window.__app.chat.openSession(id), one);
    await until(() => page.evaluate(() => document.querySelectorAll('#chat .chat-agent a.chat-path[data-kind]').length === 2), 'The reply\'s paths did not become links.');

    const box = () => page.evaluate(() => {
      const c = window.__app.chat;
      return { open: !c.selBar.hidden && !c.selReply.hidden, value: c.selInput.value, quote: c.selText };
    });
    const centre = (selector, text) => page.evaluate(([selector, text]) => {
      const el = [...document.querySelectorAll(selector)].find((x) => !text || x.textContent.trim() === text);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, [selector, text]);
    const click = async (selector, text) => {
      const p = await until(() => centre(selector, text), `Nothing to click: ${selector} ${text || ''}`);
      await page.mouse.click(p.x, p.y);
    };
    // Text in the reply selected as she would, with the mouse.
    const drag = async (words) => {
      const span = await page.evaluate((words) => {
        const p = [...document.querySelectorAll('#chat .chat-agent p')].find((x) => x.textContent.includes(words));
        const node = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes(words));
        const r = document.createRange(), i = node.textContent.indexOf(words);
        r.setStart(node, i); r.setEnd(node, i + 1); const a = r.getBoundingClientRect();
        r.setStart(node, i + words.length - 1); r.setEnd(node, i + words.length); const b = r.getBoundingClientRect();
        return { x0: a.left + 1, x1: b.right - 1, y: a.top + a.height / 2 };
      }, words);
      await page.mouse.move(span.x0, span.y);
      await page.mouse.down();
      await page.mouse.move(span.x1, span.y, { steps: 6 });
      await page.mouse.up();
    };
    // "rivers chapter" selected, then Quote and a reply typed.
    const openBox = async (reply = 'see ') => {
      await drag('rivers chapter');
      await until(() => page.evaluate(() => !window.__app.chat.selBar.hidden && !window.__app.chat.selTools.hidden), 'No bar over the selection.');
      await click('.chat-sel-tools button', 'Quote');
      await until(async () => (await box()).open, 'Quote did not open the reply box.');
      assert.equal(await page.evaluate(() => document.activeElement === window.__app.chat.selInput), true, 'The reply box has no focus.');
      if (reply) await page.keyboard.type(reply);
      assert.equal((await box()).quote, 'rivers chapter');
    };
    const settle = () => delay(400); // past the blur and selection timers

    // What she does while writing the reply: none of it closes the box.
    const closedBy = [];
    await openBox();
    // 1. A path in a reply: it opens in Files, the box stays.
    await click('#chat .chat-agent a.chat-path', 'notes.md');
    await until(() => page.evaluate(() => /notes\.md$/.test(window.__app.files.active?.path || '')), 'The path did not open in Files.');
    await settle();
    if (!(await box()).open) { closedBy.push('a path in a reply'); await openBox(); }
    // 2. A click into Files (a row of its tree).
    await click('.tree .tree-row', 'sub');
    await settle();
    if (!(await box()).open) { closedBy.push('a click into Files'); await openBox(); }
    // 3. Text selected in the terminal, with the mouse.
    await page.evaluate(() => window.__app.addPanel('terminal'));
    const rows = await until(() => page.evaluate(() => {
      const el = window.__app.terminal?.active?.el;
      const rows = el ? [...el.querySelectorAll('.xterm-rows > div')].filter((r) => r.textContent.trim()) : [];
      const r = rows[0]?.getBoundingClientRect();
      return r && r.width ? { x: r.left + 4, y: r.top + r.height / 2, w: Math.min(r.width - 8, 200) } : null;
    }), 'The terminal shows nothing.', 20000);
    await page.mouse.move(rows.x, rows.y);
    await page.mouse.down();
    await page.mouse.move(rows.x + rows.w, rows.y, { steps: 8 });
    await page.mouse.up();
    await settle();
    assert.equal(await page.evaluate(() => !!window.__app.terminal?.active?.term?.hasSelection?.()), true, 'No text selected in the terminal.');
    if (!(await box()).open) { closedBy.push('a selection in the terminal'); await openBox(); }
    // 4. With the focus out of the box: the conversation scrolled (a reply coming in scrolls it too), and text
    // in it selected with the mouse, to copy from it.
    await page.evaluate(() => window.__app.terminal.active.term.focus());
    await page.evaluate(() => window.__app.chat.scroller.dispatchEvent(new Event('scroll')));
    await settle();
    if (!(await box()).open) { closedBy.push('scrolling'); await openBox(); }
    await drag('Ask if you want');
    await settle();
    if (!(await box()).open) { closedBy.push('a selection in the conversation'); await openBox(); }
    assert.equal(await page.evaluate(() => window.__app.chat.selTools.hidden), true, 'A new selection put the Quote bar over the reply box.');
    assert.deepEqual(closedBy, [], 'The reply box closed before she was done.');
    assert.equal((await box()).quote, 'rivers chapter', 'The quote changed.');
    assert.equal((await box()).value, 'see ', 'What she wrote is gone.');

    // Back in the box: what she wrote is there; Enter puts the quote and the reply in the message box.
    await click('.chat-reply-input');
    await page.keyboard.press('End');
    await page.keyboard.type('notes.md');
    await page.keyboard.press('Enter');
    await until(async () => !(await box()).open, 'Enter did not close the reply box.');
    const chip = await page.evaluate(() => window.__app.chat.input.attach?.map((a) => [a.kind, a.text, a.reply || '']));
    assert.deepEqual(chip, [['quote', 'rivers chapter', 'see notes.md']]);

    // The chip's With reply (Work-Optimization-Plan item 1): her reply, hers to change, focused at its end.
    const quoteChip = () => page.evaluate(() => {
      const a = window.__app.chat.input.attach?.[0];
      return { reply: a?.reply ?? null, badge: !!document.querySelector('.chat-chip.quote .chat-chip-badge') };
    });
    const view = () => page.evaluate(() => {
      const t = document.querySelector('.chat-quote-view textarea');
      return t ? { value: t.value, focused: document.activeElement === t, at: t.selectionStart } : null;
    });
    const withReply = async () => {
      await click('.chat-chip.quote .chat-chip-badge', 'With reply');
      return until(view, 'With reply did not open the Reply window.');
    };
    let v = await withReply();
    assert.deepEqual(v, { value: 'see notes.md', focused: true, at: 'see notes.md'.length });
    await page.keyboard.type(' and sub/');
    await page.keyboard.press('Enter'); // Enter closes and keeps it
    await until(async () => !(await view()), 'Enter did not close the Reply window.');
    assert.deepEqual(await quoteChip(), { reply: 'see notes.md and sub/', badge: true });
    assert.equal(await page.evaluate(() => document.activeElement === window.__app.chat.input), true, 'The focus did not go back to the message box.');
    await withReply();
    await page.keyboard.press('Shift+Enter'); // a new line, still open
    await page.keyboard.type('second line');
    assert.equal((await view())?.value, 'see notes.md and sub/\nsecond line');
    await page.keyboard.press('Escape'); // Esc keeps it
    await until(async () => !(await view()), 'Esc did not close the Reply window.');
    assert.equal((await quoteChip()).reply, 'see notes.md and sub/\nsecond line');
    await withReply();
    await page.keyboard.type('!');
    await page.mouse.click(12, 790); // outside the window keeps it
    await until(async () => !(await view()), 'A click outside did not close the Reply window.');
    assert.equal((await quoteChip()).reply, 'see notes.md and sub/\nsecond line!');
    await withReply();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await click('.chat-quote-view .chat-reply-btn'); // X, emptied: a plain quote
    await until(async () => !(await view()), 'X did not close the Reply window.');
    assert.deepEqual(await quoteChip(), { reply: null, badge: false });
    assert.match(await page.evaluate(() => document.querySelector('.chat-chip.quote').title), /^rivers chapter$/);
    await page.evaluate(() => { const ta = window.__app.chat.input; ta.attach = []; window.__app.chat.renderChips?.(ta); });

    // Esc closes it.
    await openBox();
    await page.keyboard.press('Escape');
    await until(async () => !(await box()).open, 'Esc did not close the reply box.');

    // So does a click on empty space: the conversation's margin, beside the messages.
    await openBox();
    const empty = await page.evaluate(() => {
      const s = window.__app.chat.scroller.getBoundingClientRect(), t = window.__app.chat.turns.getBoundingClientRect();
      const y = s.top + s.height / 2;
      for (let x = s.left + 4; x < t.left; x += 4) { const el = document.elementFromPoint(x, y); if (el && !el.closest('.chat-selbar') && !el.closest('a, button, input, textarea')) return { x, y }; }
      return null;
    });
    assert.ok(empty, 'No empty space beside the conversation to click.');
    await page.mouse.click(empty.x, empty.y);
    await until(async () => !(await box()).open, 'A click on empty space did not close the reply box.');

    // And opening another conversation.
    await openBox();
    await page.evaluate((id) => window.__app.chat.openSession(id), two);
    await until(async () => !(await box()).open, 'Opening another conversation did not close the reply box.');
  } catch (error) {
    console.log(logs.join('\n'));
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
