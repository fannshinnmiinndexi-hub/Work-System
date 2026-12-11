'use strict';

// Chat's sidebar search takes a session ID (her ask, 2026-12-11: "open a session by input the session ID
// in the search box in the left panel"): a listed conversation matches by its ID or its first 8
// characters; one in a folder the sidebar doesn't have, or in the other profile (claudee), is found in
// Claude Code's transcripts (chat-sessions.cjs find) and opens in its own folder's window, in its profile.
// Enter opens it. Work from source on throwaway data, no Claude Code.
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

test('Chat opens a conversation by its session ID from the sidebar search', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-find-id-');
  const home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  const alpha = path.join(fixture, 'alpha'), beta = path.join(fixture, 'beta'), gamma = path.join(fixture, 'gamma');
  for (const dir of [alpha, beta, gamma, home, data]) fs.mkdirSync(dir, { recursive: true });
  const conversation = (folder, words, config = '.claude') => {
    const projects = path.join(home, config, 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(projects, { recursive: true });
    const at = new Date(Date.now() - 3600e3).toISOString(), u = randomUUID();
    const lines = [{ type: 'user', uuid: u, timestamp: at, cwd: folder, message: { role: 'user', content: words } },
      { type: 'assistant', uuid: randomUUID(), parentUuid: u, timestamp: at, cwd: folder, message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: `About ${words}.` }] } }];
    const id = randomUUID();
    fs.writeFileSync(path.join(projects, id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  };
  const rivers = conversation(alpha, 'Tell me about rivers');
  const mountains = conversation(beta, 'Tell me about mountains'); // beta isn't in the sidebar
  const lakes = conversation(gamma, 'Tell me about lakes', '.claudee'); // the other profile

  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: alpha, args: [root, '--mode=work', '--chat', '--workspace=' + alpha], env });
  app.process().stderr.on('data', chunk => logs.push(chunk.toString().trim()));
  const windowOf = async (folder) => {
    for (const p of app.windows()) {
      if (!p.url().includes('work/dist-renderer/')) continue;
      const ws = await p.evaluate(() => window.__app?.workspace).catch(() => null);
      if (ws && ws.toLowerCase() === folder.toLowerCase()) return p;
    }
    return null;
  };
  try {
    const page = await until(async () => app.windows().find(p => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat && window.__app.chatOn), 'Chat did not load.');
    await page.evaluate(() => window.__app.chat.setSide(true));
    await page.locator('.chat-row', { hasText: 'rivers' }).waitFor();
    const search = page.locator('.chat-search');
    await page.locator('.chat-side-row', { hasText: 'Search' }).click();
    const rows = () => page.locator('.chat-list .chat-row').allTextContents();

    // Listed here: matched by the whole ID, or its first 8 characters; Enter opens it.
    await search.fill(rivers);
    await until(async () => (await rows()).join('|').includes('rivers'), 'The whole ID did not match its row.');
    assert.equal(await page.locator('.chat-row-found').count(), 0, 'A listed conversation was looked up again.');
    await search.press('Enter');
    await page.locator('.chat-agent', { hasText: 'About Tell me about rivers.' }).waitFor();
    assert.equal(await page.evaluate(() => window.__app.chat.current?.id), rivers);
    await search.fill(rivers.slice(0, 8).toUpperCase());
    await until(async () => (await rows()).some((t) => /rivers/.test(t)), 'The first 8 characters did not match.');

    // An ID nothing has: said so.
    await search.fill(randomUUID());
    await page.getByText('No conversation has this ID.').waitFor();

    // In a folder the sidebar doesn't have: found, shown with its folder, opened in that folder's window.
    await search.fill(mountains);
    const found = page.locator('.chat-row-found');
    await found.waitFor();
    assert.match(await found.textContent(), /mountains · beta$/);
    if (process.env.CHAT_FIND_SHOT) await page.screenshot({ path: process.env.CHAT_FIND_SHOT });
    await search.press('Enter');
    const betaPage = await until(() => windowOf(beta), 'Beta did not get a window of its own.');
    await betaPage.locator('.chat-agent', { hasText: 'About Tell me about mountains.' }).waitFor();
    assert.equal(await betaPage.evaluate(() => window.__app.chat.current?.id), mountains);

    // In the other profile: opened in its folder, in that profile (Claude Code's own config for it).
    await page.evaluate((id) => { const c = window.__app.chat; c.search.value = id; c.search.dispatchEvent(new Event('input')); }, lakes);
    await until(() => page.evaluate(() => /lakes · gamma$/.test(document.querySelector('.chat-row-found')?.textContent || '')), 'The claudee conversation was not found.');
    await page.evaluate(() => document.querySelector('.chat-row-found').click());
    const gammaPage = await until(() => windowOf(gamma), 'Gamma did not get a window of its own.');
    await gammaPage.locator('.chat-agent', { hasText: 'About Tell me about lakes.' }).waitFor();
    assert.deepEqual(await gammaPage.evaluate(() => [window.__app.chat.current?.id, window.__app.chat.current?.account]), [lakes, 'claudee']);
  } catch (error) {
    throw new Error(error.message + '\nWork output:\n' + logs.slice(-20).join('\n'), { cause: error });
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
    await app.close().catch(() => {});
    const p = path.join(root, '.mini-browser', 'tests', profile);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
});
