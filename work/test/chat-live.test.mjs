// Chat connected to Claude Code: newer transcript lines, shell colours, and the main process's
// reader (chat-sessions.cjs) on a throwaway home folder, never the real ~/.claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseTranscript } from '../src/chat/transcript.js';
import { shellTokens } from '../src/chat/shell.js';

const require = createRequire(import.meta.url);
const { createChatSessions, folderKey } = require('../electron/chat-sessions.cjs');

const line = (o) => JSON.stringify(o);
const ID = '0b869091-9e23-4ede-85c4-313d3ad810fb';

test('newer transcripts: commands as system lines, the model and effort they set, the name, /context, turn ends', () => {
  const t = parseTranscript([
    line({ type: 'user', uuid: 'u1', timestamp: '2026-12-02T08:00:00.000Z', cwd: 'E:\\MDFX03', message: { role: 'user', content: 'Hello' } }),
    line({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-02T08:00:05.000Z', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Hi.' }], usage: { input_tokens: 10, output_tokens: 5 } } }),
    line({ type: 'system', subtype: 'turn_duration', durationMs: 5000, timestamp: '2026-12-02T08:00:06.000Z' }),
    line({ type: 'system', subtype: 'local_command', uuid: 's1', timestamp: '2026-12-02T08:01:00.000Z', content: '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>haiku</command-args>' }),
    line({ type: 'system', subtype: 'local_command', uuid: 's2', timestamp: '2026-12-02T08:01:00.100Z', content: '<local-command-stdout>Set model to `Haiku 5.5` and saved as your default for new sessions</local-command-stdout>' }),
    line({ type: 'system', subtype: 'local_command', uuid: 's3', timestamp: '2026-12-02T08:02:00.000Z', content: '<command-name>/effort</command-name>\n<command-message>effort</command-message>\n<command-args>xhigh</command-args>' }),
    line({ type: 'system', subtype: 'local_command', uuid: 's4', timestamp: '2026-12-02T08:02:00.100Z', content: '<local-command-stdout>Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning</local-command-stdout>' }),
    line({ type: 'user', isMeta: true, timestamp: '2026-12-02T08:03:00.000Z', message: { role: 'user', content: '## Context Usage\n\n**Tokens:** 8.9k / 1m (1%)\n\n| Category | Tokens |\n|---|---|\n| Messages | 1.5k |' } }),
    line({ type: 'agent-name', agentName: 'Computer-use work infrastructure', sessionId: ID }),
    line({ type: 'agent-name', agentName: '', sessionId: ID }),
  ].join('\n'));
  assert.deepEqual(t.entries.map((e) => [e.kind, e.text]), [['user', 'Hello'], ['agent', 'Hi.'],
    ['command', '/model haiku'], ['note', 'Set model to `Haiku 5.5` and saved as your default for new sessions'],
    ['command', '/effort xhigh'], ['note', 'Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning']]);
  assert.equal(t.meta.modelLabel, 'Haiku 5.5', 'the /model since the last reply');
  assert.equal(t.meta.effort, 'xhigh');
  assert.equal(t.title(), 'Computer-use work infrastructure', 'an empty name keeps the last one');
  assert.match(t.meta.context.text, /^## Context Usage/);
  assert.equal(t.meta.turnEnd, '2026-12-02T08:00:06.000Z');
  assert.equal(t.meta.lastUser, '2026-12-02T08:02:00.000Z');
});

test('a reply after /model shows the model it ran on', () => {
  const t = parseTranscript([
    line({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>Set model to Opus 5.5</local-command-stdout>' }),
    line({ type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }] } }),
  ].join('\n'));
  assert.equal(t.meta.modelLabel, 'Sonnet 5.5');
});

test('shell commands are coloured as the app does: commands, their arguments, operators', () => {
  const kinds = (s) => shellTokens(s).filter(([k]) => k !== 'space');
  assert.deepEqual(kinds('cd "E:/a b" && ls -la 2>/dev/null | head -40'), [
    ['cmd', 'cd'], ['arg', '"E:/a b"'], ['op', '&&'], ['cmd', 'ls'], ['arg', '-la'], ['op', '2>/dev/null'], ['op', '|'], ['cmd', 'head'], ['arg', '-40'],
  ]);
  assert.deepEqual(kinds('FOO=1 npm run x; echo $(date) # note'), [
    ['var', 'FOO=1'], ['cmd', 'npm'], ['arg', 'run'], ['arg', 'x'], ['op', ';'], ['cmd', 'echo'], ['var', '$(date)'], ['comment', '# note'],
  ]);
  assert.deepEqual(kinds('grep -E "a|b" --include=*.{js,ts} .'), [['cmd', 'grep'], ['arg', '-E'], ['arg', '"a|b"'], ['arg', '--include=*.{js,ts}'], ['arg', '.']]);
  assert.equal(shellTokens('a && b\nc').map(([, t]) => t).join(''), 'a && b\nc', 'nothing is lost');
});

