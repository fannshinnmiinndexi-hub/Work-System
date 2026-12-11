// Claude Code's questions in its terminal (2.1.334), read from the screen: approvals (commands, edits,
// writes, fetches, MCP tools, plans), AskUserQuestion, /add-dir's question, and the folder-trust
// question (trustPrompt, at the end). Claude Code writes the
// step to the transcript only after the answer, so Chat reads the question where it shows.
//
// They end alike: the question, numbered options (❯ on the current one; a description or a wrapped
// label under one, indented to its text), a hint line ("Esc to cancel"). Above the question, inside
// the box: what it's about (a command, a file and its diff). For example:
//
//   ● Write(t.txt)                        AskUserQuestion:   ☐ Color
//   ──────────────                                           Which color do you pick?
//    Create file                                             ❯ 1. Red
//    t.txt                                                        Choose red.
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌                                             2. Blue
//     1 hi                                                     3. Type something.
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌                                           ──────────────
//    Do you want to create t.txt?                              4. Chat about this
//    ❯ 1. Yes                                                Enter to select · ↑/↓ to navigate · Esc to cancel
//      2. Yes, and switch to accept edits (…) for this session (shift+tab)
//      3. No
//    Esc to cancel · Tab to amend

const OPTION = /^(\s*)(❯\s*)?(\d{1,2})\.\s+(\S.*?)\s*$/;
const FOOTER = /\b(Esc to (cancel|go back|exit)|Enter to (select|confirm|submit|continue)|↑\/↓ to navigate|Tab to amend)\b/i;
const SOLID = /^\s*[─━▔]{3,}\s*$/;   // the box's edge, and the line between options
const DASHED = /^\s*╌{3,}\s*$/;      // around a diff, inside the box
const TABS = /^\s*(←\s*)?[☐☒✔✓]\s*\S/; // AskUserQuestion's header ("☐ Color", "← ☐ One  ☐ Two  ✔ Submit →")
// A question of several answers (multiSelect): each option has a box, Enter checks or unchecks it,
// and an unnumbered row under the last one goes on (2.1.334):
//
//   ❯ 1. [✔] Apple             Its last box is her own answer: "Type something" until she types,
//            Red               then what she typed ("4. [✔] Kiwi"). ❯ can rest on Next ("❯    Next").
//     4. [ ] Type something
//        Next
//   ──────────────
//     5. Chat about this
const CHECK = /^\[([ ✔✓xX×])\]\s+(.*)$/;
const NEXT = /^\s*(❯\s*)?(Next|Submit)$/;
const indent = (l) => l.length - l.trimStart().length;

// A wide terminal: Claude Code draws a panel on the right (sessions, usage), after a │ in the same
// column on most rows. That column, or 0.
export function panelColumn(lines) {
  const counts = new Map();
  let rows = 0;
  for (const l of lines) {
    if (!l || !l.trim()) continue;
    rows++;
    for (let i = 20; i < l.length; i++) if (l[i] === '│') counts.set(i, (counts.get(i) || 0) + 1);
  }
  let at = 0, most = 0;
  for (const [i, n] of counts) if (n > most) { at = i; most = n; }
  return most >= Math.max(6, rows * 0.5) ? at : 0;
}

// The screen without that panel. A row with wide characters (Chinese) has its │ further left in the
// text than on screen: the last one up to the column is the edge.
export function mainLines(lines) {
  const c = panelColumn(lines);
  if (!c) return lines;
  return lines.map((l) => {
    l = String(l || '');
    const at = l.lastIndexOf('│', c + 3);
    return (at >= c - 80 ? l.slice(0, at) : l.slice(0, c)).replace(/\s+$/, '');
  });
}

// A question's rows as its text: rows Claude Code wrapped join with a space, its own line breaks stay,
// a blank row is a new paragraph. Claude Code 2.1.345 draws a question of several lines behind a bar,
// "│ " on each row and a bare "│" for a blank one; the bar goes (her report, 2026-12-11: the card
// showed the bars and ran the paragraphs together). A row was wrapped when the next one's first word
// wouldn't have fit on it: within cols - 4, or the block's longest row if longer (her question
// wrapped at 134 after the bar, 136 in all, in what was likely 140 columns). cols 0: rows join.
const BAR = /^\s*[│┃▎▏](?= |$) ?/;
function questionText(rows, cols) {
  const barred = rows.some((l) => BAR.test(l)) && rows.every((l) => !l.trim() || BAR.test(l));
  const fits = Math.max(cols - 4, ...rows.map((l) => l.length));
  let text = '', prev = '';
  for (const l of rows) {
    const t = (barred ? l.replace(BAR, '') : l).trim();
    if (!t) { if (text) text = text.replace(/\n*$/, '\n\n'); prev = ''; continue; }
    if (!text || text.endsWith('\n')) text += t;
    else if (!cols || prev.length + 1 + t.split(/\s+/)[0].length > fits) text += (/-$/.test(prev) ? '' : ' ') + t;
    else text += '\n' + t;
    prev = l;
  }
  return text.trim();
}

