
'use strict';

// Two source Work hosts and a loopback relay. Nothing uses an installed app or a real workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { createRelay } = require('../work/electron/remote-relay.cjs');

const root = path.resolve(__dirname, '..');
const fault = (error, logs) => new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
async function until(check, why) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  throw new Error(why);
}

test('two Work instances share one live workspace, with host lock and fresh reconnect', { timeout: 115000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  const fixture = newRuntimeFixture('suite-remote-');
  const logs = [], profilePaths = [], apps = [], pasted = [];
  let shellToClose = 0;
  let requests = 0;
  const site = http.createServer((req, res) => {
    if (req.url === '/fixture') requests++;
    if (req.url === '/report.txt') {
      res.setHeader('Content-Disposition', 'attachment; filename="report.txt"');
      return res.end('downloaded on the host');
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Work Remote fixture</title><input aria-label="Host-only input"><p><button style="width:200px;height:80px" onclick="this.textContent=\'clicked\'">Click me</button><button onclick="this.textContent=\'Claude clicked\'">For Claude</button>' +
      '<p><select id="size" style="width:160px;height:40px"><option>Small</option><option>Medium</option><option>Large</option></select>' +
      '<p><input type="file" id="up" style="width:240px;height:40px">' +
      '<p><button id="ask" style="width:160px;height:40px" onclick="document.title = \'asked:\' + confirm(\'Sure?\')">Ask</button>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const outside = http.createServer((_req, res) => res.end('this PC’s own'));
  const project = name => {
    const dir = path.join(fixture, name);
    fs.mkdirSync(dir);
    return dir;
  };
  const workspace = project('host workspace');
  const clientFolder = project('client workspace');
  const another = project('second window');
  const file = path.join(workspace, 'draft.txt');
  const initial = 'on the host disk';
  const draft = 'a draft made before sharing';
  const edited = 'a save made from the other PC';
  fs.writeFileSync(file, initial);
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');

  const remote = (page, name, ...args) => page.evaluate(({ name, args }) => window.cw.remote[name](...args), { name, args });
  const mode = page => page.evaluate(() => window.__app?.remote.mode);
  const waitMode = (page, wanted) => until(async () => await mode(page) === wanted, 'Work did not enter mode ' + wanted);
  const getText = page => page.evaluate(() => {
    const tab = window.__app.files.active;
    return tab?.model?.getValue() ?? tab?.text;
  });
  const workPage = (app, folder) => until(async () => {
    for (const page of app.windows()) {
      if (page.url().includes('work/dist-renderer/') &&
          (await page.evaluate(() => window.__app?.info.argWorkspace))?.toLowerCase() === folder.toLowerCase()) return page;
    }
  }, 'No Work window for ' + folder);

  async function launch(folder, name) {
    const profile = randomUUID();
    profilePaths.push(path.join(root, '.mini-browser', 'tests', profile));
    const data = project(name + ' data');
    const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile,
      WORK_USER_DATA: data, WORK_REMOTE_RELAY: 'http://127.0.0.1:' + relay.server.address().port,
      CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe',
      WORK_REMOTE_DEVICE: name === 'Client' ? 'TEST-LAPTOP' : '' }; // the two on one PC, told apart (the host keeps its own name)
    const app = await _electron.launch({
      executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--remote', '--workspace=' + folder], env,
    });
    apps.push(app);
    app.on('console', message => { if (message.type() === 'error') logs.push(name + ': ' + message.text()); });
    logs.push(name + ': ' + JSON.stringify(await app.evaluate(({ app, BrowserWindow }) => ({
      argv: process.argv, where: process.cwd(), appPath: app.getAppPath(),
      windows: BrowserWindow.getAllWindows().map(w => w.webContents.getURL()),
    }))));
    app.process().stderr.on('data', chunk => logs.push(name + ': ' + chunk.toString().trim()));
    return { app, data };
  }
  try {
    const H = await launch(workspace, 'Host'), C = await launch(clientFolder, 'Client');
    const host = await workPage(H.app, workspace), client = await workPage(C.app, clientFolder);
    for (const page of [host, client]) await page.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    await client.keyboard.press('Escape');
    assert.equal(await client.getByRole('dialog', { name: 'Work Remote' }).isVisible(), true);
    await assert.rejects(client.evaluate(() => window.cw.pty.spawn({})), /Work Remote is using/);

    // Connection settings, through the screen on the client: no STUN servers, so nothing here
    // contacts the internet (both PCs are on this machine; their local addresses are enough).
    await client.getByRole('button', { name: 'Connection settings' }).click();
    assert.equal(await client.getByRole('radio', { name: /Direct when possible/ }).isChecked(), true);
    await client.getByLabel('STUN servers').fill('');
    await client.getByRole('button', { name: 'Save' }).click();
    await client.getByRole('button', { name: /Sign in to a Work account/ }).waitFor();
    assert.deepEqual((await remote(client, 'settings')).stun, []);
    await remote(host, 'saveSettings', { stun: [] });

    // The host's dev servers in its launch.json: "fixture" (already running: the site above) and
    // "app", a Vite dev server Work starts. The host has the fixture's page open. "outside" runs on
    // this machine but isn't in launch.json.
    const sitePort = site.address().port;
    const hostUrl = 'http://localhost:' + sitePort + '/fixture';
    const vitePort = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
    const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
    fs.mkdirSync(path.join(workspace, 'web'));
    fs.writeFileSync(path.join(workspace, 'web', 'index.html'), '<!doctype html><title>Vite</title><script type="module" src="/main.js"></script>');
    fs.writeFileSync(path.join(workspace, 'web', 'main.js'), "document.title = 'Vite v1';\n");
    fs.mkdirSync(path.join(workspace, '.claude'));
    fs.writeFileSync(path.join(workspace, '.claude', 'launch.json'), JSON.stringify({ version: '0.0.1', configurations: [
      { name: 'fixture', port: sitePort },
      { name: 'app', port: vitePort, runtimeExecutable: process.execPath,
        runtimeArgs: [viteBin, 'web', '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1', '--clearScreen', 'false'] },
    ] }));
    outside.listen(0, '127.0.0.1');
    await once(outside, 'listening');
    const password = 'fixture password';
    const acct = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const { code } = await remote(host, 'share', acct.id);
    await waitMode(host, 'shared');
    await host.evaluate(async ({ file, draft, hostUrl }) => {
      const app = window.__app;
      app.remote.close();
      await app.files.openFile(file);
      app.files.active.model.setValue(draft);
      app.openInBrowser(hostUrl);
      app.addPanel('terminal');
    }, { file, draft, hostUrl });
    await until(() => requests === 1, 'The host did not open its page.');
    const hostPty = await until(() => host.evaluate(() => window.__app.terminal.active?.ptyId), 'Host PTY did not start.');
    await host.evaluate(id => window.cw.pty.write(id, 'echo WORK_REMOTE_BEFORE\r'), hostPty);
    // The host terminal's credential for Claude's browser tools (as Claude Code there would have it).
    const tokenFile = path.join(fixture, 'browser-token.txt');
    await host.evaluate(({ id, file }) => window.cw.pty.write(id, `<nul set /p =%WORKSPACE_BROWSER_TOKEN%>"${file}"\r`), { id: hostPty, file: tokenFile });
    const browserToken = await until(() => { try { const v = fs.readFileSync(tokenFile, 'utf8').trim(); return /^[0-9a-f]{64}$/.test(v) && v; } catch { return false; } }, 'No browser tool credential on the host.');
    const hostWindow = await H.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html')).id);
    const claudeTool = (...args) => new Promise(resolve => execFile(process.execPath, [path.join(root, 'work', 'scripts', 'browser-connector.cjs'), ...args], {
      env: { ...process.env, WORK_USER_DATA: H.data, WORKSPACE_BROWSER_TOKEN: browserToken, WORKSPACE_WINDOW_ID: String(hostWindow) }, timeout: 60000 },
    (_error, stdout) => { try { resolve(JSON.parse(stdout)); } catch { resolve({ error: 'Not JSON: ' + stdout }); } }));

    const login = { code, account: 'fixture', password };
    assert.deepEqual(await remote(client, 'login', { ...login, password: 'wrong password' }), { ok: false, error: 'password' });
    await remote(host, 'stopSharing', acct.id);
    assert.deepEqual(await remote(client, 'login', login), { ok: false, error: 'not-shared' });
    await remote(host, 'share', acct.id);

    await client.getByRole('button', { name: /Sign in to a Work account/ }).click();
    await client.getByLabel('Connection code').fill(code);
    await client.getByLabel('Account name').fill('fixture');
    await client.getByLabel('Password', { exact: true }).fill(password);
    await client.getByRole('button', { name: 'Sign in' }).click();
    await waitMode(client, 'remote');
    await waitMode(host, 'controlled');
    await until(async () => await getText(client) === draft, 'Initial draft did not arrive.');
    assert.equal(fs.readFileSync(file, 'utf8'), initial);
    // The browser is the host's: its page shows on the PC in control as a picture, and nothing of
    // it loads there (remote-browser.cjs, browser-mirror.js).
    const clientPage = pattern => C.app.evaluate(({ webContents }, source) =>
      webContents.getAllWebContents().find(w => new RegExp(source).test(w.getURL()))?.getURL() || null, pattern.source);
    const hostTitled = title => H.app.evaluate(({ webContents }, title) => webContents.getAllWebContents().find(w => w.getTitle() === title)?.getURL() || null, title);
    await until(() => client.evaluate(url => window.__app.browser.active?.url === url && window.__app.browser.active.mirror, hostUrl), 'The host’s tab is not shown on the PC in control.');
    await client.evaluate(() => window.__app.api.getPanel('browser') || window.__app.addPanel('browser'));
    await until(() => client.evaluate(() => /^data:image\/jpeg/.test(document.querySelector('.wv-host:not(.hidden) .wv-mirror')?.src || '')), 'No picture of the host’s page.');
    assert.equal(await clientPage(/\/fixture$/), null, 'The host’s page loaded on the PC in control.');
    assert.equal(requests, 1, 'The page was fetched again.');
    // The session moves onto a direct WebRTC link; everything below runs over it.
    const pill = page => page.evaluate(() => document.querySelector('.rm-pill')?.textContent || '');
    await until(async () => (await remote(client, 'state')).link === 'direct', 'The session did not go direct.');
    await until(async () => (await pill(host)).includes('Direct') && (await pill(client)).includes('Direct'), 'The title bars do not show Direct.');
    const saved = (await remote(client, 'history'))[0];
    assert(saved && !JSON.stringify(saved).includes(password));
    assert(!fs.readFileSync(path.join(C.data, 'remote.json'), 'utf8').includes(password));

    // Over the direct link. The host's own keyboard stays locked; her clicks and typing on the
    // picture reach the host's page.
    const hostField = js => H.app.evaluate(({ webContents }, { url, js }) => webContents.getAllWebContents().find(w => w.getURL() === url).executeJavaScript(js), { url: hostUrl, js });
    const hostOwnTyping = await H.app.evaluate(async ({ webContents }, url) => {
      const page = webContents.getAllWebContents().find(contents => contents.getURL() === url);
      page.focus();
      await page.executeJavaScript('document.querySelector("input").focus()');
      for (const type of ['keyDown', 'char', 'keyUp']) page.sendInputEvent({ type, keyCode: 'X' });
      await new Promise(resolve => setTimeout(resolve, 300));
      return page.executeJavaScript('document.querySelector("input").value');
    }, hostUrl);
    assert.equal(hostOwnTyping, '', 'A page on the controlled host took the host’s own typing.');
    assert.equal(await host.evaluate(() => window.cw.menu.show({ html: '<button>host menu</button>', css: '' })), null);
    // Where something on the host's page is, as a point on the picture on the PC in control.
    const onPicture = async (selector) => {
      const spot = await hostField(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight]; })()`);
      return client.evaluate(([fx, fy]) => {
        const t = window.__app.browser.active, r = t.img.getBoundingClientRect();
        const s = Math.min(r.width / t.frameW, r.height / t.frameH);
        return { x: r.left + fx * t.frameW * s, y: r.top + fy * t.frameH * s };
      }, spot);
    };
    let at = await onPicture('button');
    await client.mouse.click(at.x, at.y);
    await until(async () => await hostField('document.querySelector("button").textContent') === 'clicked', 'A click on the picture did not reach the host’s page.');
    at = await onPicture('input');
    await client.mouse.click(at.x, at.y);
    await client.keyboard.type('Hi 你好');
    await client.keyboard.press('Backspace');
    await until(async () => await hostField('document.querySelector("input").value') === 'Hi 你', 'Typing on the picture did not reach the host’s page.');
    // Claude's browser tools on the controlled host: a click goes through the host's lock.
    // She has just typed in that page, so Claude's click waits until she has been away for 15 s (user-pause.cjs).
    const typedAt = Date.now();
    const clicked = await claudeTool('click', 'text=For Claude');
    assert.equal(clicked.result?.how, 'mouse', 'Claude’s click: ' + JSON.stringify(clicked));
    assert.ok(Date.now() - typedAt > 13000, 'Claude clicked while she was using the page from the PC in control.');
    assert.equal(await hostField('document.querySelectorAll("button")[1].textContent'), 'Claude clicked');
    // What the host's page would ask on the host's screen is asked on the PC in control.
    // A confirm: answered here, the page goes on there. (Playwright dismisses a dialog no one listens
    // for; a listener that does nothing leaves it to Work.)
    const hostPageTarget = await until(() => H.app.windows().find(p => p.url() === hostUrl), 'Playwright does not see the host’s page.');
    hostPageTarget.on('dialog', () => {});
    H.app.evaluate(({ webContents }, url) => { webContents.getAllWebContents().find(w => w.getURL() === url).executeJavaScript('document.title = "confirm:" + confirm("Proceed?")'); }, hostUrl);
    await client.locator('.choose-box', { hasText: 'Proceed?' }).waitFor({ timeout: 10000 });
    await client.locator('.choose-box').getByRole('button', { name: 'OK' }).click();
    await until(async () => await hostField('document.title') === 'confirm:true', 'The page’s confirm was not answered from the PC in control.');
    // A confirm opened by her own click, answered after a while: the click doesn't hold the session
    // (a call kept 15 s would end it).
    at = await onPicture('#ask');
    await client.mouse.click(at.x, at.y);
    await client.locator('.choose-box', { hasText: 'Sure?' }).waitFor({ timeout: 10000 });
    await delay(16000);
    await client.locator('.choose-box').getByRole('button', { name: 'OK' }).click();
    await until(async () => await hostField('document.title') === 'asked:true', 'The confirm opened by a click was not answered.');
    assert.equal((await remote(client, 'state')).mode, 'remote', 'The session ended while the page’s confirm waited.');
    // One the page drops (it reloads): its box goes from the PC in control too.
    H.app.evaluate(({ webContents }, url) => { webContents.getAllWebContents().find(w => w.getURL() === url).executeJavaScript('confirm("Stale?")'); }, hostUrl);
    await client.locator('.choose-box', { hasText: 'Stale?' }).waitFor({ timeout: 10000 });
    await H.app.evaluate(({ webContents }, url) => { webContents.getAllWebContents().find(w => w.getURL() === url).reload(); }, hostUrl);
    await client.locator('.choose-box', { hasText: 'Stale?' }).waitFor({ state: 'detached', timeout: 10000 });
    await until(async () => await hostField('document.readyState') === 'complete', 'The host’s page did not reload.');
    // A drop-down list: its options in a menu here, the choice set on the host's page.
    at = await onPicture('#size');
    await client.mouse.click(at.x, at.y);
    await client.locator('.popup-menu .popup-item', { hasText: 'Large' }).click();
    await until(async () => await hostField('document.querySelector("#size").value') === 'Large', 'The drop-down choice did not reach the host’s page.');
    // A file picker: this PC's file (its picker stubbed), uploaded into the host's folder and given to the page.
    const mine = path.join(clientFolder, 'for the form.txt');
    fs.writeFileSync(mine, 'chosen on the PC in control');
    await C.app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, mine);
    at = await onPicture('#up');
    await client.mouse.click(at.x, at.y);
    await until(async () => await hostField('document.querySelector("#up").files[0]?.name || ""') === 'for the form.txt', 'The file chosen on the PC in control did not reach the page’s file field.');
    assert.equal(fs.readFileSync(path.join(workspace, 'for the form.txt'), 'utf8'), 'chosen on the PC in control');
    // A download: into the host's folder, without a save dialog on the host; the PC in control is told.
    await hostField(`location.href = ${JSON.stringify(`http://localhost:${sitePort}/report.txt`)}`);
    await until(() => { try { return fs.readFileSync(path.join(workspace, 'report.txt'), 'utf8') === 'downloaded on the host'; } catch { return false; } }, 'The page’s download did not land in the host’s folder.');
    await until(() => client.evaluate(() => [...document.querySelectorAll('.toast')].some(t => /Downloaded report\.txt/.test(t.textContent))), 'The PC in control was not told of the download.');
    // A site permission: asked here.
    H.app.evaluate(({ webContents }, url) => { webContents.getAllWebContents().find(w => w.getURL() === url).executeJavaScript('Notification.requestPermission().then(p => { document.title = "permission:" + p; })'); }, hostUrl);
    await client.locator('.choose-box', { hasText: /Notifications|notifications/ }).waitFor({ timeout: 10000 });
    await client.locator('.choose-box').getByRole('button', { name: 'Block' }).click();
    await until(async () => await hostField('document.title') === 'permission:denied', 'The site permission was not answered from the PC in control.');
    // Dreaming, MiniBrowser and computer use stay out of Work Remote: not in the PC in control's menus.
    const menuItems = async (open) => {
      await client.evaluate(open);
      const items = await client.locator('.popup-menu .popup-item').allTextContents();
      await client.keyboard.press('Escape');
      await client.evaluate(() => document.querySelectorAll('.popup-menu').forEach(m => m.remove()));
      return items.join(' | ');
    };
    const browserMenu = await menuItems(() => window.__app.browser.menu(document.querySelector('.browser-tabs') || document.body));
    assert.match(browserMenu, /Agent tools/);
    assert.doesNotMatch(browserMenu, /MiniBrowser|Dreaming|Computer use/, 'Browser menu: ' + browserMenu);
    await client.evaluate(() => window.__app.api.getPanel('files') || window.__app.addPanel('files'));
    const filesMenu = await menuItems(() => window.__app.files.menu(document.body));
    assert.match(filesMenu, /Open in browser panel/);
    assert.doesNotMatch(filesMenu, /MiniBrowser|Dreaming/, 'Files menu: ' + filesMenu);
    // And the host's computer use isn't reachable from here.
    await assert.rejects(client.evaluate(() => window.cw.computer.set(true)), /Work Remote is using this window/);
    // The picture follows: the host's page changes, the picture after it.
    const firstPicture = await client.evaluate(() => window.__app.browser.active.frameKey);
    await hostField('document.body.style.background = "rgb(0, 90, 0)"');
    await until(() => client.evaluate(key => window.__app.browser.active.frameKey !== key, firstPicture), 'The picture did not follow the host’s page.');
    // A host's Vite dev server, started from a new tab on the PC in control: the host runs it and
    // opens it, and an edit on the host reloads it; the PC in control sees its tab.
    await client.evaluate(() => window.__app.browser.newTab());
    await client.getByRole('button', { name: 'Start app and open it' }).click();
    await until(() => hostTitled('Vite v1'), 'The dev server started from the PC in control did not open on the host.');
    await until(() => client.evaluate(() => window.__app.browser.active?.title === 'Vite v1'), 'The PC in control does not show the host’s new tab.');
    assert.equal(await clientPage(/^http:\/\/localhost:\d+\/$/), null, 'The dev server’s page loaded on the PC in control.');
    fs.writeFileSync(path.join(workspace, 'web', 'main.js'), "document.title = 'Vite v2';\n");
    await until(() => client.evaluate(() => window.__app.browser.active?.title === 'Vite v2'), 'An edit on the host did not reload its page.');
    // The address bar of the PC in control: the host's local HTML, loaded on the host.
    fs.mkdirSync(path.join(workspace, 'site', 'css'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'site', 'index.html'), '<title>Local page</title><link rel="stylesheet" href="css/main.css"><h1>Local</h1>');
    fs.writeFileSync(path.join(workspace, 'site', 'css', 'main.css'), 'h1 { color: rgb(0, 128, 128) }');
    const localPage = pathToFileURL(path.join(workspace, 'site', 'index.html')).href;
    await client.evaluate(url => window.__app.openInBrowser(url), localPage);
    await until(() => H.app.evaluate(async ({ webContents }) => {
      const page = webContents.getAllWebContents().find(w => w.getTitle() === 'Local page');
      return page && await page.executeJavaScript('getComputedStyle(document.querySelector("h1")).color === "rgb(0, 128, 128)"');
    }), 'The host’s local page did not load on the host.');
    await until(() => client.evaluate(url => window.__app.browser.active?.url === url, localPage), 'The address bar does not show the host’s file.');
    // Tabs: closing one from the PC in control closes it on the host.
    const tabsOn = page => page.evaluate(() => window.__app.browser.tabs.filter(t => t.id).map(t => t.url));
    const count = (await tabsOn(host)).length;
    await client.evaluate(() => window.__app.browser.closeTab(window.__app.browser.active));
    await until(async () => (await tabsOn(host)).length === count - 1 && (await tabsOn(client)).length === count - 1, 'A tab closed on the PC in control stayed open on the host.');
    // Work's own windows aside (its renderer, its pop-ups), no page is open on the PC in control.
    assert.deepEqual(await C.app.evaluate(({ webContents, BrowserWindow }) => {
      const own = new Set(BrowserWindow.getAllWindows().map(w => w.webContents.id));
      return webContents.getAllWebContents().filter(w => !own.has(w.id) && w.getType() !== 'backgroundPage' && /^(https?|file|work-remote-file):/.test(w.getURL()) && !/[\\/](work[\\/]dist-renderer|electron)[\\/]/.test(decodeURIComponent(w.getURL()))).map(w => w.getURL());
    }), [], 'A page loaded on the PC in control.');
    await client.evaluate(() => window.__app.closePanel('browser'));
    // A panel Claude opens or closes on the host (its work_panel tool) does the same on the PC in control.
    await until(() => host.evaluate(() => !window.__app.api.getPanel('browser')), 'The host kept the browser panel.');
    await host.evaluate(() => window.__app.agentPanel('browser', 'open'));
    await until(() => client.evaluate(() => !!window.__app.api.getPanel('browser')), 'A panel opened on the host did not open on the PC in control.');
    await host.evaluate(() => window.__app.agentPanel('browser', 'close'));
    await until(() => client.evaluate(() => !window.__app.api.getPanel('browser')), 'A panel closed on the host stayed open on the PC in control.');
    await until(() => host.evaluate(() => !window.__app.api.getPanel('browser')), 'The host’s panel came back.');

    // A remote launch from a terminal (work-remote.exe passes it on) closes that terminal once its
    // window shows: here a hidden cmd.exe with a console of its own.
    // Not execFileSync: the relay runs in this process, and a slow start past its 2 s lease drops the session.
    shellToClose = Number((await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "(Start-Process cmd.exe -ArgumentList '/d','/k' -WindowStyle Hidden -PassThru).Id"], { encoding: 'utf8', windowsHide: true })).stdout.trim());
    assert(shellToClose > 0);
    await C.app.evaluate(({ app }, { exe, cwd, root, ppid }) => {
      app.emit('second-instance', {}, [], cwd, { mode: 'work', argv: [exe, root, '--mode=work', '--remote', '--workspace=' + cwd], cwd, ppid });
    }, { exe: require('electron'), cwd: another, root, ppid: shellToClose });
    const second = await workPage(C.app, another);
    const running = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await until(() => !running(shellToClose), 'Work did not close the terminal of a remote launch.');
    shellToClose = 0;
    assert.deepEqual(await remote(second, 'login', login), { ok: false, error: 'in-use' });

    await host.evaluate(() => window.__app.files.editor.focus());
    await host.keyboard.type('must not type');
    assert.equal(await getText(host), draft);
    await assert.rejects(host.evaluate(({ file }) => window.cw.fs.write(file, 'must not save', 'none'), { file }), /Work Remote is using/);
    // The shared folder holds (3.0): the PC in control opens no file outside it, nor through a junction in it.
    fs.writeFileSync(path.join(another, 'outside.txt'), 'not shared');
    fs.symlinkSync(another, path.join(workspace, 'door'), 'junction');
    for (const outsideFile of [path.join(another, 'outside.txt'), path.join(workspace, 'door', 'outside.txt')]) {
      await assert.rejects(client.evaluate(f => window.cw.fs.read(f), outsideFile), /Only the shared folder/);
      await assert.rejects(client.evaluate(f => window.cw.fs.write(f, 'x', 'none'), outsideFile), /Only the shared folder/);
    }
    // A conversation of another folder on the host (its transcript's cwd) isn't read from afar: refused
    // once the host has indexed it (every 5 s at most), missing and unread before. One with no
    // transcript yet (a new one) is missing.
    const elsewhereId = '00000000-0000-4000-8000-000000000001';
    const projects = path.join(fixture, 'Host data', 'claude-fixture', '.claude', 'projects', 'elsewhere');
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, elsewhereId + '.jsonl'), JSON.stringify({ type: 'user', cwd: another, sessionId: elsewhereId, message: { role: 'user', content: 'not shared' } }) + '\n');
    await until(() => client.evaluate(id => window.cw.chat.read(id, 0, ''), elsewhereId).then(
      r => { assert.deepEqual(r, { missing: true }, 'A conversation of another folder was read from afar.'); return false; },
      e => /isn’t in the shared folder/.test(e.message)), 'A conversation of another folder was not refused.');
    assert.deepEqual(await client.evaluate(id => window.cw.chat.read(id, 0, ''), '00000000-0000-4000-8000-000000000000'), { missing: true });
    fs.rmSync(path.join(workspace, 'door'));

    // The chat between the two PCs, each named by its device: the PC in control writes and the
    // host's chat opens by itself; the host's person clicks into it and answers through the lock,
    // and those keys reach nothing else of Work.
    const hostName = (await remote(client, 'state')).session.host;
    await client.locator('.rt-bubble').click();
    await client.locator('.rt-input').fill('Hello from the laptop');
    await client.locator('.rt-input').press('Enter');
    const hostChat = host.locator('.rt-box');
    await hostChat.locator('.rt-text', { hasText: 'Hello from the laptop' }).waitFor({ timeout: 10000 });
    assert.equal(await hostChat.locator('.rt-title').innerText(), 'TEST-LAPTOP');
    assert.equal(await hostChat.locator('.rt-who b').first().innerText(), 'TEST-LAPTOP');
    await hostChat.locator('.rt-input').click();
    await delay(300); // its focus reaches the main process
    await host.keyboard.type('Hi, I see it');
    await host.keyboard.press('Enter');
    await client.locator('.rt-line:not(.mine) .rt-text', { hasText: 'Hi, I see it' }).waitFor({ timeout: 10000 });
    assert.equal(await client.locator('.rt-title').innerText(), hostName);
    assert.equal(await client.locator('.rt-line:not(.mine) .rt-who b').innerText(), hostName);
    assert.equal(await client.locator('.rt-line.mine .rt-who b').innerText(), 'TEST-LAPTOP');
    assert.equal(await host.locator('.rt-line.mine .rt-text').innerText(), 'Hi, I see it');
    assert.equal(await getText(host), draft, 'Keys typed in the chat reached the host’s editor.');
    // Out of the chat, the host's keys are locked again.
    await host.evaluate(() => document.activeElement.blur());
    await delay(300);
    await host.keyboard.type('must not type');
    assert.equal(await getText(host), draft);
    assert.equal(await host.locator('.rt-input').inputValue(), '');
    await client.locator('.rt-box').getByRole('button', { name: 'Fold' }).click();
    // She puts it anywhere: a drag moves the button without opening it; the window opens at that spot
    // (inside Work's window), and dragging the window by its title takes the button along.
    const corner = r => ({ right: Math.round(r.x + r.width), bottom: Math.round(r.y + r.height) });
    const near = (a, b) => Math.abs(a - b) <= 2;
    const drag = async (from, to) => { await client.mouse.move(from.x, from.y); await client.mouse.down(); await client.mouse.move(to.x, to.y, { steps: 6 }); await client.mouse.up(); };
    const b0 = await client.locator('.rt-bubble').boundingBox();
    await drag({ x: b0.x + 22, y: b0.y + 22 }, { x: 400, y: 300 });
    const b1 = await client.locator('.rt-bubble').boundingBox();
    assert(near(b1.x + 22, 400) && near(b1.y + 22, 300), 'The button did not follow the drag.');
    assert.equal(await client.locator('.rt-box').isVisible(), false, 'A drag opened the chat.');
    await client.locator('.rt-bubble').click();
    const w1 = await client.locator('.rt-box').boundingBox();
    assert(near(corner(w1).right, corner(b1).right) && w1.y >= 0, 'The window did not open at the button’s spot.');
    await drag({ x: w1.x + 60, y: w1.y + 20 }, { x: w1.x + 160, y: w1.y + 60 });
    const w2 = await client.locator('.rt-box').boundingBox();
    assert(near(w2.x, w1.x + 100) && near(w2.y, w1.y + 40), 'The window did not follow its title.');
    await client.locator('.rt-box').getByRole('button', { name: 'Fold' }).click();
    const b2 = await client.locator('.rt-bubble').boundingBox();
    assert(near(corner(b2).right, corner(w2).right) && near(corner(b2).bottom, corner(w2).bottom), 'The button did not stay where the window was.');

    for (const method of ['minimize', 'maximize', 'restore']) {
      await H.app.evaluate(({ BrowserWindow }, method) => {
        BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('work/dist-renderer/'))[method]();
      }, method);
      await waitMode(client, 'remote');
      await waitMode(host, 'controlled');
    }

    // Window controls change only their own window: they work on the PC in control, not on the
    // controlled host.
    // The Work window of a folder, as globalThis.workWindow in that app's main process.
    const findWindow = (app, folder) => app.evaluate(async ({ BrowserWindow }, folder) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.webContents.getURL().includes('work/dist-renderer/')) continue;
        const shown = await w.webContents.executeJavaScript('window.__app?.info.argWorkspace');
        if (shown?.toLowerCase() === folder.toLowerCase()) { globalThis.workWindow = w; return true; }
      }
      return false;
    }, folder);
    assert.equal(await findWindow(H.app, workspace), true);
    assert.equal(await findWindow(C.app, clientFolder), true);
    const workWindow = app => app.evaluate(() => {
      const win = globalThis.workWindow;
      return { zoom: win.webContents.getZoomLevel(), onTop: win.isAlwaysOnTop(), ratio: Math.round(win.getBounds().width / win.getBounds().height * 100) };
    });
    const before = await workWindow(H.app);
    await client.evaluate(() => window.__app.files.editor.focus());
    await client.keyboard.press('Control+Equal');
    await until(async () => (await workWindow(C.app)).zoom === 0.5, 'Ctrl + did not zoom the window in control.');
    await client.keyboard.press('Control+Digit0');
    await until(async () => (await workWindow(C.app)).zoom === 0, 'Ctrl 0 did not reset its zoom.');
    await client.evaluate(() => window.__app.setTextZoom(true));
    await client.evaluate(() => window.cw.win.zoom(1));
    await until(() => client.evaluate(() => window.__app.textZoom.level === 0.5), 'Text zoom did not size the text.');
    assert.equal((await workWindow(C.app)).zoom, 0);
    await client.evaluate(() => window.__app.setTextZoom(false));
    assert.equal(await client.evaluate(() => window.cw.win.pin()), true);
    assert.equal((await workWindow(C.app)).onTop, true);
    assert.equal(await client.evaluate(() => window.cw.win.pin()), false);
    assert.equal(await client.evaluate(() => window.cw.win.book(true)), true);
    assert.equal((await workWindow(C.app)).ratio, 133);
    assert.equal(await client.evaluate(() => window.cw.win.book(false)), false);
    // Hidden bars: the main process watches the top edge and brings the title bar back.
    await client.evaluate(() => window.__app.setBarsHidden(true));
    await C.app.evaluate(({ screen }) => {
      const win = globalThis.workWindow;
      const bounds = win.getContentBounds();
      globalThis.realCursor = screen.getCursorScreenPoint;
      screen.getCursorScreenPoint = () => ({ x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + 2 });
      win.isFocused = () => true;
    });
    await until(() => client.evaluate(() => document.body.classList.contains('bars-peek')), 'Hidden bars did not come back at the top edge.');
    await C.app.evaluate(({ screen }) => {
      screen.getCursorScreenPoint = globalThis.realCursor;
      delete globalThis.workWindow.isFocused;
    });
    await client.evaluate(() => window.__app.setBarsHidden(false));
    assert.equal(await host.evaluate(() => window.cw.win.pin()), false);
    assert.equal(await host.evaluate(() => window.cw.win.book(true)), false);
    await host.evaluate(() => window.cw.win.zoom(1));
    await delay(300);
    assert.deepEqual(await workWindow(H.app), before, 'The controlled host must not change its window.');
    await waitMode(client, 'remote');

    const termOutput = page => page.evaluate(() => {
      const term = window.__app.terminal.active?.term;
      if (!term) return '';
      const b = term.buffer.active;
      return Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true)).join('\n');
    });
    await until(async () => (await termOutput(client)).includes('WORK_REMOTE_BEFORE'), 'Initial terminal output did not arrive.');
    await client.evaluate(id => window.cw.pty.write(id, 'echo WORK_REMOTE_DURING\r'), hostPty);
    await until(async () => (await termOutput(host)).includes('WORK_REMOTE_DURING') &&
      (await termOutput(client)).includes('WORK_REMOTE_DURING'), 'Host terminal did not echo to both Work windows.');
    const newPty = await client.evaluate(async () => (await window.__app.terminal.add()).ptyId);
    await until(() => host.evaluate(id => window.__app.terminal.active?.ptyId === id, newPty), 'The new remote terminal did not appear on the host.');
    const checkCwd = 'if /i "%CD%"=="' + workspace + '" echo WORK_REMOTE_CWD_%CD:~-9%\r';
    await client.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: newPty, command: checkCwd });
    const reportsHostFolder = async page => (await termOutput(page)).split('\n').includes('WORK_REMOTE_CWD_workspace');
    await until(async () => await reportsHostFolder(host) && await reportsHostFolder(client),
      'The remote terminal did not start in the host workspace.');

    // A paste on the PC in control takes its own clipboard (a fake one here), never the host's.
    await H.app.evaluate(({ clipboard }) => {
      for (const name of ['read', 'readText', 'has', 'readImage']) clipboard[name] = () => { globalThis.hostClipboardRead = true; throw new Error('host clipboard'); };
    });
    const clientClipboard = (text, image) => C.app.evaluate(({ clipboard, ClipboardItem }, { text, image }) => {
      const items = image ? [new ClipboardItem({ 'image/png': new Blob([Buffer.from(image, 'base64')], { type: 'image/png' }) })] : [];
      clipboard.read = async () => items;
      clipboard.readText = () => text;
      clipboard.has = () => !!image;
    }, { text, image: image?.toString('base64') });
    const paste = mode => client.evaluate(({ id, mode }) => window.cw.pty.clipboard(id, mode), { id: newPty, mode });
    const png = fs.readFileSync(path.join(root, 'work', 'build', 'work-icon-v3.png'));
    await clientClipboard('pasted on the PC in control', png);
    assert.deepEqual(await paste('text'), { text: 'pasted on the PC in control' });
    const sent = await paste('claude');
    pasted.push(sent.imagePath);
    assert.deepEqual(fs.readFileSync(sent.imagePath), png, 'The image did not arrive on the host whole.');
    await clientClipboard('', png);
    assert.deepEqual(await paste('default'), { notice: 'Through Work Remote, images paste only into Claude Code.' });
    // An image too large for one message is scaled down first.
    const big = Buffer.from(await C.app.evaluate(({ nativeImage }) => {
      const width = 1800, height = 1200, bitmap = Buffer.alloc(width * height * 4);
      for (let i = 0; i < bitmap.length; i++) bitmap[i] = i % 4 === 3 ? 255 : Math.random() * 256 | 0;
      return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG().toString('base64');
    }), 'base64');
    assert(big.length > 4 * 1024 * 1024, 'The large fixture image is too small.');
    await clientClipboard('', big);
    const scaled = await paste('claude');
    pasted.push(scaled.imagePath);
    const scaledBytes = fs.readFileSync(scaled.imagePath);
    assert(scaledBytes.length <= 4 * 1024 * 1024 && scaledBytes.subarray(1, 4).toString() === 'PNG', 'The large image was not scaled to fit.');
    // Through the terminal itself: Ctrl+Shift+V types into the host's shell.
    await clientClipboard('echo WORK_REMOTE_PASTED', null);
    await client.evaluate(() => window.__app.terminal.focus());
    await client.keyboard.press('Control+Shift+V');
    await until(async () => (await termOutput(host)).includes('echo WORK_REMOTE_PASTED'), 'A paste on the PC in control did not reach the host terminal.');
    await client.evaluate(id => window.cw.pty.write(id, '\r'), newPty);
    await until(async () => (await termOutput(host)).split('\n').includes('WORK_REMOTE_PASTED'), 'The pasted command did not run on the host.');
    assert.equal(await H.app.evaluate(() => globalThis.hostClipboardRead === true), false, 'The host clipboard must not be read.');

    // Downloads: a host's file comes to the PC in control piece by piece, into the folder chosen
    // in the Work Remote menu (a stand-in for the folder picker here). A name already there stays.
    const downloads = project('client downloads');
    await C.app.evaluate(({ dialog, shell }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      shell.showItemInFolder = file => { globalThis.shownDownload = file; };
    }, downloads);
    await client.locator('.rm-pill').click();
    await client.locator('.popup-item', { hasText: 'Change…' }).click();
    await until(async () => await remote(client, 'downloadFolder') === downloads, 'The download folder was not changed from the menu.');
    await client.locator('.rm-pill').click();
    await client.locator('.popup-item', { hasText: 'Downloads go to:' }).waitFor();
    await client.evaluate(() => document.querySelectorAll('.popup-menu').forEach(menu => menu.remove()));
    const archive = path.join(workspace, 'archive.bin');
    const archiveData = randomBytes(3 * 1024 * 1024 + 17);
    fs.writeFileSync(archive, archiveData);
    fs.writeFileSync(path.join(downloads, 'archive.bin'), 'already here');
    const finished = (page, count) => until(() => page.evaluate(count => {
      const list = [...window.__app.remote.downloads.values()];
      return list.length >= count && list.every(d => ['done', 'failed'].includes(d.state)) &&
        list.map(d => ({ state: d.state, path: d.path || null, error: d.error || null }));
    }, count), 'A download did not finish.');
    // The tray keeps a finished transfer for 20 s: the form's upload above may still be in it.
    await client.evaluate(() => [...window.__app.remote.downloads.values()].forEach(d => window.__app.remote.dismissDownload(d)));
    // Right-click the file in the tree: Work's own menu on the PC in control.
    const archiveRow = client.locator('.tree-row', { has: client.locator('.tree-name', { hasText: /^archive\.bin$/ }) });
    await until(async () => {
      await client.evaluate(() => window.__app.files.refreshTree());
      return await archiveRow.count() === 1;
    }, 'The new file did not show in the tree on the PC in control.');
    await archiveRow.click({ button: 'right' });
    await client.locator('.popup-item', { hasText: 'Download to this PC' }).click();
    let results = await finished(client, 1);
    assert.deepEqual(results, [{ state: 'done', path: path.join(downloads, 'archive (1).bin'), error: null }]);
    assert.deepEqual(fs.readFileSync(path.join(downloads, 'archive (1).bin')), archiveData, 'The download did not arrive whole.');
    assert.equal(fs.readFileSync(path.join(downloads, 'archive.bin'), 'utf8'), 'already here');
    await client.locator('.rm-download .rm-link', { hasText: 'Show in folder' }).click();
    await until(() => C.app.evaluate(() => globalThis.shownDownload), 'Show in folder did nothing.');
    // A row still downloading has no link, and no stray "null" where it goes.
    const going = await client.evaluate(() => {
      const remote = window.__app.remote;
      remote.downloadEvent({ id: 'still-going', name: 'still going.bin', state: 'progress', received: 1, size: 2 });
      const d = remote.downloads.get('still-going'), text = d.row.textContent;
      remote.dismissDownload(d);
      return text;
    });
    assert.equal(going, 'still going.bin1 B of 2 B', 'A download in progress shows something extra.');
    // A file Work can't show offers the same download.
    await archiveRow.click();
    await client.getByRole('button', { name: 'Download to this PC' }).click();
    results = await finished(client, 2);
    assert.equal(results[1].path, path.join(downloads, 'archive (2).bin'));
    // The host reads only inside the shared folder.
    const outsideFile = path.join(fixture, 'outside.txt');
    fs.writeFileSync(outsideFile, 'not shared');
    await remote(client, 'download', outsideFile);
    results = await finished(client, 3);
    assert.deepEqual(results[2], { state: 'failed', path: null, error: 'Only the shared folder’s files are open through Work Remote.' });
    assert.deepEqual(fs.readdirSync(downloads).sort(), ['archive (1).bin', 'archive (2).bin', 'archive.bin']);
    await client.evaluate(() => [...window.__app.remote.downloads.values()].forEach(d => window.__app.remote.dismissDownload(d)));

    // Uploads: files of the PC in control go into a folder of the host, chosen in its own file
    // picker (a stand-in here) from the tree's menu. A name already there stays.
    const outbox = project('client outbox');
    const report = path.join(outbox, 'report.bin'), reportData = randomBytes(2 * 1024 * 1024 + 5);
    const notes = path.join(outbox, 'notes.txt');
    fs.writeFileSync(report, reportData);
    fs.writeFileSync(notes, 'from the PC in control');
    const inbox = path.join(workspace, 'inbox');
    fs.mkdirSync(inbox);
    fs.writeFileSync(path.join(inbox, 'notes.txt'), 'already on the host');
    await C.app.evaluate(({ dialog }, files) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files }); }, [report, notes]);
    const inboxRow = client.locator('.tree-row', { has: client.locator('.tree-name', { hasText: /^inbox$/ }) });
    await until(async () => {
      await client.evaluate(() => window.__app.files.refreshTree());
      return await inboxRow.count() === 1;
    }, 'The host folder did not show in the tree on the PC in control.');
    await inboxRow.click({ button: 'right' });
    await client.locator('.popup-item', { hasText: 'Upload from this PC' }).click();
    results = await finished(client, 2);
    assert.deepEqual(results, [
      { state: 'done', path: path.join(inbox, 'report.bin'), error: null },
      { state: 'done', path: path.join(inbox, 'notes (1).txt'), error: null },
    ]);
    assert.deepEqual(fs.readFileSync(path.join(inbox, 'report.bin')), reportData, 'The upload did not arrive whole.');
    assert.equal(fs.readFileSync(path.join(inbox, 'notes (1).txt'), 'utf8'), 'from the PC in control');
    assert.equal(fs.readFileSync(path.join(inbox, 'notes.txt'), 'utf8'), 'already on the host');
    // The uploaded file shows in the tree on the PC in control.
    const uploadedRow = client.locator('.tree-row', { has: client.locator('.tree-name', { hasText: /^report\.bin$/ }) });
    await until(async () => {
      await client.evaluate(() => window.__app.files.refreshTree());
      return await uploadedRow.count() === 1;
    }, 'The uploaded file did not show in the tree on the PC in control.');
    // The host takes uploads only inside the shared folder.
    const outsideFolder = project('host outside');
    await remote(client, 'upload', notes, outsideFolder);
    results = await finished(client, 3);
    assert.deepEqual(results[2], { state: 'failed', path: null, error: 'Uploads go only into the shared folder.' });
    assert.deepEqual(fs.readdirSync(outsideFolder), []);
    assert.deepEqual(fs.readdirSync(inbox).sort(), ['notes (1).txt', 'notes.txt', 'report.bin'], 'An upload left a temporary file.');
    await client.evaluate(() => [...window.__app.remote.downloads.values()].forEach(d => window.__app.remote.dismissDownload(d)));

    // Previews: images, video, audio and PDFs show on the host from its disk, and on the PC in
    // control through work-remote-file:, video and audio streamed in byte ranges.
    const media = {
      image: path.join(workspace, 'icon.png'), video: path.join(workspace, 'clip.webm'),
      audio: path.join(workspace, 'tone.wav'), pdf: path.join(workspace, 'page.pdf'), large: path.join(workspace, 'large.png'),
    };
    fs.writeFileSync(media.image, png);
    const rate = 22050, samples = rate * 8; // 8 s of a tone, about 350 KB: several pieces
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i / 8) * 6000), 44 + i * 2);
    fs.writeFileSync(media.audio, wav);
    fs.writeFileSync(media.pdf, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    fs.writeFileSync(media.large, Buffer.alloc(26 * 1024 * 1024));
    // A short WebM, recorded from a canvas.
    fs.writeFileSync(media.video, Buffer.from(await client.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 120 });
      const context = canvas.getContext('2d');
      const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: 'video/webm;codecs=vp8' });
      const chunks = [];
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.start(100);
      for (let i = 0; i < 20; i++) { context.fillStyle = `hsl(${i * 18}, 80%, 50%)`; context.fillRect(0, 0, 160, 120); await new Promise(r => setTimeout(r, 50)); }
      const stopped = new Promise(r => { recorder.onstop = r; });
      recorder.stop();
      await stopped;
      const url = await new Promise(r => { const reader = new FileReader(); reader.onload = () => r(reader.result); reader.readAsDataURL(new Blob(chunks)); });
      return url.slice(url.indexOf(',') + 1);
    }), 'base64'));
    const shown = (page, kind) => page.evaluate(kind => {
      const view = window.__app.files.imageView;
      const el = view.querySelector(kind === 'image' ? 'img' : kind === 'pdf' ? 'iframe' : kind);
      if (!el) return { text: view.textContent };
      return { src: el.src.split(':')[0], ready: kind === 'image' ? el.complete && el.naturalWidth : kind === 'pdf' ? true : el.readyState,
        width: el.videoWidth, duration: el.duration };
    }, kind);
    const openOnClient = file => client.evaluate(file => window.__app.files.openFile(file), file);
    for (const kind of ['image', 'video', 'audio', 'pdf']) {
      await openOnClient(media[kind]);
      const onClient = await until(async () => { const s = await shown(client, kind); return s.ready && s; }, `The ${kind} did not show on the PC in control.`);
      assert.equal(onClient.src, 'work-remote-file', kind);
      await until(() => host.evaluate(file => window.__app.files.active?.path === file, media[kind]), 'The host did not follow to the ' + kind);
      const onHost = await until(async () => { const s = await shown(host, kind); return s.ready && s; }, `The ${kind} did not show on the host.`);
      assert.equal(onHost.src, 'file', kind);
      if (kind === 'video') assert.equal(onClient.width, 160);
      if (kind === 'audio') {
        assert(Math.abs(onClient.duration - 8) < 0.1, 'The audio is not 8 s long: ' + onClient.duration);
        // A seek near the end asks for the pieces there.
        await client.evaluate(() => new Promise((resolve, reject) => {
          const audio = window.__app.files.imageView.querySelector('audio');
          audio.addEventListener('seeked', resolve, { once: true });
          audio.addEventListener('error', () => reject(new Error('audio error')), { once: true });
          audio.currentTime = 7.5;
        }));
      }
    }
    // Chromium's PDF viewer opened inside the PDF's frame on both PCs, and it fills the pane.
    const pdfViewer = (app, pattern) => until(() => app.evaluate(({ webContents }, source) => {
      const address = new RegExp(source);
      return webContents.getAllWebContents().some(w => w.mainFrame.framesInSubtree.some(f => address.test(f.url) && f.frames.length > 0));
    }, pattern.source), 'No PDF viewer for ' + pattern);
    await pdfViewer(C.app, /^work-remote-file:\/\/[0-9a-f]+\/[\w-]+\/page\.pdf$/);
    await pdfViewer(H.app, /^file:\/\/\/.+\/page\.pdf$/);
    for (const page of [client, host]) {
      assert(await page.evaluate(() => { const view = window.__app.files.imageView; return view.querySelector('iframe').offsetHeight >= view.clientHeight - 2; }),
        'The PDF does not fill the pane.');
    }
    // An image over the limit offers Download instead.
    await openOnClient(media.large);
    assert.match((await until(async () => { const s = await shown(client, 'image'); return s.text?.includes('MB') && s; }, 'The large image gave no message.')).text,
      /Images over 25 MB aren’t shown through Work Remote/);
    assert.equal(await client.getByRole('button', { name: 'Download to this PC' }).isVisible(), true);
    // Back to the draft, for what follows.
    await client.evaluate(async ({ file, archive }) => {
      const files = window.__app.files;
      const tab = files.tabs.find(t => t.path === archive);
      if (tab) files.closeTab(tab);
      await files.openFile(file);
    }, { file, archive });
    await until(async () => await host.evaluate(file => window.__app.files.active?.path === file, file), 'The host did not follow back to the draft.');

    await client.evaluate(edited => window.__app.files.active.model.setValue(edited), edited);
    await until(async () => await getText(host) === edited, 'Draft did not appear on the host.');
    assert.equal(await client.evaluate(() => window.__app.files.save()), true);
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
    assert.equal(await host.evaluate(() => window.__app.files.active.dirty), false);


    const mid = 'unwritten draft before the network drop';
    await client.evaluate(mid => window.__app.files.active.model.setValue(mid), mid);
    await until(async () => await getText(host) === mid, 'Host did not receive the draft before the drop.');
    relay.dropClients();
    await waitMode(host, 'shared');
    await waitMode(client, 'local');
    // The session's tabs go with it: the PC in control has its own panel back.
    await until(() => client.evaluate(() => !window.__app.browser.tabs.some(t => t.mirror)), 'The host’s tabs stayed on the PC in control.');
    assert.equal((await remote(client, 'login', { entryId: saved.id })).ok, true);
    await client.evaluate(() => window.__app.remoteWorkspace.ready());
    await until(async () => await getText(client) === mid, 'Reconnect did not fetch the host draft.');
    assert.equal(fs.readFileSync(file, 'utf8'), edited, 'Reconnect must not save or apply actions again.');

    await remote(client, 'disconnect');
    await waitMode(host, 'shared');
    await waitMode(client, 'local');
    // Set to relay only, the client doesn't try a direct link; the session still works.
    await remote(client, 'saveSettings', { connection: 'relay' });
    assert.equal((await remote(client, 'login', { entryId: saved.id })).ok, true);
    await client.evaluate(() => window.__app.remoteWorkspace.ready());
    await delay(1500);
    assert.equal((await remote(client, 'state')).link, 'relay');
    assert((await pill(client)).includes('Relay'));
    const relayed = 'a draft sent over the relay';
    await client.evaluate(text => window.__app.files.active.model.setValue(text), relayed);
    await until(async () => await getText(host) === relayed, 'A relay-only session did not carry the draft.');
    // A download through the relay.
    await remote(client, 'download', archive);
    const relayedDownload = await finished(client, 1);
    assert.deepEqual(relayedDownload, [{ state: 'done', path: path.join(downloads, 'archive (3).bin'), error: null }]);
    assert.deepEqual(fs.readFileSync(path.join(downloads, 'archive (3).bin')), archiveData, 'The relayed download did not arrive whole.');
    // And an upload.
    await remote(client, 'upload', report, inbox);
    const relayedUpload = await finished(client, 2);
    assert.deepEqual(relayedUpload[1], { state: 'done', path: path.join(inbox, 'report (1).bin'), error: null });
    assert.deepEqual(fs.readFileSync(path.join(inbox, 'report (1).bin')), reportData, 'The relayed upload did not arrive whole.');
    // The host's X (a `work-r` window, 2.6.20): hidden to its tray icon, the session going on.
    const hostWin = await H.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('work/dist-renderer/'));
      w.close();
      return w.id;
    });
    await until(() => H.app.evaluate(({ BrowserWindow }, id) => !BrowserWindow.fromId(id).isVisible(), hostWin), 'X did not hide the host’s Work Remote window.');
    assert.equal(await mode(client), 'remote', 'Hiding the host’s window ended the session.');
    // Its tray icon's Exit: the usual close, and its prompt.
    await H.app.evaluate(({ dialog }, id) => {
      dialog.showMessageBox = async () => {
        globalThis.remoteClosePromptSeen = true;
        return { response: 2 }; // Cancel: host stays open with control back.
      };
      global.__workTray.remoteExit(id);
    }, hostWin);
    await waitMode(client, 'local');
    await waitMode(host, 'shared');
    await until(() => H.app.evaluate(() => globalThis.remoteClosePromptSeen === true), 'Usual close prompt did not run.');

    await remote(host, 'deleteAccount', acct.id);
    assert.deepEqual(await remote(client, 'login', { entryId: saved.id }), { ok: false, error: 'deleted' });

    const fresh = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const share = await remote(host, 'share', fresh.id);
    await host.evaluate(folder => window.__app.files.openRoot(folder), another);
    await waitMode(host, 'local');
    assert.deepEqual(await remote(client, 'login', { ...login, code: share.code }), { ok: false, error: 'not-shared' });
  } catch (error) {
    throw fault(error, logs.slice(-30));
  } finally {
    await Promise.all(apps.map(async app => {
      // Destroy only our Playwright-owned windows, without modal prompts during cleanup.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }));
    if (shellToClose) try { process.kill(shellToClose); } catch {}
    await relay.close();
    await new Promise(resolve => { site.close(resolve); site.closeAllConnections(); });
    if (outside.listening) outside.close();
    // The host's copies of pasted images (they go on their own a minute later, or with the terminal).
    for (const file of pasted) if (file && /^work-paste-[0-9a-f-]+\.png$/.test(path.basename(file))) fs.rmSync(file, { force: true });
    for (const p of profilePaths) {
      if (!fs.existsSync(p)) continue;
      if (fs.realpathSync(p) !== p) throw new Error('Fixture profile moved.');
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }
});
