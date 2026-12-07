'use strict';

// The tray window and temporary windows (her design, 2026-12-05; main.cjs openTray, showUnit,
// hideTray, exitTray). Start (no folder) opens the tray window in Chat with nothing open; its X hides
// it to the tray and a second start brings it back; a folder's window has a browser of its own; a
// window from `work` is temporary: no Chat (a note instead), and its X closes it; the tray's icon
// follows light and dark; its Exit closes the tray window. `work-r` windows have tray icons of their
// own, numbered; X hides to it, Exit ends it. Work from source on throwaway data.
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

test('The tray window hides to the tray and comes back; temporary windows have no Chat and close', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-tray-');
  const home = path.join(fixture, 'home'), data = path.join(fixture, 'data'), alpha = path.join(fixture, 'alpha'), gamma = path.join(fixture, 'gamma');
  for (const dir of [home, data, alpha, gamma]) fs.mkdirSync(dir, { recursive: true });
  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  // Start later starts in Work's own folder (here Electron's), so with no folder. The first start is
  // `chat` on alpha (Playwright puts flags of its own first, which a start with no folder would misread).
  const exeDir = path.dirname(require('electron'));
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: alpha, args: [root, '--mode=work', '--chat', '--workspace=' + alpha], env });
  app.process().stderr.on('data', chunk => logs.push(chunk.toString().trim()));
  const tray = () => app.evaluate(() => global.__workTray.state());
  const launch = (args, cwd) => app.evaluate(({ app: a }, { exe, root, args, cwd }) => {
    a.emit('second-instance', {}, [], cwd, { mode: 'work', argv: [exe, root, '--mode=work', ...args], cwd, ppid: 0 });
  }, { exe: require('electron'), root, args, cwd });
  const pageOf = async (folder) => {
    for (const p of app.windows()) {
      if (!p.url().includes('work/dist-renderer/')) continue;
      const ws = await p.evaluate(() => window.__app?.info ? (window.__app.workspace || '') : null).catch(() => null);
      if (ws !== null && ws.toLowerCase() === folder.toLowerCase()) return p;
    }
    return null;
  };
  try {
    const page = await until(() => pageOf(alpha), 'No tray window.');
    await until(() => page.evaluate(() => window.__app?.chatOn), '`chat` did not open Chat.');
    // Nothing open: no panels, no sidebar; the tray icon is there.
    assert.deepEqual(await page.evaluate(() => [window.__app.info.argTray, window.__app.chat.sideOpen, window.__app.api.panels.length]), [true, false, 0]);
    let t = await until(async () => { const s = await tray(); return s.icon && s.units.length === 1 && s.units[0].visible && s; }, 'No tray icon, or the window is not shown.');
    assert.equal(t.tooltip, 'Work Chat');
    assert.match(t.image, /work-icon-v3\.ico$/);
    // Dark: the light `</>`, as MiniBrowser's tray does.
    await page.evaluate(() => window.cw.app.setState({ theme: 'dark' }));
    await until(async () => /work-tray-dark\.ico$/.test((await tray()).image), 'The tray icon did not follow dark.');
    assert.ok(fs.existsSync((await tray()).image), 'The dark tray icon is missing.');
    await page.evaluate(() => window.cw.app.setState({ theme: 'light' }));

    // X (in Work view as in Chat): hidden to the tray, not closed; the tray icon, or Start, brings it back.
    for (const chat of [false, true]) {
      await page.evaluate((on) => window.__app.setChat(on), chat);
      await page.evaluate(() => window.cw.win.close());
      await until(async () => { const s = await tray(); return s.icon && s.units.length === 1 && !s.units[0].visible; }, 'X did not hide the tray window (chat: ' + chat + ').');
      if (chat) await launch([], exeDir); else await app.evaluate(() => global.__workTray.click());
      await until(async () => (await tray()).units[0]?.visible, 'The tray window did not come back (chat: ' + chat + ').');
    }
    assert.equal(await page.evaluate(() => !!window.__app.chat), true, 'The tray window was reloaded.');
    // It fades (her ask): hidden with X, it comes back from clear to whole, not all at once.
    await page.evaluate(() => window.cw.win.close());
    await until(async () => !(await tray()).units[0].visible, 'X did not hide it.');
    const startOpacity = await app.evaluate(({ BrowserWindow }) => {
      global.__workTray.click();
      const w = BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('dist-renderer'));
      return w ? w.getOpacity() : -1;
    });
    assert.ok(startOpacity >= 0 && startOpacity < 0.5, 'It came back without fading in: ' + startOpacity);
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((x) => x.isVisible() && x.webContents.getURL().includes('dist-renderer') && x.getOpacity() === 1)), 'It never faded in all the way.');

    // `work` on gamma: a temporary window; no Chat there, a note instead (button and Ctrl+Shift+L).
    await launch(['--workspace=' + gamma], gamma);
    const temp = await until(() => pageOf(gamma), 'No temporary window for gamma.');
    await until(() => temp.evaluate(() => !!window.__app?.api), 'The temporary window did not load.');
    assert.equal(await temp.evaluate(() => window.__app.info.argTray), false);
    assert.equal((await tray()).units.length, 1, 'The temporary window joined the tray window.');
    await temp.locator('.tb-switch').click();
    await temp.locator('.toast', { hasText: 'temporary Work window' }).first().waitFor();
    await temp.keyboard.press('Control+Shift+L');
    assert.equal(await temp.evaluate(() => window.__app.chatOn), false, 'The temporary window went into Chat.');
    // Files' ⋯ › Set as default app: Windows Settings' Default apps page for Work (only Settings can choose).
    await app.evaluate(({ shell }) => { global.__opened = []; shell.openExternal = async (url) => { global.__opened.push(url); }; });
    await temp.evaluate(() => window.cw.app.defaultApps());
    assert.deepEqual(await app.evaluate(() => global.__opened), ['ms-settings:defaultapps?registeredAppUser=Work']);
    // A browser each, not shared.
    await page.evaluate(() => window.__app.showPanel('browser'));
    await temp.evaluate(() => window.__app.showPanel('browser'));
    const ids = await app.evaluate(async ({ BrowserWindow }) => {
      const out = {};
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('dist-renderer')) out[String(await w.webContents.executeJavaScript('window.__app?.workspace || ""')).toLowerCase()] = w.id;
      return out;
    });
    await until(() => app.evaluate((_e, ids) => Object.values(ids).every((id) => global.__workTray.hasBrowser(id)), ids), 'A browser panel had no session.');
    assert.equal(await app.evaluate((_e, { a, b }) => global.__workTray.sameBrowser(a, b), { a: ids[alpha.toLowerCase()], b: ids[gamma.toLowerCase()] }), false, 'The windows share one browser.');
    // Its X closes it; the tray window stays.
    await temp.evaluate(() => window.cw.win.close());
    await until(async () => !(await pageOf(gamma)), 'The temporary window did not close.');
    assert.equal((await tray()).units.length, 1);

    // `work-r` windows: a tray icon each (Work Remote's tower), named as files are; X hides to it,
    // Open brings it back, Exit closes it; a number let go is taken again.
    const r1 = path.join(fixture, 'remote one'), r2 = path.join(fixture, 'remote two'), r3 = path.join(fixture, 'remote three');
    for (const dir of [r1, r2, r3]) fs.mkdirSync(dir, { recursive: true });
    const remoteOf = async (folder) => (await tray()).remote.find((x) => x.workspace.toLowerCase() === folder.toLowerCase());
    await launch(['--remote', '--workspace=' + r1], r1);
    await launch(['--remote', '--workspace=' + r2], r2);
    const one = await until(() => remoteOf(r1), 'No tray icon for the first Work Remote window.');
    const two = await until(() => remoteOf(r2), 'No tray icon for the second Work Remote window.');
    assert.deepEqual([one.name, two.name], ['Work Remote', 'Work Remote (2)']);
    assert.match(one.image, /remote-tray-light\.ico$/);
    assert.ok(fs.existsSync(one.image));
    const p1 = await until(() => pageOf(r1), 'No page for the first Work Remote window.');
    await until(async () => (await remoteOf(r1)).visible, 'The Work Remote window did not show.');
    await p1.evaluate(() => window.cw.win.close());
    await until(async () => { const x = await remoteOf(r1); return x && !x.visible; }, 'X did not hide the Work Remote window to its icon.');
    await app.evaluate((_e, id) => global.__workTray.remoteClick(id), one.id);
    await until(async () => (await remoteOf(r1))?.visible, 'Open did not bring the Work Remote window back.');
    await app.evaluate((_e, id) => global.__workTray.remoteExit(id), one.id);
    await until(async () => !(await remoteOf(r1)) && !(await pageOf(r1)), 'Exit did not close the Work Remote window.');
    await launch(['--remote', '--workspace=' + r3], r3);
    assert.equal((await until(() => remoteOf(r3), 'No icon for the third.')).name, 'Work Remote', 'The free number was not taken again.');
    for (const x of (await tray()).remote) await app.evaluate((_e, id) => global.__workTray.remoteExit(id), x.id);
    await until(async () => !(await tray()).remote.length, 'Work Remote icons stayed.');

    // The tray's Exit: the tray window closes, and the icon goes.
    await app.evaluate(() => { global.__workTray.exit(); });
    await until(async () => { try { const s = await tray(); return !s.icon && !s.units.length; } catch { return true; } }, 'Exit did not close the tray window.');
  } catch (error) {
    if (logs.length) console.error(logs.join('\n'));
    throw error;
  } finally {
    const pid = app.process().pid;
    const closed = await Promise.race([app.close().then(() => true, () => true), delay(15000).then(() => false)]);
    if (!closed) require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    try { fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
});
