'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// The `minibrowser` / `mini-` command (work/build/launchers/minibrowser.cs).
// A terminal command from work/build/launchers: minibrowser.cs (`minibrowser`, `mini-`) or
// work-remote.cs (`work-remote`, `work-r`).
function compileLauncher(output, source = 'minibrowser.cs') {
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(compiler)) throw new Error('The Windows .NET Framework 4.x C# compiler is missing: ' + compiler);
  execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+',
    '/out:' + output, path.resolve(__dirname, '..', 'work', 'build', 'launchers', source)], { stdio: 'inherit', windowsHide: true });
}

module.exports = function compileMcp(output) {
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(compiler)) throw new Error('The Windows .NET Framework 4.x C# compiler is missing: ' + compiler);
  // MiniBrowser's tools, carried in the relay: a session lists them before MiniBrowser runs.
  const { MINI_TOOLS, MINI_INSTRUCTIONS } = require('../work/electron/mcp.cjs');
  const tools = output + '.minibrowser.json';
  fs.writeFileSync(tools, JSON.stringify({ instructions: MINI_INSTRUCTIONS, tools: MINI_TOOLS }));
  try {
    execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/unsafe', '/reference:System.Web.Extensions.dll',
      '/resource:' + tools + ',minibrowser.json', '/out:' + output, path.resolve(__dirname, '..', 'mcp', 'work-mcp.cs')], { stdio: 'inherit', windowsHide: true });
  } finally { fs.unlinkSync(tools); }
};

// work-desktop.exe, the computer-use helper (mcp/work-desktop.cs). UI Automation's assemblies come
// with the .NET Framework, in its WPF folder.
function compileDesktop(output) {
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const compiler = path.join(framework, 'csc.exe');
  if (!fs.existsSync(compiler)) throw new Error('The Windows .NET Framework 4.x C# compiler is missing: ' + compiler);
  execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/lib:' + path.join(framework, 'WPF'),
    '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', '/reference:UIAutomationClient.dll',
    '/reference:UIAutomationTypes.dll', '/reference:WindowsBase.dll',
    '/out:' + output, path.resolve(__dirname, '..', 'mcp', 'work-desktop.cs')], { stdio: 'inherit', windowsHide: true });
}

module.exports.compileLauncher = compileLauncher;
module.exports.compileDesktop = compileDesktop;
