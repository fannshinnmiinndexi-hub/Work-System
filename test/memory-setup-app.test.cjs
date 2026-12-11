'use strict';
// Work System's memory setup (Dreaming.exe --memory-setup), on a disposable home folder in .cache:
// two memories set up with the computer's Python, one inside the other, made to look older; the
// window finds both by their hooks, shows the nesting, makes a third, updates the code (keeping the
// old files in backup/, never touching the store), shows each installer's dry run, and on Agree the
// hooks name Work System's Python. Then the uninstaller's helper takes those hooks away and leaves
// the folders. Nothing here reads or writes the real home folder or a real memory.
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const root = path.resolve(__dirname, '..');
// The version setup brings: the repository's memory system's own.
const NEXT = /__version__ = "([^"]+)"/.exec(fs.readFileSync(path.join(root, 'memory-system', 'memsys', '__init__.py'), 'utf8'))[1];
const literal = s => s.replace(/\./g, '\\.');
const system = path.join(root, '.cache', 'installer-app', 'resources', 'memory-system');
const bundlePython = require('../scripts/python-bundle.cjs').ensurePython() + path.sep + 'python.exe';
const fixture = newRuntimeFixture('suite-memory-setup-');
const directory = copyTestRuntime(path.join(fixture, 'app'));
const home = path.join(fixture, 'home');
for (const d of ['.claude', '.codex', '.grok']) fs.mkdirSync(path.join(home, d), { recursive: true });
const temp = path.join(fixture, 'tmp'); fs.mkdirSync(temp);
const homeEnv = { APPDATA: path.join(home, 'AppData'), USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), GROK_HOME: path.join(home, '.grok') };
const until = async (check, message, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) { const r = await check(); if (r) return r; if (Date.now() > end) throw new Error(message); await new Promise(r => setTimeout(r, 150)); }
};
const posix = p => p.replace(/\\/g, '/');
const hooks = () => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart.flatMap(e => e.hooks.map(h => h.command));

