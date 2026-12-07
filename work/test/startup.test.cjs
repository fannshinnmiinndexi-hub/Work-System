'use strict';
// Staged app only. No installed apps or real workspace. --bench records fresh launches.
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { copyTestRuntime, newRuntimeFixture } = require('../../scripts/test-runtime.cjs');

const cache = path.resolve(__dirname, '../../.cache');
const fixture = newRuntimeFixture('work-startup-');
const exe = path.join(copyTestRuntime(path.join(fixture, 'app')), 'Work.exe');
const workspace = path.join(fixture, 'workspace');
fs.mkdirSync(workspace);
const file = path.join(workspace, 'Note.md');
const secondFile = path.join(workspace, 'Second.txt');
fs.writeFileSync(file, '# First file\n\nA disposable note.\n');
fs.writeFileSync(secondFile, 'Original second file');
const bench = process.argv.includes('--bench');

async function run(i) {
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(),
    WORK_USER_DATA: path.join(fixture, 'work-data-' + i), ELECTRON_NO_ATTACH_CONSOLE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const began = performance.now();
  const app = await electron.launch({ executablePath: exe, args: [`--workspace=${workspace}`], cwd: fixture, env });
  const child = app.process();
  try {
    const work = await app.firstWindow();
    const row = work.locator('.tree-row').getByText('Note.md', { exact: true });
    await row.waitFor();
    const tree = performance.now() - began;
    const editorExists = () => work.evaluate(() => !!window.__app?.files.editor);
    if (!bench) assert.equal(await editorExists(), false, 'the file tree works without an editor');
    const clickAt = performance.now();
    await row.click();
    await work.locator('.md-preview h1').getByText('First file', { exact: true }).waitFor();
    const preview = performance.now() - clickAt;
    if (!bench) {
      assert.equal(await editorExists(), false, 'reading Markdown still does not load Monaco');
      // Clean previews follow changes even before a model has been created.
      fs.writeFileSync(file, '# Updated from disk\n');
      await work.locator('.md-preview h1').getByText('Updated from disk', { exact: true }).waitFor();
    }
    const sourceAt = performance.now();
    await work.locator('button[title="Show source"]').click();
    await work.locator('.monaco-editor .view-lines').waitFor();
    const source = performance.now() - sourceAt;
    if (!bench) {
      const before = await work.evaluate(() => window.__app.files.active.model.getValue());
      assert.equal(before, '# Updated from disk\n');
      await work.evaluate(() => window.__app.files.active.model.setValue('# Edited in Work\n'));
      fs.writeFileSync(file, '# Another external edit\n');
      await work.waitForFunction(() => window.__app.files.active.warned);
      await work.keyboard.press('Control+s');
      const choose = label => work.getByRole('dialog', { name: 'File changed on disk' }).getByRole('button', { name: label, exact: true }).click();
      await choose('Compare');
      await work.getByRole('dialog', { name: 'Compare changes' }).getByRole('button', { name: 'Back' }).click();
      const copy = file + '.copy';
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath }); }, copy);
      await choose('Save a copy');
      await work.waitForFunction(() => !window.__app.files.active.saving);
      assert.equal(fs.readFileSync(copy, 'utf8'), '# Edited in Work\n');
      fs.unlinkSync(copy);
      assert.equal(fs.readFileSync(file, 'utf8'), '# Another external edit\n');
      await work.evaluate(() => { window.__app.files.save(); });
      await choose('Cancel');
      await work.waitForFunction(() => !window.__app.files.active.saving);
      await work.evaluate(() => { window.__app.files.save(); });
      await work.getByRole('dialog', { name: 'File changed on disk' }).waitFor();
      fs.writeFileSync(file, '# A newer version while choosing\n');
      await choose('Overwrite');
      // The confirmation authorized only the version we saw. A new change needs a new choice.
      await choose('Overwrite');
      await work.waitForFunction(() => window.__app.files.active.dirty === false);
      assert.equal(fs.readFileSync(file, 'utf8'), '# Edited in Work\n');
      await work.locator('button[title="Show preview"]').click();
      await work.locator('.md-preview h1').getByText('Edited in Work', { exact: true }).waitFor();
      await checkClose(app, work, i === 0 ? 'Save' : 'Discard');
    }
    return { tree: Math.round(tree), preview: Math.round(preview), source: Math.round(source) };
  } finally { if (child.exitCode === null && child.signalCode === null && app.windows().length) await app.close(); }
}

async function checkClose(app, work, choice) {
  await app.evaluate(({ dialog }, choice) => {
    globalThis.closePrompts = [];
    const choices = ['Cancel', choice];
    dialog.showMessageBox = async (_win, options) => {
      globalThis.closePrompts.push(options);
      return { response: options.buttons.indexOf(choices.shift()) };
    };
  }, choice);
  await work.evaluate(async secondFile => {
    const panel = window.__app.files;
    panel.active.model.setValue('# Unsaved first file\n');
    await panel.openFile(secondFile, 1, true);
    panel.active.model.setValue('Unsaved second file');
  }, secondFile);
  await work.getByRole('button', { name: 'Close', exact: true }).click();
  await work.waitForFunction(() => window.__app.confirmingClose === false);
  assert.equal(await work.evaluate(() => window.__app.files.tabs.filter(t => t.dirty).length), 2);
  assert.equal(fs.readFileSync(file, 'utf8'), '# Edited in Work\n', 'Cancel keeps both edits in the window');
  const prompts = await app.evaluate(() => globalThis.closePrompts);
  assert.equal(prompts.length, 1);
  assert.deepEqual(prompts[0].buttons, ['Save', 'Discard', 'Cancel']);
  assert.ok(prompts[0].detail.includes(file) && prompts[0].detail.includes(secondFile));
  const closed = work.waitForEvent('close', { timeout: 10000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Work').close()).catch(error => {
    if (!work.isClosed()) throw error;
  });
  await closed;
  assert.equal(fs.readFileSync(file, 'utf8'), choice === 'Save' ? '# Unsaved first file\n' : '# Edited in Work\n');
  assert.equal(fs.readFileSync(secondFile, 'utf8'), choice === 'Save' ? 'Unsaved second file' : 'Original second file');
  fs.writeFileSync(file, '# First file\n');
  fs.writeFileSync(secondFile, 'Original second file');
}

(async () => {
  const samples = [];
  for (let i = 0; i < (bench ? 5 : 2); i++) {
    const sample = await run(i);
    samples.push(sample);
    if (bench) console.log(sample);
  }
  if (bench) console.log('Median ms:', Object.fromEntries(Object.keys(samples[0]).map(k => [k, samples.map(s => s[k]).sort((a, b) => a - b)[2]])));
  else console.log('PASS: Work lazy editor, reload, conflict comparison, save-copy and guarded overwrite, and Save, Discard, and Cancel on window close.');
})().catch(e => { console.error(e); process.exitCode = 1; });
