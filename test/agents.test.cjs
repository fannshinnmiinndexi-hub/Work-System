'use strict';
// The agent tools' registration (work/electron/agents.cjs), with a fake `codex` on PATH: Work adds
// the browser tools (work-browser) and the computer tools (work-computer, the relay with
// --computer) again when an agent has lost them (the Codex app rewrites its settings), leaves them
// when they are there, and leaves them off when you removed them through the menu.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const handlers = {};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, BrowserWindow: {}, utilityProcess: {} };
  return load.call(this, request, ...rest);
};
const { startAgents } = require('../work/electron/agents.cjs');
Module._load = load;

test('the tools come back when an agent lost them, stay when there, and stay off when removed', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const helper = path.join(dir, 'work-mcp.exe');
  fs.writeFileSync(helper, '');
  // A fake `codex`: notes each call; `mcp get <name>` shows the registration kept in reg-<name>.txt.
  fs.writeFileSync(path.join(dir, 'codex.cmd'), [
    '@echo off',
    'echo %~2 %~3>>"%~dp0calls.log"',
    'if "%~2"=="get" (if exist "%~dp0reg-%~3.txt" (type "%~dp0reg-%~3.txt" & exit /b 0) else (exit /b 1))',
    'if "%~2"=="add" (echo %~3 command: %~5 %~6>"%~dp0reg-%~3.txt")',
    'if "%~2"=="remove" (del "%~dp0reg-%~3.txt" 2>nul)',
    'exit /b 0', ''].join('\r\n'));
  const savedPath = process.env.PATH;
  process.env.PATH = dir + ';' + path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  t.after(() => { process.env.PATH = savedPath; });
  let saved = { mcpAgents: { codex: helper } };   // Work's note: browser tools added; Codex no longer has them
  const state = { read: () => saved, write: (v) => { saved = { ...saved, ...v }; } };
  const { registerAgents } = startAgents({ workExecutable: path.join(dir, 'Work.exe'), isolated: false, state, windows: new Map(), trusted: () => {} });
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split(/\r?\n/).map(s => s.trim()); } catch { return []; } };
  const codex = async () => (await handlers['agents:status']()).find(e => e.name === 'codex');

  await registerAgents();
  assert.deepEqual(calls(), ['get work-browser', 'remove work-browser', 'add work-browser', 'get work-browser',
    'remove work-computer', 'add work-computer', 'get work-computer'], 'checked, found missing, added again; the computer tools added');
  assert.match(fs.readFileSync(path.join(dir, 'reg-work-browser.txt'), 'utf8'), /work-mcp\.exe\s*$/);
  assert.match(fs.readFileSync(path.join(dir, 'reg-work-computer.txt'), 'utf8'), /work-mcp\.exe --computer/);
  assert.match(saved.mcpAgentReceipts.codex.digest, /^[0-9a-f]{64}$/);
  assert.match(saved.mcpComputerAgentReceipts.codex.digest, /^[0-9a-f]{64}$/);
  assert.notEqual(saved.mcpAgentReceipts.codex.digest, saved.mcpComputerAgentReceipts.codex.digest);
  const entry = await codex();
  assert.deepEqual([entry.status, entry.tools.browser.status, entry.tools.computer.status], ['added', 'added', 'added']);
  assert.match(entry.tools.computer.commands, /^codex mcp add work-computer -- ".*work-mcp\.exe" --computer\ncodex mcp remove work-computer$/);

  fs.rmSync(path.join(dir, 'calls.log'));
  await registerAgents();
  assert.deepEqual(calls(), ['get work-browser', 'get work-computer'], 'there: left alone');

  // Removed through the menu: only that tool goes, and it stays off.
  fs.rmSync(path.join(dir, 'calls.log'));
  assert.equal(await handlers['agents:set'](null, 'codex', 'remove', 'computer'), true);
  assert.deepEqual(calls(), ['remove work-computer']);
  assert.equal(saved.mcpComputerAgents.codex, false);
  assert.deepEqual([(await codex()).tools.browser.status, (await codex()).tools.computer.status], ['added', 'not added']);
  assert.equal(await handlers['agents:set'](null, 'codex', 'add', 'nothing'), false, 'Only known tools');

  fs.rmSync(path.join(dir, 'calls.log')); fs.rmSync(path.join(dir, 'reg-work-browser.txt'));
  saved = { mcpAgents: { codex: false }, mcpComputerAgents: { codex: false } };   // both removed through the menu
  await registerAgents();
  assert.deepEqual(calls(), [], 'removed by you: left off, not even checked');
  assert.equal((await codex()).status, 'not added');
});