// Two memories, set up the old way: the computer's Python, `python` in the hooks.
const projA = path.join(fixture, 'Project A'), projSub = path.join(projA, 'sub'), projB = path.join(fixture, 'Project B');
fs.mkdirSync(projSub, { recursive: true }); fs.mkdirSync(projB);
const memA = path.join(projA, '.dreaming'), memSub = path.join(projSub, '.dreaming');
for (const mem of [memA, memSub]) {
  fs.cpSync(system, mem, { recursive: true, filter: f => !/__pycache__/.test(f) });
  execFileSync('python', ['-X', 'utf8', '-W', 'ignore', 'install.py', '--yes', '--no-tasks'], { cwd: mem, env: { ...process.env, ...homeEnv }, stdio: 'pipe' });
  // Simulate the old bare-python hook even if this test runner put bundled Python first on PATH.
  const settingsFile = path.join(home, '.claude', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  for (const row of settings.hooks.SessionStart) for (const h of row.hooks)
    h.command = h.command.replace(/^(?:"[^"]+"|\S+) /, 'python ');
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  // An older version, and a mark in the store that must stay.
  const init = path.join(mem, 'memsys', '__init__.py');
  fs.writeFileSync(init, fs.readFileSync(init, 'utf8').replace(/__version__ = "[^"]+"/, '__version__ = "0.5.9"'));
  fs.writeFileSync(path.join(mem, 'store', 'keep.txt'), 'the memory');
}
assert.equal(hooks().length, 2);
assert.ok(hooks().every(c => c.startsWith('python ')), hooks().join('\n'));

async function run() {
  const env = { ...process.env, ...homeEnv, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), TEMP: temp, TMP: temp,
    DREAMING_SETUP_SYSTEM: system, DREAMING_SETUP_PYTHON: bundlePython };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: path.join(directory, 'Dreaming.exe'), args: ['--memory-setup'], cwd: root, env });
  try {
    const page = await until(() => app.windows().find(w => w.url().includes('setup.html')), 'No setup window.');
    await page.getByRole('heading', { name: 'Set up your memory' }).waitFor();
    const rows = page.locator('.row');
    await until(async () => (await rows.count()) === 2, 'Setup did not find both memories.');
    const text = await page.locator('.rows').innerText();
    assert.match(text, new RegExp(`0\\.5\\.9 → ${literal(NEXT)}`));
    assert.ok(text.includes(`except ${projSub}, which has its own memory`), text);
    assert.ok(text.includes(`It sits inside ${projA}`), text);
    // A new memory for Project B.
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, projB);
    await page.getByRole('button', { name: 'Make a new memory in…' }).click();
    await until(async () => (await rows.count()) === 3, 'The new memory was not listed.');
    assert.match(await rows.nth(2).innerText(), /new/);
    if (process.env.SETUP_SHOTS) await page.screenshot({ path: path.join(process.env.SETUP_SHOTS, 'setup-1.png') });
    assert.equal(fs.existsSync(path.join(projB, '.dreaming')), false, 'Nothing is made before Update');

    await page.getByRole('button', { name: 'Update' }).click();
    await page.getByRole('heading', { name: 'What changes outside the folders' }).waitFor({ timeout: 120000 });
    const plan = await page.locator('main').innerText();
    assert.doesNotMatch(await page.locator('#footer').innerText(), /\bnull\b/, 'A hidden Back button must leave no text');
    assert.match(plan, /make the memory store/, 'Project B’s dry run makes its store');
    if (process.env.SETUP_SHOTS) await page.screenshot({ path: path.join(process.env.SETUP_SHOTS, 'setup-2.png') });
    assert.match(plan, /SessionStart hook/, plan);
    for (const mem of [memA, memSub]) {
      assert.match(fs.readFileSync(path.join(mem, 'memsys', '__init__.py'), 'utf8'), new RegExp(`__version__ = "${literal(NEXT)}"`));
      assert.equal(fs.readFileSync(path.join(mem, 'store', 'keep.txt'), 'utf8'), 'the memory', 'The store is never touched');
      const backups = fs.readdirSync(path.join(mem, 'backup'));
      assert.equal(backups.length, 1);
      assert.match(backups[0], /^code-0\.5\.9-/);
      assert.match(fs.readFileSync(path.join(mem, 'backup', backups[0], 'memsys', '__init__.py'), 'utf8'), /0\.5\.9/);
    }
    assert.ok(hooks().every(c => c.startsWith('python ')), 'Hooks unchanged before Agree');

    await page.getByRole('button', { name: 'Agree' }).click();
    await page.getByRole('heading', { name: 'Your memory is set up' }).waitFor({ timeout: 120000 });
    assert.doesNotMatch(await page.locator('#footer').innerText(), /\bnull\b/);
    assert.ok(fs.existsSync(path.join(projB, '.dreaming', 'store', 'log', 'log.jsonl')), 'Project B has its store');
    if (process.env.SETUP_SHOTS) await page.screenshot({ path: path.join(process.env.SETUP_SHOTS, 'setup-3.png') });
    const after = hooks();
    assert.equal(after.length, 3, after.join('\n'));
    assert.ok(after.every(c => c.startsWith(posix(bundlePython) + ' ')), after.join('\n'));
    const codex = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8')).hooks.SessionStart.flatMap(e => e.hooks.map(h => h.command));
    assert.equal(codex.length, 3);
    assert.equal(fs.readdirSync(path.join(home, '.grok', 'rules')).filter(f => f.startsWith('dreaming-')).length, 3);
    assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'people', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'wake-up', 'SKILL.md')), 'The wake-up skill is installed with the others');
    // The start note an agent gets names that Python too.
    const note = execFileSync(bundlePython, ['-X', 'utf8', '-W', 'ignore', path.join(memA, 'bin', 'mem.py'), 'start', '--agent', 'test'], { cwd: projA, env: { ...process.env, ...homeEnv }, encoding: 'utf8' });
    assert.ok(note.includes(`mem = ${posix(bundlePython)} "${posix(memA)}/bin/mem.py"`), note.slice(0, 600));
    assert.ok(note.includes('When the user says "wake me up": use the wake-up skill.'), 'The start note names the wake-up skill');
    const lead = execFileSync(bundlePython, [path.join(memA, 'bin', 'mem.py'), 'reach', 'amber loom'],
      { cwd: projA, env: { ...process.env, ...homeEnv }, encoding: 'utf8' });
    assert.match(lead, /^No lead\./, 'Updated memory includes the opt-in recall command');
    // Use the same button the installed setup hands the user, with the real bundled Python
    // but a disposable memory. Check content, not just the appearance of a renderer window.
    await page.getByRole('button', { name: 'Open Dreaming', exact: true }).click({ noWaitAfter: true });
    const dreaming = await until(() => app.windows().find(p => p.url().includes('dreaming/dist-renderer/index.html')), 'Setup did not open Dreaming.');
    await dreaming.locator('.dg-tn-head .dg-page-date').waitFor({ timeout: 90000 });
    assert.equal(await dreaming.locator('.tree-row.selected').textContent(), 'Tonight');
    assert.equal(await dreaming.locator('body.dg-preparing').count(), 0);
  } finally { await app.close().catch(() => {}); }

  // Uninstalling Work System: the hooks that use its Python go; the folders and memory stay.
  const resources = path.join(fixture, 'resources');
  fs.mkdirSync(resources);
  fs.copyFileSync(path.join(root, 'dreaming', 'setup', 'memory-uninstall.py'), path.join(resources, 'memory-uninstall.py'));
  fs.cpSync(system, path.join(resources, 'memory-system'), { recursive: true, filter: f => !/__pycache__|[\\/]vendor([\\/]|$)/.test(f) });
  const settingsFile = path.join(home, '.claude', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const foreign = { type: 'command', command: hooks()[0].replace(/^(?:"[^"]+"|\S+) /, 'python ') };
  settings.hooks.SessionStart[0].hooks.push(foreign);
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const agentBin = path.join(fixture, 'agent-bin');
  const stateDir = path.join(homeEnv.APPDATA, 'WorkSpace');
  fs.mkdirSync(agentBin);
  fs.mkdirSync(stateDir, { recursive: true });
  const helper = path.join(fixture, 'work-mcp.exe');
  const sha = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
  const digest = sha('work-browser ' + helper);
  fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ mcpAgentReceipts: {
    codex: { helper, digest },
    claude: { helper, digest },
  }, mcpComputerAgentReceipts: { codex: { helper, digest: sha('work-computer ' + helper) } } }));
  fs.writeFileSync(path.join(agentBin, 'codex.cmd'), [
    '@echo off', 'if "%~2"=="get" echo %~3 ' + helper,
    'if "%~2"=="remove" if "%~3"=="work-computer" echo removed>"%~dp0codex-computer-removal.txt"',
    'if "%~2"=="remove" if "%~3"=="work-browser" echo removed>"%~dp0codex-removal.txt"',
  ].join('\r\n'));
  fs.writeFileSync(path.join(agentBin, 'claude.cmd'), [
    '@echo off', 'if "%~2"=="get" echo work-browser edited',
    'if "%~2"=="remove" echo removed>"%~dp0claude-removal.txt"',
  ].join('\r\n'));
  const pathName = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') || 'Path';
  const uninstallEnv = { ...process.env, ...homeEnv, [pathName]: agentBin + path.delimiter + process.env[pathName] };
  execFileSync(bundlePython, ['-X', 'utf8', '-W', 'ignore', path.join(resources, 'memory-uninstall.py')], { env: uninstallEnv, stdio: 'pipe' });
  assert.equal(fs.existsSync(path.join(agentBin, 'codex-removal.txt')), true, 'Owned browser registration was removed');
  assert.equal(fs.existsSync(path.join(agentBin, 'codex-computer-removal.txt')), true, 'Owned computer registration was removed');
  assert.equal(fs.existsSync(path.join(agentBin, 'claude-removal.txt')), false, 'Edited browser registration was kept');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'people', 'SKILL.md')), 'Foreign hook keeps shared skills');
  assert.deepEqual(hooks(), [foreign.command], 'Only the exact registered hooks were removed');
  assert.equal(fs.readdirSync(path.join(home, '.grok', 'rules')).filter(f => f.startsWith('dreaming-')).length, 0);
  assert.equal(fs.existsSync(path.join(home, '.local', 'bin', 'dreaming.cmd')), false, 'The `dreaming` command that ran this Python is gone');
  for (const mem of [memA, memSub]) assert.equal(fs.readFileSync(path.join(mem, 'store', 'keep.txt'), 'utf8'), 'the memory');
  console.log('PASS: memory setup finds and updates nested memories, creates a new one, sets the hooks to bundled Python, and opens Tonight; uninstall leaves other hooks, shared skills and memories.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
