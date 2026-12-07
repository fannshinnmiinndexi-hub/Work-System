'use strict';
// Only fixture files; does not change any Windows associations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright-core');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

async function until(check, message) {
  const deadline = Date.now() + 12000;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function run() {
  const fixture = newRuntimeFixture('local-files-');
  const cwd = copyTestRuntime(path.join(fixture, 'app'));
  const html = path.join(fixture, 'Test page #1.html');
  const notes = path.join(fixture, 'read me.md');
  const image = path.join(fixture, 'image.svg');
  const large = path.join(fixture, 'large.log');
  const pdf = path.join(fixture, 'document.pdf');
  fs.writeFileSync(html, '<!doctype html><title>Local test page</title><h1>MiniBrowser PDF fixture</h1><p>Search this fixture.</p>');
  fs.writeFileSync(notes, '# Local Markdown\n\n- **Bold item**\n\n<script>self.unwanted = true;</script>\n\n![Remote image](https://not-a-real-host.invalid/image.png)');
  fs.writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>self.unwanted = true;</script><circle cx="5" cy="5" r="4"/></svg>');
  fs.writeFileSync(large, 'first line\n' + 'x'.repeat(2 * 1024 * 1024) + '\nDONTREAD');
  const exe = path.join(cwd, 'Mini Browser.exe');
  const env = { ...process.env, MINI_BROWSER_TEST: '0', WORK_USER_DATA: path.join(fixture, 'work-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: exe, cwd, env, args: ['--open-file', '--', html] });
  try {
    const shell = await until(() => app.windows().find(page => page.url() === 'mini://app/index.html'), 'Browser chrome did not load');
    const state = () => shell.evaluate(() => window.miniBrowser.getState());
    const load = file => until(async () => {
      const s = await state();
      return s.url === pathToFileURL(file).href && s.mode === 'page' && !s.loading;
    }, 'Did not display ' + path.basename(file));
    const launch = async file => {
      const second = spawn(exe, ['--open-file', '--', file], { cwd, env });
      assert.equal((await once(second, 'exit'))[0], 0);
      await load(file);
    };
    const pageAction = async (file, action) => app.evaluate(async ({ webContents }, { url, action }) => {
      const content = webContents.getAllWebContents().find(c => c.getURL() === url);
      if (!content) return null;
      if (action === 'pdf') return (await content.printToPDF({})).toString('base64');
      if (action === 'frames') return content.mainFrame.framesInSubtree.map(frame => frame.url);
      return content.executeJavaScript(action);
    }, { url: pathToFileURL(file).href, action });
    await load(html);
    const printed = await pageAction(html, 'pdf');
    fs.writeFileSync(pdf, Buffer.from(printed, 'base64'));
    await launch(notes);
    assert.deepEqual(await pageAction(notes, "[document.querySelector('h1').textContent, document.querySelector('strong').textContent, document.images.length, typeof self.unwanted]"),
      ['Local Markdown', 'Bold item', 0, 'undefined']);
    assert.ok((await state()).tabs.some(tab => tab.url === pathToFileURL(html).href));
    await launch(image);
    assert.equal(await pageAction(image, "document.querySelector('circle')?.getAttribute('r')"), '4');
    assert.equal(await pageAction(image, 'typeof self.unwanted'), 'undefined');

    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, large);
    await app.evaluate(({ webContents }, url) => {
      const content = webContents.getAllWebContents().find(c => c.getURL() === url);
      content.focus();
      content.sendInputEvent({ type: 'keyDown', keyCode: 'O', modifiers: ['control'] });
      content.sendInputEvent({ type: 'keyUp', keyCode: 'O', modifiers: ['control'] });
    }, pathToFileURL(image).href);
    await load(large);
    assert.deepEqual(await pageAction(large, "[document.body.textContent.includes('Preview limited to the first 2 MiB.'), document.body.textContent.includes('DONTREAD')]"), [true, false]);

    await shell.evaluate(() => window.miniBrowser.newTab());
    const startPage = shell.locator('#welcome');
    await startPage.waitFor();
    assert.equal(await startPage.getByText('Open a file or drop it here').count(), 0);
    const bounds = await startPage.boundingBox();
    // Chromium generates a real file-bearing DropEvent from an OS-style drag.
    const cdp = await shell.context().newCDPSession(shell);
    const data = { items: [], files: [pdf], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: bounds.x + 10, y: bounds.y + 10, data });

    await load(pdf);
    const pdfFrame = await until(async () => (await pageAction(pdf, 'frames'))?.find(url => url.startsWith('chrome-extension:')), 'Chromium PDF viewer did not load');
    const inspectPdf = async code => app.evaluate(async ({ webContents }, { url, frameUrl, code }) => {
      const content = webContents.getAllWebContents().find(c => c.getURL() === url);
      const frame = content?.mainFrame.framesInSubtree.find(f => f.url === frameUrl);
      return frame?.executeJavaScript(code);
    }, { url: pathToFileURL(pdf).href, frameUrl: pdfFrame, code });
    await until(() => inspectPdf("document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('#toolbar')?.matches(':not([loading_])')"), 'PDF viewer did not finish loading');
    const controls = await inspectPdf("Array.from(document.querySelector('pdf-viewer').shadowRoot.querySelector('#toolbar').shadowRoot.querySelectorAll('cr-icon-button')).map(el => el.getAttribute('aria-label'))");
    assert.ok(controls.includes('Print') && controls.includes('Zoom in') && controls.includes('Zoom out'));
    await shell.evaluate(async () => {
      await window.miniBrowser.find('open');
      await window.miniBrowser.find('text', 'Search this fixture');
    });
    await until(async () => (await state()).find.matches > 0, 'Did not find text in the PDF');
    console.log('PASS: cold/warm local files, native picker, a trusted file drop, rendered Markdown, safe SVG, bounded logs, PDF search, and PDF zoom/print controls.');
  } finally { await app.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
