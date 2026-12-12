'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { createManager } = require('../work/electron/claude-manager.cjs');

function fixture(t, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude manager & '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (rel, data) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };
  const workData = path.join(home, 'work');
  const modeDir = path.join(home, '.claude/modes');
  const commandDir = path.join(home, '.local/bin');
  const recycle = path.join(home, 'recycle');
  const recycled = [];
  const trashItem = async file => {
    fs.mkdirSync(recycle, { recursive: true });
    fs.renameSync(file, path.join(recycle, path.basename(file)));
    recycled.push(file);
  };
  put('.claude.json', {
    mcpServers: { user: { type: 'http', url: 'http://localhost:1', headers: { Secret: 'fake-secret' } },
      'work-browser': { command: 'from-user' } },
    claudeInChromeDefaultEnabled: true,
  });
  put('.claude/settings.json', { enabledPlugins: { 'active@test': true }, skillOverrides: { user: 'user-invocable-only' } });
  put('.claude/plugins/installed_plugins.json', { plugins: { 'plugin@test': [] } });
  put('.claude/skills/user/SKILL.md', '# user');
  const leanSettings = { enabledPlugins: { 'active@test': false }, disableBundledSkills: true,
    skillOverrides: { user: 'off', bundled: 'off', 'anthropic-skills:docs': 'off' } };
  for (const mode of ['lite', 'minimal', 'dreaming']) {
    put('.claude/modes/' + mode + '/settings.json', mode === 'dreaming' ? {
      ...leanSettings, skillOverrides: { ...leanSettings.skillOverrides, user: 'user-invocable-only' },
    } : leanSettings);
    put('.claude/modes/' + mode + '/system-prompt.md', '# ' + mode);
    put('.claude/modes/' + mode + '/claude-' + mode + '.ps1', '# stock launcher');
  }
  const liteMcp = put('.claude/modes/lite/lite-tools.json', { mcpServers: { lite: { command: 'from-lite' } } });
  const browserMcp = put('.claude/modes/work-browser.json', { mcpServers: { 'work-browser': { command: 'from-mode' } } });
  put('.local/bin/claude-deepseek-env.cmd',
    '@echo off\r\nset "ANTHROPIC_BASE_URL=https://api.deepseek.com"\r\nexit /b 0\r\n');
  return { home, modeDir, workData, commandDir, liteMcp, browserMcp, put, recycle, recycled,
    // Claude Code is never run here: a test that wants its tools gives probeTools.
    manager: createManager({ home, workData, trashItem, env: { WORK_BROWSER: '1' }, probeTools: async () => { throw new Error('not in tests'); }, ...options }) };
}
function select(manager, id, edits = {}) {
  const { catalog, presets } = manager.load();
  const p = presets.find(p => p.id === id);
  return { ...p, preset: id, tools: p.tools === '*' ? catalog.tools.map(t => t.id) : p.tools, ...edits };
}
const value = (args, flag) => args[args.indexOf(flag) + 1];
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));

test('discovers catalog, does not expose raw MCP config, and Full inherits defaults', t => {
  const { manager } = fixture(t);
  const { catalog, presets } = manager.load();
  assert.deepEqual(presets.map(p => p.id), ['full', 'lite', 'minimal', 'dreaming']);
  assert.deepEqual(presets[0].mcp, ['user', 'work-browser', 'chrome', 'connectors']);
  assert.deepEqual(presets[0].plugins, ['active@test']);
  assert.deepEqual(catalog.plugins.map(p => p.id), ['active@test', 'plugin@test']);
  assert.equal(presets[3].skills.user, 'user');
  assert(!JSON.stringify(catalog).includes('fake-secret'));
  const full = manager.prepareLaunch(select(manager, 'full', { model: 'opus' }));
  assert.deepEqual(full.args, ['--model', 'opus']);
  assert.deepEqual(full.env, { CLAUDE_CODE_NO_FLICKER: '1' });
  full.cleanup();
  const edited = manager.prepareLaunch(select(manager, 'full', { mcp: ['chrome', 'connectors'] }));
  assert.deepEqual(edited.args, ['--strict-mcp-config', '--chrome']);
  assert.equal(edited.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'true');
  edited.cleanup();
});

test('a Chat conversation starts with its model, effort, permission mode and profile', t => {
  const { manager, home } = fixture(t);
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const fresh = manager.prepareLaunch(select(manager, 'full', { model: 'opus' }), undefined, undefined,
    { id, model: 'sonnet', effort: 'high', permissionMode: 'bypassPermissions' });
  t.after(fresh.cleanup);
  assert.deepEqual(fresh.args, ['--session-id', id, '--model', 'sonnet', '--effort', 'high', '--permission-mode', 'bypassPermissions']);
  const resumed = manager.prepareLaunch(select(manager, 'full'), undefined, undefined, { id, resume: true, permissionMode: 'plan' });
  t.after(resumed.cleanup);
  assert.deepEqual(resumed.args, ['--resume', id, '--permission-mode', 'plan']);
  const copy = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const fork = manager.prepareLaunch(select(manager, 'full'), undefined, undefined, { id: copy, forkFrom: id });
  t.after(fork.cleanup);
  assert.deepEqual(fork.args, ['--resume', id, '--fork-session', '--session-id', copy]);
  // Folders added in Chat's box before the start: one --add-dir each, the path a single argument.
  const added = manager.prepareLaunch(select(manager, 'full'), undefined, undefined, { id, addDirs: ['C:\\a b', 'D:\\c'] });
  t.after(added.cleanup);
  assert.deepEqual(added.args, ['--session-id', id, '--add-dir', 'C:\\a b', '--add-dir', 'D:\\c']);
  // Chat's claudee profile: Claude Code runs on ~/.claudee, as a claudee command does; the main one sets nothing.
  const ee = manager.prepareLaunch(select(manager, 'full'), undefined, undefined, { id: copy, account: 'claudee' });
  t.after(ee.cleanup);
  assert.equal(ee.env.CLAUDE_CONFIG_DIR, path.join(home, '.claudee'));
  assert.equal(fresh.env.CLAUDE_CONFIG_DIR, undefined);
  assert.throws(() => manager.prepareLaunch(select(manager, 'lite', { deepseek: true }), undefined, undefined, { id: copy, account: 'claudee' }), /claudee conversation cannot also use DeepSeek/);
});

