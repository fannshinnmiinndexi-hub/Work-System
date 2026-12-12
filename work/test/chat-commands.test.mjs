// Chat's "/" list: matching, which commands open a Claude Code screen, and the main process's reader
// of skills, commands and plugins, on a throwaway home folder (never the real ~/.claude).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CLAUDE_COMMANDS, CHAT_COMMANDS, matchCommands, opensScreen, shortDesc, slashOf } from '../src/chat/commands.js';

const require = createRequire(import.meta.url);
const { createChatSessions, frontmatter } = require('../electron/chat-sessions.cjs');

test('the list matches names first, then a word in a name or an alias, then descriptions', () => {
  const all = [...CHAT_COMMANDS, ...CLAUDE_COMMANDS];
  const names = (q) => matchCommands(all, q).map((c) => c.name);
  assert.deepEqual(names('co').slice(0, 5), ['context', 'code-review', 'color', 'compact', 'config']);
  assert.deepEqual(names('rev').slice(0, 2), ['code-review', 'security-review'], 'a word inside the name');
  assert.ok(names('cost').includes('usage'), 'an alias');
  assert.ok(names('plan').indexOf('plan') === 0);
  assert.ok(names('summar').includes('compact'), 'three letters or more also search the descriptions');
  assert.equal(names('').length, all.length);
  assert.deepEqual(names('zzz'), []);
  const own = new Set(CHAT_COMMANDS.map((c) => c.name));
  assert.ok(!CLAUDE_COMMANDS.some((c) => own.has(c.name)), 'Chat’s own aren’t listed twice');
});

test('a Claude Code screen shows the terminal: always, or only without arguments', () => {
  assert.equal(opensScreen('/mcp'), true);
  assert.equal(opensScreen('/mcp reconnect github'), false);
  assert.equal(opensScreen('/hooks'), true);
  assert.equal(opensScreen('/model'), true);
  assert.equal(opensScreen('/model haiku'), false);
  assert.equal(opensScreen('/cost'), true, 'an alias of /usage');
  assert.equal(opensScreen('/compact keep the plan'), false);
  assert.equal(opensScreen('/my-skill'), false);
  assert.equal(opensScreen('hello /mcp'), false);
  assert.deepEqual(slashOf(' /Loop 5m /recap\n'), { name: 'loop', args: '5m /recap' });
  assert.equal(slashOf('not a command'), null);
});

test('long descriptions show their first sentence, cut at a word', () => {
  assert.equal(shortDesc('Reference for the API. Read it first, always.'), 'Reference for the API.');
  const cut = shortDesc('word '.repeat(60), 40);
  assert.ok(cut.length <= 40 && cut.endsWith('…') && !cut.includes('wor…'));
});

test('skills, commands and plugins come from the folder’s .claude, ~/.claude and enabled plugins', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cmds-'));
  const cwd = path.join(home, 'project');
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  try {
    put(path.join(home, '.claude', 'skills', 'diary', 'SKILL.md'), '---\nname: Other Name\ndescription: >\n  Write the day\'s diary\n  from the notes.\n---\nBody');
    put(path.join(home, '.claude', 'skills', 'hidden', 'SKILL.md'), '---\nname: hidden\nuser-invocable: false\ndescription: x\n---\n');
    put(path.join(home, '.claude', 'skills', 'nofile', 'README.md'), 'no SKILL.md here');
    put(path.join(home, '.claude', 'commands', 'git', 'commit.md'), '# Commit the staged changes\n\nDo it.');
    put(path.join(home, '.claude', 'commands', 'note.md'), '---\ndescription: "Take a note"\nargument-hint: <text>\n---\nWrite $ARGUMENTS');
    put(path.join(cwd, '.claude', 'commands', 'note.md'), '---\ndescription: The folder’s own note\n---\n');
    const plug = (name) => path.join(home, '.claude', 'plugins', 'cache', name);
    put(path.join(plug('on'), 'commands', 'go.md'), '---\ndescription: Go\n---\n');
    put(path.join(plug('on'), 'skills', 'look', 'SKILL.md'), '---\ndescription: Look around\n---\n');
    put(path.join(plug('off'), 'commands', 'stop.md'), '---\ndescription: Stop\n---\n');
    put(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'on@market': [{ scope: 'user', installPath: plug('on') }], 'off@market': [{ scope: 'user', installPath: plug('off') }], 'bad@market': [{ installPath: 'relative/path' }] } }));
    put(path.join(home, '.claude', 'settings.json'), '﻿' + JSON.stringify({ enabledPlugins: { 'on@market': true, 'off@market': false } }));
    const list = createChatSessions({ home }).commands(cwd);
    assert.deepEqual(list.map((c) => [c.source, c.name, c.desc, c.hint]), [
      ['project', 'note', 'The folder’s own note', ''],
      ['user', 'diary', 'Write the day\'s diary from the notes.', ''],
      ['user', 'git:commit', 'Commit the staged changes', ''],
      ['plugin', 'on:look', 'Look around', ''],
      ['plugin', 'on:go', 'Go', ''],
    ]);
    assert.deepEqual(createChatSessions({ home: path.join(home, 'nowhere') }).commands(cwd).map((c) => c.name), ['note'], 'no ~/.claude: just the folder’s');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  assert.deepEqual(frontmatter('---\nname: x\n---\nrest').meta, { name: 'x' });
  assert.deepEqual(frontmatter('no front matter').meta, {});
});

