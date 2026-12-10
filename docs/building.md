# Build and test

Use Windows x64, Node.js with the locked dependencies, and the Windows .NET Framework 4.x compiler. In PowerShell:

```powershell
npm.cmd test
npm.cmd run build:installer -- --stage-only
node scripts/test-runtime.cjs
npm.cmd run test:installed-work
npm.cmd run test:work
npm.cmd run test:chat
npm.cmd run test:installer
npm.cmd run build:installer
npm.cmd run test:installer -- dist/Work-System-Setup-3.1.2-x64.exe
npm.cmd run test:memory-setup
```

The build caches a checksum-pinned CPython 3.12.16 Windows runtime and installs packages from `scripts/python-packages.lock` into it. `test:memory-setup` runs the memory setup on a disposable home folder in `.cache`.

Run builds one at a time. `test:installed-work` uses fused copies with disposable data; the other GUI suites use the staged ASAR with inspectable copies of the pinned runtime. `test:installer` checks the payload without running setup. Run any actual install/uninstall smoke test only in a disposable Windows VM or account: setup changes that account’s PATH, Start menu and uninstall registry entries. Verify both shortcuts, their distinct identities, and that uninstall keeps the seeded test data when you answer No and removes it when you answer Yes. `test/work-uninstall.test.cjs` checks the cleanup script itself on a made-up account.

After staging, `node scripts/bench-dreaming.cjs 5 300` times five new Dreaming processes with a synthetic 300-dream history. It reports the sidebar, first Tonight cards, first dream preview and status, without opening an installed app or a real memory.

Use `npm.cmd run start:mini`, `npm.cmd run start:work` or `npm.cmd run start:dreaming` for development. Specify a disposable `WORK_USER_DATA` and set `MINI_BROWSER_TEST=1` before a dev smoke test.

## Faster release builds

Start with `ELECTRON_BUILDER_COMPRESSION_LEVEL=3` for Work System release builds. Electron Builder then passes `-mx=3` to 7-Zip instead of its usual `-mx=9` for the installer archive: a faster build, at the cost of a possibly larger download (the 3.0.0 installer is about 557 MB). It doesn't change the app or its hardened fuses.

From the repository root in PowerShell:

```powershell
$previous = $env:ELECTRON_BUILDER_COMPRESSION_LEVEL
try {
    $env:ELECTRON_BUILDER_COMPRESSION_LEVEL = '3'
    npm.cmd run build:installer
    if ($LASTEXITCODE -ne 0) { throw "Installer build failed ($LASTEXITCODE)." }
} finally {
    $env:ELECTRON_BUILDER_COMPRESSION_LEVEL = $previous
}
```

- Reuse healthy cached build dependencies. Don't clear the caches or reinstall dependencies just to rebuild. Run one build at a time: the build scripts share `.cache/installer-app`.
- Before a release: use the same version in `package.json` and both root version fields of `package-lock.json`, update the installer names in the docs, add a changelog entry, run the unit tests, stage the app, and run the app suites with disposable data. Build Work Remote's own installer beside it (`npm.cmd run build:remote-installer`, checked by `npm.cmd run test:remote-installer`).
- Verify the finished installer with `npm.cmd run test:installer -- dist/Work-System-Setup-<version>-x64.exe`. This extracts and checks the payload without installing it. Keep the hardened release builds separate from the inspectable runtime used in tests.
