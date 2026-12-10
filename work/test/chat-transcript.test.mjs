// Chat's transcript parser and tool lines, on the sample transcript only (never a real ~/.claude).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Transcript, parseTranscript, splitUserText, modelName, quoteParts, typedText } from '../src/chat/transcript.js';
import { groupLine, toolLine, toolInput } from '../src/chat/tools.js';
import { composeText, mention } from '../src/chat/compose.js';

const sample = fs.readFileSync(new URL('./fixtures/chat-sample.jsonl', import.meta.url), 'utf8');

test('the sample reads as her turns, replies, tools and notes, in order', () => {
  const t = parseTranscript(sample);
  assert.deepEqual(t.entries.map((e) => e.kind), [
    'user', 'tool', 'tool', 'agent',
    'user', 'image', 'thinking', 'tool', 'tool', 'tool', 'agent',
    'command', 'note', // /model, and what it printed ("Set model to Opus 5.5")
    'user', 'paste', 'user', 'tool', 'tool', 'agent',
    'user', 'tool', 'note',
    'user', 'agent',
  ]);
  assert.equal(t.title(), 'Computer-use work infrastructure');
  assert.equal(t.meta.cwd, 'E:\\MDFX03\\.infrastructure\\Work');
  assert.equal(t.meta.version, '2.1.334');
  assert.equal(modelName(t.meta.model), 'Opus 5.5');
  assert.deepEqual(['deepseek-flash', 'deepseek-flash[1m]', 'deepseek-v4-pro'].map(modelName), ['DeepSeek Flash', 'DeepSeek Flash', 'DeepSeek V4 Pro']);
  assert.equal(t.contextTokens(), 79100);
});

test('side agents, meta lines and harness text are left out; what a command printed shows', () => {
  const t = parseTranscript(sample);
  const text = t.entries.map((e) => e.text || '').join('\n');
  assert.doesNotMatch(text, /side agent/);
  assert.doesNotMatch(text, /Caveat|local-command/);
  assert.ok(t.entries.some((e) => e.kind === 'note' && e.text === 'Set model to Opus 5.5'));
});

test('/model and /fast output set the model label and fast mode', () => {
  const line = (text, n) => JSON.stringify({ type: 'user', uuid: `u${n}`, timestamp: '2026-12-02T07:00:00.000Z', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } });
  const t = parseTranscript([line('Set model to Opus 5.5 · Fast mode ON · Draws from usage credits', 1)].join('\n'));
  assert.equal(t.meta.modelLabel, 'Opus 5.5');
  assert.equal(t.meta.fast, true);
  const u = parseTranscript([line('Set model to Opus 5.5 · Fast mode ON', 1), line('Fast mode OFF', 2)].join('\n'));
  assert.equal(u.meta.fast, false);
});

test('Claude Code\'s error in place of a reply (a hit limit) is kept, and ends the turn', () => {
  const err = JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-02T14:13:45.975Z', isApiErrorMessage: true, apiError: 'usage_limit_reached',
    message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'You\'ve hit your 5-hour limit · resets 12:30am (Asia/Tokyo)' }] } });
  const t = parseTranscript(err);
  assert.deepEqual(t.entries.map((e) => [e.kind, e.text, e.limit]), [['error', 'You\'ve hit your 5-hour limit · resets 12:30am (Asia/Tokyo)', true]]);
  assert.equal(t.meta.turnEnd, '2026-12-02T14:13:45.975Z');
  assert.equal(t.meta.model, '', 'not a model');
});

test('Claude Code\'s notices show: an unknown command as an error that answers it, others as notes', () => {
  const sys = (content, level, n) => JSON.stringify({ type: 'system', subtype: 'informational', content, level, isMeta: false, timestamp: `2026-12-04T01:47:0${n}.000Z`, uuid: `s${n}` });
  const t = parseTranscript([sys('Unknown command: /batch. Did you mean /branch?', 'warning', 1), sys('Autocompact set to 300k tokens for Opus 5.5 · /autocompact to switch back', 'notice', 2), sys('Unknown command: /context', 'warning', 3)].join('\n'));
  assert.deepEqual(t.entries.map((e) => [e.kind, e.answers]), [['error', 'batch'], ['note', undefined], ['error', 'context']]);
  assert.equal(t.meta.turnEnd, '2026-12-04T01:47:03.000Z');
});

