import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { agentPrompt, watchSpelling } from '../src/panels/terminal-spelling.mjs';

function terminal(text, type = 'alternate') {
  const target = {
    cols: 60, rows: 10, modes: { bracketedPasteMode: true },
    buffer: { active: { type, baseY: 0, viewportY: 0, cursorY: 2, cursorX: text.length,
      getLine: row => row === 2 ? {
        translateToString: () => text, getCell: col => ({ getWidth: () => 1, getChars: () => text[col] || '' }),
      } : undefined,
    } },
  };
  for (const name of ['Data', 'WriteParsed', 'Scroll', 'Resize']) target['on' + name] = fn => { target[name] = fn; };
  return target;
}

function element() {
  return { children: [], style: {}, setAttribute() {}, append(child) { this.children.push(child); },
    replaceChildren() { this.children.length = 0; }, ownerDocument: { createElement: element } };
}

test('recognizes agent draft ranges without treating shell input as an agent prompt', () => {
  assert.equal(agentPrompt(terminal('PS C:\\test> npm run test', 'normal')), null);
  assert.equal(agentPrompt(terminal('❯ npm run test', 'normal')), null);
  assert.equal(agentPrompt(terminal('> npm run test')), null);
  assert.deepEqual(agentPrompt(terminal('› help miispeled')), { top: 2, bottom: 2, startCol: 2, wrappedCol: 0 });
  assert.deepEqual(agentPrompt(terminal('❯ help miispeled', 'normal'), { top: 2, bottom: 2, startCol: 2 }),
    { top: 2, bottom: 2, startCol: 2, wrappedCol: 2 });
});

test('underlines only a misspelled draft word and clears the underline on submit', async () => {
  const term = terminal('› fix miispeled src/file.js');
  const screen = element();
  const checked = [];
  watchSpelling(term, screen, () => agentPrompt(term), async () => word => { checked.push(word); return word === 'miispeled'; });
  term.Data('d');
  await delay(200);
  const layer = screen.children[0];
  assert.deepEqual(checked, ['fix', 'miispeled']);
  assert.equal(layer.children.length, 1);
  assert.equal(layer.children[0].className, 'terminal-spelling');
  assert.equal(layer.children[0].style.top, '20%');
  term.Data('\r');
  assert.equal(layer.children.length, 0);
});
