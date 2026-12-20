'use strict';
// Her two asks of 2026-12-20, end to end from this source tree: an agent gives files to a page without
// Windows' file picker, which it can't see; and an agent that waits for her shows a pop-up that stays
// until she answers. Disposable data only; nothing here opens a real file picker.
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
const fixture = newRuntimeFixture('work-agent-upload-');
const project = path.join(fixture, 'project');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
const posted = [];
let electron, work, windowId, server, base, one, two;

const PAGE = `<title>Upload</title><style>.hidden { display: none }</style>
<label>Plain field <input type="file" id="plain"></label>
<button id="one">Choose a photo</button><input type="file" id="hidden" class="hidden" accept="image/*">
<button id="late">Choose later</button><input type="file" id="many" class="hidden" multiple>
<div id="zone" style="width:300px;height:80px;background:#ddd">Drop here</div>
<button id="nothing">Nothing</button>
<ul id="log"></ul>
<script>
  const $ = id => document.getElementById(id);
  const took = async (who, files) => { for (const f of files) $('log').append(Object.assign(document.createElement('li'), { textContent: who + ':' + f.name + ':' + await f.text() })); };
  for (const id of ['plain', 'hidden', 'many']) $(id).addEventListener('change', async e => {
    took(id, e.target.files);
    const form = new FormData(); for (const f of e.target.files) form.append('file', f);
    if (id === 'hidden') await fetch('/send', { method: 'POST', body: form });
  });
  $('one').onclick = () => $('hidden').click();
  $('late').onclick = () => setTimeout(() => $('many').click(), 1500);
  $('zone').ondragover = e => e.preventDefault();
  $('zone').ondrop = e => { e.preventDefault(); took('drop', e.dataTransfer.files); };
</script>`;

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
    if (req.method === 'POST') {
      const parts = [];
      req.on('data', d => parts.push(d)).on('end', () => { posted.push(Buffer.concat(parts).toString('utf8')); res.end('ok'); });
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(PAGE);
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

const file = (name, text) => { fs.writeFileSync(path.join(project, name), text); return path.join(project, name); };
const log = () => electron.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(c => c.getURL() === url)
  .executeJavaScript("[...document.querySelectorAll('#log li')].map(l => l.textContent)"), base + '/upload');
const logged = line => until(async () => (await log()).includes(line), 'The page did not get ' + line);

