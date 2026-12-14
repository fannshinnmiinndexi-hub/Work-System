'use strict';
// Agent browser tools with the panel never opened, open and closed. Work must not
// reveal itself or take focus, even on capture failure. Uses both client paths.
// Disposable data only (WORK_USER_DATA in .cache), on the inspectable test copy.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

async function until(check, message, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(message);
    await delay(100);
  }
}

const PAGES = {
  '/form': `<title>Form</title><style>html{background:#2368ac}</style>
    <form action="/result" onkeydown="if (event.key === 'Enter') this.elements.enter.value = event.isTrusted">
      <input name="q" aria-label="Search"><input name="enter" type="hidden">
    </form>
    <button id="record-click" onclick="document.querySelector('#click-result').textContent = (++this.clicks) + ' trusted click: ' + event.isTrusted" onmousedown="this.clicks ??= 0">Record click</button>
    <span id="click-result"></span>
    <a href="/second" target="_blank">Elsewhere</a>
    <aside id="form-pane" style="width:168px;height:120px;overflow:auto;background:#238b67"><div style="height:360px"></div></aside>
    <script>console.error('boom from the page'); fetch('/missing'); setTimeout(() => document.body.append(Object.assign(document.createElement('p'), { textContent: 'Arrived late' })), 1200);</script>`,
  '/second': '<title>Second</title><p>Second page</p>',
  // A sign-in "jump" page that sends itself on after its load (QQ Mail's login_jump.html).
  '/jump': '<title>Jumping</title><p>One moment</p><script>setTimeout(() => location.replace("/who"), 600)</script>',
  // Human checks: a whole-page challenge, a reCAPTCHA checkbox; an invisible badge is no check.
  '/challenge': '<title>Just a moment...</title><div id="challenge-stage">Verifying you are human.</div>',
  '/captcha': '<title>Demo</title><form><iframe title="reCAPTCHA" src="/recaptcha/api2/anchor?k=demo" style="width:304px;height:78px"></iframe></form>',
  '/badge': '<title>Shop</title><p>Welcome</p><div class="grecaptcha-badge" style="width:256px;height:60px"><iframe title="reCAPTCHA" src="/recaptcha/api2/anchor?k=demo&size=invisible" style="width:256px;height:60px"></iframe></div>',
  // A toolbar shown only under the mouse, and recipient chips that show only a name.
  '/compose': `<title>Compose</title><style>#bar { opacity: 0 } #bar:hover { opacity: 1 } .chip { cursor: pointer }</style>
    <div id="to"><span class="chip" title="someone@example.com">someone</span> <span title="other@example.com">other</span></div>
    <div id="bar"><button id="preview" onclick="document.querySelector('#shown').textContent = 'Previewed: ' + event.isTrusted">Preview</button></div>
    <p id="shown"></p>`,
  // A message being written (QQ Mail's compose): chips that show only a name, with the address in an
  // attribute, in the framework's data (here a stand-in for Vue's __vueParentComponent), or nowhere;
  // Cc and Bcc are buttons in the To row. The sender's own address is in the page and must not count.
  '/write': `<title>Write</title><style>.ch { margin-right: 6px }</style>
    <p>From: Me &lt;me@example.com&gt;</p>
    <div class="to-row"><span class="label">To</span><div class="box">
      <span class="ch" data-addr="ann@example.com">Ann</span>
      <span class="ch" id="vue-chip"><span>Bob</span></span>
      <span class="ch">Carol</span>
      <input aria-label="Add recipient" value="dan@example.com;"></div>
      <span role="button">Cc</span><span role="button">Bcc</span></div>
    <input aria-label="Subject">
    <script>
      Object.defineProperty(document.getElementById('vue-chip'), '__vueParentComponent',
        { value: { props: { item: { name: 'Bob', address: 'bob@example.com', from: 'me@example.com' } } }, enumerable: false });
    </script>`,
  // The same once Subject has the focus: QQ Mail takes the To box away, so the nearest box is
  // Subject's, in the form that holds the toolbar too. Cc is a row of its own here.
  '/written': `<title>Written</title>
    <div class="form"><div class="row"><span>To</span><div><span data-addr="ann@example.com">Ann</span></div>
      <span role="button">Bcc</span></div>
    <div class="row"><span>Cc</span><div><span>Carol</span></div></div>
    <div class="row"><span>Subject</span><input aria-label="Subject"></div>
    <div class="tools"><div>AI Polish</div><div>Image</div><div>Font Size</div></div></div>`,
  // A mail list whose checkboxes are drawn with divs (QQ Mail's).
  '/mails': `<title>Mails</title><style>.ui-checkbox { display:inline-block; width:16px; height:16px; border:1px solid #888; cursor:pointer }</style>
    <div class="row"><div class="ui-checkbox"><div class="ui-checkbox-inner"></div></div> <span>First mail</span></div>
    <div class="row"><div class="ui-checkbox"><div class="ui-checkbox-inner ui-checkbox-checked"></div></div> <span>Second mail</span></div>`,
  // A button that builds its file first, then downloads it (GitHub's "Download raw file").
  '/raw': `<title>Raw</title><button onclick="setTimeout(() => { const a = document.createElement('a');
    a.href = window.URL.createObjectURL(new Blob(['Hello World!'])); a.download = 'raw.txt'; a.click(); }, 900)">Download raw file</button>`,
  '/embedded': `<title>Embedded controls</title>
    <iframe id="lesson" src="/frame-control" style="width:330px;height:135px"></iframe>
    <div id="card"></div><p id="shadow-result"></p>
    <script>
      const shadow = card.attachShadow({mode:'open'});
      shadow.innerHTML = '<button id="shadow-button">Shadow action</button><input aria-label="Shadow note"><p>Dear reader, this is the message body.</p><div style="display:contents"><p>Its second part.</p></div><p style="display:none">Hidden shadow words</p><style>.x{}</style>';
      shadow.getElementById('shadow-button').onclick = e => shadowResult(e.isTrusted);
      function shadowResult(trusted) { document.querySelector('#shadow-result').textContent = 'Trusted shadow: ' + trusted; }
    </script>`,
  '/frame-control': `<button onclick="document.querySelector('#frame-result').textContent='Trusted frame: '+event.isTrusted">Frame action</button>
    <input aria-label="Frame note"><p id="frame-result"></p>`,
  '/panes': `<title>Two panes</title>
    <style>aside, main { height:160px; overflow:auto } aside { width:140px } main { width:320px }
    .wide { width:1000px; height:670px } li { cursor:pointer }</style>
    <aside aria-label="Sidebar"><ul tabindex="0" onclick="document.querySelector('#picked').textContent = event.target.innerText">
      <li>讨论</li><li>作业</li><li>通知</li></ul><div style="height:440px"></div></aside>
    <main aria-label="Answer pane"><div class="wide">
      <span id="progress">0/0</span><span id="picked">None</span>
      <button aria-label="True" aria-pressed="false">✓</button>
      <button aria-labelledby="false-label" disabled>✗</button><span id="false-label">False</span>
      <button>Continue A</button><button>Continue B</button>
      <input type="radio" id="a" name="answer" checked><label for="a">Choice A</label>
      <select aria-label="Filter"><option>All</option><option disabled>Archived</option></select>
      <button id="submit" onclick="setTimeout(() => document.querySelector('#progress').textContent='1/1 submitted', 1350)">Submit</button>
    </div></main>
    <script>setTimeout(() => document.querySelector('#progress').textContent='0/1 ready', 1200);</script>`,
  '/audit': '<title>Browser audit</title><label for="note">Note</label><input id="note"><input id="secret" type="password" value="hunter2" aria-label="Password"><select id="kind"><option>Alpha</option><option>Beta</option></select>' +
    '<input aria-label="Duplicate" class="dupe" id="dupe-a"><input aria-label="Duplicate" class="dupe" id="dupe-b">' +
    '<div id="draft" contenteditable="true">Draft</div><button id="safe">Record mouse input</button><button id="disabled" disabled>Unavailable</button>' +
    '<div style="position:relative;height:50px"><button id="covered" style="position:absolute;left:0;top:0">Behind a panel</button>' +
    '<div style="position:absolute;inset:0;background:white">A panel covers the button</div></div><p id="result">Waiting</p><p>' +
    'audit filler '.repeat(3300) + 'End of audit text</p><script>' +
    'const note=document.querySelector("#note"), result=document.querySelector("#result");' +
    'note.addEventListener("input",()=>result.textContent="Input: "+note.value);' +
    'document.querySelector("#safe").onclick=e=>result.textContent="Trusted input: "+e.isTrusted;' +
    '</script>',
};

