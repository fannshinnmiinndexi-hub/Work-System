'use strict';

// How Work starts (main.cjs parseArgs, main.js startup): `chat` (--chat) and a start with no folder
// open Chat with nothing open; `work` on a folder opens Work with Files; `work-r` (--remote) opens
// Work Remote's screen, and can switch to Chat for its one folder; Chat's tray window never takes
// Work Remote. Work from source on throwaway data, no Claude Code.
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

async function start(fixture, args, cwd) {
  const home = path.join(fixture, 'home'), data = path.join(fixture, 'data-' + randomUUID().slice(0, 8));
  for (const dir of [home, data]) fs.mkdirSync(dir, { recursive: true });
  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home };
  delete env.CLAUDE_CONFIG_DIR;
  const app = await _electron.launch({ executablePath: require('electron'), cwd, args: [root, '--mode=work', ...args], env });
  const page = await until(async () => app.windows().find(p => p.url().includes('work/dist-renderer/')), 'No Work window.');
  await until(() => page.evaluate(() => !!window.__app?.chat && !!window.__app.api), 'Work did not load.');
  await delay(300);
  const close = async () => {
    const pid = app.process().pid;
    const closed = await Promise.race([app.close().then(() => true, () => true), delay(15000).then(() => false)]);
    if (!closed) require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    try { fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  };
  return { app, page, close };
}

const state = (page) => page.evaluate(() => ({ chat: window.__app.chatOn, panels: window.__app.api.panels.map((p) => p.id), right: window.__app.chat.rightOpen,
  side: window.__app.chat.sideOpen, remote: !!document.querySelector('.rm-overlay') }));

test('chat, work and work-r start as she set them', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-start-');
  const folder = path.join(fixture, 'project');
  fs.mkdirSync(folder, { recursive: true });

  // `chat` in a folder: Chat, nothing open; going to Work shows nothing either (in sync with Chat, 2026-12-06).
  let w = await start(fixture, ['--chat', '--workspace=' + folder], folder);
  try {
    assert.deepEqual(await state(w.page), { chat: true, panels: [], right: false, side: false, remote: false }); // the sidebar shut too
    await w.page.evaluate(() => window.__app.setChat(false));
    assert.deepEqual((await state(w.page)).panels, [], 'Work opened a panel Chat did not have.');
    await w.page.evaluate(() => window.__app.setChat(true));
    assert.deepEqual(await state(w.page), { chat: true, panels: [], right: false, side: false, remote: false }, 'Chat came back from Work with a panel.');
  } finally { await w.close(); }

  // `work` in a folder: Work with Files, as always.
  w = await start(fixture, ['--workspace=' + folder], folder);
  try {
    assert.deepEqual(await state(w.page), { chat: false, panels: ['files'], right: false, side: false, remote: false });
  } finally { await w.close(); }

  // `work-r`: Work with Work Remote's screen; Chat is local only (no `chat-r`), and a Work Remote
  // window is the one temporary window that can switch to it, its sidebar holding its folder alone.
  w = await start(fixture, ['--remote', '--workspace=' + folder], folder);
  try {
    await until(() => w.page.evaluate(() => !!document.querySelector('.rm-overlay')), 'No Work Remote screen.');
    assert.equal((await state(w.page)).chat, false);
    await w.page.evaluate(() => { window.__app.chat.saveSideFolders([window.__app.workspace, 'C:\\Elsewhere']); window.__app.switchView(); });
    assert.equal((await state(w.page)).chat, true, 'A Work Remote window could not switch to Chat.');
    assert.deepEqual(await w.page.evaluate(() => window.__app.chat.sideFolders().length), 1, 'Chat in a Work Remote window listed other folders.');
    assert.equal(await w.page.evaluate(() => {
      const o = document.querySelector('.rm-overlay'), r = o.getBoundingClientRect();
      return o.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), true, 'Work Remote’s screen is under Chat.');
  } finally { await w.close(); }

  // `chat --remote` (no command does that now): the tray window, without Work Remote.
  w = await start(fixture, ['--chat', '--remote', '--workspace=' + folder], folder);
  try {
    await delay(500);
    const s = await state(w.page);
    assert.equal(s.chat, true); assert.equal(s.remote, false, 'Chat’s tray window took Work Remote.');
  } finally { await w.close(); }
});
