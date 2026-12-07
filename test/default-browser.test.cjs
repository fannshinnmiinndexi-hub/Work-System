'use strict';
// Uses a local mock login and a fake desktop handler. No registry change, real
// account or real external launch. Run after staging the disposable runtime.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright-core');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const callback = 'codex://oauth_callback?code=a%2Bb&state=fixture';
async function until(check, message) {
  const deadline = Date.now() + 10000;
  do {
    const result = await check();
    if (result) return result;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function run() {
  const fixture = newRuntimeFixture('default-browser-');
  const cwd = copyTestRuntime(path.join(fixture, 'app'));
  const exe = path.join(cwd, 'Mini Browser.exe');
  const env = { ...process.env, MINI_BROWSER_TEST: '0', WORK_USER_DATA: path.join(fixture, 'work-data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: callback }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>Fixture login</title><a id="open" href="' + callback.replaceAll('&', '&amp;') + '">Open app</a>');
  }).listen(0, '127.0.0.1');
  let app;
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const login = base + '/login?state=a%2Bb#return';
    app = await _electron.launch({ executablePath: exe, cwd, env, args: ['--open-url', '--', login] });
    const shell = await app.firstWindow();
    const state = () => shell.evaluate(() => window.miniBrowser.getState());
    await until(async () => (await state()).url === login, 'Cold URL launch did not open login');
    const target = base + '/next?state=with%20space&second=1';
    const second = spawn(exe, ['--open-url', '--', target], { cwd, env });
    assert.equal((await once(second, 'exit'))[0], 0);
    await until(async () => (await state()).url === target, 'Second URL launch did not navigate');
    assert.ok((await state()).tabs.some(tab => tab.url === login), 'Existing login tab was kept');
    console.log('PASS: cold and second URL launches keep exact OAuth URLs.');

    await app.evaluate(({ app, dialog, shell }) => {
      globalThis.__externalTest = { prompts: [], opens: [] };
      app.getApplicationNameForProtocol = scheme => scheme === 'codex:' ? 'Fixture Codex' : '';
      dialog.showMessageBox = (_parent, opts) => new Promise(resolve => {
        globalThis.__externalTest.prompts.push(opts);
        globalThis.__externalTest.answer = response => resolve({ response });
      });
      shell.openExternal = async url => { globalThis.__externalTest.opens.push(url); };
    });
    const control = async code => {
      const current = await state();
      const index = current.tabs.findIndex(tab => tab.id === current.activeTabId);
      return app.evaluate(({ BrowserWindow }, { code, index }) => {
        const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === 'mini://app/index.html');
        return win.contentView.children.filter(view => !view.browserChrome)[index].webContents.executeJavaScript(code, true);
      }, { code, index });
    };
    const result = () => app.evaluate(() => {
      const { prompts, opens } = globalThis.__externalTest;
      return { prompts, opens };
    });
    const reply = response => app.evaluate((_electron, response) => globalThis.__externalTest.answer(response), response);
    await control("document.querySelector('#open').click()");
    await until(async () => (await result()).prompts.length === 1, 'Direct scheme link did not ask');
    assert.deepEqual((await result()).opens, []);
    const prompt = (await result()).prompts[0];
    assert.equal(prompt.defaultId, 0);
    assert.match(prompt.detail, new RegExp(base.replaceAll('.', '\\.')));
    assert.ok(!JSON.stringify(prompt).includes('code='));
    await reply(0);
    await delay(2600);
    assert.deepEqual((await result()).opens, []);

    await control("location.href = '/redirect'; void 0");
    await until(async () => (await result()).prompts.length === 2, 'Login redirect did not ask');
    assert.deepEqual((await result()).opens, []);
    await reply(1);
    await until(async () => (await result()).opens.length === 1, 'Approved login callback was not handed off');
    assert.deepEqual((await result()).opens, [callback]);
    await delay(2600);
    await control("location.href = 'ms-settings:defaultapps'; void 0");
    await delay(400);
    assert.equal((await result()).prompts.length, 2);
    assert.deepEqual((await result()).opens, [callback], 'Windows settings cannot be opened by a website');
    console.log('PASS: app links ask; Cancel blocks, approval preserves the callback, and OS links are denied.');
  } finally {
    await app?.close();
    server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
