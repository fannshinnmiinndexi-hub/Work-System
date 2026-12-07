'use strict';

// Exercise the real fused executables, without running setup or using installed data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { copyTestRuntime, newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const MINI = 'local.mini-browser';
const WORK = 'local.claude-workspace';
const fixture = newRuntimeFixture('suite-launch-');
const directory = copyTestRuntime(path.join(fixture, 'app'), { inspectable: false });
const mini = path.join(directory, 'Mini Browser.exe');
const work = path.join(directory, 'Work.exe');
const env = { ...process.env, WORK_USER_DATA: path.join(fixture, 'work-data'),
  MINI_BROWSER_TEST: '0', ELECTRON_NO_ATTACH_CONSOLE: '1', ELECTRON_ENABLE_LOGGING: '1' };
const processes = new Set();

function launch(exe, ...args) {
  const child = spawn(exe, args, { cwd: directory, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false });
  const run = { child, ended: once(child, 'close'), stderr: '' };
  child.stderr.on('data', data => { run.stderr += data; });
  processes.add(run);
  return run;
}

function nativeWindows(exe, ...args) {
  assert.equal(path.dirname(exe), directory);
  return JSON.parse(execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'visible-windows.ps1'), '-Executable', exe, ...args,
  ], { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim());
}

async function waitWindows(run, exe, ...ids) {
  const deadline = Date.now() + 20000;
  do {
    if (run.child.exitCode !== null) throw new Error('Host exited: ' + run.stderr);
    const windows = nativeWindows(exe).filter(win => win.Pid === run.child.pid);
    const appIds = windows.map(win => win.AppId).filter(id => id === MINI || id === WORK);
    if (appIds.length === ids.length && ids.every(id => appIds.includes(id))) return windows;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for windows: ' + ids.join(', ') + '\n' + run.stderr);
}

async function exited(run) {
  const timeout = AbortSignal.timeout(15000);
  const [code] = await Promise.race([
    run.ended, once(timeout, 'abort').then(() => { throw new Error('Process did not exit: ' + run.stderr); }),
  ]);
  assert.equal(code, 0, run.stderr);
}

async function run() {
  // Contradictory mode flags prove the exe name wins.
  let host = launch(work, '--mode=mini');
  const workOnly = await waitWindows(host, work, WORK);
  assert.ok(!workOnly.some(win => win.AppId === MINI));
  // Work with no folder opens Chat's tray window (2.6.19): closing it hides it to the tray, and Work runs on.
  nativeWindows(work, '-CloseWork');
  await waitWindows(host, work);
  await delay(1000);
  assert.equal(host.child.exitCode, null, 'Closing the tray window ended Work.');
  host.child.kill();
  await host.ended;

  host = launch(mini, '--mode=work');
  const miniOnly = await waitWindows(host, mini, MINI);
  assert.ok(!miniOnly.some(win => win.AppId === WORK));
  await exited(launch(work));
  await waitWindows(host, mini, MINI, WORK);
  host.child.kill();
  await host.ended;

  host = launch(work);
  await waitWindows(host, work, WORK);
  await exited(launch(mini));
  await waitWindows(host, work, MINI, WORK);
  nativeWindows(work, '-CloseWork');
  assert.ok((await waitWindows(host, work, MINI)).some(win => win.AppId === MINI));
  // Invoke both new commands on a disposable PATH; each passes its terminal's folder to the live host.
  const shell = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  const runEnv = { ...env, [pathKey]: directory + path.delimiter + (env[pathKey] || '') };
  for (const [index, command] of ['work-remote', 'work-r'].entries()) {
    const folder = path.join(fixture, 'remote folder ' + index);
    fs.mkdirSync(folder);
    execFileSync(shell, ['/d', '/c', command], { cwd: folder, env: runEnv, timeout: 10000, windowsHide: true });
    const wins = await waitWindows(host, work, MINI, ...Array(index + 1).fill(WORK));
    assert.equal(wins.filter(win => win.AppId === WORK).length, index + 1);
  }
  console.log('Fused launchers and both Work Remote commands route to one host; app IDs remain separate.');
}

run().finally(async () => {
  // The browser subprocesses can still be closing their inherited pipes
  // after the host exits. Wait before the test fixture deletes its runtime.
  for (const { child } of processes) if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.all([...processes].map(run => run.ended));
}).catch(error => { console.error(error); process.exitCode = 1; });
