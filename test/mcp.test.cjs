'use strict';

const assert = require('node:assert/strict');
const { before, test } = require('node:test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { startMcpPipe, NOT_IN_WORK, COMPUTER_NOT_IN_WORK } = require('../work/electron/mcp.cjs');

const root = require('../scripts/test-runtime.cjs').newRuntimeFixture('mcp-tests-');
const token = randomBytes(32).toString('hex');
let executable;
before(() => {
  fs.mkdirSync(root, { recursive: true });
  executable = path.join(fs.mkdtempSync(path.join(root, 'build-')), 'work-mcp.exe');
  require('../scripts/compile-mcp.cjs')(executable);
});

const credentials = new Map();
function fixture(credential = token) {
  const directory = fs.mkdtempSync(path.join(root, 'work-'));
  credentials.set(directory, credential);
  return directory;
}

function relay(dir, calls, extra = {}, args = [], limit = 10000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: dir, env: { ...process.env, WORK_USER_DATA: dir, WORKSPACE_WINDOW_ID: '', WORKSPACE_BROWSER_TOKEN: credentials.get(dir), ...extra }, windowsHide: true,
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP relay timed out')); }, limit);
    const chunks = [], errors = [];
    child.stdout.on('data', data => chunks.push(data));
    child.stderr.on('data', data => errors.push(data));
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      try {
        assert.equal(code, 0, Buffer.concat(errors).toString());
        resolve(new Map(Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/).map(line => {
          const msg = JSON.parse(line);
          return [msg.id, msg];
        })));
      } catch (error) { reject(error); }
    });
    child.stdin.end(calls.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n').join(''));
  });
}

const calls = [['initialize', { protocolVersion: '2025-06-18' }], ['tools/list'],
  ['tools/call', { name: 'browser_inspect' }], ['ping']];

test('helper authenticates, sends ancestor PIDs, and drains replies larger than 1 MB', async () => {
  const dir = fixture(), large = 'a'.repeat(1500000);
  const pipe = startMcpPipe({ token, fixture: dir,
    resolveWindow: (window, pids) => pids[0] === process.pid && window === '42' ? 42 : null,
    call: async (id, command) => {
      assert.equal(id, 42);
      await new Promise(resolve => setTimeout(resolve, 30));
      return { result: command.action === 'screenshot' ? { url: 'http://127.0.0.1/', png: large } : '浏览器' };
    }
  });
  try {
    await pipe.ready;
    const replies = await relay(dir, [...calls, ['tools/call', { name: 'browser_screenshot' }]], { WORKSPACE_WINDOW_ID: '42' });
    assert.match(replies.get(0).result.instructions, /never open the panel/);
    assert.ok(replies.get(1).result.tools.some(t => t.name === 'browser_open_panel'));
    assert.ok(replies.get(1).result.tools.some(t => t.name === 'work_panel'));
    assert.ok(replies.get(1).result.tools.some(t => t.name === 'work_tasks'));
    assert.equal(replies.get(2).result.content[0].text, '浏览器');
    assert.deepEqual(replies.get(3).result, {});
    assert.equal(replies.get(4).result.content[0].data, large);
    assert.match(replies.get(4).result.content[1].text, /written by the website/);
  } finally { pipe.close(); }
});

// A slow reader's pipe fills: 80 KB went missing about once in a hundred replies (3.3.7).
test('no part of a large reply is lost when the agent reads slowly', async () => {
  const dir = fixture();
  const large = Array.from({ length: 150000 }, (_, i) => String(i).padStart(9, '0') + ',').join('');
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: () => 42, call: async () => ({ result: { url: 'http://127.0.0.1/', png: large } }) });
  const stall = setInterval(() => { const end = Date.now() + Math.random() * 40; while (Date.now() < end); }, 5);
  try {
    await pipe.ready;
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 10; i++) {
        const data = (await relay(dir, [['tools/call', { name: 'browser_screenshot' }]], { WORKSPACE_WINDOW_ID: '42' }, [], 60000)).get(0).result.content[0].data;
        assert.equal(data.length, large.length);
        assert.ok(data === large, 'In order');
      }
    }));
  } finally { clearInterval(stall); pipe.close(); }
});

test('a valid token without a matching Work terminal cannot use browser tools', async () => {
  const dir = fixture();
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: () => null, call: () => assert.fail('no window') });
  try {
    await pipe.ready;
    const replies = await relay(dir, calls);
    assert.equal(replies.get(2).result.isError, true);
    assert.equal(replies.get(2).result.content[0].text, NOT_IN_WORK);
  } finally { pipe.close(); }
});

