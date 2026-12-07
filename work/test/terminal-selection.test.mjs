import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectedOutput, trimSelection } from '../src/panels/terminal-selection.js';

function selection(text, rows, start = { x: 0, y: 0 }) {
  return {
    getSelection: () => text,
    getSelectionPosition: () => ({ start, end: { x: 5, y: rows.length - 1 } }),
    buffer: { active: { length: rows.length, getLine: y => {
      const [line, wrapped, dim] = rows[y] || [];
      return line === undefined ? undefined : {
        translateToString: (_, a, b) => line.slice(a, b), isWrapped: !!wrapped,
        getCell: () => ({ isDim: () => !!dim }),
      };
    } } },
  };
}

test('drops a repeated left transcript rail without touching indentation or inline pipes', () => {
  const rows = [['  ▎ first  '], ['  ▎'], ['  ▎\u00a0  second | third  '], ['| shell']];
  assert.equal(selectedOutput(selection('  ▎ first  \r\n  ▎\r\n  ▎   second | third  \r\n| shell', rows)),
    'first\n\n  second | third\n| shell');
  assert.equal(selectedOutput(selection('▎ first\n  ▎', rows.slice(0, 2), { x: 2, y: 0 })), 'first\n');
});

test('keeps a literal vertical bar inside a line or an isolated line-drawing character', () => {
  assert.equal(selectedOutput(selection('▎ inside', [['body ▎ inside']], { x: 5, y: 0 })), '▎ inside');
  assert.equal(selectedOutput(selection('▎ literal', [['▎ literal']])), '▎ literal');
  assert.equal(selectedOutput(selection('│ literal\n│ second', [['│ literal'], ['│ second']])), '│ literal\n│ second');
});

test('keeps xterm wraps and handles a one-line dim rail', () => {
  const rows = [['  ▎ first '], ['wrap', true], ['  ▎ second']];
  assert.equal(selectedOutput(selection('  ▎ first wrap\n  ▎ second', rows)), 'first wrap\nsecond');
  assert.equal(selectedOutput(selection('  ▎ single', [['  ▎ single', false, true]])), 'single');
  assert.equal(trimSelection('│ literal \r\n  next  '), '│ literal\n  next');
});
