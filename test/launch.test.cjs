'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { launchMode, routeLaunch, terminalPid } = require('../src/app/launch.cjs');

test('packaged mode is selected by exe, not by arguments', () => {
  assert.equal(launchMode(true, 'C:\\Suite\\WORK.exe', ['Work.exe', '--mode=mini']), 'work');
  assert.equal(launchMode(true, 'C:\\Suite\\Mini Browser.exe', ['Mini Browser.exe', '--mode=work']), 'mini');
  assert.equal(launchMode(false, 'electron.exe', ['electron.exe', '.', '--mode=work']), 'work');
  assert.equal(launchMode(false, 'electron.exe', ['electron.exe', '.']), 'mini');
});

test('the existing process routes the second launch and preserves Work launch context', async () => {
  const mini = { open: () => 'mini' };
  const work = { openFromLaunch: (...args) => Promise.resolve(args) };
  const data = { mode: 'work', argv: ['Work.exe', 'project'], cwd: path.resolve('.'), ppid: 123 };
  assert.deepEqual(await routeLaunch(data, mini, work), [data.argv, data.cwd, data]);
  assert.equal(routeLaunch({ ...data, mode: 'mini' }, mini, work), 'mini');
  assert.equal(routeLaunch({ ...data, ppid: 'not a PID' }, mini, work), 'mini');
});

