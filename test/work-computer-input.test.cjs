'use strict';
// Computer use's real input through Work, end to end: an agent in a Work terminal approved to use
// a fixture clicks, types (Chinese included) and presses keys through the native relay; one agent
// at a time holds the mouse and keyboard; the pop-up names it; Stop holds until the user types in
// its terminal; password fields and Windows' own keys are refused; the activity log never keeps
// typed text. THIS MOVES THE REAL POINTER AND TYPES: run it only while nobody uses the PC, and
// don't touch the mouse or keyboard meanwhile (that would pause the agent, as it should).
// Disposable data only, as in work-computer.test.cjs. `npm.cmd run test:computer-input`.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const compile = require('../scripts/compile-mcp.cjs');

const root = path.join(__dirname, '..');
const fixture = newRuntimeFixture('work-computer-input-');
const project = path.join(fixture, 'project');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
const children = [];
let electron, work, windowId, A, printed = '', first, second;

async function until(check, message, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(100);
  }
}

function mcp(token, name, args = {}) {
  return new Promise((resolve, reject) => {
    const relay = spawn(path.join(fixture, 'work-mcp.exe'), ['--computer'], {
      env: { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: token, WORKSPACE_WINDOW_ID: String(windowId) }, windowsHide: true,
    });
    const timer = setTimeout(() => { relay.kill(); reject(new Error(name + ': the relay timed out')); }, 70000);
    const chunks = [];
    relay.stdout.on('data', data => chunks.push(data));
    relay.on('error', reject);
    relay.on('close', () => {
      clearTimeout(timer);
      try {
        const { result } = JSON.parse(Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/).at(-1));
        const [head, tail] = result.content;
        if (result.isError) resolve({ error: head.text });
        else if (head.type === 'image') resolve({ png: head.data, caption: tail.text });
        else { try { resolve(JSON.parse(head.text)); } catch { resolve({ text: head.text }); } }
      } catch (error) { reject(new Error(name + ': no reply (' + error.message + ')')); }
    });
    relay.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
}

async function terminal() {
  const file = path.join(fixture, `token-${randomUUID()}.txt`);
  const id = await work.evaluate(async ({ cwd, command }) => {
    const { id } = await window.cw.pty.spawn({ cwd, cols: 120, rows: 24 });
    window.cw.pty.write(id, command);
    return id;
  }, { cwd: project, command: "[IO.File]::WriteAllText('" + file.replaceAll("'", "''") + "', $env:WORKSPACE_BROWSER_TOKEN)\r" });
  const token = await until(() => {
    try { const value = fs.readFileSync(file, 'utf8'); return /^[0-9a-f]{64}$/.test(value) && value; } catch { return false; }
  }, 'No terminal credential.');
  return { id, token };
}

// Allow a request in the approval pop-up.
async function allow(reason) {
  const page = await until(() => electron.windows().find(p => p.url().endsWith('computer-approval.html')), 'The approval pop-up did not open.');
  await until(async () => await page.locator('#reason').innerText().catch(() => '') === reason, 'The pop-up did not show this request.');
  const button = page.getByRole('button', { name: 'Allow' });
  await until(() => button.isEnabled(), 'The buttons did not come on.', 3000);
  await button.click();
}

async function approveUse(who, reason) {
  const asking = mcp(who.token, 'request_access', { apps: ['desktop-fixture'], reason, level: 'use' });
  await allow(reason);
  assert.deepEqual((await asking).approved, ['desktop-fixture']);
}

// A control's centre in the last window screenshot, from inspect's "@x,y wxh".
async function centre(who, role, name) {
  const read = await mcp(who.token, 'inspect', { window: A });
  assert.ok(read.text, read.error);
  const match = new RegExp(`\\] ${role}(?:/[^"\\n]*)? "${name}"[^\\n]*@(-?\\d+),(-?\\d+) (\\d+)x(\\d+)`).exec(read.text);
  assert.ok(match, `${name} has a position`);
  return [Number(match[1]) + Math.floor(Number(match[3]) / 2), Number(match[2]) + Math.floor(Number(match[4]) / 2)];
}

const noteValue = async who => /Edit(?:\/[^"\n]*)? "Fixture note" = "([^"\n]*)"/.exec((await mcp(who.token, 'inspect', { window: A })).text || '')?.[1];
const controlPage = () => until(() => electron.windows().find(p => p.url().endsWith('computer-control.html')), 'The control pop-up did not open.');
const controlShown = () => electron.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().some(w => w.webContents.getURL().endsWith('computer-control.html') && w.isVisible()));

before(async () => {
  assert.ok(fs.existsSync(path.join(root, 'work', 'dist-renderer', 'index.html')), 'Build the renderer first: npm.cmd run build:renderer');
  fs.mkdirSync(project);
  compile(path.join(fixture, 'work-mcp.exe'));
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + path.join(fixture, 'desktop-fixture.exe'), path.join(__dirname, 'fixtures', 'desktop-fixture.cs')], { stdio: 'inherit', windowsHide: true });
  const child = spawn(path.join(fixture, 'desktop-fixture.exe'), ['Computer input fixture', '#2368ac', '80', '80', '560', '380'], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  child.stdout.on('data', data => { printed += data; });
  A = await until(() => Number(/ready (\d+)/.exec(printed)?.[1]) || 0, 'The fixture did not show.', 30000);

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: workData,
    ELECTRON_NO_ATTACH_CONSOLE: '1', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CW_DEV_SERVER_URL;
  electron = await _electron.launch({ executablePath: require('electron'), args: [root, '--mode=work', `--workspace=${project}`], cwd: root, env });
  work = await until(() => electron.windows().find(p => p.url().includes('dist-renderer/index.html')), 'Work did not open.', 30000);
  await work.waitForFunction(() => !!window.cw?.computer);
  windowId = await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html')).id);
  first = await terminal();
  second = await terminal();
  await work.evaluate(() => window.cw.computer.set(true));
});

after(async () => {
  for (const child of children) try { child.kill(); } catch {}
  if (electron) {
    const host = electron.process();
    await Promise.race([electron.close(), delay(15000).then(() => host.kill())]).catch(() => host.kill());
  }
  const tests = path.join(root, '.mini-browser', 'tests');
  const dir = path.join(tests, profile);
  if (fs.existsSync(dir) && path.dirname(fs.realpathSync(dir)) === fs.realpathSync(tests)) {
    await fs.promises.rm(dir, { recursive: true, maxRetries: 8, retryDelay: 150 }).catch(error => console.error('Profile cleanup failed:', error.message));
  }
});

test('an agent approved to use clicks a button through Work, and the pop-up names it', async () => {
  await approveUse(first, 'To press the fixture button.');
  assert.ok((await mcp(first.token, 'screenshot', { window: A })).png);
  const button = await centre(first, 'Button', 'Fixture action');
  const click = await mcp(first.token, 'left_click', { coordinate: button });
  assert.ok(click.text, click.error);
  assert.match(click.text, /^Clicked at \[\d+, \d+\] in desktop-fixture\. Under the pointer now: Button "Fixture action"\./);
  await until(() => /clicked/.test(printed), 'The button did not run its click handler.');
  const popup = await controlPage();
  await until(async () => await controlShown() && /is using the mouse and keyboard in desktop-fixture/.test(await popup.locator('#rows').innerText().catch(() => '')), 'The pop-up did not name the agent.');
  assert.equal(await popup.locator('#hint').isVisible(), true, 'It says the mouse and keys pause it');
  assert.equal((await work.evaluate(() => window.cw.computer.status())).control, 'an agent');
});

test('one agent at a time: another terminal waits while the first holds the mouse and keyboard', async () => {
  await approveUse(second, 'To try while the first is busy.');
  assert.ok((await mcp(second.token, 'screenshot', { window: A })).png);
  assert.match((await mcp(second.token, 'left_click', { coordinate: [20, 20] })).error, /an agent in another Work terminal is using the mouse and keyboard/i);
  assert.match((await mcp(second.token, 'type', { text: 'no' })).error, /is using the mouse and keyboard/);
});

test('typing reaches the field in any language, keys edit it, and a screenshot can come back with it', async () => {
  await mcp(first.token, 'screenshot', { window: A });
  const note = await centre(first, 'Edit', 'Fixture note');
  assert.ok((await mcp(first.token, 'left_click', { coordinate: note })).text);
  assert.match((await mcp(first.token, 'key', { text: 'ctrl+a' })).text, /^Pressed ctrl\+a in desktop-fixture\.$/);
  const typed = await mcp(first.token, 'type', { text: 'Hello 你好, Fangxin!!', screenshot: true });
  assert.ok(typed.png, typed.error);
  assert.match(typed.caption, /^Typed 19 characters into desktop-fixture\.\nWindow \d+ \(desktop-fixture\)/);
  await until(async () => await noteValue(first) === 'Hello 你好, Fangxin!!', 'The text did not arrive.');
  assert.match((await mcp(first.token, 'key', { text: 'BackSpace BackSpace' })).text, /^Pressed BackSpace BackSpace/);
  await until(async () => await noteValue(first) === 'Hello 你好, Fangxin', 'BackSpace did not edit it.');
  const right = await mcp(first.token, 'key', { text: 'Right', duration: 0.3 });
  assert.match(right.text, /for 0\.3 s\.$/);
  assert.match((await mcp(first.token, 'key', { text: 'super+r' })).error, /The Windows key goes to Windows itself/);
  assert.match((await mcp(first.token, 'scroll', { coordinate: await centre(first, 'List', 'Fixture list'), scroll_direction: 'down', scroll_amount: 2 })).text, /^Scrolled down 2 at/);
  assert.match((await mcp(first.token, 'cursor_position')).text, /^The pointer is at \[\d+, \d+\] in the last screenshot\.$/);
});

test('a password field takes no typing from an agent', async () => {
  await mcp(first.token, 'screenshot', { window: A });
  const click = await mcp(first.token, 'left_click', { coordinate: await centre(first, 'Edit', 'Fixture password') });
  assert.match(click.text, /\(a password field\)/);
  assert.match((await mcp(first.token, 'type', { text: 'leak' })).error, /password field/);
  assert.match((await mcp(first.token, 'key', { text: 'x' })).error, /password field/);
  assert.match((await mcp(first.token, 'key', { text: 'Tab' })).text, /^Pressed Tab/, 'Keys that only move are fine');
});

test('Stop ends control and holds until the user types; then the other agent may take over', async () => {
  const popup = await controlPage();
  await until(() => controlShown(), 'The pop-up is not showing.');
  await popup.getByRole('button', { name: 'Stop' }).click();
  await until(async () => (await work.evaluate(() => window.cw.computer.status())).control === null, 'Control did not end.');
  assert.match((await mcp(first.token, 'left_click', { coordinate: [20, 20] })).error, /The user stopped you/);
  await mcp(second.token, 'screenshot', { window: A });
  const take = await mcp(second.token, 'left_click', { coordinate: await centre(second, 'Button', 'Fixture action') });
  assert.ok(take.text, take.error);
  await popup.getByRole('button', { name: 'Stop' }).click();
  await work.evaluate(id => window.cw.pty.write(id, 'go on'), first.id);
  await until(async () => /^Pressed Tab/.test((await mcp(first.token, 'key', { text: 'Tab' })).text || ''), 'Typing in the terminal did not lift the stop.');
});

test('the activity log names what was done, never what was typed', async () => {
  const log = await work.evaluate(() => window.cw.computer.log());
  const lines = log.map(e => e.text);
  assert.ok(lines.includes('Typed 19 characters into desktop-fixture.'));
  assert.ok(lines.some(t => /^Clicked at \[\d+, \d+\] in desktop-fixture/.test(t)));
  assert.ok(lines.includes('Stopped: you pressed Stop.'));
  assert.ok(lines.some(t => /^Not done: an agent in another Work terminal is using the mouse and keyboard\./i.test(t)));
  assert.ok(!JSON.stringify(log).includes('Fangxin'), 'Typed text is never kept');
  await work.evaluate(() => window.cw.computer.set(false));
});
