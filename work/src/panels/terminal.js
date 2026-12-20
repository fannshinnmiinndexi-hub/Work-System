import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { h, icon, iconButton, popupMenu } from '../icons.js';
import { middleClose } from '../tab-close.js';
import { openClaudeManager } from './claude-manager.js';
import { selectedOutput, trimSelection } from './terminal-selection.js';
import { terminalNotification } from './terminal-notification.mjs';
import { screenText } from './terminal-screen.mjs';
import { agentPrompt, watchSpelling } from './terminal-spelling.mjs';

const THEME = {
  background: '#ffffff', foreground: '#1f1f1e', cursor: '#2f6fec', cursorAccent: '#ffffff',
  selectionBackground: '#cfe0ff', black: '#1f1f1e', red: '#c4332b', green: '#2f8a3e', yellow: '#9a6a00',
  blue: '#2f5fd0', magenta: '#a23fb0', cyan: '#18809a', white: '#d8d8d4', brightBlack: '#6e6e6a', brightRed: '#e0473e',
  brightGreen: '#3aa54d', brightYellow: '#b88400', brightBlue: '#4579f0', brightMagenta: '#bd55cc', brightCyan: '#1f9cb8', brightWhite: '#f4f4f2',
};

let dictionary;
const loadDictionary = () => dictionary ??= import('./terminal-dictionary.js').then(module => module.misspelled).catch(error => {
  console.error('Could not load the terminal dictionary', error);
  return null;
});
// The command a side chat runs in its new tab. The selected text is quoted into its input once it is ready.
const SIDE_CHAT_COMMAND = 'claude-minimal';

// Selected terminal text as a Markdown quote: drops trailing spaces, Claude Code's bullet marks and the shared indent.
export function quoteText(s) {
  let lines = s.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, '').replace(/^(\s*)[●⎿]\s?/, '$1'));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return '';
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return lines.map((l) => ('> ' + l.slice(indent)).trimEnd()).join('\n') + '\n\n';
}

const DARK_THEME = { ...THEME, background: '#1e1e1e', foreground: '#e5e5e3', cursor: '#a5c8ff', cursorAccent: '#1e1e1e', selectionBackground: '#41516a', black: '#252525', white: '#dededb', brightWhite: '#ffffff' };