test('an agent gives files to a page with no Windows picker', async () => {
  const photo = file('photo.png', 'PHOTO'), second = file('second.txt', 'SECOND');
  // A picker the fallback opens is recorded, and gives a file of "hers".
  const hers = file('hers.txt', 'HERS');
  await electron.evaluate(({ dialog }, hers) => { globalThis.dialogs = []; dialog.showOpenDialog = async (...a) => { globalThis.dialogs.push(a.at(-1)); return { canceled: false, filePaths: [hers] }; }; }, hers);
  const dialogs = () => electron.evaluate(() => globalThis.dialogs.length);
  await mcp(one, 'browser_navigate', { url: base + '/upload' });
  await mcp(one, 'browser_open_panel');

  // A button that opens a hidden field's picker: by its text, and the site gets the bytes.
  let r = await mcp(one, 'browser_upload', { files: ['photo.png'], text: 'Choose a photo' });
  assert.deepEqual(r.attached, ['photo.png'], JSON.stringify(r));
  await logged('hidden:photo.png:PHOTO');
  await until(() => posted.some(p => p.includes('filename="photo.png"') && p.includes('PHOTO')), 'The file was not sent.');

  // The field itself: a shown one by its label, a hidden one by selector.
  r = await mcp(one, 'browser_upload', { files: [second], text: 'Plain field' });
  assert.deepEqual(r.attached, ['second.txt'], JSON.stringify(r));
  await logged('plain:second.txt:SECOND');
  r = await mcp(one, 'browser_upload', { files: [photo, second], selector: '#many' });
  assert.deepEqual(r.attached, ['photo.png', 'second.txt'], JSON.stringify(r));
  await logged('many:photo.png:PHOTO');
  await logged('many:second.txt:SECOND');

  // A plain click says what the page asks for; the files then need no target, also when it asked late.
  r = await mcp(one, 'browser_click', { text: 'Choose a photo' });
  assert.equal(r.filePicker?.multiple, false, JSON.stringify(r));
  r = await mcp(one, 'browser_upload', { files: [second] });
  assert.deepEqual(r.attached, ['second.txt'], JSON.stringify(r));
  await logged('hidden:second.txt:SECOND');
  await mcp(one, 'browser_click', { text: 'Choose later' });
  await until(async () => (await mcp(one, 'browser_inspect')).filePicker?.multiple === true, 'The late picker was not told.');
  const more = file('more.txt', 'MORE');
  r = await mcp(one, 'browser_upload', { files: [more] });
  assert.deepEqual(r.attached, ['more.txt'], JSON.stringify(r));
  await logged('many:more.txt:MORE');

  // Dropped.
  r = await mcp(one, 'browser_upload', { files: [photo], selector: '#zone', drop: true });
  assert.deepEqual(r.attached, ['photo.png'], JSON.stringify(r));
  await logged('drop:photo.png:PHOTO');

  // What can't be done says so, and attaches nothing.
  const before = (await log()).length;
  assert.match((await mcp(one, 'browser_upload', { files: ['missing.txt'], selector: '#plain' })).error, /No such file/);
  assert.match((await mcp(one, 'browser_upload', { files: [project], selector: '#plain' })).error, /Not a file/);
  r = await mcp(one, 'browser_upload', { files: [photo] });
  assert.deepEqual([r.attached, r.matches], [null, 3], JSON.stringify(r));
  assert.match((await mcp(one, 'browser_upload', { files: [photo, second], selector: '#plain' })).error, /one file at a time/);
  r = await mcp(one, 'browser_upload', { files: [photo], text: 'Nothing' });
  assert.equal(r.attached, null);
  assert.match(r.reason, /asked for no file/);
  assert.equal((await log()).length, before);
  assert.equal(await dialogs(), 0, 'No window opened for an agent.');

  // From the terminal, as Codex does it.
  const { spawnSync } = require('node:child_process');
  const cli = spawnSync(process.execPath, [path.join(root, 'work', 'scripts', 'browser-connector.cjs'), 'upload', 'more.txt|second.txt', '#many'], { cwd: project, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: one.token, WORKSPACE_WINDOW_ID: String(windowId) } });
  assert.deepEqual(JSON.parse(cli.stdout).result.attached, ['more.txt', 'second.txt'], cli.stdout + cli.stderr);

  // Her own click on the button just after: the usual window, not the agent's.
  const at = await electron.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(c => c.getURL() === url)
    .executeJavaScript("(() => { const b = document.getElementById('one').getBoundingClientRect(); return [Math.round(b.x + 10), Math.round(b.y + 10)]; })()"), base + '/upload');
  await herClick(base + '/upload', ...at);
  await logged('hidden:hers.txt:HERS');
  assert.equal(await dialogs(), 1);

  // And once the agent has been away for a moment, the page has its own picker back.
  await electron.evaluate(({ webContents }, url) => {
    const { debugger: d } = webContents.getAllWebContents().find(c => c.getURL() === url), send = d.sendCommand.bind(d);
    globalThis.held = null;
    d.sendCommand = (m, p, ...rest) => { if (m === 'Page.setInterceptFileChooserDialog') globalThis.held = p.enabled; return send(m, p, ...rest); };
  }, base + '/upload');
  await until(() => electron.evaluate(() => globalThis.held === false), 'The page did not get its picker back.', 10000);
});

const popup = () => electron.windows().find(p => p.url().endsWith('terminal-notification.html'));
const shown = () => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.getTitle() === 'Work terminal notification' && w.isVisible()));
const says = async () => (await shown()) ? popup().evaluate(() => ['status', 'terminal', 'open', 'more'].map(id => document.getElementById(id).textContent)) : null;
const focused = on => electron.evaluate(({ BrowserWindow }, [id, on]) => { BrowserWindow.fromId(id).isFocused = () => on; }, [windowId, on]);
const ask = agent => work.evaluate(id => window.__app.terminal.byPty(id).term.write('\x1b]9;Approval requested\x07'), agent.id);

