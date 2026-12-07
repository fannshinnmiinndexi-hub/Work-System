// Chat's readers of Claude Code's screens and reports, and the helpers that lay out a transcript
// (work/src/chat/screens.js). Screens as Claude Code 2.1.334 draws them; reports as it writes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTEXT, resetDate, parseUsageScreen, parseContext, contextWindow, contextReport, reportWindow, fastBlocked, spinnerWord, spinnerLine, footerMode, kTokens, shorten, ago,
  rewindList, rewindOptions, promptKey, sameKey, promptText, isPrompt, greeting, GREETINGS, listTitle, blocks } from '../src/chat/screens.js';

const local = (...a) => new Date(...a).toISOString(); // a local time, as resetDate gives it

test('/usage: both meters with their resets; nothing while it refreshes or a meter is missing', () => {
  const now = new Date(2026, 11, 3, 7, 0);
  const screen = [
    '  Settings:  Status   Config   Usage',
    '',
    '  Current session',
    '  █████▌                                             11% used',
    '  Resets 6:40am (Asia/Tokyo)',
    '',
    '  Current week (all models)',
    '  ██████████████▌                                    29.5% used',
    '  Resets Dec 4, 11pm (Asia/Tokyo)',
    '',
    '  Current week (Sonnet only)',
    '  ▌                                                   1% used',
  ];
  assert.deepEqual(parseUsageScreen(screen, now), {
    fiveHour: { used: 11, resetsAt: local(2026, 11, 4, 6, 40) }, // 6:40 has passed today: tomorrow's
    weekly: { used: 29.5, resetsAt: local(2026, 11, 4, 23, 0) },
  });
  assert.equal(parseUsageScreen(['  Refreshing usage…', ...screen], now), null);
  assert.equal(parseUsageScreen(screen.slice(0, 6), now), null, 'the week not drawn yet');
  const noReset = screen.map((l) => (l.includes('Resets 6:40') ? '' : l));
  assert.equal(parseUsageScreen(noReset, now).fiveHour.resetsAt, null);
});

test('reset times: today or tomorrow, a date this year or next, 12am and 12pm', () => {
  const now = new Date(2026, 11, 30, 15, 0);
  assert.equal(resetDate('5pm', now), local(2026, 11, 30, 17, 0));
  assert.equal(resetDate('2:15pm', now), local(2026, 11, 31, 14, 15), 'earlier today: tomorrow');
  assert.equal(resetDate('12am', now), local(2026, 11, 31, 0, 0));
  assert.equal(resetDate('12pm', now), local(2026, 11, 31, 12, 0));
  assert.equal(resetDate('Jan 2, 11pm', now), local(2027, 0, 2, 23, 0), 'January, seen in December: next year');
  assert.equal(resetDate('December 30, 9am', now), local(2026, 11, 30, 9, 0), 'a few hours ago stays this year');
  assert.equal(resetDate('Foo 3, 5pm', now), null);
  assert.equal(resetDate('in 3 hours', now), null);
});

// A /context report as Claude Code 2.1.334 writes it (the hidden "## Context Usage" message).
const REPORT = `## Context Usage

**Model:** claude-haiku-5-5
**Tokens:** 5.6k / 400k (1%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 681 | 0.2% |
| System tools | 3.4k | 0.8% |
| MCP tools (deferred) | 4.4k | 1.1% |
| Messages | 1.3k | 0.3% |
| Free space | 361.4k | 90.4% |
| Autocompact buffer | 33k | 8.3% |

### Other MCP tools, by server

| Server | Tools | Tokens if all were loaded |
|--------|-------|---------------------------|
| lite | 2 | 414 |
| work-browser | 14 | 4k |
`;