test('/effort ultracode on|off, and another effort level, set ultracode', () => {
  const line = (text, n) => JSON.stringify({ type: 'user', uuid: `u${n}`, timestamp: '2026-12-04T07:00:00.000Z', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } });
  const on = line('Ultracode on (this session only): dynamic workflows on every task. Effort stays medium.', 1);
  assert.equal(parseTranscript(on).meta.ultracode, true);
  assert.equal(parseTranscript([on, line('Ultracode off. Effort stays medium.', 2)].join('\n')).meta.ultracode, false);
  const high = parseTranscript([on, line('Set effort level to high (this session only): Comprehensive · Ultracode off', 2)].join('\n'));
  assert.deepEqual([high.meta.effort, high.meta.ultracode], ['high', false]);
});

test('an /effort says at which line it was, so a later start at another effort wins (chat.js ranAt)', () => {
  const line = (text, n) => JSON.stringify({ type: 'user', uuid: `u${n}`, timestamp: '2026-12-07T07:00:00.000Z', message: { role: 'user', content: text } });
  const t = new Transcript();
  t.feed([line('hello', 1), line('<local-command-stdout>Set effort level to high (saved as your default)</local-command-stdout>', 2), line('next', 3)].join('\n') + '\n');
  assert.deepEqual([t.meta.effort, t.meta.effortAt, t.meta.lines], ['high', 2, 3]);
  t.feed('\n' + line('<local-command-stdout>Set effort level to max</local-command-stdout>', 4) + '\n');
  assert.deepEqual([t.meta.effort, t.meta.effortAt, t.meta.lines], ['max', 4, 4]);
});

test('each tool call keeps its input and gets its result', () => {
  const t = parseTranscript(sample);
  const tools = t.entries.filter((e) => e.kind === 'tool');
  assert.ok(tools.every((e) => e.result), 'every call in the sample has a result');
  const [first] = tools;
  assert.equal(first.name, 'Bash');
  assert.match(first.input.command, /grep -rlnE/);
  assert.match(first.result.text, /^AGENTS\.md\n/);
  const failed = tools.find((e) => e.input.command === 'npm.cmd test');
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.text, /# fail 1/);
  assert.match(tools.at(-1).result.text, /^\[Request interrupted by user for tool use\]/);
});

test('her turn splits into typed text, pastes and commands', () => {
  assert.deepEqual(splitUserText('Put these in:\n<pasted_content>\na\nb\n</pasted_content>\nThen run it.'),
    [['user', 'Put these in:'], ['paste', 'a\nb'], ['user', 'Then run it.']]);
  assert.deepEqual(splitUserText('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>'),
    [['command', '/model opus']]);
  assert.deepEqual(splitUserText('<bash-input>git status</bash-input>'), [['command', '! git status']]);
  assert.deepEqual(splitUserText('hello <system-reminder>not hers</system-reminder>'), [['user', 'hello']]);
  assert.deepEqual(splitUserText('a <b>bold</b> word'), [['user', 'a <b>bold</b> word']]);
  assert.deepEqual(splitUserText('[Request interrupted by user]'), [['note', 'Interrupted']]);
});

test('the permission mode is the one Claude Code last wrote', () => {
  const t = new Transcript();
  t.feed('{"type":"permission-mode","permissionMode":"auto","sessionId":"x"}\n');
  assert.equal(t.meta.permissionMode, 'auto');
  t.feed('{"type":"user","permissionMode":"plan","message":{"role":"user","content":"Plan it first"},"uuid":"u1","timestamp":"2026-12-02T10:00:00Z"}\n');
  assert.equal(t.meta.permissionMode, 'plan');
  t.feed('{"type":"permission-mode","permissionMode":"acceptEdits","sessionId":"x"}\n');
  assert.equal(t.meta.permissionMode, 'acceptEdits');
});

