'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const stage = path.join(root, '.cache', 'installer-app');
const installer = path.resolve(process.argv[2] || (fs.existsSync(stage) ? stage : path.join(root, 'dist', `Work-System-Setup-${version}-x64.exe`)));
const staged = fs.statSync(installer).isDirectory();
const destination = path.join(root, '.cache', 'installer-check');
let application = path.join(destination, 'application');
const unpackedInstaller = path.join(destination, 'setup');

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? files(absolute) : [absolute];
  });
}

async function verify() {
  const relative = path.relative(root, fs.realpathSync(installer));
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Installer must be inside the workspace');
  if (staged) application = installer;
  else {
    assert.ok(fs.statSync(installer).size > 1000000, 'Installer includes its offline payload');
    const header = Buffer.alloc(2);
    const descriptor = fs.openSync(installer, 'r');
    try { fs.readSync(descriptor, header, 0, 2, 0); } finally { fs.closeSync(descriptor); }
    assert.equal(header.toString(), 'MZ', 'Setup is a Windows executable');

    const sevenZip = files(path.join(root, '.cache', 'electron-builder')).find((file) => path.basename(file) === '7za.exe');
    assert.ok(sevenZip, 'Project-local 7-Zip tool is available');
    const run = (args) => execFileSync(sevenZip, args, { cwd: root, windowsHide: true, encoding: 'utf8' });
    run(['t', installer]);
    if (fs.existsSync(destination)) {
      const resolved = fs.realpathSync(destination);
      const relativeDestination = path.relative(fs.realpathSync(root), resolved);
      assert.ok(relativeDestination.startsWith(`.cache${path.sep}`) && !path.isAbsolute(relativeDestination));
      fs.rmSync(resolved, { recursive: true, force: true });
    }
    fs.mkdirSync(unpackedInstaller, { recursive: true });
    run(['x', installer, `-o${unpackedInstaller}`, '-y']);
    const payload = files(unpackedInstaller).find((file) => path.basename(file) === 'app-64.7z');
    if (payload) {
      run(['t', payload]);
      fs.mkdirSync(application, { recursive: true });
      run(['x', payload, `-o${application}`, '-y']);
    } else {
      // 7-Zip can expose the embedded application archive directly for NSIS builds.
      application = unpackedInstaller;
    }
  }
  for (const name of ['Mini Browser.exe', 'Work.exe', 'Dreaming.exe', 'work-mcp.exe', 'work-desktop.exe', 'work-path.ps1', 'work-uninstall.ps1', 'work-remote.exe', 'work-r.exe', 'chat.exe']) {
    assert.ok(fs.statSync(path.join(application, name)).isFile(), `Installer contains ${name}`);
  }
  // The Work Remote commands are programs now; a batch file can't close the terminal it ran in.
  for (const name of ['work-remote.cmd', 'work-r.cmd']) assert.ok(!fs.existsSync(path.join(application, name)), `No ${name}`);
  const executableHeader = Buffer.alloc(4096);
  const appDescriptor = fs.openSync(path.join(application, 'Mini Browser.exe'), 'r');
  try { fs.readSync(appDescriptor, executableHeader, 0, 4096, 0); } finally { fs.closeSync(appDescriptor); }
  const peOffset = executableHeader.readUInt32LE(0x3c);
  assert.equal(executableHeader.readUInt16LE(peOffset + 4), 0x8664, 'Bundled application is Windows x64');
  assert.ok(fs.existsSync(path.join(application, 'resources', 'installed.flag')));
  assert.ok(!fs.existsSync(path.join(application, '.mini-browser')), 'No browsing data in the installer');
  // The memory system and its Python, as plain files, and never a memory.
  const resources = path.join(application, 'resources');
  for (const part of ['python/python.exe', 'python/python312._pth', 'python/Lib/site-packages/numpy/__init__.py',
    'python/Lib/site-packages/onnxruntime/__init__.py', 'memory-system/install.py', 'memory-system/bin/memtool.py',
    'memory-system/memsys/pipe.py', 'memory-system/skill/people/SKILL.md',
    'memory-system/vendor/models/multilingual-e5-small/onnx/model_quantized.onnx', 'memory-uninstall.py']) {
    assert.ok(fs.statSync(path.join(resources, ...part.split('/'))).size > 0, 'Installer contains resources/' + part);
  }
  assert.ok(fs.existsSync(path.join(resources, 'python', 'work-system-bundle.json')), 'Bundled Python is pinned in generated hooks');
  assert.doesNotMatch(fs.readFileSync(path.join(resources, 'python', 'python312._pth'), 'utf8'), /import site/);
  const payloadRoot = path.join(resources, 'memory-system');
  assert.deepEqual(files(payloadRoot).map(file => path.relative(payloadRoot, file).split(path.sep).join('/')).sort(),
    require('../scripts/memory-payload.cjs').names, 'The memory payload contains exactly the reviewed files');
  const { code, vendor, tasks } = require('../scripts/memory-payload.json');
  for (const name of code) assert.deepEqual(fs.readFileSync(path.join(payloadRoot, name)),
    fs.readFileSync(path.join(root, 'memory-system', name)), 'Wrong packaged code: ' + name);
  // The task list's code, from task-manager/ (installed beside memsys/ in each .dreaming).
  for (const [name, from] of Object.entries(tasks)) assert.deepEqual(fs.readFileSync(path.join(payloadRoot, name)),
    fs.readFileSync(path.join(root, from)), 'Wrong packaged task code: ' + name);
  for (const [name, hash] of Object.entries(vendor)) assert.equal(
    require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(payloadRoot, name))).digest('hex'), hash, name);
  assert.deepEqual(fs.readFileSync(path.join(resources, 'memory-uninstall.py')), fs.readFileSync(path.join(root, 'dreaming/setup/memory-uninstall.py')));
  for (const own of ['store', 'dreams', 'profile', 'milestones', 'diary', 'wake-up.md', 'backup', 'tasks', 'docs/research', 'docs/evaluations']) {
    assert.ok(!fs.existsSync(path.join(resources, 'memory-system', ...own.split('/'))), 'No memory in the installer: ' + own);
  }
  assert.match(fs.readFileSync(path.join(resources, 'memory-system', 'memsys', '__init__.py'), 'utf8'), /__version__ = "\d+\.\d+\.\d+"/);
  const setupNsh = fs.readFileSync(path.join(root, 'scripts', 'installer.nsh'), 'utf8');
  assert.doesNotMatch(setupNsh, /MUI_FINISHPAGE_RUN|ExecShellAsUser/, 'Nothing opens when setup ends');
  assert.match(setupNsh, /Settings › Memory setup/, 'The finish page says where the memory setup is');
  assert.match(setupNsh, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*memory-uninstall\.py/, 'Uninstalling (not upgrading) runs the memory helper');
  // The Work network's EasyTier: the two files Work runs, unchanged, with the licence and source note.
  const easytier = require('../scripts/easytier-bundle.cjs');
  for (const name of ['easytier-core.exe', 'Packet.dll', 'LICENSE.txt', 'GPL-3.0.txt', 'NOTICE.txt']) {
    assert.deepEqual(fs.readFileSync(path.join(resources, 'easytier', name)), fs.readFileSync(path.join(easytier.target, name)), 'Installer contains resources/easytier/' + name);
  }
  assert.deepEqual(fs.readdirSync(path.join(resources, 'easytier')).sort(), ['GPL-3.0.txt', 'LICENSE.txt', 'NOTICE.txt', 'Packet.dll', 'easytier-core.exe'], 'No other EasyTier files (no drivers)');
  assert.deepEqual(fs.readFileSync(path.join(application, 'work-uninstall.ps1')), fs.readFileSync(path.join(root, 'scripts', 'work-uninstall.ps1')));
  // Uninstalling (not upgrading) runs the cleanup after the memory helper, and offers to delete the data.
  assert.match(setupNsh, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*memory-uninstall\.py[\s\S]*Also delete your Work System data\?[\s\S]*work-uninstall\.ps1" -InstallDir "\$INSTDIR" -Firewall/, 'Uninstalling runs the full cleanup');
  assert.match(setupNsh, /!macro customCheckAppRunning\s+!insertmacro requireSuiteClosed\s+!insertmacro stopOwnEasyTier/, 'Setup stops its own EasyTier first');
  assert.ok(!fs.existsSync(path.join(application, 'resources', 'native-mini-host.v1')));
  assert.ok(!fs.existsSync(path.join(application, 'resources', 'native-work-host.v1')));
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'scripts', 'installer.nsh'), 'utf8'), /CreateShortCut[^\n]*\$DESKTOP/i);
  assert.match(fs.readFileSync(path.join(root, 'scripts', 'installer.cjs'), 'utf8'), /createDesktopShortcut: false/);
  const { extractFile, statFile } = await import('@electron/asar');
  const archive = path.join(application, 'resources', 'app.asar');
  for (const relativeFile of [
    ['src', 'app', 'main.cjs'], ['src', 'runtime.cjs'], ['src', 'browser-window.cjs'], ['src', 'ordering.cjs'], ['src', 'tabs.cjs'], ['src', 'navigation.cjs'], ['src', 'bookmarks.cjs'], ['src', 'profiles.cjs'],
    ['work', 'electron', 'claude-manager.cjs'], ['work', 'electron', 'claude-manager-files.cjs'],
    ['work', 'electron', 'claude-tools.cjs'], ['work', 'electron', 'manager-modes.json'], ['work', 'electron', 'preload.cjs'],
    ['work', 'electron', 'browser-permissions.cjs'], ['work', 'electron', 'terminal-notifications.cjs'],
    ['work', 'electron', 'terminal-notification-preload.cjs'], ['work', 'electron', 'terminal-notification.html'],
    ['work', 'electron', 'browser-view.cjs'], ['work', 'electron', 'native-mini-tab.cjs'], ['work', 'electron', 'page-agent.cjs'],
    ['work', 'electron', 'main.cjs'], ['work', 'electron', 'mcp.cjs'], ['work', 'electron', 'state.cjs'], ['work', 'electron', 'files.cjs'], ['work', 'electron', 'terminals.cjs'], ['work', 'electron', 'servers.cjs'], ['work', 'electron', 'agent-bridge.cjs'], ['work', 'electron', 'agents.cjs'], ['src', 'page-theme.cjs'], ['src', 'profile-commands.cjs'], ['src', 'tab-drag.cjs'], ['work', 'dist-renderer', 'index.html'],
    ['src', 'bookmark-icons.cjs'], ['src', 'icon-decoder.cjs'], ['src', 'page-compatibility.cjs'], ['src', 'permissions.cjs'], ['src', 'downloads.cjs'], ['src', 'download-policy.cjs'], ['src', 'page-menu.cjs'], ['src', 'tab-restore.cjs'], ['src', 'profile-data.cjs'], ['src', 'passwords.cjs'], ['src', 'autofill.cjs'], ['src', 'page-preload.cjs'], ['src', 'preload.cjs'], ['src', 'ui', 'renderer.js'], ['src', 'ui', 'index.html'], ['src', 'ui', 'styles.css'], ['src', 'ui', 'tokens.css'], ['src', 'ui', 'colours.css'], ['src', 'themes.cjs'],
    // The icons that follow the light/dark button: the tray's and Work's developer tools'.
    ['src', 'app-icons.cjs'], ['assets', 'tray-dark.ico'], ['assets', 'work-tray-dark.ico'], ['assets', 'remote-tray-light.ico'], ['assets', 'remote-tray-dark.ico'], ['assets', 'devtools-light.ico'], ['assets', 'devtools-dark.ico'], ['assets', 'mini-devtools-light.ico'], ['assets', 'mini-devtools-dark.ico'], ['dreaming', 'build', 'dreaming-glyph-light.ico'], ['dreaming', 'build', 'dreaming-glyph-dark.ico'],
    // Dreaming, the third app.
    ['dreaming', 'electron', 'main.cjs'], ['dreaming', 'electron', 'memory.cjs'], ['dreaming', 'electron', 'memory-setup.cjs'], ['dreaming', 'electron', 'preload.cjs'],
    ['dreaming', 'electron', 'setup.html'], ['dreaming', 'electron', 'setup.js'],
    ['dreaming', 'dist-renderer', 'index.html'], ['dreaming', 'dist-renderer', 'boot.js'], ['dreaming', 'build', 'dreaming.ico']
  ]) {
    const file = path.join(...relativeFile);
    assert.deepEqual(extractFile(archive, file), fs.readFileSync(path.join(root, file)));
  }
  assert.equal(JSON.parse(extractFile(archive, 'package.json').toString()).version, version);
  const untilPacked = file => path.join(...file.split('/'));
  for (const name of ['node_modules/@lydell/node-pty-win32-x64/conpty.node',
    'node_modules/@lydell/node-pty-win32-x64/conpty_console_list.node',
    'work/scripts/close-terminal.ps1', 'work/scripts/restore-trash.ps1', 'work/scripts/agent-bin/codex.cmd', 'work/scripts/agent-bin/claude.cmd', 'work/scripts/agent-bin/claudee.cmd']) {
    const file = untilPacked(name);
    assert.equal(statFile(archive, file).unpacked, true, name);
    assert.ok(fs.statSync(path.join(archive + '.unpacked', file)).size > 0, name);
  }
  assert.ok(!fs.existsSync(path.join(application, 'resources', 'app-update.yml')), 'No update feed in local builds');
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const { FuseState } = require('@electron/fuses/dist/constants');
  const { NtExecutable, NtExecutableResource } = await import('pe-library');
  function iconHash(exe) {
    const hash = require('node:crypto').createHash('sha256');
    const resources = NtExecutableResource.from(NtExecutable.from(fs.readFileSync(exe)));
    const icons = resources.entries.filter(entry => entry.type === 3 || entry.type === 14);
    assert.ok(icons.length);
    for (const icon of icons) hash.update(Buffer.from(icon.bin));
    return hash.digest('hex');
  }
  const exes = ['Mini Browser.exe', 'Work.exe', 'Dreaming.exe'].map(name => path.join(application, name));
  for (const exe of exes) {
    const wire = await getCurrentFuseWire(exe);
    for (const option of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments, FuseV1Options.EnableEmbeddedAsarIntegrityValidation]) assert.equal(wire[option], FuseState.DISABLE);
    assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);
  }
  assert.equal(new Set(exes.map(iconHash)).size, exes.length, 'Each application must have a distinct exe icon');
  const nsh = fs.readFileSync(path.join(root, 'scripts', 'installer.nsh'), 'utf8');
  assert.ok(nsh.includes('CreateShortCut "$SMPROGRAMS\\Dreaming.lnk" "$INSTDIR\\Dreaming.exe"'), 'Start entry for Dreaming');
  assert.ok(nsh.includes('SetLnkAUMI "$SMPROGRAMS\\Dreaming.lnk" "local.dreaming"'), 'Dreaming keeps its own app ID');
  assert.match(fs.readFileSync(path.join(root, 'scripts', 'installer.cjs'), 'utf8'), /uninstallDisplayName: 'Work System'/);
  console.log('PASS: ' + (staged ? 'staged application' : 'Windows setup archive') + ', the three executables and icons, shared ASAR, unpacked native modules and scripts, native MCP, no desktop shortcut, no user data and hardened fuses.');
  console.log(`Extracted application for runtime tests: ${path.join(application, 'Mini Browser.exe')}`);
}
verify().catch((error) => { console.error(error); process.exitCode = 1; });