test('/context: the model, the totals, each part, and the other tables', () => {
  const r = parseContext(REPORT);
  assert.equal(r.model, 'claude-haiku-5-5');
  assert.deepEqual([r.usedText, r.totalText, r.pctText, r.used, r.total], ['5.6k', '400k', '1%', 5600, 400000]);
  assert.deepEqual(r.cats.map((c) => [c.name, c.tokens, c.pct]), [
    ['System prompt', 681, '0.2%'], ['System tools', 3400, '0.8%'], ['MCP tools (deferred)', 4400, '1.1%'],
    ['Messages', 1300, '0.3%'], ['Free space', 361400, '90.4%'], ['Autocompact buffer', 33000, '8.3%']]);
  assert.deepEqual(r.cats.filter((c) => c.deferred).map((c) => c.name), ['MCP tools (deferred)']);
  assert.equal(r.cats.find((c) => c.free).name, 'Free space');
  assert.equal(r.cats.find((c) => c.buffer).name, 'Autocompact buffer');
  assert.deepEqual(r.sections, [{ title: 'Other MCP tools, by server', rows: [['lite', '2', '414'], ['work-browser', '14', '4k']] }]);
  const bare = parseContext('## Context Usage\n\nnothing here');
  assert.deepEqual([bare.total, bare.cats, bare.sections], [0, [], []]);
});

test('the context window is the model\'s own once /context has named it, not 1M for every model', () => {
  const context = { text: REPORT, ts: '' };
  assert.equal(contextWindow({ model: 'claude-haiku-5-5', context }), 400000);
  assert.equal(contextWindow({ model: 'claude-haiku-5-5-20261101', context }), 400000, 'a dated ID is the same model');
  assert.equal(contextWindow({ model: 'claude-opus-5-5', context }), CONTEXT, 'switched model since the report');
  assert.equal(contextWindow({ context }), 400000, 'no reply yet: the report\'s');
  assert.equal(contextWindow({ model: 'claude-haiku-5-5' }), CONTEXT, 'no report yet');
  assert.equal(contextWindow(undefined), CONTEXT);
  assert.equal(contextWindow({ context: { text: '**Tokens:** 12k / 200k (6%)' } }), 200000, 'a report without its model line');
  // No /context of Chat's own: a conversation without a report goes by what an earlier one said for its model.
  assert.deepEqual(reportWindow({ model: 'claude-haiku-5-5', context }), ['claude-haiku-5-5', 400000]);
  assert.equal(reportWindow({ model: 'claude-haiku-5-5' }), null);
  const known = { 'claude-haiku-5-5': 400000 };
  assert.equal(contextWindow({ model: 'claude-haiku-5-5-20261101' }, known), 400000, 'known from another conversation');
  assert.equal(contextWindow({ model: 'claude-opus-5-5' }, known), CONTEXT, 'another model: not known');
  assert.equal(contextWindow({ model: 'claude-haiku-5-5', context: { text: '**Model:** claude-haiku-5-5\n**Tokens:** 1k / 200k' } }, known), 200000, 'its own report first');
});

test('why /fast stayed off, from Claude Code\'s screen', () => {
  assert.equal(fastBlocked(['', '  ⎿  Fast mode requires usage credits · /usage-credits to turn them on  ', '> ']), 'Fast mode requires usage credits · /usage-credits to turn them on');
  assert.equal(fastBlocked(['Fast mode is currently unavailable']), 'Fast mode is currently unavailable');
  assert.equal(fastBlocked(['Fast mode OFF', 'Fast mode ON']), null);
});

test('the Context popup goes by the same report as the status line: none from another model', () => {
  const context = { text: REPORT, ts: '' };
  assert.equal(contextReport({ model: 'claude-haiku-5-5', context }).total, 400000);
  assert.equal(contextReport({ model: 'claude-opus-5-5', context }), null);
  assert.equal(contextReport({ model: 'claude-opus-5-5' }), null);
});

test('token counts: k under a million, M from there, never "1000k"', () => {
  assert.deepEqual([0, 999, 1000, 1499, 5600, 400000, 999_499, 999_500, 999_999, 1e6, 1.5e6].map(kTokens),
    ['0', '999', '1k', '1k', '6k', '400k', '999k', '1M', '1M', '1M', '1.5M']);
});

