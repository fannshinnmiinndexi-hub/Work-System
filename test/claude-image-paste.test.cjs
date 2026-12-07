'use strict';
// Opt-in local smoke test: WORK_TEST_CLAUDE_EXE points to a native Windows
// Claude CLI. Uses a disposable home, a loopback API endpoint, a sample PNG,
// and an Electron ClipboardItem. Never reads/writes the user's OS clipboard
// or sends a draft. Stage the app first.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

async function run() {
  const cli = process.env.WORK_TEST_CLAUDE_EXE;
  assert.ok(cli && path.isAbsolute(cli) && path.basename(cli).toLowerCase() === 'claude.exe', 'Set WORK_TEST_CLAUDE_EXE');
  const root = newRuntimeFixture('claude-image-');
  const runtime = copyTestRuntime(path.join(root, 'app'));
  const home = path.join(root, 'home with spaces'), config = path.join(home, 'config'), project = path.join(root, 'project');
  fs.mkdirSync(config, { recursive: true });
  execFileSync('git', ['init', '--quiet', project]);
  const normalized = project.replaceAll('\\', '/');
  fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, customApiKeyResponses: { approved: ['sk-ant-fixture'] },
    projects: Object.fromEntries([project, normalized, normalized.toLowerCase()].map(key => [key, { hasTrustDialogAccepted: true }])),
  }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(systemroot|windir|comspec|pathext|programfiles(?:\(x86\))?|processor_architecture)$/i.test(k)));
  Object.assign(env, {
    Path: path.dirname(cli) + ';' + process.env.Path, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, CLAUDE_CONFIG_DIR: config, WORK_USER_DATA: path.join(root, 'work-data'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ANTHROPIC_API_KEY: 'sk-ant-fixture',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', CLAUDE_WORKSPACE_SHELL: 'powershell.exe', ELECTRON_NO_ATTACH_CONSOLE: '1',
  });
  const electron = await _electron.launch({ executablePath: path.join(runtime, 'Work.exe'), args: [project], cwd: runtime, env });
  try {
    const page = await electron.firstWindow();
    await page.waitForFunction(() => !!window.__app?.terminal);
    const png = fs.readFileSync(path.join(__dirname, '../work/build/work-icon-v3.png')).toString('base64');
    await electron.evaluate(({ clipboard, ClipboardItem }, bytes) => {
      const item = new ClipboardItem({ 'image/png': new Blob([Buffer.from(bytes, 'base64')], { type: 'image/png' }) });
      clipboard.read = async () => [item];
      clipboard.has = async () => false;
      clipboard.readText = async () => 'text-only fixture';
    }, png);
    await page.evaluate(() => window.__app.addPanel('terminal'));
    for (const managed of [false, true]) {
      if (managed) {
        await page.evaluate(async () => {
          const { catalog, presets } = await window.cw.claudeManager.load();
          const full = presets.find(p => p.id === 'full');
          await window.__app.terminal.add({ title: 'Claude', claudeSession: true, launch: size =>
            window.cw.claudeManager.launch({ ...full, preset: 'full', tools: catalog.tools.map(t => t.id) }, size) });
        });
      } else {
        await page.waitForFunction(() => window.__app.terminal.active?.ptyId);
        await page.evaluate(() => window.cw.pty.write(window.__app.terminal.active.ptyId, 'claude.exe --bare\r'));
      }
      await page.waitForFunction(() => {
        const panel = window.__app.terminal, tab = panel.active;
        return tab && panel.findInput(tab) && panel.claudeImagePrompt(tab);
      }, null, { timeout: 10000 });
      await page.evaluate(() => window.__app.terminal.focus());
      const screenHas = async text => page.waitForFunction(expected => {
        const t = window.__app.terminal.active.term, b = t.buffer.active;
        return Array.from({ length: t.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString())
          .some(line => line?.includes(expected));
      }, text, { timeout: 10000 });
      await page.keyboard.press('Control+Shift+V');
      await screenHas('text-only fixture');
      for (const [n, key] of ['Control+V', 'Alt+V'].entries()) {
        const start = Date.now();
        await page.keyboard.press(key);
        await screenHas('[Image #' + (n + 1) + ']');
        console.log((managed ? 'Manager' : 'Shell') + ' ' + key + ': chip in ' + (Date.now() - start) + ' ms');
      }
      const copies = () => fs.readdirSync(home).filter(name => /^work-paste-.*\.png$/.test(name));
      assert.equal(copies().length, 2);
      await page.evaluate(() => { const p = window.__app.terminal; p.remove(p.active); });
      await page.waitForTimeout(250);
      assert.deepEqual(copies(), [], 'Closing the tab removes its PNGs');
    }
  } catch (error) {
    const page = electron.windows()[0];
    if (page) console.error(await page.evaluate(() => {
      const t = window.__app?.terminal?.active?.term;
      return t && Array.from({ length: t.rows }, (_, i) => t.buffer.active.getLine(t.buffer.active.viewportY + i)?.translateToString(true)).join('\n');
    }).catch(() => 'Window closed'));
    throw error;
  } finally { await electron.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
