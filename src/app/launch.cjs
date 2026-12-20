'use strict';

const path = require('node:path');
const { isWebUrl } = require('../navigation.cjs');
const { isOpenableFile } = require('../local-files.cjs');

// Which app a start is for: Work.exe, Dreaming.exe, or MiniBrowser (Mini Browser.exe, and anything else).
const EXECUTABLES = { 'work.exe': 'work', 'dreaming.exe': 'dreaming' };
function launchMode(packaged, executable, argv) {
  if (packaged) return EXECUTABLES[path.win32.basename(executable).toLowerCase()] || 'mini';
  const mode = argv.slice(2).find(arg => arg.startsWith('--mode='));
  return mode === '--mode=work' ? 'work' : mode === '--mode=dreaming' ? 'dreaming' : 'mini';
}

// `--terminal=<pid>`: MiniBrowser was started by the `minibrowser` / `mini-` command from that
// terminal's shell (work/build/launchers/minibrowser.cs), or Dreaming by `dreaming`. 0 when not.
function terminalPid(argv) {
  const value = Number((Array.isArray(argv) ? argv : []).find(arg => typeof arg === 'string' && arg.startsWith('--terminal='))?.slice(11));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

// `--agent`: work-mcp.exe --minibrowser started MiniBrowser for an agent. No window of hers opens; the
// agent's own does, with its first page.
const forAgent = argv => Array.isArray(argv) && argv.at(-1) === '--agent';

// Only the explicitly registered invoker can supply a URL. Work folder
// arguments and terminal-launch flags are a separate path.
function launchWebUrl(argv) {
  const tail = Array.isArray(argv) ? argv.slice(-3) : [];
  const [flag, end, url] = tail;
  return flag === '--open-url' && end === '--' && typeof url === 'string' && url.length <= 32768 &&
    !/[\x00-\x20\x7f"\\]/.test(url) && /^https?:\/\//i.test(url) && isWebUrl(url) ? url : undefined;
}

function launchFile(argv) {
  const [flag, end, file] = Array.isArray(argv) ? argv.slice(-3) : [];
  return flag === '--open-file' && end === '--' && isOpenableFile(file) ? file : undefined;
}

function routeLaunch(data, mini, work, dreaming) {
  if (data?.mode === 'work' && Array.isArray(data.argv) && data.argv.every(arg => typeof arg === 'string') &&
      typeof data.cwd === 'string' && path.isAbsolute(data.cwd) && Number.isSafeInteger(data.ppid) && data.ppid >= 0) {
    return work.openFromLaunch(data.argv, data.cwd, data);
  }
  if (data?.mode === 'dreaming' && dreaming) {
    const argv = Array.isArray(data.argv) ? data.argv.filter(arg => typeof arg === 'string') : [];
    return dreaming.open({ argv, terminal: terminalPid(argv) });
  }
  if (data?.mode === 'mini' && forAgent(data.argv)) return;
  const url = data?.mode === 'mini' ? launchWebUrl(data.argv) : undefined;
  if (url) return mini.open({ defaultSize: true, url });
  const file = data?.mode === 'mini' ? launchFile(data.argv) : undefined;
  if (file) return mini.open({ defaultSize: true, files: [file] });
  const terminal = data?.mode === 'mini' ? terminalPid(data.argv) : 0;
  // A launch brings MiniBrowser at its default size, also a window that was hidden to the tray.
  return mini.open(terminal ? { defaultSize: true, terminal } : { defaultSize: true });
}

module.exports = { launchMode, launchFile, launchWebUrl, routeLaunch, terminalPid, forAgent };
