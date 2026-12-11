'use strict';

// Start Work at sign-in (her ask, 2026-12-11; Work-Optimization-Plan item 4; work/electron/sign-in.cjs). Windows
// starts `Work.exe --sign-in`: Work opens hidden in the tray, and its tray icon brings the window; another
// --sign-in while it runs does nothing. Settings › General turns it on and off. On test data the switch is a
// field in Work's state, never the account's Run key. Work from source on throwaway data.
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

test('Work started at sign-in waits hidden in the tray; Settings turns the start at sign-in on and off', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-sign-in-');
  const home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [home, data]) fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const exeDir = path.dirname(require('electron'));
  const logs = [];
  // As Windows starts it: from its own folder, no folder given.
  const app = await _electron.launch({ executablePath: require('electron'), cwd: exeDir, args: [root, '--mode=work', '--sign-in'], env });
  app.process().stderr.on('data', (chunk) => logs.push(chunk.toString().trim()));
  const tray = () => app.evaluate(() => global.__workTray.state());
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible() && /dist-renderer/.test(w.webContents.getURL())).length);
  try {
    const t = await until(async () => { const s = await tray(); return s.icon && s.units.length === 1 && s; }, 'No tray icon after a start at sign-in.');
    await delay(800); // past ready-to-show
    assert.equal((await tray()).units[0].visible, false, 'The window showed at sign-in.');
    assert.equal(await visible(), 0, 'A window showed at sign-in.');
    assert.equal(t.tooltip, 'Work Chat');
    // Another --sign-in while Work runs: nothing more.
    await app.evaluate(({ app: a }, { exe, root, cwd }) => {
      a.emit('second-instance', {}, [], cwd, { mode: 'work', argv: [exe, root, '--mode=work', '--sign-in'], cwd, ppid: 0 });
    }, { exe: require('electron'), root, cwd: exeDir });
    await delay(500);
    assert.equal((await tray()).units.length, 1);
    assert.equal(await visible(), 0);
    // The tray icon brings the window, in Work Chat.
    await app.evaluate(() => global.__workTray.click());
    await until(async () => (await tray()).units[0]?.visible, 'The tray icon did not bring the window.');
    const page = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work page.');
    await until(() => page.evaluate(() => !!window.__app?.chatOn), 'Not in Work Chat.');

    // Settings › General: the switch, saved in Work's state on test data.
    assert.equal(await page.evaluate(() => window.cw.app.signIn()), false);
    await page.evaluate(() => window.__app.chat.openSettings());
    const row = page.locator('.chat-set-row', { hasText: 'Start at sign-in' });
    const box = row.locator('input.chat-set-switch');
    await until(async () => (await box.count()) === 1 && !(await box.isDisabled()), 'No Start at sign-in switch.');
    assert.equal(await box.isChecked(), false);
    await box.click();
    await until(() => page.evaluate(() => window.cw.app.signIn()), 'The switch did not turn it on.');
    const state = JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
    assert.equal(state.signInStart, true, 'Not kept in Work\'s state.');
    await box.click();
    await until(async () => (await page.evaluate(() => window.cw.app.signIn())) === false, 'The switch did not turn it off.');
  } catch (error) {
    console.log(logs.join('\n'));
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
