import { Marked } from 'marked';
import katex from 'katex';

// Markdown for the viewer: GFM plus footnotes. A note is used as [^label] in the text and
// written as "[^label]: text" on its own line (indented lines continue it). The note shows
// where it is written, under its own label (3-1 stays 3-1); the mark and the note link to
// each other. A mark with no note stays plain text.
let known = new Set();
let seen = new Set();

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slug = (label) => label.replace(/[^\p{L}\p{N}_-]+/gu, '_');

const mdPlain = new Marked({ gfm: true, breaks: false });
// Chat's replies, as in the Claude app: a single line break stays a line break.
const mdBreaks = new Marked({ gfm: true, breaks: true });
const displayMath = /^\$\$((?:\\[\s\S]|[^\\$]|\$(?!\$))+?)\$\$/;
const inlineMath = /^\$(?![\s$])((?:\\[^\n]|[^\\$\n])+?)(?<!\s)\$(?!\d)/;

function renderMath(token) {
  return katex.renderToString(token.text, {
    displayMode: token.display,
    throwOnError: false,
    errorColor: 'currentColor',
  });
}

const extensions = {
  extensions: [
    {
      name: 'mathBlock',
      level: 'block',
      start(src) { return src.match(/\n\$\$/)?.index; },
      tokenizer(src) {
        const match = displayMath.exec(src);
        if (!match || !/^[ \t]*(?:\n|$)/.test(src.slice(match[0].length))) return;
        return { type: 'mathBlock', raw: match[0], text: match[1], display: true };
      },
      renderer: renderMath,
    },
    {
      name: 'mathInline',
      level: 'inline',
      start(src) { return src.match(/\$/)?.index; },
      tokenizer(src) {
        const display = src.startsWith('$$');
        const match = (display ? displayMath : inlineMath).exec(src);
        if (match) return { type: 'mathInline', raw: match[0], text: match[1], display };
      },
      renderer: renderMath,
    },
    {
      name: 'footnoteDef',
      level: 'block',
      start(src) { return src.match(/^\[\^[^\]\s]+\]:/m)?.index; },
      tokenizer(src) {
        const m = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?: {2,}|\t)[^\n]*)*)(?:\n+|$)/.exec(src);
        if (!m) return undefined;
        const text = m[2].replace(/\n[ \t]+/g, ' ');
        return { type: 'footnoteDef', raw: m[0], label: m[1], tokens: this.lexer.inlineTokens(text) };
      },
      renderer(t) {
        const id = slug(t.label);
        return `<div class="footnote" id="fn-${id}"><a class="fn-label" href="#fnref-${id}">${esc(t.label)}</a> ${this.parser.parseInline(t.tokens)}</div>\n`;
      },
    },
    {
      name: 'footnoteRef',
      level: 'inline',
      start(src) { const i = src.indexOf('[^'); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
        if (!m || !known.has(m[1])) return undefined;
        return { type: 'footnoteRef', raw: m[0], label: m[1] };
      },
      renderer(t) {
        const id = slug(t.label);
        const first = !seen.has(t.label); seen.add(t.label);
        return `<sup class="fn-ref"><a href="#fn-${id}"${first ? ` id="fnref-${id}"` : ''}>${esc(t.label)}</a></sup>`;
      },
    },
  ],
};
mdPlain.use(extensions);
mdBreaks.use(extensions);

const newlines = (s) => (s.match(/\n/g) || []).length;
// Lines a piece of source takes, from its first line: trailing blank lines don't count.
const span = (start, raw) => [start, start + newlines(raw.replace(/\n+$/, ''))];

// Each top-level block gets data-line / data-line-end: the source lines it came from, shown
// when the mouse is over it (files.js). List items and table rows carry their own lines.
// { breaks: true }: single line breaks kept (Chat); otherwise standard Markdown.
export function renderMarkdown(text, { breaks = false } = {}) {
  const md = breaks ? mdBreaks : mdPlain;
  known = new Set([...text.matchAll(/^\[\^([^\]\s]+)\]:/gm)].map((m) => m[1]));
  seen = new Set();
  const tokens = md.lexer(text);
  let line = 1;
  let out = '';
  for (const tok of tokens) {
    const start = line;
    line += newlines(tok.raw);
    if (tok.type === 'space' || tok.type === 'def') continue;
    const one = [tok];
    one.links = tokens.links;
    const [, end] = span(start, tok.raw);
    let extra = '';
    if (tok.type === 'list') {
      let at = start;
      extra = ` data-item-lines="${tok.items.map((it) => { const s = span(at, it.raw); at += newlines(it.raw); return s.join('-'); }).join(',')}"`;
    } else if (tok.type === 'table') {
      extra = ` data-row-lines="${tok.rows.map((_r, i) => start + 2 + i).join(',')}"`;
    }
    out += md.parser(one).replace(/^(\s*<[a-z][a-z0-9-]*)/i, `$1 data-line="${start}" data-line-end="${end}"${extra}`);
  }
  return out;
}

// After sanitising: give each top-level list item and table row its own source line.
export function spreadLines(root) {
  for (const list of root.querySelectorAll('[data-item-lines]')) {
    const spans = list.dataset.itemLines.split(',');
    [...list.children].filter((c) => c.tagName === 'LI').forEach((li, i) => {
      const [s, e] = (spans[i] || '').split('-');
      if (s) { li.dataset.line = s; li.dataset.lineEnd = e || s; }
    });
  }
  for (const table of root.querySelectorAll('[data-row-lines]')) {
    const rows = table.dataset.rowLines.split(',');
    const head = table.tHead?.rows[0];
    if (head) { head.dataset.line = table.dataset.line; head.dataset.lineEnd = table.dataset.line; }
    [...(table.tBodies[0]?.rows || [])].forEach((tr, i) => { if (rows[i]) { tr.dataset.line = rows[i]; tr.dataset.lineEnd = rows[i]; } });
  }
}

// A small "line 12" (or "lines 12–14") label next to the mouse while it is over rendered text.
export function showSourceLines(scroller) {
  const tip = document.createElement('div');
  tip.className = 'md-line-tip';
  tip.setAttribute('aria-hidden', 'true');
  let shown = null;
  const hide = () => { tip.remove(); shown = null; };
  scroller.addEventListener('mousemove', (e) => {
    const block = e.target.closest?.('.md-body [data-line]');
    if (!block || !scroller.contains(block) || e.buttons) return hide();
    const s = block.dataset.line, end = block.dataset.lineEnd || s;
    const label = s === end ? `line ${s}` : `lines ${s}–${end}`;
    if (shown !== label) { tip.textContent = label; shown = label; }
    if (!tip.isConnected) document.body.append(tip);
    const w = tip.offsetWidth, ht = tip.offsetHeight;
    tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - w - 6)}px`;
    // Under the pointer, or over it near the window's bottom.
    tip.style.top = `${e.clientY + 18 + ht + 6 > window.innerHeight ? e.clientY - ht - 8 : e.clientY + 18}px`;
  });
  scroller.addEventListener('mouseleave', hide);
  scroller.addEventListener('scroll', hide, { passive: true });
  scroller.addEventListener('mousedown', hide);
}