test('launches from Work add pop-up hooks that fire at once and need no shell', t => {
  const { manager, put } = fixture(t);
  const helper = put('Work/work-mcp.exe', '');
  const launch = manager.prepareLaunch(select(manager, 'lite'), undefined, helper);
  t.after(launch.cleanup);
  const { hooks, enabledPlugins } = read(value(launch.args, '--settings'));
  assert.deepEqual(enabledPlugins, { 'active@test': false, 'plugin@test': false }, 'the mode settings are kept, and name every plugin');
  const alert = kind => ({ type: 'command', command: helper, args: ['--terminal-alert', kind], timeout: 5 });
  assert.deepEqual(hooks, {
    PermissionRequest: [{ hooks: [alert('permission')] }],
    Stop: [{ hooks: [alert('reply')] }],
    Notification: [{ matcher: 'elicitation_dialog|elicitation_url_dialog', hooks: [alert('permission')] }],
  });
  const withoutHelper = manager.prepareLaunch(select(manager, 'full'), undefined, path.join(path.dirname(helper), 'missing.exe'));
  t.after(withoutHelper.cleanup);
  assert(!withoutHelper.args.includes('--settings'), 'no helper, no hooks');
});

test('builds lean and edited arguments, honoring browser condition and settings overrides', t => {
  const { manager, home, liteMcp, browserMcp } = fixture(t);
  const lite = manager.prepareLaunch(select(manager, 'lite'));
  const args = lite.args;
  assert.deepEqual(args.slice(0, 6), ['--tools', 'Read,Grep,Edit,Write,WebSearch,ToolSearch', '--strict-mcp-config', '--mcp-config', liteMcp, browserMcp]);
  assert(args.includes('--no-chrome'));
  assert.equal(lite.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
  assert.equal(lite.env.ENABLE_TOOL_SEARCH, 'true');
  assert.equal(read(value(args, '--settings')).disableBundledSkills, true);
  assert.match(fs.readFileSync(value(args, '--system-prompt-file'), 'utf8'), /# lite/);
  lite.cleanup();
  assert(!fs.existsSync(value(args, '--settings')));
  const edits = manager.prepareLaunch(select(manager, 'lite', { mcp: ['work-browser', 'user'], tools: [],
    plugins: ['plugin@test'], skills: { user: 'user', bundled: 'on' } }));
  const config = read(value(edits.args, '--settings'));
  assert.equal(value(edits.args, '--tools'), '');
  assert.equal(config.disableBundledSkills, false);
  assert.equal(config.skillOverrides.user, 'user-invocable-only');
  assert.deepEqual(config.enabledPlugins, { 'active@test': false, 'plugin@test': true });
  assert.equal(read(value(edits.args, '--mcp-config')).mcpServers['work-browser'].command, 'from-mode');
  edits.cleanup();

  const withoutBrowser = createManager({ home, env: {} });
  assert.deepEqual(select(withoutBrowser, 'lite').mcp, ['lite']);
  assert.throws(() => manager.prepareLaunch(select(manager, 'minimal', { tools: ['--not-a-tool'] })), /selection/);
});

test('saves new modes exclusively, copies prompt, and keeps a selected MCP after the source is gone', t => {
  const { manager, modeDir } = fixture(t);
  const raw = select(manager, 'lite', { id: 'my-mode', model: 'haiku', deepseek: true });
  const stock = fs.readFileSync(path.join(modeDir, 'lite/settings.json'));
  const result = manager.savePreset(raw);
  assert.equal(result.presets.at(-1).id, 'my-mode');
  const manifest = path.join(modeDir, 'manager-modes.json');
  assert.equal(read(manifest).saved[0].model, 'haiku');
  assert(readdir('my-mode').includes('claude-my-mode.ps1'));
  assert.throws(() => manager.savePreset(raw), /already exists/);
  assert.throws(() => manager.savePreset({ ...raw, id: '../outside' }), /lowercase/);
  assert.throws(() => manager.savePreset({ ...raw, id: 'full' }), /already exists/);
  assert.deepEqual(stock, fs.readFileSync(path.join(modeDir, 'lite/settings.json')));
  fs.unlinkSync(path.join(modeDir, 'lite/lite-tools.json'));
  const edited = manager.prepareLaunch(select(manager, 'my-mode', { deepseek: false }));
  assert.equal(value(edited.args, '--model'), 'haiku');
  assert.equal(read(value(edited.args, '--mcp-config')).mcpServers.lite.command, 'from-lite');
  assert.equal(fs.readFileSync(value(edited.args, '--system-prompt-file'), 'utf8'), '# lite');
  edited.cleanup();
  function readdir(id) { return fs.readdirSync(path.join(modeDir, id)); }
});

test('rejects duplicate names and existing commands without writing a partial batch', t => {
  const { manager, put, commandDir } = fixture(t);
  const existing = put('.local/bin/ALREADY.EXE', 'keep');
  const create = names => manager.createCommand({ preset: 'lite', names: names.map(name => ({ name })) });
  assert(manager.commands().includes('already'));
  assert.throws(() => create(['new', 'already']), /already exists/);
  assert.throws(() => create(['new', 'new']), /already exists/);
  assert.throws(() => create(['nul']), /lowercase/);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'keep');
  assert(!fs.existsSync(path.join(commandDir, 'new.cmd')));

  const { manager: preview } = fixture(t, { readOnly: true });
  assert.throws(() => preview.savePreset({ id: 'new' }), /preview/);
  assert.throws(() => preview.createCommand({ preset: 'lite', names: [{ name: 'new' }] }), /preview/);
});

test('runs disposable plain and DeepSeek .cmd shims and the same launcher used for a DeepSeek tab', {
  skip: process.platform !== 'win32',
}, t => {
  const { manager, home, commandDir, put } = fixture(t);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const fake = put('fake.cs', [
    'using System;',
    'public class P { public static int Main(string[] a) {',
    'foreach(var arg in a) Console.WriteLine("ARG:" + arg);',
    'Console.WriteLine("SEARCH:" + Environment.GetEnvironmentVariable("ENABLE_TOOL_SEARCH"));',
    'Console.WriteLine("PROVIDER:" + Environment.GetEnvironmentVariable("ANTHROPIC_BASE_URL"));',
    'Console.WriteLine("ACCOUNT:" + Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR"));',
    'return 7; }}',
  ].join('\n'));
  execFileSync(csc, ['/nologo', '/out:' + path.join(commandDir, 'claude.exe'), fake]);
  const env = { ...process.env, [Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') || 'PATH']:
    commandDir + path.delimiter + process.env.PATH, ANTHROPIC_BASE_URL: '' };
  const run = (cmd, extraEnv = {}) => spawnSync('cmd.exe', [cmd], {
    windowsVerbatimArguments: true, encoding: 'utf8', env: { ...env, ...extraEnv },
  });

  manager.savePreset(select(manager, 'minimal', { id: 'stub-mode', tools: [] }));
  const [plain, ds, ee] = manager.createCommand({ preset: 'stub-mode', names: [
    { name: 'my-claude', kind: 'full' }, { name: 'my-claude-ds', deepseek: true, kind: 'short' },
    { name: 'my-claudee', account: 'claudee', kind: 'full' },
  ] });
  const plainRun = run('/d /s /c ""' + plain + '" "extra argument""');
  assert.equal(plainRun.status, 7, plainRun.stderr + plainRun.stdout);
  assert.match(plainRun.stdout, /ARG:--tools\r?\nARG:\r?\n/);
  assert.match(plainRun.stdout, /ARG:extra argument/);
  const dsRun = run('/d /s /c ""' + ds + '""');
  assert.equal(dsRun.status, 7, dsRun.stderr + dsRun.stdout);
  assert.match(dsRun.stdout, /ARG:--permission-mode\r?\nARG:default/);
  assert.match(dsRun.stdout, /SEARCH:false/);
  assert.match(dsRun.stdout, /PROVIDER:https:\/\/api.deepseek.com/);

  const eeRun = run('/d /s /c ""' + ee + '" "extra argument""');
  assert.equal(eeRun.status, 7, eeRun.stderr + eeRun.stdout);
  assert(eeRun.stdout.includes('ACCOUNT:' + path.join(home, '.claudee')), eeRun.stdout);
  assert.match(eeRun.stdout, /ARG:extra argument/);
  assert.doesNotMatch(eeRun.stdout, /PROVIDER:https:/);

  const launch = manager.prepareLaunch(select(manager, 'lite', { deepseek: true }));
  t.after(launch.cleanup);
  const launched = run(launch.args, launch.env);
  assert.equal(launched.status, 7, launched.stderr + launched.stdout);
  assert.match(launched.stdout, /ARG:Read,Grep,Edit,Write,WebSearch\r?\n/);
  assert.doesNotMatch(launched.stdout, /ToolSearch/);
  assert.match(launched.stdout, /ARG:--permission-mode\r?\nARG:default/);
  assert.match(launched.stdout, /SEARCH:false/);

  // Chat's Model setting on DeepSeek: a plain mode goes through the same shim, with its model.
  const chat = manager.prepareLaunch(select(manager, 'lite'), undefined, undefined,
    { id: '11111111-2222-4333-8444-555555555555', provider: 'deepseek', model: 'deepseek-v4-pro' });
  t.after(chat.cleanup);
  assert.equal(chat.file, 'cmd.exe');
  const chatRun = run(chat.args, chat.env);
  assert.equal(chatRun.status, 7, chatRun.stderr + chatRun.stdout);
  assert.match(chatRun.stdout, /PROVIDER:https:/);
  assert.match(chatRun.stdout, /ARG:--model\r?\nARG:deepseek-v4-pro/);
  assert.doesNotMatch(chatRun.stdout, /ToolSearch/);
});

const presetOf = (data, id) => data.presets.find(p => p.id === id);

test('creates an empty prompt without registering a mode or touching existing folders', t => {
  const { manager, modeDir, put } = fixture(t);
  const made = manager.createPrompt({ id: 'draft' });
  assert.equal(made.file, path.join(modeDir, 'draft', 'system-prompt.md'));
  assert.equal(fs.readFileSync(made.file, 'utf8'), '');
  assert(made.catalog.prompts.some(p => p.id === 'draft'));
  assert(!presetOf(made, 'draft'));
  assert(!fs.existsSync(path.join(modeDir, 'manager-modes.json')));
  fs.writeFileSync(made.file, 'Keep my prompt');
  assert.throws(() => manager.createPrompt({ id: 'draft' }), /already exists/);
  assert.throws(() => manager.createPrompt({ id: 'full' }), /already exists/);
  assert.throws(() => manager.createPrompt({ id: '../outside' }), /lowercase/);
  const old = put('.claude/modes/occupied/notes.md', 'Keep my notes');
  assert.throws(() => manager.createPrompt({ id: 'occupied' }), /already exists/);
  assert.equal(fs.readFileSync(made.file, 'utf8'), 'Keep my prompt');
  assert.equal(fs.readFileSync(old, 'utf8'), 'Keep my notes');
  const { manager: preview } = fixture(t, { readOnly: true });
  assert.throws(() => preview.createPrompt({ id: 'draft' }), /preview/);
});

test('a mode can reuse a prompt-only folder without changing the prompt', t => {
  const { manager, modeDir, put } = fixture(t);
  const { file } = manager.createPrompt({ id: 'draft' });
  fs.writeFileSync(file, '# My prompt\r\n');
  assert.throws(() => manager.savePreset(select(manager, 'minimal', { id: 'draft' })), /Select the existing/);
  const saved = manager.savePreset(select(manager, 'lite', { id: 'draft', prompt: 'draft' }));
  assert.equal(presetOf(saved, 'draft').prompt, 'draft');
  assert.equal(fs.readFileSync(file, 'utf8'), '# My prompt\r\n');
  const launch = manager.prepareLaunch(select(manager, 'draft'));
  t.after(launch.cleanup);
  assert.equal(value(launch.args, '--system-prompt-file'), file);
  assert(fs.readFileSync(path.join(modeDir, 'draft', 'claude-draft.ps1'), 'utf8').includes(file));
  assert.throws(() => manager.savePreset(select(manager, 'draft', { id: 'draft' })), /already exists/);

  const note = put('.claude/modes/other/README.md', 'Existing mode');
  const other = put('.claude/modes/other/system-prompt.md', 'Existing prompt');
  assert.throws(() => manager.savePreset(select(manager, 'lite', { id: 'other', prompt: 'other' })), /not prompt-only/);
  assert.equal(fs.readFileSync(note, 'utf8'), 'Existing mode');
  assert.equal(fs.readFileSync(other, 'utf8'), 'Existing prompt');
});

test('a failed mode save rolls back its new files, not the reused prompt', t => {
  const { manager, modeDir } = fixture(t);
  const { file } = manager.createPrompt({ id: 'draft' });
  fs.writeFileSync(file, 'Do not delete');
  const dest = path.join(modeDir, 'manager-modes.json');
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === dest) throw new Error('test: could not publish manifest');
    return rename(from, to);
  });
  try {
    assert.throws(() => manager.savePreset(select(manager, 'lite', { id: 'draft', prompt: 'draft' })), /could not publish/);
  } finally { mock.mock.restore(); }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['system-prompt.md']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Do not delete');
  assert(!presetOf(manager.load(), 'draft'));
});

