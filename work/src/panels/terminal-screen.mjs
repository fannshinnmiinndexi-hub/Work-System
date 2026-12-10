// A terminal as it shows now, as text that draws it again in an empty terminal of the same size: its
// lines (the scrollback's last ones, then the screen), each cell's character and look, the cursor and
// the input modes. For Work Chat Android (src/phone.js phoneHost screens): a phone opening a
// conversation that already runs got the last 64 KB of its output, which a Claude Code drawing in
// place (2.1.341) had long left: its box's ─── rules, drawn once, weren't in it, so the phone's Chat
// found no box and sent nothing, and there was nothing to scroll back to (her report, 2026-12-10).
const LINES = 5000; // the panel's scrollback (terminal.js)

const color = (rgb, palette, c, base) => {
  if (rgb) return `;${base}8;2;${(c >> 16) & 255};${(c >> 8) & 255};${c & 255}`;
  if (!palette) return '';
  if (c < 8) return `;${base}${c}`;
  if (c < 16) return `;${base === 3 ? 9 : 10}${c - 8}`;
  return `;${base}8;5;${c}`;
};

const look = (c) =>
  (c.isBold() ? ';1' : '') + (c.isDim() ? ';2' : '') + (c.isItalic() ? ';3' : '') + (c.isUnderline() ? ';4' : '') +
  (c.isBlink() ? ';5' : '') + (c.isInverse() ? ';7' : '') + (c.isInvisible() ? ';8' : '') + (c.isStrikethrough() ? ';9' : '') +
  (c.isOverline?.() ? ';53' : '') +
  color(c.isFgRGB(), c.isFgPalette(), c.getFgColor(), 3) + color(c.isBgRGB(), c.isBgPalette(), c.getBgColor(), 4);

// A blank cell that draws nothing: a line's end needs no more.
const blank = (c) => !c.getChars() && c.isBgDefault() && !c.isInverse();

function lines(buffer, cols, from, out) {
  let style = '';
  for (let y = from; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    if (y > from && !line.isWrapped) { if (style) out.push('\x1b[0m'); style = ''; out.push('\r\n'); }
    // A line that goes on in the next (wrapped) is written whole: its last cell wraps the next one on.
    const next = buffer.getLine(y + 1);
    let end = Math.min(cols, line.length);
    if (!next?.isWrapped) while (end > 0 && blank(line.getCell(end - 1))) end--;
    for (let x = 0; x < end; x++) {
      const c = line.getCell(x);
      if (!c || c.getWidth() === 0) continue; // a wide character's second half
      const s = look(c);
      if (s !== style) { out.push(`\x1b[0${s}m`); style = s; }
      out.push(c.getChars() || ' ');
    }
  }
  out.push('\x1b[0m');
}

const at = (b) => `\x1b[${b.cursorY + 1};${b.cursorX + 1}H`;

export function screenText(term, limit = LINES) {
  const out = [], normal = term.buffer.normal, active = term.buffer.active;
  lines(normal, term.cols, Math.max(0, normal.length - term.rows - limit), out);
  out.push(at(normal));
  if (active.type === 'alternate') { out.push('\x1b[?1049h\x1b[H\x1b[2J'); lines(active, term.cols, 0, out); out.push(at(active)); }
  const m = term.modes, core = term._core;
  if (m.applicationCursorKeysMode) out.push('\x1b[?1h');
  if (m.applicationKeypadMode) out.push('\x1b=');
  if (m.insertMode) out.push('\x1b[4h');
  if (m.wraparoundMode === false) out.push('\x1b[?7l');
  if (m.bracketedPasteMode) out.push('\x1b[?2004h');
  if (m.sendFocusMode) out.push('\x1b[?1004h');
  const mouse = { x10: 9, vt200: 1000, drag: 1002, any: 1003 }[m.mouseTrackingMode];
  if (mouse) out.push(`\x1b[?${mouse}h`, core?.coreMouseService?.activeEncoding === 'DEFAULT' ? '' : '\x1b[?1006h');
  if (core?.coreService?.isCursorHidden) out.push('\x1b[?25l');
  return out.join('');
}