test('an agent that waits for her shows a pop-up until she answers or looks', async () => {
  await focused(false);
  // What its screen says of a question, by terminal (prompt.js reads Claude Code's).
  await work.evaluate(() => { window.asking = new Set(); window.__app.chat.askingOn = t => window.asking.has(t.ptyId); });
  await work.evaluate(id => window.asking.add(id), one.id);
  await ask(one);
  await until(async () => (await says())?.[0] === 'Approval requested', 'No pop-up.');
  const since = Date.now();
  await work.evaluate(id => window.asking.add(id), two.id);
  await ask(two);
  await until(async () => (await says())?.[3] === '1 more waiting', 'The second agent is not counted.');

  // News shows for its few seconds, and then the waiting ones again.
  await work.evaluate(() => window.cw.pty.spawn({ cols: 80, rows: 24 }).then(r => window.cw.pty.notify(r.id ?? r, 'Third', 'reply', false)));
  await until(async () => (await says())?.[0] === 'Reply ready', 'The news did not show.');
  await until(async () => (await says())?.[0] === 'Approval requested', 'The waiting agent did not come back.', 12000);
  await delay(Math.max(0, 22000 - (Date.now() - since)));
  assert.equal((await says())?.[0], 'Approval requested', 'It went although nobody answered.');

  // One answered: the other's stays, alone. Answered too: none.
  await work.evaluate(id => window.asking.delete(id), two.id);
  await until(async () => { const s = await says(); return s && s[3] === ''; }, 'The answered one is still counted.');
  await work.evaluate(id => window.asking.delete(id), one.id);
  await until(async () => !(await shown()), 'The pop-up stayed after the answer.');

  // Looking at its terminal is enough; with the window behind others it isn't.
  await work.evaluate(id => { window.asking.add(id); window.__app.showPanel('terminal'); window.__app.terminal.activate(window.__app.terminal.byPty(id)); }, one.id);
  await ask(one);
  await until(shown, 'No pop-up with the window behind others.');
  await delay(2500);
  assert.ok(await shown());
  await focused(true);
  await until(async () => !(await shown()), 'The pop-up stayed though she looks at it.');
  await work.evaluate(() => window.asking.clear());
});

test('a page handed to her to sign in: a pop-up until she is back or done', async () => {
  await focused(false);
  const message = 'Sign in to the test site.';
  const handing = mcp(one, 'browser_profiles', { action: 'handoff', message, timeout: 40 });
  await until(async () => (await says())?.[1] === message, 'No pop-up for the handoff.');
  assert.deepEqual((await says()).slice(0, 3), ['An agent waits for you in the browser', message, 'Open Work']);
  await work.locator('.handoff-bar').getByRole('button', { name: 'Continue' }).click();
  assert.equal((await handing).handedBack, true);
  await until(async () => !(await shown()), 'The pop-up stayed after Continue.');

  // She is in another session: its browser stays as it is, and the pop-up takes her to the one that asks.
  await mcp(two, 'browser_navigate', { url: base + '/second' });
  await work.evaluate(id => { const T = window.__app.terminal; T.activate(T.byPty(id)); }, two.id);
  const view = () => work.evaluate(() => { const b = window.__app.browser, bar = document.querySelector('.handoff-bar');
    return { key: b.set.key, bar: !!bar && bar.getClientRects().length > 0, open: !!window.__app.api.getPanel('browser') }; });
  await work.evaluate(() => window.__app.closePanel('browser'));
  await focused(true);
  const away = mcp(one, 'browser_profiles', { action: 'handoff', message, timeout: 40 });
  await until(async () => (await says())?.[2] === 'Open the page', 'No pop-up from the other session.');
  assert.deepEqual(await view(), { key: 'term:' + two.id, bar: false, open: false });
  await popup().locator('#open').click();
  await until(async () => { const v = await view(); return v.key === 'term:' + one.id && v.bar && v.open; }, 'The pop-up did not lead to the page.');
  await until(async () => !(await shown()), 'The pop-up stayed though she is there.');
  await work.locator('.handoff-bar').getByRole('button', { name: 'Continue' }).click();
  assert.equal((await away).handedBack, true);

  // She goes there herself: the same.
  await work.evaluate(id => { const T = window.__app.terminal; T.activate(T.byPty(id)); }, two.id);
  const alone = mcp(one, 'browser_profiles', { action: 'handoff', message, timeout: 40 });
  await until(shown, 'No pop-up.');
  await work.evaluate(id => { const T = window.__app.terminal; T.activate(T.byPty(id)); }, one.id);
  await until(async () => !(await shown()) && (await view()).bar, 'The pop-up stayed, or no bar.');
  await work.locator('.handoff-bar').getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await alone).handedBack, false);
  await focused(false);

  // Notifications off: none.
  await work.evaluate(() => window.__app.chat.saveSettings({ notify: 'off' }));
  const quiet = mcp(one, 'browser_profiles', { action: 'handoff', message, timeout: 40 });
  await work.locator('.handoff-bar').waitFor();
  await delay(1500);
  assert.equal(await shown(), false);
  await work.locator('.handoff-bar').getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await quiet).handedBack, false);
});
