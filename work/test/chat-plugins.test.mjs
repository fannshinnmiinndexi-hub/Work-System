// Chat's Plugins and Connectors cards (chat-plugins.cjs), on a throwaway home folder, never the real
// ~/.claude or ~/.claude.json. Claude Code's own command line isn't run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createChatPlugins } = require('../electron/chat-plugins.cjs');

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-plugins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (rel, data) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data));
    return f;
  };
  return { dir, put };
}

test('the marketplaces\' plugins come from their files, the installed ones marked, per profile', (t) => {
  const { dir, put } = home(t);
  const mk = path.join(dir, '.claude', 'plugins', 'marketplaces', 'shop');
  put('.claude/plugins/known_marketplaces.json', { shop: { installLocation: mk }, gone: { installLocation: path.join(dir, 'nowhere') } });
  put('.claude/plugins/marketplaces/shop/.claude-plugin/marketplace.json', { name: 'shop', plugins: [
    { name: 'writer', displayName: 'Writer', description: 'Drafts things', category: 'writing' },
    { name: 'checker', description: 'Checks things' }, { description: 'no name' }] });
  put('.claude/plugins/installed_plugins.json', { plugins: { 'writer@shop': [{ installPath: 'x' }] } });
  const p = createChatPlugins({ home: dir, claude: null });
  assert.deepEqual(p.available('').map((x) => [x.id, x.installed, x.title]), [['checker@shop', false, ''], ['writer@shop', true, 'Writer']]);
  assert.deepEqual(p.available('claudee'), [], 'claudee has its own (none here)');
});

test('MCP servers: this folder\'s, its .mcp.json and hers, each on or off in this folder', (t) => {
  const { dir, put } = home(t);
  const cwd = path.join(dir, 'proj');
  put('proj/.mcp.json', { mcpServers: { shared: { command: 'node' }, mine: { command: 'dup' } } });
  const cfg = put('.claude.json', { other: 1, mcpServers: { mine: { type: 'stdio', command: 'C:\\bin\\tool.exe' }, web: { type: 'http', url: 'https://example.com/mcp' } },
    projects: { [cwd.replace(/\\/g, '/')]: { mcpServers: { here: { command: 'x' } }, disabledMcpServers: ['web'], keep: true } } });
  const p = createChatPlugins({ home: dir, claude: null });
  assert.deepEqual(p.servers('', cwd).map((s) => [s.name, s.scope, s.detail, s.enabled]),
    [['here', 'local', 'x', true], ['shared', 'project', 'node', true], ['mine', 'project', 'dup', true], ['web', 'user', 'example.com', false]]);
  p.setServer('', cwd, 'web', true);
  p.setServer('', cwd, 'here', false);
  const after = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.deepEqual(after.projects[cwd.replace(/\\/g, '/')].disabledMcpServers, ['here']);
  assert.equal(after.other, 1, 'the rest is kept');
  assert.equal(after.projects[cwd.replace(/\\/g, '/')].keep, true);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp.')), [], 'no temporary file left');
  // A folder Claude Code hasn't met yet gets an entry, with forward slashes as Claude Code writes them.
  const fresh = path.join(dir, 'fresh');
  p.setServer('', fresh, 'mine', false);
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')).projects[fresh.replace(/\\/g, '/')].disabledMcpServers, ['mine']);
  // claudee keeps its .claude.json in its own folder; the folder's .mcp.json is the same for both.
  put('.claudee/.claude.json', { mcpServers: { ee: { command: 'y' } } });
  assert.deepEqual(p.servers('claudee', cwd).map((s) => s.name), ['shared', 'mine', 'ee']);
});

test('nothing changes from a preview that isn\'t connected, and only real IDs and names pass', async (t) => {
  const { dir, put } = home(t);
  put('.claude.json', { mcpServers: {} });
  const locked = createChatPlugins({ home: dir, claude: null, readOnly: true });
  assert.deepEqual(await locked.installed(''), []);
  await assert.rejects(locked.plugin('', 'enable', 'a@b'), /isn’t connected/);
  assert.throws(() => locked.setServer('', dir, 'x', false), /isn’t connected/);
  const p = createChatPlugins({ home: dir, claude: null });
  await assert.rejects(p.plugin('', 'enable', '--all'), /Not a plugin ID/);
  await assert.rejects(p.plugin('', 'rm', 'a@b'), /Unknown plugin action/);
  await assert.rejects(p.plugin('', 'enable', 'a@b'), /Claude Code isn’t installed/);
  assert.throws(() => p.setServer('', dir, '../x', false), /Not a server name/);
});