test('migrates the v1 sidecar without adopting hand-made commands, and owns all six variants', t => {
  const { manager, put, home, workData, modeDir } = fixture(t);
  const saved = manager.savePreset(select(manager, 'minimal', { id: 'draft' })).presets.at(-1);
  const { commands: _, custom: __, ...stored } = saved;
  const index = put('.claude/modes/manager-modes.json', { version: 1, saved: [stored] });
  const hand = put('.local/bin/claude-draft.cmd', 'hand-written');
  const wrapped = presetOf(manager.load(), 'draft');
  assert.equal(wrapped.custom, true);
  assert.deepEqual(wrapped.commands, []);
  assert.equal(read(index).version, 1);
  assert.throws(() => manager.createCommand({ preset: 'draft', names: [
    { name: 'mixed', deepseek: true, account: 'claudee' },
  ] }), /cannot also use DeepSeek/);
  assert.equal(manager.load().modesDir, modeDir);
  const names = [
    { name: 'claude-new', kind: 'full', deepseek: false },
    { name: 'claude-n', kind: 'short', deepseek: false },
    { name: 'claude-new-deepseek', kind: 'full', deepseek: true },
    { name: 'claude-n-ds', kind: 'short', deepseek: true },
    { name: 'claudee-new', kind: 'full', deepseek: false, account: 'claudee' },
    { name: 'claudee-n', kind: 'short', deepseek: false, account: 'claudee' },
  ];
  const files = manager.createCommand({ preset: 'draft', names });
  assert.deepEqual(presetOf(createManager({ home, workData }).load(), 'draft').commands, names);
  assert.equal(read(index).version, 2);
  assert(read(index).commands.every(c => c.mode === 'draft' && c.hash.length === 64));
  const alternate = fs.readFileSync(files[4], 'utf8');
  assert(alternate.includes('set "CLAUDE_CONFIG_DIR=' + path.join(home, '.claudee') + '"'));
  assert(!alternate.includes('claude-deepseek-env'));
  assert.equal(fs.readFileSync(hand, 'utf8'), 'hand-written');
});