// Light: Work's original terminal colours. Dark: the Clean background, text and cursor.
const long = (c) => (/^#[0-9a-f]{3}$/i.test(c) ? '#' + [...c.slice(1)].map((x) => x + x).join('') : c);
function themed(dark) {
  if (!dark) return THEME;
  const css = getComputedStyle(document.documentElement);
  const v = (name) => long(css.getPropertyValue(name).trim());
  const bg = v('--bg');
  if (!/^#[0-9a-f]{6}$/i.test(bg)) return DARK_THEME;
  return { ...DARK_THEME, background: bg, foreground: v('--fg'), cursor: v('--accent'), cursorAccent: bg, selectionBackground: v('--accent') + '55' };
}

export class TerminalPanel {
  constructor(app) {
    this.app = app;
    this.terms = []; // the panel's tabs: {id, ptyId, term, fit, el, title, exited}
    // Chat's Claude Code, in the background: never a tab here, so closing the panel's tabs never
    // cuts a conversation. Their elements live in Chat's terminal pop-up (add with opts.host).
    this.background = [];
    this.active = null;
    this.seq = 0;
    this.tabStrip = h('div.ptabs');
    this.headerEl = h('div.phead', null,
      this.tabStrip,
      iconButton('plus', 'New terminal', () => this.add(), { cls: 'add-btn' }),
      h('div.phead-spacer'),
      iconButton('mic', 'Dictate (Windows voice typing, Win+H)', () => this.dictate()),
      iconButton('ellipsis', 'More', (_e, b) => this.menu(b)),
      iconButton('maximize', 'Maximize panel', () => app.toggleMaximize('terminal')),
      iconButton('x', 'Close panel', () => app.closePanelFaded('terminal')),
    );
    this.stack = h('div.term-stack');
    this.selBar = this.makeSelBar();
    this.stack.append(this.selBar);
    this.bodyEl = h('div.panel-body.term-body', null, this.stack);
    window.cw.pty.onData((id, d) => {
      const t = this.byPty(id);
      if (t) { t.lastData = Date.now(); t.term.write(d); }
    });
    window.cw.pty.onExit((id, code) => {
      const t = this.byPty(id);
      if (t) { t.exited = true; t.clearSpelling(); t.term.write(`\r\n\x1b[90m[process exited with code ${code} — press Enter to restart]\x1b[0m\r\n`); this.app.chat?.onTerminalGone(t); }
    });
    window.cw.pty.onOpen(id => {
      const tab = this.byPty(id);
      if (!tab) return;
      if (tab.chatId && this.app.chat?.openFromAlert(tab)) return; // a Chat conversation's alert opens the conversation
      if (tab.bg) return;
      this.app.showPanel('terminal'); // beside Chat, if Chat is on
      this.app.api.getPanel('terminal').api.setActive();
      this.activate(tab);
    });
    // Main shows the pop-up only when she isn't looking (the real window's focus); then it rings here.
    window.cw.pty.onRing?.(kind => this.app.chat?.ring(kind));
    new ResizeObserver(() => this.fitActive()).observe(this.stack);
  }

  // A terminal's alert: Work's pop-up, by Chat's Notifications setting. Main decides whether she's
  // looking (the window's own focus, which the page's can't tell: a browser page may have it) and,
  // if it shows one, asks for Chat's sound (onRing).
  alert(t, kind, inView) {
    const chat = this.app.chat;
    if (chat && !chat.wants(kind)) return;
    window.cw.pty.notify(t.ptyId, t.title, kind, inView);
    if (kind === 'permission') this.awaitAnswer(t);
  }

  // The pop-up for an agent that waits stays until she has answered it or looks at it (Chat's
  // conversations too: chat.js alert). A question once seen on the screen and gone is answered.
  awaitAnswer(t) {
    this.waits ||= new Map();
    this.waits.set(t, { asked: false });
    this.waitTimer ||= setInterval(() => {
      const chat = this.app.chat;
      for (const [x, w] of this.waits) {
        const asking = chat.askingOn(x), looking = x.chatId ? chat.inView(x) : this.inView(x);
        if (asking) w.asked = true;
        const over = x.exited || !this.owns(x) || (w.asked && !asking);
        if (over) this.waitOver(x);
        else if (looking) window.cw.pty.answered(x.ptyId, true); // main: only if she is in this window
        else if (x.chatId && this.app.phoneHost?.looking(x.chatId)) window.cw.pty.answered(x.ptyId, false); // on her phone
      }
    }, 1000);
  }
  waitOver(t) {
    if (!this.waits?.delete(t)) return;
    if (t.ptyId) window.cw.pty.answered(t.ptyId, false);
    if (!this.waits.size) { clearInterval(this.waitTimer); this.waitTimer = null; }
  }
  inView(t) {
    return this.active === t && t.el.getClientRects().length > 0
      && (t.el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true);
  }

  byPty(id) { return this.terms.find((x) => x.ptyId === id) || this.background.find((x) => x.ptyId === id); }
  // Each terminal asked for, by its ID, as it shows here, to draw again on another device (Work
  // Remote's PC in control, the phone): { [ptyId]: [text, cols, rows] } (terminal-screen.mjs). One not
  // here, or still being drawn, isn't in it.
  screens(ids) {
    const out = {};
    for (const id of Array.isArray(ids) ? ids : []) {
      const t = Number.isSafeInteger(id) && this.byPty(id);
      if (t && !t.hydrating) out[id] = [screenText(t.term), t.term.cols, t.term.rows];
    }
    return out;
  }
  // A tab of the panel's or one of Chat's, still open.
  owns(t) { return this.terms.includes(t) || this.background.includes(t); }

  menu(anchor) {
    const phone = !!this.app.phoneUI; // a terminal there is a shell of the PC's; Claude Code is Chat's
    popupMenu(anchor, [
      ...(phone ? [] : [{ label: 'Claude Code manager…', icon: 'sliders', action: () => openClaudeManager(this.app, config => this.add({
        title: 'Claude' + (config.preset === 'full' ? '' : ' · ' + config.preset),
        claudeSession: true,
        launch: size => window.cw.claudeManager.launch(config, size),
      }), config => this.app.launchInChat(config)) }, '-']),
      { label: 'New terminal', icon: 'plus', action: () => this.add() },
      { label: 'Clear', icon: 'trash', action: () => this.active?.term.clear(), disabled: !this.active },
      { label: 'Restart shell', icon: 'refresh', action: () => this.restart(this.active), disabled: !this.active },
      { label: 'Kill terminal', icon: 'x', action: () => this.active && this.remove(this.active), disabled: !this.active },
    ]);
  }

  // Voice typing goes to the focused field, so focus the terminal first.
  async dictate() {
    if (!this.active) return;
    this.active.term.focus();
    if (!(await window.cw.app.dictate())) this.app.toast('Voice typing could not start. Try Win+H.');
  }

  // ---------- selection toolbar: Copy, Quote, Side chat ----------
  makeSelBar() {
    const btn = (label, title, fn) => h('button.sel-btn', { text: label, title, onmousedown: (e) => e.preventDefault(), onclick: (e) => { e.stopPropagation(); fn(); } });
    return h('div.sel-bar', null,
      btn('Copy', 'Copy the selection', () => this.copySel()),
      h('span.sel-sep'),
      btn('Quote', 'Put the selection into the input as a quote', () => this.quoteSel()),
      h('span.sel-sep'),
      btn('Side chat', `Open ${SIDE_CHAT_COMMAND} in a new tab with the selection quoted`, () => this.sideChat()),
    );
  }

  showSelBar(t, e) {
    if (t !== this.active || !t.term.hasSelection() || !selectedOutput(t.term).trim()) return this.hideSelBar();
    const r = this.stack.getBoundingClientRect(), bar = this.selBar;
    bar.classList.add('show');
    const w = bar.offsetWidth, hgt = bar.offsetHeight;
    let x = e.clientX - r.left - w / 2, y = e.clientY - r.top - hgt - 14;
    if (y < 4) y = e.clientY - r.top + 18;
    y = Math.max(4, Math.min(y, r.height - hgt - 4)); // a short terminal: still inside it
    x = Math.max(4, Math.min(x, r.width - w - 4));
    bar.style.left = `${x}px`; bar.style.top = `${y}px`;
  }

  hideSelBar() { this.selBar.classList.remove('show'); }

  // ---------- Claude Code's input box: text-box editing ----------
  // The box is the rows between the last two ─── rules on screen. When the text is taller than the box, Claude Code
  // scrolls it and writes "↑ N more" / "↓ N more" into the rules. Positions are kept as { line, col }, where line counts
  // from the top of the whole input (hidden lines included), so they stay right while the box shrinks or scrolls.
  // Claude Code puts the terminal cursor at its caret, so edits move it with arrow keys and read back where it went.
  findInput(t) {
    const term = t.term, b = term.buffer.active;
    const text = (i) => b.getLine(i)?.translateToString(true) ?? '';
    const isRule = (i) => /^\s*─{3,}/.test(text(i));
    let bottomRule = -1;
    for (let i = b.viewportY + term.rows - 1; i >= b.viewportY; i--) if (isRule(i)) { bottomRule = i; break; }
    if (bottomRule < 0) return null;
    let topRule = -1;
    for (let i = bottomRule - 1; i >= b.viewportY; i--) if (isRule(i)) { topRule = i; break; }
    if (topRule < 0 || bottomRule - topRule < 2) return null;
    const top = topRule + 1, m = text(top).match(/^(\s*)[❯>]\s/); // \s: Claude Code puts a no-break space after the mark
    const above = Number(text(topRule).match(/↑\s*(\d+)/)?.[1] || 0), below = Number(text(bottomRule).match(/↓\s*(\d+)/)?.[1] || 0);
    if (!m && !above) return null; // not an input box
    const startCol = m ? m[0].length : 2;
    let bottom = bottomRule - 1;
    while (bottom > top && this.lineEnd(t, bottom) <= startCol) bottom--; // blank rows under the text
    let empty = false;
    if (m && !above && bottom === top) { // a lone first row: empty if it only holds the dim placeholder
      const line = b.getLine(top); let c = null;
      for (let x = startCol; x < term.cols; x++) { const cell = line.getCell(x); if (cell?.getChars().trim()) { c = cell; break; } }
      empty = !c || !!c.isDim();
    }
    return { top, bottom, startCol, empty, above, below };
  }

  toLine(box, row) { return box.above + row - box.top; }
  toRow(box, line) { return line - box.above + box.top; }

  lineEnd(t, row) {
    const line = t.term.buffer.active.getLine(row); if (!line) return 0;
    for (let x = t.term.cols - 1; x >= 0; x--) { const c = line.getCell(x); if (c && c.getChars().trim()) return x + Math.max(1, c.getWidth()); }
    return 0;
  }

  // Characters between two columns of a row (a wide character takes two cells but is one character).
  charsBetween(t, row, c1, c2) {
    const line = t.term.buffer.active.getLine(row); let n = 0;
    for (let x = Math.min(c1, c2); x < Math.max(c1, c2); x++) { const c = line?.getCell(x); if (!c || c.getWidth() > 0) n++; }
    return n;
  }

  caret(t) { const b = t.term.buffer.active; return { row: b.baseY + b.cursorY, col: b.cursorX }; }

  // A finger on a touch screen (Work Chat Android, her report 2026-12-07: "Terminal on the phone cannot be
  // scrolled up"; again 2026-12-10 for Chat's own): xterm has no touch scrolling of its own. A swipe scrolls what the terminal showed
  // before, and goes on a little after a flick; in a full-screen program (the alternate screen: less,
  // an editor) it is the mouse wheel's, which xterm gives the program. A tap still focuses it.
  touchScroll(t) {
    const { term, el } = t;
    let y = null, rest = 0, moved = false, v = 0, last = 0, glide = 0;
    const cell = () => (el.querySelector('.xterm-screen')?.clientHeight || 0) / Math.max(1, term.rows) || 16;
    const by = (px) => {
      if (term.buffer.active.type === 'alternate') {
        const screen = el.querySelector('.xterm-screen');
        screen?.dispatchEvent(new WheelEvent('wheel', { deltaY: px, deltaMode: 0, bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
        return;
      }
      rest += px;
      const lines = Math.trunc(rest / cell());
      if (lines) { term.scrollLines(lines); rest -= lines * cell(); }
    };
    el.addEventListener('touchstart', (e) => {
      cancelAnimationFrame(glide);
      if (e.touches.length !== 1) { y = null; return; }
      y = e.touches[0].clientY; rest = 0; moved = false; v = 0; last = performance.now();
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (y == null || e.touches.length !== 1) return;
      const now = e.touches[0].clientY, dy = y - now;
      if (!moved && Math.abs(dy) < 6) return;
      moved = true;
      e.preventDefault(); // the page itself stays put
      const at = performance.now();
      v = dy / Math.max(1, at - last); last = at;
      y = now;
      by(dy);
    }, { passive: false });
    const lift = () => {
      if (y == null) return;
      y = null;
      if (!moved || Math.abs(v) < 0.2) return;
      let prev = performance.now();
      const step = (at) => {
        const dt = at - prev; prev = at;
        v *= Math.pow(0.995, dt);
        if (Math.abs(v) < 0.05 || !this.owns(t)) return;
        by(v * dt);
        glide = requestAnimationFrame(step);
      };
      glide = requestAnimationFrame(step);
    };
    el.addEventListener('touchend', lift, { passive: true });
    el.addEventListener('touchcancel', () => { y = null; }, { passive: true });
  }

  cellAt(t, clientX, clientY) {
    const s = t.el.querySelector('.xterm-screen').getBoundingClientRect();
    return { row: t.term.buffer.active.viewportY + Math.floor((clientY - s.top) / (s.height / t.term.rows)), col: Math.floor((clientX - s.left) / (s.width / t.term.cols)) };
  }

  // The selection inside the box as { start, end } in input lines, clamped to the text; null if there is none.
  selInBox(t, box) {
    const p = t.term.getSelectionPosition(); if (!p || !box || box.empty) return null;
    if (p.end.y < box.top || p.start.y > box.bottom) return null;
    const clamp = ({ row, col }) => {
      if (row < box.top) return { row: box.top, col: box.startCol };
      if (row > box.bottom) return { row: box.bottom, col: this.lineEnd(t, box.bottom) };
      return { row, col: Math.max(box.startCol, Math.min(col, this.lineEnd(t, row))) };
    };
    const s = clamp({ row: p.start.y, col: p.start.x }), e = clamp({ row: p.end.y, col: p.end.x });
    if (s.row === e.row && s.col >= e.col) return null;
    return { start: { line: this.toLine(box, s.row), col: s.col }, end: { line: this.toLine(box, e.row), col: e.col } };
  }

  selectRange(t, a, b) {
    const [s, e] = (a.row < b.row || (a.row === b.row && a.col <= b.col)) ? [a, b] : [b, a];
    if (s.row === e.row && s.col === e.col) { t.term.clearSelection(); return; }
    t.term.select(s.col, s.row, (e.row - s.row) * t.term.cols + e.col - s.col);
  }

  // Writes keys and waits until the screen changes (caret or box), or a short timeout; returns whether it changed.
  async sendWait(t, data) {
    const sig = () => { const c = this.caret(t), bx = this.findInput(t); return `${c.row},${c.col},${bx?.top},${bx?.above},${bx?.bottom}`; };
    const before = sig();
    window.cw.pty.write(t.ptyId, data);
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 12));
      if (sig() !== before) { await new Promise((r) => setTimeout(r, 20)); return true; }
    }
    return false;
  }

  // Where the caret is, in input lines; null if the box is gone.
  caretPos(t) {
    const box = this.findInput(t); if (!box) return null;
    const c = this.caret(t);
    return { box, row: c.row, line: this.toLine(box, c.row), col: c.col };
  }

  async moveCaretTo(t, target) {
    const L = '\x1b[D', R = '\x1b[C';
    for (let i = 0; i < 400; i++) {
      const cur = this.caretPos(t); if (!cur) return false;
      if (cur.line === target.line && cur.col === target.col) return true;
      let keys;
      if (cur.line === target.line) keys = (target.col > cur.col ? R : L).repeat(Math.max(1, this.charsBetween(t, cur.row, cur.col, target.col)));
      else if (cur.line < target.line) keys = R.repeat(this.charsBetween(t, cur.row, cur.col, this.lineEnd(t, cur.row)) + 1);
      else keys = L.repeat(this.charsBetween(t, cur.row, cur.box.startCol, cur.col) + 1);
      if (!(await this.sendWait(t, keys))) return false;
    }
    return false;
  }

  // Deletes the selected part: caret to its end, then backspaces row by row until the caret is at its start.
  async deleteSelection(t, box, then = '') {
    const sel = this.selInBox(t, box); if (!sel) return;
    t.term.clearSelection(); this.hideSelBar(); t.kbSel = null;
    await this.busy(t, async () => {
      if (!(await this.moveCaretTo(t, sel.end))) return;
      for (let i = 0; i < 400; i++) {
        const cur = this.caretPos(t); if (!cur) break;
        if (cur.line < sel.start.line || (cur.line === sel.start.line && cur.col <= sel.start.col)) break;
        const n = cur.line === sel.start.line ? this.charsBetween(t, cur.row, sel.start.col, cur.col) : this.charsBetween(t, cur.row, cur.box.startCol, cur.col);
        if (!(await this.sendWait(t, '\x7f'.repeat(Math.max(1, n))))) break;
      }
      if (then) window.cw.pty.write(t.ptyId, then);
    });
  }

  // Ctrl+A then delete: delete forward and back in chunks until Claude Code shows the empty input. Works also when
  // part of the text is scrolled out of the box.
  async clearAll(t, then = '') {
    t.term.clearSelection(); this.hideSelBar(); t.kbSel = null; t.allSel = false;
    await this.busy(t, async () => {
      for (let i = 0; i < 60; i++) {
        const box = this.findInput(t); if (!box || box.empty) break;
        await this.sendWait(t, '\x1b[3~'.repeat(400) + '\x7f'.repeat(400));
      }
      if (then) window.cw.pty.write(t.ptyId, then);
    });
  }

  // Runs an edit while holding back other input; what was typed meanwhile is sent afterwards.
  async busy(t, fn) {
    if (t.busy) return;
    t.busy = true; t.pending = '';
    try { await fn(); } finally { t.busy = false; if (t.pending && t.ptyId) window.cw.pty.write(t.ptyId, t.pending); t.pending = ''; }
  }

  // Shift+Left/Right/Home/End select from the caret, like a text box (within the rows on screen).
  extendSelection(t, box, key) {
    const sel = this.selInBox(t, box);
    const start = (t.kbSel && sel) ? t.kbSel : { anchor: this.caret(t), focus: this.caret(t) };
    const anchor = start.anchor, focus = { ...start.focus };
    const line = (r) => t.term.buffer.active.getLine(r);
    if (key === 'ArrowLeft') {
      if (focus.col > box.startCol) { focus.col--; while (focus.col > box.startCol && line(focus.row)?.getCell(focus.col)?.getWidth() === 0) focus.col--; }
      else if (focus.row > box.top) { focus.row--; focus.col = this.lineEnd(t, focus.row); }
    } else if (key === 'ArrowRight') {
      if (focus.col < this.lineEnd(t, focus.row)) focus.col += Math.max(1, line(focus.row)?.getCell(focus.col)?.getWidth() || 1);
      else if (focus.row < box.bottom) { focus.row++; focus.col = box.startCol; }
    } else if (key === 'Home') focus.col = box.startCol;
    else if (key === 'End') focus.col = this.lineEnd(t, focus.row);
    this.selectRange(t, anchor, focus);
    t.kbSel = { anchor, focus }; t.allSel = false;
  }

  // Click in the input: put the caret there.
  placeCaret(t, cell) {
    const box = this.findInput(t);
    if (!box || box.empty || cell.row < box.top || cell.row > box.bottom) return;
    const target = { line: this.toLine(box, cell.row), col: Math.max(box.startCol, Math.min(cell.col, this.lineEnd(t, cell.row))) };
    this.busy(t, () => this.moveCaretTo(t, target));
  }

  // Editing keys for an agent's input (programs with bracketed paste on). Returns true if the key was handled.
  editKey(t, e) {
    const term = t.term, k = e.key.toLowerCase(), ctrl = e.ctrlKey && !e.altKey && !e.metaKey, plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (!term.modes.bracketedPasteMode || !t.ptyId) return false;
    if (t.busy) return false; // the key goes through onData, which holds it until the edit is done
    const send = (d) => { window.cw.pty.write(t.ptyId, d); return true; };
    if (e.key === 'Enter' && e.shiftKey && plain) return send('\x1b\r'); // new line (Alt+Enter, which Claude Code reads)
    const box = this.findInput(t);
    if (!box) return false;
    if (ctrl && !e.shiftKey && k === 'a') {
      if (box.empty) return true;
      const a = { row: box.top, col: box.startCol }, b = { row: box.bottom, col: this.lineEnd(t, box.bottom) };
      this.selectRange(t, a, b); t.kbSel = { anchor: a, focus: b }; t.allSel = true;
      const s = t.el.querySelector('.xterm-screen').getBoundingClientRect();
      this.showSelBar(t, { clientX: s.left + (box.startCol + 12) * (s.width / term.cols), clientY: s.top + (box.top - term.buffer.active.viewportY) * (s.height / term.rows) });
      if (box.above || box.below) this.app.toast('All selected. Lines scrolled out of the box are not shown, so Copy and Quote take only the visible part.');
      return true;
    }
    if (t.allSel && !term.hasSelection()) t.allSel = false;
    const sel = t.allSel || this.selInBox(t, box);
    if (sel) {
      const del = (then) => (t.allSel ? this.clearAll(t, then) : this.deleteSelection(t, box, then));
      if (plain && (e.key === 'Backspace' || e.key === 'Delete')) { del(''); return true; }
      if (ctrl && !e.shiftKey && k === 'x') { navigator.clipboard.writeText(trimSelection(term.getSelection())); del(''); return true; }
      if (e.key.length === 1 && plain) { del(e.key); return true; }
    }
    if (e.shiftKey && plain && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && !box.empty) { this.extendSelection(t, box, e.key); return true; }
    if (ctrl && !e.shiftKey) {
      if (e.key === 'Backspace') return send('\x17');      // delete the word before
      if (e.key === 'Delete') return send('\x1bd');        // delete the word after
      if (e.key === 'ArrowLeft') return send('\x1bb');     // word left
      if (e.key === 'ArrowRight') return send('\x1bf');    // word right
      if (k === 'z') return send('\x1f');                  // undo
    }
    return false;
  }

  copySel() {
    const t = this.active; if (!t?.term.hasSelection()) return;
    navigator.clipboard.writeText(selectedOutput(t.term));
    t.term.clearSelection(); this.hideSelBar(); t.term.focus();
  }

  // Paste only into a program that takes bracketed paste (Claude Code, PSReadLine), so the lines can't run as commands.
  pasteQuote(t, q) {
    if (t.term.modes.bracketedPasteMode) { t.term.paste(q); return true; }
    navigator.clipboard.writeText(q);
    this.app.toast('This program can’t take a quote safely, so it is copied: paste it where you want it.');
    return false;
  }

  quoteSel() {
    const t = this.active; if (!t?.term.hasSelection()) return;
    const q = quoteText(selectedOutput(t.term));
    t.term.clearSelection(); this.hideSelBar();
    if (q) this.pasteQuote(t, q);
    t.term.focus();
  }

  async sideChat() {
    const from = this.active; if (!from?.term.hasSelection()) return;
    const q = quoteText(selectedOutput(from.term));
    from.term.clearSelection(); this.hideSelBar();
    const t = await this.add({ title: 'Side chat' });
    if (!t.ptyId) return;
    const id = t.ptyId;
    window.cw.pty.write(id, `${SIDE_CHAT_COMMAND}\r`);
    if (!q) return;
    // Wait until the agent's input is up: bracketed paste on and output quiet for a moment (gives up after 30s).
    const start = Date.now();
    while (Date.now() - start < 30000) {
      await new Promise((res) => setTimeout(res, 200));
      if (t.exited || t.ptyId !== id || !this.terms.includes(t)) return;
      const quiet = Date.now() - (t.lastData || 0) > 800;
      if (Date.now() - start > 2000 && quiet && t.term.modes.bracketedPasteMode) { t.term.paste(q); return; }
    }
    navigator.clipboard.writeText(q);
    this.app.toast('The side chat took too long to start; the quote is copied.');
  }

  // opts.host: Chat's terminal pop-up; the terminal runs in the background there, not as a tab.
  async add(opts = {}) {
    const bg = !!opts.host;
    const el = h('div.term-host');
    (bg ? opts.host : this.stack).append(el);
    const term = new Terminal({
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "DejaVu Sans Mono", "Courier New", monospace',
      fontSize: 13, lineHeight: 1.15, cursorBlink: true, cursorStyle: 'bar', theme: themed(document.body.classList.contains('dark')), allowProposedApi: true,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // chatId: the Claude Code conversation Chat shows for this tab (chat/chat.js).
    const t = { term, fit, el, bg, title: opts.title || (bg ? 'Claude' : this.terms.length ? `Terminal ${++this.seq + 1}` : 'Terminal'), ptyId: null, claudeSession: opts.claudeSession === true, launch: opts.launch, chatId: opts.chatId || null };
    if (bg) this.background.push(t);
    else {
      if (!this.terms.length) this.seq = 0;
      this.terms.push(t);
    }
    t.clearSpelling = watchSpelling(term, el.querySelector('.xterm-screen'), () => agentPrompt(term, this.findInput(t)), loadDictionary);
    // Main skips the pop-up when this terminal is in view (its tab active, the panel shown) and Work is focused.
    // Seen, not just laid out: in Chat, Work's panels keep their size but are hidden (visibility).
    for (const code of [9, 777]) term.parser.registerOscHandler(code, data => {
      const kind = terminalNotification(code, data);
      // An old alert in the output a mirror starts with (Work Remote) is not news.
      if (!kind || t.hydrating) return !!kind;
      if (kind === 'permission') t.askedAt = Date.now(); // main.js agentAsking
      else this.waitOver(t); // it went on, and finished
      // Chat's tabs: Chat decides, by its notification setting (chat.js notify).
      if (t.chatId) this.app.chat?.onTerminalAlert(t, kind);
      else if (t.ptyId) this.alert(t, kind, this.inView(t));
      return true;
    });
    term.onData((d) => {
      if (t.hydrating) return;
      // A Chat conversation's while Chat waits (Work Remote): its terminal's ID could be the host's.
      if (t.chatId && this.app.chat?.paused()) return;
      if (t.exited) { if (d === '\r') this.restart(t); return; }
      if (t.busy) { t.pending += d; return; }
      if (t.ptyId) window.cw.pty.write(t.ptyId, d);
    });
    // Long IME composition text (Chinese input) makes the browser scroll the terminal sideways; undo any such scroll.
    el.addEventListener('scroll', (e) => { if (e.target.scrollLeft && !e.target.classList?.contains('xterm-viewport')) e.target.scrollLeft = 0; }, true);
    // Programs like Claude Code turn on mouse tracking, which takes plain drags away from the terminal's own selection.
    // A left press is passed on as Shift+press, which xterm treats as "select anyway", so the selection bar works there too.
    // Mouse reports count as typing, and typing clears the selection, so while selecting (and while a selection is up)
    // moves and the release don't reach the program; the selection's own listeners on the document still get them.
    const clone = (e, type, extra = {}) => { const c = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, detail: e.detail, screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY, button: e.button, buttons: e.buttons, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, ...extra }); c.forwarded = true; return c; };
    const tracking = () => term.modes.mouseTrackingMode !== 'none';
    // Claude Code's fullscreen renderer re-sends its mouse mode while it redraws; each time xterm disables selection
    // again, which clears it. Only the first disable (tracking switched on) should clear. Uses xterm internals; skipped if they change.
    const ss = term._core?._selectionService;
    if (ss && typeof ss.disable === 'function' && '_enabled' in ss) {
      const disable = ss.disable.bind(ss);
      ss.disable = () => { if (ss._enabled) disable(); };
    }
    // The press is held until it shows what it is: moved a few pixels, a selection (as Shift+press);
    // released in place, a click, which goes to the program as it was (press, then release).
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      t.pressing = true; t.pressCell = this.cellAt(t, e.clientX, e.clientY); t.kbSel = null; t.allSel = false;
      if (e.shiftKey || e.forwarded || !tracking()) return;
      e.stopPropagation(); e.preventDefault();
      t.held = { e, target: e.target }; t.forcing = false;
    }, true);
    const startSelecting = () => {
      const { e, target } = t.held; t.held = null;
      term.clearSelection(); // a Shift+press would otherwise extend the old selection
      t.forcing = true;
      target.dispatchEvent(clone(e, 'mousedown', { shiftKey: true }));
    };
    for (const type of ['mousemove', 'mouseup']) {
      el.addEventListener(type, (e) => {
        if (e.forwarded || !tracking()) return;
        if (t.held) {
          e.stopPropagation();
          if (type === 'mousemove' && Math.hypot(e.clientX - t.held.e.clientX, e.clientY - t.held.e.clientY) > 4) { startSelecting(); document.dispatchEvent(clone(e, type)); }
          else if (type === 'mouseup') {
            const { e: down, target } = t.held; t.held = null; t.clicked = true;
            term.clearSelection();
            target.dispatchEvent(clone(down, 'mousedown'));
            e.target.dispatchEvent(clone(e, 'mouseup'));
          }
          return;
        }
        if (!(t.forcing || term.hasSelection())) return;
        e.stopPropagation();
        if (t.forcing) document.dispatchEvent(clone(e, type));
      }, true);
    }
    t.mouseup = (e) => {
      if (e.forwarded || !t.pressing) return;
      t.pressing = false;
      setTimeout(() => {
        if (!this.owns(t)) return;
        // A press released outside the terminal is neither a click nor a selection.
        const clicked = t.clicked; t.held = null; t.clicked = false;
        t.forcing = false; this.showSelBar(t, e);
        const up = this.cellAt(t, e.clientX, e.clientY);
        // A click the program took (it tracks the mouse) is its own; the caret is moved here only otherwise.
        if (!clicked && !term.hasSelection() && t.pressCell && up.row === t.pressCell.row && up.col === t.pressCell.col && term.modes.bracketedPasteMode) this.placeCaret(t, up);
      }, 0);
    };
    window.addEventListener('mouseup', t.mouseup, true); // capture: runs before the terminal's own handlers, which may stop the event
    term.onSelectionChange(() => { if (!term.hasSelection()) this.hideSelBar(); });
    term.onScroll(() => this.hideSelBar());
    this.touchScroll(t); // Chat's Claude Code terminal too (3.1.2, her report: on the phone it couldn't be scrolled up)
    term.onResize(({ cols, rows }) => t.ptyId && window.cw.pty.resize(t.ptyId, cols, rows));
    term.attachCustomKeyEventHandler((e) => {
      // Ctrl+Shift+C / Ctrl+Shift+V copy/paste; Ctrl+C copies when there is a selection.
      if (e.type !== 'keydown') return true;
      this.hideSelBar();
      const k = e.key.toLowerCase();
      if (e.ctrlKey && (e.shiftKey && k === 'c' || (!e.shiftKey && k === 'c' && term.hasSelection()))) { e.preventDefault(); navigator.clipboard.writeText(selectedOutput(term)); term.clearSelection(); return false; }
      if (e.ctrlKey && !e.altKey && !e.metaKey && k === 'v') {
        e.preventDefault();
        this.pasteClipboard(t, e.shiftKey);
        return false;
      }
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && k === 'v' && this.claudeImagePrompt(t)) {
        e.preventDefault();
        this.pasteClipboard(t, false, true);
        return false;
      }
      if (this.editKey(t, e)) { e.preventDefault(); return false; }
      return true;
    });
    if (bg) this.fitNow(t);
    else this.activate(t, !opts.mirror && opts.focus !== false);
    if (opts.mirror) {
      Object.assign(t, opts.mirror);
      // Its output at the size the other side drew it at (size: [cols, rows]; a screen of terminal-screen.mjs
      // draws right only there); refit: then at this window's own, Claude Code with it (Work Remote's PC in control).
      const at = Array.isArray(opts.size) && opts.size.every((n) => Number.isInteger(n) && n > 1) ? opts.size : null;
      if (opts.output && at && (term.cols !== at[0] || term.rows !== at[1])) term.resize(at[0], at[1]);
      if (opts.output) {
        t.hydrating = true;
        t.term.write(opts.output, () => {
          t.hydrating = false;
          if (at && opts.refit && this.owns(t)) this.fitNow(t);
        });
      }
      return t;
    }
    try { await this.spawn(t); }
    catch (error) { this.remove(t); throw error; }
    return t;
  }

  async spawn(t) {
    t.starting = true;
    t.exited = false;
    try {
      this.fitNow(t);
      const size = { cols: t.term.cols, rows: t.term.rows };
      const r = await (t.launch ? t.launch(size) : window.cw.pty.spawn({ cwd: this.app.workspace, ...size, waitForAttach: true }));
      if (!this.owns(t)) { this.killPty(t, r.id); return; }
      t.ptyId = r.id; t.exited = false;
      // On the phone, a Claude Code of Chat at the PC's size (phone-link.cjs launch), before its first
      // output: the PC's size came before the phone knew this terminal, and a screen drawn 119 wide in 80
      // columns stayed garbled, its box not found (her report, 2026-12-10: resuming from the phone is slow).
      const kept = Array.isArray(r.size) && r.size.every((n) => Number.isInteger(n) && n > 0);
      if (kept && (t.term.cols !== r.size[0] || t.term.rows !== r.size[1])) t.term.resize(r.size[0], r.size[1]);
      if (r.output) t.term.write(r.output); // on the phone: what the PC's tab showed before this one had it
      window.cw.pty.attach(r.id);
      if (!kept && (size.cols !== t.term.cols || size.rows !== t.term.rows)) window.cw.pty.resize(r.id, t.term.cols, t.term.rows);
    } catch (e) {
      if (!this.owns(t)) return;
      t.exited = true;
      if (t.launch) throw e;
      t.term.write(`\x1b[31mFailed to start shell: ${e.message || e} (press Enter to retry)\x1b[0m\r\n`);
    } finally { t.starting = false; }
  }

  claudeImagePrompt(t) {
    if (!t.term.modes.bracketedPasteMode) return false;
    // Match the live composer, not the tab title or launch mode. A regular
    // shell can start and exit Claude without changing the terminal tab.
    const b = t.term.buffer.active, row = b.baseY + b.cursorY;
    const box = this.findInput(t);
    const fullscreen = t.term.modes.mouseTrackingMode !== 'none' && b.viewportY === b.baseY;
    return !!box && (fullscreen || (row >= box.top && row <= box.bottom)) &&
      /^\s*\u276f\s/u.test(b.getLine(box.top)?.translateToString(false) || '');
  }

  async pasteClipboard(t, textOnly, altImage = false) {
    const id = t.ptyId;
    if (!id || t.exited) return;
    try {
      const claude = !textOnly && this.claudeImagePrompt(t);
      const mode = textOnly ? 'text' : altImage ? 'claude-image' : claude ? 'claude' : 'default';
      const data = await window.cw.pty.clipboard(id, mode);
      if (!data || t.exited || t.ptyId !== id || !this.owns(t) || (!t.bg && this.active !== t)) return;
      if (data.notice) {
        this.app.toast(data.notice); // Work Remote: what this paste can't carry to the host
      } else if (data.imagePath) {
        if (this.claudeImagePrompt(t)) t.term.paste('"' + data.imagePath + '"');
      } else if (data.text) {
        t.term.paste(data.text);
      } else if (data.image) {
        // Native fallback: Claude reads the clipboard on Alt+V, Codex on Ctrl+V.
        const shortcut = claude || t.claudeSession ? '\x1bv' : '\x16';
        if (t.busy) t.pending += shortcut;
        else window.cw.pty.write(id, shortcut);
      }
    } catch { this.app.toast('Could not read the terminal clipboard.'); }
  }

  // On the phone a panel terminal is the PC window's own tab: closed there too (src/phone.js).
  killPty(t, id = t.ptyId) {
    if (this.app.phoneUI && !t.bg) this.app.phoneUI.closeTerminal(id);
    else window.cw.pty.kill(id);
  }

  restart(t) {
    if (!t || t.starting || !this.owns(t)) return;
    const was = t.ptyId;
    if (was) this.killPty(t);
    t.ptyId = null;
    t.clearSpelling();
    t.term.reset();
    // Its agent's browser tabs stay with it.
    this.spawn(t).then(() => { if (was && t.ptyId && !t.chatId) this.app.browser?.ended('term:' + was, 'term:' + t.ptyId); }).catch(error => this.app.toast(error.message || String(error)));
  }

  remove(t, kill = true) {
    const list = t?.bg ? this.background : this.terms;
    const i = list.indexOf(t);
    if (i < 0) return;
    if (kill && t.ptyId) this.killPty(t);
    t.clearSpelling();
    window.removeEventListener('mouseup', t.mouseup, true);
    if (kill && t.ptyId && !t.chatId) this.app.browser?.ended('term:' + t.ptyId); // its agent's tabs stay, with no session
    t.ptyId = null;
    t.term.dispose(); t.el.remove();
    list.splice(i, 1);
    this.app.chat?.onTerminalGone(t);
    if (t.bg) return;
    if (this.active === t) { const n = this.terms[i] || this.terms[i - 1]; n ? this.activate(n) : (this.active = null, this.renderTabs()); }
    else this.renderTabs();
  }

  activate(t, focus = true) {
    this.active = t;
    this.hideSelBar();
    this.terms.forEach((x) => (x.el.style.display = x === t ? '' : 'none'));
    this.renderTabs();
    this.app.browser?.follow(); // its agent's browser, if it has one
    requestAnimationFrame(() => { if (this.active === t) { this.fitNow(t); if (focus) t.term.focus(); } });
  }

  renderTabs() {
    const many = this.terms.length > 1;
    this.tabStrip.replaceChildren(...this.terms.map((t) => {
      const el = h('div.ptab.flat' + (t === this.active ? '.active' : ''), null, h('span.ptab-label', { text: t.title }));
      if (many) el.append(iconButton('x', 'Kill terminal', () => this.remove(t), { size: 15, cls: 'ptab-close' }));
      middleClose(el, () => this.remove(t));
      el.addEventListener('click', () => this.activate(t));
      return el;
    }));
    if (!this.terms.length) this.tabStrip.append(h('div.ptab.flat.ghost', null, h('span.ptab-label', { text: 'Terminal' })));
  }

  // On the phone Chat's Claude Code keeps the PC's size (chat.js phoneSize): it draws for the PC's
  // Chat. A panel terminal takes the size of the screen that shows it (src/phone.js).
  // Not a phone's copy of Chat's (it keeps the PC's size), nor the host's terminals while this PC
  // watches it (they keep the host's sizes, remote/workspace.js followHost).
  fitNow(t) { if ((this.app.info?.phone && t.bg) || (t.ptyId && this.app.remote?.watching)) return; try { if (t.el.offsetWidth > 0) t.fit.fit(); } catch {} }
  fitActive() { if (this.active) this.fitNow(this.active); }
  focus() { this.active?.term.focus(); }
  setTheme(dark) { const theme = themed(dark); for (const t of [...this.terms, ...this.background]) t.term.options.theme = theme; }
  ensureOne() { if (!this.terms.length) this.add(); }
}
