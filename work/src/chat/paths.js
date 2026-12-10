// File paths in Claude's replies, made links (her ask, 2026-12-10: "Agent side can quote a file and
// click it can open it in the folder or the browser"). A reply's HTML goes through linkPaths once (it's
// kept, chat.js replyHtml); which links are real is checked against the disk when they show
// (chat.js checkPaths), and those that aren't go back to plain text.
//
// What counts as a path:
//   in text and in `code`   C:\a\b, E:/x/y.md, \\server\share\x, ~/notes.md, ./a.js, src/app/main.cjs,
//                           work/electron/ (a folder), each maybe with :line or :line:col or #L12
//   only in `code`          a bare file name with a known extension (AGENTS.md, package.json),
//                           or a relative path with no extension (work/src/chat)
// Never inside a link, a code block, or a URL.

const EXT = 'md|markdown|txt|log|json|jsonl|jsonc|js|mjs|cjs|ts|tsx|jsx|vue|svelte|css|scss|less|html?|xml|svg|ya?ml|toml|ini|cfg|conf|env|py|ipynb|rb|php|java|kt|kts|go|rs|c|cc|cpp|h|hpp|cs|swift|m|sh|bash|ps1|psm1|cmd|bat|nsh|nsi|sql|csv|tsv|pdf|png|jpe?g|gif|webp|bmp|ico|avif|mp3|mp4|wav|webm|zip|7z|apk|exe|msi|dll|lock|gradle|properties|tex|bib|epub|docx?|xlsx?|pptx?|rtf|odt';
const BARE = new RegExp(`^[\\w][\\w.-]*\\.(?:${EXT})$`, 'i');
const LINE = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/;
// A path in running text: a drive or a share, home, ./ or ../, or folders/name.ext, or folders/ (a folder).
const SEG = "[^\\s<>\"'|?*:;,()\\[\\]{}`\\\\/]+";
const IN_TEXT = new RegExp(
  '(?<![\\w@.:/\\\\%=-])(?:' +
    `[A-Za-z]:[\\\\/](?:${SEG}[\\\\/]?)*` + // C:\a\b, C:/a/b/
    `|\\\\\\\\${SEG}(?:\\\\${SEG})+\\\\?` + // \\server\share\x
    `|~[\\\\/](?:${SEG}[\\\\/]?)*` + // ~/x
    `|\\.{1,2}[\\\\/](?:${SEG}[\\\\/]?)+` + // ./x, ../x/
    `|(?:${SEG}[\\\\/])+(?:${SEG}\\.[A-Za-z][\\w]{0,7}|(?=[\\s.,;:!?)\\]]|$))` + // a/b/c.ext or a/b/ (folder)
    `|\\w[\\w-]*(?:\\.[\\w-]+)*\\.(?:${EXT})(?![\\w\\\\/-])` + // README.md, page.html (kept only if it's there)
  `)(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?`,
  'g');
