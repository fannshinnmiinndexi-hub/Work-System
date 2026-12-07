// Her message as Chat sends it to Claude Code: quotes first ("> " lines, as the Claude app sends a
// quote, without its marker), then her words, then files as @mentions Claude Code reads.

// A file for Claude Code to read: @path, relative inside the folder, quoted if it has spaces.
export function mention(path, cwd) {
  let p = String(path).replace(/\\/g, '/');
  const root = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (root && p.toLowerCase().startsWith(root.toLowerCase() + '/')) p = p.slice(root.length + 1);
  return /\s/.test(p) ? `@"${p}"` : '@' + p;
}

export const quoted = (text) => String(text).split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');

// quotes: each a text, or { text, reply } when she replied to it in the reply box (the reply follows its quote).
export function composeText({ words = '', quotes = [], files = [], cwd = '' }) {
  const quote = (q) => (typeof q === 'string' ? quoted(q) : [quoted(q.text), String(q.reply || '').trim()].filter(Boolean).join('\n\n'));
  return [...quotes.map(quote), words.trim(), files.map((f) => mention(f, cwd)).join(' ')].filter(Boolean).join('\n\n');
}
