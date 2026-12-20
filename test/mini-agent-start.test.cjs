'use strict';
// `work-mcp.exe --minibrowser` starts MiniBrowser when an agent first needs it, starts it again after it
// closed, and leaves nothing running once the agent is done. The staged app, with disposable data only.
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { copyTestRuntime, newRuntimeFixture, newTestProfile } = require('../scripts/test-runtime.cjs');

const app = copyTestRuntime();
const program = path.join(app, 'Mini Browser.exe');
const workData = path.join(newRuntimeFixture('mini-start-'), 'work-data');
fs.mkdirSync(workData);
fs.writeFileSync(path.join(workData, 'state.json'), JSON.stringify({ agentMiniBrowser: true }));

// This test's own MiniBrowser: the main process has no --type.
const running = () => execFileSync('powershell.exe', ['-NoProfile', '-Command',
  `Get-CimInstance Win32_Process -Filter "Name='Mini Browser.exe'" | Where-Object { $_.ExecutablePath -eq '${program}' -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.ProcessId }`],
{ encoding: 'utf8', windowsHide: true }).trim().split(/\s+/).filter(Boolean).map(Number);
async function until(check, message, ms = 20000) {
  for (const end = Date.now() + ms; !check(); await delay(300)) if (Date.now() > end) throw new Error(message);
}
after(() => { for (const pid of running()) process.kill(pid); });

test('an agent starts MiniBrowser, again after it closed, and it goes when the agent does', async () => {
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>${req.url}</title>`); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: newTestProfile(program), WORK_USER_DATA: workData, ELECTRON_RUN_AS_NODE: '1' }; // as the Claude app may set it
  delete env.WORKSPACE_BROWSER_TOKEN;
  assert.deepEqual(running(), []);
  const relay = spawn(path.join(app, 'work-mcp.exe'), ['--minibrowser'], { windowsHide: true, env });
  const answers = [];
  let buffer = '', id = 0;
  relay.stdout.setEncoding('utf8').on('data', data => { const lines = (buffer + data).split('\n'); buffer = lines.pop(); answers.push(...lines.map(line => JSON.parse(line))); });
  const use = async (name, args = {}) => {
    const n = ++id;
    relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    await until(() => answers.some(a => a.id === n), name + ': no answer', 60000);
    const { content, isError } = answers.find(a => a.id === n).result;
    return isError ? { error: content[0].text } : JSON.parse(content[0].text);
  };
  try {
    let r = await use('browser_navigate', { url: url + '/one' });
    assert.equal(r.title, '/one', JSON.stringify(r));
    const [first] = running();
    assert.ok(first);
    process.kill(first);
    await until(() => !running().includes(first), 'It did not end.');
    r = await use('browser_navigate', { url: url + '/two' });
    assert.equal(r.title, '/two', JSON.stringify(r));
    assert.equal(running().length, 1);
    assert.deepEqual((await use('browser_tabs', { action: 'close', index: 0 })).tabs, []);
    const closed = new Promise(resolve => relay.once('close', resolve));
    relay.stdin.end();
    await closed;
    await until(() => !running().length, 'MiniBrowser stayed, with no window and no agent.');
  } finally { relay.kill(); server.close(); }
});