function connector(dir, args, credential = token) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'work', 'scripts', 'browser-connector.cjs'), ...args], {
      cwd: dir, env: { ...process.env, WORK_USER_DATA: dir, WORKSPACE_BROWSER_TOKEN: credential, WORKSPACE_WINDOW_ID: '42' }, windowsHide: true,
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error('connector timed out')); }, 10000);
    let out = '';
    child.stdout.on('data', data => { out += data; });
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); resolve({ code, reply: JSON.parse(out) }); });
  });
}

test('the terminal connector uses the same pipe: results, screenshots, errors and a bad token', async () => {
  const dir = fixture(), png = Buffer.from('not really a png').toString('base64');
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: window => window === '42' ? 42 : null,
    call: async (id, command) => {
      if (command.action === 'navigate') return { error: 'Use an http or https address.' };
      if (command.action === 'screenshot') return { result: { url: 'http://127.0.0.1/', png } };
      return { result: { action: command.action, text: command.text, pages: command.pages } };
    } });
  try {
    await pipe.ready;
    assert.deepEqual(await connector(dir, ['click', 'text=下一页']), { code: 0, reply: { result: { action: 'click', text: '下一页' } } });
    assert.deepEqual(await connector(dir, ['scroll', 'down', '2']), { code: 0, reply: { result: { action: 'scroll', pages: 2 } } });
    assert.deepEqual(await connector(dir, ['open-panel']), { code: 0, reply: { result: { action: 'open-panel' } } });
    assert.deepEqual(await connector(dir, ['navigate', 'ftp://x']), { code: 1, reply: { error: 'Use an http or https address.' } });
    const shot = await connector(dir, ['screenshot', 'shot.png']);
    assert.equal(shot.code, 0);
    assert.equal(fs.readFileSync(shot.reply.result).toString('base64'), png);
    const refused = await connector(dir, ['inspect'], randomBytes(32).toString('hex'));
    assert.equal(refused.code, 1);
    assert.ok(refused.reply.error);
  } finally { pipe.close(); }
});

test('the terminal connector says when Work is not running', async () => {
  const { code, reply } = await connector(fixture(), ['inspect']);
  assert.deepEqual({ code, reply }, { code: 1, reply: { error: 'Work is not running.' } });
});

function assertFallback(replies) {
  assert.match(replies.get(0).result.instructions, /Work isn't running/);
  assert.deepEqual(replies.get(1).result.tools, []);
  assert.equal(replies.get(2).result.isError, true);
  assert.equal(replies.get(2).result.content[0].text, NOT_IN_WORK);
  assert.deepEqual(replies.get(3).result, {});
}

test('helper provides fallback MCP replies after a bad token', async () => {
  const dir = fixture(randomBytes(32).toString('hex'));
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: () => assert.fail('bad token'), call: () => assert.fail('bad token') });
  try {
    await pipe.ready;
    assertFallback(await relay(dir, calls));
  } finally { pipe.close(); }
});

test('helper provides fallback MCP replies when there is no server', async () => {
  assertFallback(await relay(fixture(), calls));
});