test('chat-sessions reads a folder\'s conversations, whole lines only, and plan usage', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = 'E:\\MDFX03\\.infrastructure\\Work';
  assert.equal(folderKey(cwd), 'E--MDFX03--infrastructure-Work');
  const dir = path.join(home, '.claude', 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const first = line({ type: 'user', message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>' } }) + '\n'
    + line({ type: 'user', message: { role: 'user', content: 'Can we build it?' } }) + '\n';
  fs.writeFileSync(path.join(dir, ID + '.jsonl'), first + '{"type":"assis');
  const other = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  fs.writeFileSync(path.join(dir, other + '.jsonl'), line({ type: 'agent-name', agentName: 'Named one' }) + '\n' + line({ type: 'user', message: { content: 'hi' } }) + '\n');
  fs.writeFileSync(path.join(dir, 'not-a-session.jsonl'), 'x\n');
  fs.writeFileSync(path.join(dir, '11111111-2222-4333-8444-555555555555.jsonl'), ''); // never started

  const chats = createChatSessions({ home });
  const list = chats.list(cwd);
  assert.deepEqual(list.map((x) => x.id).sort(), [ID, other].sort());
  assert.equal(list.find((x) => x.id === other).name, 'Named one');
  assert.deepEqual(list.find((x) => x.id === ID).first, ['<local-command-caveat>x</local-command-caveat>', 'Can we build it?']);
  // A first message with big images runs past what's read of the file's start: listed by its text.
  const big = 'dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  fs.writeFileSync(path.join(dir, big + '.jsonl'), line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Look at "these"' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(400 * 1024) } }] } }) + '\n');
  assert.deepEqual(chats.list(cwd).find((x) => x.id === big)?.first, ['Look at "these"']);
  fs.rmSync(path.join(dir, big + '.jsonl'));

  let r = chats.read(cwd, ID, 0);
  assert.equal(r.text, first, 'the half-written line waits');
  assert.equal(r.next, Buffer.byteLength(first));
  assert.deepEqual(chats.read(cwd, ID, r.next).text, '');
  fs.appendFileSync(path.join(dir, ID + '.jsonl'), 'tant"}\n');
  r = chats.read(cwd, ID, r.next);
  assert.equal(r.text, '{"type":"assistant"}\n');
  // Another folder's session is found by its ID; a path never is.
  assert.equal(chats.read('C:\\elsewhere', other, 0).text.length > 0, true);
  assert.deepEqual(chats.read(cwd, '99999999-9999-4999-8999-999999999999', 0), { missing: true });
  assert.throws(() => chats.read(cwd, '..\\..\\secret', 0), /Not a conversation ID/);

  assert.equal(chats.usage(), null, 'no usage-meter record yet');
  const store = path.join(home, '.claude', 'plugins', 'store');
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'usage-meter_a.json'), JSON.stringify({ 'history-1': [{ t: 1, h: 5, w: 10, hr: 'x', wr: 'y', s: ID }, { t: 3, h: 1, w: 29, hr: '2026-12-02T11:00:00.000Z', wr: '2026-12-09T02:00:00.000Z', s: ID },
    // Newer, but taken in another profile's conversation (claudee's usage-meter writes here too): not this account's.
    { t: 9, h: 3, w: 26, hr: 'z', wr: 'z', s: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee' }, { t: 10, h: 7, w: 7 }] }));
  fs.writeFileSync(path.join(store, 'usage-meter_b.json'), JSON.stringify({ 'history-1': [{ t: 2, h: 50, w: 50, s: ID }] }));
  assert.deepEqual(chats.usage(), { at: 3, fiveHour: { used: 1, resetsAt: '2026-12-02T11:00:00.000Z' }, weekly: { used: 29, resetsAt: '2026-12-09T02:00:00.000Z' } });
  // Her report (2026-12-10, "the usage meter isn't refreshing"): a newer reading from a session that wrote no
  // transcript (Chat's /usage reading, one just started) is this profile's when its session-env is here.
  const quiet = 'dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  fs.writeFileSync(path.join(store, 'usage-meter_c.json'), JSON.stringify({ 'history-1': [{ t: 12, h: 40, w: 41, s: quiet }] }));
  assert.equal(chats.usage().at, 3, 'a session known nowhere: not this profile\'s');
  fs.mkdirSync(path.join(home, '.claude', 'session-env', quiet), { recursive: true });
  assert.deepEqual(chats.usage(), { at: 12, fiveHour: { used: 40, resetsAt: null }, weekly: { used: 41, resetsAt: null } });
  fs.rmSync(path.join(store, 'usage-meter_c.json'));

  // The files Chat's settings open: settings.json and her personal instructions, in this home.
  const files = { settings: path.join(home, '.claude', 'settings.json'), instructions: path.join(home, '.claude', 'CLAUDE.md') };
  assert.deepEqual(chats.settings(), { model: '', efforts: {}, permissionMode: '', files, profiles: [''] });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', modelSettings: { 'claude-opus-5-5': { effortLevel: 'high' }, x: {} }, permissions: { defaultMode: 'auto' } }));
  assert.deepEqual(chats.settings(), { model: 'opus', efforts: { 'claude-opus-5-5': 'high' }, permissionMode: 'auto', files, profiles: [''] });

  // The claudee profile: ~/.claudee, laid out as ~/.claude, read only when asked for.
  const ee = path.join(home, '.claudee');
  const eeId = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  fs.mkdirSync(path.join(ee, 'projects', folderKey(cwd)), { recursive: true });
  fs.writeFileSync(path.join(ee, 'projects', folderKey(cwd), eeId + '.jsonl'), line({ type: 'user', message: { content: 'on claudee' } }) + '\n');
  fs.writeFileSync(path.join(ee, 'settings.json'), JSON.stringify({ model: 'haiku' }));
  assert.deepEqual(chats.list(cwd, 'claudee').map((x) => x.id), [eeId]);
  assert.equal(chats.list(cwd).some((x) => x.id === eeId), false, 'not in the main profile');
  assert.equal(chats.read(cwd, eeId, 0, 'claudee').text.includes('on claudee'), true);
  assert.deepEqual(chats.read(cwd, eeId, 0), { missing: true });
  assert.equal(chats.usage('claudee'), null);
  assert.deepEqual(chats.settings('claudee'), { model: 'haiku', efforts: {}, permissionMode: '',
    files: { settings: path.join(ee, 'settings.json'), instructions: path.join(ee, 'CLAUDE.md') }, profiles: ['', 'claudee'] });
});

test('chat-sessions: a name written late in a long transcript, the lines that aren\'t her words, a replaced file', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = 'C:\work\long';
  const dir = path.join(home, '.claude', 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ID + '.jsonl');
  const lines = [
    line({ type: 'user', isMeta: true, message: { content: 'meta' } }),
    line({ type: 'user', isSidechain: true, message: { content: 'side agent' } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'result' }] } }),
    line({ type: 'summary', summary: 'An older summary' }),
    line({ type: 'user', message: { content: [{ type: 'image' }, { type: 'text', text: 'Look at this' }] } }),
    '{ not json',
    ...Array.from({ length: 2000 }, (_, i) => line({ type: 'assistant', message: { content: 'x'.repeat(400) + i } })),
    line({ type: 'agent-name', agentName: 'Renamed late' }),
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const chats = createChatSessions({ home });
  let [item] = chats.list(cwd);
  assert.ok(item.size > 256 * 1024, 'past the head that is read whole');
  assert.equal(item.name, 'Renamed late', 'found in the tail');
  assert.deepEqual(item.first, ['Look at this'], 'meta, side agents and tool results are not hers');

  fs.writeFileSync(file, line({ type: 'summary', summary: 'Only a summary' }) + '\n' + line({ type: 'user', message: { content: 'again' } }) + '\n');
  [item] = chats.list(cwd);
  assert.equal(item.name, 'Only a summary', 're-read when the file changes; a summary names it when nothing else does');
  const r = chats.read(cwd, ID, 10 * 1024 * 1024);
  assert.equal(r.text.includes('again'), true, 'read again from the start when the file got shorter');
  assert.deepEqual(chats.read(cwd, ID, -5).next, r.next);
  // Its last part only (Work Chat Android, a running conversation she isn't looking at): from a whole line.
  const lastLine = line({ type: 'user', message: { content: 'again' } }) + String.fromCharCode(10);
  assert.equal(chats.read(cwd, ID, -(Buffer.byteLength(lastLine) + 3)).text, lastLine);
  assert.equal(chats.read(cwd, ID, -10 * 1024 * 1024).text, r.text, 'more than there is: all of it');
  assert.deepEqual(chats.list(''), []);
  assert.deepEqual(chats.list('C:\nothing\here'), []);
});

