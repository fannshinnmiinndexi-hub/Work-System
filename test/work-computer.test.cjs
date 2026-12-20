'use strict';
// Computer use through Work, end to end, from this source tree: a Work terminal's credential, the
// native relay with --computer, the switch, the approval pop-up, and screenshots and inspect of a
// fixture window. Disposable data only (WORK_USER_DATA in .cache, MiniBrowser's test profile in
// .mini-browser/tests); the only apps ever approved are fixtures. Nothing moves the pointer: the
// pop-up's buttons are pressed through Playwright. Needs the renderer (npm run build:renderer).
// Replies list the apps open on this PC; they are checked here, never printed.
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
const { createHelper } = require('../work/electron/computer-helper.cjs');

const root = path.join(__dirname, '..');
const fixture = newRuntimeFixture('work-computer-');
const project = path.join(fixture, 'project');
const workData = path.join(fixture, 'work-data');
const profile = randomUUID();
const COVER = [0x8a, 0x8a, 0x8a];
const children = [];
let electron, work, windowId, workHwnd, A, B, first, second;

async function until(check, message, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(100);
  }
}

function ready(child, label) {
  children.push(child);
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(label + ' did not show')), 30000);
    child.stdout.on('data', data => {
      text += data;
      const match = /ready (\d+)/.exec(text);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`${label} exited (${code})`)); });
  });
}

// One work-computer call through the real relay, as an agent in the terminal with `token` makes it.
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

// A terminal in Work's window and its credential, as an agent started there would have it.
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

const popupShown = () => electron.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().some(w => w.webContents.getURL().endsWith('computer-approval.html') && w.isVisible()));
// The pop-up, once it shows the request with this reason (the window is reused between requests).
async function shown(reason) {
  const page = await until(() => electron.windows().find(p => p.url().endsWith('computer-approval.html')), 'The approval pop-up did not open.');
  await until(async () => await popupShown() && await page.locator('#reason').innerText().catch(() => '') === reason,
    'The pop-up did not show this request.');
  return page;
}

async function answer(reason, allow) {
  const page = await shown(reason);
  const button = page.getByRole('button', { name: allow ? 'Allow' : 'Deny' });
  await until(() => button.isEnabled(), 'The buttons did not come on.', 3000);
  await button.click();
}

// The colour at (x, y) of a PNG, through Electron's decoder.
const pixel = (png, x, y) => electron.evaluate(({ nativeImage }, { png, x, y }) => {
  const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
  const { width, height } = image.getSize();
  const i = (Math.round(y) * width + Math.round(x)) * 4, b = image.toBitmap();
  return { width, height, rgb: [b[i + 2], b[i + 1], b[i]] };
}, { png, x, y });
const near = (rgb, expected) => rgb.every((v, i) => Math.abs(v - expected[i]) <= 4);
// An inspect line's start; a Windows in another language adds its own name for the role.
const control = (role, name) => new RegExp(`\\[\\d+\\] ${role}(?:/[^"\\n]*)? "${name}"`);

before(async () => {
  assert.ok(fs.existsSync(path.join(root, 'work', 'dist-renderer', 'index.html')), 'Build the renderer first: npm.cmd run build:renderer');
  fs.mkdirSync(project);
  compile(path.join(fixture, 'work-mcp.exe'));
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + path.join(fixture, 'desktop-fixture.exe'), path.join(__dirname, 'fixtures', 'desktop-fixture.cs')], { stdio: 'inherit', windowsHide: true });
  fs.copyFileSync(path.join(fixture, 'desktop-fixture.exe'), path.join(fixture, 'desktop-fixture-b.exe'));
  const start = (exe, args) => spawn(path.join(fixture, exe), args, { stdio: ['ignore', 'pipe', 'ignore'] });
  A = await ready(start('desktop-fixture.exe', ['Computer fixture A', '#2368ac', '60', '60', '560', '380']), 'Fixture A');
  B = await ready(start('desktop-fixture-b.exe', ['Computer fixture B', '#c0392b', '700', '60', '420', '300']), 'Fixture B');

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: workData,
    ELECTRON_NO_ATTACH_CONSOLE: '1', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CW_DEV_SERVER_URL;
  electron = await _electron.launch({ executablePath: require('electron'), args: [root, '--mode=work', `--workspace=${project}`], cwd: root, env });
  work = await until(() => electron.windows().find(p => p.url().includes('dist-renderer/index.html')), 'Work did not open.', 30000);
  await work.waitForFunction(() => !!window.cw?.computer);
  [windowId, workHwnd] = await electron.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html'));
    return [win.id, Number(win.getNativeWindowHandle().readBigUInt64LE())];
  });
  first = await terminal();
  second = await terminal();
});