async function run() {
  const root = path.resolve(__dirname, '..');
  const fixture = newRuntimeFixture('suite-agent-tools-');
  const directory = copyTestRuntime(path.join(fixture, 'app'));
  const project = path.join(fixture, 'project');
  fs.mkdirSync(project);
  const workData = path.join(fixture, 'work-data');
  const env = { ...process.env, WORK_USER_DATA: workData, ELECTRON_NO_ATTACH_CONSOLE: '1', MINI_BROWSER_TEST: '0', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  delete env.ELECTRON_RUN_AS_NODE;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/result') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<title>Result</title><p>You searched ' + url.searchParams.get('q') + '</p><p>Trusted Enter: ' + url.searchParams.get('enter') + '</p>');
    }
    // Sign-in pages (a password, a two-step code) and a file to download.
    if (url.pathname === '/login') { res.setHeader('Content-Type', 'text/html'); return res.end('<title>Sign in</title><form><input name="user"><input type="password" name="pw"></form>'); }
    if (url.pathname === '/two-step') { res.setHeader('Content-Type', 'text/html'); return res.end('<title>Check</title><p>Enter the code</p><input autocomplete="one-time-code" inputmode="numeric">'); }
    if (url.pathname === '/get') { res.setHeader('Content-Type', 'text/html'); return res.end('<title>Get</title><a href="/report.txt">Get the report</a>'); }
    if (url.pathname === '/report.txt') { res.setHeader('Content-Type', 'text/plain'); res.setHeader('Content-Disposition', 'attachment; filename="report.txt"'); return res.end('quarterly numbers'); }
    // Who the browser is signed in as: the cookie it sent.
    if (url.pathname === '/who') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<title>Who</title><p>Cookie: ' + (req.headers.cookie || 'none') + '</p>');
    }
    if (!PAGES[url.pathname]) { res.writeHead(404); return res.end('no'); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(PAGES[url.pathname]);
  }).listen(0, '127.0.0.1');
  let electron;
  try {
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    electron = await _electron.launch({ executablePath: path.join(directory, 'Work.exe'), args: [project], cwd: directory, env });
    // Downloads go into a folder of this run, never the real Downloads.
    const downloadsDir = path.join(fixture, 'downloads');
    fs.mkdirSync(downloadsDir);
    await electron.evaluate(({ app }, dir) => app.setPath('downloads', dir), downloadsDir);
    const work = await until(() => electron.windows().find(p => p.url().includes('dist-renderer/index.html')), 'Work did not open.');
    await work.waitForFunction(() => !!window.__app?.browser);
    assert.equal(await work.evaluate(() => !!window.__app.api.getPanel('browser')), false, 'The browser panel starts closed');
    const windowId = await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dist-renderer/index.html')).id);
    const tokenFile = path.join(fixture, 'terminal-token.txt');
    await work.evaluate(async ({ cwd, command }) => {
      const { id } = await window.cw.pty.spawn({ cwd, cols: 120, rows: 24 });
      window.cw.pty.write(id, command);
    }, { cwd: project, command: "[IO.File]::WriteAllText('" + tokenFile.replaceAll("'", "''") + "', $env:WORKSPACE_BROWSER_TOKEN)\r" });
    const token = await until(() => {
      try { const value = fs.readFileSync(tokenFile, 'utf8'); return /^[0-9a-f]{64}$/.test(value) && value; } catch { return false; }
    }, 'No terminal credential.');
    const state = () => electron.evaluate(({ BrowserWindow }, id) => { const w = BrowserWindow.fromId(id); return { minimized: w.isMinimized(), visible: w.isVisible(), focused: w.isFocused() }; }, windowId);
    await electron.evaluate(({ BrowserWindow }, id) => {
      globalThis.__reveal = [];
      const win = BrowserWindow.fromId(id);
      for (const event of ['show', 'restore', 'focus']) win.on(event, () => globalThis.__reveal.push(event));
      for (const method of ['show', 'showInactive', 'restore', 'moveTop', 'focus']) {
        const original = win[method].bind(win);
        win[method] = (...args) => { globalThis.__reveal.push(method + '()'); return original(...args); };
      }
    }, windowId);
    const panelOpen = () => work.evaluate(() => !!window.__app.api.getPanel('browser'));
    const silent = async open => {
      assert.equal(await panelOpen(), open, 'Only explicit actions change panel visibility');
      assert.deepEqual(await electron.evaluate(() => globalThis.__reveal), [], 'No reveal, restore or focus');
    };

    const connector = path.join(root, 'work', 'scripts', 'browser-connector.cjs');
    const tool = (...args) => new Promise(resolve => execFile(process.execPath, [connector, ...args], {
      env: { ...process.env, WORK_USER_DATA: workData, WORKSPACE_BROWSER_TOKEN: token, WORKSPACE_WINDOW_ID: String(windowId) }, timeout: 90000 },
    (_error, stdout) => { try { resolve(JSON.parse(stdout)); } catch { resolve({ error: 'Not JSON: ' + stdout }); } }));
    const ok = async (...args) => { const r = await tool(...args); assert.ok(r.result !== undefined, args.join(' ') + ': ' + JSON.stringify(r)); return r.result; };
    const mcp = (name, args = {}) => new Promise((resolve, reject) => {
      const relay = execFile(path.join(directory, 'work-mcp.exe'), [], {
        env: { ...env, WORKSPACE_BROWSER_TOKEN: token, WORKSPACE_WINDOW_ID: String(windowId) }, timeout: 30000, maxBuffer: 8 * 1024 * 1024,
      }, (error, stdout) => {
        if (error) { reject(error); return; }
        try {
          const reply = JSON.parse(stdout).result;
          if (reply.content[0].type === 'image') { resolve(reply.content[0]); return; }
          const body = reply.content[0].text;
          resolve(reply.isError ? { error: body } : JSON.parse(body));
        } catch (e) { reject(e); }
      });
      relay.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    });

    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).minimize(), windowId);
    await until(async () => (await state()).minimized, 'Work did not minimize.');

    // Start minimized with a panel that has never been opened.
    assert.deepEqual((await ok('tabs')).tabs, []);
    let r = await ok('navigate', base + '/form');
    assert.equal(r.title, 'Form', JSON.stringify(r));
    await silent(false);
    // Type into the field, then Enter submits the form.
    r = await ok('type', 'hello', 'input[name=q]');
    assert.equal(r.into?.includes('Search'), true, JSON.stringify(r));
    r = await ok('press', 'Enter');
    assert.equal(r.title, 'Result', JSON.stringify(r));
    assert.match(r.url, /\/result\?q=hello&enter=true$/);
    r = await ok('wait', 'text=You searched hello', '5');
    assert.equal(r.found, true);
    r = await ok('wait', '#never-there', '1');
    assert.equal(r.found, false);
    // Back on the form: text that arrives later, the console and a failed request.
    await ok('navigate', 'back');
    r = await ok('wait', 'text=Arrived late', '10');
    assert.equal(r.found, true, JSON.stringify(r));
    r = await ok('console', 'errors');
    assert.match(r.source, /not by the user/);
    assert.ok(r.entries.some(e => e.kind === 'console' && /boom from the page/.test(e.text)), JSON.stringify(r));
    assert.ok(r.entries.some(e => e.kind === 'http error' && /404/.test(e.text) && /\/missing$/.test(e.url)), JSON.stringify(r));
    // Unknown keys and password fields are refused.
    assert.match((await tool('press', 'Hyper+Q')).error || '', /Unknown modifier/);

    // A link to a new window opens a tab, and the tools go on in it.
    r = await mcp('browser_click', { selector: '#record-click', expect: { selector: '#click-result', text: '1 trusted click: true', timeout: 1 } });
    assert.equal(r.confirmation?.found, true, JSON.stringify(r));
    r = await ok('click', 'text=Elsewhere');
    assert.equal(r.openedNewTab, true, JSON.stringify(r));
    assert.equal(r.nowIn.title, 'Second');
    r = await ok('inspect');
    assert.equal(r.title, 'Second');
    r = await ok('tabs');
    assert.deepEqual(r.tabs.map(t => [t.title, t.active]), [['Form', false], ['Second', true]]);
    r = await ok('tabs', 'select', '0');
    assert.equal(r.title, 'Form');
    r = await ok('tabs', 'new', base + '/second');
    assert.equal(r.tabs.length, 3);
    assert.equal(r.title, 'Second');
    r = await ok('tabs', 'close', '2');
    assert.equal(r.tabs.length, 2);
    assert.match((await tool('tabs', 'select', '9')).error || '', /No tab 9/);

    // Check painted pixels, not just whether Electron returned a nonempty bitmap.
    const shot = async (name, expected = [0xac, 0x68, 0x23, 255]) => {
      const file = path.join(fixture, name + '.png');
      await ok('screenshot', file);
      const png = fs.readFileSync(file);
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      assert.ok(png.readUInt32BE(16) > 100 && png.readUInt32BE(20) > 100, name + ': picture too small');
      const pixel = await electron.evaluate(({ nativeImage }, file) =>
        [...nativeImage.createFromPath(file).toBitmap().subarray(0, 4)], file);
      assert.deepEqual(pixel, expected, name + ': the screenshot shows the current page');
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    const paneShot = async (name, viewport) => {
      const reply = await mcp('browser_screenshot', { paneSelector: '#form-pane' });
      assert.equal(reply.mimeType, 'image/png', JSON.stringify(reply).slice(0, 200));
      const { width, height, pixel } = await electron.evaluate(({ nativeImage }, png) => {
        const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
        const { width, height } = image.getSize();
        const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
        return { width, height, pixel: [...image.toBitmap().subarray(offset, offset + 4)] };
      }, reply.data);
      assert.ok(width > 100 && height > 50 && width < viewport[0] && height < viewport[1], name + ': cropped to the pane');
      assert.deepEqual(pixel, [0x67, 0x8b, 0x23, 255], name + ': pane pixels');
    };
    await ok('tabs', 'select', '0');
    await ok('fill', 'input[name=q]', 'draft across panel');
    const activeId = () => work.evaluate(() => window.__app.browser.active.id);
    const formId = await activeId();
    await paneShot('closed-minimized', await shot('closed-minimized'));
    assert.equal((await state()).minimized, true);
    assert.equal((await ok('open-panel')).opened, true);
    assert.equal((await ok('open-panel')).opened, true);
    await silent(true);
    await electron.evaluate(({ BrowserWindow }, id) => {
      const win = BrowserWindow.fromId(id);
      win.restore();
      win.hide();
    }, windowId);
    await until(async () => {
      const { visible, minimized, focused } = await state();
      return !visible && !minimized && !focused;
    }, 'Work did not become fully hidden.');
    await electron.evaluate(() => { globalThis.__reveal.length = 0; });
    const openSize = await shot('open-hidden');
    await work.evaluate(() => window.__app.closePanel('browser'));
    await electron.evaluate(({ webContents }, id) =>
      webContents.fromId(id).executeJavaScript('document.documentElement.style.background = "#a33e57"'), formId);
    const closedSize = await shot('closed-hidden', [0x57, 0x3e, 0xa3, 255]);
    assert.deepEqual(closedSize, openSize,
      'Closing the panel retains its viewport and new frames still paint');
    await paneShot('closed-hidden', closedSize);
    await silent(false);
    assert.equal((await mcp('browser_open_panel')).opened, true);
    await silent(true);
    assert.equal(await activeId(), formId);
    assert.match((await ok('inspect')).elements.join('\n'), /draft across panel/);
    await work.evaluate(() => window.__app.closePanel('browser'));

    // Her ask (2026-12-10): the agent shows her a file in Files and uses Work's terminal where she sees it.
    fs.writeFileSync(path.join(project, 'shown.md'), '# Shown\none\ntwo\n');
    const shown = await mcp('work_open_file', { path: 'shown.md', line: 2 });
    assert.deepEqual([shown.kind, shown.line, path.basename(shown.opened)], ['file', 2, 'shown.md']);
    assert.equal(await work.evaluate(() => window.__app.files.active?.name), 'shown.md');
    assert.match((await mcp('work_open_file', { path: 'nope.md' })).error, /Nothing at/);
    const ran = await mcp('work_terminal', { action: 'run', command: 'Write-Output ("agent-" + (6*7))', wait: 20 });
    assert.match(ran.output, /agent-42/, JSON.stringify(ran));
    assert.equal(await work.evaluate(() => !!window.__app.api.getPanel('terminal')), true, 'The terminal panel did not show.');
    const listed = await mcp('work_terminal', { action: 'list' });
    assert.equal(listed.tabs.length, 1);
    assert.match((await mcp('work_terminal', { action: 'read', lines: 5 })).output, /agent-42/);
    assert.match((await mcp('work_terminal', { action: 'run', command: 'a\nb' })).error, /one line/);
    await mcp('work_terminal', { action: 'close' });
    assert.deepEqual((await mcp('work_terminal', { action: 'list' })).tabs, []);
    await work.evaluate(() => { window.__app.closePanel('terminal'); window.__app.closePanel('files'); });

    // A new tab created while Work is hidden has never had a desktop paint.
    await mcp('browser_tabs', { action: 'new', url: base + '/form' });
    await paneShot('new-while-hidden', await shot('new-while-hidden'));
    r = await mcp('browser_click', { selector: '#record-click', expect: { selector: '#click-result', text: '1 trusted click: true', timeout: 1 } });
    assert.equal(r.confirmation?.found, true, JSON.stringify(r));
    r = await mcp('browser_click', { text: 'Elsewhere', expect: { text: 'Second page', timeout: 2 } });
    assert.equal(r.openedNewTab, true, JSON.stringify(r));
    assert.equal(r.confirmation.found, true);
    await ok('tabs', 'close', '3');
    await mcp('browser_press', { text: 'hidden', label: 'Search' });
    r = await mcp('browser_press', { key: 'Enter' });
    assert.match(r.url, /\/result\?q=hidden&enter=true$/);
    await ok('tabs', 'close', '2');
    await ok('tabs', 'select', '0');
    assert.deepEqual(await state(), { visible: false, minimized: false, focused: false });
    await silent(false);

    // A stalled native capture must return an error and give the view back.
    const windowCount = () => electron.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length);
    const beforeCapture = await windowCount();
    await electron.evaluate(({ webContents }, id) => {
      webContents.fromId(id).capturePage = () => new Promise(() => {});
    }, formId);
    const start = Date.now();
    assert.match((await mcp('browser_screenshot')).error, /did not produce a screenshot/);
    assert.ok(Date.now() - start < 10000, 'Screenshot timeout stays below the relay timeout.');
    assert.equal(await windowCount(), beforeCapture);
    await silent(false);
    await electron.evaluate(({ webContents }, id) => { delete webContents.fromId(id).capturePage; }, formId);
    await shot('after-capture-timeout', [0x57, 0x3e, 0xa3, 255]);

    // Successfully start a server while hidden. Its page opens, but its panel does not.
    const reserved = http.createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    const port = reserved.address().port;
    await new Promise(resolve => reserved.close(resolve));
    const devUrl = `http://127.0.0.1:${port}`;
    fs.mkdirSync(path.join(project, '.work'));
    fs.writeFileSync(path.join(project, 'dev.cjs'), `require('node:http').createServer((q,s) => {
      s.setHeader('Content-Type', 'text/html'); s.end('<title>Fixture dev server</title>');
    }).listen(${port}, '127.0.0.1');`);
    fs.writeFileSync(path.join(project, '.work', 'launch.json'), JSON.stringify({ configurations: [
      { name: 'fixture', runtimeExecutable: process.execPath, runtimeArgs: ['dev.cjs'], port, url: devUrl },
    ] }));
    assert.equal((await ok('servers')).servers[0].state, 'stopped');
    assert.equal((await ok('start-server', 'fixture')).url, devUrl);
    assert.equal((await ok('inspect')).title, 'Fixture dev server');
    assert.equal((await ok('servers')).servers[0].state, 'running');

    // Same-origin and shadow controls send trusted input even with the panel closed.
    await ok('navigate', base + '/embedded');
    const embedded = await ok('inspect');
    assert.match(embedded.elements.join('\n'), /Frame action.*in frame iframe#lesson/);
    assert.match(embedded.elements.join('\n'), /Shadow action.*in shadow div#card/);
    // Text in a shadow root (an opened QQ Mail message) or a same-origin frame is read and waited for; hidden text isn't.
    assert.match(embedded.text, /Dear reader, this is the message body\.\s+Its second part\./);
    assert.match(embedded.text, /Frame action/);
    assert.doesNotMatch(embedded.text, /Hidden shadow words|\.x\{\}/);
    assert.equal((await ok('wait', 'text=this is the message body', '1')).found, true);
    assert.equal((await mcp('browser_wait', { selector: '#card', text: 'second part', timeout: 1 })).found, true);
    assert.equal((await ok('wait', 'text=Hidden shadow words', '1')).found, false);
    assert.equal((await ok('click', 'text=Frame action')).how, 'mouse');
    assert.equal((await ok('wait', '#frame-result', '1')).found, true);
    assert.equal((await mcp('browser_wait', { selector: '#frame-result', text: 'Trusted frame: true', timeout: 1 })).found, true);
    assert.equal((await ok('click', 'text=Shadow action')).how, 'mouse');
    assert.equal((await ok('wait', 'text=Trusted shadow: true', '1')).found, true);
    assert.match((await ok('fill', 'text=Frame note', 'frame draft')).filled, /frame draft/);
    assert.match((await ok('type', 'shadow draft', 'text=Shadow note')).into, /Shadow note/);
    assert.match((await ok('inspect')).elements.join('\n'), /shadow draft/);
    const beforeKey = electron.windows().length;
    await ok('press', 'F12');
    assert.equal(electron.windows().length, beforeKey, 'Browser input does not open Work developer tools.');
    await silent(false);

    // MiniBrowser's profiles: a page opened with one has its sign-ins (a cookie here) and Work's own
    // tabs don't. Nothing shows: not the panel, not Work, not a MiniBrowser window.
    await electron.evaluate(({ session }, url) => session.fromPartition('persist:pages').cookies.set({ url, name: 'who', value: 'default-profile' }), base);
    const miniWindows = () => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .filter(w => w.webContents.getURL() === 'mini://app/index.html').map(w => w.isVisible()));
    const whoPages = () => electron.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('/who')).length);
    // The profile's bookmarks, there before its first window opens (MiniBrowser reads them then).
    const miniData = await electron.evaluate(({ app }) => app.getPath('userData'));
    fs.writeFileSync(path.join(miniData, 'bookmarks.json'), JSON.stringify([{ url: base + '/who', title: 'Who am I' }, { url: 'https://example.com/docs', title: 'Team docs' }]));
    const profileList = await mcp('browser_profiles');
    assert.deepEqual(profileList.profiles.map(p => [p.name, p.active]), [['Default', true]], JSON.stringify(profileList));
    r = await mcp('browser_profiles', { action: 'open', url: base + '/who' });
    assert.equal(r.title, 'Who', JSON.stringify(r));
    assert.equal(r.profile.name, 'Default');
    assert.match((await mcp('browser_inspect')).text, /Cookie: who=default-profile/);
    assert.equal((await ok('tabs')).tabs.find(t => t.active).fromMiniBrowser, true);
    assert.deepEqual(await miniWindows(), [false], 'One hidden MiniBrowser window holds the profile\'s tab.');
    await silent(false);
    await ok('tabs', 'new', base + '/who');
    assert.match((await mcp('browser_inspect')).text, /Cookie: none/, 'Work\'s own tab has no sign-ins.');
    // By name, from the terminal connector: the same hidden window.
    r = await ok('profiles', 'open', base + '/who', 'default');
    assert.equal(r.title, 'Who', JSON.stringify(r));
    assert.deepEqual(await miniWindows(), [false]);
    assert.match((await mcp('browser_profiles', { action: 'open', url: base + '/who', profile: 'Nobody' })).error, /No MiniBrowser profiles are named "Nobody"/);
    assert.match((await mcp('browser_profiles', { action: 'open', url: 'file:///C:/Windows/win.ini' })).error, /HTTP/);
    // Given back to the hidden window, a tab opened for Work closes; closed in Work, it closes there too.
    assert.equal(await whoPages(), 3);
    const givenBack = await work.evaluate(() => [...window.__app.browser.nativeTabs.keys()][0]);
    await work.evaluate(id => window.cw.miniBrowser.native('return', { id }), givenBack);
    await until(async () => await whoPages() === 2, 'A tab opened for Work stayed in the hidden MiniBrowser window.');
    await ok('tabs', 'close', String((await ok('tabs')).tabs.findIndex(t => t.fromMiniBrowser)));
    await until(async () => await whoPages() === 1, 'Closing the tab in Work did not close it in MiniBrowser.');
    await ok('tabs', 'close', String((await ok('tabs')).tabs.findIndex(t => t.url.endsWith('/who'))));
    assert.equal(await whoPages(), 0);
    assert.deepEqual(await miniWindows(), [false]);
    await silent(false);

    // Bookmarks: names and URLs only, all of them or found by words.
    r = await mcp('browser_profiles', { action: 'bookmarks' });
    assert.deepEqual(r.bookmarks, [{ name: 'Who am I', url: base + '/who' }, { name: 'Team docs', url: 'https://example.com/docs' }], JSON.stringify(r));
    assert.deepEqual((await mcp('browser_profiles', { action: 'bookmarks', query: 'team DOCS' })).bookmarks.map(b => b.name), ['Team docs']);
    assert.deepEqual((await ok('profiles', 'bookmarks', 'who')).bookmarks.map(b => b.name), ['Who am I']);
    // A profile tab that lands on a sign-in says so: a password, a two-step code.
    r = await mcp('browser_profiles', { action: 'open', url: base + '/login' });
    assert.deepEqual([r.signIn?.needed, r.signIn?.kind], [true, 'password'], JSON.stringify(r));
    assert.match(r.note, /wants a sign-in for profile "Default"[\s\S]*handoff/);
    assert.equal((await mcp('browser_navigate', { url: base + '/two-step' })).signIn?.kind, 'code');
    assert.equal((await mcp('browser_navigate', { url: base + '/who' })).signIn, undefined, 'An ordinary page wants no sign-in.');
    for (const [page, check] of [['/challenge', /whole page/], ['/captcha', /reCAPTCHA/]]) {
      r = await mcp('browser_profiles', { action: 'open', url: base + page });
      assert.equal(r.signIn?.kind, 'verification', page + ': ' + JSON.stringify(r));
      assert.match(r.signIn.reason, check);
      assert.match(r.note, /human check[\s\S]*handoff/);
    }
    assert.equal((await mcp('browser_navigate', { url: base + '/badge' })).signIn, undefined, 'An invisible reCAPTCHA is no check.');
    await mcp('browser_navigate', { url: base + '/who' });
    // Handoff: the user sees the tab with a bar; Continue gives it back, in the same tab.
    const tabsBefore = (await ok('tabs')).tabs.length;
    const handing = mcp('browser_profiles', { action: 'handoff', message: 'Sign in to the test site.' });
    await until(() => work.evaluate(() => !!document.querySelector('.handoff-bar')), 'No handoff bar.');
    assert.match(await work.textContent('.handoff-bar'), /Claude is waiting: Sign in to the test site\./);
    assert.equal(await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), windowId), true, 'Work shows for a handoff.');
    await work.click('.handoff-bar .btn.primary');
    r = await handing;
    assert.deepEqual([r.handedBack, r.answer, r.title], [true, 'continue', 'Who'], JSON.stringify(r));
    assert.equal(await work.evaluate(() => !!document.querySelector('.handoff-bar')), false);
    assert.equal((await ok('tabs')).tabs.length, tabsBefore, 'The agent goes on in the same tab.');
    const cancelling = mcp('browser_profiles', { action: 'handoff' });
    await until(() => work.evaluate(() => !!document.querySelector('.handoff-bar')), 'No handoff bar.');
    await work.click('.handoff-bar .btn:not(.primary)');
    assert.deepEqual([(await cancelling).handedBack, (await cancelling).answer], [false, 'cancel']);
    // A handoff shows Work and the panel on purpose; the tools after it go back to showing nothing.
    assert.ok((await electron.evaluate(() => globalThis.__reveal)).includes('show()'));
    await mcp('work_panel', { panel: 'browser', action: 'close' });
    await electron.evaluate(() => { globalThis.__reveal = []; });
    // Downloads: where a file was saved.
    await mcp('browser_navigate', { url: base + '/get' });
    r = await ok('click', 'text=Get the report');
    assert.match(r.download?.name || '', /^report\.txt$/, 'A link that is a file says download: ' + JSON.stringify(r));
    const saved = await until(async () => (await ok('tabs', 'downloads')).downloads.find(d => d.state === 'completed'), 'The download did not finish.');
    assert.equal(saved.name, 'report.txt');
    assert.equal(path.dirname(saved.path), downloadsDir);
    assert.equal(path.basename(saved.path), saved.name);
    assert.equal(fs.readFileSync(saved.path, 'utf8'), 'quarterly numbers');
    // A jump page: open and navigate return where it lands.
    r = await mcp('browser_profiles', { action: 'open', url: base + '/jump' });
    assert.equal(new URL(r.url).pathname, '/who', 'open waits out a jump page: ' + JSON.stringify(r));
    assert.equal(new URL((await mcp('browser_navigate', { url: base + '/jump' })).url).pathname, '/who');
    // Profile tabs close like any tab.
    for (let t; (t = (await ok('tabs')).tabs.findIndex(x => x.fromMiniBrowser)) >= 0;) await ok('tabs', 'close', String(t));
    await silent(false);
    console.log('PASS: browser_profiles opens pages with a MiniBrowser profile\'s sign-ins in Work and shows nothing; Work\'s own tabs have none; bookmarks, sign-in pages, handoff, downloads and jump pages.');

    // Work's own tabs: a file saves into Downloads with no dialog, and says download, not an error.
    const tabCount = (await ok('tabs')).tabs.length;
    r = await mcp('browser_tabs', { action: 'new', url: base + '/report.txt' });
    assert.equal(r.error, undefined, JSON.stringify(r));
    assert.equal(r.download?.name, 'report (1).txt', 'Numbered beside the one already there: ' + JSON.stringify(r));
    assert.equal(r.tabs.length, tabCount, 'The tab opened only for the file closes.');
    r = await mcp('browser_navigate', { url: base + '/report.txt' });
    assert.equal(r.error, undefined, JSON.stringify(r));
    assert.equal(r.download?.name, 'report (2).txt', JSON.stringify(r));
    assert.match(r.note, /not a page[\s\S]*downloads/);
    const ownSaved = await until(async () => { const d = (await ok('tabs', 'downloads')).downloads; return d.filter(x => x.state === 'completed').length === 3 && d; }, 'Work\'s own downloads did not finish (a save dialog?).');
    for (const d of ownSaved) {
      assert.equal(d.waitingForUser, undefined);
      assert.equal(fs.readFileSync(d.path, 'utf8'), 'quarterly numbers');
      assert.match(fs.readFileSync(d.path + ':Zone.Identifier', 'utf8'), /ZoneId=3/, 'Marked as from the web.');
    }
    assert.deepEqual(fs.readdirSync(downloadsDir).sort(), ['report (1).txt', 'report (2).txt', 'report.txt']);
    // A toolbar shown only under the mouse is clicked (the mouse moves there first); chips show their full address.
    await mcp('browser_navigate', { url: base + '/compose' });
    r = await mcp('browser_click', { selector: '#preview', expect: { text: 'Previewed: true' } });
    assert.equal(r.confirmation?.found, true, JSON.stringify(r));
    r = await mcp('browser_inspect');
    assert.ok(r.elements.some(e => /"someone" full="someone@example\.com"/.test(e)), JSON.stringify(r.elements));
    assert.deepEqual(r.titles, ['"other" full="other@example.com"']);
    assert.equal(r.recipients, undefined, 'No To field, no recipients.');
    // A message being written: each recipient with its address, from an attribute, the page's own data
    // or what is typed; one kept nowhere says so (never the sender's address instead).
    await mcp('browser_navigate', { url: base + '/write' });
    r = await mcp('browser_inspect');
    assert.deepEqual(r.recipients, [
      { field: 'To', shown: 'Ann', address: 'ann@example.com' },
      { field: 'To', shown: 'Bob', address: 'bob@example.com' },
      { field: 'To', shown: 'Carol', address: null },
      { field: 'To', shown: 'dan@example.com', address: 'dan@example.com', typed: true },
    ], JSON.stringify(r.recipients));
    assert.match(r.recipientsNote, /^"Carol" \(To\): the page shows only a name/);
    assert.equal((await mcp('browser_wait', { selector: '[data-work-recipient]', timeout: 0.5 })).found, false, 'The marks are taken off.');
    // With the To box gone, the toolbar's words are no recipients.
    await mcp('browser_navigate', { url: base + '/written' });
    r = await mcp('browser_inspect');
    assert.deepEqual(r.recipients, [
      { field: 'To', shown: 'Ann', address: 'ann@example.com' },
      { field: 'Cc', shown: 'Carol', address: null },
    ], JSON.stringify(r.recipients));
    // Checkboxes drawn with divs: listed once each, with their state and their row.
    await mcp('browser_navigate', { url: base + '/mails' });
    r = await mcp('browser_inspect');
    const boxes = r.elements.filter(e => / checkbox /.test(e));
    assert.equal(boxes.length, 2, JSON.stringify(r.elements));
    assert.match(boxes[0], /checkbox near "First mail" \(checked=false\)/);
    assert.match(boxes[1], /checkbox near "Second mail" \(checked=true\)/);
    // A Download button whose file comes a moment later: the click says download.
    await mcp('browser_navigate', { url: base + '/raw' });
    r = await mcp('browser_click', { text: 'Download raw file' });    assert.equal(r.download?.name, 'raw.txt', 'A Download button says download: ' + JSON.stringify(r));
    const raw = await until(async () => (await ok('tabs', 'downloads')).downloads.find(d => d.name === 'raw.txt' && d.state === 'completed'), 'raw.txt did not finish.');
    assert.equal(fs.readFileSync(raw.path, 'utf8'), 'Hello World!');
    await silent(false);
    console.log('PASS: Work\'s own tabs download into Downloads without a dialog and say download; jump pages, hover toolbars and recipient chips.');

    // A Work terminal: Work's codex first on PATH.
    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).showInactive(), windowId);
    const out = path.join(fixture, 'codex-path.txt');
    await work.evaluate(async ({ cwd, command }) => {
      const { id } = await window.cw.pty.spawn({ cwd, cols: 120, rows: 24 });
      window.cw.pty.write(id, command);
    }, { cwd: project, command: "(Get-Command codex).Source | Set-Content -Encoding UTF8 -LiteralPath '" + out.replaceAll("'", "''") + "'\r" });
    const found = await until(() => { try { return fs.readFileSync(out, 'utf8').replace(/^﻿/, '').trim(); } catch { return null; } }, 'The terminal did not answer.');
    assert.equal(found.toLowerCase(), path.join(directory, 'resources', 'app.asar.unpacked', 'work', 'scripts', 'agent-bin', 'codex.cmd').toLowerCase());
    console.log('PASS: never-opened, open and closed panel in minimized/hidden Work; no reveal or focus.');

    // The actual native MCP relay, not just the terminal connector. All page content is disposable.
    const inspect = () => mcp('browser_inspect');
    const findRef = (page, text) => Number(page.elements.find(e => e.includes(text)).match(/^\[(\d+)\]/)[1]);
    await mcp('browser_navigate', { url: base + '/audit' });
    const audit = await inspect();
    const duplicateRef = findRef(audit, '"Duplicate"');
    for (const [name, args] of [
      ['browser_fill', { label: 'Duplicate', value: 'must not fill' }],
      ['browser_press', { selector: '.dupe', text: 'must not type', key: 'Enter' }],
    ]) {
      const blocked = await mcp(name, args);
      assert.equal(blocked.matches, 2);
      assert.ok(blocked.candidates[0].startsWith(`[${duplicateRef}]`));
      assert.doesNotMatch((await inspect()).elements.join('\n'), /must not/);
    }
    assert.match((await mcp('browser_fill', { ref: duplicateRef, value: 'only first' })).filled, /only first/);
    assert.match((await mcp('browser_press', { selector: '.dupe', nth: 1, text: 'only second' })).into, /Duplicate/);
    assert.match((await inspect()).elements.join('\n'), /only second/);
    assert.match(audit.source, /not by the user/);
    assert.equal(audit.nextTextOffset, 40000);
    assert.match((await mcp('browser_inspect', { offset: audit.nextTextOffset })).text, /End of audit text/);
    const ref = findRef(audit, 'Record mouse input');
    // A password field reads as empty to a wait: its value can't be guessed one letter at a time.
    assert.equal((await mcp('browser_wait', { selector: '#secret', text: 'h', timeout: 1 })).found, false);
    assert.equal((await mcp('browser_wait', { selector: '#secret', changedFrom: 'x', timeout: 1 })).found, false);
    assert.doesNotMatch(JSON.stringify(audit), /hunter2/);
    assert.equal((await mcp('browser_click', { ref })).how, 'mouse');
    assert.equal((await mcp('browser_wait', { text: 'Trusted input: true', timeout: 1 })).found, true);
    assert.match((await mcp('browser_click', { selector: '#disabled' })).error, /disabled/);
    assert.match((await mcp('browser_click', { selector: '#covered' })).error, /covered/);
    await mcp('browser_fill', { label: 'Note', value: 'hello 世界' });
    assert.equal((await mcp('browser_wait', { text: 'Input: hello 世界', timeout: 1 })).found, true);
    assert.match((await mcp('browser_fill', { selector: '#kind', value: 'Beta' })).filled, /value="Beta"/);
    assert.match((await mcp('browser_fill', { selector: '#draft', value: 'Updated draft' })).filled, /Updated draft/);
    await mcp('browser_tabs', { action: 'new', url: base + '/audit' });
    const secondRef = findRef(await inspect(), 'Record mouse input');
    assert.notEqual(secondRef, ref, 'different tabs have different refs');
    assert.match((await mcp('browser_click', { ref })).error, /fresh refs/);
    await mcp('browser_navigate', { url: base + '/second' });
    await mcp('browser_navigate', { url: base + '/audit' });
    const reloaded = findRef(await inspect(), 'Record mouse input');
    assert.notEqual(reloaded, secondRef);
    assert.match((await mcp('browser_click', { ref: secondRef })).error, /fresh refs/);
    console.log('PASS: native MCP text pagination, trusted mouse input, Unicode and editable fields, blocked controls and stale references.');

    r = await mcp('browser_navigate', { url: base + '/panes', expect: { selector: '#progress', text: 'ready', changedFrom: '0/0' } });
    assert.equal(r.readiness?.found, true, JSON.stringify(r));
    const panes = await inspect();
    assert.match(panes.elements.find(e => e.includes('"True"')), /button "True".*pressed=false/);
    assert.match(panes.elements.find(e => e.includes('"False"')), /button "False".*disabled/);
    assert.match(panes.elements.find(e => e.includes('"Archived"')), /option.*disabled.*selected=false/);
    assert.match(panes.elements.find(e => e.includes('input:radio')), /Choice A.*checked/);
    r = await mcp('browser_click', { text: '讨论' });
    assert.equal(r.how, 'mouse', JSON.stringify(r));
    assert.equal((await mcp('browser_wait', { selector: '#picked', text: '讨论', timeout: 1 })).found, true);
    r = await mcp('browser_click', { text: 'Continue' });
    assert.equal(r.clicked, null);
    assert.equal(r.candidates.length, 2);
    r = await mcp('browser_click', { text: '讨论 作业 通知' });
    assert.equal(r.clicked, null);
    assert.equal(r.candidates.length, 3);
    r = await mcp('browser_click', { selector: '#submit', expect: { selector: '#progress', changedFrom: '0/1 ready' } });
    assert.equal(r.how, 'mouse');
    assert.equal(r.confirmation.found, true);
    const sidebar = panes.scrollPanes.find(e => e.label === 'Sidebar');
    const main = panes.scrollPanes.find(e => e.label === 'Answer pane');
    r = await mcp('browser_scroll', { paneRef: sidebar.ref, direction: 'bottom' });
    assert.ok(r.after.y > 0 && r.after.atBottom);
    r = await mcp('browser_scroll', { paneSelector: 'main', direction: 'right' });
    assert.equal(r.before.y, 0);
    assert.ok(r.after.x > 0);
    assert.equal((await inspect()).scrollPanes.find(p => p.ref === sidebar.ref).y, sidebar.height - sidebar.viewport);
    const paneFile = path.join(fixture, 'sidebar.png');
    await ok('screenshot', paneFile, String(sidebar.ref));
    const cropped = fs.readFileSync(paneFile);
    assert.ok(cropped.readUInt32BE(16) < 300 && cropped.readUInt32BE(20) < 300);
    assert.ok(main.ref !== sidebar.ref);
    console.log('PASS: control refs, safe ambiguity, content readiness, click confirmation, pane targeting and cropped screenshot.');

    // Drag to either side of another tab without moving the panel or terminal.
    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).show(), windowId);
    const terminalId = () => work.evaluate(() => window.__app.terminal.active?.ptyId);
    await work.evaluate(() => window.__app.addPanel('terminal'));
    const priorTerminal = await until(terminalId, 'Terminal did not open.');
    await ok('open-panel');
    await ok('tabs', 'new', base + '/form');
    await mcp('browser_fill', { label: 'Search', value: 'draft stays live' });
    await work.evaluate(() => window.__app.terminal.focus());
    await ok('press', 'End', 'input[name=q]');
    assert.equal(await work.evaluate(() => document.activeElement.matches('.xterm-helper-textarea')), true,
      'A browser keypress leaves keyboard focus in the terminal.');
    const ids = () => work.evaluate(() => window.__app.browser.tabs.map(t => t.id));
    const prior = await ids(), form = prior.at(-1);
    // Without the blue border's window: it goes by itself once the agent is quiet.
    const windowCountNow = () => electron.windows().filter(p => !p.url().includes('agent-frame.html')).length;
    const windowsBefore = windowCountNow();
    const browserTabs = work.getByRole('tablist', { name: 'Browser tabs', exact: true }).getByRole('tab');
    const drag = async (from, to, fraction) => {
      const box = await to.boundingBox();
      await from.dragTo(to, { targetPosition: { x: box.width * fraction, y: box.height / 2 } });
    };
    await drag(browserTabs.last(), browserTabs.first(), .25);
    assert.deepEqual(await ids(), [form, ...prior.slice(0, -1)]);
    assert.equal((await ok('tabs')).tabs[0].active, true);
    await drag(browserTabs.first(), browserTabs.last(), .75);
    assert.deepEqual(await ids(), prior);
    await browserTabs.last().dragTo(work.locator('.addr'));
    assert.deepEqual(await ids(), prior, 'Dropping outside the strip cancels the drag.');
    assert.equal(windowCountNow(), windowsBefore);
    assert.equal(await terminalId(), priorTerminal);
    assert.match((await inspect()).elements.find(e => e.includes('"Search"')), /draft stays live/);
    await browserTabs.last().click({ button: 'middle' });
    await until(async () => !(await ids()).includes(form), 'Middle-click did not close the browser tab.');
    console.log('PASS: browser tabs reorder in place, cancel outside the strip and middle-click close; the terminal stays live.');

    // Stub Electron's clipboard so the test never reads or changes the user's clipboard.
    // A real raw-mode child records what makes it through xterm and ConPTY.
    const inputLog = path.join(fixture, 'terminal-input.txt');
    const probe = path.join(project, 'terminal-probe.cjs');
    fs.writeFileSync(probe, `const fs = require('node:fs');
      process.stdin.setRawMode(true);
      process.stdin.on('data', data => fs.appendFileSync(${JSON.stringify(inputLog)}, data));
      fs.writeFileSync(${JSON.stringify(inputLog)}, '');
    `);
    const shellQuote = s => "'" + s.replaceAll("'", "''") + "'";
    await work.evaluate(async command => {
      window.cw.pty.write(window.__app.terminal.active.ptyId, command);
    }, `& ${shellQuote(process.execPath)} ${shellQuote(probe)}\r`);
    await until(() => fs.existsSync(inputLog), 'Raw terminal child did not start.');
    await work.evaluate(() => window.__app.terminal.focus());
    await electron.evaluate(({ clipboard }) => {
      globalThis.__fixtureText = '';
      globalThis.__fixtureImage = true;
      clipboard.readText = async () => globalThis.__fixtureText;
      clipboard.has = async format => format === 'image/png' && globalThis.__fixtureImage;
    });
    const input = () => fs.readFileSync(inputLog, 'utf8');
    await work.keyboard.press('Control+Shift+V');
    await work.keyboard.press('Control+V');
    await until(() => input() === '\x16', 'The image-paste shortcut was not passed through exactly once.');
    await work.keyboard.press('Alt+V');
    await until(() => input() === '\x16\x1bv', 'The Windows Claude Code image shortcut did not reach the PTY.');
    await electron.evaluate(() => { globalThis.__fixtureText = 'hello 世界\nnext'; });
    await work.keyboard.press('Control+V');
    await until(() => input() === '\x16\x1bvhello 世界\rnext', 'Unicode multiline text was not pasted once.');
    await work.keyboard.press('Control+Shift+V');
    await until(() => input() === '\x16\x1bvhello 世界\rnexthello 世界\rnext', 'The text-only shortcut did not paste text.');
    console.log('PASS: image-paste shortcuts and Unicode multiline paste reach the terminal child.');

    const alertTab = await work.evaluate(async () => {
      const tab = await window.__app.terminal.add({ title: 'Build' });
      return tab.ptyId;
    });
    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).minimize(), windowId);
    await until(async () => (await state()).minimized, 'Work did not minimize for the alert check.');
    await work.evaluate(id => window.cw.pty.write(id, '[Console]::Write(([char]27) + "]9;Approval requested" + ([char]7))' + '\r'), alertTab);
    const popup = await until(() => electron.windows().find(page => page.url().endsWith('terminal-notification.html')), 'Desktop alert did not open.');
    await popup.locator('#status').getByText('Approval requested').waitFor({ timeout: 5000 });
    assert.match(await popup.locator('#terminal').innerText(), /project.*Build/);
    assert.equal((await state()).minimized, true);
    assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.getTitle() === 'Work terminal notification'), false);
    const light = await popup.locator('body').evaluate(el => getComputedStyle(el).backgroundColor);
    await work.evaluate(() => window.cw.app.setState({ theme: 'dark' }));
    await until(() => popup.locator('body').evaluate((el, light) => getComputedStyle(el).backgroundColor !== light, light), 'The pop-up did not follow Work’s theme.');
    await popup.getByRole('button', { name: 'Open terminal' }).click();
    await until(async () => !(await state()).minimized && await terminalId() === alertTab, 'Alert did not open its originating terminal.');
    const popupShown = () => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.getTitle() === 'Work terminal notification' && w.isVisible()));
    await until(async () => !(await popupShown()), 'The pop-up stayed after Open terminal.');
    // No pop-up for the terminal in view in the focused window. Windows may refuse a test window
    // focus; then this push pops up like any other and only the minimized case below is checked.
    const focused = await electron.evaluate(({ BrowserWindow }, id) => { const win = BrowserWindow.fromId(id); win.focus(); return win.isFocused(); }, windowId);
    if (focused) {
      await work.evaluate(id => window.cw.pty.write(id, '[Console]::Write(([char]27) + "]9;Reply ready" + ([char]7))' + '\r'), alertTab);
      await delay(1500);
      assert.equal(await popupShown(), false, 'A push from the terminal in view popped up.');
    } else console.log('NOTE: Windows did not focus the test window; skipped the in-view check.');
    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).minimize(), windowId);
    await until(async () => (await state()).minimized, 'Work did not minimize for the second alert.');
    await work.evaluate(id => window.cw.pty.write(id, '[Console]::Write(([char]27) + "]9;Task complete" + ([char]7)); exit' + '\r'), alertTab);
    await popup.locator('#status').getByText('Task complete').waitFor({ timeout: 10000 });
    console.log('PASS: a terminal push opens a desktop notification without restoring Work; its button selects the originating tab; ' + (focused ? 'none while the terminal is in view.' : 'in-view check skipped.'));
  } finally {
    let timeout;
    try {
      if (electron) {
        const trace = path.join(fixture, 'shutdown.txt');
        await electron.evaluate(({ app, BrowserWindow }, file) => {
          const fs = process.getBuiltinModule('node:fs');
          const note = label => fs.appendFileSync(file, label + '\n');
          for (const event of ['before-quit', 'will-quit', 'quit']) {
            app.prependListener(event, () => note('pre ' + event));
            app.on(event, () => note('post ' + event));
          }
          for (const win of BrowserWindow.getAllWindows()) {
            const title = win.getTitle();
            win.prependListener('closed', () => note('closing ' + title));
            win.on('closed', () => note('closed ' + title));
          }
        }, trace).catch(() => {});
        const host = electron.process();
        await Promise.race([electron.close(), new Promise((_, reject) => {
          timeout = setTimeout(() => {
            host.kill();
            const events = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '';
            reject(new Error('Work did not shut down.\n' + events));
          }, 15000);
        })]);
      }
    } finally { clearTimeout(timeout); server.close(); }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
