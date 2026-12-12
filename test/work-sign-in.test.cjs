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
const { once } = require('node:events');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { createRelay } = require('../work/electron/remote-relay.cjs');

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

// Her asks (2026-12-12): folders shared again at sign-in, and whether each window shows then. The first
// start makes the account and turns the switches on in Settings; the next ones are starts at sign-in.
test('at sign-in Work Remote shares the chosen folder by itself, keeps trying, and shows its window only when told to', { timeout: 180000 }, async () => {
  const fixture = newRuntimeFixture('suite-sign-in-share-');
  const folder = path.join(fixture, 'fixture project'), other = path.join(fixture, 'other PC');
  const dirs = { host: path.join(fixture, 'host data'), client: path.join(fixture, 'client data'), home: path.join(fixture, 'home') };
  for (const dir of [folder, other, ...Object.values(dirs)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'on the host disk');
  const open = async (port = 0) => { const r = createRelay({ poll: 100, lease: 2000 }); r.server.listen(port, '127.0.0.1'); await once(r.server, 'listening'); return r; };
  let relay = await open();
  const port = relay.server.address().port;
  const logs = [], apps = [];
  // One profile for each PC: Windows' encryption of the PC's identity (safeStorage) keeps its key there.
  const profiles = { [dirs.host]: randomUUID(), [dirs.client]: randomUUID() };
  const launch = async (data, args, extra = {}) => {
    const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profiles[data], WORK_USER_DATA: data,
      WORK_REMOTE_RELAY: 'http://127.0.0.1:' + port, WORK_REMOTE_SHARE_RETRY: '400', CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '',
      CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: dirs.home, WORK_PREVIEW_CLAUDE_MANAGER: '1', ...extra };
    delete env.CLAUDE_CONFIG_DIR;
    const app = await _electron.launch({ executablePath: require('electron'), cwd: path.dirname(require('electron')), args: [root, '--mode=work', ...args], env });
    apps.push(app);
    app.process().stderr.on('data', (chunk) => logs.push(chunk.toString().trim()));
    return app;
  };
  const tray = (app) => app.evaluate(() => global.__workTray.state());
  const pageOf = (app, remote) => until(async () => {
    for (const p of app.windows()) {
      if (p.url().includes('work/dist-renderer/') && await p.evaluate((r) => !!window.__app?.info && window.__app.info.argRemote === r, remote).catch(() => false)) return p;
    }
    return null;
  }, remote ? 'No Work Remote window.' : 'No Work Chat window.');
  const mode = (page) => page.evaluate(() => window.__app.remote.mode);
  const quit = async (app) => { await app.close(); apps.splice(apps.indexOf(app), 1); };
  const switchIn = (page, label) => page.locator('.chat-set-row', { hasText: label }).locator('input.chat-set-switch');
  try {
    // Make the account, and turn the switches on in Settings.
    let app = await launch(dirs.host, ['--remote', '--workspace=' + folder]);
    let page = await pageOf(app, true);
    const account = await page.evaluate((f) => window.cw.remote.createAccount({ folder: f, name: 'shared', password: 'fixture password' }), folder);
    await quit(app);
    app = await launch(dirs.host, ['--sign-in']);
    page = await pageOf(app, false);
    await until(async () => (await tray(app)).icon, 'No tray icon.');
    assert.equal((await tray(app)).remote.length, 0, 'A folder opened though its switch is off.');
    await app.evaluate(() => global.__workTray.click());
    await until(() => page.evaluate(() => !!window.__app?.chatOn), 'Not in Work Chat.');
    await page.evaluate(() => window.__app.chat.openSettings());
    await page.locator('.chat-set-tab', { hasText: 'Remote' }).click();
    const share = switchIn(page, 'fixture project');
    await share.waitFor();
    assert.equal(await share.isChecked(), false);
    await share.click();
    const turnOn = page.locator('.chat-set-start-off button');
    await turnOn.waitFor(); // Start at sign-in is off: it says so, and can turn it on
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'remote-off.png') });
    await turnOn.click();
    await until(async () => !(await turnOn.isVisible()) && await switchIn(page, 'Show Work Remote at sign-in').isVisible(), 'Start at sign-in did not turn on from Remote.');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'remote-on.png') });
    await page.locator('.chat-set-tab', { hasText: 'General' }).click();
    assert.equal(await switchIn(page, 'Start at sign-in').isChecked(), true);
    assert.equal(await switchIn(page, 'Show the window at sign-in').isChecked(), false);
    if (process.env.SHOT_DIR) { await switchIn(page, 'Show the window at sign-in').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'general.png') }); }
    await quit(app);

    // At sign-in with the network not up yet: both windows wait hidden, and the folder is shared once it is.
    await relay.close();
    app = await launch(dirs.host, ['--sign-in']);
    let host = await pageOf(app, true);
    await delay(1500);
    assert.equal(await mode(host), 'local');
    relay = await open(port);
    await until(async () => await mode(host) === 'shared', 'The folder was not shared at sign-in.');
    let t = await tray(app);
    assert.deepEqual(t.remote.map((r) => [r.workspace, r.visible]), [[folder, false]]);
    assert.deepEqual(t.units.map((u) => u.visible), [false]);

    // Another PC signs in and works in the window, which was never shown.
    const code = await host.evaluate(() => window.__app.remote.account.code);
    const C = await launch(dirs.client, ['--remote', '--workspace=' + other], { WORK_REMOTE_DEVICE: 'TEST-LAPTOP' });
    const client = await pageOf(C, true);
    const login = await client.evaluate((c) => window.cw.remote.login({ code: c, account: 'shared', password: 'fixture password' }), code);
    assert.equal(login.ok, true, JSON.stringify(login));
    await until(async () => await mode(host) === 'controlled' && await mode(client) === 'remote', 'The other PC did not take control.');
    await until(() => client.evaluate(() => window.__app.files.rootPath || window.__app.workspace).then((w) => String(w).toLowerCase() === folder.toLowerCase()), 'The other PC does not show the shared folder.');
    await client.evaluate((f) => window.__app.files.openFile(f), path.join(folder, 'notes.txt'));
    await until(() => client.evaluate(() => (window.__app.files.active?.model?.getValue() ?? window.__app.files.active?.text) === 'on the host disk'), 'The other PC could not read the host\'s file.');
    assert.equal((await tray(app)).remote[0].visible, false, 'Being controlled showed the window.');
    await client.evaluate(() => window.cw.remote.disconnect()); // its own close would ask first
    await until(async () => await mode(client) === 'local', 'The other PC did not leave.');
    await quit(C);
    await until(async () => await mode(host) === 'shared', 'Not waiting again after the other PC left.');

    // The line drops (a sleep, the network): shared again by itself.
    await relay.close();
    await until(async () => await mode(host) === 'local', 'The lost line was not noticed.');
    relay = await open(port);
    await until(async () => await mode(host) === 'shared', 'Not shared again after the line came back.');
    // Stop sharing is her word: it stays off until the next sign-in.
    await host.evaluate((id) => window.cw.remote.stopSharing(id), account.id);
    await delay(1500);
    assert.equal(await mode(host), 'local', 'Shared again after Stop sharing.');

    // Both windows set to show.
    page = await pageOf(app, false);
    await page.evaluate(() => window.cw.app.setSignInOptions({ show: true, remoteShow: true }));
    await quit(app);
    app = await launch(dirs.host, ['--sign-in']);
    await until(async () => { t = await tray(app); return t.units[0]?.visible && t.remote[0]?.visible; }, 'The windows did not show at sign-in.');
    host = await pageOf(app, true);
    await until(async () => await mode(host) === 'shared', 'Not shared at sign-in with its window shown.');
    await host.getByText('Sharing this window').waitFor();
    if (process.env.SHOT_DIR) await host.screenshot({ path: path.join(process.env.SHOT_DIR, 'shared-window.png') });
  } catch (error) {
    console.log(logs.join('\n'));
    throw error;
  } finally {
    // A failed step may leave a window that asks before closing.
    for (const app of apps) if (!await Promise.race([app.close().then(() => true, () => true), delay(5000)])) app.process().kill();
    await relay.close().catch(() => {});
  }
});
