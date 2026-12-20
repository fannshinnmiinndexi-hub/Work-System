'use strict';
// Her three asks of 2026-12-20 for the browser, end to end from this source tree: two agents in one
// folder each have their own browser and work at the same time; an agent's navigations leave the focus in
// the box she types in; her own use of a page pauses its agent for 15 seconds. Disposable data only.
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
const fixture = newRuntimeFixture('work-session-browsers-');
const project = path.join(fixture, 'project');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
let electron, work, windowId, server, base, one, two;

async function until(check, message, ms = 15000) {
  for (const end = Date.now() + ms; ;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(50);
  }
}
const mcp = (agent, name, args = {}) => new Promise((resolve, reject) => {
  const relay = spawn(path.join(fixture, 'work-mcp.exe'), [], { windowsHide: true,
    env: { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: agent.token, WORKSPACE_WINDOW_ID: String(windowId) } });
  const timer = setTimeout(() => { relay.kill(); reject(new Error(name + ': no answer')); }, 60000);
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
const tabs = async agent => (await mcp(agent, 'browser_tabs')).tabs;
const browser = fn => work.evaluate(fn);
// Her press in a page, as Windows gives it to the view.
const herClick = (url, x = 300, y = 300) => electron.evaluate(({ webContents }, [url, x, y]) => {
  const page = webContents.getAllWebContents().find(c => c.getURL() === url);
  for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
}, [url, x, y]);
const label = () => electron.evaluate(async ({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows().find(w => /agent-frame\.html#panel-browser$/.test(w.webContents.getURL()) && w.isVisible() && !w.leaving);
  return win ? win.webContents.executeJavaScript("document.getElementById('text').innerText") : null;
});

// A terminal tab of Work's panel, as an agent's.
async function agentTerminal() {
  const id = await browser(async () => (await window.__app.terminal.add({ focus: false })).ptyId);
  const file = path.join(fixture, `token-${randomUUID()}.txt`);
  await work.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id, command: "[IO.File]::WriteAllText('" + file.replaceAll("'", "''") + "', $env:WORKSPACE_BROWSER_TOKEN)\r" });
  const token = await until(() => { try { const v = fs.readFileSync(file, 'utf8'); return /^[0-9a-f]{64}$/.test(v) && v; } catch { return false; } }, 'No terminal credential.', 30000);
  return { id, token };
}

before(async () => {
  fs.mkdirSync(project);
  compile(path.join(fixture, 'work-mcp.exe'));
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>${req.url.slice(1)}</title><input aria-label="Name" autofocus><button onclick="this.textContent='Pressed'">Press</button><a href="/linked" target="_blank">Elsewhere</a>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: workData, ELECTRON_NO_ATTACH_CONSOLE: '1', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CW_DEV_SERVER_URL', 'WORKSPACE_BROWSER_TOKEN', 'WORKSPACE_WINDOW_ID']) delete env[name];
  electron = await _electron.launch({ executablePath: require('electron'), args: [root, '--mode=work', `--workspace=${project}`], cwd: root, env, timeout: 40000 });
  work = await until(() => electron.windows().find(p => p.url().includes('dist-renderer/index.html')), 'Work did not open.', 30000);
  await work.waitForFunction(() => !!window.__app?.browser);
  windowId = await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html')).id);
  await browser(() => { window.__app.showPanel('terminal'); });
  one = await agentTerminal();
  two = await agentTerminal();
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

test('two agents in one folder: each its own tabs, at the same time', async () => {
  await mcp(one, 'browser_navigate', { url: base + '/one' });
  await mcp(one, 'browser_open_panel');
  for (let i = 0; i < 3; i++) {
    const [a, b] = await Promise.all([mcp(one, 'browser_navigate', { url: `${base}/one${i}` }), mcp(two, 'browser_navigate', { url: `${base}/two${i}` })]);
    assert.deepEqual([a.title, b.title], ['one' + i, 'two' + i]);
    const [c, d] = await Promise.all([mcp(one, 'browser_click', { text: 'Press' }), mcp(two, 'browser_fill', { label: 'Name', value: 'second' })]);
    assert.match(c.clicked, /button "Press"/);
    assert.match(d.filled, /value="second"/);
    const [e, f] = await Promise.all([mcp(one, 'browser_inspect'), mcp(two, 'browser_inspect')]);
    assert.deepEqual([e.title, f.title], ['one' + i, 'two' + i]);
    assert.match(e.elements.join(), /Pressed/);
    assert.doesNotMatch(f.elements.join(), /Pressed/);
  }
  assert.deepEqual((await tabs(one)).map(t => t.title), ['one2']);
  assert.deepEqual((await tabs(two)).map(t => t.title), ['two2']);
});

// She had the button that listed every session's browser dropped (2026-12-20): the panel shows only the
// browser of the session she is in.
test('in Work the panel shows the browser of the terminal she is in, and nothing leads to another', async () => {
  const pick = id => work.evaluate(id => { const T = window.__app.terminal; T.activate(T.byPty(id)); return window.__app.browser.active?.title; }, id);
  assert.equal(await pick(two.id), 'two2');
  assert.deepEqual(await browser(() => [...document.querySelectorAll('.browser-tabs .ptab-label')].map(l => l.textContent)), ['two2']);
  assert.equal(await pick(one.id), 'one2');
  assert.deepEqual(await browser(() => [...document.querySelectorAll('.browser-tabs .ptab-label')].map(l => l.textContent)), ['one2']);
  assert.equal(await work.locator('.browser-sets').count(), 0);
  // The agents' own pages are as they were.
  assert.deepEqual([(await mcp(one, 'browser_inspect')).title, (await mcp(two, 'browser_inspect')).title], ['one2', 'two2']);
});

test('she types in a box while an agent navigates, opens tabs and clicks: every letter lands', async () => {
  await browser(() => window.__app.browser.show([...window.__app.browser.sets.values()].find(s => s.active?.title === 'one2')));
  await electron.evaluate(({ BrowserWindow }, id) => { const w = BrowserWindow.fromId(id); w.show(); w.focus(); w.webContents.focus(); }, windowId);
  await browser(() => { const t = document.createElement('textarea'); t.id = 'hers'; t.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999'; document.body.append(t); t.focus(); });
  let going = true, typed = '';
  const typing = (async () => { while (going) { const c = 'abcdefghij'[typed.length % 10]; await electron.evaluate(({ webContents }, c) => { const f = webContents.getFocusedWebContents(); f?.sendInputEvent({ type: 'char', keyCode: c }); }, c); typed += c; await delay(40); } })();
  try {
    await mcp(one, 'browser_navigate', { url: base + '/one3' });
    await mcp(one, 'browser_click', { text: 'Press' });
    await mcp(one, 'browser_tabs', { action: 'new', url: base + '/one4' });
    const r = await mcp(one, 'browser_click', { text: 'Elsewhere' });
    assert.equal(r.openedNewTab, true, JSON.stringify(r));
    assert.equal((await mcp(one, 'browser_navigate', { url: base + '/one5' })).title, 'one5');
  } finally { going = false; await typing; }
  assert.ok(typed.length > 20);
  await until(() => browser(() => document.getElementById('hers').value).then(v => v === typed), 'Some of her letters went elsewhere.', 3000);
  await browser(() => document.getElementById('hers').remove());
  assert.deepEqual((await tabs(one)).map(t => t.title), ['one3', 'one4', 'one5']);
});

test('her own click on a link to a new tab gives that page the focus', async () => {
  const at = await electron.evaluate(async ({ webContents }, url) => {
    const page = webContents.getAllWebContents().find(c => c.getURL() === url);
    return page.executeJavaScript("(() => { const r = document.querySelector('a').getBoundingClientRect(); return [Math.round(r.x + 5), Math.round(r.y + 5)]; })()");
  }, base + '/one5');
  const count = await browser(() => window.__app.browser.tabs.length);
  await herClick(base + '/one5', ...at);
  await until(() => electron.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().endsWith('/linked')), 'Her new tab did not get the focus.');
  assert.equal(await browser(() => window.__app.browser.tabs.length), count + 1);
  await browser(() => window.__app.browser.closeTab(window.__app.browser.active));
});

test('she looks at another tab: the agent goes on in its own', async () => {
  await browser(() => window.__app.browser.activate(window.__app.browser.tabs[0]));
  assert.equal((await mcp(one, 'browser_navigate', { url: base + '/one6' })).title, 'one6');
  assert.equal(await browser(() => window.__app.browser.active.title), 'one3', 'Her tab stayed in view');
  const list = await tabs(one);
  assert.deepEqual(list.map(t => [t.title, t.active, !!t.userIsLookingAtThis]), [['one3', false, true], ['one4', false, false], ['one6', true, false]]);
  await browser(() => window.__app.browser.activate(window.__app.browser.tabs[2]));
});

test('her press in its page pauses the agent 15 seconds, not the other one, and then it goes on', async () => {
  const url = base + '/one6';
  await mcp(one, 'browser_inspect');
  await herClick(url);
  const began = Date.now();
  const clicking = mcp(one, 'browser_click', { text: 'Press' });
  assert.equal(await until(async () => { const l = await label(); return /paused/.test(l || '') && l; }, 'The border does not say it is paused.', 8000), 'An agent is paused while you use this page');
  const other = Date.now();
  assert.equal((await mcp(two, 'browser_navigate', { url: base + '/two3' })).title, 'two3');
  assert.equal((await mcp(one, 'browser_inspect')).title, 'one6', 'Looking goes on');
  assert.ok(Date.now() - other < 10000, 'The other agent did not wait');
  const r = await clicking;
  assert.ok(Date.now() - began > 14000, `It went on after ${Date.now() - began} ms`);
  assert.match(r.clicked, /button "Press"/);
  assert.match((await mcp(one, 'browser_inspect')).elements.join(), /Pressed/);
  // Its own clicks are not hers: nothing waits after them.
  const next = Date.now();
  await mcp(one, 'browser_click', { text: 'Pressed' });
  await mcp(one, 'browser_press', { key: 'Tab' });
  assert.ok(Date.now() - next < 10000, 'It took its own input for hers');
});

test('she goes to another page meanwhile: nothing is clicked there, and it is told so', async () => {
  const clicking = herClick(base + '/one6').then(() => mcp(one, 'browser_click', { text: 'Press' }));
  await delay(1000);
  await work.evaluate(url => window.__app.browser.navigate(url), base + '/hers');
  const r = await clicking;
  assert.equal(r.paused, true, JSON.stringify(r));
  assert.equal(r.title, 'hers');
  assert.match(r.note, /nothing was sent.*inspect it, then go on/);
  assert.match((await mcp(one, 'browser_inspect')).elements.join(), /"Press"/);
});

test('a closed terminal leaves its tabs, and the next session takes them', async () => {
  await work.evaluate(id => { const T = window.__app.terminal; T.remove(T.byPty(id)); }, two.id);
  await until(() => browser(() => [...window.__app.browser.sets.values()].some(s => s.key === '' && s.tabs.length === 1 && s.tabs[0].title === 'two3')), 'Its tab went.');
  // Nothing else leads to it: a terminal with no browser of its own shows it.
  const plain = await browser(async () => { const t = await window.__app.terminal.add({ focus: false }); window.__app.terminal.activate(t); return [window.__app.browser.active?.title, t.ptyId]; });
  assert.equal(plain[0], 'two3');
  await work.evaluate(id => { const T = window.__app.terminal; T.remove(T.byPty(id)); }, plain[1]);
  const three = await agentTerminal();
  assert.deepEqual((await tabs(three)).map(t => t.title), ['two3']);
  assert.deepEqual((await tabs(one)).map(t => t.title), ['one3', 'one4', 'hers']);
});

test('in Chat the panel shows the browser of the conversation on screen', async () => {
  const r = await browser(async () => {
    const { app } = { app: window.__app }, b = app.browser;
    app.setChat(true);
    const S = app.chat.session('11111111-1111-4111-8111-111111111111'), Q = app.chat.session('22222222-2222-4222-8222-222222222222');
    app.chat.current = S;
    await b.newTab('about:blank#s', false).created;
    const first = b.set.key, firstTabs = b.tabs.map(t => t.url);
    app.chat.current = Q;
    const second = b.set.key, secondTabs = b.tabs.map(t => t.url);
    app.chat.current = S;
    const back = b.tabs.map(t => t.url);
    // A side chat has no browser of its own: its agent uses the conversation's.
    const F = app.chat.session('44444444-4444-4444-8444-444444444444');
    F.aside = true; F.parent = S.id;
    const aside = [b.termKey({ chatId: F.id, ptyId: 9 }), b.termKey({ chatId: S.id, ptyId: 8 })].map(k => k === S.id);
    // A Work Remote session sets this PC's tabs aside: Chat going elsewhere meanwhile leaves them alone.
    b.aside = b.set.key;
    app.chat.current = null;
    const held = b.set.key === S.id && JSON.stringify(b.tabs.map(t => t.url)) === JSON.stringify(back);
    b.aside = null;
    app.chat.current = S;
    app.chat.current = null;
    const start = b.set.key;
    await b.newTab('about:blank#start', false).created;
    b.began('33333333-3333-4333-8333-333333333333');
    const made = b.sets.get('33333333-3333-4333-8333-333333333333')?.tabs.map(t => t.url);
    app.setChat(false);
    return { first, second, start, aside, held, same: JSON.stringify(firstTabs) === JSON.stringify(back), apart: !secondTabs.includes('about:blank#s'), made };
  });
  assert.equal(r.first[0], '1');
  assert.equal(r.second[0], '2');
  assert.equal(r.start, 'new');
  assert.deepEqual(r.aside, [true, true], 'A side chat uses its conversation’s browser');
  assert.ok(r.same && r.apart && r.held, JSON.stringify(r));
  assert.ok(r.made?.includes('about:blank#start'), 'The start page’s tab goes with the conversation it makes');
});
