'use strict';
// Runs a command on a Windows desktop of its own, so the windows it opens never show over the
// owner's work. Screen captures and the app in front don't work there: not for `test:computer` or
// `test:computer-input`.
//   node scripts/hidden-desktop.cjs npm.cmd run test:work
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, 'hidden-desktop.cs');
const exe = path.join(__dirname, '..', '.cache', 'native', 'hidden-desktop.exe');
const command = process.argv.slice(2);
if (!command.length) { console.error('Usage: node scripts/hidden-desktop.cjs <command> [arguments]'); process.exit(2); }
if (!fs.existsSync(exe) || fs.statSync(exe).mtimeMs < fs.statSync(source).mtimeMs) {
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  execFileSync(path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    ['/nologo', '/target:exe', '/platform:x64', '/out:' + exe, source], { stdio: 'inherit', windowsHide: true });
}
// A .cmd file needs cmd.exe.
const run = /\.cmd$/i.test(command[0]) ? ['cmd.exe', '/d', '/c', ...command] : command;
process.exit(spawnSync(exe, ['work-tests', ...run], { stdio: 'inherit' }).status ?? 1);
