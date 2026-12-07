'use strict';
// Where Work finds Claude Code (work/electron/claude-cli.cjs): claude.exe on PATH or in ~/.local/bin,
// else npm's claude.cmd run as what it calls. On throwaway folders, with PATH faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findClaude, fromShim } = require('../work/electron/claude-cli.cjs');

// npm's shim for a package's bin, as cmd-shim writes it.
const SHIM = (target) => [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`, ''].join('\r\n');

test('Claude Code is found on PATH, in ~/.local/bin, or through npm’s claude.cmd', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-'));
  try {
    const home = path.join(root, 'home'), appData = path.join(root, 'roaming'), npm = path.join(appData, 'npm');
    fs.mkdirSync(home, { recursive: true });
    const none = () => null;
    assert.equal(findClaude({ home, env: { APPDATA: appData }, which: none }), null, 'Nothing installed: none.');

    // npm's package with a JS entry: node.exe on PATH runs it, before Chat's arguments.
    const js = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    fs.mkdirSync(path.dirname(js), { recursive: true });
    fs.writeFileSync(js, '');
    fs.writeFileSync(path.join(npm, 'claude.cmd'), SHIM('node_modules\\@anthropic-ai\\claude-code\\cli.js'));
    const node = path.join(root, 'node.exe');
    const which = (name) => (name === 'node.exe' ? node : null);
    assert.deepEqual(findClaude({ home, env: { APPDATA: appData }, which }), { file: node, prefix: [js] });
    // With no node anywhere, the shim can't run.
    assert.equal(findClaude({ home, env: { APPDATA: appData }, which: none }), null);
    // One whose target is an .exe runs it as is; a shim pointing at nothing there is no Claude Code.
    const exe = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    const exeShim = path.join(root, 'exe-shim', 'claude.cmd');
    fs.mkdirSync(path.join(root, 'exe-shim', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'exe-shim', 'bin', 'claude.exe'), '');
    fs.writeFileSync(exeShim, SHIM('bin\\claude.exe'));
    assert.deepEqual(fromShim(exeShim, none), { file: path.join(root, 'exe-shim', 'bin', 'claude.exe'), prefix: [] });
    fs.writeFileSync(exeShim, SHIM('bin\\gone.exe'));
    assert.equal(fromShim(exeShim, none), null);

    // Its own installer's folder, looked in directly (installed while Work waited in the tray), comes first.
    const local = path.join(home, '.local', 'bin', 'claude.exe');
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, '');
    assert.deepEqual(findClaude({ home, env: { APPDATA: appData }, which }), { file: local, prefix: [] });
    // And claude.exe on PATH before that.
    const onPath = path.join(root, 'bin', 'claude.exe');
    assert.deepEqual(findClaude({ home, env: { APPDATA: appData }, which: (n) => (n === 'claude.exe' ? onPath : null) }), { file: onPath, prefix: [] });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
