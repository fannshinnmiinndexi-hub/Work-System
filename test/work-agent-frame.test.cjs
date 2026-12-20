'use strict';
// The border around a panel of Work's while an agent works there (agent-frame.cjs), end to end from
// this source tree: over the panel only, letting the mouse through, following the window, gone with the
// panel; blue while it works, amber while it waits for her, one green pulse when it finishes; its label;
// and the ring on what it's about to click. Disposable data only.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const compile = require('../scripts/compile-mcp.cjs');

const root = path.join(__dirname, '..');
const fixture = newRuntimeFixture('work-agent-frame-');
const project = path.join(fixture, 'project');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
let electron, work, windowId, token, terminal, server, base;

async function until(check, message, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(50);
  }
}
function mcp(name, args = {}) {
  return new Promise((resolve, reject) => {
    const relay = spawn(path.join(fixture, 'work-mcp.exe'), [], { windowsHide: true,
      env: { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: token, WORKSPACE_WINDOW_ID: String(windowId) } });
    const timer = setTimeout(() => { relay.kill(); reject(new Error(name + ': the relay timed out')); }, 60000);
    const chunks = [];
    relay.stdout.on('data', data => chunks.push(data));
    relay.on('error', reject);
    relay.on('close', () => {
      clearTimeout(timer);
      try {
        const { result } = JSON.parse(Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/).at(-1));
        resolve(result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text));
      } catch (error) { reject(error); }
    });
    relay.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
}
// The border's window: where it is, what it says, and where it should be (the panel's place in Work's window).
async function frame(name = 'browser') {
  const shown = await electron.evaluate(async ({ BrowserWindow }, [id, name]) => {
    const all = BrowserWindow.getAllWindows().filter(w => /agent-frame\.html/.test(w.webContents.getURL()) && w.isVisible() && !w.leaving);
    const mine = all.filter(w => w.webContents.getURL().endsWith('#panel-' + name));
    const host = BrowserWindow.fromId(id);
    const says = mine[0] && await mine[0].webContents.executeJavaScript("({ state: document.documentElement.dataset.state, label: document.getElementById('text').innerText })").catch(() => null);
    return { count: mine.length, screens: all.filter(w => w.webContents.getURL().endsWith('#screen')).length, bounds: mine[0]?.getBounds(), ...says,
      focusable: mine[0]?.isFocusable(), parent: mine[0]?.getParentWindow()?.id, host: host.getContentBounds(), zoom: host.webContents.getZoomFactor() };
  }, [windowId, name]);
  const panel = await work.evaluate(name => {
    const el = window.__app.ctrl[name].bodyEl, r = el.isConnected && (el.closest('.dv-groupview') || el).getBoundingClientRect();
    return r && { x: r.x, y: r.y, width: r.width, height: r.height };
  }, name);
  const close = (a, b) => Math.abs(a - b) <= 3;
  const { bounds: b, host, zoom } = shown;
  shown.fits = !!b && !!panel && close(b.x, host.x + panel.x * zoom) && close(b.y, host.y + panel.y * zoom) && close(b.width, panel.width * zoom) && close(b.height, panel.height * zoom);
  return shown;
}
const says = (state, label, name) => until(async () => { const f = await frame(name); return f.count === 1 && f.state === state && f.label === label && f; }, `The border does not say ${state}, "${label}".`);
// The green pulse, caught while it lasts: the label of a border on its way out.
const finishing = name => electron.evaluate(async ({ BrowserWindow }, name) => {
  for (const end = Date.now() + 15000; Date.now() < end;) {
    const win = BrowserWindow.getAllWindows().find(w => w.leaving && w.webContents.getURL().endsWith('#panel-' + name));
    if (win) return win.webContents.executeJavaScript("({ state: document.documentElement.dataset.state, label: document.getElementById('text').innerText })");
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  return null;
}, name);
const on = message => until(async () => { const f = await frame(); return f.count === 1 && f.fits && f; }, message);
const off = (message, ms) => until(async () => !(await frame()).count, message, ms);
// What a working agent's terminal does: it keeps drawing.
const busy = async ms => { for (const end = Date.now() + ms; Date.now() < end;) { await work.evaluate(id => window.cw.pty.write(id, ' '), terminal); await delay(300); } };

before(async () => {
  fs.mkdirSync(project);
  compile(path.join(fixture, 'work-mcp.exe'));
  server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<title>Page</title><button onclick="window.pressedAt=Date.now();this.textContent=\'Pressed\'">Press</button>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: workData, ELECTRON_NO_ATTACH_CONSOLE: '1', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CW_DEV_SERVER_URL;
  electron = await _electron.launch({ executablePath: require('electron'), args: [root, '--mode=work', `--workspace=${project}`], cwd: root, env, timeout: 40000 });
  work = await until(() => electron.windows().find(p => p.url().includes('dist-renderer/index.html')), 'Work did not open.', 30000);
  await work.waitForFunction(() => !!window.__app?.browser);
  windowId = await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html')).id);
  const file = path.join(fixture, 'token.txt');
  terminal = await work.evaluate(async ({ cwd, command }) => {
    const { id } = await window.cw.pty.spawn({ cwd, cols: 120, rows: 24 });
    window.cw.pty.write(id, command);
    return id;
  }, { cwd: project, command: "[IO.File]::WriteAllText('" + file.replaceAll("'", "''") + "', $env:WORKSPACE_BROWSER_TOKEN)\r" });
  token = await until(() => { try { const v = fs.readFileSync(file, 'utf8'); return /^[0-9a-f]{64}$/.test(v) && v; } catch { return false; } }, 'No terminal credential.');
});

after(async () => {
  if (electron) {
    const host = electron.process();
    await Promise.race([electron.close(), delay(15000).then(() => host.kill())]).catch(() => host.kill());
  }
  server?.close();
  const tests = path.join(root, '.mini-browser', 'tests'), dir = path.join(tests, profile);
  if (fs.existsSync(dir) && path.dirname(fs.realpathSync(dir)) === fs.realpathSync(tests)) await fs.promises.rm(dir, { recursive: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
});

test('around the browser panel only, from the first use until the agent goes quiet', async () => {
  assert.ok((await mcp('browser_navigate', { url: base })).title === 'Page');
  await delay(500);
  assert.equal((await frame()).count, 0, 'No border while the panel is closed');
  await mcp('browser_open_panel');
  assert.equal((await mcp('browser_inspect')).title, 'Page');
  const shown = await on('No border around the panel.');
  assert.deepEqual([shown.screens, shown.focusable, shown.parent], [0, false, windowId]);
  await says('working', 'An agent is using the browser');
  await busy(7000);
  assert.equal((await frame()).count, 1, 'It went while the agent worked');
  assert.deepEqual(await finishing('browser'), { state: 'done', label: 'An agent is done' }, 'One green pulse when it finishes');
  await off('It stayed after the agent went quiet.', 12000);
});

test('it follows the window, and goes with the panel and under a menu', async () => {
  await mcp('browser_inspect');
  await on('No border.');
  const keep = busy(9000);
  await electron.evaluate(({ BrowserWindow }, id) => { const w = BrowserWindow.fromId(id), b = w.getBounds(); w.setBounds({ ...b, x: b.x + 40, y: b.y + 30, width: b.width - 60 }); }, windowId);
  await on('It did not follow the window.');
  await work.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { className: 'popup-menu', id: 'fake-menu' })));
  await off('It covers a menu.', 3000);
  await work.evaluate(() => document.getElementById('fake-menu').remove());
  await on('It did not come back after the menu.');
  await work.evaluate(() => window.__app.closePanel('browser'));
  await off('It stayed after the panel closed.', 3000);
  await work.evaluate(() => window.__app.showPanel('browser', { focusBrowserAddress: false }));
  await on('It did not come back with the panel.');
  await keep;
});