test('renames a custom mode, fixes all launcher paths, and optionally renames its owned commands', t => {
  const { manager, modeDir, commandDir, put } = fixture(t);
  const manifest = path.join(modeDir, 'manager-modes.json');
  manager.savePreset(select(manager, 'lite', { id: 'draft' }));
  manager.createCommand({ preset: 'draft', names: [
    { name: 'claudee-draft', account: 'claudee' }, { name: 'claude-d', deepseek: true },
  ] });
  const manual = put('.local/bin/cl-draft.cmd', 'close to mode name, but not owned');
  const collision = put('.local/bin/CLAUDEE-TAKEN.EXE', 'keep');
  const before = fs.readFileSync(manifest);
  assert.throws(() => manager.renameMode({ from: 'draft', to: 'taken', commands: [
    { from: 'claudee-draft', to: 'claudee-taken' },
  ] }), /already exists/);
  assert.deepEqual(fs.readFileSync(manifest), before);
  assert(fs.existsSync(path.join(modeDir, 'draft', 'claude-draft.ps1')));
  assert.equal(fs.readFileSync(collision, 'utf8'), 'keep');

  const result = manager.renameMode({ from: 'draft', to: 'new', commands: [
    { from: 'claudee-draft', to: 'claudee-new' },
  ] });
  assert(!presetOf(result, 'draft'));
  assert.equal(presetOf(result, 'new').prompt, 'new');
  assert.deepEqual(presetOf(result, 'new').commands.map(s => s.name), ['claudee-new', 'claude-d']);
  const dir = path.join(modeDir, 'new');
  const script = fs.readFileSync(path.join(dir, 'claude-new.ps1'), 'utf8');
  for (const name of ['settings.json', 'mcp.json', 'system-prompt.md']) assert(script.includes(path.join(dir, name)));
  assert(!script.includes(path.join(modeDir, 'draft')));
  assert(!fs.existsSync(path.join(modeDir, 'draft')));
  assert(!fs.existsSync(path.join(commandDir, 'claudee-draft.cmd')));
  assert(fs.readFileSync(path.join(commandDir, 'claudee-new.cmd'), 'utf8').includes(path.join(dir, 'claude-new.ps1')));
  assert(fs.readFileSync(path.join(commandDir, 'claude-d.cmd'), 'utf8').includes(path.join(dir, 'claude-new.ps1')));
  assert.equal(fs.readFileSync(manual, 'utf8'), 'close to mode name, but not owned');
  manager.renameMode({ from: 'new', to: 'last', commands: [] });
  assert(fs.readFileSync(path.join(commandDir, 'claudee-new.cmd'), 'utf8').includes(path.join(modeDir, 'last/claude-last.ps1')));
});

