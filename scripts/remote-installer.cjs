'use strict';

// The Work Remote app: the controller side of Work Remote on its own, for a second PC (no Python, no
// memory system, no MiniBrowser, no Dreaming, no Work Chat Android). The same entry (src/app/main.cjs) and
// the same Work renderer as the full Work System, switched into controller-only mode by
// resources/remote-only.flag (src/app/main.cjs remoteOnlyEdition).
//
//   node scripts/remote-installer.cjs [--stage-only] [--reuse-renderer]     (npm run build:remote-installer)
//
// Its own folders, apart from scripts/installer.cjs (which owns .cache/installer-app): the stage is
// .cache/remote-app, with .cache/remote-source, .cache/remote-output and .cache/remote-tmp. Writes
// dist/Work-Remote-Setup-<version>-x64.exe. Use ELECTRON_BUILDER_COMPRESSION_LEVEL=3 (docs/building.md).
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const cache = path.join(root, '.cache');
const temp = path.join(cache, 'remote-tmp');
fs.mkdirSync(temp, { recursive: true });
process.env.TEMP = temp;
process.env.TMP = temp;
process.env.ELECTRON_BUILDER_CACHE = path.join(cache, 'electron-builder');
process.env.ELECTRON_CACHE = path.join(cache, 'electron');
process.env.electron_config_cache = process.env.ELECTRON_CACHE;
process.env.ELECTRON_GET_USE_PROXY = '1';
process.env.NODE_USE_ENV_PROXY = '1';
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

const ICON = path.join(root, 'assets', 'remote-tray-light.ico'); // the radio tower on its tile (scripts/icon.cjs)
// What the app's main process doesn't need, and so doesn't ship: MiniBrowser's runtime and Dreaming.
// (Work's electron folder is whole, as it requires its parts at the top.)
const NOT_SHIPPED = new Set([path.join(root, 'src', 'runtime.cjs')]);

function projectPath(value) {
  const resolved = fs.realpathSync(value);
  const relative = path.relative(fs.realpathSync(root), resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Build inputs and temporary output must stay inside this project.');
  }
  return resolved;
}