test('after a rewind, her next message drops the dead branch; a rewind Chat makes shows at once', () => {
  const line = (o) => JSON.stringify({ timestamp: '2026-12-02T10:00:00Z', ...o }) + '\n';
  const user = (uuid, parentUuid, text) => line({ type: 'user', uuid, parentUuid, message: { role: 'user', content: text } });
  const reply = (uuid, parentUuid, text) => line({ type: 'assistant', uuid, parentUuid, message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const texts = (t) => t.entries.map((e) => e.text);
  const t = new Transcript();
  t.feed(user('u1', null, 'one') + reply('a1', 'u1', 'One.') + line({ type: 'attachment', uuid: 'x1', parentUuid: 'a1' })
    + user('u2', 'x1', 'two') + reply('a2', 'u2', 'Two.') + user('u3', 'a2', 'three') + reply('a3', 'u3', 'Three.'));
  assert.deepEqual(texts(t), ['one', 'One.', 'two', 'Two.', 'three', 'Three.']);
  // Chat rewinds to "two": it and what followed hide until Claude Code writes again.
  assert.equal(t.rewindTo('u2'), true);
  assert.deepEqual(texts(t), ['one', 'One.']);
  // Claude Code's next message hangs on the attachment before "two": the old turns are gone for good.
  t.feed(user('u4', 'x1', 'two, again') + reply('a4', 'u4', 'Two again.'));
  assert.deepEqual(texts(t), ['one', 'One.', 'two, again', 'Two again.']);
  assert.equal(t.hold, null);
  // Read again from the start (no rewind held), the file gives the same.
  const again = new Transcript();
  again.feed(user('u1', null, 'one') + reply('a1', 'u1', 'One.') + line({ type: 'attachment', uuid: 'x1', parentUuid: 'a1' })
    + user('u2', 'x1', 'two') + reply('a2', 'u2', 'Two.') + user('u4', 'x1', 'two, again'));
  assert.deepEqual(texts(again), ['one', 'One.', 'two, again']);
  // A tool result or a reply never cuts.
  const calm = new Transcript();
  calm.feed(user('u1', null, 'one') + reply('a1', 'u1', 'One.') + reply('a2', 'u1', 'Also.'));
  assert.deepEqual(texts(calm), ['one', 'One.', 'Also.']);
});

test('a line still being written waits until it is whole', () => {
  const t = new Transcript();
  const lines = sample.split('\n');
  const second = lines.findIndex((l) => l.includes('"Can we build'));
  let got = t.feed(lines.slice(0, second).join('\n') + '\n');
  assert.equal(got.added.length, 0);
  const line = lines[second];
  got = t.feed(line.slice(0, 40));
  assert.equal(got.added.length, 0, 'half a line shows nothing');
  got = t.feed(line.slice(40) + '\n');
  assert.equal(got.added.length, 1);
  assert.match(got.added[0].text, /^Can we build/);
  // A tool result that arrives later updates its call.
  const rest = lines.slice(second + 1);
  got = t.feed(rest[0] + '\n');
  assert.equal(got.added[0].kind, 'tool');
  assert.equal(got.added[0].result, null);
  got = t.feed(rest[1] + '\n');
  assert.equal(got.updated.length, 1);
  assert.ok(got.updated[0].result);
});

test('tool lines read like the Claude app', () => {
  const t = parseTranscript(sample);
  const tools = t.entries.filter((e) => e.kind === 'tool');
  assert.equal(toolLine(tools[0]), 'Listed Work folder and searched for existing input/screenshot code');
  assert.equal(groupLine(tools.slice(0, 2)), 'Ran 2 commands');
  assert.equal(groupLine(tools.slice(2, 5)), 'Read a file, searched the code 2 times');
  assert.equal(groupLine(tools.slice(5, 7)), 'Edited a file, ran a command');
  assert.equal(toolLine(tools[2]), 'Read work-mcp.cs');
  assert.equal(toolLine({ name: 'mcp__work-browser__browser_click', input: { ref: 'e12' } }), 'browser click (work-browser)');
  assert.deepEqual(toolInput(tools[5]).kind, 'diff');
});

test('quotes: "> " lines, with or without the Claude app\'s markers, and her own words', () => {
  const app = '<!-- reply 1 -->\n> The ping finished with 30 of 30 replies,\n> so I didn\'t create it.\n\nWhy 30?\n\n\n';
  assert.deepEqual(quoteParts(app), [
    { kind: 'quote', text: 'The ping finished with 30 of 30 replies,\nso I didn\'t create it.' },
    { kind: 'text', text: 'Why 30?' },
  ]);
  assert.equal(typedText(app), 'Why 30?');
  assert.deepEqual(quoteParts('<!-- attach -->\n> Most rivers begin small.\n\nIs the Nile the longest?').map((p) => p.kind), ['quote', 'text']);
  assert.deepEqual(quoteParts('no quote here'), [{ kind: 'text', text: 'no quote here' }]);
  assert.equal(typedText('> only a quote'), 'only a quote');
  // A quote's title is her own words.
  const t = parseTranscript(JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-02T12:00:00Z', message: { role: 'user', content: app } }));
  assert.equal(t.title(), 'Why 30?');
});

test('an answered question keeps her answers; a step she said no to is declined', () => {
  const lines = [
    { type: 'assistant', uuid: 'a1', parentUuid: 'u0', message: { role: 'assistant', content: [
      { type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which color do you pick?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] }] } }] } },
    { type: 'user', uuid: 'u1', parentUuid: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'Your questions have been answered: "Which color do you pick?"="Blue".' }] },
      toolUseResult: { answers: { 'Which color do you pick?': 'Blue' } } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'u1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 't.txt', content: 'hi' } }] } },
    { type: 'user', uuid: 'u2', parentUuid: 'a2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected." }] } },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  const [ask, write] = t.entries.filter((e) => e.kind === 'tool');
  assert.deepEqual(ask.answers, { 'Which color do you pick?': 'Blue' });
  assert.equal(toolLine(ask), 'Which color do you pick? → Blue');
  assert.deepEqual(toolInput(ask), { kind: 'ask', questions: [['Which color do you pick?', 'Blue']] });
  assert.equal(write.result.declined, true);
  assert.equal(groupLine([ask, write]), 'Asked a question, wrote a file');
});