// lines: the screen, top to bottom. cols: its width (for words wrapped onto the next line).
// Returns { tool, header, body, question, options: [{ n, label, detail, on }], hint, key } or null.
export function parsePrompt(lines, cols = 0) {
  lines = lines.map((l) => String(l || '').replace(/\s+$/, ''));
  while (lines.length && !lines.at(-1)) lines.pop(); // a fresh terminal: the question at the top, blank rows under it
  const panel = panelColumn(lines);
  if (panel) { lines = mainLines(lines); cols = panel; }
  let f = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 14); i--) if (FOOTER.test(lines[i])) { f = i; break; }
  if (f < 0) return reviewPrompt(lines);
  // Up from the hint to option 1.
  let first = -1;
  for (let i = f - 1, want = null; i >= Math.max(0, f - 60); i--) {
    const m = OPTION.exec(lines[i]);
    if (!m) continue;
    const n = Number(m[3]);
    if (want !== null && n !== want) continue; // a number in a description; the options count down to 1
    want = n - 1;
    if (n === 1) { first = i; break; }
  }
  if (first < 0) return trustPrompt(lines, f);
  // Down from option 1: each option, what continues it, the separators between them. Claude Code
  // wraps by words: a line goes on from the one above when its first word wouldn't have fit there.
  const wraps = (prev, l) => cols > 0 && !!prev && prev.length + 1 + l.trim().split(/\s+/)[0].length > cols - 3;
  const options = [];
  let cur = null, prev = '', inDetail = false, next = null;
  for (let i = first; i < f; i++) {
    const l = lines[i];
    const m = OPTION.exec(l);
    if (m && Number(m[3]) === options.length + 1) {
      const box = CHECK.exec(m[4]);
      cur = { n: Number(m[3]), label: box ? box[2] : m[4], detail: '', on: !!m[2] };
      if (box) cur.checked = box[1] !== ' ';
      options.push(cur);
      prev = l; inDetail = false;
      continue;
    }
    if (!l.trim() || SOLID.test(l)) { prev = ''; continue; }
    // The row that goes on, under the boxes: placed between the last box and what follows it.
    const go = cur && 'checked' in cur && !next && NEXT.exec(l);
    if (go) { cur.own = true; next = { label: go[2], on: !!go[1], pos: cur.n + 0.5 }; prev = ''; continue; }
    if (!cur) continue;
    const text = l.trim();
    // Wrapped after a hyphen ("c8811782-" / "c4b1-…"): no space was there.
    const sep = /-$/.test(prev) ? '' : ' ';
    if (wraps(prev, l)) { if (inDetail) cur.detail += sep + text; else cur.label += sep + text; }
    else { cur.detail += (cur.detail ? '\n' : '') + text; inDetail = true; }
    prev = l;
  }
  if (!options.length) return null;
  // The question: the lines just above option 1, up to a blank line, an edge or the header. Under
  // AskUserQuestion's header there is only the question: all of it, paragraphs too.
  let q = first - 1;
  while (q >= 0 && !lines[q].trim()) q--;
  const qEnd = q;
  const edge = (l) => SOLID.test(l) || DASHED.test(l) || TABS.test(l);
  let top = qEnd, header = '';
  while (top >= 0 && !SOLID.test(lines[top]) && !TABS.test(lines[top])) top--;
  if (top >= 0 && TABS.test(lines[top])) {
    header = lines[top].trim().replace(/^←\s*/, '').replace(/\s*→$/, '');
    q = top + 1;
    while (q < qEnd && !lines[q].trim()) q++;
  } else while (q > 0 && lines[q - 1].trim() && !edge(lines[q - 1])) q--;
  if (q < 0 || edge(lines[q])) return null;
  const question = questionText(lines.slice(q, qEnd + 1), cols);
  // Above it, up to the box's edge (or AskUserQuestion's header): what the question is about.
  top = q - 1;
  while (top >= 0 && !SOLID.test(lines[top]) && !TABS.test(lines[top])) top--;
  const raw = lines.slice(top + 1, q).map((l) => (DASHED.test(l) ? '' : l));
  const cut = Math.min(...raw.filter((l) => l.trim()).map(indent), 99);
  const body = raw.map((l) => l.slice(Math.min(cut, indent(l))));
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body.at(-1).trim()) body.pop();
  // The tool line just above the box ("● Write(t.txt)").
  let tool = '';
  if (top > 0 && SOLID.test(lines[top] || '')) {
    let t = top - 1;
    while (t >= 0 && !lines[t].trim()) t--;
    if (t >= 0 && /^\s*●\s/.test(lines[t])) tool = lines[t].trim().replace(/^●\s*/, '');
  }
  const hint = lines[f].trim();
  // Changes when the question does, not when ❯ moves, a box is checked (the header's ☐ turns ☒) or
  // her own answer is typed. state changes with the boxes and her own answer, for the card to follow.
  const key = [header.replace(/[☐☒✔✓]\s*/g, ''), question, ...options.map((o) => (o.own ? '' : o.label))].join('\n');
  const state = options.map((o) => (o.checked ? '☒' : '☐') + (o.own ? o.label : '')).join('\n');
  const p = { tool, header, body, question, options, hint, key };
  if (next) Object.assign(p, { next, state });
  return p;
}