test('rolls back a mode rename and command rewrites on manifest write failure', t => {
  const { manager, modeDir } = fixture(t);
  manager.savePreset(select(manager, 'lite', { id: 'draft' }));
  const [a, b] = manager.createCommand({ preset: 'draft', names: [
    { name: 'claude-draft' }, { name: 'claude-d' },
  ] });
  const manifest = path.join(modeDir, 'manager-modes.json');
  const original = path.join(modeDir, 'draft', 'claude-draft.ps1');
  const files = [a, b, manifest, original];
  const before = files.map(f => fs.readFileSync(f));
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === manifest) throw new Error('test: cannot write manifest');
    return rename(from, to);
  });
  try {
    assert.throws(() => manager.renameMode({ from: 'draft', to: 'next', commands: [
      { from: 'claude-draft', to: 'claude-next' },
    ] }), /cannot write manifest/);
  } finally { mock.mock.restore(); }
  assert.deepEqual(files.map(f => fs.readFileSync(f)), before);
  assert(!fs.existsSync(path.join(modeDir, 'next')));
  assert(!fs.existsSync(path.join(path.dirname(a), 'claude-next.cmd')));
});

test('edits commands on a mode but only when their manager fingerprints still match; full stays', async t => {
  const { manager, put, recycled } = fixture(t);
  const manual = put('.local/bin/hand.cmd', 'manual');
  const [a, b] = manager.createCommand({ preset: 'lite', names: [{ name: 'first' }, { name: 'second' }] });
  assert.throws(() => manager.renameMode({ from: 'full', to: 'other' }), /Bundled/);
  await assert.rejects(manager.deleteMode({ id: 'full' }), /Bundled/);
  assert.throws(() => manager.renameCommand({ from: 'hand', to: 'other' }), /Not a manager-owned/);
  await assert.rejects(manager.deleteCommand({ name: 'hand' }), /Not a manager-owned/);
  fs.writeFileSync(b, 'replaced');
  const changed = manager.renameCommand({ from: 'first', to: 'new-first' });
  assert.deepEqual(presetOf(changed, 'lite').commands.map(s => s.name), ['new-first']);
  assert(!fs.existsSync(a));
  await assert.rejects(manager.deleteCommand({ name: 'second' }), /Not a manager-owned/);
  const deleted = await manager.deleteCommand({ name: 'new-first' });
  assert.deepEqual(presetOf(deleted, 'lite').commands, []);
  assert.deepEqual(recycled.map(p => path.basename(p)), ['new-first.cmd']);
  assert.equal(fs.readFileSync(b, 'utf8'), 'replaced');
  assert.equal(fs.readFileSync(manual, 'utf8'), 'manual');
});

test('lite, minimal and dreaming are her own: listed from her folder, renamed and deleted like any mode', async t => {
  const { manager, modeDir, commandDir, recycled } = fixture(t);
  const first = manager.load();
  // Only full is bundled; the three come from her folder (no "lean" list written yet) as they were.
  assert.deepEqual(first.presets.map(p => [p.id, p.custom]), [['full', false], ['lite', true], ['minimal', true], ['dreaming', true]]);
  assert.deepEqual(presetOf(first, 'lite').tools, ['Read', 'Grep', 'Edit', 'Write', 'WebSearch', 'ToolSearch']);
  assert(!fs.existsSync(path.join(modeDir, 'manager-modes.json')), 'Reading wrote to her modes folder.');
  // A folder without a mode's files has no such mode.
  fs.rmSync(path.join(modeDir, 'minimal'), { recursive: true });
  assert(!presetOf(manager.load(), 'minimal'));
  // Renamed: its folder, launcher, files and commands move; it launches from there as before.
  const [cmd] = manager.createCommand({ preset: 'lite', names: [{ name: 'claude-l' }] });
  const renamed = manager.renameMode({ from: 'lite', to: 'light' });
  assert(!presetOf(renamed, 'lite') && presetOf(renamed, 'light').custom);
  assert.deepEqual(presetOf(renamed, 'light').commands.map(c => c.name), ['claude-l']);
  assert(fs.existsSync(path.join(modeDir, 'light', 'claude-light.ps1')) && !fs.existsSync(path.join(modeDir, 'lite')));
  assert.match(fs.readFileSync(cmd, 'utf8'), /light[\\/]claude-light.ps1/);
  const saved = JSON.parse(fs.readFileSync(path.join(modeDir, 'manager-modes.json'), 'utf8'));
  assert.deepEqual(saved.lean.map(m => [m.id, m.settings, m.prompt, m.script, m.mcp]), [
    ['light', path.join('light', 'settings.json'), path.join('light', 'system-prompt.md'), path.join('light', 'claude-light.ps1'), [path.join('light', 'lite-tools.json')]],
    ['dreaming', 'dreaming/settings.json', 'dreaming/system-prompt.md', 'dreaming/claude-dreaming.ps1', []],
  ]);
  const launch = manager.prepareLaunch(select(manager, 'light'));
  launch.cleanup();
  assert(launch.args.includes(path.join(modeDir, 'light', 'system-prompt.md')), launch.args.join(' '));
  // Deleted: to the Recycle Bin, with its commands; and it stays gone.
  const gone = await manager.deleteMode({ id: 'light' });
  assert(!presetOf(gone, 'light'));
  assert.deepEqual(recycled.map(p => path.basename(p)), ['claude-l.cmd', 'light']);
  assert(!presetOf(manager.load(), 'lite') && !presetOf(manager.load(), 'light'));
  assert(fs.existsSync(path.join(commandDir)));
});