after(async () => {
  for (const child of children) try { child.kill(); } catch {}
  if (electron) {
    const host = electron.process();
    await Promise.race([electron.close(), delay(15000).then(() => host.kill())]).catch(() => host.kill());
  }
  // The MiniBrowser test profile this run made, and nothing else.
  const tests = path.join(root, '.mini-browser', 'tests');
  const dir = path.join(tests, profile);
  if (fs.existsSync(dir) && path.dirname(fs.realpathSync(dir)) === fs.realpathSync(tests)) {
    await fs.promises.rm(dir, { recursive: true, maxRetries: 8, retryDelay: 150 }).catch(error => console.error('Profile cleanup failed:', error.message));
  }
});

test('computer use starts off, and says how to turn it on', async () => {
  assert.equal((await work.evaluate(() => window.cw.computer.status())).on, false);
  assert.match((await mcp(first.token, 'list_windows')).error, /Computer use is off in Work.*Agent tools…, Computer use/);
  assert.match((await mcp('0'.repeat(64), 'list_windows')).error || '', /not running in a Work terminal/, 'An unknown credential gets nothing');
  // The browser panel's … menu, Agent tools…: its Computer use switch turns it on.
  const dialog = work.evaluate(() => window.__app.browser.agentTools());
  const tools = work.getByRole('dialog', { name: 'Agent tools' });
  await tools.getByRole('switch', { name: 'Computer use' }).click();
  await tools.locator('.at-switch.on').waitFor();
  await tools.getByRole('button', { name: 'Close' }).click();
  await dialog;
  assert.deepEqual(await work.evaluate(() => window.cw.computer.status()), { on: true, approved: [], using: [], control: null });
});

test("list_windows names apps without titles until approved, and never lists Work's own windows", async () => {
  const listed = await mcp(first.token, 'list_windows');
  assert.ok(Array.isArray(listed.apps) && Array.isArray(listed.displays), 'Apps and displays');
  const a = listed.apps.find(app => app.app === 'desktop-fixture');
  assert.ok(a, 'Fixture A is listed');
  assert.equal(a.approved, false);
  assert.ok(a.windows.some(w => w.id === A && w.title === undefined && w.display >= 1), 'No title before approval');
  assert.ok(!listed.apps.some(app => app.windows.some(w => w.id === workHwnd)), "Work's own window is not listed");
});

