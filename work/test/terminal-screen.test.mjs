// A terminal drawn again on another device from its screen (src/panels/terminal-screen.mjs), and what
// that device gets (electron/terminal-history.cjs). 3.1.2, her report: a Claude Code drawing in place
// had drawn its box long before the last 64 KB of output, so the phone found no box and couldn't
// scroll back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import xterm from '@xterm/xterm';
import { screenText } from '../src/panels/terminal-screen.mjs';

const { Terminal } = xterm;
const { shownHistory } = createRequire(import.meta.url)('../electron/terminal-history.cjs');
const make = (cols, rows) => new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
const write = (t, s) => new Promise((done) => t.write(s, done));
const rule = '─'.repeat(30);

// Every line and every cell's look, and where the cursor is. A blank cell and a space look the same (a
// line marked as going on in the next is written whole, its blank end as spaces).
function picture(t) {
  const b = t.buffer.active, lines = [];
  for (let y = 0; y < b.length; y++) {
    const line = b.getLine(y), cells = [];
    for (let x = 0; x < t.cols; x++) {
      const c = line.getCell(x);
      cells.push([c.getChars() || ' ', c.getWidth(), c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(), c.getBgColor(), c.isBold(), c.isDim(), c.isInverse(), c.isUnderline()].join(','));
    }
    lines.push(line.translateToString(true).trimEnd() + '|' + line.isWrapped + '|' + cells.join(';'));
  }
  return { type: b.type, lines, x: b.cursorX, y: b.cursorY, base: b.baseY };
}

async function again(t) {
  const copy = make(t.cols, t.rows);
  await write(copy, screenText(t));
  return copy;
}

test('A screen drawn in place: drawn again, its box, its scrollback, its colours and the cursor are the same', async () => {
  const t = make(60, 20);
  let out = '\x1b[?2004h';
  for (let i = 1; i <= 300; i++) out += `Scrolled line ${i}\r\n`;
  out += '\x1b[31mred\x1b[0m \x1b[1;44mbold on blue\x1b[0m \x1b[38;2;10;20;30mtrue colour\x1b[0m \x1b[38;5;200m256\x1b[0m \x1b[2mdim\x1b[0m 中文 wide\r\n';
  out += 'w'.repeat(75) + '\r\n'; // wraps
  await write(t, out);
  // The box at fixed rows, drawn once; then only the rows above it, again and again.
  await write(t, `\x1b[16;1H${rule}\x1b[K\x1b[17;1H❯ \x1b[2mplaceholder\x1b[0m\x1b[K\x1b[18;1H${rule}\x1b[K\x1b[17;3H`);
  for (let f = 0; f < 50; f++) await write(t, `\x1b[1;1H\x1b[3${f % 8}mframe ${f}\x1b[0m\x1b[K\x1b[17;3H`);
  const copy = await again(t);
  assert.deepEqual(picture(copy), picture(t));
  assert.equal(copy.modes.bracketedPasteMode, true);
  assert.equal(copy.buffer.active.getLine(copy.buffer.active.baseY + 16).translateToString(true), '❯ placeholder');
  assert.equal(copy.buffer.active.getLine(0).translateToString(true), 'Scrolled line 1');
});

test('A full-screen program: its screen on the alternate buffer, the lines under it kept', async () => {
  const t = make(40, 10);
  await write(t, 'under 1\r\nunder 2\r\n\x1b[?1049h\x1b[H\x1b[2J\x1b[?25l\x1b[?1h\x1b[?1000h\x1b[?1006htop\x1b[5;7H\x1b[7mmiddle\x1b[0m\x1b[10;40H');
  const copy = await again(t);
  assert.deepEqual(picture(copy), picture(t));
  assert.equal(copy.buffer.active.type, 'alternate');
  assert.equal(copy.modes.applicationCursorKeysMode, true);
  assert.equal(copy.modes.mouseTrackingMode, 'vt200');
  await write(t, '\x1b[?1049l');
  await write(copy, '\x1b[?1049l');
  assert.deepEqual(picture(copy), picture(t));
});

test('Only the last lines go: the screen whole, then as many lines above it as the limit', async () => {
  const t = make(30, 5);
  let out = '';
  for (let i = 1; i <= 100; i++) out += `line ${i}\r\n`;
  await write(t, out + 'last');
  const copy = make(30, 5);
  await write(copy, screenText(t, 10));
  const b = copy.buffer.active;
  assert.equal(b.length, 15);
  assert.equal(b.getLine(0).translateToString(true), 'line 87');
  assert.equal(b.getLine(14).translateToString(true), 'last');
});

test('What another device draws from: the output kept, or the screen once that output was cut', async () => {
  const entries = [[1, 'whole', false], [2, 'cut short', true], [3, 'cut, no screen', true], [4, 'not asked', true]];
  let asked = null;
  const r = await shownHistory(entries, [1, 2, 3], (ids) => { asked = ids; return { 2: ['the screen', 90, 30], 3: ['bad', 0, 30] }; });
  assert.deepEqual(asked, [2, 3]);
  assert.deepEqual([...r.output], [[1, 'whole'], [2, 'the screen'], [3, 'cut, no screen']]);
  assert.deepEqual([...r.drawn], [[2, [90, 30]]]);
  // The page doesn't answer: the output, as before.
  const failed = await shownHistory(entries, [2], () => { throw new Error('gone'); });
  assert.deepEqual([...failed.output], [[2, 'cut short']]);
  assert.equal(failed.drawn.size, 0);
  // Nothing cut: the page isn't asked.
  await shownHistory(entries, [1], () => assert.fail('asked for a screen'));
});