test('an edit keeps the patch Claude Code worked out (its hunks, where each starts)', () => {
  const patch = [{ oldStart: 148, oldLines: 3, newStart: 148, newLines: 3, lines: ['   keep', '-  old', '+  new', '   keep too'] }];
  const lines = [
    { type: 'assistant', uuid: 'a1', parentUuid: 'u0', message: { role: 'assistant', content: [
      { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'x.js', old_string: '  old', new_string: '  new' } }] } },
    { type: 'user', uuid: 'u1', parentUuid: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'The file x.js has been updated.' }] },
      toolUseResult: { filePath: 'x.js', oldString: '  old', newString: '  new', structuredPatch: patch } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'u1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e2', name: 'Edit', input: { file_path: 'y.js', old_string: 'a', new_string: 'b' } }] } },
    { type: 'user', uuid: 'u2', parentUuid: 'a2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e2', is_error: true, content: '<tool_use_error>File has not been read yet.</tool_use_error>' }] } },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  const [done, failed] = t.entries.filter((e) => e.kind === 'tool');
  assert.deepEqual(done.result.patch, [{ oldStart: 148, newStart: 148, lines: ['   keep', '-  old', '+  new', '   keep too'] }]);
  assert.equal(failed.result.patch, undefined);
  assert.equal(failed.result.isError, true);
});

test('a message sent while Claude worked (Claude Code writes it as an attachment) is hers, marked mid', () => {
  const lines = [
    { type: 'user', uuid: 'u1', timestamp: '2026-12-02T12:30:00Z', message: { role: 'user', content: 'Run sleep 7, then reply.' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'PowerShell', input: { command: 'sleep 7' } }] } },
    { type: 'user', uuid: 'u2', parentUuid: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done1' }] } },
    { type: 'attachment', uuid: 'x1', parentUuid: 'u2', timestamp: '2026-12-02T12:30:21Z',
      attachment: { type: 'queued_command', prompt: 'Also say hi', commandMode: 'prompt', timestamp: '2026-12-02T12:30:20.654Z', humanTurn: true } },
    { type: 'attachment', uuid: 'x2', parentUuid: 'x1', attachment: { type: 'date', date: '2026-12-02' } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'x2', message: { role: 'assistant', content: [{ type: 'text', text: 'Done. Hi!' }] } },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.deepEqual(t.entries.map((e) => `${e.kind}${e.mid ? '(mid)' : ''}`), ['user', 'tool', 'user(mid)', 'agent']);
  const mid = t.entries[2];
  assert.equal(mid.text, 'Also say hi');
  assert.equal(mid.ts, '2026-12-02T12:30:20.654Z');
});

