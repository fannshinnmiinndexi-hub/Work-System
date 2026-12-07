const WORD = /^[("“]*([\p{Script=Latin}][\p{Script=Latin}\p{M}'’]{2,79})[.,!?;:)"”]*$/u;

export function agentPrompt(term, box) {
  if (!term.modes.bracketedPasteMode) return null;
  const buffer = term.buffer.active;
  const row = buffer.baseY + buffer.cursorY;
  if (box && row >= box.top && row <= box.bottom && buffer.cursorX >= box.startCol) {
    return box.empty ? null : { top: box.top, bottom: box.bottom, startCol: box.startCol, wrappedCol: box.startCol };
  }
  let top = row;
  while (top > buffer.viewportY && buffer.getLine(top)?.isWrapped) top--;
  const line = buffer.getLine(top)?.translateToString(true) || '';
  // Codex starts its composer with ›. Accept Claude's standalone mark only
  // in the alternate screen, since customized shells also use it.
  const leading = (buffer.type === 'alternate' ? /^\s*[›❯]\s/ : /^\s*›\s/).exec(line);
  if (!leading || (top === row && buffer.cursorX < leading[0].length)) return null;
  let bottom = row;
  while (bottom < buffer.viewportY + term.rows - 1 && buffer.getLine(bottom + 1)?.isWrapped) bottom++;
  return { top, bottom, startCol: leading[0].length, wrappedCol: 0 };
}

function draftWords(term, area) {
  const words = [];
  for (let row = area.top; row <= Math.min(area.bottom, area.top + 15); row++) {
    const line = term.buffer.active.getLine(row);
    if (!line) break;
    const start = row === area.top ? area.startCol : area.wrappedCol;
    let text = '';
    const columns = [];
    for (let col = start; col < term.cols; col++) {
      const cell = line.getCell(col);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      for (let index = 0; index < chars.length; index++) columns.push(col);
    }
    for (const part of text.matchAll(/\S+/g)) {
      const match = WORD.exec(part[0]);
      if (!match || /[a-z][A-Z]/.test(match[1])) continue;
      const first = part.index + part[0].indexOf(match[1]);
      const last = first + match[1].length - 1;
      words.push({ row, column: columns[first], width: columns[last] - columns[first] + 1, word: match[1] });
    }
  }
  return words;
}

export function watchSpelling(term, screen, prompt, loadDictionary) {
  let typing = false, timer, previous = '';
  const layer = screen.ownerDocument.createElement('div');
  layer.className = 'terminal-spelling-layer';
  layer.setAttribute('aria-hidden', 'true');
  screen.append(layer);
  const clear = () => { layer.replaceChildren(); previous = ''; };
  const reset = () => { typing = false; clearTimeout(timer); timer = undefined; clear(); };
  const check = async () => {
    timer = undefined;
    const area = prompt();
    if (!area) { reset(); return; }
    const words = draftWords(term, area);
    const { viewportY } = term.buffer.active;
    const fingerprint = JSON.stringify([term.cols, term.rows, viewportY, words]);
    if (fingerprint === previous) return;
    clear();
    previous = fingerprint;
    if (!words.length) return;
    const misspelled = await loadDictionary();
    if (!misspelled || previous !== fingerprint) return;
    layer.replaceChildren();
    for (const { row, column, width, word } of words) {
      if (row < viewportY || row >= viewportY + term.rows || !misspelled(word)) continue;
      const mark = screen.ownerDocument.createElement('span');
      mark.className = 'terminal-spelling';
      mark.style.left = (column / term.cols * 100) + '%';
      mark.style.top = ((row - viewportY) / term.rows * 100) + '%';
      mark.style.width = (width / term.cols * 100) + '%';
      mark.style.height = (100 / term.rows) + '%';
      layer.append(mark);
    }
  };
  const schedule = () => {
    if (typing && !timer) timer = setTimeout(check, 180);
  };
  term.onData(data => {
    if (data.startsWith('\x1b[200~')) {
      if (term.modes.bracketedPasteMode && /[\p{Script=Latin}]/u.test(data)) typing = true;
      schedule();
      return;
    }
    if (/[\r\n\u0003\u0004]/.test(data)) { reset(); return; }
    if (!typing && term.modes.bracketedPasteMode && /[\p{Script=Latin}]/u.test(data) && !data.includes('\x1b')) typing = true;
    schedule();
  });
  term.onWriteParsed(schedule);
  term.onScroll(schedule);
  term.onResize(schedule);
  term.buffer.onBufferChange?.(reset);
  return reset;
}
