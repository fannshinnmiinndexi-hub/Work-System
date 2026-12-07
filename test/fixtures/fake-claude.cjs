'use strict';
// A fake Claude Code for the Chat tests (a copy of work-remote-chat.test.cjs's): claude.exe in a
// folder put first on PATH, a C# shim that runs the script below in the same console. Its input box as
// Chat finds it, bracketed paste on; a message sent goes into the transcript with a reply.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FAKE_CLAUDE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const log = process.env.FAKE_CLAUDE_LOG;
fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd() }) + '\n');
if (args[0] === 'plugin') { process.stdout.write('[]'); process.exit(0); }
const id = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.USERPROFILE, '.claude');
const dir = path.join(home, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, id + '.jsonl');
const rule = '─'.repeat(40);
const box = () => process.stdout.write('\r\n' + rule + '\r\n❯ \r\n' + rule + '\r\n');
process.stdout.write('\x1b[?2004hFake Claude Code\r\n');
box();
process.stdin.setRawMode(true);
let text = '', screen = false;
// /usage: its screen, as Claude Code draws it, until Esc.
const usage = () => process.stdout.write('\x1b[2J\x1b[H  Current session\r\n  ███████ 23% used\r\n  Resets 11pm\r\n\r\n  Current week (all models)\r\n  ████ 41% used\r\n  Resets Mon 9am\r\n\r\n  Esc to close\r\n');
process.stdin.on('data', (data) => {
  for (const part of data.toString('utf8').split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~' || part === '\x1b[201~') continue;
    for (const ch of part) {
      if (ch === '\x03') process.exit(0);
      if (ch === '\x1b') { if (screen) { screen = false; process.stdout.write('\x1b[2J\x1b[H'); box(); } continue; }
      if (ch !== '\r') { text += ch; continue; }
      const said = text.trim(); text = '';
      if (log && said.startsWith('/')) fs.appendFileSync(log + '.typed', said + '\n'); // the commands it got (Chat runs no /context of its own)
      if (said === '/usage') { screen = true; usage(); continue; }
      // A screen of its own over the box, no question Chat reads (as /auto-mode-setup's), until Esc.
      if (said === 'Cover me') { screen = true; process.stdout.write('\x1b[2J\x1b[H  Auto mode setup\r\n  Mapping your repos, trusted services and routine commands\r\n\r\n  Esc to go back\r\n'); continue; }
      if (said === '/rewind') { screen = true; process.stdout.write('\x1b[2J\x1b[H  Rewind\r\n  Restore the code and/or conversation to the point before…\r\n    Started on the PC\r\n  ❯ (current)\r\n  Esc to cancel\r\n'); continue; } // its list, until Esc
      if (!said || said.startsWith('/')) { box(); continue; }
      const now = Date.now();
      // "Slow …": a turn as Claude Code has it, in steps: a shell call, its result a second later, a spinner
      // drawn meanwhile, and the text after it 2.5 s on (her 2026-12-06 report: the PC drew the call, not the text).
      if (said.startsWith('Slow')) {
        const use = 'toolu_' + now, write = (o) => fs.appendFileSync(file, JSON.stringify({ uuid: randomId(), timestamp: new Date().toISOString(), ...o }) + '\n');
        write({ type: 'user', cwd: process.cwd(), sessionId: id, message: { role: 'user', content: said } });
        write({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: use, name: 'Bash', input: { command: 'echo mode', description: 'Check this conversation’s mode' } }] } });
        const spin = setInterval(() => process.stdout.write('\r✻ Working…'), 200);
        setTimeout(() => write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'full' }] } }), 1000);
        setTimeout(() => {
          write({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Slow reply to: ' + said }] } });
          write({ type: 'system', subtype: 'turn_duration', durationMs: 3500 });
          clearInterval(spin);
          process.stdout.write('\r\nSlow reply to: ' + said + '\r\n'); box(); process.stdout.write('\x1b]9;Reply ready\x07');
        }, 3500);
        continue;
      }
      const at = (ms) => new Date(now + ms).toISOString();
      fs.appendFileSync(file, [
        { type: 'user', uuid: randomId(), timestamp: at(0), cwd: process.cwd(), sessionId: id, message: { role: 'user', content: said } },
        { type: 'assistant', uuid: randomId(), timestamp: at(50), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Fake reply to: ' + said }] } },
        { type: 'system', subtype: 'turn_duration', durationMs: 100, timestamp: at(100) },
      ].map((o) => JSON.stringify(o)).join('\n') + '\n');
      setTimeout(() => { process.stdout.write('\r\nFake reply to: ' + said + '\r\n'); box(); process.stdout.write('\x1b]9;Reply ready\x07'); }, 300);
    }
  }
});
function randomId() { return require('node:crypto').randomUUID(); }
`;

// Writes claude.exe (and its script) into bin.
function fakeClaude(bin) {
  fs.mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'fake-claude.cjs');
  fs.writeFileSync(script, FAKE_CLAUDE);
  const shim = path.join(bin, 'claude-shim.cs');
  fs.writeFileSync(shim, `using System; using System.Diagnostics; using System.Linq;
public class Shim { public static int Main(string[] args) {
  var info = new ProcessStartInfo(${JSON.stringify(process.execPath)}, "\\"" + ${JSON.stringify(script)} + "\\" " + string.Join(" ", args.Select(a => "\\"" + a.Replace("\\"", "\\\\\\"") + "\\"")));
  info.UseShellExecute = false;
  var p = Process.Start(info); p.WaitForExit(); return p.ExitCode;
} }`);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(csc, ['/nologo', '/out:' + path.join(bin, 'claude.exe'), shim]);
}

module.exports = { FAKE_CLAUDE, fakeClaude };
