'use strict';

// The task list in Work (task-manager/DESIGN.md; work/electron/tasks.cjs, tasks-window.*, task-popup.html):
// its window, its clock, pop-ups, the missed note, runs and Check as Work Chat conversations. Work from
// source on throwaway data; a throwaway .dreaming holding only the task list's code; Claude Code a fake.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { ensurePython } = require('../scripts/python-bundle.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(why);
}
const pad = (n) => String(n).padStart(2, '0');
const minute = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

test('Tasks: the window, the clock, pop-ups, missed times, a run and Check', { timeout: 240000 }, async () => {
  const fixture = newRuntimeFixture('suite-tasks-');
  const dir = (name) => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const folder = dir('project'), home = dir('home'), data = dir('data'), bin = dir('bin');
  // A throwaway .dreaming: the task list's code only (`mem task` needs nothing of the memory).
  const dreaming = dir('system/.dreaming');
  fs.cpSync(path.join(root, 'task-manager', 'taskman'), path.join(dreaming, 'taskman'), { recursive: true, filter: (p) => !p.includes('__pycache__') });
  fs.mkdirSync(path.join(dreaming, 'bin'));
  fs.copyFileSync(path.join(root, 'task-manager', 'bin', 'tasktool.py'), path.join(dreaming, 'bin', 'tasktool.py'));
  fs.copyFileSync(path.join(root, 'memory-system', 'bin', 'mem.py'), path.join(dreaming, 'bin', 'mem.py'));
  const python = path.join(ensurePython(), 'python.exe');
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');
  fakeClaude(bin);
  // An audio file of hers, silent (a test makes no noise): 1.5 s of 16-bit mono at 8 kHz.
  const wav = path.join(fixture, 'quiet.wav');
  const samples = Buffer.alloc(24000), header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(samples.length, 40);
  fs.writeFileSync(wav, Buffer.concat([header, samples]));

  // The list, before Work starts: through the pipe (hers) and `mem task` (an agent's).
  const pipe = (calls) => {
    const r = spawnSync(python, ['-X', 'utf8', path.join(dreaming, 'bin', 'tasktool.py'), '--pipe'], { input: calls.map((c, i) => JSON.stringify({ id: i, ...c })).join('\n') + '\n', encoding: 'utf8' });
    const out = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    for (const o of out) assert.ok(!o.error, o.error);
    return out.map((o) => o.result);
  };
  const mem = (...args) => {
    const r = spawnSync(python, ['-X', 'utf8', path.join(dreaming, 'bin', 'mem.py'), 'task', ...args], { encoding: 'utf8', env: { ...process.env, CLAUDECODE: '1' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const now = new Date();
  const at = (min) => minute(new Date(now.getTime() + min * 60000));
  pipe([
    { call: 'add', args: { item: { what: 'Stretch now', when: at(0), sound: wav } } },
    { call: 'add', args: { item: { what: 'Water the plants', when: at(-6) } } },
    { call: 'add', args: { item: { what: 'Say hi', owner: 'claude', when: at(0), message: 'Say hi in one line.', folder } } },
    { call: 'add', args: { item: { what: 'Old report', owner: 'claude', when: at(-30), message: 'Write the report.' } } },
    { call: 'add', args: { item: { what: 'Codex job', owner: 'codex', when: at(0), message: 'Not started by Work.' } } },
  ]);
  // The old report was made yesterday: its time today passed while Work wasn't running.
  const logFile = path.join(dreaming, 'tasks', 'log.jsonl');
  fs.writeFileSync(logFile, fs.readFileSync(logFile, 'utf8').split('\n').map((l) => (l.includes('"Old report"') ? l.replace(/"at": "[^"]+"/, '"at": "' + at(-60 * 24) + ':00+00:00"') : l)).join('\n'));
  mem('add', 'Wait for the office', '--check-by', at(-60 * 24).slice(0, 10), '--folder', folder, '--session', '20261211-test');
  mem('add', 'Ask about the reply', '--check-by', at(60 * 24 * 3).slice(0, 10), '--suggest', '--why', 'She said she would wait');
  // The clock last ran 10 minutes ago: what fell due since shows now.
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ tasksClock: minute(new Date(now.getTime() - 10 * 60000)) + ':00', ...(process.env.WORK_TASKS_THEME ? { theme: process.env.WORK_TASKS_THEME } : {}) }));
  const entries = () => fs.readFileSync(path.join(dreaming, 'tasks', 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const itemNamed = (what) => pipe([{ call: 'board', args: {} }])[0].items.find((i) => i.what === what);

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home,
    WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog, WORK_TASKS_DREAMING: dreaming, WORK_TASKS_PYTHON: python };
  delete env.CLAUDE_CONFIG_DIR;
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = bin + path.delimiter + process.env[pathKey];
  const logs = [];
  const shots = process.env.WORK_TASKS_SHOTS; // a folder: screenshots of the window and a pop-up, to look at
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--chat', '--workspace=' + folder], env });
  app.process().stderr.on('data', (c) => logs.push(c.toString().trim()));
  try {
    const pc = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => pc.evaluate(() => !!window.__app?.chat && window.__app.chatOn), 'Work Chat did not load.');
    // The window opens with Work, on top, beside the Work window.
    const tw = await until(async () => app.windows().find((p) => p.url().endsWith('tasks-window.html')), 'The task window did not open.');
    const shape = () => app.evaluate(() => { const w = global.__workTasks.window(); return w && !w.isDestroyed() ? { visible: w.isVisible(), onTop: w.isAlwaysOnTop(), height: w.getBounds().height, frame: false } : null; });
    // (Display scaling rounds a size a few pixels.)
    const near = (a, b) => Math.abs(a - b) <= 6;
    const first = await until(async () => { const s = await shape(); return s?.visible && s; }, 'The task window is not shown.');
    assert.equal(first.onTop, true);
    assert.ok(near(first.height, 560), 'Height ' + first.height);
    await until(() => tw.evaluate(() => document.querySelectorAll('.item').length > 0), 'The list is empty in the window.');
    const sectionOf = (what) => tw.evaluate((what) => {
      let h = null;
      for (const el of document.querySelectorAll('#list > *')) {
        if (el.tagName === 'H2') h = el.textContent;
        if (el.classList.contains('item') && el.querySelector('.what')?.textContent.includes(what)) return { section: h, meta: el.querySelector('.meta')?.textContent || '' };
      }
      return null;
    }, what);
    // An agent's check-by is its guess, and a passed one is overdue; a run that missed its time waits.
    const office = await sectionOf('Wait for the office');
    assert.equal(office.section, 'Waiting on');
    assert.match(office.meta, /overdue: check by .*\(guess\)/);
    assert.match(office.meta, /from Claude Code/);
    assert.equal((await sectionOf('Old report')).section, 'Waiting for your go');
    assert.equal((await sectionOf('Codex job')).section, 'Today', 'Codex’s item is listed.');
    assert.match(await tw.locator('#summary').textContent(), /1 overdue/);
    if (shots) await tw.screenshot({ path: path.join(shots, '1-list.png') });

    // The first tick: her reminder due now pops up; the one missed shows in one note; the run due
    // now starts as a Work Chat conversation; the missed run waits; Codex's isn't started.
    const popupPage = await until(async () => app.windows().find((p) => p.url().endsWith('task-popup.html')), 'No pop-up.');
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const p = await until(async () => (await app.evaluate(() => global.__workTasks.pops()))[0], 'No pop-up waiting.', 30000);
      await until(() => popupPage.evaluate(() => !!document.querySelector('#buttons button')), 'The pop-up has no buttons.');
      const text = await popupPage.evaluate(() => document.querySelector('main').innerText);
      seen.push(p.kind);
      // The pop-up is as tall as what it says: nothing squeezed or cut (her missed note was).
      await until(() => popupPage.evaluate(() => {
        const main = document.querySelector('main');
        const cut = [...main.children].some((el) => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflow === 'hidden' && el.id !== 'what');
        const what = document.getElementById('what');
        return !cut && Math.abs(main.getBoundingClientRect().height - innerHeight) <= 2 && what.getBoundingClientRect().height >= 18;
      }), 'The ' + p.kind + ' pop-up does not fit what it says.');
      if (shots) await popupPage.screenshot({ path: path.join(shots, '2-popup-' + p.kind + '.png') });
      if (p.kind === 'popup') {
        // Her audio file plays until she answers.
        assert.match(text, /Stretch now/);
        await until(() => popupPage.evaluate(() => document.body.dataset.sound === 'playing'), 'Her sound did not play.');
        await popupPage.click('text=Done');
        await until(() => popupPage.evaluate(() => document.body.dataset.sound !== 'playing'), 'Her sound played on after Done.');
      }
      else if (p.kind === 'missed') { assert.match(text, /A reminder was missed:\s*Water the plants/); await popupPage.click('text=OK'); }
      else if (p.kind === 'missed-runs') { assert.match(text, /A run missed its time/); await popupPage.click('text=OK'); }
      else if (p.kind === 'ran') { assert.match(text, /Started in Work Chat[\s\S]*Say hi/); await popupPage.click('text=OK'); }
      await until(async () => (await app.evaluate(() => global.__workTasks.pops())).length === 3 - i, 'The pop-up did not go.');
    }
    assert.deepEqual(seen.slice().sort(), ['missed', 'missed-runs', 'popup', 'ran']);
    assert.equal(itemNamed('Stretch now').state, 'done', 'Done in the pop-up closed it.');
    // The run: logged before it started, then its conversation; Claude Code got the first message.
    const ran = entries().filter((e) => e.op === 'ran');
    assert.equal(ran.length, 2);
    assert.equal(ran[0].by, 'work');
    const conversation = ran[1].conversation;
    assert.match(conversation, /^[0-9a-f-]{36}$/);
    const transcript = (id) => path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
    const said = await until(() => (fs.existsSync(transcript(conversation)) ? fs.readFileSync(transcript(conversation), 'utf8') : ''), 'The run did not reach Claude Code.', 40000);
    assert.match(said, /Say hi in one line\.[\s\S]*From the task list, item t/);
    assert.equal(JSON.parse(fs.readFileSync(fakeLog, 'utf8').trim().split('\n').find((l) => l.includes(conversation))).cwd.toLowerCase(), folder.toLowerCase());
    assert.equal(fs.readFileSync(fakeLog, 'utf8').split('\n').filter((l) => l.includes('Not started')).length, 0);
    assert.ok(!entries().some((e) => e.op === 'ran' && e.id === itemNamed('Codex job').id), 'Codex’s item was started.');

    // The missed run: Skip, and it's gone.
    await tw.locator('.item', { hasText: 'Old report' }).getByRole('button', { name: 'Skip', exact: true }).click();
    await until(async () => !(await sectionOf('Old report')) || (await sectionOf('Old report')).section !== 'Waiting for your go', 'Skip did not take the run off.');
    assert.equal(entries().at(-1).op, 'skip');
    assert.equal(entries().at(-1).by, 'user');

    // An agent's suggestion: it waits; Accept makes it, its time still the agent's guess.
    assert.equal((await sectionOf('suggests')).section, 'Suggested by agents');
    await tw.locator('.item', { hasText: 'suggests' }).getByRole('button', { name: 'Accept', exact: true }).click();
    await until(async () => (await sectionOf('Ask about the reply'))?.section === 'Waiting on', 'The accepted item is not listed.');
    assert.match((await sectionOf('Ask about the reply')).meta, /\(guess\)/);

    // Adding: an open loop, then a habit for every day, ticked.
    await tw.click('#add');
    await tw.fill('textarea[name=what]', 'Call the bank');
    await tw.click('button[type=submit]');
    await until(async () => (await sectionOf('Call the bank'))?.section === 'Open loops', 'The open loop is not listed.');
    await tw.click('#add');
    await tw.fill('textarea[name=what]', 'Stretch');
    await tw.selectOption('select[name=repeat]', 'weekdays');
    for (const d of ['sat', 'sun']) await tw.check(`input[name=d-${d}]`);
    await tw.fill('input[name=group]', 'Morning');
    // Its sound: an audio file she chooses (the file dialog answered here), heard before saving.
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, wav);
    assert.equal(await tw.locator('input[name=soundFile]').isVisible(), false);
    await tw.selectOption('select[name=soundKind]', 'file');
    await tw.getByRole('button', { name: 'Choose…' }).click();
    await until(async () => (await tw.inputValue('input[name=soundFile]')) === 'quiet.wav', 'The chosen file is not shown.');
    await tw.click('button[name=hear]');
    await until(async () => (await tw.textContent('button[name=hear]')).includes('Stop'), 'Hear it did not play it.');
    if (shots) await tw.screenshot({ path: path.join(shots, '3-editor.png') });
    await tw.click('button[type=submit]');
    await until(async () => (await sectionOf('Stretch'))?.section === 'Today', 'The habit is not in Today.');
    assert.equal(entries().find((e) => e.op === 'add' && e.item?.what === 'Stretch').item.sound, wav);
    assert.match((await sectionOf('Stretch')).meta, /♪ quiet\.wav/);
    await tw.locator('.item', { hasText: /^Stretch/ }).locator('input[type=checkbox]').check();
    await until(() => entries().at(-1).op === 'tick', 'The tick was not logged.');
    assert.equal(entries().at(-1).by, 'user');

    // Changing: what it is and its check-by; only those go in the log.
    await tw.locator('.item', { hasText: 'Call the bank' }).hover();
    await tw.locator('.item', { hasText: 'Call the bank' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await tw.fill('textarea[name=what]', 'Call the bank about the card');
    await tw.fill('input[name=checkDay]', at(60 * 24 * 2).slice(0, 10));
    await tw.click('button[type=submit]');
    await until(async () => (await sectionOf('Call the bank about the card'))?.section === 'Waiting on', 'The change did not show.');
    const change = entries().at(-1);
    assert.equal(change.op, 'change');
    assert.deepEqual(Object.keys(change.set).sort(), ['check_by', 'what']);
    assert.ok(!/\(guess\)/.test((await sectionOf('Call the bank about the card')).meta), 'Her check-by is no guess.');

    // Check: a new conversation in the item's folder, shown, asking where it stands.
    await tw.locator('.item', { hasText: 'Wait for the office' }).hover();
    await tw.locator('.item', { hasText: 'Wait for the office' }).getByRole('button', { name: 'Check', exact: true }).click();
    const checked = await until(() => pc.evaluate((c) => { const id = window.__app.chat.current?.id; return id && id !== c ? id : null; }, conversation), 'Check did not show its conversation.', 30000);
    const asked = await until(() => (fs.existsSync(transcript(checked)) ? fs.readFileSync(transcript(checked), 'utf8') : ''), 'Check did not reach Claude Code.', 40000);
    assert.match(asked, /Find out where this item of my task list stands[\s\S]*Wait for the office[\s\S]*task show t/);

    // A started run says so; Open shows its conversation.
    assert.match((await sectionOf('Say hi')).meta, /started in Work Chat/);
    await tw.locator('.item', { hasText: 'Say hi' }).getByRole('button', { name: 'Open', exact: true }).click();
    await until(() => pc.evaluate((c) => window.__app.chat.current?.id === c, conversation), 'Open did not show the run.', 20000);

    const keys = await tw.evaluate(() => window.tasks.window('state'));
    // The window's "–" folds it into a round icon at its top right; a click on the icon opens it again.
    const bubbleShape = () => app.evaluate(() => { const b = global.__workTasks.bubble(); return b && !b.isDestroyed() ? { visible: b.isVisible(), onTop: b.isAlwaysOnTop(), ...b.getBounds() } : null; });
    await tw.click('#collapse');
    const icon = await until(async () => { const b = await bubbleShape(); return b?.visible && b; }, 'The window did not fold to its icon.');
    assert.equal((await shape()).visible, false);
    assert.ok(icon.onTop && near(icon.width, 52) && near(icon.height, 52), JSON.stringify(icon));
    const bp = await until(async () => app.windows().find((p) => p.url().endsWith('task-bubble.html')), 'No icon page.');
    await until(() => bp.evaluate(() => !document.getElementById('count').hidden), 'The icon shows no count.');
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).tasksWindow.collapsed, true);
    // A drag moves it (and it stays there); a click opens the window.
    await bp.evaluate(() => window.tasks.window({ move: [-30, 40] }));
    await bp.evaluate(() => window.tasks.window('moved'));
    const moved = await bubbleShape();
    assert.ok(near(moved.x, icon.x - 30) && near(moved.y, icon.y + 40), JSON.stringify(moved));
    await bp.click('#bubble');
    await until(async () => (await shape())?.visible, 'A click on the icon did not open the window.');
    assert.equal((await bubbleShape()).visible, false);
    // An agent's work_tasks: shown without the focus, folded, hidden, and what shows now.
    const agent = (op) => app.evaluate((_, op) => global.__workTasks.agentWindow(op), op);
    assert.deepEqual(await agent('collapse'), { showing: 'icon' });
    const back = await bubbleShape();
    assert.ok(near(back.x, moved.x) && near(back.y, moved.y), 'The icon comes back where it was dragged.');
    assert.deepEqual(await agent('show'), { showing: 'window' });
    if (keys.shortcut) assert.deepEqual(await agent('hide'), { showing: 'hidden' });
    assert.deepEqual(await agent('show'), { showing: 'window' });
    // Her switch in Settings: agents may do all she can in the list; kept in the list's log as hers.
    assert.equal(await pc.evaluate(() => window.cw.app.taskAgents()), false);
    assert.equal(await pc.evaluate(() => window.cw.app.setTaskAgents(true)), true);
    assert.deepEqual(entries().filter((e) => e.op === 'settings').map((e) => [e.by, e.agents]), [['user', 'all']]);
    assert.equal(await pc.evaluate(() => window.cw.app.setTaskAgents(false)), false);

    // Off the top, hidden and back (Ctrl+Alt+T's toggle).
    // Hide only with the shortcut to bring it back (Ctrl+Alt+T, unless another app holds it).
    assert.ok(keys.shortcut === 'Ctrl+Alt+T' || keys.shortcut === null);
    assert.equal(await tw.locator('#hide').isVisible(), !!keys.shortcut);
    await tw.click('#ontop');
    await until(async () => (await shape()).onTop === false, 'It stayed on top.');
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).tasksWindow.onTop, false);
    assert.equal(await app.evaluate(() => global.__workTasks.toggle()), false);
    assert.equal((await shape()).visible, false);
    assert.equal(await app.evaluate(() => global.__workTasks.toggle()), true);
    assert.equal((await shape()).visible, true);
    // Every change here was hers; the agent's were the agent's, with its session.
    assert.ok(entries().filter((e) => e.by === 'claude').every((e) => e.op === 'add' || e.op === 'suggest'));
    assert.equal(entries().find((e) => e.op === 'add' && e.item?.what === 'Wait for the office').session, '20261211-test');
  } catch (error) {
    error.message += '\n' + logs.slice(-20).join('\n');
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