test('the permission mode from Claude Code\'s footer, under its box only', () => {
  const box = ['╭──────────────╮', '│ > hi         │', '╰──────────────╯'];
  assert.equal(footerMode([...box, '  ⏵⏵ accept edits on (shift+tab to cycle)']), 'acceptEdits');
  assert.equal(footerMode([...box, '  ⏸ plan mode on']), 'plan');
  assert.equal(footerMode([...box, '  ⏵⏵ auto mode on', '']), 'auto');
  assert.equal(footerMode([...box, '  ⏵⏵ bypass permissions on']), 'bypassPermissions');
  assert.equal(footerMode([...box, '  ? for shortcuts']), null, 'Manual says nothing');
  // Claude Code's flat box: a rule under it. The footer is below; a reply above that names a mode isn't it.
  assert.equal(footerMode(['I turned plan mode on for you.', '───────────', '> ', '───────────', '  ? for shortcuts']), null);
  assert.equal(footerMode(['  ⏸ plan mode on', ...Array(8).fill('')]), null, 'only the last eight rows');
  assert.equal(footerMode([]), null);
});

test('/rewind: the picked row of its list, and its restore options', () => {
  const list = [
    ' Rewind',
    ' Restore the code and/or conversation to the point before…',
    '',
    '   Count from one to ten',
    ' ❯ Now write it backwards, one line each…',
    '   (current)',
  ];
  const got = rewindList(list);
  assert.equal(got.selected, 'Now write it backwards, one line each…');
  assert.equal(got.sig, list.slice(1).join('\n'));
  assert.equal(rewindList(list.map((l) => l.replace('❯', ' '))), null, 'nothing picked yet');
  assert.equal(rewindList(['❯ hi']), null, 'not the rewind screen');
  assert.deepEqual(rewindOptions([
    ' Confirm you want to restore to the point before…',
    ' ❯ 1. Restore code and conversation',
    '   2. Restore conversation',
    '   3. Summarize from here',
    '   4. Never mind',
    '   5. Something else',
  ]), [{ text: 'Restore code and conversation', on: true }, { text: 'Restore conversation', on: false },
    { text: 'Summarize from here', on: false }, { text: 'Never mind', on: false }]);
  assert.equal(rewindOptions(['1. Write tests']), null, 'a numbered list in a reply is no menu');
});

test('her message is found in the rewind list by its first line, cut or not', () => {
  const msg = { type: 'user', parts: [{ kind: 'user', text: '\n  Now write it   backwards,\none line each' }] };
  assert.equal(isPrompt(msg), true);
  assert.equal(promptKey(msg), 'Now write it backwards,');
  assert.equal(sameKey('Now write it backwards, one line each…', promptKey(msg)), true);
  assert.equal(sameKey('Now write it…', promptKey(msg)), true, 'a cut row, long enough');
  assert.equal(sameKey('Now…', promptKey(msg)), false, 'too short to tell');
  assert.equal(sameKey('Something else', promptKey(msg)), false);
  assert.equal(sameKey('anything', ''), false);
  const paste = { type: 'user', parts: [{ kind: 'paste', text: 'a\nb' }, { kind: 'user', text: 'and this' }] };
  assert.equal(promptKey(paste), '[Pasted text');
  assert.equal(promptText(paste), 'a\nb\n\nand this');
  assert.equal(isPrompt({ type: 'user', mid: true, parts: msg.parts }), false, 'sent while Claude worked');
  assert.equal(isPrompt({ type: 'user', parts: [{ kind: 'image' }] }), false);
});