// The files the entry needs: src/app/main.cjs and what it requires with a relative path, followed
// by hand (the require()s are plain strings), minus MiniBrowser's runtime and Dreaming, which only
// the full app's branch of the entry loads. Also names the packages it needs from node_modules.
function closure(entry) {
  const files = new Set(), packages = new Set();
  const walk = (file) => {
    if (files.has(file)) return;
    files.add(file);
    if (!/\.(cjs|js)$/.test(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    for (const [, name] of text.matchAll(/require\(\s*'([^']+)'\s*\)/g)) {
      if (name.startsWith('node:') || name === 'electron' || require('node:module').builtinModules.includes(name)) continue;
      if (!name.startsWith('.')) { packages.add(name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0]); continue; }
      const base = path.resolve(path.dirname(file), name);
      const found = [base, base + '.cjs', base + '.js', base + '.json'].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
      if (!found) continue; // inside a branch this app never takes, or a file made at run time
      if (NOT_SHIPPED.has(found) || found.startsWith(path.join(root, 'dreaming') + path.sep) || found.startsWith(path.join(root, 'scripts') + path.sep)) continue;
      walk(found);
    }
  };
  walk(entry);
  return { files: [...files], packages: [...packages] };
}

async function buildRemoteInstaller() {
  const stage = path.join(cache, 'remote-app');
  const source = path.join(cache, 'remote-source');
  const output = path.join(cache, 'remote-output');
  for (const directory of [stage, source, output]) {
    if (fs.existsSync(directory)) fs.rmSync(projectPath(directory), { recursive: true, force: true });
    fs.mkdirSync(directory, { recursive: true });
  }

  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  // --reuse-renderer: keep the work/dist-renderer already built (for a second try, or while work/src is mid-edit).
  if (!process.argv.includes('--reuse-renderer')) {
    require('node:child_process').execFileSync(process.execPath, [vite, 'build', '--config', 'work/vite.config.mjs'], { cwd: root, stdio: 'inherit' });
  } else if (!fs.existsSync(path.join(root, 'work', 'dist-renderer', 'index.html'))) throw new Error('No built renderer: run without --reuse-renderer.');
  const runtime = projectPath(path.dirname(require('electron')));
  fs.cpSync(runtime, stage, {
    recursive: true,
    filter: (candidate) => {
      const first = path.relative(runtime, candidate).split(path.sep)[0];
      return !['resources', '.mini-browser', 'README.txt', 'README.md', 'Uninstall Mini Browser.exe'].includes(first);
    }
  });
  fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'Work Remote.exe'));
  // Chromium's interface languages: English and Chinese (others fall back to English); 45 MB of the rest isn't needed.
  for (const name of fs.readdirSync(path.join(stage, 'locales'))) if (!['en-US.pak', 'zh-CN.pak', 'zh-TW.pak'].includes(name)) fs.rmSync(path.join(stage, 'locales', name));

  const main = closure(path.join(root, 'src', 'app', 'main.cjs'));
  const electronFolder = path.join(root, 'work', 'electron');
  for (const file of fs.readdirSync(electronFolder)) main.files.push(path.join(electronFolder, file)); // Work's main process, whole
  main.files.push(...closure(path.join(electronFolder, 'main.cjs')).files);
  const pack = new Set(main.files.map((file) => path.relative(root, file)));
  for (const entry of [...pack]) {
    const target = path.join(source, entry);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, entry), target);
  }
  for (const entry of ['assets', 'work/dist-renderer', 'work/scripts/close-terminal.ps1']) {
    const target = path.join(source, entry);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(root, entry), target, { recursive: true });
  }

  // Only what the main process requires from node_modules: the pseudo-terminal for Work's own terminals
  // (not used by this app, but Work asks whether it is there), win32 x64 only.
  const lock = require('../package-lock.json').packages;
  const needed = new Set(main.packages);
  for (const name of [...needed]) {
    const entry = lock['node_modules/' + name];
    if (!entry) throw new Error('A package the app requires is not in the lockfile: ' + name);
    for (const dependency of Object.keys(entry.optionalDependencies || {})) if (lock['node_modules/' + dependency]) needed.add(dependency);
  }
  for (const name of needed) {
    const entry = lock['node_modules/' + name];
    if (entry.dev || (entry.os && !entry.os.includes('win32')) || (entry.cpu && !entry.cpu.includes('x64'))) continue;
    const directory = path.join(root, 'node_modules', name);
    const installed = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (installed.version !== entry.version) throw new Error('Runtime package differs from lockfile: ' + name);
    fs.mkdirSync(path.dirname(path.join(source, 'node_modules', name)), { recursive: true });
    fs.cpSync(projectPath(directory), path.join(source, 'node_modules', name), {
      recursive: true, filter: (file) => path.basename(file) !== 'node_modules' && !file.endsWith('.pdb'),
    });
  }

  // Commands in a terminal: `work-remote` and `work-r` (the same launcher as the full app's, which
  // starts "Work Remote.exe" when there is no Work.exe beside it). No `chat`: Chat is only reachable
  // here while connected.
  require('./compile-mcp.cjs').compileLauncher(path.join(stage, 'work-remote.exe'), 'work-remote.cs');
  fs.copyFileSync(path.join(stage, 'work-remote.exe'), path.join(stage, 'work-r.exe'));
  fs.copyFileSync(path.join(__dirname, 'remote-path.ps1'), path.join(stage, 'work-remote-path.ps1'));
  fs.copyFileSync(path.join(__dirname, 'remote-uninstall.ps1'), path.join(stage, 'work-remote-uninstall.ps1'));

  const metadata = require('../package.json');
  const stageOnly = process.argv.includes('--stage-only');
  const { resedit } = await import('@electron/packager/resedit');
  const executable = path.join(stage, 'Work Remote.exe');
  await resedit(executable, {
    productName: 'Work Remote', productVersion: metadata.version, fileVersion: metadata.version,
    iconPath: ICON, win32Metadata: { CompanyName: 'MDFX03', FileDescription: 'Work Remote' },
  });
  await require('./fuses.cjs')(executable);
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({
    name: 'work-remote', productName: 'Work Remote', version: metadata.version,
    description: 'Work Remote: control your home PC\'s Work and Work Chat from this one', main: metadata.main
  }, null, 2));
  const resources = path.join(stage, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  const { createPackageWithOptions } = await import('@electron/asar');
  await createPackageWithOptions(source, path.join(resources, 'app.asar'), { unpack: '{*.node,*.ps1}' });
  fs.writeFileSync(path.join(resources, 'remote-only.flag'), 'Work Remote app: controller only\n');
  // EasyTier for the Work network (work/electron/remote-network.cjs), with its licence and source note.
  fs.cpSync(require('./easytier-bundle.cjs').ensureEasyTier(), path.join(resources, 'easytier'), { recursive: true });
  if (stageOnly) {
    console.log(`Staged application: ${executable}`);
    return;
  }

  const { build, Platform, Arch } = require('electron-builder');
  const artifacts = await build({
    projectDir: root, prepackaged: stage, publish: 'never',
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    config: {
      appId: 'local.mdfx03.work-remote', productName: 'Work Remote',
      // The installer keeps a copy of its setup under the package's name; not the full app's.
      extraMetadata: { name: 'work-remote' },
      electronVersion: metadata.devDependencies.electron,
      directories: { output, buildResources: path.join(root, 'assets') },
      compression: 'normal', publish: null,
      win: { icon: ICON, executableName: 'Work Remote', signAndEditExecutable: false },
      nsis: {
        oneClick: false, perMachine: false, allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: false, createStartMenuShortcut: false,
        shortcutName: 'Work Remote', uninstallDisplayName: 'Work Remote',
        installerIcon: ICON, uninstallerIcon: ICON,
        runAfterFinish: false, deleteAppDataOnUninstall: false,
        differentialPackage: false,
        include: path.join(__dirname, 'remote-installer.nsh'),
        artifactName: 'Work-Remote-Setup-${version}-${arch}.${ext}'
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

if (require.main === module) buildRemoteInstaller().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { closure };
