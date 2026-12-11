'use strict';

// Chat through Work Remote: two source Work instances and a loopback relay. Claude Code is a fake
// that runs only on the host (claude.exe first on the host's PATH, a throwaway home folder); the
// controlling PC has none. Nothing uses an installed app, a real workspace or the real ~/.claude.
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
const { createChatSessions } = require('../work/electron/chat-sessions.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
const fault = (error, logs) => new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error(why);
}

test('Chat through Work Remote runs Claude Code on the host and alerts on the PC in control', { timeout: 210000 }, async () => {
  const relay = createRelay({ poll: 100, lease: 2000 });
  const fixture = newRuntimeFixture('suite-remote-chat-');
  const logs = [], profilePaths = [], apps = [];
  const project = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const workspace = project('host workspace');
  const clientFolder = project('client workspace');
  const hostHome = project('host home'), clientHome = project('client home');
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');

  // claude.exe on the host's PATH: a shim that runs the fake in the same console (fixtures/fake-claude.cjs:
  // its input box as Chat finds it, a message sent goes into the transcript with a reply and an alert).
  const bin = project('host bin');
  fakeClaude(bin);

  // A conversation on the PC in control's own (fixture) home, in its own folder, where a list read on
  // that PC would look: Chat must not list it there.
  const decoy = path.join(clientHome, '.claude', 'projects', clientFolder.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(decoy, { recursive: true });
  fs.writeFileSync(path.join(decoy, randomUUID() + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: workspace, message: { role: 'user', content: 'Decoy on the client' } }) + '\n');

  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const remote = (page, name, ...args) => page.evaluate(({ name, args }) => window.cw.remote[name](...args), { name, args });
  const mode = page => page.evaluate(() => window.__app?.remote.mode);
  const waitMode = (page, wanted) => until(async () => await mode(page) === wanted, 'Work did not enter mode ' + wanted);
  const workPage = (app, folder) => until(async () => {
    for (const page of app.windows()) {
      if (page.url().includes('work/dist-renderer/') &&
          (await page.evaluate(() => window.__app?.info.argWorkspace))?.toLowerCase() === folder.toLowerCase()) return page;
    }
  }, 'No Work window for ' + folder);

  async function launch(folder, name, home, extra = {}) {
    const profile = randomUUID();
    profilePaths.push(path.join(root, '.mini-browser', 'tests', profile));
    const data = project(name + ' data');
    const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile,
      WORK_USER_DATA: data, WORK_REMOTE_RELAY: 'http://127.0.0.1:' + relay.server.address().port,
      CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe',
      // Claude Code's files in a throwaway home (os.homedir), read as a connected preview reads them.
      USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog, ...extra };
    delete env.CLAUDE_CONFIG_DIR;
    if (extra.PATH) for (const key of Object.keys(env)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    const app = await _electron.launch({
      executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--remote', '--workspace=' + folder], env,
    });
    apps.push(app);
    app.on('console', message => { if (message.type() === 'error') logs.push(name + ': ' + message.text()); });
    app.process().stderr.on('data', chunk => logs.push(name + ': ' + chunk.toString().trim()));
    return app;
  }
  const pathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  try {
    const H = await launch(workspace, 'Host', hostHome, { PATH: bin + path.delimiter + process.env[pathKey] });
    const C = await launch(clientFolder, 'Client', clientHome);
    const host = await workPage(H, workspace), client = await workPage(C, clientFolder);
    for (const page of [host, client]) await page.getByRole('dialog', { name: 'Work Remote' }).waitFor();
    await remote(client, 'saveSettings', { stun: [] });
    await remote(host, 'saveSettings', { stun: [] });
    const password = 'fixture password';
    const acct = await remote(host, 'createAccount', { folder: workspace, name: 'fixture', password });
    const { code } = await remote(host, 'share', acct.id);
    await waitMode(host, 'shared');
    await host.evaluate(() => window.__app.remote.close());

    // Sounds are counted, never played: a stand-in for Web Audio on both PCs.
    const countSounds = page => page.evaluate(() => {
      window.__chimes = 0;
      window.AudioContext = class {
        constructor() { this.currentTime = 0; this.destination = {}; }
        createOscillator() { return { frequency: {}, connect(n) { return n; }, start() { window.__chimes++; }, stop() {} }; }
        createGain() { const p = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }; return { gain: p, connect(n) { return n; } }; }
      };
    });
    await countSounds(host);
    await countSounds(client);
    const chimes = page => page.evaluate(() => window.__chimes);

    // The decoy is where the client's own list looks (its window's folder), so it would show if the
    // list stayed local.
    const own = createChatSessions({ home: clientHome }).list(clientFolder).map(c => c.first?.[0] || '');
    assert.ok(own.some(t => /Decoy/.test(t)), 'The decoy is not where the client’s own list looks.');
    assert.equal((await remote(client, 'login', { code, account: 'fixture', password })).ok, true);
    await waitMode(client, 'remote');
    await waitMode(host, 'controlled');
    await client.evaluate(() => window.__app.remoteWorkspace.ready());

    // The host's window minimized: nothing there needs to be seen.
    await H.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.getTitle() !== 'Work terminal notification') w.minimize(); });
    // The PC in control isn't looking (another window has focus): alerts pop up there.
    await C.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.isFocused = () => false; });
    await client.evaluate(() => { document.hasFocus = () => false; });

    // Chat on the PC in control: the host's Claude Code, its folder and its conversations.
    await client.evaluate(() => window.__app.setChat(true));
    await until(() => client.evaluate(() => window.__app.chat.defaults.connected === true), 'Chat did not read the host’s Claude Code settings.');
    // A file of the PC in control, attached: uploaded into the host's folder, attached from there.
    const mine = path.join(clientFolder, 'notes from afar.txt');
    fs.writeFileSync(mine, 'written on the PC in control');
    const chooser = client.waitForEvent('filechooser');
    await client.evaluate(() => window.__app.chat.pickFiles(document.querySelector('.chat-home .chat-input')));
    await (await chooser).setFiles(mine);
    const uploaded = path.join(workspace, 'notes from afar.txt');
    await until(() => client.evaluate(() => document.querySelector('.chat-home .chat-input').attach.find(a => a.kind === 'file')?.path), 'The file was not attached.');
    assert.equal(await client.evaluate(() => document.querySelector('.chat-home .chat-input').attach.find(a => a.kind === 'file').path), uploaded);
    assert.equal(fs.readFileSync(uploaded, 'utf8'), 'written on the PC in control');
    await client.evaluate(() => { const ta = document.querySelector('.chat-home .chat-input'); ta.attach = []; window.__app.chat.renderChips(ta); });
    // The PC in control's clock runs a minute ahead of the host's (the transcript's times are the host's).
    await client.evaluate(() => { const real = Date.now; window.__realNow = real; Date.now = () => real() + 60000; });
    await client.locator('.chat-home .chat-input').fill('Hello from afar');
    await client.locator('.chat-home .chat-input').press('Enter');
    await client.evaluate(() => { Date.now = window.__realNow; }); // the message keeps the time it was sent at
    const id = await until(() => client.evaluate(() => window.__app.chat.current?.id), 'No conversation started.');
    // Quiet /usage and /context aren't part of this check.
    await client.evaluate(() => { const S = window.__app.chat.current; S.usageDue = S.contextDue = false; });
    await until(() => client.evaluate(() => {
      const S = window.__app.chat.current;
      if (S) S.usageDue = S.contextDue = false;
      return S?.t.entries.some(e => e.kind === 'agent' && /Fake reply to: Hello from afar/.test(e.text));
    }), 'The reply did not reach Chat on the PC in control.', 40000);
    // Her message shows once, from the transcript: no copy left "Sending…" below the reply.
    await until(() => client.evaluate(() => !window.__app.chat.current.outbox.length && !document.querySelector('.chat-user.sending')),
      'The sent message stayed as “Sending…” with the PC in control’s clock ahead.');
    // The list is the host's: the conversation just started there, not this PC's own.
    const listed = await client.evaluate(async () => (await window.cw.chat.list('')).map(c => c.first?.[0] || ''));
    assert.ok(listed.some(t => /Hello from afar/.test(t)), 'Chat did not list the host’s conversation.');
    assert.ok(!listed.some(t => /Decoy/.test(t)), 'Chat listed the controlling PC’s own conversation.');

    const runs = fs.readFileSync(fakeLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.args.includes(id));
    assert.equal(runs.length, 1, 'Claude Code started once, on the host');
    assert.equal(runs[0].cwd.toLowerCase(), workspace.toLowerCase(), 'in the shared folder');
    assert.ok(fs.existsSync(path.join(hostHome, '.claude', 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl')), 'The transcript is in the host’s home.');
    assert.ok(!fs.existsSync(path.join(clientHome, '.claude', 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl')));

    // The reply's alert: a pop-up on the PC in control, with Chat's chime; nothing on the host.
    const popupOn = app => app.windows().find(page => page.url().endsWith('terminal-notification.html'));
    const shown = app => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.getTitle() === 'Work terminal notification' && w.isVisible()));
    const popup = await until(() => popupOn(C), 'No pop-up on the PC in control.');
    await popup.locator('#status').getByText('Reply ready').waitFor({ timeout: 8000 });
    assert.match(await popup.locator('#terminal').innerText(), /host workspace/);
    await popup.getByRole('button', { name: 'Open Work Chat' }).waitFor();
    // As tall as its card (her report, 2026-12-11: the window came out taller, a line across, empty below):
    // the card fills the window and ends just under its button (its padding and border).
    const fit = () => popup.evaluate(() => {
      const card = document.querySelector('main').getBoundingClientRect(), button = document.getElementById('open').getBoundingClientRect();
      return { window: innerHeight, card: Math.round(card.height), below: Math.round(innerHeight - button.bottom) };
    });
    await until(async () => { const f = await fit(); return f.window === f.card && f.below >= 8 && f.below <= 14; },
      'The pop-up is not as tall as its card.').catch(async (error) => { throw new Error(error.message + ' ' + JSON.stringify(await fit())); });
    assert.ok(await chimes(client) >= 2, 'Chat’s chime played on the PC in control.');
    assert.equal(popupOn(H), undefined, 'No pop-up on the host.');
    assert.equal(await chimes(host), 0, 'No sound on the host.');
    await popup.getByRole('button', { name: 'Open Work Chat' }).click();
    await until(async () => !(await shown(C)), 'The pop-up stayed after Open Work Chat.');

    // The host knows the conversation started from afar: a mirror of its terminal.
    await until(() => host.evaluate(id => !!window.__app.chat.sessions.get(id)?.term, id), 'The host did not take in the conversation.');
    // Whoever is at the host sees it too: the host follows into Chat, on the same conversation, the
    // reply there (read-only), not a blank Work.
    await until(() => host.evaluate(id => window.__app.chatOn && window.__app.chat.current?.id === id
      && window.__app.chat.current.t.entries.some(e => e.kind === 'agent' && /Fake reply to: Hello from afar/.test(e.text)), id),
    'The host did not show the conversation the PC in control is in.');
    assert.match(await host.locator('.chat').innerText(), /Fake reply to: Hello from afar/);
    // The sidebar too: closed and opened again on the PC in control, the host's follows, its own saved choice untouched.
    const hostSaved = await host.evaluate(() => localStorage.getItem('cw.chat.side'));
    for (const open of [false, true]) {
      await client.evaluate(o => window.__app.chat.setSide(o), open);
      await until(() => host.evaluate(o => window.__app.chat.sideOpen === o && window.__app.chat.el.classList.contains('side-hidden') === !o, open),
        'The host’s sidebar did not follow: ' + (open ? 'open' : 'closed'));
    }
    assert.equal(await host.evaluate(() => localStorage.getItem('cw.chat.side')), hostSaved);
    // A panel maximized on the PC in control (two on the right, so dockview's own maximize too), then restored: the host follows.
    const panelsBefore = await client.evaluate(() => [...window.__app.chatPanels]);
    await client.evaluate(() => { window.__app.showPanel('files'); window.__app.showPanel('terminal'); });
    await until(() => host.evaluate(() => ['files', 'terminal'].every(p => window.__app.chatPanels.includes(p)) && window.__app.chat.rightOpen),
      'The host did not show the panels the PC in control opened.');
    await client.evaluate(() => window.__app.toggleMaximize('terminal'));
    await until(() => host.evaluate(() => window.__app.chatMax === 'terminal' && document.body.classList.contains('chat-right-max')
      && window.__app.api.getPanel('terminal')?.api.isMaximized()), 'The host did not follow the maximized panel.');
    await client.evaluate(() => window.__app.toggleMaximize('terminal'));
    await until(() => host.evaluate(() => !window.__app.chatMax && !document.body.classList.contains('chat-right-max')
      && !window.__app.api.getPanel('terminal')?.api.isMaximized()), 'The host stayed maximized after the PC in control restored the panel.');
    await client.evaluate(before => { for (const p of [...window.__app.chatPanels]) if (!before.includes(p)) window.__app.closePanel(p); }, panelsBefore);
    await until(() => host.evaluate(before => window.__app.chatPanels.join() === before.join(), panelsBefore), 'The host kept panels the PC in control closed.');
    // The shared folder folded shut and open again in the sidebar there: the host's folds too, its own saved folds untouched.
    const foldSaved = await host.evaluate(() => localStorage.getItem('cw.chat.sideShut'));
    for (const shut of [true, false]) {
      await client.evaluate(s => { const c = window.__app.chat; c.toggleFolder(c.folderKey(c.app.workspace), !s); }, shut);
      await until(() => host.evaluate(s => {
        const c = window.__app.chat;
        return c.sideShut.has(c.folderKey(c.app.workspace)) === s && !!document.querySelector('.chat-folder.here.open') === !s
          && (document.querySelectorAll('.chat-rest .chat-row').length === 0) === s;
      }, shut), 'The host’s sidebar did not follow the folder ' + (shut ? 'folded' : 'unfolded'));
    }
    assert.equal(await host.evaluate(() => localStorage.getItem('cw.chat.sideShut')), foldSaved);
    // Panels opened and closed her own way (the title bar's toggle: faded in, faded out, then closed),
    // and the sidebar faded out and in: the host reads each change and follows.
    const beforeToggle = await client.evaluate(() => [...window.__app.chatPanels]);
    await client.evaluate(() => window.__app.togglePanel('terminal'));
    await until(() => host.evaluate(() => window.__app.chatPanels.includes('terminal')), 'The host did not follow a panel opened from the title bar.');
    await client.evaluate(() => window.__app.togglePanel('terminal'));
    await until(() => client.evaluate(() => !window.__app.chatPanels.includes('terminal') && !document.body.classList.contains('panel-fading')), 'The faded close did not close the panel.');
    await until(() => host.evaluate(b => window.__app.chatPanels.join() === b.join(), beforeToggle), 'The host kept a panel closed with a fade.');
    for (const open of [false, true]) {
      await client.evaluate(o => window.__app.chat.setSide(o), open);
      await until(() => host.evaluate(o => window.__app.chat.sideOpen === o && window.__app.chat.el.classList.contains('side-hidden') === !o, open), 'The host’s sidebar did not follow its fade: ' + open);
    }

    // Everything else done in Chat on the PC in control shows on the host, and none of it is saved
    // there as the host's own.
    const hostOwn = () => host.evaluate(() => ['cw.chat', 'cw.chat.pinned', 'cw.chat.seen', 'cw.chat.archived', 'cw.chat.picture'].map(k => localStorage.getItem(k)));
    const ownBefore = await hostOwn();
    const onHost = (fn, arg, why) => until(() => host.evaluate(fn, arg), why);
    // What she types.
    await client.evaluate(() => { const ta = window.__app.chat.input; ta.value = 'Half a thought'; ta.dispatchEvent(new Event('input')); });
    await onHost(() => window.__app.chat.input.value === 'Half a thought', null, 'The draft did not show on the host.');
    // Searching, then not.
    await client.evaluate(() => { const c = window.__app.chat; c.openSearch(); c.search.value = 'Hello'; c.search.dispatchEvent(new Event('input')); });
    await onHost(() => window.__app.chat.side.classList.contains('searching') && window.__app.chat.search.value === 'Hello', null, 'The search did not show on the host.');
    await client.evaluate(() => window.__app.chat.closeSearch());
    await onHost(() => !window.__app.chat.side.classList.contains('searching'), null, 'The search stayed open on the host.');
    // A pin, her name.
    await client.evaluate(id => { window.__app.chat.pin(id, true); window.__app.chat.saveSettings({ name: 'Xin' }); }, id);
    await onHost(id => window.__app.chat.pins.includes(id) && document.querySelectorAll('.chat-pins .chat-row').length === 1
      && document.querySelector('.chat-side-foot').textContent.includes('Xin'), id, 'The pin or the name did not show on the host.');
    // The usage panel, opened and closed.
    await client.evaluate(() => document.querySelector('.chat-foot .chat-ring-btn').click());
    await onHost(() => !!document.querySelector('.chat-usage:not(.chat-usage-tip)'), null, 'The usage panel did not open on the host.');
    await client.evaluate(() => document.querySelector('.chat-foot .chat-ring-btn').click());
    await onHost(() => !document.querySelector('.chat-pop.chat-usage'), null, 'The usage panel stayed open on the host.');
    // Settings, its Usage section: on the host too; the PC in control reads both readings fresh.
    await client.evaluate(() => window.__app.chat.openSettings());
    await client.locator('.chat-set-tab', { hasText: 'Usage' }).click();
    await onHost(() => document.querySelector('.chat-set .chat-set-tab.on')?.textContent === 'Usage', null, 'Settings › Usage did not show on the host.');
    await until(() => client.evaluate(() => [...document.querySelectorAll('.chat-set-use .chat-limit-pct')].map(e => e.textContent).join() === '23%,41%'),
      'Settings › Usage did not refresh itself from Claude Code’s /usage.');
    await onHost(() => [...document.querySelectorAll('.chat-set-use .chat-limit-pct')].map(e => e.textContent).join() === '23%,41%', null,
      'The host’s Settings › Usage did not show the readings the PC in control just took.');
    await client.keyboard.press('Escape');
    await onHost(() => !document.querySelector('.chat-set'), null, 'Settings stayed open on the host.');
    // Plugins, the keys, the model menu, Claude Code's own screen, the greeting: each on the host too, and gone again.
    for (const [open, sel, close] of [
      [() => window.__app.chat.openPlugins(1), '.chat-set .chat-set-tab.on', () => window.__app.chat.dialog.close()],
      [() => window.__app.chat.showKeys(), '.chat-keys', () => window.__app.chat.dialog.close()],
      [() => document.querySelector('.chat-foot .chat-model:not(.chat-perm)').click(), '.chat-pop.chat-models', () => window.__app.chat.closePop()],
      [() => window.__app.chat.showTerminal(window.__app.chat.current), '.chat-term-pop:not(.away)', () => window.__app.chat.hideTerminal()],
      [() => document.querySelector('.chat-foot .chat-perm').click(), '.chat-pop.chat-perms', () => window.__app.chat.closePop()],
      [() => document.querySelector('.chat-foot .chat-btn.chat-pop-anchor').click(), '.chat-pop.chat-plus-menu', () => window.__app.chat.closePop()],
    ]) {
      await client.evaluate(open);
      await onHost(s => !!document.querySelector(s), sel, 'Not shown on the host: ' + sel);
      await client.evaluate(close);
      await onHost(s => !document.querySelector(s) || !document.querySelector(s).isConnected || document.querySelector(s).closest('.leaving'), sel, 'Still on the host: ' + sel);
    }
    assert.equal(await host.evaluate(() => window.__app.chat.greetSeed), await client.evaluate(() => window.__app.chat.greetSeed));
    // While Claude works, the model, effort and context buttons don't act (her ask, 2026-12-05): each
    // click, a pick from a menu left open, and /model /effort /context give a note, and nothing goes
    // into its terminal. Plan usage still opens (read in a Claude Code of its own, never this one).
    // Nor do the other commands Chat types into Claude Code itself (her ask, 2026-12-07): Rename
    // (/rename, the title's and the list's menus), /color, /fast and /exit.
    const busy = await client.evaluate(async () => {
      const c = window.__app.chat, S = c.current, usageBefore = S.t.meta.usage;
      const typed = [];
      // Only what reaches the working conversation's Claude Code counts.
      const mine = { deliver: (a) => a[0] === S, command: (a) => a[0] === S, refreshContext: (a) => a[0] === S,
        typeMessage: (a) => a[0] === S.term, ptyWrite: (a) => a[0] === S.term?.ptyId };
      const spy = (k) => { const f = c[k]; c[k] = function (...a) { if (mine[k](a)) typed.push(k); return f.apply(this, a); }; return () => { c[k] = f; }; };
      const undo = Object.keys(mine).map(spy);
      const ptyWrite = window.cw.pty.write;
      window.cw.pty.write = (...a) => { if (a[0] === S.term?.ptyId) typed.push('pty.write'); return ptyWrite(...a); };
      S.t.meta.usage = { input_tokens: 1200 }; // so the context button shows
      S.working = true; c.renderStatus();
      document.querySelectorAll('.toast').forEach((t) => t.remove());
      const pops = [];
      for (const sel of ['.chat-foot .chat-model:not(.chat-perm)', '.chat-foot .chat-ctx', '.chat-foot .chat-ring-btn']) {
        const b = document.querySelector(sel);
        if (!b) { pops.push('no ' + sel); continue; }
        b.click(); pops.push(c.popKind()); c.closePop();
      }
      const pending = { ...S.pending };
      await c.pickEffort('high'); await c.pickModel('haiku');
      for (const n of ['model', 'effort', 'context', 'usage']) { c.runChatCommand(n, c.input); pops.push(c.popKind()); c.closePop(); }
      await c.renameConversation(S); c.runChatCommand('rename', c.input);
      for (const n of ['color', 'fast', 'exit']) await c.chatUi(n, c.input)?.();
      c.colorMenu(S, c.input); await c.toggleFast(S); await c.exitClaude(S);
      const asked = !!document.querySelector('.prompt-overlay');
      pops.push(c.popKind()); c.closePop();
      await new Promise((r) => setTimeout(r, 400));
      const notes = [...document.querySelectorAll('.toast')].filter((t) => /while Claude is working/.test(t.textContent)).length;
      const kept = JSON.stringify(S.pending) === JSON.stringify(pending);
      // Done working: they act again (the model menu opens).
      S.working = false; c.renderStatus();
      document.querySelector('.chat-foot .chat-model:not(.chat-perm)').click();
      const after = c.popKind();
      c.closePop();
      window.cw.pty.write = ptyWrite; undo.forEach((u) => u());
      S.t.meta.usage = usageBefore; c.renderStatus();
      return { pops, notes, typed, kept, after, asked, live: c.isLive(S) };
    });
    assert.deepEqual(busy.pops, [null, null, 'usage', null, null, null, 'usage', null], 'While Claude worked: only plan usage should open.');
    assert.equal(busy.asked, false, 'Rename asked for a name while Claude worked.');
    assert.equal(busy.live, true, '/exit ended Claude Code while it worked.');
    assert.deepEqual(busy.typed, [], 'Typed or asked while Claude worked.');
    assert.ok(busy.notes >= 1 && busy.kept, 'No note, or a pick was kept: ' + JSON.stringify(busy));
    assert.equal(busy.after, 'models', 'The model button did not act once Claude was done.');
    // A tool call opened there, a model picked for the next new conversation.
    await client.evaluate(() => { const c = window.__app.chat; c.current.open.add('fixture-call'); c.choice.model = 'haiku'; });
    await onHost(() => window.__app.chat.current.open.has('fixture-call') && window.__app.chat.choice.model === 'haiku', null, 'Opened calls or the picks did not show on the host.');
    await client.evaluate(() => { const c = window.__app.chat; c.current.open.delete('fixture-call'); c.choice.model = ''; });
    // A reading with no conversation free: a Claude Code of its own, gone after, never a conversation.
    await until(() => client.evaluate(() => !window.__app.chat.probing && !window.__app.chat.usageAsking), 'A reading never ended.');
    const runsBefore = fs.readFileSync(fakeLog, 'utf8').trim().split('\n').length;
    await client.evaluate(() => { for (const S of window.__app.chat.sessions.values()) S.working = true; }); // none free
    assert.equal(await client.evaluate(() => window.__app.chat.probeUsage('')), true, 'No reading from a Claude Code of its own.');
    await client.evaluate(() => { for (const S of window.__app.chat.sessions.values()) S.working = false; });
    const runsNow = fs.readFileSync(fakeLog, 'utf8').trim().split('\n');
    assert.equal(runsNow.length, runsBefore + 1, 'One Claude Code started for the reading: ' + runsNow.slice(runsBefore - 1).join(' | '));
    assert.equal(await client.evaluate(() => [...window.__app.chat.sessions.values()].some(S => S.probe)), false, 'The reading’s Claude Code stayed.');
    assert.equal(await host.evaluate(() => [...window.__app.chat.sessions.values()].filter(S => window.__app.chat.isLive(S)).length), 1, 'The host took the reading’s Claude Code in as a conversation.');
    assert.equal(fs.readdirSync(path.join(hostHome, '.claude', 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'))).length, 1, 'The reading left a conversation.');
    // Nothing of it was saved on the host.
    assert.deepEqual(await hostOwn(), ownBefore);
    await client.evaluate(id => { const c = window.__app.chat; c.pin(id, false); c.input.value = ''; c.input.dispatchEvent(new Event('input')); }, id);

    // It does so from the launch itself, not only from view updates (which a dropped link could lose):
    // a conversation this PC's Chat never lists in them still joins the host's.
    const unseen = randomUUID();
    await client.evaluate(async id => {
      const { config } = await window.__app.chat.modeFor('');
      await window.cw.claudeManager.launch(config, { cols: 100, rows: 30 }, { id, chat: { title: 'Claude', mode: '' } });
    }, unseen);
    await until(() => host.evaluate(id => !!window.__app.chat.sessions.get(id)?.term?.ptyId, unseen), 'The host did not take in a conversation from its launch.');
    assert.equal(await client.evaluate(id => window.__app.chat.sessions.has(id), unseen), false);

    // A Work terminal on the host alerts on the PC in control too, with the same sound, by the same settings.
    await client.evaluate(() => window.__app.setChat(false));
    // Back to Work on both, with Work's panels on the host.
    await until(() => host.evaluate(() => !window.__app.chatOn && window.__app.api.panels.length > 0), 'The host did not follow back to Work.');
    const termId = await client.evaluate(async () => { window.__app.showPanel('terminal'); return (await window.__app.terminal.add({ title: 'Build' })).ptyId; });
    const osc = text => `powershell -NoProfile -Command "[Console]::Write([char]27 + ']9;${text}' + [char]7)"\r`;
    const before = await chimes(client);
    await client.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: termId, command: osc('Task complete') });
    await popup.locator('#status').getByText('Task complete').waitFor({ timeout: 15000 });
    await popup.getByRole('button', { name: 'Open terminal' }).waitFor();
    assert.ok(await chimes(client) > before, 'The terminal’s pop-up played Chat’s chime.');
    assert.equal(await chimes(host), 0);
    await popup.getByRole('button', { name: 'Open terminal' }).click();
    await until(() => client.evaluate(id => window.__app.terminal.active?.ptyId === id, termId), 'Open terminal did not select it on the PC in control.');
    await until(async () => !(await shown(C)), 'The pop-up stayed after Open terminal.');

    // Sound off: the pop-up without the chime.
    await client.evaluate(() => window.__app.chat.saveSettings({ sound: false }));
    const quiet = await chimes(client);
    await client.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: termId, command: osc('Approval requested') });
    await popup.locator('#status').getByText('Approval requested').waitFor({ timeout: 15000 });
    assert.equal(await chimes(client), quiet, 'Sound off: no chime.');
    await popup.getByRole('button', { name: 'Open terminal' }).click();
    await until(async () => !(await shown(C)), 'The pop-up stayed.');

    // Notifications: never. No pop-up.
    await client.evaluate(() => window.__app.chat.saveSettings({ notify: 'off', sound: true }));
    const marker = 'WORK_REMOTE_ALERT_OFF';
    await client.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: termId, command: osc('Task complete') + `echo ${marker}\r` });
    await until(() => client.evaluate(m => {
      const b = window.__app.terminal.active?.term.buffer.active;
      return b && Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true)).filter(l => l.trim() === m).length > 0;
    }, marker), 'The terminal command did not run.');
    await delay(1200);
    assert.equal(await shown(C), false, 'Notifications off: no pop-up.');
    assert.equal(await chimes(client), quiet);

    // The session ends: the host keeps the conversation, and Chat there reads it again.
    await remote(client, 'disconnect');
    await waitMode(client, 'local');
    await until(() => host.evaluate(id => window.__app.chat.isLive(window.__app.chat.sessions.get(id)), id), 'The host lost the conversation at the end.');
    await until(() => client.evaluate(id => !window.__app.chat.sessions.has(id) && !window.__app.chat.away, id), 'The PC in control kept the host’s conversation.');
    assert.equal(await client.evaluate(() => window.__app.terminal.background.length), 0);
    await host.evaluate(id => window.__app.chat.openSession(id), id);
    await until(() => host.evaluate(() => window.__app.chat.current?.t.entries.some(e => e.kind === 'agent')), 'The host’s Chat did not read the conversation.');
    // The host's own again: its name (not the one shown while controlled), its own empty pins.
    assert.equal(await host.evaluate(() => window.__app.chat.settings.name), ''); // none set (3.0: no default name)
    assert.deepEqual(await host.evaluate(() => window.__app.chat.pins), []);

    // 3.1.2: a Claude Code drawing in place had drawn its box long before the last 64 KB of output the
    // host keeps, so a PC in control connecting then found no box ("Not sent: it's back in the box")
    // and had nothing to scroll back to, as the phone did (her report, 2026-12-10). Now the session
    // starts from the host's screen of it.
    {
      const transcript = path.join(hostHome, '.claude', 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
      await until(() => host.evaluate(id => { const c = window.__app.chat, S = c.sessions.get(id); return c.isLive(S) && !S.working; }, id), 'The host’s conversation is not at rest.', 40000);
      await host.evaluate(id => window.__app.chat.deliver(window.__app.chat.sessions.get(id), 'Paint in place'), id);
      await until(() => /Fake reply to: Paint in place/.test(fs.readFileSync(transcript, 'utf8')), 'Claude Code did not paint.', 40000);
      await until(() => host.evaluate(id => !!window.__app.terminal.findInput(window.__app.chat.sessions.get(id).term), id), 'The host lost the box.');
      assert.equal((await remote(client, 'login', { code, account: 'fixture', password })).ok, true);
      await waitMode(client, 'remote');
      await client.evaluate(() => window.__app.remoteWorkspace.ready());
      await client.evaluate(() => window.__app.setChat(true));
      await until(() => client.evaluate(id => { const t = window.__app.chat.sessions.get(id)?.term; return !!t && !t.hydrating && !!window.__app.terminal.findInput(t); }, id),
        'Connected again, the PC in control found no box in Claude Code’s screen.').catch(async e => {
        throw new Error(e.message + ' ' + await client.evaluate(id => { const t = window.__app.chat.sessions.get(id)?.term?.term, b = t?.buffer.active; let s = t ? t.cols + 'x' + t.rows + ': ' : 'no terminal'; for (let i = 0; b && i < t.rows; i++) s += (b.getLine(b.viewportY + i)?.translateToString(true) || '').slice(0, 24) + '|'; return s; }, id));
      });
      assert.equal(await client.evaluate(id => { const b = window.__app.chat.sessions.get(id).term.term.buffer.active; for (let i = 0; i < b.length; i++) if (b.getLine(i)?.translateToString(true) === 'Scrolled line 1') return true; return false; }, id),
        true, 'Connected again, the PC in control has nothing to scroll back to.');
      await client.evaluate(id => window.__app.chat.openSession(id), id);
      await client.getByPlaceholder('Type / for commands').fill('After the paint');
      await client.getByPlaceholder('Type / for commands').press('Enter');
      await until(() => /Fake reply to: After the paint/.test(fs.readFileSync(transcript, 'utf8')), 'Connected again, the PC in control could not send.', 40000);
      assert.equal(await client.evaluate(() => window.__app.chat.input.value), '', 'The message went back in the box.');
      await remote(client, 'disconnect');
      await waitMode(client, 'local');
    }
  } catch (error) {
    throw fault(error, logs.slice(-30));
  } finally {
    await Promise.all(apps.map(async app => {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }));
    await relay.close();
    for (const p of profilePaths) {
      if (!fs.existsSync(p)) continue;
      if (fs.realpathSync(p) !== p) throw new Error('Fixture profile moved.');
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }
});