test('the box\'s message: quotes as "> " lines, her words, files as @mentions', () => {
  assert.equal(composeText({ words: '  Why?  ', quotes: ['Line one\n\nline three'], files: ['E:\\Proj\\src\\a.js', 'E:\\Other\\my notes.md'], cwd: 'E:\\Proj' }),
    '> Line one\n>\n> line three\n\nWhy?\n\n@src/a.js @"E:/Other/my notes.md"');
  assert.equal(composeText({ words: 'hi' }), 'hi');
  assert.equal(mention('E:\\Proj\\x.txt', 'E:\\Proj\\'), '@x.txt');
  assert.equal(mention('e:\\proj\\Sub\\y.txt', 'E:\\Proj'), '@Sub/y.txt');
  // What a quote sends reads back as a quote.
  assert.deepEqual(quoteParts(composeText({ words: 'Why?', quotes: ['Line one\n\nline three'] })),
    [{ kind: 'quote', text: 'Line one\n\nline three' }, { kind: 'text', text: 'Why?' }]);
  // A quote she replied to in the reply box: the reply right after its quote, then the box's words.
  const replied = composeText({ words: 'And the rest?', quotes: [{ text: 'Rivers begin small.', reply: '  Which one?  ' }, 'Deltas grow.'] });
  assert.equal(replied, '> Rivers begin small.\n\nWhich one?\n\n> Deltas grow.\n\nAnd the rest?');
  assert.deepEqual(quoteParts(replied).map((p) => [p.kind, p.text]),
    [['quote', 'Rivers begin small.'], ['text', 'Which one?'], ['quote', 'Deltas grow.'], ['text', 'And the rest?']]);
  assert.equal(composeText({ quotes: [{ text: 'Only a quote.', reply: '' }] }), '> Only a quote.');
});

test('what a command printed shows: failures (stderr, or stdout that says so) as errors, the rest as notes', () => {
  const sys = (content, n) => JSON.stringify({ type: 'system', subtype: 'local_command', content, level: 'info', isMeta: false, timestamp: `2026-12-04T02:00:0${n}.000Z`, uuid: `c${n}` });
  const t = parseTranscript([
    sys('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>', 1),
    sys('<local-command-stdout>Not enough messages to compact.</local-command-stdout>', 2),
    sys('<local-command-stderr>Error during compaction: You\'ve hit your 5-hour limit · resets 11:10pm (Asia/Tokyo)</local-command-stderr>', 3),
    sys('<local-command-stdout>Set model to `Opus 5.5` and saved as your default for new sessions</local-command-stdout>', 4),
    sys('<local-command-stdout>No changes</local-command-stdout>', 5),
  ].join('\n'));
  assert.deepEqual(t.entries.map((e) => [e.kind, e.text]), [['command', '/compact'], ['error', 'Not enough messages to compact.'],
    ['error', 'Error during compaction: You\'ve hit your 5-hour limit · resets 11:10pm (Asia/Tokyo)'],
    ['note', 'Set model to `Opus 5.5` and saved as your default for new sessions'], ['note', 'No changes']]);
});