test('the tool list: Work\'s own, with what Claude Code reports added, asked once per claude.exe', async t => {
  const asked = [];
  let reports = ['Task', 'Read', 'BrandNew', 'mcp__x__y'];
  const { manager, put } = fixture(t, { probeTools: async exe => { asked.push(exe); return { tools: reports.filter(n => !n.startsWith('mcp__')), skills: ['new-bundled', 'anthropic-skills:new'] }; } });
  const ids = () => manager.load().catalog.tools.map(t => t.id);
  // No claude.exe: Work's list, nothing asked.
  const builtin = ids();
  assert(builtin.includes('AskUserQuestion') && !builtin.includes('BrandNew'));
  await manager.toolsReady();
  assert.equal(asked.length, 0);
  // With one: asked in the background; the next look has its new tool, Task as Agent, and keeps
  // the tools only an interactive session reports.
  const exe = put('.local/bin/claude.exe', 'one');
  assert.deepEqual(ids(), builtin);
  await manager.toolsReady();
  const now = manager.load().catalog.tools;
  assert.deepEqual(now.find(t => t.id === 'BrandNew'), { id: 'BrandNew', note: 'Reported by Claude Code' });
  assert(!now.some(t => t.id === 'Task') && now.some(t => t.id === 'Agent') && now.some(t => t.id === 'AskUserQuestion'));
  assert.deepEqual(now.map(t => t.id), [...now.map(t => t.id)].sort((a, b) => a.localeCompare(b)));
  // Its bundled skills too, so a mode can turn off one that came with a new Claude Code.
  const bundled = manager.load();
  assert.deepEqual(bundled.catalog.skills.filter(s => s.id.endsWith('new') || s.id === 'new-bundled'), [
    { id: 'new-bundled', group: 'Bundled' }, { id: 'anthropic-skills:new', group: 'Anthropic' }]);
  assert.equal(presetOf(bundled, 'lite').skills['new-bundled'], 'off');
  // A mode can use it.
  manager.prepareLaunch(select(manager, 'minimal', { tools: ['Read', 'BrandNew'] })).cleanup();
  ids(); await manager.toolsReady();
  assert.equal(asked.length, 1, 'Asked again for the same claude.exe.');
  // A new claude.exe: asked again.
  reports = ['Read', 'Newer'];
  fs.writeFileSync(exe, 'two, longer');
  ids(); await manager.toolsReady();
  assert.equal(asked.length, 2);
  assert(ids().includes('Newer') && !ids().includes('BrandNew'));
});

test('recycles a custom mode and only the commands still owned by it', async t => {
  const { manager, modeDir, recycled, recycle } = fixture(t);
  manager.savePreset(select(manager, 'minimal', { id: 'draft' }));
  const [owned, replaced] = manager.createCommand({ preset: 'draft', names: [
    { name: 'claude-draft' }, { name: 'claude-other' },
  ] });
  fs.writeFileSync(replaced, 'new contents');
  const result = await manager.deleteMode({ id: 'draft' });
  assert(!presetOf(result, 'draft'));
  assert.deepEqual(recycled, [owned, path.join(modeDir, 'draft')]);
  assert.equal(fs.readFileSync(replaced, 'utf8'), 'new contents');
  assert(fs.existsSync(path.join(recycle, 'draft', 'claude-draft.ps1')));
});

test('on a Recycle Bin failure leaves the mode and unprocessed commands available for retry', async t => {
  const recycled = [];
  const { manager } = fixture(t, { trashItem: async file => {
    if (file.endsWith('remain.cmd')) throw new Error('Recycle Bin unavailable');
    fs.renameSync(file, file + '.recycled');
    recycled.push(file);
  } });
  manager.savePreset(select(manager, 'minimal', { id: 'retry' }));
  const [first] = manager.createCommand({ preset: 'retry', names: [{ name: 'first' }, { name: 'remain' }] });
  await assert.rejects(manager.deleteMode({ id: 'retry' }), /unavailable/);
  assert.deepEqual(recycled, [first]);
  assert.deepEqual(presetOf(manager.load(), 'retry').commands.map(p => p.name), ['remain']);
  const { manager: preview } = fixture(t, { readOnly: true });
  assert.throws(() => preview.renameMode({ from: 'lite', to: 'other' }), /preview/);
  assert.throws(() => preview.deleteMode({ id: 'lite' }), /preview/);
  assert.throws(() => preview.renameCommand({ from: 'hi', to: 'other' }), /preview/);
  assert.throws(() => preview.deleteCommand({ name: 'hi' }), /preview/);
});