test('greetings: by the time of day, her name in place or left out cleanly', () => {
  const morning = new Date(2026, 11, 3, 9, 0); // a Thursday: no weekday greeting
  assert.equal(greeting('Fangxin', 0, morning), 'Good morning, Fangxin');
  assert.equal(greeting('', 0, morning), 'Good morning');
  for (const seed of [0, 0.1, 0.3, 0.59, 0.7, 0.8, 0.99]) {
    for (const hour of [2, 9, 14, 19, 23]) {
      const g = greeting('', seed, new Date(2026, 11, 6, hour)); // a Sunday
      assert.doesNotMatch(g, /\{n\}|^,|\s,|,\s*[?]|,$/, `"${g}" reads cleanly`);
    }
  }
  assert.equal(greeting('$& $1', 0, morning), 'Good morning, $& $1', 'her name as typed');
  const sunday = greeting('F', 0.7, new Date(2026, 11, 6, 9));
  assert.ok(GREETINGS.days[0].map((g) => g.replace('{n}', 'F')).includes(sunday));
});

test('a conversation\'s title: its name, else her first typed words', () => {
  assert.equal(listTitle({ name: 'Named', first: ['x'] }), 'Named');
  assert.equal(listTitle({ first: ['<local-command-caveat>x</local-command-caveat>', 'Can we build it?'] }), 'Can we build it?');
  assert.equal(listTitle({ first: ['word '.repeat(30)] }).length, 60);
  assert.equal(listTitle({ first: [] }), 'Untitled');
});

test('blocks: her turn, a run of tools, a reply that ends where her next message starts', () => {
  const list = blocks([
    { kind: 'user', uuid: 'u1', text: 'hi', ts: 1 },
    { kind: 'image', uuid: 'u1', ts: 1 },
    { kind: 'agent', text: 'Let me look.', ts: 2 },
    { kind: 'tool', name: 'Read', result: { text: 'ok' } },
    { kind: 'tool', name: 'Bash', result: { text: '[Request interrupted by user for tool use]' } },
    { kind: 'note', text: 'Interrupted' },
    { kind: 'agent', text: 'Done.', ts: 3 },
    { kind: 'agent', text: 'More.', ts: 4 },
    { kind: 'user', uuid: 'u2', text: 'and?', ts: 5, mid: true },
    { kind: 'agent', text: 'Also.', ts: 6 },
    { kind: 'note', text: 'Set model to Haiku' },
    { kind: 'user', uuid: 'u3', text: 'thanks', ts: 7 },
    { kind: 'agent', text: 'Welcome.', ts: 8 },
  ]);
  assert.deepEqual(list.map((b) => b.type), ['user', 'agent', 'tools', 'agent', 'user', 'agent', 'note', 'user', 'agent']);
  assert.equal(list[0].parts.length, 2, 'one bubble for one message');
  assert.equal(list[2].tools.length, 2);
  assert.deepEqual(list[3].texts, ['Done.', 'More.']);
  assert.equal(list[3].ts, 4);
  assert.deepEqual(list.filter((b) => b.type === 'agent').map((b) => b.end), [false, false, true, true],
    'tools follow; a message sent mid-turn; a note then hers; the last');
  // A long conversation lays out in linear time.
  const long = [];
  for (let i = 0; i < 20000; i++) long.push({ kind: 'user', uuid: 'u' + i, text: 'q' }, { kind: 'agent', text: 'a' });
  const t0 = performance.now();
  assert.equal(blocks(long).filter((b) => b.end).length, 20000);
  assert.ok(performance.now() - t0 < 500, 'quick');
});

