'use strict';
// Dreaming in the test runtime, on the fake memory system (dreaming/test/fixture) and disposable
// data: it opens alone, every view loads, what you open goes in the Detail panel, writes reach the
// memory program, the light/dark choice is the shared one, the layout and tabs come back, Work's
// Start Dreaming opens it, and closing Work leaves it open.
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const directory = copyTestRuntime(newRuntimeFixture('suite-dreaming-'));
const executablePath = path.join(directory, 'Dreaming.exe');
const temp = path.join(root, '.cache', 'tmp'); fs.mkdirSync(temp, { recursive: true });
const python = process.env.PYTHON || execFileSync('where', ['python'], { encoding: 'utf8' }).split(/\r?\n/).find(p => /python\.exe$/i.test(p) && !/WindowsApps/i.test(p));
assert.ok(python, 'Python on PATH (or PYTHON) for the fake memory');
const memory = fs.mkdtempSync(path.join(directory, 'dreaming-gui-'));
fs.cpSync(path.join(root, 'dreaming', 'test', 'fixture'), memory, { recursive: true });
fs.writeFileSync(path.join(memory, 'today-diary.txt'), ''); // Tonight has today's diary above the dream
const dreamsFolder = path.join(memory, 'dreams');
fs.mkdirSync(dreamsFolder, { recursive: true });
// A home folder of its own: with nothing saved, Dreaming opens the first memory the agents' hooks
// name, and the real home's hooks name the real memory.
const home = fs.mkdtempSync(path.join(directory, 'dreaming-home-'));
const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), TEMP: temp, TMP: temp,
  USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), GROK_HOME: path.join(home, '.grok') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.WORK_USER_DATA; // MINI_BROWSER_TEST gives this host's Work its own data.
