
'use strict';

// scripts/work-uninstall.ps1 on a made-up account: APPDATA, LOCALAPPDATA and USERPROFILE point into a
// temporary folder, the notification settings into a temporary registry key, and the firewall is
// left alone. Nothing of the real account is read or changed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, '..', 'scripts', 'work-uninstall.ps1');
const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const sha = text => createHash('sha256').update(text).digest('hex');

test('the uninstall cleanup removes what Work System made, and only that', { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'work-uninstall-'));
  const key = 'HKCU:\\Software\\MDFX03-WorkUninstallTest-' + randomUUID();
  const runKey = key + '\\Run', approvedKey = key + '\\StartupApproved', otherRun = key + '\\RunOther';
  const children = [];
  t.after(() => {
    for (const child of children) child.kill();
    try { execFileSync(shell, ['-NoProfile', '-Command', `Remove-Item -LiteralPath '${key}' -Recurse -Force -ErrorAction SilentlyContinue`]); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  });
  const at = (...parts) => path.join(root, ...parts);
  const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const exists = file => fs.existsSync(file);

  // The account.
  const install = at('Programs', 'Work');
  const roaming = at('Roaming'), local = at('Local'), home = at('home');
  put(path.join(install, 'Work.exe'));
  put(path.join(roaming, 'WorkSpace', 'state.json'));
  put(path.join(roaming, 'WorkSpace', 'remote.json'));
  fs.chmodSync(put(path.join(roaming, 'WorkSpace', 'sub', 'read-only.txt')), 0o444);
  const deep = path.join(roaming, 'Mini Browser', 'session', ...Array(12).fill('a-rather-long-folder-name'));
  put(path.join(deep, 'cache.bin'));
  assert.ok(path.join(deep, 'cache.bin').length > 260);
  const precious = put(at('precious', 'keep.txt'), 'not Work System data');
  fs.symlinkSync(at('precious'), path.join(roaming, 'WorkSpace', 'linked'), 'junction');
  put(path.join(roaming, 'Dreaming', 'settings.json'));
  put(path.join(roaming, 'Claude Workspace', 'state.json'));
  const otherApp = put(path.join(roaming, 'Other App', 'keep.txt'));
  for (const name of ['work-suite-updater', 'work-updater', 'mini-browser-updater', 'claude-workspace-updater']) put(path.join(local, name, 'installer.exe'));
  put(path.join(local, 'Dreaming', 'window-1', 'x'));
  const otherLocal = put(path.join(local, 'Other', 'keep.txt'));
  const memory = put(path.join(home, 'notes', '.dreaming', 'memory.md'), 'a memory');
  // The Claude manager: one saved mode and two recorded commands, one of them edited since.
  const modes = path.join(home, '.claude', 'modes');
  const body = '@echo off\r\nclaude\r\n';
  put(path.join(modes, 'manager-modes.json'), JSON.stringify({ version: 2, saved: [{ id: 'mine' }, { id: '..' }],
    commands: [{ name: 'mine-cmd', mode: 'mine', hash: sha(body) }, { name: 'edited', mode: 'mine', hash: sha(body) }] }));
  put(path.join(modes, 'mine', 'claude-mine.ps1'));
  const ownMode = put(path.join(modes, 'lean.json'), '{}');
  const bin = path.join(home, '.local', 'bin');
  put(path.join(bin, 'mine-cmd.cmd'), body);
  const edited = put(path.join(bin, 'edited.cmd'), body + 'rem changed by hand\r\n');
  const byHand = put(path.join(bin, 'by-hand.cmd'), body);
  fs.mkdirSync(path.join(home, '.work-system', 'registrations', 'abc'), { recursive: true });
  // Notification settings: the three apps', and another app's that stays.
  execFileSync(shell, ['-NoProfile', '-Command', ['local.claude-workspace', 'local.mini-browser', 'local.dreaming', 'other.app']
    .map(id => `New-Item -Path '${key}\\${id}' -Force | Out-Null`).join('; ')]);
  // Start at sign-in: this installation's value and what Task Manager kept of it; another app's, and another
  // Work's (elsewhere) under its own key, stay.
  const reg = (command) => execFileSync(shell, ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
  const signIn = `"${install}\\Work.exe" --sign-in`;
  reg(`New-Item -Path '${runKey}' -Force | Out-Null; New-Item -Path '${approvedKey}' -Force | Out-Null; New-Item -Path '${otherRun}' -Force | Out-Null; `
    + `Set-ItemProperty -LiteralPath '${runKey}' -Name 'MDFX03.Work' -Value '${signIn}'; Set-ItemProperty -LiteralPath '${runKey}' -Name 'Other' -Value 'other.exe'; `
    + `Set-ItemProperty -LiteralPath '${approvedKey}' -Name 'MDFX03.Work' -Value ([byte[]](3,0,0,0,0,0,0,0,0,0,0,0)); `
    + `Set-ItemProperty -LiteralPath '${otherRun}' -Name 'MDFX03.Work' -Value '"D:\\Elsewhere\\Work.exe" --sign-in'`);
  const names = (k) => reg(`(Get-Item -LiteralPath '${k}').Property -join ','`);
  // Two programs called easytier-core.exe (a copy of ping, waiting): this installation's, and another.
  const ping = path.join(process.env.SystemRoot, 'System32', 'PING.EXE');
  const ours = path.join(install, 'resources', 'easytier', 'easytier-core.exe');
  const theirs = at('elsewhere', 'easytier-core.exe');
  for (const file of [ours, theirs]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(ping, file);
    const child = spawn(file, ['-n', '60', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    children.push(child);
  }
  const [ourChild, theirChild] = children;

  const run = (...args) => {
    try {
      return { code: 0, out: execFileSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
        '-InstallDir', install, '-NotificationKey', key, '-RunKey', runKey, '-ApprovedKey', approvedKey, ...args],
      { encoding: 'utf8', env: { ...process.env, APPDATA: roaming, LOCALAPPDATA: local, USERPROFILE: home } }) };
    } catch (error) { return { code: error.status, out: String(error.stdout) + String(error.stderr) }; }
  };
  const subkeys = () => execFileSync(shell, ['-NoProfile', '-Command', `(Get-ChildItem -LiteralPath '${key}').PSChildName`], { encoding: 'utf8' }).trim().split(/\r?\n/);

  // Plain uninstall: EasyTier, setup caches and notification settings go; the data stays.
  let result = run();
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Stopped Work System's EasyTier/);
  const ended = child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
    const timer = setTimeout(() => resolve(false), 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
  assert.equal(await ended(ourChild), true, "this installation's EasyTier still runs");
  assert.equal(await ended(theirChild), false, 'another EasyTier was stopped');
  for (const name of ['work-suite-updater', 'work-updater', 'mini-browser-updater', 'claude-workspace-updater']) assert.ok(!exists(path.join(local, name)), name);
  assert.deepEqual(subkeys().filter(n => !['Run', 'StartupApproved', 'RunOther'].includes(n)), ['other.app']);
  assert.match(result.out, /Removed the start at sign-in/);
  assert.equal(names(runKey), 'Other', 'the start at sign-in stayed, or another app\'s went');
  assert.equal(names(approvedKey), '', 'Task Manager\'s note on it stayed');
  // Another Work's value is not this installation's.
  const other = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-InstallDir', install,
    '-NotificationKey', key, '-RunKey', otherRun, '-ApprovedKey', approvedKey], { encoding: 'utf8', env: { ...process.env, APPDATA: roaming, LOCALAPPDATA: local, USERPROFILE: home } });
  assert.doesNotMatch(other, /start at sign-in/);
  assert.equal(names(otherRun), 'MDFX03.Work');
  assert.ok(exists(path.join(roaming, 'WorkSpace', 'state.json')) && exists(path.join(bin, 'mine-cmd.cmd')) && exists(path.join(modes, 'mine')));
  assert.ok(!exists(path.join(home, '.work-system')), 'empty receipt folders stay');

  // With the data: the apps' folders and the manager's own modes and unchanged commands go.
  result = run('-RemoveData');
  assert.equal(result.code, 0, result.out);
  for (const gone of [path.join(roaming, 'WorkSpace'), path.join(roaming, 'Mini Browser'), path.join(roaming, 'Dreaming'),
    path.join(roaming, 'Claude Workspace'), path.join(local, 'Dreaming'), path.join(bin, 'mine-cmd.cmd'), path.join(modes, 'mine'),
    path.join(modes, 'manager-modes.json')]) assert.ok(!exists(gone), 'still there: ' + gone);
  for (const kept of [precious, otherApp, otherLocal, memory, ownMode, edited, byHand, path.join(install, 'Work.exe')]) assert.ok(exists(kept), 'removed: ' + kept);
  assert.equal(fs.readFileSync(precious, 'utf8'), 'not Work System data');
  assert.ok(exists(home) && exists(path.join(home, '.claude')), 'a parent folder was removed');
  // Running again finds nothing left to do.
  assert.equal(run('-RemoveData').code, 0);
});
