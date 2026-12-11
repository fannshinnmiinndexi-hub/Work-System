'use strict';

// Work Remote's chat between the two PCs, and what came with it on 2026-12-11 (her asks): each PC's
// pointer shown on the other's window ("show mouse movement on the screen in use, on both the host
// and the PC in control"), files either way through the chat ("like WeChat"), saved by themselves in
// each PC's folder for Work Remote's files, and the profile picker usable from the PC in control.
// Two source Work instances and a loopback relay; Claude Code is the fake, on the host only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { createRelay } = require('../work/electron/remote-relay.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
// A small picture: a PNG of w x h in one colour.
function png(w, h) {
  const zlib = require('node:zlib');
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [200, 80, 40]).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png(64, 48).toString('base64');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error(why);
}

test('Work Remote chat: pointers both ways, files both ways, the host’s profiles', { timeout: 240000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  const fixture = newRuntimeFixture('suite-remote-talk-');
  const logs = [], profiles = [], apps = [];
  const dir = name => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const workspace = dir('host workspace'), clientFolder = dir('client workspace');
  const hostHome = dir('host home'), clientHome = dir('client home'), bin = dir('host bin');
  const hostIn = dir('host received'), clientIn = dir('client received'), outside = dir('host elsewhere'), mine = dir('client files');
  fs.mkdirSync(path.join(hostHome, '.claudee'), { recursive: true }); // the host has a claudee profile
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');
  fakeClaude(bin);
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const pathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  async function launch(folder, name, home, extra = {}) {
    const profile = randomUUID();
    profiles.push(path.join(root, '.mini-browser', 'tests', profile));
    const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: dir(name + ' data'),
      WORK_REMOTE_RELAY: 'http://127.0.0.1:' + relay.server.address().port, CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '',
      CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog, ...extra };
    delete env.CLAUDE_CONFIG_DIR;
    if (extra.PATH) for (const key of Object.keys(env)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--remote', '--workspace=' + folder], env });
    apps.push(app);
    app.process().stderr.on('data', chunk => logs.push(name + ': ' + chunk.toString().trim()));
    return app;
  }
  const workPage = (app, folder) => until(async () => {
    for (const page of app.windows()) {
      if (page.url().includes('work/dist-renderer/') && (await page.evaluate(() => window.__app?.info.argWorkspace))?.toLowerCase() === folder.toLowerCase()) return page;
    }
  }, 'No Work window for ' + folder);
  const remote = (page, name, ...args) => page.evaluate(({ name, args }) => window.cw.remote[name](...args), { name, args });
  const state = page => page.evaluate(() => ({ mode: window.__app.remote.mode, viewing: window.__app.remote.viewing }));
  const waitState = (page, mode, viewing, why) => until(async () => { const s = await state(page); return s.mode === mode && s.viewing === viewing; }, why);
  // The other PC's arrow on this page: where it points, or null while it isn't shown.
  const arrow = page => page.evaluate(() => {
    const a = document.querySelector('.rm-cursor');
    if (!a || a.hidden) return null;
    const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(a.style.transform);
    return m ? { x: +m[1], y: +m[2], name: a.textContent } : null;
  });
  // A point a share across a part of the page, and the same share of that part on another.
  const pointIn = (page, sel, fx, fy) => page.evaluate(({ sel, fx, fy }) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.left + fx * r.width, y: r.top + fy * r.height };
  }, { sel, fx, fy });
  const cards = page => page.evaluate(() => [...window.__app.remote.talk.cards.values()].map(c => ({ name: c.file.name, state: c.file.state, mine: c.mine, thumb: !!c.file.thumb,
    meta: c.card.querySelector('.rt-file-meta')?.textContent || '' })));
  const card = (page, name) => until(async () => (await cards(page)).find(c => c.name === name && c.state === 'done'), `No finished card for ${name}.`, 30000);
  const shots = process.env.WORK_REMOTE_SHOTS;
  const shot = async (page, name) => { if (shots) { await delay(300); await page.screenshot({ path: path.join(shots, 'talk-' + name + '.png') }); } };
  try {
    const H = await launch(workspace, 'Host', hostHome, { PATH: bin + path.delimiter + process.env[pathKey] });
    const C = await launch(clientFolder, 'Client', clientHome);
    const host = await workPage(H, workspace), client = await workPage(C, clientFolder);
    for (const page of [host, client]) await page.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    // Every toast, for a failure's message.
    for (const page of [host, client]) await page.evaluate(() => { window.__toasts = []; new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('toast')) window.__toasts.push(Date.now() % 100000 + ' ' + n.textContent); }).observe(document.body, { childList: true }); });
    await remote(client, 'saveSettings', { stun: [], downloads: clientIn });
    await remote(host, 'saveSettings', { stun: [], downloads: hostIn });
    const password = 'fixture password';
    const acct = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const { code } = await remote(host, 'share', acct.id);
    await until(async () => (await state(host)).mode === 'shared', 'The host did not share.');
    await host.evaluate(() => window.__app.remote.close());
    assert.equal((await remote(client, 'login', { code, account: 'fixture', password })).ok, true);
    await waitState(client, 'remote', false, 'The client did not take control.');
    await waitState(host, 'controlled', false, 'The host was not controlled.');
    await client.evaluate(() => window.__app.remoteWorkspace.ready());
    await client.evaluate(() => window.__app.remote.close());

    // ---- pointers ----
    // The PC in control's pointer over its title bar shows on the host's, at the same share across it.
    const near = (a, b) => Math.abs(a.x - b.x) <= 3 && Math.abs(a.y - b.y) <= 3;
    let at = await pointIn(client, '#titlebar', 0.3, 0.5);
    await client.mouse.move(at.x, at.y);
    let want = await pointIn(host, '#titlebar', 0.3, 0.5);
    await until(async () => { const a = await arrow(host); return a && near(a, want); }, 'The host did not show the PC in control’s pointer where it is.');
    assert.equal((await arrow(host)).name, await host.evaluate(() => window.__app.remote.other));
    // A click there shows as a ring.
    await client.mouse.down(); await client.mouse.up();
    await until(() => host.evaluate(() => !!document.querySelector('.rm-cursor-click')), 'The host did not show the click.');
    // The host's own pointer, though it is locked, shows on the PC in control's window.
    at = await pointIn(host, '#titlebar', 0.6, 0.4);
    await host.mouse.move(at.x, at.y);
    want = await pointIn(client, '#titlebar', 0.6, 0.4);
    await until(async () => { const a = await arrow(client); return a && near(a, want); }, 'The PC in control did not show the host’s pointer.');
    // Over a part both have (the chat's button), at the same share of it.
    await client.evaluate(() => window.__app.remote.talk.show(false));
    await host.evaluate(() => window.__app.remote.talk.show(false));
    at = await pointIn(client, '.rt-bubble', 0.25, 0.75);
    await client.mouse.move(at.x, at.y);
    want = await pointIn(host, '.rt-bubble', 0.25, 0.75);
    await until(async () => { const a = await arrow(host); return a && near(a, want); }, 'The pointer over the chat’s button did not land on the host’s.');
    await shot(host, '1-host-sees-pointer');

    // ---- files from the PC in control ----
    const note = path.join(mine, 'notes from the client.txt');
    fs.writeFileSync(note, 'hello from the PC in control\n');
    const big = path.join(mine, 'big.bin');
    fs.writeFileSync(big, randomBytes(3 * 1024 * 1024 + 123)); // more than one piece
    await remote(client, 'talkSend', [note, big]);
    // Done once its card says so: until then the name may be held by an empty file (reserve, then rename).
    await card(host, 'notes from the client.txt');
    await card(host, 'big.bin');
    assert.equal(fs.readFileSync(path.join(hostIn, 'notes from the client.txt'), 'utf8'), 'hello from the PC in control\n');
    assert.equal(sha(path.join(hostIn, 'big.bin')), sha(big));
    let c = await card(client, 'big.bin');
    assert.match(c.meta, /Sent/);
    c = await card(host, 'big.bin');
    assert.match(c.meta, /Saved/);
    assert.equal(c.mine, false);
    assert.equal(fs.readdirSync(hostIn).some(n => n.startsWith('.work-upload-')), false, 'A temporary file was left on the host.');
    // The host's chat opened for it, though it is locked.
    assert.equal(await host.evaluate(() => !document.querySelector('.rt-box').hidden), true);

    // ---- files from the host, from outside the shared folder ----
    const report = path.join(outside, 'report.bin');
    fs.writeFileSync(report, randomBytes(700 * 1024));
    const picture = path.join(outside, 'picture.png');
    fs.writeFileSync(picture, Buffer.from(PNG, 'base64'));
    await remote(host, 'talkSend', [report, picture]);
    await card(client, 'report.bin');
    assert.equal(sha(path.join(clientIn, 'report.bin')), sha(report));
    c = await card(client, 'picture.png');
    assert.equal(c.thumb, true, 'The picture has no preview.');
    assert.match(c.meta, /Saved/);
    c = await card(host, 'report.bin');
    assert.match(c.meta, /Sent/, 'The host was not told the file arrived.');

    // ---- a picture pasted on the locked host (a screenshot: no file) ----
    await host.evaluate((png) => {
      const t = window.__app.remote.talk;
      t.show(true);
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(png), ch => ch.charCodeAt(0))], 'image.png', { type: 'image/png' }));
      t.input.focus();
      t.input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG);
    await until(async () => (await cards(client)).some(c => /^Pasted image .*\.png$/.test(c.name) && c.state === 'done'), 'The PC in control did not get the picture pasted on the host.', 30000);
    assert.equal(fs.readdirSync(clientIn).filter(n => /^Pasted image .*\.png$/.test(n)).length, 1);
    await shot(client, '2-client-files');
    await shot(host, '3-host-files');

    // ---- where received files go: the chat's menu, clickable on the locked host ----
    await host.locator('.rt-folder').click({ timeout: 5000 });
    const menu = host.locator('.popup-menu.rm-menu');
    await menu.getByText(/^Received files go to: /).waitFor();
    assert.match(await menu.textContent(), /host received/);
    await shot(host, '4-host-folder-menu');
    await host.locator('.rt-title').click({ timeout: 5000 });
    await menu.waitFor({ state: 'detached' });

    // ---- the profile, chosen from the PC in control (the host has claudee) ----
    await client.evaluate(() => window.__app.setChat(true));
    await until(() => client.evaluate(() => window.__app.chat.defaults.profiles?.includes('claudee')), 'The PC in control did not see the host’s claudee profile.');
    await client.locator('.chat-home-meta button[title^="The Claude Code profile"]').click();
    await client.locator('.popup-menu').getByText('claudee', { exact: true }).click();
    await until(() => client.evaluate(() => window.__app.chat.settings.account === 'claudee'), 'The PC in control could not choose the host’s claudee profile.');
    await until(() => host.evaluate(() => window.__app.chat.settings.account === 'claudee'), 'The host did not follow the profile chosen.');
    await client.evaluate(() => window.__app.setChat(false));

    // ---- while watching (control handed to the host), files still go ----
    await client.locator('.rm-pill').click();
    await client.getByText(/^Give control to /).click();
    await waitState(client, 'remote', true, 'The client did not start watching.');
    const later = path.join(mine, 'sent while watching.txt');
    fs.writeFileSync(later, 'watching');
    await remote(client, 'talkSend', [later]);
    await until(async () => (await cards(host)).some(c => c.name === 'sent while watching.txt' && c.state === 'done'), 'A file from the watching PC did not reach the host.', 30000)
      .catch(async (error) => { throw new Error(error.message + ' Client: ' + JSON.stringify(await cards(client)) + JSON.stringify(await state(client)) + JSON.stringify(await client.evaluate(() => window.__toasts))
        + ' Host: ' + JSON.stringify(await cards(host)) + JSON.stringify(await state(host)) + JSON.stringify(await host.evaluate(() => window.__toasts))); });
    assert.equal(fs.readFileSync(path.join(hostIn, 'sent while watching.txt'), 'utf8'), 'watching');
    // And the watching PC's pointer still shows on the host.
    at = await pointIn(client, '#titlebar', 0.45, 0.5);
    await client.mouse.move(at.x, at.y);
    want = await pointIn(host, '#titlebar', 0.45, 0.5);
    await until(async () => { const a = await arrow(host); return a && near(a, want); }, 'The watching PC’s pointer did not show on the host.');
  } catch (error) {
    throw new Error(error.message + '\nWork output:\n' + logs.slice(-30).join('\n'), { cause: error });
  } finally {
    await Promise.all(apps.map(async app => {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }));
    await relay.close();
    for (const p of profiles) if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
});