const writes = () => { try { return fs.readFileSync(path.join(memory, 'writes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).call); } catch { return []; } };
const until = async (check, label, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await check()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('Timed out: ' + label); };
const shortThreadPreview = page => page.addStyleTag({ content: '.dg-detail { max-height: 180px; } .dg-tpage { padding-bottom: 230px; }' });
const threadAtBottom = page => page.locator('.dg-detail').evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1);

async function open(args, ready = true) {
  const app = await electron.launch({ executablePath, args, cwd: root, env });
  let page;
  await until(() => (page = app.windows().find(p => p.url().includes('dreaming/dist-renderer/index.html'))), 'Dreaming window');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.waitForSelector(ready ? '.tree-row[data-view]' : '#titlebar .tb-app');
  return { app, page, errors };
}

async function run() {
  // 1. Opens alone, on the memory it is given.
  let { app, page, errors } = await open([`--memory=${memory}`, `--python=${python}`]);
  try {
    assert.equal(await page.locator('.tree-row[data-view]').count(), 14, 'every view in the sidebar');
    assert.equal(await page.locator('#titlebar .tb-app').textContent(), 'Dreaming');
    assert.equal(await app.evaluate(({ app }) => app.getName && process.platform), 'win32');
    // A launch opens on Tonight, previewing last night's dream (not the diary above it); Levels opens on level 1.
    await page.waitForSelector('.dg-tonight .dg-row[data-kind="dream"].selected');
    assert.equal(await page.locator('.dg-tonight .dg-row[data-kind="file"]').count(), 1, 'the fixture has a diary above the dream');
    await page.waitForSelector('.tree-row[data-view="fixes"] .dg-badge');
    await page.click('.tree-row[data-view="levels"]');
    await page.waitForSelector('.dg-row[data-id]');
    assert.equal(await page.locator('.tree-row[data-view="fixes"] .dg-badge').textContent(), '1', 'the count after Fixes');

    const firstThreadPreview = await shortThreadPreview(page);
    await page.click('.tree-row[data-view="milestones"]');
    await page.waitForSelector('.dg-detail .dg-tpage');
    assert.equal(await page.locator('.dg-row.dir.selected').getAttribute('data-path'), await page.locator('.dg-row.dir').first().getAttribute('data-path'));
    assert.equal(await page.locator('.dg-ms').count(), 0, 'the default preview does not expand the rows');
    await until(() => threadAtBottom(page), 'the first thread auto-scrolls to the bottom when enabled');
    await page.waitForTimeout(150);
    await page.locator('.dg-detail').evaluate(el => { el.scrollTop = 0; });
    await page.click('.tree-row[data-view="levels"]');
    await page.click('.tree-row[data-view="milestones"]');
    await page.waitForSelector('.dg-detail .dg-tpage');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.dg-detail').evaluate(el => el.scrollTop), 0, 'returning does not replay the default scroll');
    await page.click('.tree-row[data-view="levels"]');
    await firstThreadPreview.evaluate(el => el.remove());

    // 2. Every view loads without a problem card.
    for (const view of ['tonight', 'levels', 'search', 'log', 'people', 'profile', 'diary', 'milestones', 'dreams', 'fixes', 'skipped', 'doctor', 'evaluate', 'settings']) {
      await page.click(`.tree-row[data-view="${view}"]`);
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.dg-view .empty-card .ico-x').count(), 0, `${view} loads`);
    }
    const noSuggestions = page.locator('.toast.show').filter({ hasText: /^No suggestions yet\.$/ });
    assert.equal(await noSuggestions.count(), 0, 'automatic suggestions checks stay quiet');
    for (const view of ['people', 'profile', 'milestones']) {
      await page.click(`.tree-row[data-view="${view}"]`);
      await page.getByRole('button', { name: /^Suggest/ }).click();
      await noSuggestions.waitFor({ state: 'visible' });
      await noSuggestions.waitFor({ state: 'hidden' });
    }

    // 2b. The life pages. Tonight: last night's dream, the latest milestones, the memories fading
    // (with their moons, as in Levels).
    const selectedView = () => page.locator('.tree-row.selected').textContent();
    await page.click('.tree-row[data-view="tonight"]');
    await page.waitForSelector('.dg-tonight .dg-row[data-kind="dream"]');
    // The real native menu, without displaying it or launching Explorer during the test.
    const openDreamsInExplorer = async selector => {
      await page.locator(selector).click({ button: 'right' });
      await until(() => app.evaluate(() => !!global.dreamsMenu), 'dreams context menu');
      assert.ok(await app.evaluate(() => {
        const item = global.dreamsMenu.items.find(item => item.label === 'Open dreams folder in Explorer');
        delete global.dreamsMenu;
        item?.click();
        return !!item;
      }), 'the menu offers the dreams folder');
    };
    await app.evaluate(({ Menu, shell }) => {
      const popup = Menu.prototype.popup, openPath = shell.openPath;
      global.dreamFolderOpens = [];
      Menu.prototype.popup = function () { global.dreamsMenu = this; };
      shell.openPath = async path => { global.dreamFolderOpens.push(path); return ''; };
      global.restoreDreamExplorer = () => { Menu.prototype.popup = popup; shell.openPath = openPath; };
    });
    try {
      await openDreamsInExplorer('.tree-row[data-view="dreams"]');
      assert.equal(await selectedView(), 'Tonight', 'right-click does not switch views');
      await page.click('.tree-row[data-view="dreams"]');
      await openDreamsInExplorer('.dg-row.dream[data-k="2026-11-21"]');
      await until(() => app.evaluate(() => global.dreamFolderOpens.length === 2), 'both Explorer actions');
      assert.deepEqual(await app.evaluate(() => global.dreamFolderOpens), [dreamsFolder, dreamsFolder], 'both menus open only the folder, not a file');
    } finally { await app.evaluate(() => global.restoreDreamExplorer()); }
    await page.click('.tree-row[data-view="tonight"]');
    assert.equal(await page.locator('.dg-tonight .dg-row[data-kind="thread"]').count(), 2, 'the latest milestones (two on 2026-11-21)');
    await page.waitForSelector('.dg-tonight .dg-row[data-kind="block"] .dg-moon');
    assert.equal(await page.locator('.dg-tonight .dg-row[data-kind="block"] .dg-moon').count(), 2, 'the fading blocks, each with its moon');
    await page.click('.tree-row[data-view="levels"]');
    await page.waitForSelector('.dg-row[data-id] .dg-recall .dg-moon');
    // Diary: the calendar; a day opens as a page; Right goes to the next day written, and the calendar follows.
    await page.click('.tree-row[data-view="diary"]');
    await page.waitForSelector('.dg-dday[data-key]');
    assert.equal(await page.locator('.dg-dday[data-key]').count(), 2, 'the two days written');
    assert.equal(await page.locator('.dg-diary [data-key="diary:README.md"]').count(), 0, 'About is no longer a calendar row');
    await page.locator('.phead .dg-actions').getByRole('button', { name: 'About the diary', exact: true }).click();
    await page.locator('.dg-detail .md-body').getByText('Write plainly about the day.').waitFor();
    assert.equal(await page.locator('.dg-detail-head .ptab.active .ptab-label').textContent(), 'About the diary');
    await page.click('.dg-dday[data-key="diary:2026-11-20-a-quiet-day.md"]');
    await until(async () => (await page.locator('.dg-detail .dg-page-title').textContent().catch(() => '')) === 'A quiet day', 'the day as a page');
    await page.keyboard.press('ArrowRight');
    await until(async () => (await page.locator('.dg-detail .dg-page-title').textContent().catch(() => '')) === 'The next day', 'Right: the next day');
    assert.equal(await page.locator('.dg-dday.selected').getAttribute('data-date'), '2026-11-21', 'the calendar follows');
    await page.click('.tree-row[data-view="profile"]');
    await page.click('.tree-row[data-view="diary"]');
    assert.equal(await page.locator('.dg-dday.selected').getAttribute('data-date'), '2026-11-21', 'Diary restores its chosen day');
    assert.equal(await page.locator('.dg-detail .dg-page-title').textContent(), 'The next day', 'the preview follows the restored calendar');
    // The page links to that day's milestones and that night's dream; a link takes the sidebar and the list with it.
    await page.waitForSelector('.dg-detail .dg-link[data-kind="dream"]');
    assert.equal(await page.locator('.dg-detail .dg-link[data-kind="thread"]').count(), 2, 'that day’s two milestones');
    await page.click('.dg-detail .dg-link[data-kind="thread"][data-title="First show"]');
    await until(async () => (await selectedView()) === 'Milestones', 'a milestone link goes to Milestones');
    const expand = page.getByRole('button', { name: 'Expand milestone rows' });
    await page.locator('.dg-row.dir.selected[data-path="drumming.md"]').waitFor();
    await page.waitForSelector('.dg-detail .dg-tpage');
    assert.equal(await expand.getAttribute('aria-pressed'), 'false', 'expand is off by default');
    assert.equal(await page.locator('.dg-ms').count(), 0, 'nested rows start closed even when following a milestone link');
    await expand.click();
    assert.equal(await expand.getAttribute('aria-pressed'), 'true');
    await until(async () => (await page.locator('.dg-ms.selected').getAttribute('data-title').catch(() => '')) === 'First show', 'the milestone selected');
    assert.equal(await page.locator('.dg-ms').count(), 2, 'only its thread laid out');
    await page.click('.tree-row[data-view="diary"]');
    await page.click('.tree-row[data-view="milestones"]');
    assert.equal(await expand.getAttribute('aria-pressed'), 'true', 'expand stays on within the same launch');
    assert.equal(await page.locator('.dg-ms.selected').getAttribute('data-title'), 'First show', 'the exact milestone stays selected on return');
    await expand.click();
    assert.equal(await page.locator('.dg-ms').count(), 0, 'turning expand off hides the rows');
    assert.equal(await page.locator('.dg-row.dir.selected').getAttribute('data-path'), 'drumming.md');
    assert.equal(await page.locator('.dg-detail .dg-page-title').textContent(), 'Drumming', 'collapse leaves the preview open');
    await expand.click();
    assert.equal(await page.locator('.dg-ms.selected').getAttribute('data-title'), 'First show', 'expand restores the linked milestone selection');

    const shortPreview = await shortThreadPreview(page);
    const scrollTop = () => page.locator('.dg-detail').evaluate(el => el.scrollTop);
    const atBottom = () => threadAtBottom(page);
    // One thread laid out at a time: another thread's row folds the first.
    await page.click('.dg-row.dir[data-path="songs.md"]');
    await until(async () => (await page.locator('.dg-ms').evaluateAll(r => r.map(x => x.dataset.path)).then(p => p.join())) === 'songs.md', 'Songs laid out alone');
    await until(atBottom, 'clicking a thread goes to the bottom when enabled');
    await page.locator('.dg-detail').evaluate(el => { el.scrollTop = 0; });
    await page.click('.dg-row.dir[data-path="songs.md"]');
    assert.equal(await page.locator('.dg-ms').count(), 0, 'clicking the open thread still folds its rows');
    await until(atBottom, 'clicking the already open thread also goes to the bottom');
    // A dream link from the thread page: Dreams, that night selected, its night page.
    await page.waitForSelector('.dg-detail .dg-link[data-kind="dream"]');
    await page.click('.dg-detail .dg-link[data-kind="dream"]');
    await until(async () => (await selectedView()) === 'Dreams', 'a dream link goes to Dreams');
    await page.waitForSelector('.dg-row.selected[data-k="2026-11-21"]');
    await page.waitForSelector('.dg-detail .dg-night');
    await page.click('.tree-row[data-view="settings"]');
    const scrollToBottom = page.getByRole('checkbox', { name: 'Scroll to bottom' });
    assert.equal(await scrollToBottom.isChecked(), true, 'scroll to bottom is on by default');
    await scrollToBottom.uncheck();
    await page.click('.tree-row[data-view="milestones"]');
    await page.click('.dg-row.dir[data-path="drumming.md"]');
    await page.getByRole('heading', { name: 'Drumming', exact: true }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(await scrollTop(), 0, 'a new thread stays at the top with scroll to bottom off');
    const start = await page.locator('.dg-ms[data-title="First show"]').evaluate(row => {
      row.click();
      return new Promise(resolve => requestAnimationFrame(() => resolve(document.querySelector('.dg-detail').scrollTop)));
    });
    assert.equal(start, 0, 'a milestone still scrolls smoothly, rather than jumping instantly');
    await until(() => page.locator('.dg-detail .dg-tm[data-title="First show"]').evaluate(section =>
      Math.abs(section.getBoundingClientRect().top - section.closest('.dg-detail').getBoundingClientRect().top - 16) <= 1),
    'the milestone scroll ends at the selected entry');
    assert.equal(await atBottom(), false, 'a milestone scrolls to its own location, not to the bottom');
    await shortPreview.evaluate(el => el.remove());
    assert.deepEqual(errors, []);

    // 3. A click opens in the one preview tab, which the next click replaces; a double-click keeps it.
    // A block, a person and a fix open in the Detail panel; writes reach the memory.
    const tabs = () => page.locator('.dg-detail-head .ptab').evaluateAll(ts => ts.map(t => (t.classList.contains('preview') ? '~' : '') + t.textContent));
    await page.click('.tree-row[data-view="levels"]');
    await page.click('.dg-row[data-id="20261120-aaaa.1"]');
    await page.waitForSelector('.dg-detail .dg-title');
    assert.equal(await page.locator('.dg-detail .dg-title').textContent(), 'Uses minimal mode');
    await page.click('.dg-detail-head .ptab-label');   // the tab, not the row: a double-click keeps it
    await page.dblclick('.dg-detail-head .ptab-label');
    assert.deepEqual(await tabs(), ['Uses minimal mode']);
    // Levels are picked in the storage pop-up (the button does both: how full, and which to open).
    await page.click('[aria-label^="Levels: how full"]');
    await page.locator('.dg-storage [data-level="1"]').waitFor();
    assert.match(await page.locator('.dg-storage').textContent(), /L1.*1 block.*42 of 1,024/s);
    await page.click('.dg-st-row[data-level="2"]');
    assert.equal(await page.locator('.dg-storage').count(), 0, 'the pop-up closes on a pick');
    await page.waitForSelector('.dg-row[data-id="20261120-aaaa.2"]');
    assert.match(await page.locator('.editor-top .crumb').textContent(), /Level 2/);
    await page.click('.dg-row[data-id="20261120-aaaa.2"]');
    await until(async () => (await tabs()).join() === 'Uses minimal mode,~Likes tests', 'a preview beside the kept tab');
    // A double-click on a row keeps nothing; one on a kept tab makes it the preview again (the other preview goes).
    await page.dblclick('.dg-row[data-id="20261120-aaaa.2"]');
    assert.deepEqual(await tabs(), ['Uses minimal mode', '~Likes tests']);
    await page.dblclick('.dg-detail-head .ptab-label >> nth=0');
    assert.deepEqual(await tabs(), ['~Uses minimal mode']);
    await page.dblclick('.dg-detail-head .ptab-label >> nth=0');
    assert.deepEqual(await tabs(), ['Uses minimal mode']);
    // No level tabs in the bar; the storage pop-up closes with Esc.
    assert.equal(await page.locator('.phead:not(.dg-detail-head) .ptab').count(), 0, 'no tabs in the Memory bar');
    await page.click('[aria-label^="Levels: how full"]');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.dg-storage').count(), 0);
    // The bar's filter (Ctrl+F) narrows the list; Esc clears it.
    await page.keyboard.press('Control+f');
    assert.equal(await page.evaluate(() => document.activeElement.placeholder), 'Filter these blocks');
    await page.keyboard.type('zzz');
    await page.waitForSelector('.dg-no-match');
    assert.ok(await page.locator('.dg-row[data-id="20261120-aaaa.2"]').isHidden());
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('.dg-row[data-id="20261120-aaaa.2"]').isVisible());
    assert.equal(await page.locator('.files-sidebar .filter-wrap').count(), 0, 'no filter in the sidebar');
    await page.click('.dg-row[data-id="20261120-aaaa.2"]');
    await until(async () => (await tabs()).join() === 'Uses minimal mode,~Likes tests', 'the preview again');
    // Profile, Diary and Milestones list their files in the main panel, and open them on the right.
    await page.click('.tree-row[data-view="profile"]');
    await page.click('.dg-row[data-key="profile:personal.md"]');
    await until(async () => (await tabs()).join() === 'Uses minimal mode,~personal', 'the file replaces the preview');
    assert.match(await page.locator('.dg-detail .md-body').textContent(), /She likes herself/);
    // Going on before a view has loaded never leaves its rows in the next one.
    await page.click('.tree-row[data-view="profile"]'); await page.click('.tree-row[data-view="people"]');
    await page.waitForTimeout(600);
    assert.equal(await page.locator('.dg-view .dg-row[data-key]').count(), 0, 'no profile rows in People');
    assert.equal(await page.locator('.tree-row.selected').textContent(), 'People');
    // Going to another view previews its first thing (People: you); the kept tab stays.
    // People's types are in its filter menu; its find box is the bar's.
    await until(async () => (await tabs()).join() === 'Uses minimal mode,~You', 'People previews you');
    await page.click('.tree-row[data-view="people"]');
    await page.waitForSelector('.node[data-slug="mira"]');
    await page.locator('.node[data-slug="mira"]').dispatchEvent('pointerdown', { clientX: 0, clientY: 0 });
    await page.evaluate(() => { const n = document.querySelector('.node[data-slug="mira"]'); n.focus(); n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await page.waitForSelector('.dg-person-top h2');
    assert.equal(await page.locator('.dg-person-top h2').textContent(), 'Mira');
    assert.equal(await page.locator('.phead .dg-bar-find input').getAttribute('placeholder'), 'Find a person');
    await page.click('[aria-label^="Filter: types"]');
    assert.match(await page.locator('.popup-menu').textContent(), /Friends1/);
    await page.click('.editor-top .crumb');   // a click outside closes it
    await page.click('[aria-label="Archive: take off the net"]');
    await until(() => writes().includes('person/archive'), 'archive written');
    await page.click('.tree-row[data-view="fixes"]');
    await page.click('.dg-row[data-id="f1"]');
    assert.equal(await page.locator('.dg-detail .dg-title').textContent(), 'Correct a block');
    assert.equal(await page.locator('.dg-diff .add').count(), 1);
    await page.click('.dg-buttons .btn.primary');
    await until(() => writes().includes('fix/approve'), 'fix approved');
    assert.ok(await page.locator('.dg-detail-body').isVisible());

    // Log and Care's views have nothing to preview: the panel steps aside, and comes back after.
    await page.click('.tree-row[data-view="doctor"]');
    await until(async () => !(await page.locator('.dg-detail-head').count()), 'no panel beside Doctor');
    await page.click('.tree-row[data-view="settings"]');
    await page.click('.srv-row button:has-text("Check")');
    await page.waitForSelector('.dg-dialog .prompt-title');
    await page.keyboard.press('Escape');
    await page.click('.tree-row[data-view="levels"]');
    await until(async () => (await tabs()).join() === 'Uses minimal mode,~Uses minimal mode' || (await tabs())[0] === 'Uses minimal mode', 'the panel back with Levels');
    // The search's own calendar.
    await page.click('.tree-row[data-view="search"]');
    await page.click('#s-since');
    await page.click('.dg-cal [data-today]');
    assert.match(await page.inputValue('#s-since'), /^\d{4}-\d{2}-\d{2}$/);
    await page.fill('#q', 'temporary search');
    await page.press('#q', 'Enter');
    await page.waitForSelector('#list .dg-row[data-id="20261120-aaaa.2"]');
    await page.click('.tree-row[data-view="levels"]');
    const kept = page.locator('.dg-detail-head .ptab:not(.preview)').filter({ hasText: 'Uses minimal mode' });
    await kept.click({ button: 'middle' });
    await kept.waitFor({ state: 'detached' });

    // 4. The light/dark choice is the one Work and MiniBrowser share.
    await page.click('#titlebar .tb-toggle >> nth=0');
    await until(() => page.evaluate(() => document.body.classList.contains('dark')), 'dark');
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'dark');
    // A size of your own, and a sidebar dragged wider, last only until it closes.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('dreaming/')).setBounds({ x: 10, y: 10, width: 900, height: 640 }));
    await page.evaluate(() => { document.querySelector('.files-sidebar').style.width = '400px'; });
    await page.click('.tree-row[data-view="people"]');   // closed elsewhere, with level 2 picked before
    await page.waitForTimeout(600);
    assert.deepEqual(errors, []);
  } finally { await app.close(); }

  // 5. Started again with no folder given: the same memory, and every launch the same start:
  // Tonight, with no tab kept from last time; Levels on level 1.
  ({ app, page, errors } = await open([]));
  try {
    await page.waitForSelector('.dg-tonight .dg-row[data-kind="dream"]');
    assert.equal(await page.locator('.tree-row.selected').textContent(), 'Tonight');
    assert.deepEqual(await page.locator('.dg-detail-head .ptab').evaluateAll(ts => ts.filter(t => !t.classList.contains('preview')).map(t => t.textContent)), [], 'no tab from last time');
    await page.click('.tree-row[data-view="search"]');
    await page.waitForSelector('#q');
    assert.equal(await page.inputValue('#q'), '', 'Search starts empty again');
    assert.equal(await page.locator('#list .dg-row').count(), 0, 'no results from the last window');
    await page.click('.tree-row[data-view="settings"]');
    const scrollToBottom = page.getByRole('checkbox', { name: 'Scroll to bottom' });
    await scrollToBottom.waitFor();
    assert.equal(await scrollToBottom.isChecked(), false, 'scroll to bottom setting survives a relaunch');
    const firstThreadPreview = await shortThreadPreview(page);
    await page.click('.tree-row[data-view="milestones"]');
    const expand = page.getByRole('button', { name: 'Expand milestone rows' });
    await page.locator('.dg-row.dir.selected').waitFor();
    assert.equal(await expand.getAttribute('aria-pressed'), 'false', 'expand resets on a new launch');
    assert.equal(await page.locator('.dg-ms').count(), 0, 'rows are closed again');
    await page.waitForSelector('.dg-detail .dg-tpage');
    await page.waitForTimeout(500);
    assert.deepEqual(await page.locator('.dg-detail').evaluate(el => [el.scrollHeight > el.clientHeight, el.scrollTop]),
      [true, 0], 'the first thread stays at the top when the setting is off');
    await firstThreadPreview.evaluate(el => el.remove());
    await expand.click();
    await page.locator('.dg-ms').first().waitFor();   // expands the default thread without an extra click
    await page.click('.tree-row[data-view="levels"]');
    await page.waitForSelector('.dg-row[data-id]');
    assert.match(await page.locator('.editor-top .crumb').textContent(), /Level 1 /);
    assert.equal(await page.locator('.dg-row[data-id]').first().getAttribute('data-id'), '20261101-cccc.1', 'an older block listed first');
    assert.ok(await page.evaluate(() => document.body.classList.contains('dark')), 'still dark');
    // Each launch: the default size, centered, and the default layout.
    const [bounds, area] = await app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('dreaming/'));
      return [w.getBounds(), screen.getDisplayMatching(w.getBounds()).workArea];
    });
    // (within a few pixels: Windows rounds a window's size to the display's scale)
    assert.ok(Math.abs(bounds.width - Math.min(1280, area.width)) <= 4 && Math.abs(bounds.height - Math.min(800, area.height)) <= 4, 'default size: ' + JSON.stringify(bounds));
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - (area.x + area.width / 2)) <= 4, 'centered');
    assert.notEqual(await page.evaluate(() => document.querySelector('.files-sidebar').style.width), '400px');

    // 6. Work's Start Dreaming, and closing Work, leave Dreaming open.
    spawn(path.join(directory, 'Work.exe'), [], { cwd: root, env, stdio: 'ignore', detached: true }).unref();
    let work;
    await until(() => (work = app.windows().find(p => p.url().includes('work/dist-renderer/index.html'))), 'Work window', 30000);
    await page.click('#titlebar .win-btn.close');
    await until(() => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows().some(w => !w.isDestroyed() && w.webContents.getURL().includes('dreaming/'))), 'Dreaming closed');
    await work.waitForFunction(() => window.cw?.dreaming?.open);
    await work.evaluate(() => window.cw.dreaming.open());
    await until(() => (page = app.windows().find(p => p.url().includes('dreaming/dist-renderer/index.html') && !p.isClosed())), 'Start Dreaming', 15000);
    await page.waitForSelector('.tree-row[data-view]');
    await work.evaluate(() => window.cw.win.close());
    await page.waitForTimeout(1500);
    assert.ok(!page.isClosed() && await page.locator('#titlebar').isVisible(), 'Dreaming stays when Work closes');
    assert.deepEqual(errors, []);
  } finally { await app.close(); }

  // 7. Switch memories during startup, then let the new Tonight paint while other reads wait.
  const makeModern = label => {
    const dir = fs.mkdtempSync(path.join(directory, 'dreaming-modern-'));
    fs.cpSync(path.join(root, 'dreaming', 'test', 'fixture'), dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'modern.txt'), label);
    return dir;
  };
  const first = makeModern('First startup dream'), second = makeModern('Second startup dream');
  ({ app, page, errors } = await open(['--memory=' + first, '--python=' + python], false));
  try {
    const row = page.locator('.dg-tonight .dg-row[data-kind="dream"]');
    const reads = dir => { try { return fs.readFileSync(path.join(dir, 'reads.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
    const startup = dir => reads(dir).filter(r => ['tonight', 'status', 'fading', 'milestones/prepare'].includes(r.call));
    await until(() => startup(first).some(r => r.call === 'tonight'), 'Tonight starts reading');
    assert.deepEqual(startup(first).map(r => r.call), ['tonight']);
    assert.equal(await page.locator('#dock').isVisible(), true);
    await page.locator('.dg-startup-card').getByText('Loading…', { exact: true }).waitFor();
    await page.locator('.dg-startup-card').getByText('Nothing open', { exact: true }).waitFor();
    assert.equal(await page.locator('.tree-row[data-view="milestones"]').isVisible(), true, 'the sidebar is visible while reading');
    const [left, right] = await page.locator('.dg-startup-card').evaluateAll(cards => cards.map(card => {
      const area = card.getBoundingClientRect(), label = card.querySelector('.empty-card').getBoundingClientRect();
      return { top: area.top, bottom: area.bottom, center: label.y + label.height / 2,
        heading: card.querySelector('h2').getBoundingClientRect().top };
    }));
    for (const { top, bottom, center } of [left, right])
      assert.ok(Math.abs((top + bottom) / 2 - center) < 2, 'both placeholders are centered in their panes');
    for (const edge of ['top', 'bottom', 'heading'])
      assert.ok(Math.abs(left[edge] - right[edge]) < 2, `startup ${edge} is aligned across panes`);
    assert.equal(await row.count(), 0, 'Tonight has not started auto-previewing');
    spawn(executablePath, ['--memory=' + second, '--python=' + python], { cwd: root, env, stdio: 'ignore', detached: true }).unref();
    await until(() => startup(second).some(r => r.call === 'tonight'), 'new memory starts preparing');
    for (const gate of ['release-tonight', 'release', 'release-milestones']) fs.writeFileSync(path.join(first, gate), '');
    assert.equal(await page.locator('.dg-startup-card').getByText('Loading…', { exact: true }).isVisible(), true);
    fs.writeFileSync(path.join(second, 'release-tonight'), '');
    await row.getByText('Second startup dream').waitFor();
    assert.equal(await page.locator('.dg-detail .dg-night-text').isVisible(), true, 'Tonight and its preview arrive together');
    assert.equal(await page.locator('.dg-startup-card').first().isVisible(), false);
    assert.equal(await page.locator('[data-tonight-status] section').count(), 0);
    assert.equal(await page.locator('[data-tonight-fading] .dg-row').count(), 0);
    assert.equal(await row.getByText('First startup dream').count(), 0);
    fs.writeFileSync(path.join(second, 'release'), '');
    await page.locator('[data-tonight-status] section').waitFor();
    await page.locator('[data-tonight-fading] .dg-row').first().waitFor();
    await page.click('.tree-row[data-view="milestones"]');
    await page.waitForSelector('.dg-detail .dg-tpage');
    fs.writeFileSync(path.join(second, 'release-milestones'), '');
    await page.click('.tree-row[data-view="levels"]');
    await page.waitForSelector('.dg-row[data-id]');
    assert.match(await page.locator('.editor-top .crumb').textContent(), /42 of 1,024 tokens/);
    assert.deepEqual(reads(second).find(r => r.call === 'level').args, { n: 1, storage: true });
    assert.ok(!reads(second).some(r => r.call === 'status' && !r.args.summary), 'no all-level count before opening storage');
    await page.click('[aria-label^="Levels: how full"]');
    await page.getByText('Counting tokens…').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.dg-storage').count(), 0);
    fs.writeFileSync(path.join(second, 'release-storage'), '');
    await page.click('.tree-row[data-view="diary"]');
    await page.click('.dg-dday[data-key="diary:2026-11-21-the-next-day.md"]');
    await page.waitForSelector('.dg-detail .dg-link[data-kind="dream"]');
    assert.ok(reads(second).some(r => r.call === 'life/links' && r.args.skip === 'diary' && r.args.dates.join() === '2026-11-21'),
      'diary cross-links are requested for the day on the page');
    await page.click('.tree-row[data-view="search"]');
    await page.fill('#q', 'minimal');
    await page.press('#q', 'Enter');
    const results = page.locator('#list');
    const wordMatch = results.locator('.dg-row[data-id="20261120-aaaa.1"]');
    await wordMatch.waitFor();
    await results.getByRole('status').getByText('Searching by meaning…').waitFor();
    await wordMatch.click();
    await page.locator('.dg-detail .dg-title').getByText('Uses minimal mode', { exact: true }).waitFor();
    assert.equal(await results.locator('.dg-row').count(), 1, 'the word match can open before the full query answers');
    await page.click('.tree-row[data-view="diary"]');
    fs.writeFileSync(path.join(second, 'release-search'), '');
    await page.click('.tree-row[data-view="search"]');
    await results.locator('.dg-row[data-id="20261120-aaaa.2"]').waitFor();
    assert.equal(await results.getByRole('status').count(), 0);
    assert.ok(await wordMatch.evaluate(r => r.classList.contains('selected')), 'the final results keep the chosen row');
    await results.locator('.dg-row[data-id="20261120-aaaa.2"]').click();
    await page.locator('.dg-detail .dg-title').getByText('Likes tests', { exact: true }).waitFor();
    await page.fill('#q', 'unsent draft');
    await page.click('.tree-row[data-view="diary"]');
    await page.click('.tree-row[data-view="search"]');
    assert.equal(await page.inputValue('#q'), 'unsent draft');
    assert.equal(await results.locator('.dg-row.selected').getAttribute('data-id'), '20261120-aaaa.2');
    assert.equal(await page.locator('.dg-detail .dg-title').textContent(), 'Likes tests');
    await page.fill('#q', 'tests');
    await page.press('#q', 'Enter');
    await results.locator('.dg-row[data-id="20261120-aaaa.2"]').waitFor();
    assert.equal(reads(second).filter(r => r.call === 'search/keywords').length, 1, 'warm queries skip the extra pass');
    fs.writeFileSync(path.join(second, 'suggestions.enabled'), '');
    await page.click('.tree-row[data-view="profile"]');
    const suggestion = page.getByRole('dialog', { name: 'Add this to personal.md?' });
    await suggestion.waitFor();
    // Measured once it has risen into place (Work's rise-in).
    await suggestion.evaluate(box => Promise.all(box.getAnimations().map(a => a.finished)));
    const style = await suggestion.evaluate(box => {
      const r = box.getBoundingClientRect();
      const decline = box.querySelector('.btn.danger');
      return { dx: Math.abs(r.x + r.width / 2 - innerWidth / 2), dy: Math.abs(r.y + r.height / 2 - innerHeight / 2),
        stripe: getComputedStyle(box).boxShadow, tab: getComputedStyle(document.querySelector('.ptab.active')).boxShadow,
        decline: getComputedStyle(decline).backgroundColor };
    });
    assert.ok(style.dx < 2 && style.dy < 2, `suggestion is centered in the window (off by ${style.dx}, ${style.dy})`);
    assert.ok(style.stripe.includes(style.tab), 'suggestion uses the active tab’s accent stripe');
    assert.match(style.decline, /^rgb\((\d+), (\d+), (\d+)\)$/);
    const [r, g, b] = style.decline.match(/\d+/g).map(Number);
    assert.ok(r > g && r > b, 'Decline is red');
    await suggestion.getByRole('button', { name: 'Decline' }).click();
    await until(() => {
      try { return fs.readFileSync(path.join(second, 'writes.jsonl'), 'utf8').includes('"add": false'); } catch { return false; }
    }, 'Decline reaches the memory program');
    assert.deepEqual(errors, []);
  } finally { await app.close(); }

  // 8. A pipe that exits before readiness shows a recoverable error instead of blank panes.
  const broken = makeModern('Recovered startup dream');
  for (const marker of ['fail-startup', 'release-tonight', 'release', 'release-milestones']) fs.writeFileSync(path.join(broken, marker), '');
  ({ app, page, errors } = await open(['--memory=' + broken, '--python=' + python], false));
  try {
    await page.locator('.dg-view .empty-card').getByText(/The test memory could not start\./).waitFor();
    await page.locator('.dg-detail').getByText('Nothing open', { exact: true }).waitFor();
    fs.unlinkSync(path.join(broken, 'fail-startup'));
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.locator('.dg-tonight').getByText('Recovered startup dream', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await app.close(); }
  console.log('PASS: Dreaming startup shells, memory switches, retry, view and preview state, fresh Search on relaunch, centered suggestion cards, life pages and links, memory writes, shared theme, and launching Dreaming from Work.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