// Text a path doesn't end with: a sentence's full stop, a comma, a closing bracket.
const TRAIL = /[.,;:!?'")\]]+$/;

// "src/a.js:12" -> { path: 'src/a.js', line: 12 }.
export function splitLine(raw) {
  const m = LINE.exec(raw);
  return m ? { path: raw.slice(0, m.index), line: Number(m[1] || m[2]) } : { path: raw, line: undefined };
}

// Is the whole of an inline code's text a path?
export function codePath(text) {
  const t = String(text || '').trim().replace(/^["']|["']$/g, '');
  if (!t || /\s/.test(t) && !/^[A-Za-z]:[\\/]|^\\\\/.test(t)) return null; // spaces only in an absolute path
  if (/^[a-z][\w+.-]*:\/\//i.test(t) || t.length > 400) return null;
  const { path } = splitLine(t);
  if (!path || /[<>"|?*]/.test(path)) return null;
  if (/^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])/.test(path)) return t;
  if (/[\\/]/.test(path)) {
    // Relative: not something/else that's a branch or a package (origin/main, @types/node, a/b).
    if (/^[@-]|\/\/|^\//.test(path)) return null;
    const segs = path.split(/[\\/]/).filter(Boolean);
    return segs.length >= 1 && (segs.length >= 2 || /[\\/]$/.test(path)) && segs.every((s) => /^[\w.-]+$/.test(s)) && (/\.[A-Za-z]\w{0,7}$/.test(path) || /[\\/]$/.test(path) || segs.length >= 3) ? t : null;
  }
  return BARE.test(path) ? t : null;
}

// Every path in a reply's text: [{ start, end, raw }].
export function textPaths(text) {
  const out = [];
  for (const m of String(text || '').matchAll(IN_TEXT)) {
    let raw = m[0];
    // The trail, except a line number's own digits (src/a.js:12.).
    const cut = raw.replace(TRAIL, '');
    if (cut !== raw && !(LINE.test(raw) && !LINE.test(cut))) raw = cut;
    if (raw.length < 3 || /^[\\/.~]+$/.test(raw)) continue;
    // A relative path must still have folders/name.ext or a folder's trailing slash after trimming.
    const { path } = splitLine(raw);
    if (!/^(?:[A-Za-z]:|\\\\|~|\.)/.test(path) && !/\.[A-Za-z]\w{0,7}$/.test(path) && !/[\\/]$/.test(path)) continue;
    if (/^[^\\/]*@|^[\w-]+(?:\.[\w-]+)+[\\/]/.test(path)) continue; // a web address without its scheme (www.x.com/a.js), an e-mail
    out.push({ start: m.index, end: m.index + raw.length, raw });
  }
  return out;
}

// A path as written, made whole: from the conversation's folder, or home.
export function resolvePath(raw, base, home) {
  let { path, line } = splitLine(String(raw || '').trim().replace(/^["']|["']$/g, ''));
  path = path.replace(/^["']|["']$/g, ''); // "C:\a b\c.txt":3
  const win = /\\/.test(base || '') || /^[A-Za-z]:/.test(path) || !base;
  const sep = win ? '\\' : '/';
  if (/^~[\\/]/.test(path)) { if (!home) return null; path = home + sep + path.slice(2); }
  else if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(path)) { if (!base) return null; path = base + sep + path; }
  if (win) path = path.replace(/\//g, '\\');
  // . and .. taken out; the trailing slash too.
  const lead = /^\\\\/.test(path) ? '\\\\' : /^\//.test(path) ? '/' : '';
  const parts = [];
  for (const p of path.slice(lead.length).split(/[\\/]/)) {
    if (!p || p === '.') continue;
    if (p === '..') { if (parts.length > 1) parts.pop(); continue; }
    parts.push(p);
  }
  let whole = lead + parts.join(sep);
  if (/^[A-Za-z]:$/.test(whole)) whole += sep;
  return { path: whole, line };
}

// The reply's HTML with its paths as <a class="chat-path" data-path="…">. Not inside links or code blocks.
export function linkPaths(html) {
  if (!/[\\/.]/.test(html)) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const link = (raw, children) => {
    const a = document.createElement('a');
    a.className = 'chat-path';
    a.dataset.path = raw;
    a.href = '#';
    a.append(...children);
    return a;
  };
  let changed = false;
  // Inline code that is a path, whole.
  for (const code of tpl.content.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue;
    const raw = codePath(code.textContent);
    if (!raw) continue;
    code.replaceWith(link(raw, [code.cloneNode(true)]));
    changed = true;
  }
  // Paths in running text.
  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('a, pre, code, .katex') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[\\/]/.test(n.data)) nodes.push(n);
  for (const n of nodes) {
    const hits = textPaths(n.data);
    if (!hits.length) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const { start, end, raw } of hits) {
      if (start > at) frag.append(n.data.slice(at, start));
      frag.append(link(raw, [raw]));
      at = end;
    }
    if (at < n.data.length) frag.append(n.data.slice(at));
    n.replaceWith(frag);
    changed = true;
  }
  return changed ? tpl.innerHTML : html;
}

// Windows paths in a reply's Markdown, outside code, with their backslashes kept: Markdown takes "\."
// as an escaped full stop, so E:\MDFX03\.infrastructure showed as E:\MDFX03.infrastructure.
const FENCE_OR_CODE_OR_PATH = /(^|\n) {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[ \t]*(?=\n|$)|$)|(`+)[^`][\s\S]*?\3|(?<![\w\\])(?:[A-Za-z]:\\|\\\\)[^\s<>"'|?*`]*/g;
export function protectPaths(md) {
  if (!/[A-Za-z]:\\|\\\\/.test(md)) return md;
  return md.replace(FENCE_OR_CODE_OR_PATH, (m, _start, fence, tick) => (fence || tick ? m : m.replace(/\\/g, '\\\\')));
}

// Opened in the browser panel rather than in Files: pages, PDFs and pictures.
export const BROWSER_FILE = /\.(?:html?|pdf|svg|png|jpe?g|gif|webp|bmp|ico|avif)$/i;