test('slash commands in blue: known names anywhere, at the start or after a space', async () => {
  const { slashPieces } = await import('../src/chat/commands.js');
  const known = new Set(['effort', 'summarize', 'fast']);
  assert.deepEqual(slashPieces('/effort high', known), [[true, '/effort'], [false, ' high']]);
  assert.deepEqual(slashPieces('Wrap up today. /summarize.', known), [[false, 'Wrap up today. '], [true, '/summarize'], [false, '.']]);
  assert.deepEqual(slashPieces('a/fast and /path/to/x and /nope', known), [[false, 'a/fast and /path/to/x and /nope']]);
  assert.deepEqual(slashPieces('line\n/fast on', known), [[false, 'line\n'], [true, '/fast'], [false, ' on']]);
});

test('what a mode turns off leaves the "/" list: its skills set off, and plugins it leaves off', async () => {
  const { commandsOff } = await import('../src/chat/commands.js');
  const catalog = { plugins: [{ id: 'equity-research@cffs' }, { id: 'context-meter@fangxin-mods' }] };
  const off = commandsOff({ skills: { batch: 'off', summarize: 'on', 'Call-Agents': 'off' }, plugins: ['context-meter@fangxin-mods'] }, catalog);
  assert.equal(off.has('batch'), true);
  assert.equal(off.has('call-agents'), true);
  assert.equal(off.has('summarize'), false);
  assert.equal(off.has('equity-research:earnings'), true, 'its plugin is off');
  assert.equal(off.has('context-meter:x'), false);
  assert.equal(off.has('model'), false);
});

test('a skill, command or plugin newer than the ticks is off in a mode, on in a full session', async () => {
  const { commandsOff } = await import('../src/chat/commands.js');
  const catalog = { plugins: [{ id: 'known@x' }, { id: 'other@x' }] };
  const lite = { preset: 'lite', skills: { summarize: 'on', diary: 'user', dream: 'off' }, plugins: ['known@x'] };
  const off = commandsOff(lite, catalog, { id: 'lite', skills: lite.skills });
  const has = (o, list) => list.map(([name, source]) => o.has(name, source));
  assert.deepEqual(has(off, [['summarize', 'user'], ['diary', 'user'], ['dream', 'user']]), [false, false, true]);
  assert.deepEqual(has(off, [['claude-duet', 'user'], ['git:commit', 'user'], ['here', 'project']]), [true, true, true], 'not in the ticks: new');
  assert.deepEqual(has(off, [['known:go', 'plugin'], ['other:go', 'plugin'], ['fresh:go', 'plugin']]), [false, true, true]);
  assert.equal(off.has('compact', 'claude'), false, 'Claude Code’s own commands stay');
  const full = { id: 'full', skills: { summarize: 'on' } };
  const all = commandsOff({ preset: 'full', skills: { summarize: 'on' }, plugins: ['known@x'] }, catalog, full);
  assert.deepEqual(has(all, [['claude-duet', 'user'], ['fresh:go', 'plugin'], ['other:go', 'plugin']]), [false, false, true]);
  const changed = commandsOff({ preset: 'full', skills: { summarize: 'off' }, plugins: [] }, catalog, full);
  assert.equal(changed.has('claude-duet', 'user'), true, 'Full’s ticks changed: her own choice, nothing new added');
});
