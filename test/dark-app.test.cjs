'use strict';
// Dark pages: no white while a page loads, in tabs, pop-ups and new windows; light again when turned off.
const electron = require('./electron-driver.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const source = fs.realpathSync(process.argv[2] || path.join(root, '.cache', 'test-app', 'Mini Browser.exe'));
assert.ok(source.startsWith(root + path.sep));
const fixture = require('../scripts/test-runtime.cjs').newRuntimeFixture('dark-');
const temp = path.join(root, '.cache', 'tmp');
fs.mkdirSync(temp, { recursive: true });
fs.cpSync(path.dirname(source), fixture, { recursive: true, filter: file => {
  const relative = path.relative(path.dirname(source), file);
  return relative.split(path.sep)[0] !== '.mini-browser' && relative !== path.join('resources', 'installed.flag');
} });
const themes = require('../src/themes.cjs');
const DARK = themes.palette('mini', true).page.toUpperCase();
let application, shell;
const server = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html');
  // A page with no colours of its own, which starts its body only after a while.
  const page = '<!doctype html><title>Plain</title><p>Plain page</p><a id="open" href="#" onclick="window.open(\'/popup\', \'\', \'width=420,height=320\'); return false" style="display:block;width:300px;height:80px">Open pop-up</a>';
  if (request.url === '/slow') { response.write('<!doctype html>'); setTimeout(() => response.end(page), 2500); return; }
  response.end(page);
});
async function poll(check, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 80)); }
  throw new Error('Timed out: ' + label);
}
const state = () => shell.evaluate(() => window.miniBrowser.getState());
const call = (method, ...args) => shell.evaluate(({ method, args }) => window.miniBrowser[method](...args), { method, args });
const activeIndex = async () => { const s = await state(); return s.tabs.findIndex(tab => tab.id === s.activeTabId); };
async function launch() {
  const env = { ...process.env, WORK_USER_DATA: path.join(fixture, 'work-data'), MINI_BROWSER_TEST: '0', TEMP: temp, TMP: temp };
  application = await electron.launch({ executablePath: path.join(fixture, 'Mini Browser.exe'), cwd: root, env });
  shell = await application.firstWindow(); await shell.waitForURL('mini://app/index.html');
  await poll(async () => !!(await state()).activeProfile, 'shell ready');
  // Record the colour each page view is given.
  await application.evaluate(({ WebContentsView }) => {
    global.viewColours = new Map();
    const set = WebContentsView.prototype.setBackgroundColor;
    WebContentsView.prototype.setBackgroundColor = function (colour) { global.viewColours.set(this.webContents.id, colour); return set.call(this, colour); };
  });
}
const viewColour = async () => application.evaluate(({ BrowserWindow }, { id, index }) => {
  const view = BrowserWindow.fromId(id).contentView.children.filter(view => !view.browserChrome)[index];
  return global.viewColours.get(view.webContents.id);
}, { id: shell.id, index: await activeIndex() });
const inPage = async code => application.evaluate(({ BrowserWindow }, { id, index, code }) =>
  BrowserWindow.fromId(id).contentView.children.filter(view => !view.browserChrome)[index].webContents.executeJavaScript(code, true), { id: shell.id, index: await activeIndex(), code });