test('what Claude Code keeps in its scrollback loads back: compaction, a recap, a hook that failed', () => {
  const t = parseTranscript([
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', compactMetadata: { trigger: 'auto' }, timestamp: '2026-12-04T03:00:01.000Z', uuid: 'b1' }),
    JSON.stringify({ type: 'system', subtype: 'away_summary', content: 'We fixed the box. Next, test it. (turn off recaps in /config)', isMeta: false, timestamp: '2026-12-04T03:00:02.000Z', uuid: 'b2' }),
    JSON.stringify({ type: 'attachment', attachment: { type: 'hook_non_blocking_error', hookName: 'SessionStart:startup', stderr: 'Failed with non-blocking status code: \u001b[31;1mpython: not found\u001b[0m\r\nmore', exitCode: 1 }, timestamp: '2026-12-04T03:00:03.000Z', uuid: 'b3' }),
  ].join('\n'));
  assert.deepEqual(t.entries.map((e) => [e.kind, e.text]), [['note', 'Conversation compacted automatically'], ['note', 'Recap: We fixed the box. Next, test it.'],
    ['error', 'SessionStart:startup hook failed: python: not found']]);
});

test('/color: the session color, the last one, default as none', () => {
  const c = (agentColor) => JSON.stringify({ type: 'agent-color', agentColor, sessionId: 'x' });
  assert.equal(parseTranscript([c('green'), c('pink')].join('\n')).meta.color, 'pink');
  assert.equal(parseTranscript([c('pink'), c('default')].join('\n')).meta.color, '');
});

test('background task ends, retries and Ultracode from attachments', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), timestamp: '2026-12-04T03:00:00Z', ...o });
  const t = parseTranscript([
    L({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>' } }),
    L({ type: 'user', message: { role: 'user', content: '<task-notification><status>failed</status><summary>Background command "x" failed</summary></task-notification>' } }),
    L({ type: 'system', subtype: 'api_error', level: 'error', error: { formatted: 'Connection dropped (ECONNRESET)' }, retryAttempt: 2, maxRetries: 10 }),
    L({ type: 'attachment', attachment: { type: 'ultra_effort_enter', reminderType: 'full' } }),
  ].join('\n'));
  const shown = t.entries.filter((e) => e.kind === 'note' || e.kind === 'error').map((e) => [e.kind, e.text]);
  assert.deepEqual(shown, [['note', 'Background command "npm test" completed (exit code 0)'], ['error', 'Background command "x" failed']]);
  assert.equal(t.meta.retry.text, 'Connection dropped (ECONNRESET) · retrying, attempt 2 of 10');
  assert.equal(t.meta.ultracode, true);
});

test('background tasks: started, then ended by their notification', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), timestamp: '2026-12-04T03:00:00Z', ...o });
  const t = parseTranscript([
    L({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm test', description: 'Run the tests', run_in_background: true } }] } }),
    L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command running in background with ID: b1.' }] }, toolUseResult: { backgroundTaskId: 'b1', backgroundOutputPath: 'C:/t/b1.output' } }),
  ].join('\n'));
  assert.deepEqual({ ...t.meta.tasks.b1 }, { id: 'b1', tool: 'tu1', kind: 'shell', status: 'running', ts: '2026-12-04T03:00:00Z', title: 'Run the tests', command: 'npm test', output: 'C:/t/b1.output' });
  t.feed('\n' + L({ type: 'user', message: { role: 'user', content: '<task-notification><task-id>b1</task-id><status>completed</status><summary>Background command "Run the tests" completed (exit code 0)</summary></task-notification>' } }) + '\n');
  assert.equal(t.meta.tasks.b1.status, 'completed');
});

test('background tasks: an MCP tool moved to the background after its time, timed from the call', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), ...o });
  const t = parseTranscript([
    L({ type: 'assistant', timestamp: '2026-12-04T03:40:21Z', message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: 'tu2', name: 'mcp__lite__shell', input: { command: 'sleep 300' } }] } }),
    L({ type: 'user', timestamp: '2026-12-04T03:42:21Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: [{ type: 'text', text: 'MCP tool "lite/shell" is still running after 120s. It was moved to the background as task ksg2 and keeps running.' }] }] }, toolUseResult: [{ type: 'text', text: '…' }] }),
  ].join('\n'));
  assert.equal(t.meta.tasks.ksg2.status, 'running');
  assert.equal(t.meta.tasks.ksg2.ts, '2026-12-04T03:40:21Z');
  assert.equal(t.meta.tasks.ksg2.title, 'sleep 300');
  assert.equal(t.meta.tasks.ksg2.mcp, true, 'not in Claude Code\'s /tasks: Chat offers no stop');
});

