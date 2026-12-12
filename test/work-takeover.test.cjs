'use strict';
// Live handoff and real-terminal MCP using the staged ASAR and an inspectable runtime.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

async function until(check, message) {
  for (let n = 0; n < 150; n++) {
    const result = await check();
    if (result) return result;
    await delay(75);
  }
  throw new Error(message);
}

async function run() {
  const root = path.resolve(__dirname, '..');
  const fixture = newRuntimeFixture('suite-work-');
  const directory = copyTestRuntime(path.join(fixture, 'app'));
  const miniExe = path.join(directory, 'Mini Browser.exe');
  const project = path.join(fixture, 'workspace with spaces');
  const env = { ...process.env, WORK_USER_DATA: path.join(fixture, 'work-data'),
    ELECTRON_NO_ATTACH_CONSOLE: '1', MINI_BROWSER_TEST: '0', CLAUDE_WORKSPACE_SHELL: 'powershell.exe' };
  fs.mkdirSync(project);
  const mode = path.join(env.WORK_USER_DATA, 'claude-fixture', '.claude', 'modes', 'minimal');
  fs.mkdirSync(mode, { recursive: true });
  fs.writeFileSync(path.join(mode, 'settings.json'), '{}');
  fs.writeFileSync(path.join(mode, 'system-prompt.md'), '# Test only');
  const stub = path.join(fixture, 'claude-stub.cs');
  fs.writeFileSync(stub, `using System; public class Probe { public static void Main(string[] args) {
    Console.WriteLine("CCM probe: " + args[0] + " " + args[1] + " " + Environment.GetEnvironmentVariable("ENABLE_CLAUDEAI_MCP_SERVERS"));
    Console.WriteLine("CCM cwd match: " + (Environment.CurrentDirectory == Environment.GetEnvironmentVariable("CCM_EXPECTED_CWD")));
  } }`);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(csc, ['/nologo', '/out:' + path.join(fixture, 'claude.exe'), stub]);
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = fixture + path.delimiter + env[pathKey];
  env.CCM_EXPECTED_CWD = project;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/login') {
      res.setHeader('Set-Cookie', 'demo=' + url.searchParams.get('app') + '; Path=/; HttpOnly; Max-Age=3600');
      res.writeHead(302, { Location: '/page' });
      return res.end();
    }
    if (url.pathname === '/who') return res.end(req.headers.cookie || '');
    res.setHeader('Content-Type', 'text/html');
    const title = url.pathname === '/second' ? 'Second MiniBrowser tab' : url.pathname === '/third' ? 'Third MiniBrowser tab' : 'Installed native handoff';
    res.end('<title>' + title + '</title><input aria-label="Draft">');
  }).listen(0, '127.0.0.1');
  let electron;
  try {
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const pageOf = (app, pattern) => until(() => app.windows().find(page =>
      pattern.startsWith('mini:') ? page.url() === pattern : page.url().includes(pattern)), 'Missing window: ' + pattern);
    const browser = app => app.getByRole('tab', { name: 'Browser', exact: true });
    // Over a MiniBrowser page, Work draws its menu in a clear view above the page.
    const choose = (app, label) => until(async () => {
      if (await app.locator('.popup-menu').count()) { await app.locator('.popup-menu').getByText(label, { exact: true }).click(); return true; }
      return electron.evaluate(({ BrowserWindow, webContents }, label) => {
        const content = webContents.getAllWebContents().find(c => c.getURL().endsWith('menu-overlay.html'));
        if (!content || !BrowserWindow.getAllWindows().some(win => win.contentView.children.some(view => view.webContents === content))) return false;
        return content.executeJavaScript(`(() => { const row = [...document.querySelectorAll('.popup-item')].find(r => r.textContent.trim() === ${JSON.stringify(label)});
          if (!row) return false; row.click(); return true; })()`);
      }, label);
    }, 'The Work menu did not offer ' + label + '.');
    const readWeb = (app, url, source, tag) => app.evaluate(({ webContents }, { url, source, tag }) => {
      const page = webContents.getAllWebContents().find(page => page.getURL() === url && (!tag || page.getType() === tag) && !page.isLoading());
      return page?.executeJavaScript('(' + source + ')()');
    }, { url, source: source.toString(), tag });
    electron = await _electron.launch({ executablePath: miniExe, cwd: directory, env });
    const mini = await pageOf(electron, 'mini://app/index.html');
    assert.equal(await electron.evaluate(({ app }) => app.getPath('userData')), path.join(directory, '.mini-browser'));
    await mini.evaluate(url => window.miniBrowser.navigate(url), base + '/login?app=mini');
    const auth = await until(() => readWeb(electron, base + '/page', async () => (await fetch('/who')).text()), 'MiniBrowser login did not load.');
    assert.match(auth, /demo=mini/);
    const tabId = await electron.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(page => page.getURL() === url).id, base + '/page');
    await electron.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('document.querySelector("input").value = "Still live"'), tabId);
    await electron.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    // The Work button on the active tab is the only Open in Work / Recover control.
    const openInWork = mini.locator('.tab-card.active .tab-work');
    await openInWork.click({ timeout: 6000 }).catch(async error => {
      const chrome = await mini.evaluate(async () => {
        const button = document.querySelector('.tab-card.active .tab-work');
        const state = await window.miniBrowser.getState();
        return { state: [state.mode, state.canOpenInWork, state.chromeVisible], button: button?.outerHTML, hiddenChrome: document.querySelector('#chrome').hidden, error: document.querySelector('#notice').textContent };
      });
      throw new Error(error.message + ': ' + JSON.stringify(chrome), { cause: error });
    });
    const workWithTab = () => until(async () => {
      for (const win of electron.windows().filter(page => page.url().includes('dist-renderer/index.html'))) {
        if (await win.locator('.mini-native-slot').isVisible().catch(() => false)) return win;
      }
    }, 'Installed Open in Work did not move the tab.');
    let moved = await workWithTab();
    assert.equal(await moved.evaluate(() => window.__app.info.argWorkspace), project);
    assert.equal(await moved.evaluate(() => window.__app.info.ptyAvailable), true, 'Work terminal loads under the MiniBrowser host');
    // Work's terminal under a program that tracks the mouse (as Claude Code does): a click in place
    // reaches the program as a press and a release; a drag selects, and sends the program nothing.
    const hadTerminal = await moved.evaluate(() => !!window.__app.api.getPanel('terminal'));
    if (!hadTerminal) await moved.evaluate(() => window.__app.togglePanel('terminal'));
    await until(() => moved.evaluate(() => !!window.__app.terminal.active?.term && !!document.querySelector('.term-host .xterm-screen')), 'Work terminal did not open.');
    const beforeLaunch = await moved.evaluate(() => window.__app.terminal.terms.length);
    const openManager = async () => {
      await moved.getByRole('tab', { name: 'Terminal' }).getByRole('button', { name: 'More' }).click();
      await choose(moved, 'Claude Code manager…');
    };
    await openManager();
    const manager = moved.getByRole('dialog', { name: 'Claude Code manager' });
    const expanded = manager.locator('.ccm-head + *');
    await manager.waitFor({ state: 'visible' });
    assert.equal(await manager.locator('.ccm-head').count(), 6);
    assert.equal(await expanded.count(), 0, 'the manager opens with all sections collapsed');
    await manager.getByText('Built-in tools', { exact: true }).click();
    assert.equal(await expanded.count(), 1);
    assert.equal(await manager.getByRole('button', { name: 'Replace…', exact: true }).isDisabled(), true, 'nothing to replace in a preview');
    await moved.keyboard.press('Escape');
    await manager.waitFor({ state: 'detached' });
    await openManager();
    await manager.waitFor({ state: 'visible' });
    assert.equal(await expanded.count(), 0, 'reopening the manager collapses previously open sections');
    assert.equal(await manager.getByRole('button', { name: '+ New', exact: true }).isDisabled(), true);
    await assert.rejects(moved.evaluate(() => window.cw.claudeManager.createPrompt({ id: 'test-only' })), /preview/);
    await manager.getByRole('button', { name: 'minimal', exact: true }).click();
    assert.equal(await manager.getByRole('button', { name: 'Launch in UI', exact: true }).count(), 1, 'The terminal’s manager offers Launch in UI too.');
    await manager.getByRole('button', { name: 'Launch in terminal', exact: true }).click();
    await until(() => moved.evaluate(() => window.__app.terminal.active?.exited), 'Claude stub did not exit in its tab.');
    const probe = await until(() => moved.evaluate(() => {
      const panel = window.__app.terminal;
      const { buffer } = panel.active.term;
      const lines = Array.from({ length: buffer.active.length }, (_, i) =>
        buffer.active.getLine(i).translateToString(true)).join('');
      return lines.includes('CCM cwd match:') && { count: panel.terms.length, title: panel.active.title, lines };
    }), 'Claude stub output was lost.');
    assert.equal(probe.count, beforeLaunch + 1);
    assert.equal(probe.title, 'Claude · minimal');
    assert(probe.lines.includes('CCM probe: --tools Read false'), probe.lines);
    assert(probe.lines.includes('CCM cwd match: True'), probe.lines);
    await moved.evaluate(() => window.__app.terminal.remove(window.__app.terminal.active));
    await moved.evaluate(() => {
      const term = window.__app.terminal.active.term;
      window.__sent = []; window.__probe = term.onData(d => window.__sent.push(d));
      term.write('\r\nselect these words here\r\n\x1b[?1000h\x1b[?1006h');
    });
    await until(() => moved.evaluate(() => window.__app.terminal.active.term.modes.mouseTrackingMode !== 'none'), 'Mouse tracking did not turn on.');
    const screen = await moved.locator('.term-host .xterm-screen').first().boundingBox();
    const at = { x: screen.x + 60, y: screen.y + screen.height / 2 };
    await moved.mouse.click(at.x, at.y);
    await until(() => moved.evaluate(() => window.__sent.some(d => /\x1b\[<0;\d+;\d+M/.test(d)) && window.__sent.some(d => /\x1b\[<0;\d+;\d+m/.test(d))), 'A click did not reach the program.');
    assert.equal(await moved.evaluate(() => window.__app.terminal.active.term.hasSelection()), false, 'a click selects nothing');
    await moved.evaluate(() => { window.__sent = []; });
    await moved.mouse.move(at.x, at.y); await moved.mouse.down(); await moved.mouse.move(at.x + 160, at.y, { steps: 6 }); await moved.mouse.up();
    await until(() => moved.evaluate(() => window.__app.terminal.active.term.hasSelection()), 'A drag did not select.');
    assert.equal(await moved.evaluate(() => window.__sent.some(d => /\x1b\[<0;\d+;\d+M/.test(d))), false, 'a drag sends no press to the program');
    await moved.evaluate(() => { const term = window.__app.terminal.active.term; window.__probe.dispose(); term.clearSelection(); term.write('\x1b[?1006l\x1b[?1000l'); });
    const railCopy = await moved.evaluate(async () => {
      const panel = window.__app.terminal;
      const term = panel.active.term;
      await new Promise(resolve => term.write('\r\n  ▎ selection rail first\r\n  ▎ \r\n  ▎ selection rail second', resolve));
      const buffer = term.buffer.active;
      const row = Array.from({ length: buffer.length }, (_, i) => i)
        .find(i => buffer.getLine(i)?.translateToString(true) === '  ▎ selection rail first');
      if (row === undefined) throw new Error('Could not render selection fixture');
      term.select(0, row, 2 * term.cols + '  ▎ selection rail second'.length);
      const before = term.getSelection();
      const clipboard = navigator.clipboard;
      const writeText = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
      let after;
      Object.defineProperty(clipboard, 'writeText', { configurable: true, value: async text => { after = text; } });
      try { panel.copySel(); }
      finally {
        if (writeText) Object.defineProperty(clipboard, 'writeText', writeText);
        else delete clipboard.writeText;
      }
      return { before, after };
    });
    assert.match(railCopy.before, /  ▎ selection rail first\r?\n  ▎\s*\r?\n  ▎ selection rail second/);
    assert.equal(railCopy.after, 'selection rail first\n\nselection rail second');
    if (!hadTerminal) await moved.evaluate(() => window.__app.togglePanel('terminal'));
    assert.equal(await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().some(win =>
      win.webContents.getURL().includes('dist-renderer/index.html') && win.contentView.children.some(view => view.webContents?.id === id && view.getVisible())), tabId), true);
    assert.equal(await electron.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('document.querySelector("input").value'), tabId), 'Still live');
    // Work's developer tools window: its title-bar icon is the `</>` drawn for the frame's colour.
    await electron.evaluate(({ BrowserWindow }) => {
      const setIcon = BrowserWindow.prototype.setIcon;
      globalThis.__icons = [];
      BrowserWindow.prototype.setIcon = function (icon) { globalThis.__icons.push(this.getTitle() + '|' + icon); return setIcon.call(this, icon); };
    });
    // What the browser menu's Developer tools and F12 call, for the moved tab.
    await moved.evaluate(id => window.cw.browser.devTools(id, true), tabId);
    await until(() => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win => win.getTitle() === 'Developer Tools — Work')), 'Work developer tools did not open.');
    // Only Work's tools window uses these icons (the tools retitle their window once loaded).
    const devToolsIcon = colour => until(() => electron.evaluate(({}, colour) => globalThis.__icons.some(entry =>
      entry.endsWith('devtools-' + colour + '.ico')), colour), 'Work developer tools did not take the ' + colour + ' icon.');
    // One light/dark choice: Work's button switches MiniBrowser, and MiniBrowser's switches Work.
    await moved.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
    await until(async () => (await mini.evaluate(() => window.miniBrowser.getState())).pageDark, 'MiniBrowser did not follow Work into dark.');
    await devToolsIcon('dark');
    await mini.locator('#page-dark').click();
    await until(async () => !(await moved.evaluate(() => document.body.classList.contains('dark'))), 'Work did not follow MiniBrowser back to light.');
    await devToolsIcon('light');
    await electron.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) if (win.getTitle() === 'Developer Tools — Work') win.destroy(); });
    // File tabs: a double-click keeps the preview; on a kept tab, it makes it the preview again
    // (as in Dreaming), and the preview there was closes.
    fs.writeFileSync(path.join(project, 'a.md'), '# A'); fs.writeFileSync(path.join(project, 'b.md'), '# B');
    const fileTabs = () => moved.evaluate(() => window.__app.files.tabs.map(t => (t.kept ? '' : '~') + t.name));
    const dblTab = name => moved.evaluate(n => [...window.__app.files.tabStrip.querySelectorAll('.ptab')]
      .find(t => t.textContent.includes(n)).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), name);
    const openFile = name => moved.evaluate(p => window.__app.files.openFile(p), path.join(project, name));
    await openFile('a.md');
    assert.deepEqual(await fileTabs(), ['~a.md']);
    await dblTab('a.md');
    assert.deepEqual(await fileTabs(), ['a.md']);
    await openFile('b.md');
    assert.deepEqual(await fileTabs(), ['a.md', '~b.md']);
    await dblTab('a.md');
    assert.deepEqual(await fileTabs(), ['~a.md']);
    await moved.evaluate(() => window.__app.files.closeTab(window.__app.files.tabs[0]));
    await browser(moved).getByRole('button', { name: 'New tab', exact: true }).click();
    await moved.locator('.mini-native-slot').waitFor({ state: 'hidden' });
    await moved.locator('.ptab-label').getByText('Installed native handoff', { exact: true }).click();
    await moved.locator('.mini-native-slot').waitFor({ state: 'visible' });
    assert.equal(await electron.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('document.querySelector("input").value'), tabId), 'Still live');
    await browser(moved).getByRole('button', { name: 'More', exact: true }).click();
    await choose(moved, 'Release MiniBrowser');
    await openInWork.waitFor();

    await openInWork.click();
    await moved.locator('.mini-native-slot').waitFor({ state: 'visible' });
    await moved.evaluate(async file => {
      await window.__app.files.openFile(file, 1, true);
      window.__app.files.active.model.setValue('unsaved fixture');
    }, path.join(project, 'a.md'));
    await electron.evaluate(({ dialog }) => {
      const choices = ['Cancel', 'Discard'];
      dialog.showMessageBox = async (_win, { buttons }) => ({ response: buttons.indexOf(choices.shift()) });
    });
    const close = () => moved.getByRole('button', { name: 'Close', exact: true }).click();
    await close();
    await moved.waitForFunction(() => window.__app.confirmingClose === false);
    await mini.getByRole('button', { name: 'Recover tab from Work: Installed native handoff', exact: true }).waitFor();
    const closed = moved.waitForEvent('close');
    await close();
    await closed;
    await mini.getByRole('button', { name: 'Open in Work: Installed native handoff', exact: true }).waitFor();
    assert.equal(await electron.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('document.querySelector("input").value'), tabId), 'Still live', 'closing Work returns the same live tab');
    await openInWork.click();
    moved = await workWithTab();
    await moved.evaluate(() => window.cw.miniBrowser.native('return-all'));
    await openInWork.waitFor();

    await moved.evaluate(url => window.__app.openInBrowser(url), base + '/page');
    const ownPage = await until(() => moved.evaluate(() => window.__app.browser.active.id), 'Work did not create its browser page.');
    const workAuth = await until(() => electron.evaluate(({ webContents }, { ownPage, url }) => {
      const page = webContents.fromId(ownPage);
      if (page && page.getURL() === url && !page.isLoading()) return page.executeJavaScript('fetch("/who").then(r => r.text()).then(s => s || "(signed out)")');
    }, { ownPage, url: base + '/page' }), 'Work browser page did not load.');
    assert.equal(workAuth, '(signed out)', "Work's one-time browser keeps no sign-in from an earlier run and never uses MiniBrowser's cookie");
    await openInWork.click();
    await moved.locator('.mini-native-slot').waitFor({ state: 'visible' });
    // Launch the helper from a real terminal without a window-ID override: the
    // handshake must match the shell PID in its ancestry.
    const request = path.join(fixture, 'mcp-request.jsonl'), response = path.join(fixture, 'mcp-response.jsonl');
    fs.writeFileSync(request, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_inspect' } }) + '\n');
    const quote = arg => "'" + arg.replaceAll("'", "''") + "'";
    const helper = path.join(directory, 'work-mcp.exe');
    const command = '$env:WORKSPACE_WINDOW_ID=$null; Get-Content -LiteralPath ' + quote(request) + ' | & ' +
      quote(helper) + ' | Set-Content -Encoding UTF8 -LiteralPath ' + quote(response) + '\r';
    const terminal = await moved.evaluate(async ({ cwd, command }) => {
      const { id } = await window.cw.pty.spawn({ cwd, cols: 120, rows: 24 });
      window.cw.pty.write(id, command);
      return id;
    }, { cwd: project, command });
    const reply = await until(() => {
      try { return JSON.parse(fs.readFileSync(response, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
    }, 'MCP helper did not answer from the Work terminal.');
    assert.equal(reply.result?.isError, undefined, JSON.stringify(reply));
    assert.match(reply.result.content[0].text, /Installed native handoff/);
    // The terminal script uses the same pipe; with no window ID left, the shell is its parent.
    const cliOut = path.join(fixture, 'cli-response.json');
    await moved.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: terminal,
      command: 'node $env:WORKSPACE_BROWSER_CLI inspect | Set-Content -Encoding UTF8 -LiteralPath ' + quote(cliOut) + '\r' });
    const cli = await until(() => {
      try { return JSON.parse(fs.readFileSync(cliOut, 'utf8').replace(/^﻿/, '')); } catch { return null; }
    }, 'The browser connector did not answer from the Work terminal.');
    assert.equal(cli.result?.title, 'Installed native handoff', JSON.stringify(cli));

    // A moved MiniBrowser page uses the same native view for background input
    // and capture, and returns to Work with its tab and draft intact.
    await moved.evaluate(() => window.__app.closePanel('browser'));
    const movedWindow = await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find(
      win => win.contentView.children.some(view => view.webContents?.id === id))?.id, tabId);
    assert.ok(movedWindow);
    await electron.evaluate(({ BrowserWindow, webContents }, { tabId, movedWindow }) => {
      BrowserWindow.fromId(movedWindow).hide();
      return webContents.fromId(tabId).executeJavaScript(`document.documentElement.style.background = '#2368ac';
        document.querySelector('input').onkeydown = event => { if (event.key === 'Enter') document.body.dataset.enter = String(event.isTrusted); }; void 0`);
    }, { tabId, movedWindow });
    const imagePath = path.join(fixture, 'moved-page.png');
    await moved.evaluate(({ id, command }) => window.cw.pty.write(id, command), { id: terminal,
      command: 'node $env:WORKSPACE_BROWSER_CLI press Enter "input"; node $env:WORKSPACE_BROWSER_CLI screenshot ' + quote(imagePath) + '\r' });
    await until(() => fs.existsSync(imagePath), 'Could not capture the moved tab while Work was hidden.');
    assert.deepEqual(await electron.evaluate(({ BrowserWindow, webContents, nativeImage }, { tabId, movedWindow, imagePath }) => {
      const win = BrowserWindow.fromId(movedWindow), page = webContents.fromId(tabId);
      const pixel = [...nativeImage.createFromPath(imagePath).toBitmap().subarray(0, 4)];
      return page.executeJavaScript('document.body.dataset.enter').then(enter =>
        [win.isVisible(), win.isFocused(), win.contentView.children.some(view => view.webContents === page), enter, pixel]);
    }, { tabId, movedWindow, imagePath }), [false, false, true, 'true', [0xac, 0x68, 0x23, 255]]);
    await electron.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).showInactive(), movedWindow);
    await moved.evaluate(() => window.__app.addPanel('browser'));
    await moved.locator('.mini-native-slot').waitFor({ state: 'visible' });
    await moved.evaluate(id => window.cw.pty.kill(id), terminal);
    const openMiniTab = async (route, title) => {
      await mini.getByRole('button', { name: 'New tab', exact: true }).click();
      await mini.evaluate(url => window.miniBrowser.navigate(url), base + route);
      return mini.getByRole('button', { name: 'Open in Work: ' + title, exact: true }).waitFor();
    };
    await openMiniTab('/second', 'Second MiniBrowser tab');
    assert.equal(await moved.locator('.mini-native-slot').isVisible(), true, 'Opening another MiniBrowser tab must not cancel the takeover.');
    await mini.getByRole('button', { name: 'Recover tab from Work: Installed native handoff', exact: true }).waitFor();
    const takeFromMenu = async () => {
      await browser(moved).getByRole('button', { name: 'More', exact: true }).click();
      await choose(moved, 'Take over MiniBrowser');
    };
    await takeFromMenu();
    await moved.locator('.ptab-label').getByText('Second MiniBrowser tab', { exact: true }).waitFor();
    assert.equal(await moved.locator('.mini-native-slot').count(), 2, 'Taking over another tab should keep the tab already in Work.');
    await mini.getByRole('button', { name: 'Recover tab from Work: Installed native handoff', exact: true }).waitFor();
    await openMiniTab('/third', 'Third MiniBrowser tab');
    await browser(moved).getByRole('button', { name: 'New tab', exact: true }).click();
    await mini.getByRole('button', { name: 'Open in Work: Third MiniBrowser tab', exact: true }).click();
    await moved.locator('.ptab-label').getByText('Third MiniBrowser tab', { exact: true }).waitFor();
    assert.equal(await moved.locator('.mini-native-slot').count(), 3, 'A new Work tab should keep the previous takeovers available.');
    await moved.locator('.ptab-label').getByText('Second MiniBrowser tab', { exact: true }).click();
    await mini.getByRole('button', { name: 'Recover tab from Work: Third MiniBrowser tab', exact: true }).click();
    await mini.getByRole('button', { name: 'Open in Work: Third MiniBrowser tab', exact: true }).waitFor();
    await moved.locator('.mini-native-slot:not(.hidden)').waitFor({ state: 'visible' });
    await mini.evaluate(() => window.miniBrowser.createProfile('Second floating window'));
    const secondMini = await until(() => electron.windows().find(win => win !== mini && win.url() === 'mini://app/index.html'), 'Second MiniBrowser window did not open.');
    await secondMini.evaluate(url => window.miniBrowser.navigate(url), base + '/third');
    await secondMini.getByRole('button', { name: 'Open in Work: Third MiniBrowser tab', exact: true }).click();
    await moved.locator('.ptab-label').getByText('Third MiniBrowser tab', { exact: true }).waitFor();
    await mini.getByRole('button', { name: 'Recover tab from Work: Second MiniBrowser tab', exact: true }).waitFor();
    assert.equal(await moved.locator('.mini-native-slot').count(), 3, 'Open in Work from another window should keep the tabs already in Work.');

    // Reordering moved MiniBrowser tabs keeps their live content.
    const firstBrowser = moved.getByRole('tablist', { name: 'Browser tabs', exact: true });
    const firstMiniTab = firstBrowser.locator(`[data-tab-id="${tabId}"]`);
    const lastMiniTab = firstBrowser.getByRole('tab', { name: /Third MiniBrowser tab/ }).last();
    const lastMiniSize = await lastMiniTab.boundingBox();
    await firstMiniTab.dragTo(lastMiniTab, { targetPosition: { x: lastMiniSize.width * .75, y: lastMiniSize.height / 2 } });
    assert.equal(await firstBrowser.getByRole('tab').last().getAttribute('data-tab-id'), String(tabId));
    assert.equal(await electron.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('document.querySelector("input").value'), tabId), 'Still live');
    await mini.getByRole('button', { name: 'Recover tab from Work: Installed native handoff', exact: true }).click();
    await until(async () => await moved.locator('.mini-native-slot').count() === 2, 'MiniBrowser recovery did not remove the reordered tab.');

    // Middle-click a background terminal tab, then the last tab. No adjacent tab should close.
    await moved.evaluate(() => {
      const app = window.__app;
      if (!app.api.getPanel('terminal')) app.addPanel('terminal');
      app.terminal.add();
    });
    const terms = moved.getByRole('tab', { name: 'Terminal', exact: true }).locator('.ptab:not(.ghost)');
    const count = await terms.count();
    assert.ok(count >= 2);
    for (let left = count; left > 0; left--) {
      await terms.first().click({ button: 'middle' });
      await until(async () => await terms.count() === left - 1, 'Middle-click did not close exactly one terminal.');
    }
    await moved.evaluate(async file => {
      if (!window.__app.api.getPanel('files')) window.__app.addPanel('files');
      await window.__app.files.openFile(file, 1, true);
    }, path.join(project, 'a.md'));
    const fileTab = moved.getByRole('tab', { name: 'Files', exact: true }).locator('.ptab').filter({ hasText: 'a.md' });
    await fileTab.click({ button: 'middle' });
    await fileTab.waitFor({ state: 'detached' });

    await mini.evaluate(() => { window.miniBrowser.ui('exit').catch(() => {}); });
    await until(() => !electron.windows().some(win => win.url() === 'mini://app/index.html'), 'MiniBrowser did not close its windows.');
    assert.equal(await moved.evaluate(() => !!window.__app), true, 'MiniBrowser Exit must leave Work running');
    console.log('Staged live handoff, recovery, release, Work terminal MCP and MiniBrowser Exit passed.');
  } finally {
    await electron?.close();
    server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