test('chat-sessions through Work Remote: pieces no bigger than the limit; a line too big loses its images', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-remote-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = 'E:\Remote';
  const dir = path.join(home, '.claude', 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const small = (n) => line({ type: 'user', uuid: 'u' + n, timestamp: '2026-12-03T08:00:00.000Z', message: { role: 'user', content: 'Message ' + n + ' ' + 'x'.repeat(300) } });
  const image = line({ type: 'user', uuid: 'img', timestamp: '2026-12-03T08:01:00.000Z', message: { role: 'user', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(5000) } }, { type: 'text', text: 'See this' }] } });
  const lines = [small(1), small(2), small(3), image, small(4)];
  fs.writeFileSync(path.join(dir, ID + '.jsonl'), lines.join('\n') + '\n');
  const chats = createChatSessions({ home });
  const limit = 1000;
  let from = 0, text = '';
  for (let n = 0; n < 20; n++) {
    const r = chats.read(cwd, ID, from, '', limit);
    assert.ok(Buffer.byteLength(r.text) <= limit, 'each piece fits');
    text += r.text;
    from = r.next;
    if (from >= r.size) break;
  }
  const got = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(got.map((o) => o.uuid), ['u1', 'u2', 'u3', 'img', 'u4'], 'every line, in order');
  assert.deepEqual(got[3].message.content, [{ type: 'text', text: '[Image not shown through Work Remote]' }, { type: 'text', text: 'See this' }]);
  assert.equal(chats.read(cwd, ID, 0).text, lines.join('\n') + '\n', 'without a limit, as before');
});

