'use strict';

// Her report, 2026-12-11: a Chat message with many images came back "Not sent: Couldn't attach <its
// 9th>.png", and every send in the next minute failed on an earlier one. Chat saves each pasted image
// as a temp PNG just before typing its path into Claude Code, kept a minute (paste-images.cjs); it kept
// 8 at most. Here: 12 pasted images in one message, then 3 more right after, while the first 12 are
// still kept. Work from source on throwaway data, Claude Code a fake (fixtures/fake-claude.cjs), which
// shows "[Image #N]" for a pasted PNG path as Claude Code does.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(why);
}

test('Chat sends a message with 12 pasted images, then 3 more at once', { timeout: 180000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-images-');
  const dir = (name) => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const folder = dir('project'), home = dir('home'), data = dir('data'), bin = dir('bin');
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');
  fakeClaude(bin);
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home,
    WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog };
  delete env.CLAUDE_CONFIG_DIR;
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = bin + path.delimiter + process.env[pathKey];
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--chat', '--workspace=' + folder], env });
  app.process().stderr.on('data', (c) => logs.push(c.toString().trim()));
  try {
    const pc = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => pc.evaluate(() => !!window.__app?.chat && window.__app.chatOn), 'Work Chat did not load.');
    await until(() => pc.evaluate(() => window.__app.chat.defaults.connected === true), 'Chat did not read Claude Code’s settings.');

    // n images pasted into a box, as a screenshot is (each its own PNG, of its own colour).
    const paste = (selector, n, from) => pc.evaluate(async ({ selector, n, from }) => {
      const dt = new DataTransfer();
      for (let i = 0; i < n; i++) {
        const c = new OffscreenCanvas(48, 48), g = c.getContext('2d');
        g.fillStyle = `hsl(${(from + i) * 27} 70% 50%)`; g.fillRect(0, 0, 48, 48);
        dt.items.add(new File([await c.convertToBlob({ type: 'image/png' })], 'image.png', { type: 'image/png' }));
      }
      const ta = document.querySelector(selector);
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return ta.attach.filter((a) => a.kind === 'image').length;
    }, { selector, n, from });
    const transcript = (id) => path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
    const notSent = (id) => pc.evaluate((id) => (window.__app.chat.sessions.get(id)?.notes || []).filter((n) => /Not sent/.test(n)), id);
    // What Claude Code got with these words; a "Not sent" note in Chat fails at once, with it.
    const sent = (id, words, before = 0) => until(async () => {
      const notes = await notSent(id);
      if (notes.length > before) throw new Error(`"${words}": ${notes.at(-1)}`);
      const file = transcript(id);
      const line = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').find((l) => l.includes(words) && l.includes('"user"')) : null;
      return line ? JSON.parse(line).message.content : null;
    }, `"${words}" did not reach Claude Code.`, 90000);

    // A new conversation: 12 images and a line.
    await pc.evaluate(() => window.__app.chat.newConversation());
    assert.equal(await paste('.chat-home .chat-input', 12, 0), 12, 'The 12 images were not attached.');
    await pc.locator('.chat-home .chat-input').fill('Twelve pictures');
    await pc.locator('.chat-home .chat-input').press('Enter');
    const id = await until(() => pc.evaluate(() => window.__app.chat.current?.id || null), 'No conversation started.');
    const first = await sent(id, 'Twelve pictures');
    const firstPaths = first.match(/work-paste-[0-9a-f-]+\.png/g) || [];
    assert.equal(firstPaths.length, 12, 'Claude Code did not get all 12 images: ' + first);
    assert.equal(new Set(firstPaths).size, 12);
    assert.deepEqual(await notSent(id), []);

    // Right after (the first 12 still kept for their minute): 3 more in the same conversation.
    await until(() => pc.evaluate((id) => { const S = window.__app.chat.sessions.get(id); return S && !S.working && !S.writers; }, id), 'The conversation did not settle.', 40000);
    assert.equal(await paste('[placeholder="Type / for commands"]', 3, 12), 3, 'The 3 images were not attached.');
    await pc.locator('[placeholder="Type / for commands"]').fill('Three more');
    await pc.locator('[placeholder="Type / for commands"]').press('Enter');
    const second = await sent(id, 'Three more');
    assert.equal((second.match(/work-paste-[0-9a-f-]+\.png/g) || []).length, 3, 'Claude Code did not get the 3 images: ' + second);
    assert.deepEqual(await notSent(id), []);
  } catch (error) {
    error.message += '\n' + logs.slice(-20).join('\n');
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