// Her ask (2026-12-13): amber while it waits for her, a sign-in or a question.
test('amber while the agent waits for her to sign in, blue again after', async () => {
  await mcp('browser_inspect');
  await on('No border.');
  const handing = mcp('browser_profiles', { action: 'handoff', message: 'Sign in to the test site.' });
  await until(() => work.evaluate(() => !!document.querySelector('.handoff-bar')), 'No handoff bar.');
  await says('waiting', 'An agent needs you to sign in');
  await delay(6000);
  await says('waiting', 'An agent needs you to sign in'); // however long she takes
  await work.evaluate(() => document.querySelector('.handoff-bar .btn.primary').click());
  await handing;
  await says('working', 'An agent is using the browser');
  await off('It stayed after the agent went quiet.', 12000);
});

test('amber while Claude Code asks in its terminal, whether its screen or its alert says so', async () => {
  // The agent in a tab of Work's terminal panel, as she would start one.
  const file = path.join(fixture, 'token-tab.txt');
  const tab = await work.evaluate(async command => {
    window.__app.showPanel('terminal');
    const t = window.__app.terminal.terms.at(-1) || await window.__app.terminal.add({ focus: false });
    for (let i = 0; i < 100 && !(t.ptyId && t.lastData); i++) await new Promise(r => setTimeout(r, 100));
    window.cw.pty.write(t.ptyId, command);
    return t.ptyId;
  }, "[IO.File]::WriteAllText('" + file.replaceAll("'", "''") + "', $env:WORKSPACE_BROWSER_TOKEN)\r");
  const before = token, shown = await work.evaluate(() => window.__app.browser.set.key);
  token = await until(() => { try { const v = fs.readFileSync(file, 'utf8'); return /^[0-9a-f]{64}$/.test(v) && v; } catch { return false; } }, 'No terminal credential.');
  try {
    // A session of its own: it has no tabs yet, and its browser shows as its terminal tab is the one she's in.
    assert.match((await mcp('browser_inspect')).error, /This session has no browser tab/);
    await mcp('browser_navigate', { url: base });
    await says('working', 'An agent is using the browser');
    const screen = JSON.parse(fs.readFileSync(path.join(root, 'work', 'test', 'fixtures', 'chat-prompts.json'), 'utf8')).question;
    // A question on the screen (a real one's text), the terminal quiet under it.
    await work.evaluate(async ([id, text]) => {
      const { term } = window.__app.terminal.byPty(id);
      term.resize(120, 40);
      await new Promise(r => setTimeout(r, 1500)); // Windows draws the terminal again at its new size
      term.write('\x1b[2J\x1b[H' + text.replace(/\n/g, '\r\n'));
    }, [tab, screen]);
    await says('waiting', 'An agent is waiting for you');
    await delay(6500);
    await says('waiting', 'An agent is waiting for you');
    // Answered: the question goes from the screen.
    await work.evaluate(id => { window.__app.terminal.byPty(id).term.write('\x1b[2J\x1b[H'); window.cw.pty.write(id, '\r'); }, tab);
    await says('working', 'An agent is using the browser');
    // An alert of the program's own (Codex has no question Work can read), until she types there.
    await work.evaluate(id => window.__app.terminal.byPty(id).term.write('\x1b]9;Approval requested: run npm test\x07'), tab);
    await says('waiting', 'An agent is waiting for you');
    await work.evaluate(id => window.cw.pty.write(id, 'y'), tab);
    await says('working', 'An agent is using the browser');
    assert.equal((await finishing('browser'))?.state, 'done');
    await off('It stayed after the agent went quiet.', 12000);
  } finally {
    token = before;
    await work.evaluate(key => window.__app.browser.show(window.__app.browser.sets.get(key)), shown);
    await work.evaluate(() => window.__app.closePanel('terminal'));
  }
});