// Her report, 2026-12-20: a 119 MB conversation didn't come back on the phone after the app was closed.
test('chat-sessions for the phone: a long conversation in a few pieces, all its words, only newer tool images', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-phone-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = 'E:\\Phone';
  const dir = path.join(home, '.claude', 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const ts = '2026-12-20T08:00:00.000Z';
  const image = (n) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(n) } });
  const step = (n) => [
    line({ type: 'assistant', uuid: 'a' + n, timestamp: ts, message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 't' + n, name: 'Read', input: {} }] } }),
    line({ type: 'user', uuid: 'r' + n, timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't' + n, content: [{ type: 'text', text: 'Step ' + n }, image(300000)] }] },
      toolUseResult: n % 2 ? [image(300000)] : { type: 'image', file: { base64: 'A'.repeat(300000) }, structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['+é'] }] } }),
    line({ type: 'api-request-blob', data: 'B'.repeat(200000) }),
  ];
  const lines = [
    line({ type: 'user', uuid: 'u1', timestamp: ts, message: { content: [image(50000), { type: 'text', text: 'See this — 你好' }] } }),
    ...Array.from({ length: 40 }, (_, n) => step(n)).flat(),
    line({ type: 'assistant', uuid: 'end', timestamp: ts, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }] } }),
  ];
  const file = path.join(dir, ID + '.jsonl');
  const whole = lines.join('\n') + '\n';
  fs.writeFileSync(file, whole + '{"type":"user","half'); // a line still being written
  const chats = createChatSessions({ home });
  const limit = 1024 * 1024;
  let from = 0, text = '', reads = 0;
  for (; reads < 50; reads++) {
    const r = chats.read(cwd, ID, from, '', limit, true);
    assert.ok(Buffer.byteLength(r.text) <= limit, 'each piece fits');
    if (r.next === from) break;
    assert.ok(r.text, 'a piece that moves on has lines');
    text += r.text; from = r.next;
  }
  assert.equal(from, Buffer.byteLength(whole), 'to the last whole line');
  assert.ok(reads <= 5, reads + ' reads');
  const got = parseTranscript(text), full = parseTranscript(whole);
  assert.equal(got.meta.lines, full.meta.lines, 'the same number of lines');
  const bare = (x) => x.entries.map((e) => (e.kind === 'tool' ? { ...e, result: { ...e.result, images: 0, text: e.result.text.split('\n')[0] } } : e));
  assert.deepEqual(bare(got), bare(full), 'the same conversation, her own image and the patches too');
  const tools = got.entries.filter((e) => e.kind === 'tool');
  assert.equal(tools[0].result.images.length, 0);
  assert.match(tools[0].result.text, /Older image/);
  assert.equal(tools.at(-1).result.images.length, 1, 'the newest steps keep theirs');
  // Followed as it goes: a new step comes with its image.
  fs.writeFileSync(file, whole + step(99).join('\n') + '\n');
  const more = chats.read(cwd, ID, from, '', limit, true);
  assert.equal(JSON.parse(more.text.split('\n')[1]).message.content[0].content[1].type, 'image');
});