// The review after the last of several questions (2.1.334). It has no hint line, and ends the screen:
//
//   ←  ☒ Fruit  ☒ Size  ✔ Submit  →
//
//   Review your answers
//
//   ⚠ Some questions are unanswered      (only when some are)
//    ● Pick fruits?
//      → Apple, Kiwi
//
//   ❯ 1. Submit answers
//     2. Cancel
function reviewPrompt(lines) {
  const at = lines.findLastIndex((l) => /^\s*Review your answers$/.test(l));
  if (at < 0 || lines.length - at > 40) return null;
  const options = [];
  let first = -1;
  for (let i = at + 1; i < lines.length; i++) {
    const m = OPTION.exec(lines[i]);
    if (m && Number(m[3]) === options.length + 1) {
      if (first < 0) first = i;
      options.push({ n: Number(m[3]), label: m[4], detail: '', on: !!m[2] });
    } else if (first >= 0 && lines[i].trim()) return null; // something under the options: not this screen
  }
  if (!options.length || !/^Submit/i.test(options[0].label)) return null;
  const raw = lines.slice(at + 1, first);
  const cut = Math.min(...raw.filter((l) => l.trim()).map(indent), 99);
  const body = raw.filter((l) => l.trim()).map((l) => l.slice(cut));
  let top = at - 1;
  while (top >= 0 && !lines[top].trim()) top--;
  const header = top >= 0 && TABS.test(lines[top]) ? lines[top].trim().replace(/^←\s*/, '').replace(/\s*→$/, '') : '';
  return { tool: '', header, body, question: 'Review your answers', options, hint: '', key: ['review', ...body].join('\n') };
}

// The folder-trust question, asked once per folder before anything else. Its two options aren't
// numbered, so only these are read (2.1.334); "No, exit" is picked at first:
//
//    Accessing workspace:
//
//    C:\…\rw
//
//    Quick safety check: Is this a project you created or one you trust? (…)
//    …
//    ❯ No, exit
//      Yes, I trust this folder
//
//    Enter to confirm · Esc to cancel
const TRUST = /^\s*(❯\s*)?(No, exit|Yes, I trust this folder)$/;
function trustPrompt(lines, f) {
  const options = [];
  for (let i = Math.max(0, f - 6); i < f; i++) {
    const m = TRUST.exec(lines[i]);
    if (m) options.push({ n: options.length + 1, label: m[2], detail: '', on: !!m[1] });
  }
  if (options.length !== 2) return null;
  const at = lines.findIndex((l) => /^\s*Accessing workspace:$/.test(l));
  const folder = at < 0 ? '' : (lines.slice(at + 1, f).find((l) => l.trim()) || '').trim();
  return { tool: '', header: '', body: folder ? [folder] : [], question: 'Do you trust this folder? Claude Code will be able to read, edit and run files in it.',
    options, hint: lines[f].trim(), key: ['trust', folder].join('\n') };
}