test('with --computer the relay serves work-computer on the same pipe and names its agent', async () => {
  const dir = fixture(), seen = [];
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: window => window === '42' ? 42 : null,
    call: async (id, command, identity) => {
      seen.push({ id, command, tools: identity.tools, agent: identity.agent });
      return { result: command.action === 'screenshot' ? { png: 'iVBORw0KGgo=', caption: 'Display 1: a picture.' } : { apps: [] } };
    } });
  try {
    await pipe.ready;
    const replies = await relay(dir, [['initialize', { protocolVersion: '2025-06-18' }], ['tools/list'],
      ['tools/call', { name: 'list_windows' }], ['tools/call', { name: 'screenshot', arguments: { display: 1 } }],
      ['tools/call', { name: 'browser_inspect' }],
      ['tools/call', { name: 'act', arguments: { window: 7, ref: 3, action: 'toggle' } }],
      ['tools/call', { name: 'double_click', arguments: { coordinate: [10, 20], modifiers: 'shift' } }],
      ['tools/call', { name: 'key', arguments: { text: 'ctrl+s', duration: 1 } }]], { WORKSPACE_WINDOW_ID: '42' }, ['--computer']);
    assert.equal(replies.get(0).result.serverInfo.name, 'work-computer');
    assert.match(replies.get(0).result.instructions, /level "look" to see them, "use" to act, click and type/);
    assert.deepEqual(replies.get(1).result.tools.map(t => t.name), ['list_windows', 'request_access', 'screenshot', 'zoom', 'inspect', 'act',
      'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'left_click_drag', 'mouse_move', 'scroll', 'type', 'key', 'wait', 'cursor_position']);
    assert.deepEqual(JSON.parse(replies.get(2).result.content[0].text), { apps: [] });
    assert.deepEqual(replies.get(3).result.content, [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { type: 'text', text: 'Display 1: a picture.' }]);
    assert.equal(replies.get(4).result.isError, true, 'No browser tools on the computer server');
    assert.deepEqual(seen.map(s => [s.id, s.command.family, s.command.action, s.tools]), [[42, 'computer', 'list-windows', 'computer'],
      [42, 'computer', 'screenshot', 'computer'], [42, 'computer', 'act', 'computer'], [42, 'computer', 'pointer', 'computer'], [42, 'computer', 'keys', 'computer']]);
    assert.equal(seen[1].command.display, 1);
    assert.deepEqual([seen[2].command.window, seen[2].command.ref, seen[2].command.operation], [7, 3, 'toggle']);
    assert.deepEqual([seen[3].command.tool, seen[3].command.coordinate, seen[3].command.modifiers], ['double_click', [10, 20], 'shift']);
    assert.deepEqual([seen[4].command.tool, seen[4].command.text, seen[4].command.duration], ['key', 'ctrl+s', 1]);
    assert.equal(seen[0].agent.toLowerCase(), path.basename(process.execPath).toLowerCase(), 'The agent is the program that started the relay');
  } finally { pipe.close(); }
});

test('the browser relay still says nothing about tools, and old hellos stay valid', async () => {
  const dir = fixture(), seen = [];
  const pipe = startMcpPipe({ token, fixture: dir, resolveWindow: window => window === '42' ? 42 : null,
    call: async (_id, command, identity) => { seen.push([command.family, identity.tools]); return { result: 'ok' }; } });
  try {
    await pipe.ready;
    const replies = await relay(dir, calls, { WORKSPACE_WINDOW_ID: '42' });
    assert.equal(replies.get(0).result.serverInfo.name, 'work-browser');
    assert.deepEqual(seen, [[undefined, undefined]]);
  } finally { pipe.close(); }
});

// Claude Code in the Claude app: no Work token, so only work_session (agent-sessions.cjs).
test('without a token the relay gets work_session alone, and nothing from a Work that offers none', async () => {
  const dir = fixture(''), seen = [];
  const wrong = () => assert.fail('A window call from outside Work');
  const asked = [['initialize', { protocolVersion: '2025-06-18' }], ['tools/list'], ['tools/call', { name: 'browser_inspect' }],
    ['tools/call', { name: 'work_terminal', arguments: { action: 'run', command: 'dir' } }],
    ['tools/call', { name: 'work_session', arguments: { action: 'start', folder: 'E:\\x', message: '你好' } }]];
  let pipe = startMcpPipe({ fixture: dir, resolveWindow: wrong, call: wrong, callOutside: async command => { seen.push(command); return { result: { session: 's' } }; } });
  try {
    await pipe.ready;
    const replies = await relay(dir, asked);
    assert.deepEqual(replies.get(1).result.tools.map(t => t.name), ['work_session']);
    assert.equal(replies.get(2).result.content[0].text, NOT_IN_WORK);
    assert.equal(replies.get(3).result.isError, true);
    assert.deepEqual(JSON.parse(replies.get(4).result.content[0].text), { session: 's' });
    assert.deepEqual(seen.map(c => [c.action, c.op, c.message]), [['session', 'start', '你好']]);
  } finally { pipe.close(); }
  const bare = fixture('');
  pipe = startMcpPipe({ fixture: bare, resolveWindow: wrong, call: wrong });
  try {
    await pipe.ready;
    assertFallback(await relay(bare, calls));
  } finally { pipe.close(); }
});

test('with --computer and no Work, the fallback is named work-computer', async () => {
  const replies = await relay(fixture(), calls, {}, ['--computer']);
  assert.equal(replies.get(0).result.serverInfo.name, 'work-computer');
  assert.deepEqual(replies.get(1).result.tools, []);
  assert.equal(replies.get(2).result.content[0].text, COMPUTER_NOT_IN_WORK);
});
