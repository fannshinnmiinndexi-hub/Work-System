'use strict';

const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { launchMode, launchFile, launchWebUrl, routeLaunch, terminalPid, forAgent } = require('./launch.cjs');

function hasConsole() {
  try { fs.closeSync(fs.openSync('\\\\.\\CONOUT$', 'r+')); return true; } catch { return false; }
}

// The Work Remote app (scripts/remote-installer.cjs): the controller side of Work Remote alone. The
// installed one says so with resources/remote-only.flag; from source, WORK_REMOTE_ONLY=1 or --remote-only.
function remoteOnlyEdition() {
  if (app.isPackaged) return fs.existsSync(path.join(process.resourcesPath, 'remote-only.flag'));
  return process.env.WORK_REMOTE_ONLY === '1' || process.argv.includes('--remote-only');
}

// Work Remote's own host: one window, Work's renderer in controller-only mode. It shares nothing with
// the full Work System: its own data folder, app ID and single-instance lock, and no MiniBrowser or Dreaming.
function startRemoteOnly() {
  const launch = { mode: 'work', argv: process.argv, cwd: process.cwd(),
    ppid: !process.env.WORKSPACE_WINDOW_ID && !process.env.WORK_USER_DATA ? Number(process.env.WORK_LAUNCHER_PID) || process.ppid : 0 };
  if (process.platform === 'win32' && app.isPackaged && !process.env.ELECTRON_NO_ATTACH_CONSOLE && hasConsole()) {
    try { const out = fs.openSync('\\\\.\\CONOUT$', 'w'); fs.writeSync(out, 'Opening Work Remote...\r\n'); fs.closeSync(out); } catch {}
    process.env.ELECTRON_NO_ATTACH_CONSOLE = '1';
    process.env.WORK_LAUNCHER_PID = String(launch.ppid);
    app.relaunch();
    app.exit(0);
    return;
  }
  delete process.env.ELECTRON_NO_ATTACH_CONSOLE;
  delete process.env.WORK_LAUNCHER_PID;
  app.setName('Work Remote');
  const root = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '../..');
  const installed = app.isPackaged;
  const testing = process.env.MINI_BROWSER_TEST === '1';
  if (installed && testing) {
    console.error('MINI_BROWSER_TEST is not supported by the installed edition.');
    app.exit(1);
    return;
  }
  const profile = /^[a-f\d-]{36}$/i.test(process.env.MINI_BROWSER_TEST_PROFILE || '')
    ? process.env.MINI_BROWSER_TEST_PROFILE : 'default';
  const dataDirectory = testing ? path.join(root, '.mini-browser', 'tests', profile)
    : installed ? path.join(app.getPath('appData'), 'Work Remote') : path.join(root, '.work-remote-app');
  fs.mkdirSync(dataDirectory, { recursive: true });
  app.setPath('userData', dataDirectory);
  app.setPath('sessionData', path.join(dataDirectory, 'session'));
  app.setPath('crashDumps', path.join(dataDirectory, 'crashes'));
  app.setAppLogsPath(path.join(dataDirectory, 'logs'));
  app.setAppUserModelId('local.mdfx03.work-remote');
  if (!app.requestSingleInstanceLock(launch)) { app.quit(); return; }
  // Work's own data (remote.json: saved logins and the Work network) is always a folder of this app's,
  // never %APPDATA%\WorkSpace, which the full Work System owns.
  const workData = process.env.WORK_USER_DATA ? path.resolve(process.env.WORK_USER_DATA) : path.join(dataDirectory, 'work');
  const workExecutable = process.execPath;
  const work = require('../../work/electron/main.cjs').startWork({ hosted: true, workExecutable, initialLaunch: launch, workData, remoteOnly: true });
  // The schemes Work needs are registered once for the whole app (the full app does it with MiniBrowser's).
  require('electron').protocol.registerSchemesAsPrivileged(work.schemes);
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    Promise.resolve().then(() => routeLaunch(data, null, work, null)).catch(console.error);
  });
}