test('blocks: a Claude turn that ended on thinking (stopped or rewound to) shows those words as its reply', () => {
  const opus = 'claude-opus-5-5';
  const list = blocks([
    { kind: 'user', uuid: 'u1', text: 'test it', ts: 1 },
    { kind: 'thinking', text: 'Checking first.', model: opus, ts: 2 },
    { kind: 'tool', name: 'Bash', result: { text: 'ok' } },
    { kind: 'thinking', text: 'I’ll test it on two sessions.', model: opus, ts: 3 },
    { kind: 'note', text: '[Request interrupted by user]' },
    { kind: 'user', uuid: 'u2', text: 'save your quota', ts: 4 },
    { kind: 'thinking', text: 'Thinking about it.', model: opus, ts: 5 },
    { kind: 'agent', text: 'Saved.', ts: 6 },
    { kind: 'user', uuid: 'u3', text: 'why?', ts: 7 },
    { kind: 'thinking', text: 'Reasoning in DeepSeek.', model: 'deepseek-flash', ts: 8 },
    { kind: 'user', uuid: 'u4', text: 'ok', ts: 9 },
    { kind: 'thinking', text: 'Still working on it.', model: opus, ts: 10 },
  ]);
  assert.deepEqual(list.map((b) => b.type), ['user', 'thinking', 'tools', 'agent', 'note', 'user', 'thinking', 'agent', 'user', 'thinking', 'user', 'thinking']);
  assert.deepEqual(list[3].texts, ['I’ll test it on two sessions.'], 'the last words of a stopped turn');
  assert.equal(list[3].end, true);
  assert.equal(list[6].type, 'thinking', 'a turn with a reply keeps its thinking');
  assert.equal(list[9].type, 'thinking', 'DeepSeek’s reasoning stays thinking');
  assert.equal(list[11].type, 'thinking', 'the turn going on is left alone');
  const done = blocks([{ kind: 'user', uuid: 'u1', text: 'go', ts: 1 }, { kind: 'thinking', text: 'Done here.', model: opus, ts: 2 }], { done: true });
  assert.equal(done[1].type, 'agent', 'the last turn, once Chat isn’t waiting on Claude');
});

test('times: just now, minutes, hours, yesterday, then a date', () => {
  const now = Date.UTC(2026, 11, 3, 12);
  assert.equal(ago(now - 10e3, now), 'just now');
  assert.equal(ago(now - 60e3, now), 'a minute ago');
  assert.equal(ago(new Date(now - 5 * 60e3).toISOString(), now), '5 minutes ago');
  assert.equal(ago(now - 3600e3, now), 'an hour ago');
  assert.equal(ago(now - 30 * 3600e3, now), 'yesterday');
  assert.match(ago(now - 5 * 86400e3, now), /Nov|28/);
  assert.equal(ago('', now), '');
  assert.equal(ago('not a date', now), '');
  assert.equal(shorten('  a\n b  '), 'a b');
});

test('spinnerWord: Claude Code working line word, lowest on screen', () => {
  assert.equal(spinnerWord(['> hi', '', '✻ Pondering… (12s · ↓ 1.2k tokens · esc to interrupt)', '', '────', '> ']), 'Pondering…');
  assert.equal(spinnerWord(['✶ Beboppin\'… (esc to interrupt)']), 'Beboppin\'…');
  assert.equal(spinnerWord(['✻ Worked for 12s', '> ']), null);
  assert.equal(spinnerWord(['· Thinking hard… (3s)', '✢ Brewing…']), 'Brewing…');
});

test('spinnerLine: row, word and token count', () => {
  assert.deepEqual(spinnerLine(['> hi', '✻ Pondering… (12s · ↓ 1.2k tokens · esc to interrupt)', '> ']), { row: 1, word: 'Pondering…', tokens: '1.2k' });
  assert.deepEqual(spinnerLine(['✢ Brewing… (esc to interrupt)']), { row: 0, word: 'Brewing…', tokens: '' });
});

test('a message with a picture is found in the rewind list, wherever its image label is', () => {
  const b = { type: 'user', parts: [{ kind: 'user', text: '[Image #5]\n\nAnd here is a rewind bug from time to time.' }] };
  const key = promptKey(b);
  assert.equal(key, 'And here is a rewind bug from time to time.');
  assert.ok(sameKey('[Image #5] And here is a rewind bug from time to time.', key), 'row with the label');
  assert.ok(sameKey('And here is a rewind bug from time…', key), 'row without it, cut short');
  const plain = { type: 'user', parts: [{ kind: 'user', text: 'And here is a rewind bug' }] };
  assert.ok(sameKey('[Image #2] And here is a rewind bug', promptKey(plain)), 'label only in the row');
  assert.ok(!sameKey('[Image #5] Something else entirely', key));
});