// Her report: "Not sent: Invalid or stale tools selection. Reopen the manager." Chat keeps the modes it
// loaded for the window's folder; a conversation in another folder, or a server gone since, sent a list
// that folder doesn't have. A Chat launch starts anyway; the manager's own launch still says so.
test('a Chat launch whose ticks went stale starts with what this folder has', t => {
  const { manager, put, home } = fixture(t);
  put('a/.mcp.json', { mcpServers: { proj: { command: 'from-project' } } });
  const a = path.join(home, 'a'), b = path.join(home, 'b');
  fs.mkdirSync(b, { recursive: true });
  const inA = manager.load(a);
  const full = inA.presets.find(p => p.id === 'full');
  assert(inA.catalog.mcp.some(m => m.id === 'proj'), 'the project server is in folder a\'s list');
  const saved = { ...select(manager, 'full'), mcp: [...full.mcp], saved: true };
  if (!saved.mcp.includes('proj')) saved.mcp.push('proj');
  assert.throws(() => manager.prepareLaunch(saved, b), /Invalid or stale mcp selection/, 'the manager\'s own launch still checks');
  const id = '00000000-0000-4000-8000-000000000001';
  const launch = manager.prepareLaunch(saved, b, undefined, { id });
  t.after(launch.cleanup);
  assert(!launch.args.includes('--strict-mcp-config'), 'full session: the folder\'s own servers, as Claude Code loads them');
  assert.equal(value(launch.args, '--session-id'), id);
  // Her own ticks: the ones still there, the rest dropped.
  const own = { ...select(manager, 'lite'), mcp: ['lite', 'proj'], plugins: ['active@test', 'gone@test'], tools: ['Read', 'NoSuchTool'] };
  const mine = manager.prepareLaunch(own, b, undefined, { id });
  t.after(mine.cleanup);
  assert.equal(value(mine.args, '--tools'), 'Read');
  assert.deepEqual(read(value(mine.args, '--mcp-config')).mcpServers ? Object.keys(read(value(mine.args, '--mcp-config')).mcpServers) : ['lite'], ['lite']);
});

// Her report: "slash cmd can get the cmd that are not ticked in the Claude Code manager … only tools and
// skills, connectors, and so on, that are selected would be on. That's also for new skills and new slash cmd."
// Claude Code loads what a mode's settings don't name, so they name everything.
test('skills, commands and plugins added after a mode was saved are off in it, until ticked', t => {
  const { manager, put, modeDir, home } = fixture(t);
  manager.savePreset(select(manager, 'lite', { id: 'mine', skills: { user: 'on' } }));
  manager.savePreset(select(manager, 'full', { id: 'all' }));
  const settings = id => read(path.join(modeDir, id, 'settings.json'));
  // Dreaming's own settings don't name this one: it loads it now, and goes on doing so.
  put('.claude/skills/before/SKILL.md', '# before');
  assert.equal(manager.syncModes(), true);
  assert.equal(settings('dreaming').skillOverrides.before, 'on');
  assert.equal(settings('dreaming').skillOverrides.user, 'user-invocable-only', 'What it named stays.');
  assert.equal(settings('mine').skillOverrides.before, 'off');
  assert.equal(settings('mine').skillOverrides.user, 'on');
  assert.equal(manager.syncModes(), false, 'Written again with nothing new.');
  // New since.
  put('.claude/skills/later/SKILL.md', '# later');
  put('.claude/skills/synced/account/report/SKILL.md', '# report');
  put('.claude/commands/git/commit.md', 'Commit');
  put('.claude/plugins/installed_plugins.json', { plugins: { 'plugin@test': [], 'fresh@test': [] } });
  put('.claude/settings.json', { enabledPlugins: { 'active@test': true, 'fresh@test': true } });
  const loaded = manager.load();
  assert.deepEqual(loaded.catalog.skills.find(s => s.id === 'git:commit'), { id: 'git:commit', group: 'Your commands' });
  for (const id of ['later', 'git:commit', 'anthropic-skills:report']) {
    assert.equal(presetOf(loaded, 'dreaming').skills[id], 'off', id + ' shows as ticked.');
    assert.equal(presetOf(loaded, 'full').skills[id], 'on', 'A full session has everything.');
  }
  assert(!presetOf(loaded, 'dreaming').plugins.includes('fresh@test') && presetOf(loaded, 'full').plugins.includes('fresh@test'));
  assert.equal(manager.syncModes(), true);
  for (const id of ['mine', 'lite', 'dreaming']) {
    const s = settings(id);
    assert.deepEqual([s.skillOverrides.later, s.skillOverrides['git:commit'], s.skillOverrides['anthropic-skills:report'], s.enabledPlugins['fresh@test']],
      ['off', 'off', 'off', false], id);
  }
  assert(!fs.existsSync(path.join(modeDir, 'all', 'settings.json')), 'A mode saved from a full session as it is stays one.');
  // A folder's own skills and commands, known only at launch.
  put('proj/.claude/skills/local/SKILL.md', '# local');
  put('proj/.claude/commands/here.md', 'Here');
  for (const id of ['dreaming', 'mine']) {
    const launch = manager.prepareLaunch(select(manager, id), path.join(home, 'proj'));
    const s = read(value(launch.args, '--settings')).skillOverrides;
    launch.cleanup();
    assert.deepEqual([s.local, s.here], ['off', 'off'], id);
  }
});

test('Chat starts a saved mode as it is now: a skill newer than its lists is on in Full, off in the rest', t => {
  const { manager, put } = fixture(t);
  manager.syncModes(); // as Work does when it starts
  const full = { ...select(manager, 'full'), saved: true }, lite = { ...select(manager, 'lite'), saved: true };
  const unsaved = select(manager, 'full');
  put('.claude/skills/later/SKILL.md', '# later');
  const id = '00000000-0000-4000-8000-000000000001';
  for (const raw of [full, unsaved]) {
    const launch = manager.prepareLaunch(raw, undefined, undefined, { id });
    launch.cleanup();
    assert(!launch.args.includes('--settings'), 'A full session got settings of its own.');
  }
  const launch = manager.prepareLaunch(lite, undefined, undefined, { id });
  const s = read(value(launch.args, '--settings'));
  launch.cleanup();
  assert.equal(s.skillOverrides.later, 'off');
});

test('modes stay in sync while Work runs; a preview never writes', async t => {
  const { manager, put, modeDir } = fixture(t);
  const stop = manager.keepInSync({ wait: 50, warn: () => {} });
  t.after(stop);
  const until = async (ok, what) => { for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(what); };
  const skills = () => read(path.join(modeDir, 'lite/settings.json')).skillOverrides;
  await until(() => fs.existsSync(path.join(modeDir, 'manager-modes.json')), 'Not synced at the start.');
  put('.claude/skills/later/SKILL.md', '# later');
  await until(() => skills().later === 'off', 'A new skill was not turned off.');
  put('.claude/commands/note.md', 'Note');
  await until(() => skills().note === 'off', 'A new command was not turned off.');
  const preview = fixture(t, { readOnly: true });
  preview.manager.keepInSync({ wait: 1 })();
  assert.throws(() => preview.manager.syncModes(), /preview/);
});

