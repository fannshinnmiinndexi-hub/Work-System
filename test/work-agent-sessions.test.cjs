'use strict';

// work_session (work/electron/agent-sessions.cjs; her ask, 2026-12-20): Claude Code outside Work (the Claude
// app) starts a Work Chat conversation, goes on in it and reads its replies, once she turned it on. Work from
// source on throwaway data, the real work-mcp.exe with no Work token, Claude Code a fake.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(why);
}

// One MCP session that stays open, as Claude Code's does.
function client(executable, env) {
  const child = spawn(executable, [], { env, windowsHide: true });
  const waiting = new Map();
  let buffer = '', next = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    buffer += data;
    for (let n; (n = buffer.indexOf('\n')) !== -1; buffer = buffer.slice(n + 1)) {
      const line = buffer.slice(0, n).trim();
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg.result || msg);
      waiting.delete(msg.id);
    }
  });
  const ask = (method, params) => new Promise((resolve, reject) => {
    const id = next++, timer = setTimeout(() => reject(new Error('No answer to ' + method)), 60000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const tool = async (args, name = 'work_session') => {
    const r = await ask('tools/call', { name, arguments: args });
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };
  return { ask, tool, close: () => child.kill() };
}

test('work_session: an agent outside Work starts a conversation, goes on in it and reads it', { timeout: 240000 }, async () => {
  const fixture = newRuntimeFixture('suite-agent-sessions-');
  const dir = (name) => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const open = dir('open-folder'), other = dir('other-folder'), home = dir('home'), data = dir('data'), bin = dir('bin');
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');
  fakeClaude(bin);
  const executable = path.join(dir('mcp'), 'work-mcp.exe');
  require('../scripts/compile-mcp.cjs')(executable);

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog };
  for (const key of ['CLAUDE_CONFIG_DIR', 'WORKSPACE_BROWSER_TOKEN', 'WORKSPACE_WINDOW_ID']) delete env[key];
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = bin + path.delimiter + process.env[pathKey];
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: open, args: [root, '--mode=work', '--chat', '--workspace=' + open], env });
  app.process().stderr.on('data', (c) => logs.push(c.toString().trim()));
  let agent;
  try {
    const pc = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => pc.evaluate(() => !!window.__app?.chat && window.__app.chatOn), 'Work Chat did not load.');
    agent = client(executable, env);

    // Outside Work: this tool alone, and off until she turns it on; a page can't turn it on through its saved state.
    await agent.ask('initialize', { protocolVersion: '2025-06-18' });
    assert.deepEqual((await agent.ask('tools/list')).tools.map((t) => t.name), ['work_session']);
    assert.match((await agent.tool({}, 'browser_inspect')).error, /not running in a Work terminal/);
    assert.match((await agent.tool({ action: 'options' })).error, /is off\. Ask the user/);
    await pc.evaluate(() => window.cw.app.setState({ agentSessionsOutside: true }));
    assert.match((await agent.tool({ action: 'start', folder: other, message: 'Hi' })).error, /is off/);

    // The switch in Agent tools.
    await pc.evaluate(() => { window.__app.browser.agentTools(); });
    const toggle = pc.getByRole('switch', { name: 'Sessions from outside Work' });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    await until(async () => (await toggle.getAttribute('aria-checked')) === 'true', 'The switch did not turn on.');
    await pc.keyboard.press('Escape');

    const options = await agent.tool({ action: 'options' });
    assert.ok(options.modes.includes('full'));
    assert.ok(options.folders.some((f) => f.toLowerCase() === open.toLowerCase()));

    // What it can't do.
    const refused = async (args, why) => assert.match((await agent.tool(args)).error || '', why);
    await refused({ action: 'start', folder: other, message: 'Hi', permissions: 'bypass' }, /ask, acceptEdits or auto/);
    await refused({ action: 'start', folder: other, message: 'Hi', mode: 'nope' }, /No mode "nope"/);
    await refused({ action: 'start', folder: 'other-folder', message: 'Hi' }, /whole path/);
    await refused({ action: 'start', folder: other, message: '!dir' }, /can't start with/);
    await refused({ action: 'send', session: randomUUID(), message: 'Hi' }, /Not a session started with work_session/);
    assert.equal(fs.readFileSync(fakeLog, 'utf8').includes('--session-id'), false, 'A refused start ran Claude Code.');

    // Start in a folder that isn't open, and wait for the reply.
    const begun = await agent.tool({ action: 'start', folder: other, mode: 'full', message: 'Started by voice', wait: 60 });
    assert.equal(begun.state, 'ready', JSON.stringify(begun));
    assert.equal(begun.reply, 'Fake reply to: Started by voice');
    const run = JSON.parse(fs.readFileSync(fakeLog, 'utf8').trim().split('\n').find((l) => l.includes(begun.session)));
    assert.equal(run.cwd.toLowerCase(), other.toLowerCase());
    assert.equal(run.args[run.args.indexOf('--permission-mode') + 1], 'manual');

    // She sees it: in the sidebar of the window she has open, under its folder.
    await until(() => pc.evaluate(() => { window.__app.chat.refreshList(); return document.querySelector('.chat-side')?.textContent.includes('Started by voice'); }),
      'The session is not in the sidebar she has open.', 30000);

    // It goes on in the same conversation: a slow turn, a message queued meanwhile, then both replies.
    const slow = await agent.tool({ action: 'send', session: begun.session, message: 'Slow one' });
    assert.equal(slow.state, 'working');
    assert.equal((await agent.tool({ action: 'read', session: begun.session })).state, 'working');
    const queued = await agent.tool({ action: 'send', session: begun.session, message: 'And then this', wait: 60 });
    assert.equal(queued.reply, 'Fake reply to: And then this');
    assert.equal(queued.state, 'ready');
    const starts = fs.readFileSync(fakeLog, 'utf8').split('\n').filter((l) => l.includes(begun.session));
    assert.equal(starts.length, 1, 'It went on in the same Claude Code.');

    // A new agent session finds it again; hers stay out of reach.
    agent.close();
    agent = client(executable, env);
    assert.deepEqual((await agent.tool({ action: 'list' })).sessions.map((s) => s.session), [begun.session]);
    const hers = await pc.evaluate(() => window.__app.chat.startTask({ message: 'Her own words', permission: 'ask' }));
    await refused({ action: 'read', session: hers }, /Not a session started with work_session/);

    // Shown on request, on that conversation.
    assert.equal((await agent.tool({ action: 'show', session: begun.session })).shown, true);
    await until(async () => {
      for (const p of app.windows().filter((w) => w.url().includes('work/dist-renderer/'))) if (await p.evaluate((id) => window.__app?.chat?.current?.id === id, begun.session).catch(() => false)) return true;
      return false;
    }, 'It was not shown.');

    // Off again: nothing more, at once.
    await pc.evaluate(() => window.cw.sessions.setOutside(false));
    await refused({ action: 'send', session: begun.session, message: 'Still there?' }, /is off/);
  } catch (error) {
    console.error(logs.filter(Boolean).slice(-15).join('\n'));
    throw error;
  } finally {
    agent?.close();
    await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    await app.close().catch(() => {});
  }
});
