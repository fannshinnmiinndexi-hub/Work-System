'use strict';

// The Work Remote app's installer (scripts/remote-installer.cjs): checks the staged folder
// (.cache/remote-app) or extracts the payload of dist/Work-Remote-Setup-<version>-x64.exe (never
// installs it). Run: node test/remote-installer.test.cjs [stage folder | setup.exe]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const stage = path.join(root, '.cache', 'remote-app');
const installer = path.resolve(process.argv[2] || (fs.existsSync(stage) ? stage : path.join(root, 'dist', `Work-Remote-Setup-${version}-x64.exe`)));
const staged = fs.statSync(installer).isDirectory();
const destination = path.join(root, '.cache', 'remote-check');
let application = path.join(destination, 'application');
const unpackedInstaller = path.join(destination, 'setup');

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? files(absolute) : [absolute];
  });
}
const size = (directory) => files(directory).reduce((total, file) => total + fs.statSync(file).size, 0);

async function verify() {
  const relative = path.relative(root, fs.realpathSync(installer));
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Installer must be inside the workspace');
  if (staged) application = installer;
  else {
    const setupSize = fs.statSync(installer).size;
    assert.ok(setupSize > 20e6, 'Setup includes its offline payload');
    assert.ok(setupSize < 250e6, `Setup is small, not the full Work System's size (${Math.round(setupSize / 1e6)} MB)`);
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
    } else application = unpackedInstaller;
  }

  // The program, its commands and its scripts: the Work Remote app and nothing of the other three apps.
  for (const name of ['Work Remote.exe', 'work-remote.exe', 'work-r.exe', 'work-remote-path.ps1', 'work-remote-uninstall.ps1']) {
    assert.ok(fs.statSync(path.join(application, name)).isFile(), `Installer contains ${name}`);
  }
  for (const name of ['Work.exe', 'Mini Browser.exe', 'Dreaming.exe', 'minibrowser.exe', 'mini-.exe', 'chat.exe', 'work-mcp.exe', 'work-desktop.exe',
    'work-path.ps1', 'work-uninstall.ps1', 'work-remote.cmd', 'work-r.cmd']) {
    assert.ok(!fs.existsSync(path.join(application, name)), `No ${name}`);
  }
  const header = Buffer.alloc(4096);
  const descriptor = fs.openSync(path.join(application, 'Work Remote.exe'), 'r');
  try { fs.readSync(descriptor, header, 0, 4096, 0); } finally { fs.closeSync(descriptor); }
  assert.equal(header.readUInt16LE(header.readUInt32LE(0x3c) + 4), 0x8664, 'Work Remote.exe is Windows x64');
  assert.ok(!fs.existsSync(path.join(application, '.mini-browser')), 'No browsing data in the installer');

  // resources: the marker, EasyTier for the Work network, and no Python, memory system or phone app.
  const resources = path.join(application, 'resources');
  assert.ok(fs.existsSync(path.join(resources, 'remote-only.flag')), 'The controller-only marker');
  assert.ok(!fs.existsSync(path.join(resources, 'installed.flag')), 'Not the full app’s installed edition');
  for (const name of ['python', 'memory-system', 'memory-uninstall.py', 'chat-android', 'native-mini-host.v1', 'native-work-host.v1', 'app-update.yml']) {
    assert.ok(!fs.existsSync(path.join(resources, name)), 'No resources/' + name);
  }
  const easytier = require('../scripts/easytier-bundle.cjs');
  for (const name of ['easytier-core.exe', 'Packet.dll', 'LICENSE.txt', 'GPL-3.0.txt', 'NOTICE.txt']) {
    assert.deepEqual(fs.readFileSync(path.join(resources, 'easytier', name)), fs.readFileSync(path.join(easytier.target, name)), 'Installer contains resources/easytier/' + name);
  }
  assert.deepEqual(fs.readdirSync(path.join(resources, 'easytier')).sort(), ['GPL-3.0.txt', 'LICENSE.txt', 'NOTICE.txt', 'Packet.dll', 'easytier-core.exe']);
  for (const name of ['work-remote-path.ps1', 'work-remote-uninstall.ps1']) {
    const script = name.replace('work-remote-', 'remote-');
    assert.deepEqual(fs.readFileSync(path.join(application, name)), fs.readFileSync(path.join(root, 'scripts', script)));
  }
  assert.ok(!fs.existsSync(path.join(resources, 'app.asar.unpacked', 'python')), 'No Python beside the asar');

  // Size: Electron and the app, not the full Work System's 557 MB.
  const total = size(application);
  assert.ok(total > 100e6 && total < 450e6, `The application is ${Math.round(total / 1e6)} MB`);

  // The asar: Work's entry and main process, the renderer, no MiniBrowser runtime and no Dreaming.
  const { extractFile, statFile, listPackage } = await import('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  const listed = listPackage(archive).map((name) => name.replace(/^[\\/]/, '').split(path.sep).join('/'));
  for (const file of ['src/app/main.cjs', 'src/app/launch.cjs', 'src/app-icons.cjs', 'work/electron/main.cjs', 'work/electron/preload.cjs',
    'work/electron/remote-network.cjs', 'work/electron/remote-workspace.cjs', 'work/electron/remote-direct.html', 'work/electron/chat-sessions.cjs',
    'work/dist-renderer/index.html', 'assets/remote-tray-light.ico', 'assets/remote-tray-dark.ico']) {
    assert.ok(listed.includes(file), 'app.asar contains ' + file);
    assert.deepEqual(extractFile(archive, file.split('/').join(path.sep)), fs.readFileSync(path.join(root, ...file.split('/'))), file);
  }
  for (const part of ['dreaming/', 'memory-system', 'src/runtime.cjs', 'src/tabs.cjs', 'src/profiles.cjs', 'src/bookmarks.cjs', 'src/ui/', 'android/', 'mcp/', 'node_modules/dockview', 'node_modules/marked']) {
    assert.ok(!listed.some((name) => name.includes(part)), 'app.asar has no ' + part);
  }
  assert.ok(!listed.some((name) => /^node_modules\/(?!@lydell$|@lydell\/node-pty)/.test(name)), 'Only the pseudo-terminal package is in node_modules');
  const metadata = JSON.parse(extractFile(archive, 'package.json').toString());
  assert.equal(metadata.version, version);
  assert.equal(metadata.productName, 'Work Remote');
  assert.equal(metadata.main, 'src/app/main.cjs', 'The same entry as the full app');
  // Every relative require in the shipped main process lands on a shipped file (but the full app's own
  // branches that this edition never takes).
  const absent = new Set(['scripts/easytier-bundle.cjs', 'src/runtime.cjs', 'dreaming/electron/main.cjs', 'dreaming/electron/memory-setup.cjs']);
  for (const file of listed.filter((name) => /^(src|work\/electron)\/.*\.(cjs|js)$/.test(name) && !name.endsWith('phone-bridge.js') && !name.endsWith('remote-direct.js'))) {
    const text = extractFile(archive, file.split('/').join(path.sep)).toString();
    for (const [, name] of text.matchAll(/require\(\s*'(\.[^']*)'\s*\)/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
      if (absent.has(target) || absent.has(target + '.cjs')) continue;
      assert.ok([target, target + '.cjs', target + '.js', target + '.json'].some((candidate) => listed.includes(candidate)), `${file} requires ${name}, which is not shipped`);
    }
  }
  // The unpacked natives and the one PowerShell helper it uses.
  for (const name of ['node_modules/@lydell/node-pty-win32-x64/conpty.node', 'work/scripts/close-terminal.ps1']) {
    assert.equal(statFile(archive, name.split('/').join(path.sep)).unpacked, true, name);
    assert.ok(fs.statSync(path.join(archive + '.unpacked', ...name.split('/'))).size > 0, name);
  }
  // The entry knows the marker, and the setup is its own product.
  const entry = extractFile(archive, path.join('src', 'app', 'main.cjs')).toString();
  assert.match(entry, /remote-only\.flag/);
  assert.match(entry, /local\.mdfx03\.work-remote/);
  assert.match(entry, /path\.join\(app\.getPath\('appData'\), 'Work Remote'\)/, 'Its own data folder');

  // Hardened fuses on the one executable.
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const { FuseState } = require('@electron/fuses/dist/constants');
  const wire = await getCurrentFuseWire(path.join(application, 'Work Remote.exe'));
  for (const option of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments, FuseV1Options.EnableEmbeddedAsarIntegrityValidation]) assert.equal(wire[option], FuseState.DISABLE);
  assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);
  // Its icon is the radio tower's, not Electron's or Work's.
  const { NtExecutable, NtExecutableResource } = await import('pe-library');
  const iconHash = (exe) => {
    const hash = require('node:crypto').createHash('sha256');
    const icons = NtExecutableResource.from(NtExecutable.from(fs.readFileSync(exe))).entries.filter((entry) => entry.type === 3 || entry.type === 14);
    assert.ok(icons.length, 'The executable has an icon');
    for (const icon of icons) hash.update(Buffer.from(icon.bin));
    return hash.digest('hex');
  };
  assert.notEqual(iconHash(path.join(application, 'Work Remote.exe')), iconHash(require('electron')), 'Not Electron’s own icon');

  // The setup script and the build: its own app ID, folders, PATH entry and uninstall entry, and
  // nothing registered for files or browsing.
  const nsh = fs.readFileSync(path.join(root, 'scripts', 'remote-installer.nsh'), 'utf8');
  const build = fs.readFileSync(path.join(root, 'scripts', 'remote-installer.cjs'), 'utf8');
  assert.match(build, /appId: 'local\.mdfx03\.work-remote'/);
  assert.match(build, /uninstallDisplayName: 'Work Remote'/);
  assert.match(build, /createDesktopShortcut: false/);
  assert.match(build, /Work-Remote-Setup-\$\{version\}-\$\{arch\}/);
  assert.match(build, /path\.join\(cache, 'remote-app'\)/);
  assert.doesNotMatch(build.replace(/\/\/.*$/gm, ''), /installer-app|installer-source|installer-output/, 'Does not use the full build’s folders');
  assert.doesNotMatch(nsh, /RegisteredApplications|MiniBrowser|Mini Browser\.exe|Dreaming|WORK_FILE|OpenWithProgids|Software\\\\WorkSpace/, 'Registers none of the full app’s things');
  assert.match(nsh, /Work Remote\.lnk/);
  assert.match(nsh, /work-remote-path\.ps1/);
  assert.match(fs.readFileSync(path.join(root, 'scripts', 'remote-path.ps1'), 'utf8'), /CreateSubKey\('Software\\MDFX03\\WorkRemote\\Installer'\)/, 'Its own PATH marker, not the full app’s');
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'scripts', 'remote-uninstall.ps1'), 'utf8').replace(/#.*$/gm, ''), /WorkSpace|Mini Browser|Dreaming|\.claude/, 'Its cleanup never names the full app’s data');
  assert.match(nsh, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*Also delete Work Remote's data\?[\s\S]*work-remote-uninstall\.ps1" -InstallDir "\$INSTDIR" -Firewall/, 'Uninstalling runs its own cleanup');
  console.log('PASS: ' + (staged ? 'staged' : 'Windows setup archive') + ' Work Remote app: one executable with hardened fuses, its commands, EasyTier, no Python, memory system, MiniBrowser or Dreaming, ' + Math.round(total / 1e6) + ' MB.');
}
verify().catch((error) => { console.error(error); process.exitCode = 1; });
