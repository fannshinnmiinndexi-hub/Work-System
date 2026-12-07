// A shell command in colour, as the Claude Code app shows an opened command: the command names
// in one colour, their arguments (strings, flags, paths) in another, operators and redirects plain.
// Not a parser: a line of Bash or PowerShell is cut into words, quotes and operators.

const OPS = ['&&', '||', ';;', '|&', '|', ';', '&', '(', ')', '{', '}'];
const REDIRECT = /(?:\d>&\d|\d*>>?|\d*<|&>|>&)/y;
const redirectAt = (src, i) => { REDIRECT.lastIndex = i; const m = REDIRECT.exec(src); return m ? m[0] : ''; };

// [type, text] pieces: 'cmd', 'arg', 'op', 'var', 'comment', 'space'.
export function shellTokens(src) {
  const out = [];
  let i = 0, start = true; // start: the next word is a command name
  const push = (type, text) => {
    const last = out.at(-1);
    if (last && last[0] === type && type !== 'cmd') last[1] += text;
    else out.push([type, text]);
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { push('space', c); i++; start = true; continue; }
    if (/\s/.test(c)) { let j = i; while (j < src.length && /[^\S\n]/.test(src[j])) j++; push('space', src.slice(i, j)); i = j; continue; }
    if (c === '\\' && src[i + 1] === '\n') { push('op', '\\\n'); i += 2; continue; }
    if (c === '#' && (i === 0 || /\s/.test(src[i - 1]))) { let j = src.indexOf('\n', i); if (j < 0) j = src.length; push('comment', src.slice(i, j)); i = j; continue; }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) { push('op', op); i += op.length; if (op !== ')' && op !== '}') start = true; continue; }
    const redirect = redirectAt(src, i);
    if (redirect) {
      // A redirect and its target ("2>/dev/null") read as one plain piece.
      let j = i + redirect.length;
      while (j < src.length && /\s/.test(src[j]) && src[j] !== '\n') j++;
      j = wordEnd(src, j);
      push('op', src.slice(i, j)); i = j; continue;
    }
    const j = wordEnd(src, i);
    const word = src.slice(i, j);
    // VAR=value before a command keeps the next word a command.
    if (start && /^[A-Za-z_][\w]*=/.test(word)) { push('var', word); i = j; continue; }
    if (start) { out.push(['cmd', word]); start = false; }
    else push(/^\$[\w{(]/.test(word) ? 'var' : 'arg', word);
    i = j;
  }
  return out;
}

// The end of a word starting at i: quotes and $(…) kept whole, up to a space or an operator.
function wordEnd(src, i) {
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (/\s/.test(c)) break;
    if (c === '"' || c === "'") {
      const close = closeQuote(src, j);
      j = close;
      continue;
    }
    if (c === '$' && src[j + 1] === '(') { j = closeParen(src, j + 1); continue; }
    if (c !== '{' && c !== '}' && OPS.some((o) => src.startsWith(o, j))) break;
    if (j > i && !/\d/.test(c) && redirectAt(src, j)) break;
    j++;
  }
  return Math.max(j, i + 1);
}

function closeQuote(src, j) {
  const q = src[j];
  let k = j + 1;
  while (k < src.length && src[k] !== q) k += src[k] === '\\' && q === '"' ? 2 : 1;
  return Math.min(k + 1, src.length);
}

function closeParen(src, j) {
  let depth = 0, k = j;
  for (; k < src.length; k++) {
    if (src[k] === '(') depth++;
    else if (src[k] === ')' && --depth === 0) return k + 1;
    else if (src[k] === '"' || src[k] === "'") k = closeQuote(src, k) - 1;
  }
  return k;
}
