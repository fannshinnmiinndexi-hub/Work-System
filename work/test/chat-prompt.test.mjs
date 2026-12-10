// Chat reads Claude Code's questions from its screen (prompt.js) and its to-do list from the
// transcript (tools.js). The screens are from a live Claude Code 2.1.334 at 120 columns.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePrompt, mainLines } from '../src/chat/prompt.js';
import { todoList } from '../src/chat/tools.js';

const screens = JSON.parse(fs.readFileSync(new URL('./fixtures/chat-prompts.json', import.meta.url), 'utf8'));
const read = (name, cols = 120) => parsePrompt(screens[name].split('\n'), cols);

test('AskUserQuestion: the header, the question, the options with their descriptions, ❯', () => {
  const p = read('question');
  assert.equal(p.header, '☐ Color');
  assert.equal(p.question, 'Which color do you pick?');
  assert.deepEqual(p.body, []);
  assert.equal(p.tool, '');
  assert.deepEqual(p.options, [
    { n: 1, label: 'Red', detail: 'Choose red.', on: true },
    { n: 2, label: 'Blue', detail: 'Choose blue.', on: false },
    { n: 3, label: 'Type something.', detail: '', on: false },
    { n: 4, label: 'Chat about this', detail: '', on: false },
  ]);
  assert.match(p.hint, /Esc to cancel/);
  // ❯ moved: the same question (key), another option on.
  const down = read('questionDown');
  assert.equal(down.key, p.key);
  assert.deepEqual(down.options.map((o) => o.on), [false, true, false, false]);
});

test('a wide terminal: the panel on the right (after a │ on most rows) is cut off first', () => {
  const { lines, cols } = screens.wide;
  const p = parsePrompt(lines, cols);
  assert.equal(p.header, '☐ Colour');
  assert.equal(p.question, 'Which colour do you pick?');
  assert.deepEqual(p.options.map((o) => [o.n, o.label, o.detail, o.on]), [
    [1, 'Red', 'A warm, bold red.', true],
    [2, 'Blue', 'A cool, calm blue.', false],
    [3, 'Type something.', '', false],
    [4, 'Chat about this', '', false],
  ]);
  // A row with Chinese text has its │ further left in the text than on screen.
  const cut = mainLines([...lines.slice(0, -1), '你好，世界'.padEnd(102) + '│Folder · 1']);
  assert.equal(cut.at(-1), '你好，世界');
});

test('an approval: the tool, what it is about (the diff), the question, the options', () => {
  const p = read('write');
  assert.equal(p.tool, 'Write(t.txt)');
  assert.equal(p.question, 'Do you want to create t.txt?');
  assert.deepEqual(p.body, ['Create file', 't.txt', '', ' 1 hi']);
  assert.deepEqual(p.options.map((o) => [o.n, o.label, o.on]), [
    [1, 'Yes', true],
    [2, 'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)', false],
    [3, 'No', false],
  ]);
  assert.equal(p.hint, 'Esc to cancel · Tab to amend');
});

test('a wrapped option reads as one label; Claude Code\'s own box is no question', () => {
  const lines = [
    '● Bash(npm test)', '',
    '─'.repeat(40),
    ' Bash command', '', '   npm test', '   Run the tests', '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don\'t ask again for npm', // wrapped by words at 40 columns
    '      test commands in E:\\Proj',
    '   3. No, and tell Claude what to do',
    '      differently (esc)', '',
    ' Esc to cancel',
  ];
  const p = parsePrompt(lines, 40);
  assert.equal(p.options[2].label, 'No, and tell Claude what to do differently (esc)');
  assert.equal(p.tool, 'Bash(npm test)');
  assert.deepEqual(p.body, ['Bash command', '', '  npm test', '  Run the tests']);
  assert.equal(p.options[1].label, 'Yes, and don\'t ask again for npm test commands in E:\\Proj');
  assert.equal(p.options[1].detail, '');
  assert.equal(parsePrompt(screens.idle.split('\n'), 120), null);
});

test('the folder-trust question: unnumbered options at the top of a fresh terminal, blank rows under it', () => {
  const screen = (on) => [
    '─'.repeat(60),
    ' Accessing workspace:',
    '',
    ' C:\\Users\\me\\scratch\\rw',
    '',
    ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment',
    ' to review what\'s in this folder first.',
    '',
    ' Claude Code\'ll be able to read, edit, and execute files here.',
    '',
    ' Security guide',
    '',
    on === 1 ? ' ❯ No, exit' : '   No, exit',
    on === 2 ? ' ❯ Yes, I trust this folder' : '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
    ...Array(30).fill(''),
  ];
  const p = parsePrompt(screen(1), 171);
  assert.deepEqual(p.body, ['C:\\Users\\me\\scratch\\rw']);
  assert.match(p.question, /trust this folder/);
  assert.deepEqual(p.options, [
    { n: 1, label: 'No, exit', detail: '', on: true },
    { n: 2, label: 'Yes, I trust this folder', detail: '', on: false },
  ]);
  assert.match(p.hint, /Esc to cancel/);
  const down = parsePrompt(screen(2), 171);
  assert.equal(down.key, p.key);
  assert.deepEqual(down.options.map((o) => o.on), [false, true]);
  // Other unnumbered lists (a picker with ❯) are left alone.
  assert.equal(parsePrompt([' Pick one', ' ❯ Apple', '   Pear', '', ' Enter to confirm · Esc to cancel'], 80), null);
});