function start() {
  if (remoteOnlyEdition()) return startRemoteOnly();
  const mode = launchMode(app.isPackaged, process.execPath, process.argv);
  const url = mode === 'mini' ? launchWebUrl(process.argv) : undefined;
  const file = mode === 'mini' ? launchFile(process.argv) : undefined;
  const launch = {
    mode, argv: process.argv, cwd: process.cwd(),
    ppid: mode === 'work' && !process.env.WORKSPACE_WINDOW_ID && !process.env.WORK_USER_DATA
      ? Number(process.env.WORK_LAUNCHER_PID) || process.ppid : 0,
  };
  if (mode === 'work' && process.platform === 'win32' && app.isPackaged &&
      !process.env.ELECTRON_NO_ATTACH_CONSOLE && hasConsole()) {
    // `work` in a terminal: say so there, as `dreaming` and `minibrowser` do (ASCII: the console's code page may lack "…").
    try { const out = fs.openSync('\\\\.\\CONOUT$', 'w'); fs.writeSync(out, 'Opening Work...\r\n'); fs.closeSync(out); } catch {}
    process.env.ELECTRON_NO_ATTACH_CONSOLE = '1';
    process.env.WORK_LAUNCHER_PID = String(launch.ppid);
    app.relaunch();
    app.exit(0);
    return;
  }
  delete process.env.ELECTRON_NO_ATTACH_CONSOLE;
  delete process.env.WORK_LAUNCHER_PID;

  app.setName('Mini Browser');
  const root = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '../..');
  const installed = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'installed.flag'));
  const testing = process.env.MINI_BROWSER_TEST === '1';
  if (installed && testing) {
    console.error('MINI_BROWSER_TEST is not supported by the installed edition.');
    app.exit(1);
    return;
  }
  const profile = /^[a-f\d-]{36}$/i.test(process.env.MINI_BROWSER_TEST_PROFILE || '')
    ? process.env.MINI_BROWSER_TEST_PROFILE : 'default';
  const dataDirectory = testing ? path.join(root, '.mini-browser', 'tests', profile)
    : installed ? path.join(app.getPath('appData'), 'Mini Browser') : path.join(root, '.mini-browser');
  fs.mkdirSync(dataDirectory, { recursive: true });
  app.setPath('userData', dataDirectory);
  app.setPath('sessionData', path.join(dataDirectory, 'session'));
  app.setPath('crashDumps', path.join(dataDirectory, 'crashes'));
  app.setAppLogsPath(path.join(dataDirectory, 'logs'));
  app.setAppUserModelId({ work: 'local.claude-workspace', dreaming: 'local.dreaming' }[mode] || 'local.mini-browser');
  if (!app.requestSingleInstanceLock(launch)) { app.quit(); return; }

  const workExecutable = app.isPackaged ? path.join(root, 'Work.exe') : process.execPath;
  const work = require('../../work/electron/main.cjs').startWork({
    hosted: true, workExecutable, initialLaunch: mode === 'work' ? launch : undefined,
    workData: testing && !process.env.WORK_USER_DATA ? path.join(dataDirectory, 'work') : undefined,
  });
  const mini = require('../runtime.cjs').startMiniBrowser({ dataDirectory, testing, installed, work, openInitialWindow: mode === 'mini' && !forAgent(process.argv),
    initialUrl: url, initialFile: file, initialTerminal: mode === 'mini' && !url && !file ? terminalPid(process.argv) : 0 });
  // Dreaming, the memory app: its own window in this host. Its data: the test folder's, or
  // DREAMING_USER_DATA, or %APPDATA%\Dreaming when installed, or .dreaming-app beside a copy.
  const dreamingData = testing ? path.join(dataDirectory, 'dreaming')
    : process.env.DREAMING_USER_DATA ? path.resolve(process.env.DREAMING_USER_DATA)
      : installed ? path.join(app.getPath('appData'), 'Dreaming') : path.join(root, '.dreaming-app');
  const dreaming = require('../../dreaming/electron/main.cjs').startDreaming({
    work, mini, dataDirectory: dreamingData,
    executable: app.isPackaged ? path.join(root, 'Dreaming.exe') : process.execPath,
    initialLaunch: mode === 'dreaming' ? { argv: process.argv, terminal: terminalPid(process.argv) } : undefined,
  });
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    Promise.resolve().then(() => routeLaunch(data, mini, work, dreaming)).catch(console.error);
  });
}

try { start(); }
catch (error) {
  console.error(error);
  dialog.showErrorBox('Could not start ' + (remoteOnlyEdition() ? 'Work Remote' : { work: 'Work', dreaming: 'Dreaming' }[launchMode(app.isPackaged, process.execPath, process.argv)] || 'MiniBrowser'), error.message);
  app.exit(1);
}