test('background tasks: one that ends while Claude works ends by its notification, written as an attachment', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), ...o });
  const t = parseTranscript([
    L({ type: 'assistant', timestamp: '2026-12-04T08:15:00Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu3', name: 'mcp__lite__shell', input: { command: 'npm test' } }] } }),
    L({ type: 'user', timestamp: '2026-12-04T08:17:00Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content: [{ type: 'text', text: 'MCP tool "lite/shell" is still running after 120s. It was moved to the background as task kl3b and keeps running.' }] }] } }),
    L({ type: 'attachment', timestamp: '2026-12-04T08:19:34Z', attachment: { type: 'queued_command', commandMode: 'task-notification',
      prompt: '<task-notification>\n<task-id>kl3b</task-id>\n<status>completed</status>\n<summary>MCP task kl3b (lite/shell) completed.</summary>\n<result>\nok\n</result>\n</task-notification>' } }),
  ].join('\n'));
  assert.equal(t.meta.tasks.kl3b.status, 'completed');
  assert.equal(t.entries.at(-1).kind, 'note');
  assert.equal(t.entries.at(-1).text, 'MCP task kl3b (lite/shell) completed.');
  assert.ok(!t.entries.some((e) => e.kind === 'user' || e.mid), 'not a message of hers');
});

test('background tasks: the notice quoted in a tool\'s output is no task, and an ended task stays ended', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), ...o });
  const notice = (id) => `MCP tool "lite/shell" is still running after 120s. It was moved to the background as task ${id} and keeps running.`;
  const call = (id, name, ts) => L({ type: 'assistant', timestamp: ts, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name, input: { command: 'x' } }] } });
  const result = (id, text, ts) => L({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
  const t = parseTranscript([
    call('a', 'mcp__lite__shell', '2026-12-04T08:00:00Z'), result('a', notice('real1'), '2026-12-04T08:02:00Z'),
    L({ type: 'attachment', timestamp: '2026-12-04T08:03:00Z', attachment: { type: 'queued_command', commandMode: 'task-notification',
      prompt: '<task-notification>\n<task-id>real1</task-id>\n<status>completed</status>\n</task-notification>' } }),
    // A search printing the transcript: the same words, later, inside an MCP tool's output.
    call('b', 'mcp__lite__shell', '2026-12-04T08:10:00Z'), result('b', '124:{"text":"' + notice('real1') + '"}\n' + notice('fake1'), '2026-12-04T08:10:05Z'),
    // A file read that holds the words.
    call('c', 'Read', '2026-12-04T08:11:00Z'), result('c', notice('fake2'), '2026-12-04T08:11:01Z'),
  ].join('\n'));
  assert.deepEqual(Object.keys(t.meta.tasks), ['real1']);
  assert.equal(t.meta.tasks.real1.status, 'completed');
});