async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await launch();
    if (!(await state()).pageDark) await call('pageDark');
    await poll(async () => (await state()).pageDark, 'dark pages on');
    assert.equal(await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).getBackgroundColor(), shell.id), DARK);
    // One choice for both apps: MiniBrowser's button sets Work's theme too.
    const workTheme = () => { try { return JSON.parse(fs.readFileSync(path.join(fixture, 'work-data', 'state.json'), 'utf8')).theme; } catch { return undefined; } };
    await poll(async () => workTheme() === 'dark', 'Work follows dark');
    console.log('PASS: dark in MiniBrowser is dark in Work');
    // Dark is Work's greys in MiniBrowser too: its bars and menus use the shared dark colours.
    const dark = themes.palette('mini', true).vars;
    const rgb = (h) => 'rgb(' + [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ') + ')';
    assert.equal(await shell.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).backgroundColor), rgb(dark['--bg']));
    console.log('PASS: MiniBrowser dark uses the shared dark greys');

    // A new tab whose page is slow: its view is dark from the start, and the page is dark while it loads.
    await call('newTab');
    assert.equal((await call('navigate', base + '/slow')).ok, true);
    assert.equal((await viewColour())?.toUpperCase(), DARK, 'a new tab view is dark before the page paints');
    await poll(async () => (await state()).mode === 'page', 'slow page starts');
    await poll(async () => (await inPage('matchMedia("(prefers-color-scheme: dark)").matches').catch(() => false)), 'slow page prefers dark while loading');
    await poll(async () => !(await state()).loading, 'slow page loads', 20000);
    console.log('PASS: a loading page shows the dark background, not white, and prefers dark before it finishes');

    // A pop-up opened from the page: dark window background and a dark page.
    const point = JSON.parse(await inPage('JSON.stringify((r => ({ x: Math.round(r.x + 40), y: Math.round(r.y + 20) }))(document.querySelector("#open").getBoundingClientRect()))'));
    const before = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    await application.evaluate(({ BrowserWindow }, { id, index, point }) => {
      const content = BrowserWindow.fromId(id).contentView.children.filter(view => !view.browserChrome)[index].webContents;
      content.focus();
      content.sendInputEvent({ type: 'mouseMove', ...point });
      content.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      content.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
    }, { id: shell.id, index: await activeIndex(), point });
    await poll(() => application.evaluate(({ BrowserWindow }, before) => BrowserWindow.getAllWindows().length > before, before), 'pop-up opens');
    const popup = await poll(() => application.evaluate(async ({ BrowserWindow }, id) => {
      const win = BrowserWindow.getAllWindows().find(win => win.getParentWindow()?.id === id);
      if (!win || win.webContents.isLoading() || !win.webContents.getURL().endsWith('/popup')) return null;
      return { background: win.getBackgroundColor(), dark: await win.webContents.executeJavaScript('matchMedia("(prefers-color-scheme: dark)").matches') };
    }, shell.id), 'pop-up loads');
    assert.equal(popup.background, DARK, 'pop-up window background is dark');
    assert.equal(popup.dark, true, 'pop-up page prefers dark');
    console.log('PASS: pop-ups from a page get the dark background and dark pages');

    // A new window (a tab dragged out) starts dark.
    const firstTab = (await state()).tabs[0].id;
    const drag = await shell.evaluate(id => window.miniBrowser.startTabDrag(id), firstTab);
    assert.equal(drag.ok, true);
    await application.evaluate(({ screen, BrowserWindow }, id) => {
      const bounds = BrowserWindow.fromId(id).getBounds();
      screen.getCursorScreenPoint = () => ({ x: bounds.x + bounds.width + 200, y: bounds.y + 100 });
    }, shell.id);
    await shell.evaluate(token => window.miniBrowser.endTabDrag(token, false), drag.token);
    const second = await poll(() => application.evaluate(({ BrowserWindow }, id) => {
      const win = BrowserWindow.getAllWindows().find(win => win.id !== id && !win.getParentWindow() && win.webContents.getURL() === 'mini://app/index.html');
      return win && win.isVisible() && { id: win.id, background: win.getBackgroundColor() };
    }, shell.id), 'second window shows');
    assert.equal(second.background, DARK);
    assert.equal(await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.executeJavaScript('document.documentElement.classList.contains("dark")'), second.id), true, 'the new window is dark when it shows');
    console.log('PASS: a new window is dark from its first frame');

    // Turning dark pages off makes views, pop-ups and windows light again.
    await call('pageDark');
    await poll(async () => !(await state()).pageDark, 'dark pages off');
    assert.equal((await viewColour())?.toUpperCase(), '#FFFFFF');
    await poll(() => application.evaluate(({ BrowserWindow }, id) => {
      const popup = BrowserWindow.getAllWindows().find(win => win.getParentWindow()?.id === id);
      return BrowserWindow.fromId(id).getBackgroundColor() === '#FFFFFF' && popup?.getBackgroundColor() === '#FFFFFF';
    }, shell.id), 'light backgrounds again');
    assert.equal(await inPage('matchMedia("(prefers-color-scheme: dark)").matches'), false);
    assert.equal(workTheme(), 'light', 'Work follows light');
    console.log('PASS: light pages restore white backgrounds in tabs, pop-ups and windows');
  } finally {
    if (application) await application.close();
    await new Promise(resolve => server.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