// Screens from a live Claude Code 2.1.334 at 140 columns: an AskUserQuestion of two questions, the
// first multiSelect (Apple, Pear, Plum), the second not (Small, Large).
const box = (name) => parsePrompt(screens[name].lines, screens[name].cols);
test('a question of several answers: boxes, her own answer as the last box, the Next row', () => {
  const p = box('multi');
  assert.equal(p.question, 'Pick fruits?');
  assert.deepEqual(p.options, [
    { n: 1, label: 'Apple', detail: 'Red', on: true, checked: false },
    { n: 2, label: 'Pear', detail: 'Green', on: false, checked: false },
    { n: 3, label: 'Plum', detail: 'Purple', on: false, checked: false },
    { n: 4, label: 'Type something', detail: '', on: false, checked: false, own: true },
    { n: 5, label: 'Chat about this', detail: '', on: false },
  ]);
  assert.deepEqual(p.next, { label: 'Next', on: false, pos: 4.5 });
  // ❯ on Next: no option is on.
  const onNext = box('multiOnNext');
  assert.equal(onNext.next.on, true);
  assert.deepEqual(onNext.options.map((o) => o.on), [false, false, false, false, false]);
  assert.deepEqual(onNext.options.map((o) => !!o.checked), [true, true, false, false, false]);
  // Checking boxes (the header's ☐ turns ☒) and typing her own answer keep the question; state follows.
  const typed = box('multiTyped');
  assert.equal(typed.key, p.key);
  assert.equal(onNext.key, p.key);
  assert.deepEqual(typed.options[3], { n: 4, label: 'Kiwi', detail: '', on: true, checked: true, own: true });
  assert.notEqual(typed.state, p.state);
  assert.notEqual(onNext.state, p.state);
  // The next question has no boxes, and no Next row.
  const second = box('multiSecond');
  assert.equal(second.question, 'Pick a size?');
  assert.equal(second.next, undefined);
  assert.deepEqual(second.options.map((o) => [o.label, 'checked' in o]), [['Small', false], ['Large', false], ['Type something.', false], ['Chat about this', false]]);
});

test('the review after the last question: no hint line, the answers, Submit answers or Cancel', () => {
  const p = box('review');
  assert.equal(p.question, 'Review your answers');
  assert.deepEqual(p.body, ['● Pick fruits?', '  → Apple, Kiwi', '● Pick a size?', '  → Small']);
  assert.deepEqual(p.options, [
    { n: 1, label: 'Submit answers', detail: '', on: true },
    { n: 2, label: 'Cancel', detail: '', on: false },
  ]);
  assert.equal(p.hint, '');
  assert.match(box('reviewUnanswered').body[0], /Some questions are unanswered/);
  // Not when something follows the options, or no Submit is offered.
  assert.equal(parsePrompt(['Review your answers', '', '❯ 1. Submit answers', '  2. Cancel', '', '● Done'], 80), null);
  assert.equal(parsePrompt(['Review your answers', '', '❯ 1. Yes', '  2. No'], 80), null);
});

test('the to-do list of the turn going on: TodoWrite, or the task tools', () => {
  const user = { kind: 'user', text: 'Go' };
  const todo = (todos) => ({ kind: 'tool', name: 'TodoWrite', input: { todos } });
  assert.deepEqual(todoList([user, todo([
    { content: 'Read the code', status: 'completed', activeForm: 'Reading the code' },
    { content: 'Fix the bug', status: 'in_progress', activeForm: 'Fixing the bug' },
    { content: 'Run the tests', status: 'pending', activeForm: 'Running the tests' },
  ])]), [
    { text: 'Read the code', status: 'completed' },
    { text: 'Fixing the bug', status: 'in_progress' },
    { text: 'Run the tests', status: 'pending' },
  ]);
  // A list from an earlier turn isn't this one's.
  assert.equal(todoList([todo([{ content: 'Old', status: 'pending' }]), user]), null);
  const tasks = [
    user,
    { kind: 'tool', name: 'TaskCreate', input: { subject: 'Write the parser', activeForm: 'Writing the parser' }, result: { text: 'Task #1 created successfully: Write the parser' } },
    { kind: 'tool', name: 'TaskCreate', input: { subject: 'Test it' }, result: { text: 'Task #2 created successfully: Test it' } },
    { kind: 'tool', name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } },
  ];
  assert.deepEqual(todoList(tasks), [{ text: 'Writing the parser', status: 'in_progress' }, { text: 'Test it', status: 'pending' }]);
  tasks.push({ kind: 'tool', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } }, { kind: 'tool', name: 'TaskUpdate', input: { taskId: '2', status: 'deleted' } });
  assert.deepEqual(todoList(tasks), [{ text: 'Write the parser', status: 'completed' }]);
});

// Claude Code asks before resuming an old, long conversation (seen on her phone, 2026-12-10, at 119
// columns). Chat shows it as a card, and its start-up wait doesn't count the time it's up (chat.js waitForPrompt).
test('"Resume this conversation?" at start-up is a question with its two options', () => {
  const q = parsePrompt([
    '✻ Baked for 22s · done Wednesday 12:55 PM',
    '─'.repeat(119),
    '  Resume this conversation?',
    '',
    '  This conversation has been inactive for 1d 0h 52m and is 288.9k tokens long. Resuming it will use about 5% of your',
    '  5-hour usage limit.',
    '',
    '  ❯ 1. Resume',
    '    2. Start a new conversation  Claude can look this one up if you refer to it later',
    '',
    '  enter to confirm · esc to resume',
  ], 119);
  assert.match(q.question, /inactive for 1d 0h 52m .* about 5% of your 5-hour usage limit\.$/);
  assert.deepEqual(q.options.map((o) => [o.n, o.label.split('  ')[0], o.on]), [[1, 'Resume', true], [2, 'Start a new conversation', false]]);
});