test('background tasks: a task stopped (TaskStop) ends with its stop, as Claude Code writes no notification', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), ...o });
  const t = parseTranscript([
    L({ type: 'assistant', timestamp: '2026-12-04T11:00:00Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'for i in $(seq 1 300); do echo $i; sleep 1; done', run_in_background: true } }] } }),
    L({ type: 'user', timestamp: '2026-12-04T11:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'Command running in background with ID: b7z.' }] }, toolUseResult: { stdout: '', stderr: '', backgroundTaskId: 'b7z', backgroundOutputPath: 'C:\t\b7z.output' } }),
    L({ type: 'assistant', timestamp: '2026-12-04T11:00:20Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 's1', name: 'TaskStop', input: { task_id: 'b7z' } }] } }),
    L({ type: 'user', timestamp: '2026-12-04T11:00:21Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: '{"message":"Successfully stopped task: b7z"}' }] }, toolUseResult: { message: 'Successfully stopped task: b7z', task_id: 'b7z', task_type: 'local_bash' } }),
  ].join('\n'));
  assert.equal(t.meta.tasks.b7z.status, 'killed');
});

test('a message sent while Claude worked, with a picture: its text and image, marked mid', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const t = parseTranscript(JSON.stringify({ type: 'attachment', uuid: 'q1', timestamp: '2026-12-04T12:27:22Z', sessionId: 'x',
    attachment: { type: 'queued_command', commandMode: 'prompt', prompt: [{ type: 'text', text: 'Add a paste menu' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] } }) + '\n');
  assert.deepEqual(t.entries.map((e) => [e.kind, e.mid]), [['user', true], ['image', true]]);
  assert.equal(t.entries[0].text, 'Add a paste menu');
  assert.match(t.entries[1].src, /^data:image\/png;base64,/);
});

// Her 2026-12-10 report: a deep research's subagent reports showed as messages she sent.
test('other agents\' messages are not hers: subagent reports, other sessions, teammates and channels fold as peers', () => {
  const L = (o) => JSON.stringify({ sessionId: 'x', uuid: Math.random().toString(36), ...o });
  const frame = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:\n';
  const t = parseTranscript([
    L({ type: 'user', timestamp: '2026-12-10T08:00:00Z', origin: { kind: 'human' }, message: { role: 'user', content: 'Research it deeply' } }),
    // Claude Code 2.1.341: queued for Claude's next step, marked by origin, with the report kept whole.
    L({ type: 'attachment', timestamp: '2026-12-10T08:01:00Z', attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
      origin: { kind: 'peer', from: 'a1b3', name: 'web-fetch', handback: true, handbackReportText: '**Sources read:** two pages' },
      prompt: '<agent-message from="a1b3">\n' + frame + '  **Sources read:** two pages\n</agent-message>' } }),
    // The same without an origin (older lines): by its tag, the frame taken off and the report unindented.
    L({ type: 'attachment', timestamp: '2026-12-10T08:02:00Z', attachment: { type: 'queued_command', commandMode: 'prompt',
      prompt: '<agent-message from="c9d8">\n' + frame + '  Line one\n  - a point\n</agent-message>' } }),
    L({ type: 'attachment', timestamp: '2026-12-10T08:03:00Z', attachment: { type: 'queued_command', commandMode: 'prompt',
      origin: { kind: 'peer', from: 'local_1', name: 'Video' }, prompt: '<cross-session-message from="local_1" from-name="Video">Done with the cut</cross-session-message>' } }),
    L({ type: 'user', timestamp: '2026-12-10T08:04:00Z', message: { role: 'user', content: '<teammate-message teammate_id="tester" color="blue">All green</teammate-message>' } }),
    L({ type: 'user', timestamp: '2026-12-10T08:05:00Z', message: { role: 'user', content: '<channel source="ci">Build 12 failed</channel>' } }),
    L({ type: 'user', timestamp: '2026-12-10T08:06:00Z', origin: { kind: 'coordinator' }, message: { role: 'user', content: 'Wrap the branch up' } }),
    // Harness wrappers that are only for Claude.
    L({ type: 'user', timestamp: '2026-12-10T08:07:00Z', origin: { kind: 'human' }, message: { role: 'user', content: '<tools-used-before-summary>Read, Grep</tools-used-before-summary>Go on' } }),
  ].join('\n'));
  assert.deepEqual(t.entries.map((e) => e.kind), ['user', 'peer', 'peer', 'peer', 'peer', 'peer', 'peer', 'user']);
  const peers = t.entries.filter((e) => e.kind === 'peer');
  assert.deepEqual(peers.map((e) => e.label), ['Report from web-fetch', 'Report from c9d8', 'Message from Video', 'Message from tester', 'From ci', 'Message from the coordinator']);
  assert.equal(peers[0].text, '**Sources read:** two pages');
  assert.equal(peers[1].text, 'Line one\n- a point');
  assert.equal(peers[2].text, 'Done with the cut');
  assert.ok(!peers.some((e) => e.mid), 'not a message she sent while Claude worked');
  assert.equal(t.entries.at(-1).text, 'Go on');
  assert.equal(t.meta.lastUser, '2026-12-10T08:07:00Z');
  assert.equal(t.title(), 'Research it deeply');
});

test('a message of hers that only quotes a peer tag\'s name stays hers', () => {
  const [[kind, text]] = splitUserText('What does <agent-message> mean?');
  assert.equal(kind, 'user');
  assert.equal(text, 'What does <agent-message> mean?');
});
