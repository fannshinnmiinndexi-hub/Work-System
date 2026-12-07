'use strict';

// The Work Remote app (scripts/remote-installer.cjs) from source: Work's entry in controller-only mode
// (WORK_REMOTE_ONLY=1), signing in to a full Work on the same PC as the host, over a loopback relay.
// Everything is disposable: throwaway data, folders and Claude home; no installed app, no real workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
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

test('the Work Remote app signs in, switches to the host’s Chat, and has no host side, MiniBrowser or Dreaming', { timeout: 120000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  const fixture = newRuntimeFixture('suite-remote-lite-');
  const logs = [], profilePaths = [], apps = [];
  const project = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const workspace = project('host workspace');
  const hostHome = project('host home'), liteHome = project('lite home');
  fs.writeFileSync(path.join(workspace, 'hello.txt'), 'on the host');
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const remote = (page, name, ...args) => page.evaluate(({ name, args }) => window.cw.remote[name](...args), { name, args });
  const mode = page => page.evaluate(() => window.__app?.remote.mode);
  const waitMode = (page, wanted) => until(async () => await mode(page) === wanted, 'Work did not enter mode ' + wanted);
  // The window of a Work page (the host has a folder; the Work Remote app has none).
  const workPage = (app, folder) => until(async () => {
    for (const page of app.windows()) {
      if (!page.url().includes('work/dist-renderer/')) continue;
      const argWorkspace = await page.evaluate(() => window.__app?.info.argWorkspace).catch(() => undefined);
      if (folder ? argWorkspace?.toLowerCase() === folder.toLowerCase() : await page.evaluate(() => !!window.__app).catch(() => false)) return page;
    }
  }, 'No Work window');

  async function launch(name, { lite, folder, home }) {
    const profile = randomUUID();
    profilePaths.push(path.join(root, '.mini-browser', 'tests', profile));
    const data = project(name + ' data');
    const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile,
      WORK_USER_DATA: data, WORK_REMOTE_RELAY: 'http://127.0.0.1:' + relay.server.address().port,
      CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe',
      USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1', // the host's Claude settings read from a throwaway home
      WORK_REMOTE_ONLY: lite ? '1' : '0', WORK_REMOTE_DEVICE: lite ? 'TEST-LAPTOP' : '' };
    delete env.CLAUDE_CONFIG_DIR;
    const app = await _electron.launch({
      executablePath: require('electron'), cwd: folder || fixture,
      args: lite ? [root, '--mode=work', '--remote'] : [root, '--mode=work', '--remote', '--workspace=' + folder], env,
    });
    apps.push(app);
    app.process().stderr.on('data', chunk => logs.push(name + ': ' + chunk.toString().trim()));
    return { app, data };
  }
  try {
    const H = await launch('Host', { folder: workspace, home: hostHome });
    const L = await launch('Lite', { lite: true, home: liteHome });
    const host = await workPage(H.app, workspace), lite = await workPage(L.app);
    await host.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    await lite.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    await remote(host, 'saveSettings', { stun: [] });
    await remote(lite, 'saveSettings', { stun: [] });
    const password = 'fixture password';
    const acct = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const { code } = await remote(host, 'share', acct.id);
    await waitMode(host, 'shared');
    await host.evaluate(() => window.__app.remote.close());

    // The app's own look: name, window title, the app's data apart from the full Work's.
    assert.equal(await lite.evaluate(() => window.__app.info.remoteOnly), true);
    assert.equal(await host.evaluate(() => window.__app.info.remoteOnly), false);
    assert.equal(await lite.title(), 'Work Remote');
    assert.equal(await lite.evaluate(() => document.querySelector('.tb-switch .tb-app').textContent), 'Work Remote');
    assert.equal(await L.app.evaluate(({ app }) => app.getName()), 'Work Remote');
    assert.equal(await L.app.evaluate(({ app }) => app.getPath('userData')) === await H.app.evaluate(({ app }) => app.getPath('userData')), false);

    // The sign-in screen: only the controller's choices. No account to create, none to manage, no share.
    assert.equal(await lite.getByRole('button', { name: /Sign in to a Work account/ }).isVisible(), true);
    assert.equal(await lite.getByRole('button', { name: /Create a Work account/ }).count(), 0);
    assert.equal(await lite.getByRole('button', { name: /Manage accounts/ }).count(), 0);
    assert.equal(await lite.getByRole('button', { name: /Share this folder|This folder is shared/ }).count(), 0);
    assert.equal(await host.evaluate(() => window.__app.remote.mode), 'shared');
    for (const method of ['accounts', 'accountFor', 'createAccount', 'share', 'stopSharing', 'changePassword', 'deleteAccount', 'createNetwork']) {
      await assert.rejects(remote(lite, method, method === 'createAccount' ? { folder: workspace, name: 'x', password: 'y' } : 'x'), /controls another PC and shares nothing/, method);
    }
    // Connection settings: join a Work network, but not make one.
    await lite.getByRole('button', { name: 'Connection settings' }).click();
    assert.equal(await lite.getByRole('button', { name: 'Make one on this PC' }).count(), 0);
    assert.equal(await lite.getByRole('button', { name: 'Join' }).count(), (await remote(lite, 'settings')).networkAvailable ? 1 : 0);
    await lite.getByRole('button', { name: 'Save' }).click();
    await lite.getByRole('button', { name: /Sign in to a Work account/ }).waitFor();

    // No Chat before signing in; the title bar's switch only says so.
    await lite.locator('.tb-switch').click({ force: true }).catch(() => {});
    assert.equal(await lite.evaluate(() => window.__app.chatOn), false);
    await lite.evaluate(() => window.__app.switchView());
    assert.equal(await lite.evaluate(() => window.__app.chatOn), false, 'Chat opened before signing in');

    // Sign in with the code, the account name and the password.
    assert.equal((await remote(lite, 'login', { code, account: 'fixture', password: 'wrong' })).ok, false);
    assert.equal((await remote(lite, 'login', { code, account: 'fixture', password })).ok, true);
    await waitMode(lite, 'remote');
    await waitMode(host, 'controlled');
    await lite.evaluate(() => window.__app.remoteWorkspace.ready());
    // The history board keeps the login.
    const history = await remote(lite, 'history');
    assert.equal(history.length, 1);
    assert.equal(history[0].account, 'fixture');

    // What it shows is the host's: the host's folder, its file.
    await until(() => lite.evaluate(() => window.__app.files.root), 'The host’s folder did not show.');
    assert.equal((await lite.evaluate(() => window.__app.files.root)).toLowerCase(), workspace.toLowerCase());

    // Chat through the host: the switch works while connected, and the host's Claude settings are read.
    await lite.evaluate(() => window.__app.switchView());
    assert.equal(await lite.evaluate(() => window.__app.chatOn), true);
    assert.equal(await lite.evaluate(() => document.querySelector('.tb-switch .tb-app').textContent), 'Work Chat');
    await until(() => lite.evaluate(() => window.__app.chat.defaults.connected === true), 'Chat did not read the host’s Claude Code settings.');
    await lite.evaluate(() => window.__app.switchView());
    assert.equal(await lite.evaluate(() => window.__app.chatOn), false);
    assert.equal(await lite.evaluate(() => document.querySelector('.tb-switch .tb-app').textContent), 'Work Remote');

    // No MiniBrowser or Dreaming: not in the browser panel's menu, not in the files menu, and refused underneath.
    await lite.evaluate(() => window.__app.showPanel('browser'));
    const menuLabels = async (open) => {
      await lite.evaluate(open);
      await lite.locator('.popup-menu').first().waitFor();
      const labels = await lite.locator('.popup-menu .popup-item').allInnerTexts();
      await lite.keyboard.press('Escape');
      await lite.evaluate(() => document.querySelectorAll('.popup-menu').forEach(m => m.remove()));
      return labels.join('|');
    };
    const browserMenu = await menuLabels(() => window.__app.browser.menu(document.body));
    assert.doesNotMatch(browserMenu, /MiniBrowser|Dreaming/);
    assert.match(browserMenu, /New tab/);
    await lite.evaluate(() => window.__app.showPanel('files'));
    const filesMenu = await menuLabels(() => window.__app.files.menu(document.body));
    assert.doesNotMatch(filesMenu, /MiniBrowser|Dreaming|Set as default/);
    assert.deepEqual(await lite.evaluate(() => window.cw.miniBrowser.native('status')), null);
    assert.deepEqual(await lite.evaluate(() => window.cw.miniBrowser.native('current')), []);

    // Its own tray icon, named Work Remote; X hides it there and the session goes on.
    const tray = await L.app.evaluate(() => global.__workTray.state());
    assert.equal(tray.icon, false, 'No Work Chat tray icon');
    assert.deepEqual(tray.remote.map(r => r.name), ['Work Remote']);
    const id = tray.remote[0].id;
    await lite.evaluate(() => window.cw.win.close());
    await until(async () => (await L.app.evaluate(() => global.__workTray.state())).remote[0].visible === false, 'X did not hide the window.');
    assert.equal(await mode(lite), 'remote');
    await L.app.evaluate((_e, id) => global.__workTray.remoteClick(id), id);
    await until(async () => (await L.app.evaluate(() => global.__workTray.state())).remote[0].visible, 'Open did not show the window.');
    // Exit ends the session and the app.
    const closed = new Promise(resolve => L.app.process().once('exit', resolve));
    L.app.evaluate((_e, id) => global.__workTray.remoteExit(id), id).catch(() => {});
    await Promise.race([closed, delay(15000).then(() => { throw new Error('Exit did not end the app.'); })]);
    await waitMode(host, 'shared');
  } catch (error) {
    error.message += '\nWork output:\n' + logs.join('\n');
    throw error;
  } finally {
    await Promise.allSettled(apps.map(app => app.close()));
    relay.server.close();
    for (const dir of profilePaths) fs.rmSync(dir, { recursive: true, force: true });
  }
});
