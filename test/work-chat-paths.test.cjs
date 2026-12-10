'use strict';

// Her asks of 2026-12-10: file paths in Claude's replies are links (a folder opens in Files, a page in the
// browser panel, any other file in Files at its line; those not on disk stay text); a whole path typed in
// Files' filter box opens; the Claude Code manager's Launch in UI starts a Work Chat conversation with its
// ticks. Work from source on throwaway data, no Claude Code.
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

test('Work Chat: paths in replies open, a whole path in Files\' filter opens, Launch in UI', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-paths-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data, path.join(folder, 'sub')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(folder, 'notes.md'), '# Notes\n\none\ntwo\nthree\n');
  fs.writeFileSync(path.join(folder, 'sub', 'deep.txt'), 'a\nb\nc\nd\n');
  fs.writeFileSync(path.join(folder, 'page.html'), '<!doctype html><title>Page</title><p>Hello</p>');
  const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  const at = (s) => new Date(Date.now() - 600e3 + s * 1000).toISOString();
  const u = randomUUID(), a = randomUUID(), id = randomUUID();
  const reply = 'I changed `notes.md` and sub/deep.txt:3, see the folder `sub/` and page.html in a browser. '
    + `The whole path is ${path.join(folder, 'notes.md')}. Not there: missing/gone.md, nor \`nowhere.md\`.`;
  fs.writeFileSync(path.join(projects, id + '.jsonl'), [
    { type: 'user', uuid: u, parentUuid: null, timestamp: at(0), cwd: folder, message: { role: 'user', content: 'What did you change?' } },
    { type: 'assistant', uuid: a, parentUuid: u, timestamp: at(5), cwd: folder, message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: reply }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');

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
    await page.evaluate(() => window.__app.setChat(true));
    await until(() => page.evaluate((id) => window.__app.chat.list?.some((x) => x.id === id), id), 'The conversation is not listed.');
    await page.evaluate((id) => window.__app.chat.openSession(id), id);

    // Only the paths that are there are links, each knowing what it is.
    const links = () => page.evaluate(() => [...document.querySelectorAll('#chat .chat-agent a.chat-path')].map((x) => [x.textContent, x.dataset.kind || '']));
    await until(async () => (await links()).length === 5 && (await links()).every(([, k]) => k), 'The reply\'s paths did not become links.').catch(async (e) => {
      console.log(JSON.stringify(await links()), await page.evaluate(() => document.querySelector('#chat .chat-agent')?.innerHTML || 'no reply'));
      throw e;
    });
    assert.deepEqual(await links(), [['notes.md', 'file'], ['sub/deep.txt:3', 'file'], ['sub/', 'dir'], ['page.html', 'file'], [path.join(folder, 'notes.md'), 'file']]);
    assert.match(await page.evaluate(() => document.querySelector('#chat .chat-agent').textContent), /missing\/gone\.md, nor nowhere\.md/, 'Paths not on disk stay as text.');
    assert.ok((await page.evaluate(() => document.querySelector('#chat .chat-agent').textContent)).includes(path.join(folder, 'notes.md')), 'Markdown ate a backslash of the whole path.');

    const click = (text) => page.evaluate((text) => [...document.querySelectorAll('#chat a.chat-path')].find((x) => x.textContent === text).click(), text);
    // A file: in Files, at its line.
    await click('sub/deep.txt:3');
    await until(() => page.evaluate(() => /deep\.txt$/.test(window.__app.files.active?.path || '')), 'The file did not open in Files.');
    assert.ok(await page.evaluate(() => !!window.__app.api.getPanel('files')), 'Files is not showing.');
    // A folder: open in the tree.
    await click('sub/');
    await until(() => page.evaluate((p) => window.__app.files.expanded.has(p), path.join(folder, 'sub')), 'The folder did not open in the tree.');
    // A page: in the browser panel.
    await click('page.html');
    await until(() => page.evaluate(() => !!window.__app.api.getPanel('browser')), 'The page did not open in the browser panel.');
    // Right-click: what else it can do.
    await page.evaluate(() => { const x = [...document.querySelectorAll('#chat a.chat-path')].find((y) => y.textContent === 'notes.md'); const r = x.getBoundingClientRect(); x.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 2, clientY: r.top + 2 })); });
    const items = await until(() => page.evaluate(() => [...document.querySelectorAll('.popup-menu .popup-item span:not(.popup-hint)')].map((x) => x.textContent)), 'No menu on right-click.');
    assert.deepEqual(items, ['Open', 'Open in browser panel', 'Open in Files', 'Show in folder', 'Copy path']);
    await page.evaluate(() => document.querySelectorAll('.popup-menu').forEach((m) => m.remove()));

    // Files' filter: a whole path, in quotes as Explorer copies it, with a line.
    await page.evaluate(() => window.__app.closePanel('browser'));
    await page.evaluate((p) => { const f = window.__app.files.filter; f.value = `"${p}":2`; f.dispatchEvent(new Event('input')); }, path.join(folder, 'notes.md'));
    await until(() => page.evaluate(() => !!document.querySelector('.tree .tree-row.path-hit')), 'The filter did not offer the path.');
    assert.equal(await page.evaluate(() => window.__app.files.filter.value), path.join(folder, 'notes.md') + ':2', 'The quotes stay in the box.');
    await page.evaluate(() => window.__app.files.filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await until(() => page.evaluate(() => /notes\.md$/.test(window.__app.files.active?.path || '') && window.__app.files.filter.value === ''), 'Enter did not open the file.');
    // A folder in this window's folder opens in the tree; a path that isn't there says so.
    await page.evaluate((p) => { const f = window.__app.files.filter; f.value = p; f.dispatchEvent(new Event('input')); }, path.join(folder, 'nope.md'));
    await until(() => page.evaluate(() => /No file or folder there/.test(document.querySelector('.tree')?.textContent || '')), 'A missing path was not said.');
    await page.evaluate(() => { const f = window.__app.files.filter; f.value = ''; f.dispatchEvent(new Event('input')); });

    // The Claude Code manager from a terminal's menu: Launch in UI starts a Work Chat conversation with its ticks.
    await page.evaluate(() => window.__app.addPanel('terminal'));
    await until(() => page.evaluate(() => !!window.__app.terminal), 'No terminal panel.');
    await page.evaluate(() => window.__app.terminal.menu(document.body));
    await page.evaluate(() => [...document.querySelectorAll('.popup-menu .popup-item')].find((x) => /Claude Code manager/.test(x.textContent)).click());
    await until(() => page.evaluate(() => !!document.querySelector('.ccm-box')), 'The manager did not open.');
    const buttons = await page.evaluate(() => [...document.querySelectorAll('.ccm-box .prompt-actions button')].map((b) => b.textContent));
    assert.deepEqual(buttons.slice(-2), ['Launch in UI', 'Launch in terminal']);
    await page.evaluate(() => [...document.querySelectorAll('.ccm-box .prompt-actions button')].find((b) => b.textContent === 'Launch in UI').click());
    await until(() => page.evaluate(() => !document.querySelector('.ccm-box') && !window.__app.chat.current && !!window.__app.chat.choice.config), 'Launch in UI did not start a conversation with the ticks.');
    assert.equal(await page.evaluate(() => Array.isArray(window.__app.chat.choice.config.tools)), true);
    // In a temporary Work window Work Chat can't open: it says why instead.
    assert.match(await page.evaluate(() => window.__app.noChat() || ''), /temporary Work window/);
  } catch (error) {
    console.log(logs.join('\n'));
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
