'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..');
const temp = path.join(root, '.cache', 'tmp');
fs.mkdirSync(temp, { recursive: true });
process.env.electron_config_cache = path.join(root, '.cache', 'electron');
process.env.ELECTRON_CACHE = process.env.electron_config_cache;
process.env.ELECTRON_GET_USE_PROXY = '1';
process.env.NODE_USE_ENV_PROXY = '1';
process.env.TEMP = temp;
process.env.TMP = temp;
const env = { ...process.env };
// Not windowsHide: Windows applies a hidden start to the app's first window, which then never shows.
// Electron is a GUI program, so no console window opens either way.
const child = spawn(require('electron'), [root, ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit', windowsHide: false });
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