test('Replace puts the ticks in place of a mode: same name and commands, hand-made lines kept, the old one recycled', async t => {
  const { manager, modeDir, recycled, recycle } = fixture(t);
  manager.savePreset(select(manager, 'lite', { id: 'mine' }));
  const [cmd] = manager.createCommand({ preset: 'mine', names: [{ name: 'claude-mine' }] });
  const command = fs.readFileSync(cmd, 'utf8');
  const script = path.join(modeDir, 'mine/claude-mine.ps1'), settings = path.join(modeDir, 'mine/settings.json');
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace('if ($PSVersionTable', '# Added by hand\nif ($PSVersionTable'));
  fs.writeFileSync(settings, JSON.stringify({ ...read(settings), outputStyle: 'hers' }));
  const byHand = fs.readFileSync(script, 'utf8');
  // Only a skill: the launcher isn't touched.
  let out = await manager.replaceMode(select(manager, 'mine', { id: 'mine', skills: { user: 'on' } }));
  assert.equal(presetOf(out, 'mine').skills.user, 'on');
  assert.equal(read(settings).skillOverrides.user, 'on');
  assert.equal(read(settings).outputStyle, 'hers');
  assert.equal(fs.readFileSync(script, 'utf8'), byHand);
  assert.equal(recycled.length, 1);
  assert.equal(read(path.join(recycle, path.basename(recycled[0]), 'settings.json')).skillOverrides.user, 'off');
  assert.deepEqual(fs.readdirSync(modeDir).filter(n => /replaced/.test(n)), [], 'The copy stayed in the modes folder.');
  // Tools, servers, prompt and model, from another mode's ticks.
  out = await manager.replaceMode(select(manager, 'minimal', { id: 'mine', tools: ['Read', 'Bash', 'ToolSearch'], mcp: ['work-browser', 'user'], model: 'haiku' }));
  const now = presetOf(out, 'mine');
  assert.deepEqual([now.tools, now.mcp, now.model, now.prompt, now.label], [['Read', 'Bash', 'ToolSearch'], ['work-browser', 'user'], 'haiku', 'mine', 'mine']);
  assert.deepEqual(now.commands.map(c => c.name), ['claude-mine']);
  assert.equal(fs.readFileSync(cmd, 'utf8'), command);
  const text = fs.readFileSync(script, 'utf8');
  assert.match(text, /'Read,Bash,ToolSearch'/);
  assert.match(text, /'Read,Bash'/, 'its DeepSeek side');
  assert.doesNotMatch(text, /Read,Grep/);
  assert.match(text, /# Added by hand/);
  assert.equal(text.match(/\$flags = @\('--tools'/g).length, 2);
  assert.equal(fs.readFileSync(path.join(modeDir, 'mine/system-prompt.md'), 'utf8'), '# minimal');
  assert.deepEqual(Object.keys(read(path.join(modeDir, 'mine/mcp.json')).mcpServers), ['work-browser', 'user']);
  // A full session's ticks: everything, as Full has it.
  out = await manager.replaceMode(select(manager, 'full', { id: 'mine' }));
  const launch = manager.prepareLaunch(select(manager, 'mine'));
  launch.cleanup();
  assert.deepEqual(launch.args, []);
  await assert.rejects(async () => manager.replaceMode(select(manager, 'lite', { id: 'full' })), /Bundled/);
  await assert.rejects(async () => manager.replaceMode(select(manager, 'lite', { id: 'nope' })), /Unknown/);
});

test('Replace on a mode from her own folder keeps its launcher for a skill, and takes it over for a tool', async t => {
  const { manager, modeDir, recycled } = fixture(t);
  const script = path.join(modeDir, 'dreaming/claude-dreaming.ps1');
  await manager.replaceMode(select(manager, 'dreaming', { id: 'dreaming', skills: { user: 'on' } }));
  assert.equal(fs.readFileSync(script, 'utf8'), '# stock launcher');
  assert.equal(read(path.join(modeDir, 'dreaming/settings.json')).skillOverrides.user, 'on');
  assert.deepEqual(read(path.join(modeDir, 'manager-modes.json')).saved, []);
  const out = await manager.replaceMode(select(manager, 'dreaming', { id: 'dreaming', tools: ['Read'] }));
  assert.deepEqual(presetOf(out, 'dreaming').tools, ['Read']);
  assert.equal(out.presets.filter(p => p.id === 'dreaming').length, 1);
  assert.match(fs.readFileSync(script, 'utf8'), /'--tools', 'Read'/);
  assert.equal(fs.readFileSync(path.join(modeDir, 'dreaming/system-prompt.md'), 'utf8'), '# dreaming');
  assert.equal(recycled.length, 2);
});

test('a Replace that fails changes nothing', async t => {
  let fail = true;
  const { manager, modeDir } = fixture(t, { trashItem: async file => { if (fail) throw new Error('Recycle Bin unavailable'); fs.rmSync(file, { recursive: true }); } });
  manager.savePreset(select(manager, 'lite', { id: 'mine' }));
  const all = () => fs.readdirSync(modeDir, { recursive: true }).sort().map(n => { const f = path.join(modeDir, n); return [n, fs.statSync(f).isFile() ? fs.readFileSync(f, 'utf8') : '']; });
  const before = all();
  const ticks = select(manager, 'mine', { id: 'mine', tools: ['Read'] });
  await assert.rejects(manager.replaceMode(ticks), /unavailable/);
  assert.deepEqual(all(), before);
  fail = false;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => { if (String(to).endsWith('manager-modes.json')) throw new Error('disk full'); return rename(from, to); });
  await assert.rejects(manager.replaceMode(ticks), /disk full/);
  t.mock.restoreAll();
  assert.deepEqual(all(), before);
});
