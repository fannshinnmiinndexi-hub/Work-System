'use strict';

// Control within a Work Remote session (3.1.2, her ask: "host can ask to control and control computer
// can ask back. But keep the first connection as take over by the control computer by default"). Two
// source Work instances and a loopback relay; Claude Code is the fake, on the host only.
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
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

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

test('Work Remote: control handed to the host and back, asked for from either side', { timeout: 180000 }, async () => {
  // lease 10 s: the late-answer part keeps the host's main process busy for 5 s, and a host that
  // stops polling past its lease is dropped by the relay (a real slow answer keeps polling).
  const relay = createRelay({ poll: 100, lease: 10000 });
  const fixture = newRuntimeFixture('suite-remote-control-');
  const logs = [], profiles = [], apps = [];
  const dir = name => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const workspace = dir('host workspace'), clientFolder = dir('client workspace');
  const hostHome = dir('host home'), clientHome = dir('client home'), bin = dir('host bin');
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
  const toasts = page => page.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | '));
  const lines = (page, id) => page.evaluate(id => {
    const t = window.__app.terminal.byPty(id), b = t?.term.buffer.active;
    return b ? Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) || '').join('\n') : '';
  }, id);
  const shots = process.env.WORK_REMOTE_SHOTS; // a folder: screenshots of both PCs, to look at
  const shot = async (page, name) => { if (shots) { await delay(300); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
  try {
    const H = await launch(workspace, 'Host', hostHome, { PATH: bin + path.delimiter + process.env[pathKey] });
    const C = await launch(clientFolder, 'Client', clientHome, { WORK_REMOTE_ANSWER_WAIT: '3000' });
    const host = await workPage(H, workspace), client = await workPage(C, clientFolder);
    for (const page of [host, client]) await page.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    await remote(client, 'saveSettings', { stun: [] });
    await remote(host, 'saveSettings', { stun: [] });
    const password = 'fixture password';
    const acct = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const { code } = await remote(host, 'share', acct.id);
    await until(async () => (await state(host)).mode === 'shared', 'The host did not share.');
    await host.evaluate(() => window.__app.remote.close());

    // A session starts as before: the PC in control has control, the host is locked.
    assert.equal((await remote(client, 'login', { code, account: 'fixture', password })).ok, true);
    await waitState(client, 'remote', false, 'The client did not take control.');
    await waitState(host, 'controlled', false, 'The host was not controlled.');
    await client.evaluate(() => window.__app.remoteWorkspace.ready());
    await client.evaluate(() => window.__app.remote.close()); // as signing in from its screen does

    // The host asks for control; the PC in control keeps it.
    await shot(host, '1-host-controlled');
    await host.locator('.rm-notice .rm-ask-btn').click(); // above the host's lock
    await client.locator('.rm-ask').waitFor();
    await shot(client, '2-client-asked');
    await client.locator('.rm-ask').getByRole('button', { name: 'Keep control' }).click();
    await until(async () => /kept control/.test(await toasts(host)), 'The host was not told the PC in control kept it.');
    assert.deepEqual(await state(host), { mode: 'controlled', viewing: false });
    // Asked again: given. The host has control; the PC in control watches.
    await host.evaluate(() => { return window.__app.remote.askControl(); });
    await client.locator('.rm-ask').getByRole('button', { name: 'Give control' }).click();
    await waitState(host, 'viewed', false, 'The host did not get control.');
    await waitState(client, 'remote', true, 'The client did not start watching.');
    assert.equal(await client.evaluate(() => !!document.querySelector('.rm-shield') && document.body.classList.contains('rm-viewing')), true, 'The watching PC is not locked.');
    assert.equal(await host.evaluate(() => !!document.querySelector('.rm-shield')), false, 'The host is still locked.');
    assert.match(await client.evaluate(() => document.querySelector('.rm-pill').textContent), /Watching/);
    assert.match(await host.evaluate(() => document.querySelector('.rm-pill').textContent), /Watched by/);
    await shot(client, '3-client-watching');

    // The host works on its own: a terminal it opens shows on the watching PC, what it types there too.
    await host.evaluate(() => window.__app.showPanel('terminal'));
    const term = await host.evaluate(async () => (await window.__app.terminal.add({ title: 'Host shell' })).ptyId);
    assert.ok(Number.isSafeInteger(term), 'The host could not open a terminal of its own.');
    await until(() => client.evaluate(id => !!window.__app.terminal.byPty(id), term), 'The watching PC did not get the host’s new terminal.');
    await host.evaluate(id => window.cw.pty.write(id, 'echo typed-on-the-host\r'), term);
    await until(async () => /^typed-on-the-host$/m.test(await lines(client, term)), 'The watching PC did not see the host’s typing.');
    // The watching PC changes nothing there: its typing stays here, a write is refused with a reason.
    await client.evaluate(id => window.cw.pty.write(id, 'echo typed-while-watching\r'), term);
    await assert.rejects(client.evaluate(f => window.cw.fs.write(f, 'from the watching PC'), path.join(workspace, 'nope.txt')), /has control/);
    await delay(800);
    assert.doesNotMatch(await lines(host, term), /typed-while-watching/, 'The watching PC typed into the host’s terminal.');
    assert.equal(fs.existsSync(path.join(workspace, 'nope.txt')), false);
    // It still reads: the host's files.
    fs.writeFileSync(path.join(workspace, 'readable.txt'), 'read while watching');
    assert.match(JSON.stringify(await client.evaluate(f => window.cw.fs.read(f), path.join(workspace, 'readable.txt'))), /read while watching/);

    // The host starts a conversation in its own Chat: the watching PC follows it there.
    await host.evaluate(() => window.__app.setChat(true));
    await until(() => client.evaluate(() => window.__app.chatOn), 'The watching PC did not follow the host into Chat.');
    await until(() => host.evaluate(() => window.__app.chat.defaults.connected === true), 'Chat did not read Claude Code’s settings on the host.');
    await host.locator('.chat-home .chat-input').fill('Hello from the host');
    await host.locator('.chat-home .chat-input').press('Enter');
    const id = await until(() => host.evaluate(() => window.__app.chat.current?.id), 'No conversation on the host.');
    await until(() => client.evaluate(id => window.__app.chat.current?.id === id
      && window.__app.chat.current.t.entries.some(e => e.kind === 'agent' && /Fake reply to: Hello from the host/.test(e.text)), id),
    'The watching PC did not follow the host’s conversation.', 40000);
    await until(() => client.evaluate(id => !!window.__app.chat.sessions.get(id)?.term?.ptyId, id), 'The watching PC has no copy of the conversation’s terminal.');

    // The PC in control asks for it back from its pill's menu (her report, 2026-12-11: the menu showed
    // while watching, but under the lock, so nothing in it could be clicked); the host says no.
    await client.locator('.rm-pill').click();
    await client.locator('.popup-menu').getByText('Ask for control').click({ timeout: 5000 });
    await until(() => client.evaluate(() => document.querySelector('.rm-notice .rm-ask-btn')?.textContent === 'Asking…'), 'The notice did not say it was asking.');
    await host.locator('.rm-ask').getByRole('button', { name: 'Keep control' }).click();
    await until(async () => /kept control/.test(await toasts(client)), 'The watching PC was not told the host kept control.');
    assert.equal(await client.evaluate(() => document.querySelector('.rm-notice .rm-ask-btn').textContent), 'Ask for control');
    // Asked again from its notice, even with the host's Settings open (shown on the watching PC too,
    // above the lock) and the chat window dragged over the notice: both stay under it.
    await host.evaluate(() => window.__app.chat.openSettings());
    await client.locator('.chat-set').waitFor();
    await client.evaluate(() => { const t = window.__app.remote.talk; t.show(true); const n = document.querySelector('.rm-notice').getBoundingClientRect();
      t.spot = { right: innerWidth - n.right, bottom: innerHeight - n.bottom - 20 }; t.place(); });
    await client.locator('.rm-notice .rm-ask-btn').click({ timeout: 5000 });
    await until(() => client.evaluate(() => document.querySelector('.rm-notice .rm-ask-btn')?.textContent === 'Asking…'), 'The second ask did not start.');
    await host.locator('.rm-ask').getByRole('button', { name: 'Keep control' }).click();
    await until(() => client.evaluate(() => document.querySelector('.rm-notice .rm-ask-btn')?.textContent === 'Ask for control'), 'The host’s second answer did not come.');
    await host.evaluate(() => window.__app.chat.dialog?.close());
    await client.evaluate(() => { const t = window.__app.remote.talk; t.spot = null; t.place(); t.show(false); });
    await client.evaluate(() => { return window.__app.remote.askControl(); });
    await host.locator('.rm-ask').getByRole('button', { name: 'Give control' }).click();
    await waitState(client, 'remote', false, 'The PC in control did not get control back.');
    await waitState(host, 'controlled', false, 'The host was not locked again.');
    // It drives again: its typing reaches the host, the host follows it out of Chat, and it sends.
    await client.evaluate(id => window.cw.pty.write(id, 'echo typed-in-control-again\r'), term);
    await until(async () => /^typed-in-control-again$/m.test(await lines(host, term)), 'The PC in control’s typing did not reach the host.');
    const transcript = path.join(hostHome, '.claude', 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
    await until(() => client.evaluate(id => { const c = window.__app.chat, S = c.sessions.get(id); return c.isLive(S) && !S.working && !c.paused(); }, id), 'The PC in control’s Chat did not take over.', 20000);
    await client.getByPlaceholder('Type / for commands').fill('Back in control');
    await client.getByPlaceholder('Type / for commands').press('Enter');
    await until(() => /Fake reply to: Back in control/.test(fs.readFileSync(transcript, 'utf8')), 'The PC in control could not send once it had control again.', 40000);
    await client.evaluate(() => window.__app.setChat(false));
    await until(() => host.evaluate(() => !window.__app.chatOn), 'The host did not follow the PC in control again.');

    // A late answer (her ask, 2026-12-11): the host's main process busy for 5 s, so a read waits past the
    // wait (3 s here, 15 s for real). The PC in control asks, in the middle of its window, to stop or wait.
    const busy = () => H.evaluate(() => { const end = Date.now() + 5000; while (Date.now() < end); });
    const readable = path.join(workspace, 'readable.txt');
    const stallCard = page => page.evaluate(() => {
      const card = document.querySelector('.rm-stall-card');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return { title: card.querySelector('b').textContent, dx: Math.abs(r.left + r.width / 2 - innerWidth / 2), dy: Math.abs(r.top + r.height / 2 - innerHeight / 2) };
    });
    let blocked = busy();
    await delay(200);
    let reading = client.evaluate(f => window.cw.fs.read(f), readable);
    const asked = await until(() => stallCard(client), 'The PC in control did not ask about the late answer.', 10000);
    assert.match(asked.title, /hasn't answered for over 3 seconds/);
    assert.ok(asked.dx < 2 && asked.dy < 2, 'The question is not in the middle of the window: ' + JSON.stringify(asked));
    await shot(client, '5-client-late-answer');
    // Not answered: once the host answers, the question goes by itself and the session stays.
    await blocked;
    assert.match(JSON.stringify(await reading), /read while watching/);
    await until(async () => !(await stallCard(client)), 'The question stayed after the answer came.');
    assert.equal((await state(client)).mode, 'remote');
    // Wait: the question goes, the session waits for the answer.
    blocked = busy();
    await delay(200);
    reading = client.evaluate(f => window.cw.fs.read(f), readable);
    await until(() => stallCard(client), 'The PC in control did not ask again.', 10000);
    await client.locator('.rm-stall').getByRole('button', { name: 'Wait' }).click();
    assert.equal(await stallCard(client), null);
    assert.equal((await remote(client, 'state')).stalled?.asking, false, 'Wait did not reach the service.');
    await blocked;
    assert.match(JSON.stringify(await reading), /read while watching/);
    await until(async () => (await remote(client, 'state')).stalled === null, 'The late answer was not cleared.');

    // Handed over from the PC in control's own menu, then the host ends the session.
    await client.locator('.rm-pill').click();
    await client.getByText(/^Give control to /).click();
    await waitState(host, 'viewed', false, 'The pill’s Give control did not hand control over.');
    await host.locator('.rm-pill').click();
    await shot(host, '4-host-pill-menu');
    await host.getByText(/^Disconnect /).click();
    await until(async () => (await state(client)).mode === 'local', 'The host’s Disconnect did not end the session.');
    await until(async () => ['shared', 'local'].includes((await state(host)).mode), 'The host stayed in the session.');
    assert.equal(await client.evaluate(() => document.body.classList.contains('rm-viewing') || !!document.querySelector('.rm-shield')), false, 'The client stayed locked.');

    // Stop ends the session from the question.
    if ((await state(host)).mode !== 'shared') await remote(host, 'share', acct.id);
    await until(async () => (await state(host)).mode === 'shared', 'The host did not share again.');
    assert.equal((await remote(client, 'login', { code, account: 'fixture', password })).ok, true);
    await waitState(client, 'remote', false, 'The client did not sign in again.');
    await client.evaluate(() => window.__app.remoteWorkspace.ready()); // reads go to the host from here
    await client.evaluate(() => window.__app.remote.close());
    blocked = busy();
    await delay(200);
    reading = client.evaluate(f => window.cw.fs.read(f), readable).catch(error => error.message);
    await until(() => stallCard(client), 'The PC in control did not ask after signing in again.', 10000);
    await client.locator('.rm-stall').getByRole('button', { name: 'Stop' }).click();
    await until(async () => (await state(client)).mode === 'local', 'Stop did not end the session.');
    assert.match(String(await reading), /disconnected/i);
    await blocked;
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
