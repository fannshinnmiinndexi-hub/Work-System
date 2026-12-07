// What may reach Claude Code's command line from Chat (chat-sessions.cjs chatSession), and the
// claude / claudee wrappers Work's terminals put first on PATH (scripts/agent-bin).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chatSession } = require('../electron/chat-sessions.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e', OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

test('a launch request: only known IDs, models, efforts, modes and profiles, and real folders', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-launch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, '');

  assert.equal(chatSession(undefined), undefined, 'no session: a plain Claude Code launch');
  assert.equal(chatSession(null), undefined);
  assert.deepEqual(chatSession({ id: ID, model: 'haiku', effort: 'low', permissionMode: 'plan', account: 'claudee', cwd: dir, addDirs: [dir] }),
    { id: ID, resume: false, forkFrom: undefined, model: 'haiku', effort: 'low', permissionMode: 'plan', addDirs: [dir], account: 'claudee', cwd: dir, provider: undefined });
  assert.deepEqual(chatSession({ id: ID, resume: true, addDirs: [] }),
    { id: ID, resume: true, forkFrom: undefined, model: undefined, effort: undefined, permissionMode: undefined, addDirs: undefined, account: undefined, cwd: undefined, provider: undefined });
  assert.equal(chatSession({ id: OTHER, forkFrom: ID }).forkFrom, ID);
  // DeepSeek (Settings › Model): its models only with its provider; Claude's names go there too.
  assert.equal(chatSession({ id: ID, provider: 'deepseek', model: 'deepseek-v4-pro' }).provider, 'deepseek');
  assert.equal(chatSession({ id: ID, provider: 'deepseek', model: 'deepseek-flash[1m]' }).model, 'deepseek-flash[1m]');
  assert.equal(chatSession({ id: ID, provider: 'deepseek', model: 'opus', resume: true }).model, 'opus');
  assert.throws(() => chatSession({ id: ID, model: 'deepseek-v4-pro' }), /Unknown model/);
  assert.throws(() => chatSession({ id: ID, provider: 'deepseek', model: 'deepseek-v4-pro --dangerously-skip-permissions' }), /Unknown model/);
  assert.throws(() => chatSession({ id: ID, provider: 'openai' }), /Unknown model provider/);
  // A past conversation resumes in its last mode, Don't ask included.
  assert.equal(chatSession({ id: ID, resume: true, permissionMode: 'dontAsk' }).permissionMode, 'dontAsk');

  const refused = [
    [{ id: '../x' }, /conversation ID/], ['text', /conversation ID/], [{ id: ID.toUpperCase() + 'x' }, /conversation ID/],
    [{ id: ID, model: 'opus --dangerously-skip-permissions' }, /Unknown model/],
    [{ id: ID, effort: 'ultra' }, /Unknown effort/],
    [{ id: ID, permissionMode: 'default' }, /Unknown permission mode/],
    [{ id: ID, account: '../.ssh' }, /Unknown profile/],
    [{ id: ID, resume: true, permissionMode: 'bypassPermissions' }, /only for a new conversation/],
    [{ id: OTHER, forkFrom: ID, permissionMode: 'bypassPermissions' }, /only for a new conversation/],
    [{ id: OTHER, forkFrom: 'x' }, /conversation to fork/],
    [{ id: OTHER, forkFrom: ID, resume: true }, /conversation to fork/],
    [{ id: ID, cwd: 'relative\\folder' }, /folder for the conversation/],
    [{ id: ID, cwd: path.join(dir, 'gone') }, /folder for the conversation/],
    [{ id: ID, cwd: file }, /folder for the conversation/],
    [{ id: ID, cwd: dir + '\n' }, /folder for the conversation/],
    [{ id: ID, cwd: 5 }, /folder for the conversation/],
    [{ id: ID, addDirs: dir }, /folder to add/],
    [{ id: ID, addDirs: [path.join(dir, '"x')] }, /folder to add/],
    [{ id: ID, addDirs: [file] }, /folder to add/],
    [{ id: ID, addDirs: ['.'] }, /folder to add/],
  ];
  for (const [s, error] of refused) assert.throws(() => chatSession(s), error, JSON.stringify(s));
  assert.equal(chatSession({ id: ID, addDirs: Array(12).fill(dir) }).addDirs.length, 8, 'at most eight');
});

// The wrappers run the real claude (the next one on PATH) with Work's hooks file, except for
// subcommands and one-shot runs; a fake claude.cmd records what it got.
test('claude typed in a Work terminal: the real one, with Work\'s pop-up hooks when there are any', { skip: process.platform !== 'win32' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-agent-bin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'), real = path.join(dir, 'real');
  fs.mkdirSync(bin); fs.mkdirSync(real);
  for (const name of ['claude', 'claudee']) {
    fs.copyFileSync(path.join(here, '..', 'scripts', 'agent-bin', name + '.cmd'), path.join(bin, name + '.cmd'));
    fs.writeFileSync(path.join(real, name + '.cmd'), `@echo off\r\necho ${name}^|%*\r\nexit /b 7\r\n`);
  }
  const hooks = path.join(dir, 'alerts.json');
  fs.writeFileSync(hooks, '{}');
  const run = (name, args, env = {}) => {
    try {
      return { out: execFileSync('cmd.exe', ['/d', '/s', '/c', `${name}.cmd ${args}`], { cwd: dir, encoding: 'utf8', windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${bin};${real};${process.env.SystemRoot}\\System32`, WORK_CLAUDE_ALERTS: hooks, ...env } }).trim(), code: 0 };
    } catch (e) { return { out: String(e.stdout).trim(), err: String(e.stderr).trim(), code: e.status }; }
  };
  const resumed = run('claude', '--resume abc');
  assert.equal(resumed.out, `claude|--settings "${hooks}" --resume abc`);
  assert.equal(resumed.code, 7, 'the real one\'s exit code comes back');
  assert.equal(run('claudee', '"two words"').out, `claudee|--settings "${hooks}" "two words"`);
  assert.equal(run('claude', '"fix (this) & that"').out, `claude|--settings "${hooks}" "fix (this) & that"`, 'a quoted prompt with ( ) and &');
  for (const args of ['-p hi', '--print hi', 'mcp list', 'PLUGIN install x', '--version', 'update'])
    assert.equal(run('claude', args).out, `claude|${args}`, `${args}: passes through`);
  assert.equal(run('claude', 'hi', { WORK_CLAUDE_ALERTS: path.join(dir, 'gone.json') }).out, 'claude|hi', 'no hooks file: as typed');
  assert.equal(run('claude', 'hi', { WORK_CLAUDE_ALERTS: '' }).out, 'claude|hi');
  fs.rmSync(path.join(real, 'claude.cmd'));
  const missing = run('claude', 'hi');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /claude is not installed/);
});
