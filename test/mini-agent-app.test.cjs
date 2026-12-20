'use strict';
// MiniBrowser for Claude Code outside Work (work/electron/mini-agent.cjs), end to end from this source tree,
// through the real relay (`work-mcp.exe --minibrowser`): off until she allows it, a window of the agent's
// own with her sign-ins, the blue border on its page, her hand on it first. Disposable data only.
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
const fixture = newRuntimeFixture('mini-agent-');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
const IDLE = 4000;
const SHELL = 'mini://app/index.html';
let electron, shell, server, base;
const agents = [];

async function until(check, message, ms = 15000) {
  for (const end = Date.now() + ms; ;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(50);
  }
}
// One Claude Code session: a relay that stays, as Claude Code keeps it.
function session() {
  const env = { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: 'f'.repeat(64) }; // a token is not used here
  const relay = spawn(path.join(fixture, 'work-mcp.exe'), ['--minibrowser'], { windowsHide: true, env });
  const waiting = new Map();
  let buffer = '', id = 0;
  relay.stdout.setEncoding('utf8');
  relay.stdout.on('data', data => {
    buffer += data;
    for (let at; (at = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(at + 1)) {
      const msg = JSON.parse(buffer.slice(0, at));
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const ask = (method, params) => new Promise((resolve, reject) => {
    const n = ++id, timer = setTimeout(() => reject(new Error(method + ' ' + params?.name + ': no answer')), 60000);
    waiting.set(n, msg => { clearTimeout(timer); resolve(msg); });
    relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  const agent = { ask, relay,
    async use(name, args = {}) {
      const { result } = await ask('tools/call', { name, arguments: args });
      if (result.isError) return { error: result.content[0].text };
      return result.content[0].type === 'image' ? { png: result.content[0].data } : JSON.parse(result.content[0].text);
    },
    end: () => new Promise(resolve => { relay.once('close', resolve); relay.stdin.end(); }) };
  agents.push(agent);
  return agent;
}
// MiniBrowser's windows: what each tab shows, and the border on it.
const windows = () => electron.evaluate(async ({ BrowserWindow }, SHELL) => {
  const out = [];
  for (const w of BrowserWindow.getAllWindows().filter(w => w.webContents.getURL() === SHELL)) {
    const pages = w.contentView.children.filter(v => !v.browserChrome);
    const frame = w.getChildWindows().find(c => c.agentFrame && !c.leaving && c.isVisible());
    const page = pages.find(v => v.getVisible()), area = w.getContentBounds(), at = page?.getBounds(), b = frame?.getBounds();
    const near = (a, c) => Math.abs(a - c) <= 3;
    out.push({ id: w.id, visible: w.isVisible(), focused: w.isFocused(), urls: pages.map(v => v.webContents.getURL()), shows: page?.webContents.getURL(),
      frame: frame && { ...await frame.webContents.executeJavaScript("({ state: document.documentElement.dataset.state, label: document.getElementById('text').innerText })").catch(() => ({})),
        focusable: frame.isFocusable(), colour: frame.getBackgroundColor(),
        fits: !!at && near(b.x, area.x + at.x) && near(b.y, area.y + at.y) && near(b.width, at.width) && near(b.height, at.height) } });
  }
  return out;
}, SHELL);
const windowWith = async url => (await windows()).find(w => w.urls.includes(url));
const onWindow = (id, what) => electron.evaluate(({ BrowserWindow }, [id, what]) => { BrowserWindow.fromId(id)[what](); }, [id, what]);
const framed = (id, state, label) => until(async () => { const f = (await windows()).find(w => w.id === id)?.frame; return f?.state === state && f.label === label && f.fits && f; }, `No border saying ${state}, "${label}"`);
const herPress = url => electron.evaluate(({ webContents }, url) => {
  const page = webContents.getAllWebContents().find(c => c.getURL() === url);
  for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x: 300, y: 300, button: 'left', clickCount: 1 });
}, url);

before(async () => {
  compile(path.join(fixture, 'work-mcp.exe'));
  server = http.createServer((req, res) => {
    if (req.url === '/file') { res.writeHead(200, { 'Content-Disposition': 'attachment; filename="notes.txt"' }); return res.end('notes'); }
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/login') res.setHeader('Set-Cookie', 'who=Fangxin; Max-Age=9999');
    res.end(`<title>${req.url.slice(1) || 'home'}</title><body style="height:3000px"><p>Signed in as ${/who=(\w+)/.exec(req.headers.cookie || '')?.[1] || 'nobody'}</p>
      <button onclick="this.textContent='Pressed'">Press</button> <a href="/second" target="_blank">Second</a> <a href="/file">A file</a>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: workData, MINI_AGENT_IDLE: String(IDLE), ELECTRON_NO_ATTACH_CONSOLE: '1' };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CW_DEV_SERVER_URL', 'WORKSPACE_BROWSER_TOKEN', 'WORKSPACE_WINDOW_ID']) delete env[name];
  electron = await _electron.launch({ executablePath: require('electron'), args: [root], cwd: root, env, timeout: 40000 });
  shell = await until(() => electron.windows().find(p => p.url() === SHELL), 'MiniBrowser did not open.', 30000);
  await shell.waitForFunction(async () => (await window.miniBrowser.getState())?.activeTabId);
  await shell.evaluate(url => window.miniBrowser.navigate(url), base + '/login');
  await until(() => windowWith(base + '/login'), 'Her page did not open.');
});

after(async () => {
  for (const { relay } of agents) relay.kill();
  if (electron) {
    const host = electron.process();
    await Promise.race([electron.close(), delay(15000).then(() => host.kill())]).catch(() => host.kill());
  }
  server?.close();
  const tests = path.join(root, '.mini-browser', 'tests'), dir = path.join(tests, profile);
  if (fs.existsSync(dir) && path.dirname(fs.realpathSync(dir)) === fs.realpathSync(tests)) await fs.promises.rm(dir, { recursive: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
});

let one, mine;

test('off until she allows it in the … menu, though a session lists the tools', async () => {
  one = session();
  assert.equal((await one.ask('initialize', {})).result.serverInfo.name, 'minibrowser');
  const { tools } = (await one.ask('tools/list')).result;
  assert.ok(['browser_navigate', 'browser_click', 'browser_profiles', 'browser_show'].every(n => tools.some(t => t.name === n)));
  assert.ok(!tools.some(t => /^work_/.test(t.name)), "Nothing of Work's");
  assert.match((await one.use('browser_navigate', { url: base })).error, /Let Claude use MiniBrowser/);
  assert.equal((await windows()).length, 1);
  const overlay = electron.windows().find(p => p.url() === SHELL + '?overlay=1');
  await shell.evaluate(() => window.miniBrowser.ui('menu'));
  assert.equal(await overlay.evaluate(() => document.getElementById('agent-use-toggle').checked), false);
  await overlay.evaluate(() => document.getElementById('agent-use-toggle').click());
  await until(() => overlay.evaluate(async () => (await window.miniBrowser.getState()).agentUse), 'The switch did not turn on.');
  await shell.evaluate(() => window.miniBrowser.ui('close'));
});

test('a window of its own, with her sign-ins; hers stays as it was', async () => {
  const r = await one.use('browser_navigate', { url: base + '/first' });
  assert.equal(r.title, 'first', JSON.stringify(r));
  assert.match((await one.use('browser_inspect')).text, /Signed in as Fangxin/);
  mine = await windowWith(base + '/first');
  assert.deepEqual([mine.shows, mine.urls.length, mine.focused], [base + '/first', 1, false]);
  const hers = await windowWith(base + '/login');
  assert.notEqual(hers.id, mine.id);
  assert.equal(hers.frame, undefined);
  assert.deepEqual((await one.use('browser_tabs')).tabs.map(t => [t.title, t.active]), [['first', true]], 'Her tab is not listed');
});

test('the blue border sits on its page while it works, and goes after', async () => {
  await onWindow(mine.id, 'showInactive');
  await one.use('browser_inspect');
  const frame = await framed(mine.id, 'working', 'An agent is using MiniBrowser');
  assert.equal(frame.focusable, false);
  await shell.evaluate(() => window.miniBrowser.pageDark()); // the theme colours pop-ups, never the border
  await one.use('browser_inspect');
  assert.equal((await framed(mine.id, 'working', 'An agent is using MiniBrowser')).colour, frame.colour);
  await electron.evaluate(({ BrowserWindow }, id) => { const w = BrowserWindow.fromId(id), b = w.getBounds(); w.setBounds({ ...b, x: b.x + 20, width: b.width - 80 }); }, mine.id);
  await one.use('browser_inspect');
  await framed(mine.id, 'working', 'An agent is using MiniBrowser');
  await until(async () => !(await windows()).some(w => w.frame), 'The border stayed.', IDLE + 5000);
});

test('it clicks, follows a link to a new tab, and takes a file', async () => {
  assert.match((await one.use('browser_click', { text: 'Press', expect: { text: 'Pressed' } })).clicked, /Press/);
  let r = await one.use('browser_click', { text: 'Second' });
  assert.equal(r.openedNewTab, true, JSON.stringify(r));
  assert.equal(r.nowIn.title, 'second');
  const now = (await windows()).find(w => w.id === mine.id);
  assert.deepEqual([now.urls.length, now.shows], [2, base + '/second']);
  r = await one.use('browser_click', { text: 'A file' });
  assert.equal(r.download?.name, 'notes.txt', JSON.stringify(r));
  await until(async () => (await one.use('browser_tabs', { action: 'downloads' })).downloads[0]?.state === 'completed', 'The file did not arrive.');
  r = await one.use('browser_tabs', { action: 'close', index: 1 });
  assert.deepEqual(r.tabs.map(t => t.title), ['first']);
});

test('it works on while its window is hidden or minimized', async () => {
  for (const [away, back] of [['hide', 'showInactive'], ['minimize', 'restore']]) {
    await onWindow(mine.id, away);
    assert.equal((await one.use('browser_navigate', { url: `${base}/${away}` })).title, away);
    const r = await one.use('browser_click', { text: 'Press' });
    assert.match(String(r.clicked), /Press/, away + ': ' + JSON.stringify(r));
    assert.ok((await one.use('browser_screenshot')).png.length > 1000);
    const w = (await windows()).find(w => w.id === mine.id);
    assert.equal(w.frame, undefined);
    assert.deepEqual(w.urls, [`${base}/${away}`], 'The page is back in its window');
    await onWindow(mine.id, back);
  }
});

test('she uses the page: it waits 15 seconds, then goes on', async () => {
  await one.use('browser_navigate', { url: base + '/shared' });
  await herPress(base + '/shared');
  const start = Date.now(), click = one.use('browser_click', { text: 'Press' });
  await framed(mine.id, 'working', 'An agent is paused while you use this page');
  assert.match((await click).clicked, /Press/);
  assert.ok(Date.now() - start > 13000, `It waited ${Date.now() - start} ms`);
});

test('amber while she signs in', async () => {
  assert.equal((await one.use('browser_show', { signIn: true })).shown, true);
  await framed(mine.id, 'waiting', 'An agent needs you to sign in');
  await delay(IDLE + 1000);
  await framed(mine.id, 'waiting', 'An agent needs you to sign in');
  await one.use('browser_inspect');
  await framed(mine.id, 'working', 'An agent is using MiniBrowser');
});

test('a second session has its own window, and a page it leaves stays', async () => {
  const two = session();
  await two.use('browser_navigate', { url: base + '/two' });
  const theirs = await windowWith(base + '/two');
  assert.notEqual(theirs.id, mine.id);
  assert.deepEqual((await two.use('browser_tabs')).tabs.map(t => t.title), ['two']);
  assert.deepEqual((await one.use('browser_tabs')).tabs.map(t => t.title), ['shared']);
  await onWindow(theirs.id, 'showInactive');
  await two.use('browser_inspect');
  await framed(theirs.id, 'working', 'An agent is using MiniBrowser');
  await two.end();
  await until(async () => { const w = await windowWith(base + '/two'); return w && !w.frame; }, 'The border outlived its session.', 3000);
});

test('turned off, the next call is refused and the border goes', async () => {
  await one.use('browser_inspect');
  await shell.evaluate(() => window.miniBrowser.ui('agent-use', false));
  assert.match((await one.use('browser_inspect')).error, /not open to agents/);
  assert.ok(!(await windows()).some(w => w.frame));
});