test('`work-remote` starts Work --remote in its folder and passes on the terminal that ran it', {
  skip: process.platform !== 'win32' && 'Windows launcher',
}, async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync, spawnSync } = require('node:child_process');
  const { compileLauncher } = require('../scripts/compile-mcp.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-remote-launcher-'));
  try {
    const launcher = path.join(dir, 'work-remote.exe');
    compileLauncher(launcher, 'work-remote.cs');
    const folder = path.join(dir, 'a project');
    fs.mkdirSync(folder);
    // Without Work beside it, the command says so.
    const alone = spawnSync(launcher, [], { cwd: folder, encoding: 'utf8', windowsHide: true });
    assert.equal(alone.status, 1);
    assert.match(alone.stderr, /Work is not installed next to this command/);
    // A stand-in Work.exe writes down how it was started.
    const stub = path.join(dir, 'stub.cs');
    fs.writeFileSync(stub, 'using System; using System.IO; static class Stub { static void Main(string[] args) {\n' +
      '  File.WriteAllText(Environment.GetEnvironmentVariable("WORK_STUB_OUT"), string.Join("|", new[] { string.Join(" ", args),\n' +
      '    Environment.GetEnvironmentVariable("WORK_LAUNCHER_PID"), Environment.GetEnvironmentVariable("ELECTRON_NO_ATTACH_CONSOLE"), Environment.CurrentDirectory }));\n} }\n');
    const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    execFileSync(compiler, ['/nologo', '/target:winexe', '/out:' + path.join(dir, 'Work.exe'), stub], { windowsHide: true });
    const out = path.join(dir, 'started.txt');
    const run = spawnSync(launcher, [], { cwd: folder, encoding: 'utf8', windowsHide: true, env: { ...process.env, WORK_STUB_OUT: out } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Opening Work Remote/);
    const end = Date.now() + 10000;
    while (!fs.existsSync(out) && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
    // This test's process ran the command, so it stands for the terminal Work closes.
    assert.deepEqual(fs.readFileSync(out, 'utf8').split('|'), ['--remote', String(process.pid), '1', folder]);
    // The same program as `chat` (Chat, local only) and `work-r` (Work Remote).
    for (const [name, args, said] of [['chat', '--chat', /Opening Work Chat\.\.\./], ['work-r', '--remote', /Opening Work Remote/]]) {
      const copy = path.join(dir, name + '.exe');
      fs.copyFileSync(launcher, copy);
      fs.rmSync(out, { force: true });
      const ran = spawnSync(copy, [], { cwd: folder, encoding: 'utf8', windowsHide: true, env: { ...process.env, WORK_STUB_OUT: out } });
      assert.equal(ran.status, 0, ran.stderr);
      assert.match(ran.stdout, said);
      const until = Date.now() + 10000;
      while (!fs.existsSync(out) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(fs.readFileSync(out, 'utf8').split('|')[0], args, name);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('`minibrowser` from a terminal passes that terminal on to MiniBrowser', () => {
  const calls = [];
  const mini = { open: options => calls.push(options) };
  routeLaunch({ mode: 'mini', argv: ['Mini Browser.exe', '--terminal=4321'] }, mini, {});
  routeLaunch({ mode: 'mini', argv: ['Mini Browser.exe'] }, mini, {});
  routeLaunch({ mode: 'mini', argv: ['Mini Browser.exe', '--terminal=-3'] }, mini, {});
  assert.deepEqual(calls, [{ defaultSize: true, terminal: 4321 }, { defaultSize: true }, { defaultSize: true }]);
  assert.equal(terminalPid(['x', '--terminal=12abc']), 0);
});

test('Dreaming.exe and --mode=dreaming start Dreaming; a second start goes to its window', () => {
  assert.equal(launchMode(true, 'C:\\Suite\\Dreaming.exe', ['Dreaming.exe', '--mode=work']), 'dreaming');
  assert.equal(launchMode(false, 'electron.exe', ['electron.exe', '.', '--mode=dreaming']), 'dreaming');
  const calls = [];
  const dreaming = { open: options => calls.push(options) };
  const argv = ['Dreaming.exe', '--memory=C:\\m\\.dreaming', '--terminal=77', 7];
  routeLaunch({ mode: 'dreaming', argv }, { open: () => assert.fail('not MiniBrowser') }, {}, dreaming);
  routeLaunch({ mode: 'dreaming', argv: 'not a list' }, {}, {}, dreaming);
  assert.deepEqual(calls, [{ argv: argv.slice(0, 3), terminal: 77 }, { argv: [], terminal: 0 }]);
});

test('Windows URL launches preserve the login URL and never treat it as a Work path', () => {
  const { launchWebUrl } = require('../src/app/launch.cjs');
  const url = 'https://login.example/auth?state=a%2Bb&next=%2Fcallback#return';
  const argv = ['Mini Browser.exe', '--open-url', '--', url];
  assert.equal(launchWebUrl(argv), url);
  const calls = [];
  routeLaunch({ mode: 'mini', argv }, { open: opts => calls.push(opts) }, {});
  assert.deepEqual(calls, [{ defaultSize: true, url }]);
  for (const value of ['file:///C:/test', 'codex://auth', 'https://user:pass@host/', 'https://host/" --foo', 'http:example.com', 'https://host/a b']) {
    assert.equal(launchWebUrl([...argv.slice(0, -1), value]), undefined);
  }
  assert.equal(launchWebUrl([argv[0], url]), undefined);
  assert.equal(launchWebUrl([...argv, '--terminal=4']), undefined);
});

test('desktop handoffs reject OS handlers, paths and malformed URLs', () => {
  const { externalScheme } = require('../src/external-apps.cjs');
  assert.equal(externalScheme('codex://oauth_callback?code=a%2Bb&state=fixture'), 'codex');
  for (const value of ['ms-settings://', 'ms-msdt://x', 'file:///C:/x', 'smb://share', 'https://host', 'javascript:alert(1)',
    'codex://foo%0d%0Abar', 'codex://a@host', 'codex://host/"', 'codex://host/%22', 'codex://host/\\abc']) {
    assert.equal(externalScheme(value), null);
  }
});

test('Windows file requests only accept supported local files and match installer registrations', () => {
  const { launchFile } = require('../src/app/launch.cjs');
  const { FILE_GROUPS } = require('../src/local-files.cjs');
  const installer = require('node:fs').readFileSync(require('node:path').join(__dirname, '../scripts/installer.nsh'), 'utf8');
  const types = (macro) => [...installer.split(`!macro ${macro} op`)[1].split('!macroend')[0].matchAll(/!insertmacro \$\{op\} (\w+)/g)].map(match => match[1]);
  // Her rule (2026-12-05): no type offered by both. Markdown is Work's; Work has only what MiniBrowser
  // can't open; MiniBrowser has the rest of what it opens.
  const opens = FILE_GROUPS.flatMap(group => group.extensions), markdown = ['md', 'markdown'];
  assert.deepEqual(types('miniFileTypes'), opens.filter((e) => !markdown.includes(e)));
  // Work's own Open with list: each a type Work shows (its editor's languages, plain text, media).
  const work = types('workFileTypes');
  assert.ok(markdown.every((e) => work.includes(e)), 'Markdown is Work’s');
  assert.deepEqual(work.filter((e) => opens.includes(e) && !markdown.includes(e)), [], 'Work offers a type MiniBrowser opens');
  assert.deepEqual(types('workDroppedTypes').filter((e) => work.includes(e)), [], 'A type dropped from Work is still registered');
  // monaco.js imports Monaco, so its table of languages is read as text.
  const monacoSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '../work/src/monaco.js'), 'utf8');
  const languages = new Set([...monacoSrc.split('const byExt = {')[1].split('};')[0].matchAll(/(\w+):/g)].map((m) => m[1]));
  const plain = ['txt', 'log', 'csv', 'tsv', 'jsonc', 'jsonl', 'cfg', 'conf', 'env', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico',
    'mp4', 'm4v', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'flac', 'pdf'];
  assert.ok(work.includes('md') && new Set(work).size === work.length, 'Markdown, each type once');
  for (const ext of work) assert.ok(languages.has(ext) || plain.includes(ext), `Work shows .${ext}`);
  const file = String.raw`C:\My files\report #1.PDF`, command = ['Mini Browser.exe', '--open-file', '--'];
  assert.equal(launchFile([...command, file]), file);
  const calls = [];
  routeLaunch({ mode: 'mini', argv: [...command, file] }, { open: opts => calls.push(opts) }, {});
  assert.deepEqual(calls, [{ defaultSize: true, files: [file] }]);
  for (const value of [String.raw`\\server\share\page.html`, String.raw`\\?\C:\notes.txt`, String.raw`C:\notes.txt:stream.txt`,
    'notes.txt', String.raw`C:\script.ps1`, String.raw`C:\shortcut.url`, String.raw`C:\package.zip`, String.raw`C:\install.exe`, String.raw`C:\sheet.xlsx`,
    'file:///C:/text.md', String.raw`C:\x.txt" --switch`]) assert.equal(launchFile([...command, value]), undefined, value);
});
