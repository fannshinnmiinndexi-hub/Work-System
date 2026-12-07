'use strict';
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function run() {
  const root = path.resolve(__dirname, '../..');
  const temp = path.join(root, '.cache');
  fs.mkdirSync(temp, { recursive: true });
  const fixture = require('../../scripts/test-runtime.cjs').newRuntimeFixture('dev-server-config-');
  const workspace = path.join(fixture, 'workspace');
  fs.mkdirSync(path.join(workspace, '.claude'), { recursive: true });
  const legacy = path.join(workspace, '.claude', 'launch.json');
  const old = '{"configurations":[{"name":"Legacy config","port":23456}]}';
  fs.writeFileSync(legacy, old);
  const env = { ...process.env, WORK_USER_DATA: path.join(fixture, 'userdata') };
  env.ELECTRON_NO_ATTACH_CONSOLE = '1';
  const stage = require('../../scripts/test-runtime.cjs').copyTestRuntime(path.join(fixture, 'app'));
  const app = await _electron.launch({ executablePath: path.join(stage, 'Work.exe'), args: [ `--workspace=${path.join(fixture, 'absent')}`], cwd: fixture, env });
  try {
    // The host also opens hidden helper windows; take Work's own.
    const work = app.windows().find((w) => w.url().includes('dist-renderer')) || await app.waitForEvent('window', { predicate: (w) => w.url().includes('dist-renderer') });
    await work.getByRole('button', { name: 'Toggle browser' }).click();
    await work.locator('.srv-foot').waitFor();
    assert.equal(await work.locator('.srv-error').count(), 0);
    assert.equal(await work.locator('.srv-edit').count(), 0);
    const address = work.getByPlaceholder('Enter address', { exact: true });
    await address.fill('this must not be sent to a search engine');
    await address.press('Enter');
    await work.getByText('Enter a website address.', { exact: true }).waitFor();
    assert.equal(await address.inputValue(), 'this must not be sent to a search engine');
    assert.equal(await work.evaluate(() => window.__app.browser.active.url), 'about:blank');
    await work.evaluate(folder => window.__app.files.openRoot(folder), workspace);
    // .claude/launch.json alone: its servers are listed, and its link opens it without creating .work.
    const claudeEdit = work.getByRole('link', { name: '.claude/launch.json' });
    await claudeEdit.waitFor();
    await work.getByText('Legacy config', { exact: true }).waitFor();
    await claudeEdit.click();
    const launchFile = path.join(workspace, '.work', 'launch.json');
    await work.waitForFunction(() => /[\\/]\.claude[\\/]launch\.json$/.test(window.__app.files.active?.path || window.__app.files.active?.file || ''));
    assert.equal(fs.existsSync(launchFile), false);
    assert.equal(fs.readFileSync(legacy, 'utf8'), old);
    // Both files: both lists show, both links show, and .work wins a shared name.
    fs.mkdirSync(path.dirname(launchFile), { recursive: true });
    fs.writeFileSync(launchFile, '{"configurations":[{"name":"Work config","port":23457},{"name":"Legacy config","port":23458}]}');
    await work.getByText('Work config', { exact: true }).waitFor();
    await work.getByRole('link', { name: '.work/launch.json' }).waitFor();
    await work.getByText(':23458', { exact: true }).waitFor();
    assert.equal(await work.getByText('Legacy config', { exact: true }).count(), 1);
    // A broken .work file shows its error, and .claude's servers stay listed.
    fs.writeFileSync(launchFile, '{');
    await work.locator('.srv-error').waitFor();
    await work.getByText(':23456', { exact: true }).waitFor();
    assert.equal(fs.readFileSync(legacy, 'utf8'), old);
    console.log('Work dev server config passed: quiet empty tab, .work and .claude read together (.work first), links to each, real parse errors, .claude file unchanged.');
  } finally {
    await app.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
