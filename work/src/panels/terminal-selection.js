// Keep xterm's logical selection (including words, wide cells and wraps); strip
// only the indented ▎ rail that the CLI draws beside a quoted block.
const rail = /^( {0,8})▎(?:[ \u00a0]|$)/u;
export const trimSelection = text => text.split(/\r?\n/).map(line => line.trimEnd()).join('\n');

export function selectedOutput(term) {
  const raw = term.getSelection();
  const selection = term.getSelectionPosition();
  if (!selection) return trimSelection(raw);
  const { start, end } = selection;
  const buffer = term.buffer.active;
  const lines = raw.split(/\r?\n/);
  const rows = [];
  for (let y = start.y; y <= end.y; y++) {
    const line = buffer.getLine(y);
    if (!line) return trimSelection(raw);
    if (y === start.y || !line.isWrapped) rows.push(y);
  }
  // The shape is different for rectangular selections spanning wrapped rows.
  if (rows.length !== lines.length) return trimSelection(raw);

  function marker(y) {
    const line = buffer.getLine(y);
    return line && !line.isWrapped && line.translateToString(false, 0, 10).match(rail);
  }
  function neighbor(y, step) {
    for (let row = y + step; row >= 0 && row < buffer.length; row += step) {
      if (!buffer.getLine(row)?.isWrapped) return marker(row);
    }
  }
  return lines.map((text, i) => {
    const y = rows[i], match = marker(y);
    const first = i === 0 ? start.x : 0;
    if (!match || first > match[1].length) return text.trimEnd();
    const prefix = match[0].slice(first).replace('\u00a0', ' ');
    if (!(text.startsWith(prefix) || text === prefix.trimEnd())) return text.trimEnd();
    // Repeated rails at the same indent are decorations. A dim rail can
    // also mark a one-line quote; don't strip ordinary text containing ▎.
    if (neighbor(y, -1)?.[1] !== match[1] && neighbor(y, 1)?.[1] !== match[1]
        && !buffer.getLine(y).getCell(match[1].length)?.isDim()) return text.trimEnd();
    return text.slice(prefix.length).trimEnd();
  }).join('\n');
}