test('request_access asks in a pop-up that takes no focus; Allow approves for that terminal only', async () => {
  const asking = mcp(first.token, 'request_access', { apps: ['desktop-fixture'], reason: 'To read the fixture window for a test.' });
  const page = await shown('To read the fixture window for a test.');
  assert.equal(await page.locator('#title').innerText(), 'Let an agent see this app?');
  assert.match(await page.locator('#apps').innerText(), /desktop-fixture\s*·\s*desktop-fixture\.exe/);
  assert.equal(await electron.evaluate(({ BrowserWindow }) => !!BrowserWindow.getFocusedWindow()?.webContents.getURL().endsWith('computer-approval.html')), false, 'The pop-up takes no focus');
  assert.match(await page.locator('#scope').innerText(), /^Only to look/);
  await answer('To read the fixture window for a test.', true);
  assert.deepEqual(await asking, { approved: ['desktop-fixture'], level: 'look' });
  await until(async () => !(await popupShown()), 'The pop-up stayed after an answer.');
  assert.deepEqual(await mcp(first.token, 'request_access', { apps: [String(A)], reason: 'Again' }), { approved: ['desktop-fixture'], level: 'look' }, 'Already approved: no pop-up');
  const listed = await mcp(first.token, 'list_windows');
  assert.ok(listed.apps.find(app => app.app === 'desktop-fixture').windows.some(w => w.id === A && w.title === 'Computer fixture A'), 'Titles once approved');
  assert.match((await mcp(second.token, 'screenshot', { window: A })).error, /isn't approved for this terminal/);
  assert.deepEqual((await work.evaluate(() => window.cw.computer.status())).approved, ['desktop-fixture']);
});

test('Deny refuses, and asking for Work itself names it as never available', async () => {
  const asking = mcp(first.token, 'request_access', { apps: ['desktop-fixture-b', 'No such app'], reason: 'To compare two windows.' });
  const started = Date.now();
  await answer('To compare two windows.', false);
  const reply = await asking;
  assert.ok(Date.now() - started < 10000, 'Deny answers at once, not by timing out');
  assert.deepEqual(reply.refused, ['desktop-fixture-b']);
  assert.deepEqual(reply.notRunning, ['No such app']);
  assert.match(reply.note, /Don't ask again/);
  assert.match((await mcp(first.token, 'screenshot', { window: B })).error, /isn't approved/);
  const own = await mcp(first.token, 'request_access', { apps: [String(workHwnd)], reason: 'Test' });
  assert.match(own.workItself, /never available/);
  assert.match((await mcp(first.token, 'screenshot', { window: workHwnd })).error, /Work's own windows/);
});

test('a window screenshot shows the approved window; zoom and inspect use its pixels', async () => {
  const shot = await mcp(first.token, 'screenshot', { window: A });
  assert.ok(shot.png, shot.error);
  assert.match(shot.caption, /^Window \d+ \(desktop-fixture\): \d+×\d+ picture/);
  assert.match(shot.caption, /not by the user/);
  const { width, height, rgb } = await pixel(shot.png, 400, 300);
  assert.ok(Math.max(width, height) <= 1280);
  assert.ok(near(rgb, [0x23, 0x68, 0xac]), "A's own colour");
  const zoom = await mcp(first.token, 'zoom', { region: [0, 0, 100, 60] });
  assert.ok(zoom.png, zoom.error);
  assert.match(zoom.caption, /Zoom of \[0, 0, 100, 60\]/);
  const zoomed = await pixel(zoom.png, 0, 0);
  assert.ok(zoomed.width >= 200 && zoomed.width <= 1280, 'Enlarged');
  const read = await mcp(first.token, 'inspect', { window: A });
  assert.ok(read.text, read.error);
  assert.match(read.text, /Positions are pixels of the last screenshot \(this window\)/);
  assert.match(read.text, new RegExp(control('Button', 'Fixture action').source + ' @\\d+,\\d+ \\d+x\\d+'));
  assert.match(read.text, new RegExp(control('CheckBox', 'Fixture check').source + ' \\(checked'));
  assert.match(read.text, new RegExp(control('Edit', 'Fixture password').source + ' \\(password, not shown'));
  assert.doesNotMatch(read.text, /secret-value/);
  assert.match(read.text, /not by the user/);
  const ref = Number(new RegExp(control('List', 'Fixture list').source.replace('\\[\\d+\\]', '\\[(\\d+)\\]')).exec(read.text)?.[1]);
  assert.ok(Number.isInteger(ref), 'The list has a ref');
  const list = await mcp(first.token, 'inspect', { window: A, ref });
  assert.match(list.text, new RegExp('^' + control('List', 'Fixture list').source, 'm'));
  assert.match(list.text, new RegExp(control('ListItem', 'Beta').source + ' \\(selected'));
  assert.doesNotMatch(list.text, /Fixture action/, 'Only that control and what it holds');
  assert.match((await mcp(first.token, 'inspect', { window: A, styles: true })).error, /styles needs a ref/);
});

test('a display screenshot shows approved apps and covers the rest', async () => {
  const shot = await mcp(first.token, 'screenshot', {});
  assert.ok(shot.png, shot.error);
  const head = /^Display (\d+): (\d+)×(\d+) picture of (\d+)×(\d+) screen pixels(?: \(scale ([\d.]+)\))?/.exec(shot.caption);
  assert.ok(head, 'The caption gives the display and scale');
  const scale = head[6] ? Number(head[6]) : 1;
  // Fixture A at (60, 60)-(620, 440) on the main display, whose corner is (0, 0); B, refused, to its right.
  const inA = await pixel(shot.png, 330 * scale, 400 * scale);
  const inB = await pixel(shot.png, 1000 * scale, 330 * scale);
  assert.equal(head[1], '1', 'The display with the approved fixture');
  assert.ok(near(inA.rgb, [0x23, 0x68, 0xac]), 'Approved A shows');
  assert.deepEqual(inB.rgb, COVER, 'B, refused, is covered');
  assert.match((await mcp(first.token, 'screenshot', { display: 9 })).error, /No display 9/);
});

// The check box's ref in a fresh inspect of fixture A.
async function checkRef(token) {
  const read = await mcp(token, 'inspect', { window: A });
  assert.ok(read.text, read.error);
  return Number(/\[(\d+)\] CheckBox(?:\/[^"\n]*)? "Fixture check"/.exec(read.text)?.[1]);
}
const controlPage = () => until(() => electron.windows().find(p => p.url().endsWith('computer-control.html')), 'The control pop-up did not open.');
const controlShown = () => electron.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().some(w => w.webContents.getURL().endsWith('computer-control.html') && w.isVisible()));

test('act needs the app approved to use; the pop-up then names the agent and the app', async () => {
  const ref = await checkRef(first.token);
  assert.ok(Number.isInteger(ref), 'The check box has a ref');
  assert.match((await mcp(first.token, 'act', { window: A, ref, action: 'toggle' })).error, /approved only to look.*level "use"/);
  const asking = mcp(first.token, 'request_access', { apps: ['desktop-fixture', 'chrome.exe'], reason: 'To toggle a fixture control.', level: 'use' });
  const page = await shown('To toggle a fixture control.');
  assert.equal(await page.locator('#title').innerText(), 'Let an agent use this app?');
  assert.match(await page.locator('#scope').innerText(), /click, type.*Using the mouse or keyboard yourself pauses it/);
  await answer('To toggle a fixture control.', true);
  const reply = await asking;
  assert.deepEqual([reply.approved, reply.level], [['desktop-fixture'], 'use']);
  assert.match(reply.stop, /only pauses you.*15 seconds/);
  const toggled = await mcp(first.token, 'act', { window: A, ref, action: 'toggle' });
  assert.ok(toggled.text, toggled.error);
  assert.match(toggled.text, /^Toggled \[\d+\] CheckBox "Fixture check" in desktop-fixture\.\nNow: \[\d+\] CheckBox.* "Fixture check" \(unchecked/);
  assert.match(toggled.text, /not by the user/);
  const popup = await controlPage();
  await until(async () => await controlShown() && /is working in desktop-fixture/.test(await popup.locator('#rows').innerText().catch(() => '')), 'The pop-up did not name the app.');
  assert.match(await popup.locator('#rows').innerText(), /From a Work terminal in project/);
  assert.equal(await electron.evaluate(({ BrowserWindow }) => !!BrowserWindow.getFocusedWindow()?.webContents.getURL().endsWith('computer-control.html')), false, 'The pop-up takes no focus');
  const status = await work.evaluate(() => window.cw.computer.status());
  assert.deepEqual([status.approved, status.using], [['desktop-fixture'], ['desktop-fixture']]);
  assert.match((await mcp(second.token, 'act', { window: A, ref, action: 'toggle' })).error, /isn't approved for this terminal/, 'Use is per terminal too');
});

// Her ask (2026-12-13): a blue border around the screens from an agent's first action until it finishes.
const frames = () => electron.evaluate(({ BrowserWindow, screen }) => {
  const shown = BrowserWindow.getAllWindows().filter(w => /agent-frame\.html#screen$/.test(w.webContents.getURL()) && w.isVisible());
  return { displays: screen.getAllDisplays().length, shown: shown.length, focusable: shown.some(w => w.isFocusable()), top: shown.every(w => w.isAlwaysOnTop()),
    covers: screen.getAllDisplays().every(d => shown.some(w => { const b = w.getBounds(); return Math.abs(b.x - d.bounds.x) <= 1 && Math.abs(b.y - d.bounds.y) <= 1 && Math.abs(b.width - d.bounds.width) <= 2 && Math.abs(b.height - d.bounds.height) <= 2; })) };
});
// What the border says: every screen's the same. { state, label }, or null without one.
const bordersSay = () => electron.evaluate(async ({ BrowserWindow }) => {
  const all = BrowserWindow.getAllWindows().filter(w => /agent-frame\.html#screen$/.test(w.webContents.getURL()) && w.isVisible());
  const said = await Promise.all(all.map(w => w.webContents.executeJavaScript("JSON.stringify({ state: document.documentElement.dataset.state, label: document.getElementById('text').innerText })").catch(() => null)));
  const each = [...new Set(said.filter(Boolean))];
  return each.length === 1 ? JSON.parse(each[0]) : null;
});
const saying = (state, label) => until(async () => { const b = await bordersSay(); return b?.state === state && b.label === label; }, `The border does not say ${state}, "${label}".`);
test('a blue border around every screen while an agent acts; gone when it finishes, or at Stop', async () => {
  await until(async () => !(await frames()).shown, 'The border stayed after the agent went quiet.', 12000);
  const ref = await checkRef(first.token);
  await delay(700);
  assert.equal((await frames()).shown, 0, 'Looking brings no border');
  const before = await mcp(first.token, 'screenshot', {});
  assert.match((await mcp(first.token, 'act', { window: A, ref, action: 'toggle' })).text || '', /^Toggled/);
  const on = await until(async () => { const f = await frames(); return f.shown === f.displays && f; }, 'No border on every screen.');
  assert.deepEqual([on.focusable, on.top, on.covers], [false, true, true]);
  await saying('working', 'An agent is using desktop-fixture'); // the app, by its name (her ask, 2026-12-13)
  // The whole screen's picture has neither the border nor a grey cover for it: fixture A, near the
  // corner where the blue reaches, keeps its colour.
  await delay(1600);
  const during = await mcp(first.token, 'screenshot', {});
  const scale = Number(/\(scale ([\d.]+)\)/.exec(during.caption)?.[1] || 1);
  const at = [74 * scale, 420 * scale];
  const [was, is] = [await pixel(before.png, ...at), await pixel(during.png, ...at)];
  assert.ok(!near(was.rgb, COVER) && near(is.rgb, was.rgb), `The border is in the agent's picture: ${was.rgb} became ${is.rgb}`);
  // It lasts as long as the agent's terminal keeps drawing, as a working agent's does.
  const end = Date.now() + 8000;
  while (Date.now() < end) { await work.evaluate(id => window.cw.pty.write(id, ' '), first.id); await delay(400); }
  assert.equal((await frames()).shown, on.displays, 'It went while the agent worked');
  await saying('done', 'An agent is done'); // one green pulse as it goes
  await until(async () => !(await frames()).shown, 'The border stayed after the agent finished.', 12000);
  assert.equal(await controlShown(), false, 'The pop-up goes with it');
  assert.match((await mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'toggle' })).text || '', /^Toggled/);
  await until(async () => (await frames()).shown, 'No border the second time.');
  await (await controlPage()).getByRole('button', { name: 'Stop' }).click();
  await until(async () => !(await frames()).shown, 'The border stayed after Stop.', 3000);
  await work.evaluate(id => window.cw.pty.write(id, 'go on'), first.id);
});

// Her asks (2026-12-13): a ring where an agent is about to press; amber while Work asks her something for it.
test('a ring lands on the control before act presses it; the border is amber while the agent asks for an app', async () => {
  assert.match((await mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'toggle' })).text || '', /^Toggled/);
  await until(async () => (await frames()).shown, 'No border.');
  await saying('working', 'An agent is using desktop-fixture');
  const onEach = code => electron.evaluate(async ({ BrowserWindow, screen }, code) => Promise.all(BrowserWindow.getAllWindows().filter(w => /agent-frame\.html#screen$/.test(w.webContents.getURL()) && !w.leaving)
    .map(async w => ({ x: w.getBounds().x, y: w.getBounds().y, scale: screen.getDisplayMatching(w.getBounds()).scaleFactor, value: await w.webContents.executeJavaScript(code) }))), code);
  await onEach('window.rings = []; { const draw = window.ring; window.ring = r => { rings.push(r); draw(r); }; } 0');
  assert.match((await mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'toggle' })).text || '', /^Toggled/);
  const rings = (await onEach('window.rings')).flatMap(w => w.value.map(r => ({ ...r, x: (r.x + w.x) * w.scale, y: (r.y + w.y) * w.scale, width: r.width * w.scale, height: r.height * w.scale })));
  assert.equal(rings.length, 1, 'One ring, on the screen where the control is');
  assert.ok(!rings[0].round && rings[0].x > 50 && rings[0].x < 620 && rings[0].y > 80 && rings[0].y < 440, 'On the check box in fixture A: ' + JSON.stringify(rings[0]));
  // The helper finds a control under the border, as it does for a click's ring.
  const helper = createHelper(path.join(root, '.cache', 'native', 'work-desktop.exe'));
  const under = await helper.request('pointer', { op: 'click', aim: true, x: Math.round(rings[0].x + rings[0].width / 2), y: Math.round(rings[0].y + rings[0].height / 2), allow: [path.join(fixture, 'desktop-fixture.exe')], hidePids: [] }).finally(() => helper.close());
  assert.equal(under.app, 'desktop-fixture', JSON.stringify(under));
  assert.ok(under.box && under.box[2] < 400 && under.box[3] < 100, 'The control, not the border: ' + JSON.stringify(under.box));
  await mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'focus' });
  assert.equal((await onEach('window.rings')).flatMap(w => w.value).length, 1, 'None for a focus: nothing is pressed');
  const asking = mcp(first.token, 'request_access', { apps: ['desktop-fixture-b'], reason: 'To see the border wait.' });
  await shown('To see the border wait.');
  await saying('waiting', 'An agent needs your OK');
  assert.match(await (await controlPage()).locator('#rows').innerText(), /An agent is waiting for you/);
  await answer('To see the border wait.', false);
  await asking;
  await saying('working', 'An agent is using desktop-fixture');
  await until(async () => !(await frames()).shown, 'The border stayed after the agent finished.', 12000);
});

test('Stop in the pop-up stops the agent until the user types in its terminal', async () => {
  const ref = await checkRef(first.token);
  assert.match((await mcp(first.token, 'act', { window: A, ref, action: 'toggle' })).text || '', /^Toggled/);
  const popup = await controlPage();
  await until(() => controlShown(), 'The pop-up did not show.');
  await popup.getByRole('button', { name: 'Stop' }).click();
  await until(async () => !(await controlShown()), 'The pop-up stayed after Stop.');
  assert.match((await mcp(first.token, 'act', { window: A, ref, action: 'toggle' })).error, /The user stopped you/);
  assert.match((await mcp(first.token, 'left_click', { coordinate: [10, 10] })).error, /The user stopped you/);
  assert.match((await mcp(first.token, 'type', { text: 'never' })).error, /The user stopped you/);
  assert.ok((await mcp(first.token, 'screenshot', { window: A })).png, 'Looking still works');
  // What the terminal reports by itself (focus) is not typing; typing lifts the stop.
  await work.evaluate(id => window.cw.pty.write(id, '\x1b[I'), first.id);
  await delay(300);
  assert.match((await mcp(first.token, 'act', { window: A, ref, action: 'toggle' })).error, /The user stopped you/);
  await work.evaluate(id => window.cw.pty.write(id, 'go on'), first.id);
  await until(async () => /^Toggled/.test((await mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'toggle' })).text || ''),
    'Typing in the terminal did not lift the stop.');
});

test('pointer and keys refuse what is not approved to use, and keys that belong to Windows', async () => {
  const shot = await mcp(first.token, 'screenshot', {});
  assert.ok(shot.png, shot.error);
  const scale = Number(/\(scale ([\d.]+)\)/.exec(shot.caption)?.[1] || 1);
  // Fixture B, at (700, 60)-(1120, 360) on the main display, is not approved.
  const onB = [Math.round(1000 * scale), Math.round(330 * scale)];
  assert.match((await mcp(first.token, 'left_click', { coordinate: onB })).error, /That point is on desktop-fixture-b, which isn't approved for this terminal to use/);
  assert.equal((await work.evaluate(() => window.cw.computer.status())).control, null, 'A refused click leaves no one in control');
  assert.match((await mcp(first.token, 'left_click', { coordinate: [99999, 5] })).error, /outside the last screenshot/);
  assert.match((await mcp(first.token, 'key', { text: 'super+r' })).error, /The Windows key goes to Windows itself/);
  assert.match((await mcp(first.token, 'key', { text: 'alt+Tab' })).error, /Alt\+Tab goes to Windows itself/);
  assert.match((await mcp(first.token, 'key', { text: 'Launch_Rocket' })).error, /Unknown key/);
  assert.match((await mcp(first.token, 'scroll', { coordinate: onB, scroll_direction: 'sideways' })).error, /scroll_direction/);
  assert.match((await mcp(first.token, 'cursor_position')).text, /^The pointer is (at \[\d+, \d+\] in|outside) the last screenshot/);
  assert.match((await mcp(second.token, 'left_click', { coordinate: [10, 10] })).error, /Take a screenshot first/);
});

test('Agent tools: her never-shared list, and the activity of each terminal', async () => {
  assert.deepEqual((await work.evaluate(() => window.cw.computer.setSettings({ neverShare: ['desktop-fixture-b'] }))).neverShare, ['desktop-fixture-b.exe']);
  const asked = await mcp(first.token, 'request_access', { apps: ['desktop-fixture-b'], reason: 'Never shown' });
  assert.match(asked.neverShared?.[0] || '', /desktop-fixture-b \(your never-shared list\)/);
  assert.equal(await popupShown(), false, 'Never asked');
  await work.evaluate(() => window.cw.computer.setSettings({ neverShare: [] }));
  const log = await work.evaluate(() => window.cw.computer.log());
  assert.ok(log.some(e => /^Toggled \[\d+\] CheckBox "Fixture check" in desktop-fixture\.$/.test(e.text)), 'Actions are noted');
  assert.ok(log.some(e => e.text === 'Stopped: you pressed Stop.'), 'Stops are noted');
  assert.ok(log.some(e => /^Not done: That point is on desktop-fixture-b/.test(e.text)), 'Refusals are noted');
  assert.ok(log.some(e => /^Asked to use desktop-fixture, chrome\.exe; allowed: desktop-fixture\.$/.test(e.text)));
  assert.ok(log.every(e => e.folder === 'project' && Number.isInteger(e.terminal)));
  // The dialog, as the browser panel's … menu opens it.
  const dialog = work.evaluate(() => window.__app.browser.agentTools());
  // Each read from its own dialog: the one before fades out for a moment (icons.js leave).
  const box = name => work.getByRole('dialog', { name });
  await box('Agent tools').locator('.at-table').waitFor();
  assert.match(await box('Agent tools').locator('.at-table').innerText(), /Claude Code/);
  assert.equal(await box('Agent tools').getByRole('switch', { name: 'Computer use' }).getAttribute('aria-checked'), 'true');
  await box('Agent tools').getByRole('button', { name: 'Activity…' }).click();
  await box('Computer use: activity').waitFor();
  assert.match(await box('Computer use: activity').locator('.choose-detail').innerText(), /An agent · terminal \d+ in project\n\s+Toggled/);
  await box('Computer use: activity').getByRole('button', { name: 'Back' }).click();
  await box('Agent tools').waitFor();
  await box('Agent tools').getByRole('button', { name: 'Apps…' }).click();
  await box('Computer use: apps').waitFor();
  assert.match(await box('Computer use: apps').locator('.choose-detail').innerText(), /desktop-fixture \(to use\)[\s\S]*Browsers: only looked at[\s\S]*Never shared, your list: empty\./);
  await box('Computer use: apps').getByRole('button', { name: 'Back' }).click();
  await work.getByRole('dialog', { name: 'Agent tools' }).getByRole('button', { name: 'Close' }).click();
  await dialog;
});

// Her ask (2026-12-11, Work-Optimization-Plan item 2): a switch under Computer use that approves every app without
// the pop-up, browsers included (her choice). Never-shared apps stay out; the pop-up still names the agent; off
// again, what it approved ends.
test('Approve every app: no pop-up, a notice with Stop; never-shared stays out; off again, its approvals end', async () => {
  // The agent in the first terminal has finished: else the pop-up rightly names both.
  await until(async () => !(await frames()).shown, 'The border stayed after the first agent.', 12000);
  const dialog = work.evaluate(() => window.__app.browser.agentTools());
  const box = name => work.getByRole('dialog', { name });
  const all = () => box('Agent tools').getByRole('switch', { name: 'Approve every app' });
  await all().waitFor();
  assert.equal(await all().getAttribute('aria-checked'), 'false');
  await all().click();
  await box('Approve every app?').getByRole('button', { name: 'Approve every app' }).click();
  await until(async () => await all().getAttribute('aria-checked').catch(() => null) === 'true', 'The switch did not come on.');
  assert.deepEqual(await work.evaluate(() => window.cw.computer.settings().then(s => [s.approveAll, s.browserUse])), [true, false]);
  await box('Agent tools').getByRole('button', { name: 'Apps…' }).click();
  assert.match(await box('Computer use: apps').locator('.choose-detail').innerText(), /Browsers: used without asking/);
  await box('Computer use: apps').getByRole('button', { name: 'Back' }).click();
  await box('Agent tools').getByRole('button', { name: 'Close' }).click();
  await dialog;

  const reply = await mcp(second.token, 'request_access', { apps: ['desktop-fixture-b'], reason: 'Never shown', level: 'use' });
  assert.deepEqual([reply.approved, reply.level], [['desktop-fixture-b'], 'use']);
  assert.match(reply.note, /^Approved without asking/);
  assert.equal(await popupShown(), false, 'No approval pop-up');
  const popup = await controlPage();
  await until(async () => await controlShown() && /may now use desktop-fixture-b/.test(await popup.locator('#rows').innerText().catch(() => '')),
    'The pop-up did not say which agent may now use what.');
  assert.equal(await popup.getByRole('button', { name: 'Stop' }).count(), 1);
  assert.ok((await mcp(second.token, 'screenshot', { window: B })).png, 'B is approved');
  await work.evaluate(() => window.cw.computer.setSettings({ neverShare: ['desktop-fixture'] }));
  const refused = await mcp(second.token, 'request_access', { apps: ['desktop-fixture'], reason: 'Never shown' });
  assert.match(refused.neverShared?.[0] || '', /desktop-fixture \(your never-shared list\)/);
  assert.equal(refused.approved.length, 0);
  await work.evaluate(() => window.cw.computer.setSettings({ neverShare: [] }));

  await work.evaluate(() => window.cw.computer.setSettings({ approveAll: false }));
  assert.match((await mcp(second.token, 'screenshot', { window: B })).error, /isn't approved for this terminal/, 'Off again: its approvals end');
});

// Her ask (2026-12-13): a "not now" list, such as Cubase: while one is in front, agents ask before they use the computer.
test('the "not now" list: while its app is in front, an agent asks once for each reply; looking never asks', async () => {
  const helper = createHelper(path.join(root, '.cache', 'native', 'work-desktop.exe'));
  const exe = name => path.join(fixture, name + '.exe');
  // Brought forward as a press would, nothing sent.
  const bring = async (hwnd, name, at) => {
    await until(async () => {
      await helper.request('pointer', { op: 'move', aim: true, bring: hwnd, x: at[0], y: at[1], allow: [exe(name)], hidePids: [] }).catch(() => {});
      return path.basename((await helper.request('front')).exe || '') === name + '.exe';
    }, name + ' did not come to the front.');
  };
  const toggle = async () => mcp(first.token, 'act', { window: A, ref: await checkRef(first.token), action: 'toggle' });
  const asked = async () => {
    const page = await until(() => electron.windows().find(p => p.url().endsWith('computer-approval.html')), 'The pop-up did not open.');
    await until(async () => await popupShown() && await page.locator('#title').innerText().catch(() => '') === 'Let an agent use the computer now?', 'It did not ask.');
    return page;
  };
  const press = async name => { const button = (await asked()).getByRole('button', { name, exact: true }); await until(() => button.isEnabled(), 'The buttons did not come on.', 3000); await button.click(); };
  try {
    // The never-shared list in the test before ended this approval.
    const again = mcp(first.token, 'request_access', { apps: ['desktop-fixture'], reason: 'To use A again.', level: 'use' });
    await answer('To use A again.', true);
    assert.deepEqual((await again).approved, ['desktop-fixture']);
    assert.deepEqual((await work.evaluate(() => window.cw.computer.setSettings({ notNow: ['desktop-fixture-b'] }))).notNow, ['desktop-fixture-b.exe']);
    await bring(B, 'desktop-fixture-b', [800, 200]);
    assert.ok((await mcp(first.token, 'screenshot', { window: A })).png, 'Looking does not ask');
    let acting = toggle();
    const page = await asked();
    assert.match(await page.locator('#front').innerText(), /^desktop-fixture-b is in front, and it’s on your “not now” list\.$/);
    assert.equal(await page.locator('#why').isVisible(), false);
    assert.equal((await frames()).shown, 0, 'No border before she says yes');
    await press('Not now');
    assert.match((await acting).error, /The user is in desktop-fixture-b, and said "not now"/);
    assert.match((await toggle()).error, /said "not now"/, 'Not asked again while that app is in front');
    assert.equal(await popupShown(), false);
    // She types in the agent's terminal: it may ask again, and a yes holds for the whole reply.
    await work.evaluate(id => window.cw.pty.write(id, 'go on'), first.id);
    acting = toggle();
    await press('Go ahead');
    assert.match((await acting).text || '', /^Toggled/);
    await bring(B, 'desktop-fixture-b', [800, 200]);
    assert.match((await toggle()).text || '', /^Toggled/, 'Asked once for a reply');
    await until(async () => !(await frames()).shown, 'The border stayed after the agent finished.', 12000);
    await bring(B, 'desktop-fixture-b', [800, 200]);
    acting = toggle();
    await press('Not now');
    assert.match((await acting).error, /said "not now"/, 'The next reply asks again');
    // Another app in front: no question.
    await bring(A, 'desktop-fixture', [300, 400]);
    assert.match((await toggle()).text || '', /^Toggled/);
    assert.equal(await popupShown(), false);
    // Asking to use an app meanwhile says so in the same pop-up, and its yes is a yes to now.
    await until(async () => !(await frames()).shown, 'The border stayed after the agent finished.', 12000);
    await work.evaluate(() => window.cw.computer.setSettings({ notNow: ['desktop-fixture'] }));
    const wanting = mcp(first.token, 'request_access', { apps: ['desktop-fixture-b'], reason: 'To use B now.', level: 'use' });
    const both = await shown('To use B now.');
    assert.equal(await both.locator('#title').innerText(), 'Let an agent use this app?');
    assert.match(await both.locator('#front').innerText(), /^desktop-fixture is in front/);
    await answer('To use B now.', true);
    assert.deepEqual((await wanting).approved, ['desktop-fixture-b']);
    assert.match((await toggle()).text || '', /^Toggled/, 'Not asked a second time');
    // In Agent tools: the list, an app taken off, one typed in.
    const dialog = work.evaluate(() => window.__app.browser.agentTools());
    const tools = work.getByRole('dialog', { name: 'Agent tools' });
    await tools.locator('.at-chip', { hasText: 'desktop-fixture' }).getByRole('button').click();
    await until(async () => !(await work.evaluate(() => window.cw.computer.settings())).notNow.length, 'It stayed on the list.');
    await tools.getByRole('button', { name: 'Add an app…' }).click();
    await work.getByRole('dialog', { name: 'Not now' }).getByRole('button', { name: 'desktop-fixture-b', exact: true }).click();
    await tools.locator('.at-chip', { hasText: 'desktop-fixture-b' }).waitFor();
    assert.deepEqual((await work.evaluate(() => window.cw.computer.settings())).notNow, ['desktop-fixture-b.exe']);
    await tools.getByRole('button', { name: 'Close' }).click();
    await dialog;
  } finally {
    helper.close();
    await work.evaluate(() => window.cw.computer.setSettings({ notNow: [] }));
  }
});

test('approvals end with their terminal, and turning off ends them all', async () => {
  await work.evaluate(id => window.cw.pty.kill(id), first.id);
  await until(async () => /not running in a Work terminal/.test((await mcp(first.token, 'list_windows')).error || ''), 'A closed terminal kept its credential.');
  const asking = mcp(second.token, 'request_access', { apps: ['desktop-fixture'], reason: 'For the second terminal.' });
  await shown('For the second terminal.');
  assert.deepEqual(await work.evaluate(() => window.cw.computer.set(false)), { on: false, approved: [], using: [], control: null });
  const reply = await asking;
  assert.deepEqual(reply.refused, ['desktop-fixture'], 'Turning off answers a pending question with no');
  await until(async () => !(await popupShown()), 'The pop-up stayed after turning off.');
  assert.match((await mcp(second.token, 'screenshot', { window: A })).error, /Computer use is off/);
});
