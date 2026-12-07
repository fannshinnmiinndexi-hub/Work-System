'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const cache = path.join(root, '.cache');
const temp = path.join(cache, 'tmp');
fs.mkdirSync(temp, { recursive: true });
process.env.TEMP = temp;
process.env.TMP = temp;
process.env.ELECTRON_BUILDER_CACHE = path.join(cache, 'electron-builder');
process.env.ELECTRON_CACHE = path.join(cache, 'electron');
process.env.electron_config_cache = process.env.ELECTRON_CACHE;
process.env.ELECTRON_GET_USE_PROXY = '1';
process.env.NODE_USE_ENV_PROXY = '1';
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

function projectPath(value) {
  const resolved = fs.realpathSync(value);
  const relative = path.relative(fs.realpathSync(root), resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Build inputs and temporary output must stay inside this project.');
  }
  return resolved;
}

async function buildInstaller() {
  const stage = path.join(cache, 'installer-app');
  const source = path.join(cache, 'installer-source');
  const output = path.join(cache, 'installer-output');
  for (const directory of [stage, source, output]) {
    if (fs.existsSync(directory)) fs.rmSync(projectPath(directory), { recursive: true, force: true });
    fs.mkdirSync(directory, { recursive: true });
  }

  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  for (const config of ['work/vite.config.mjs', 'dreaming/vite.config.mjs']) {
    require('node:child_process').execFileSync(process.execPath, [vite, 'build', '--config', config], { cwd: root, stdio: 'inherit' });
  }
  const runtime = projectPath(path.dirname(require('electron')));
  fs.cpSync(runtime, stage, {
    recursive: true,
    filter: (candidate) => {
      const first = path.relative(runtime, candidate).split(path.sep)[0];
      return !['resources', '.mini-browser', 'README.txt', 'README.md', 'Uninstall Mini Browser.exe'].includes(first);
    }
  });
  fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'Mini Browser.exe'));
  fs.copyFileSync(path.join(stage, 'Mini Browser.exe'), path.join(stage, 'Work.exe'));
  fs.copyFileSync(path.join(stage, 'Mini Browser.exe'), path.join(stage, 'Dreaming.exe'));

  for (const entry of ['src', 'assets', 'work/electron', 'work/dist-renderer',
    'work/build/work-icon-v3.ico', 'work/build/work-icon-v3.png',
    'work/scripts/browser-connector.cjs', 'work/scripts/browser-connector-guide.md',
    'work/scripts/close-terminal.ps1', 'work/scripts/restore-trash.ps1', 'work/scripts/agent-bin/codex.cmd', 'work/scripts/agent-bin/claude.cmd', 'work/scripts/agent-bin/claudee.cmd',
    'dreaming/electron', 'dreaming/dist-renderer', 'dreaming/build/dreaming.ico', 'dreaming/build/dreaming.png',
    'dreaming/build/dreaming-glyph-light.ico', 'dreaming/build/dreaming-glyph-dark.ico',
    'dreaming/build/dreaming-glyph-light.png', 'dreaming/build/dreaming-glyph-dark.png']) {
    const target = path.join(source, entry);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(root, entry), target, { recursive: true });
  }
  fs.copyFileSync(path.join(root, 'work', 'build', 'launchers', 'work-path.ps1'), path.join(stage, 'work-path.ps1'));
  // The uninstaller's cleanup of what Work System makes outside its folder (scripts/installer.nsh).
  fs.copyFileSync(path.join(__dirname, 'work-uninstall.ps1'), path.join(stage, 'work-uninstall.ps1'));
  // `minibrowser` and `mini-`, `work-remote` and `work-r` in a terminal, next to `work` (Work.exe):
  // all found through the PATH entry.
  require('./compile-mcp.cjs').compileLauncher(path.join(stage, 'minibrowser.exe'));
  fs.copyFileSync(path.join(stage, 'minibrowser.exe'), path.join(stage, 'mini-.exe'));
  require('./compile-mcp.cjs').compileLauncher(path.join(stage, 'work-remote.exe'), 'work-remote.cs');
  // The same launcher as `chat` (Chat's tray window, nothing open): it reads its own name. Chat is
  // local only: no `chat-r` / `chat-remote` (2.6.20); Chat through Work Remote is `work-r`'s.
  for (const name of ['work-r', 'chat']) fs.copyFileSync(path.join(stage, 'work-remote.exe'), path.join(stage, name + '.exe'));
  require('./compile-mcp.cjs')(path.join(stage, 'work-mcp.exe'));
  // Computer use's desktop helper, which Work starts beside itself (work/electron/computer.cjs).
  require('./compile-mcp.cjs').compileDesktop(path.join(stage, 'work-desktop.exe'));
  // Copy only compatible runtime packages named by the lockfile. Copy nested
  // dependencies separately so an extra local node_modules tree cannot hitch a ride.
  for (const [relative, entry] of Object.entries(require('../package-lock.json').packages)) {
    if (!relative.startsWith('node_modules/') || entry.dev ||
        (entry.os && !entry.os.includes('win32')) || (entry.cpu && !entry.cpu.includes('x64'))) continue;
    const directory = path.join(root, relative);
    const installed = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (installed.version !== entry.version) throw new Error('Runtime package differs from lockfile: ' + relative);
    const out = path.join(source, relative);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.cpSync(projectPath(directory), out, {
      recursive: true, filter: file => file === directory || path.basename(file) !== 'node_modules',
    });
  }
  const metadata = require('../package.json');
  const stageOnly = process.argv.includes('--stage-only');
  const { resedit } = await import('@electron/packager/resedit');
  // [file name, name shown by Windows, icon]. The file keeps its old name so installs, pins and
  // data stay where they are.
  for (const [file, name, icon] of [['Mini Browser', 'MiniBrowser', 'assets/icon.ico'], ['Work', 'Work', 'work/build/work-icon-v3.ico'], ['Dreaming', 'Dreaming', 'dreaming/build/dreaming.ico']]) {
    const executable = path.join(stage, file + '.exe');
    await resedit(executable, {
      productName: name, productVersion: metadata.version, fileVersion: metadata.version,
      iconPath: path.join(root, icon),
      win32Metadata: { CompanyName: 'MDFX03', FileDescription: name },
    });
    await require('./fuses.cjs')(executable);
  }
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({
    name: metadata.name, productName: metadata.productName, version: metadata.version,
    description: metadata.description, main: metadata.main
  }, null, 2));
  const resources = path.join(stage, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  const { createPackageWithOptions } = await import('@electron/asar');
  await createPackageWithOptions(source, path.join(resources, 'app.asar'), {
    unpack: '{*.node,*.ps1,*.cmd,browser-connector.cjs,browser-connector-guide.md}',
  });
  fs.writeFileSync(path.join(resources, 'installed.flag'), 'Work System installer edition\n');
  // The memory system and the Python that runs it, as plain files: Dreaming's memory setup
  // (dreaming/electron/memory-setup.cjs) installs and updates .dreaming folders from them, and the
  // uninstaller's helper takes away the hooks that use this Python.
  const memorySystem = path.join(root, 'memory-system');
  if (!fs.existsSync(path.join(memorySystem, 'vendor', 'models'))) {
    throw new Error('memory-system/vendor is missing (not in git): run node scripts/sync-memory-system.cjs <a .dreaming folder> first.');
  }
  require('./memory-payload.cjs').copyPayload(memorySystem, path.join(resources, 'memory-system'));
  fs.cpSync(require('./python-bundle.cjs').ensurePython(), path.join(resources, 'python'), { recursive: true });
  // EasyTier for the Work network (work/electron/remote-network.cjs), with its licence and source note.
  fs.cpSync(require('./easytier-bundle.cjs').ensureEasyTier(), path.join(resources, 'easytier'), { recursive: true });
  // Work Chat Android, the same version as Work: built here each release (dist/Work-Chat-<version>.apk, beside
  // the installer) and given to phones from Settings › Remote (work/electron/phone.cjs).
  require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'build-android.cjs')], { stdio: 'inherit' });
  const apkName = `Work-Chat-${require(path.join(root, 'package.json')).version}.apk`;
  fs.mkdirSync(path.join(resources, 'chat-android'), { recursive: true });
  fs.copyFileSync(path.join(root, 'dist', apkName), path.join(resources, 'chat-android', apkName));
  fs.copyFileSync(path.join(root, 'dreaming', 'setup', 'memory-uninstall.py'), path.join(resources, 'memory-uninstall.py'));
  // Local builds only: no update feed and no code signing (like Work).
  if (stageOnly) {
    console.log(`Staged application: ${path.join(stage, 'Mini Browser.exe')}`);
    return;
  }

  const { build, Platform, Arch } = require('electron-builder');
  const artifacts = await build({
    projectDir: root, prepackaged: stage, publish: 'never',
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    config: {
      appId: 'local.mdfx03.work-suite', productName: 'Work',
      electronVersion: metadata.devDependencies.electron,
      directories: { output, buildResources: path.join(root, 'assets') },
      compression: 'normal', publish: null,
      win: {
        icon: path.join(root, 'work', 'build', 'work-icon-v3.ico'),
        executableName: 'Work', signAndEditExecutable: false
      },
      nsis: {
        oneClick: false, perMachine: false, allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: false, createStartMenuShortcut: false,
        shortcutName: 'Work', uninstallDisplayName: 'Work System',
        installerIcon: path.join(root, 'work', 'build', 'work-icon-v3.ico'),
        uninstallerIcon: path.join(root, 'work', 'build', 'work-icon-v3.ico'),
        runAfterFinish: false, deleteAppDataOnUninstall: false,
        differentialPackage: false,
        include: path.join(__dirname, 'installer.nsh'),
        artifactName: 'Work-System-Setup-${version}-${arch}.${ext}'
      }
    }
  });
  const installers = artifacts.filter((artifact) => artifact.endsWith('.exe'));
  if (installers.length !== 1) throw new Error('Expected one Windows setup executable.');
  const destination = path.join(root, 'dist', path.basename(installers[0]));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(projectPath(installers[0]), destination);
  console.log(`Windows installer: ${destination}`);
}

buildInstaller().catch((error) => { console.error(error); process.exitCode = 1; });