// Her ask (2026-12-13): a ring on what the agent is about to click, just before.
test('a ring lands on the button before the click, and the click still arrives', async () => {
  await mcp('browser_navigate', { url: base });
  await on('No border.');
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#panel-browser')).webContents.executeJavaScript(`
    window.rings = []; const draw = window.ring; window.ring = r => { draw(r); const b = document.querySelector('.ring').getBoundingClientRect(), k = r.of / innerWidth;
      window.rings.push({ at: Date.now(), x: b.x, y: b.y, left: parseFloat(document.querySelector('.ring').style.left) * k, top: parseFloat(document.querySelector('.ring').style.top) * k, width: r.width, height: r.height, round: !!r.round }); }; 0`));
  const started = Date.now();
  const clicked = await mcp('browser_click', { text: 'Press' });
  assert.match(clicked.clicked || '', /Press/, clicked.error);
  const { rings, frameAt } = await electron.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#panel-browser'));
    return { rings: await win.webContents.executeJavaScript('window.rings'), frameAt: win.getBounds() };
  });
  assert.equal(rings.length, 1, 'One ring for one click');
  assert.ok(rings[0].at >= started);
  // Where the button is on the screen: its place in the page, and the page's in the window.
  const button = await electron.evaluate(async ({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id), area = win.getContentBounds();
    const view = win.contentView.children.find(v => v.webContents?.getURL().startsWith('http://127.0.0.1') && v.getVisible());
    const r = await view.webContents.executeJavaScript("(() => { const r = document.querySelector('button').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, window.pressedAt]; })()");
    const zoom = view.webContents.getZoomFactor(), b = view.getBounds();
    return { x: area.x + b.x + r[0] * zoom, y: area.y + b.y + r[1] * zoom, pressedAt: r[4] };
  }, windowId);
  const near = (a, b) => Math.abs(a - b) <= 3;
  assert.ok(near(frameAt.x + rings[0].left + 5, button.x) && near(frameAt.y + rings[0].top + 5, button.y), JSON.stringify({ ring: rings[0], frameAt, button }));
  assert.equal(rings[0].round, false);
  assert.ok(button.pressedAt - rings[0].at >= 250, 'The ring has landed before the press');
  await off('It stayed after the agent went quiet.', 12000);
});

// Her ask (2026-12-13): the same border on Terminal and Files.
test('the same border around Terminal for a command there, and around Files for a file it opens', async () => {
  fs.writeFileSync(path.join(project, 'notes.md'), '# Notes\n');
  assert.equal((await mcp('work_terminal', { action: 'list' })).tabs.length >= 0, true);
  await delay(500);
  assert.equal((await frame('terminal')).count, 0, 'Looking brings no border');
  const ran = await mcp('work_terminal', { action: 'run', command: 'echo hello', wait: 5 });
  assert.match(ran.output || '', /hello/, ran.error);
  const t = await until(async () => { const f = await frame('terminal'); return f.count === 1 && f.fits && f; }, 'No border around Terminal.');
  assert.deepEqual([t.state, t.label], ['working', 'An agent is using the terminal']);
  assert.match((await mcp('work_open_file', { path: 'nothing.md' })).error, /Nothing at/);
  assert.equal((await frame('files')).count, 0, 'No border for a file that is not there');
  assert.equal((await mcp('work_open_file', { path: 'notes.md' })).kind, 'file');
  const f = await until(async () => { const f = await frame('files'); return f.count === 1 && f.fits && f; }, 'No border around Files.');
  assert.deepEqual([f.state, f.label], ['working', 'An agent opened notes.md']);
  assert.equal((await frame('browser')).count, 0, 'Not around the browser, which it did not use');
  assert.equal((await finishing('terminal'))?.state, 'done');
  for (const name of ['terminal', 'files']) await until(async () => !(await frame(name)).count, `The border stayed around ${name}.`, 12000);
});

// Her ask (2026-12-13): an agent closes Chat's whole right side, not only one panel at a time.
test('work_panel "right" closes all of Chat\'s right side, and opens what it closed', async () => {
  assert.match((await mcp('work_panel', { panel: 'right', action: 'close' })).error, /Only Work Chat has a right side/);
  await work.evaluate(() => window.__app.setChat(true));
  await mcp('work_panel', { panel: 'files' });
  await mcp('work_panel', { panel: 'browser' });
  const right = () => work.evaluate(() => [window.__app.chat.rightOpen, ['files', 'terminal', 'browser'].filter(n => window.__app.api.getPanel(n))]);
  const before = await right();
  assert.equal(before[0], true);
  assert.ok(before[1].length >= 2, 'Several panels are open');
  assert.deepEqual(await mcp('work_panel', { panel: 'right', action: 'close' }), { panel: 'right', showing: false, panels: [] });
  assert.deepEqual(await right(), [false, []]);
  assert.equal((await mcp('work_panel', { panel: 'right', action: 'close' })).showing, false, 'Closed already: nothing changes');
  assert.equal((await mcp('work_panel', { panel: 'right', action: 'open' })).showing, true);
  assert.deepEqual(await right(), before, 'The same panels come back');
  assert.equal((await mcp('work_panel', { panel: 'right', action: 'toggle' })).showing, false);
});
