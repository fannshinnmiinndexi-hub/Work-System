// The Work browser from a Work terminal: talks to Work over the same authenticated named pipe as
// the MCP helper (work-mcp.exe). Prints {"result": …} or {"error": …}.
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createHash } = require('crypto');
const [action, arg, value, third] = process.argv.slice(2);
const USAGE = 'Run in the Work terminal: node "$env:WORKSPACE_BROWSER_CLI" inspect [offset] [elementOffset] | screenshot [file.png] [pane] | click <target> [expected text] | fill <target> <value> | upload <file>[|<file>…] [target] | drop <file>[|<file>…] <target> | scroll [down|up|top|bottom|left|right|<ref>] [pages] [pane] | navigate <URL|back|forward> [expected text] | press <key> [target] | type <text> [target] | wait <text=…|selector> [seconds] [previous value] | tabs [list|new [URL]|select <n>|close <n>|downloads] | profiles [list|open <URL> [profile]|bookmarks [query] [profile]|handoff [message] [seconds]] | console [errors] [clear]\n<target> is a ref number from inspect, text=<visible text>, or a CSS selector. A pane is a scrollPanes ref or a CSS selector.';
if (!process.env.WORKSPACE_BROWSER_TOKEN || !['inspect', 'screenshot', 'click', 'fill', 'upload', 'drop', 'scroll', 'navigate', 'press', 'type', 'wait', 'tabs', 'profiles', 'console', 'open-panel', 'servers', 'start-server'].includes(action)) {
  console.error(USAGE + '\nOther commands: open-panel | servers | start-server <name>');
  process.exit(1);
}
// A target is a ref (a number), text=<text>, or a CSS selector.
const target = (t, labelKey = 'text') => (t == null ? {} : /^\d+$/.test(t) ? { ref: Number(t) } : t.startsWith('text=') ? { [labelKey]: t.slice(5) } : { selector: t });
const pane = (t) => t == null ? {} : /^\d+$/.test(t) ? { paneRef: Number(t) } : { paneSelector: t };
const files = (list) => (list || '').split('|').map(f => f.trim()).filter(Boolean).map(f => path.resolve(f));
const expect = (text) => text ? { expect: { text } } : {};
const call = {
  inspect: () => ['browser_inspect', { offset: Number(arg) || 0, elementOffset: Number(value) || 0 }],
  screenshot: () => ['browser_screenshot', pane(value)],
  click: () => ['browser_click', { ...target(arg), ...expect(value) }],
  fill: () => ['browser_fill', { ...target(arg, 'label'), value }],
  // Paths from this terminal's folder; | can't be in a file's name.
  upload: () => ['browser_upload', { files: files(arg), ...target(value) }],
  drop: () => ['browser_upload', { files: files(arg), ...target(value), drop: true }],
  scroll: () => ['browser_scroll', /^\d+$/.test(arg || '') ? { ref: Number(arg) } : { direction: arg || 'down', pages: Number(value) || 1, ...pane(third) }],
  navigate: () => ['browser_navigate', { url: arg, ...expect(value) }],
  'open-panel': () => ['browser_open_panel', {}],
  servers: () => ['browser_servers', {}],
  'start-server': () => ['browser_start_server', { name: arg }],
  press: () => ['browser_press', { key: arg, ...target(value, 'label') }],
  type: () => ['browser_press', { text: arg, ...target(value, 'label') }],
  // text=<text> or a CSS selector, as for click.
  wait: () => ['browser_wait', { ...((arg || '').startsWith('text=') ? { text: arg.slice(5) } : { selector: arg }), timeout: Number(value) || undefined, changedFrom: third }],
  tabs: () => ['browser_tabs', arg === 'new' ? { action: 'new', url: value } : arg === 'select' || arg === 'close' ? { action: arg, index: Number(value) } : arg === 'downloads' ? { action: 'downloads' } : { action: 'list' }],
  profiles: () => ['browser_profiles', arg === 'open' ? { action: 'open', url: value, profile: third }
    : arg === 'bookmarks' ? { action: 'bookmarks', query: value, profile: third }
    : arg === 'handoff' ? { action: 'handoff', message: value, timeout: third ? Number(third) : undefined } : { action: 'list' }],
  console: () => ['browser_console', { errorsOnly: [arg, value].includes('errors'), clear: [arg, value].includes('clear') }],
}[action]();

// The same pipe name as Work's (mcp.cjs): one per Windows user, and per data folder for test runs.
const fixture = process.env.WORK_USER_DATA ? path.resolve(process.env.WORK_USER_DATA) : '';
const key = (process.env.USERPROFILE || os.homedir()).toLowerCase() + (fixture ? '\0' + fixture.toLowerCase() : '');
const pipe = '\\\\.\\pipe\\mdfx-work-mcp-' + createHash('sha256').update(key).digest('hex').slice(0, 16);
const window = /^\d+$/.test(process.env.WORKSPACE_WINDOW_ID || '') ? process.env.WORKSPACE_WINDOW_ID : null;

const fail = message => { console.log(JSON.stringify({ error: message })); process.exitCode = 1; };
const socket = net.connect(pipe);
let buffer = '', greeted = false;
socket.setEncoding('utf8');
socket.on('connect', () => socket.write(JSON.stringify({ v: 1, token: process.env.WORKSPACE_BROWSER_TOKEN, window, pids: [process.ppid] }) + '\n'));
socket.on('data', chunk => {
  buffer += chunk;
  if (!greeted) {
    if (buffer.length < 3) return;
    if (!buffer.startsWith('OK\n')) { fail('Work rejected the connection.'); socket.destroy(); return; }
    greeted = true;
    buffer = buffer.slice(3);
    socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: call[0], arguments: call[1] } }) + '\n');
  }
  const newline = buffer.indexOf('\n');
  if (newline < 0) return;
  const reply = JSON.parse(buffer.slice(0, newline));
  socket.end();
  const content = reply.result?.content || [];
  if (reply.error || reply.result?.isError) return fail(reply.error?.message || content[0]?.text || 'The browser tool failed.');
  // A screenshot is saved as a PNG file instead of printed.
  if (action === 'screenshot') {
    const file = path.resolve(arg || 'work-screenshot.png');
    fs.writeFileSync(file, Buffer.from(content[0].data, 'base64'));
    return console.log(JSON.stringify({ result: file }));
  }
  let result = content[0]?.text;
  try { result = JSON.parse(result); } catch {}
  console.log(JSON.stringify({ result }));
});
socket.on('error', error => fail(error.code === 'ENOENT' ? 'Work is not running.' : error.message));
socket.on('close', () => { if (!greeted && !process.exitCode) fail('Work closed the connection.'); });
