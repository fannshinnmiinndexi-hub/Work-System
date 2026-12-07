'use strict';
// Where Claude Code is, as { file, prefix }: run file with prefix before its arguments.
//   - claude.exe on PATH, or in ~/.local/bin, where its own installer puts it. That folder is looked
//     in directly: installed while Work waited in the tray, it isn't on Work's PATH until a restart.
//   - npm's claude.cmd (on PATH or in %APPDATA%\npm), run as what it calls: Node can't start a
//     .cmd without a shell, and a shell would read Chat's arguments again.
// null when there's none (Work Chat then says how to get it).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { whichSync } = require('./terminals.cjs');

const NO_CLAUDE = 'Claude Code isn’t installed on this PC. Work Chat runs it: install it from claude.com/claude-code, sign in once in a terminal, then try again.';

// An npm shim: its last "%dp0%\…" target, a .exe run as is, a .js run by the node.exe beside it or on PATH.
function fromShim(cmd, which = whichSync) {
  let text;
  try { text = fs.readFileSync(cmd, 'utf8'); } catch { return null; }
  const m = [...text.matchAll(/"%~?dp0%?\\([^"%]+\.(?:js|cjs|mjs|exe))"/gi)].at(-1);
  if (!m) return null;
  const target = path.join(path.dirname(cmd), m[1]);
  if (!fs.existsSync(target)) return null;
  if (/\.exe$/i.test(target)) return { file: target, prefix: [] };
  const beside = path.join(path.dirname(cmd), 'node.exe');
  const node = fs.existsSync(beside) ? beside : which('node.exe');
  return node ? { file: node, prefix: [target] } : null;
}

function findClaude({ home = os.homedir(), env = process.env, which = whichSync } = {}) {
  const exe = which('claude.exe');
  if (exe) return { file: exe, prefix: [] };
  const local = path.join(home, '.local', 'bin', 'claude.exe');
  if (fs.existsSync(local)) return { file: local, prefix: [] };
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  for (const shim of [which('claude.cmd'), path.join(appData, 'npm', 'claude.cmd')]) {
    const found = shim && fromShim(shim, which);
    if (found) return found;
  }
  return null;
}

module.exports = { findClaude, fromShim, NO_CLAUDE };
