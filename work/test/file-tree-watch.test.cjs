'use strict';
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { copyTestRuntime } = require('../../scripts/test-runtime.cjs');

async function run() {
  const root = path.resolve(__dirname, '../..');
  const fixture = require('../../scripts/test-runtime.cjs').newRuntimeFixture('file-tree-watch-');
  const workspace = path.join(fixture, 'workspace');
  const dirs = Array.from({ length: 24 }, (_, i) => path.join(workspace, 'branch-' + i));
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 32; i++) fs.writeFileSync(path.join(dir, 'file-' + i + '.txt'), 'seed');
  }
  const collapsed = path.join(workspace, 'collapsed');
  fs.mkdirSync(collapsed);
  const exe = path.join(copyTestRuntime(path.join(fixture, 'app')), 'Work.exe');
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(),
    WORK_USER_DATA: path.join(fixture, 'work-data'), ELECTRON_NO_ATTACH_CONSOLE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: exe, args: [`--workspace=${workspace}`], cwd: fixture, env });
  try {
    const work = await app.firstWindow();
    await work.waitForFunction(() => window.__app?.files?.root && document.querySelector('.tree-row.root'));
    const row = file => work.locator('.tree-row').getByText(file, { exact: true });
    const setup = await work.evaluate(async branches => {
      const files = window.__app.files;
      window.__treeReads = [];
      const read = files.readTreeEntries.bind(files);
      files.readTreeEntries = dir => { window.__treeReads.push(dir); return read(dir); };
      for (const dir of branches) files.expanded.add(dir);
      await files.refreshTree();
      window.__stableRow = [...files.treeEl.querySelectorAll('.tree-row')].find(r => r.dataset.path.startsWith(branches[23] + '\\') && r.dataset.path.endsWith('file-0.txt'));
      return window.__treeReads.splice(0);
    }, dirs);
    assert.equal(setup.length, 25, 'the full tree opens the root and 24 expanded directories');
    await work.waitForFunction(() => window.__stableRow?.isConnected);

    // A real burst from outside Work: only two expanded branches are read.
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dirs[0], 'added-' + i + '.txt'), 'x');
    fs.renameSync(path.join(dirs[1], 'file-1.txt'), path.join(dirs[0], 'moved.txt'));
    await row('moved.txt').waitFor({ state: 'attached' });
    await work.waitForFunction(file => ![...document.querySelectorAll('.tree-row[data-path]')].some(r => r.dataset.path === file), path.join(dirs[1], 'file-1.txt'));
    const reads = await work.evaluate(() => {
      if (!window.__stableRow.isConnected) throw new Error('An untouched branch was rebuilt');
      return window.__treeReads.splice(0);
    });
    assert.deepEqual([...new Set(reads)].sort(), dirs.slice(0, 2).sort());
    assert.ok(reads.length <= 4, 'only affected branches read, even if Windows split the burst');
    assert.equal(await row('added-19.txt').count(), 1);

    // A closed branch needs no tree I/O. It is still in the filename filter after the change.
    const filter = work.getByPlaceholder('Filter, ? to search in files, or a full path');
    await filter.fill('not an existing file');
    await work.getByText('No matching files').waitFor();
    await filter.fill('');
    await work.waitForSelector('.tree-row.root', { state: 'attached' });
    await work.evaluate(() => { window.__treeReads.length = 0; });
    fs.writeFileSync(path.join(collapsed, 'not-yet-visible.txt'), 'hidden');
    await work.waitForFunction(() => window.__app.files.allFiles === null && !window.__app.files.changed?.size);
    assert.equal(await work.evaluate(() => window.__treeReads.length), 0);
    await filter.fill('not-yet-visible');
    await row('not-yet-visible.txt').waitFor();
    await filter.fill('');
    await work.waitForSelector('.tree-row.root', { state: 'attached' });
    await row('collapsed').click();
    await row('not-yet-visible.txt').waitFor();
    console.log(`PASS: watcher burst used ${reads.length} reads of 2 branches, versus ${setup.length} for a full refresh; untouched rows stayed mounted, closed folders and the filename filter stayed current.`);
  } finally { await app.close(); }
}

run().catch(e => { console.error(e); process.exitCode = 1; });
