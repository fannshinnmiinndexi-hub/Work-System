const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
export function diaryDays(files) {
  const days = [], other = [];
  for (const f of files) {
    const m = f.path.match(/^(\d{4}-\d{2}-\d{2})-?(.*)\.md$/i);
    if (m) days.push({ date: m[1], title: cap(m[2].replace(/-/g, ' ')) || m[1], key: `diary:${f.path}`, path: f.path });
    else other.push(f);
  }
  return { days: days.sort((a, b) => a.date.localeCompare(b.date)), other };
}
export const longDate = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// Each thread keeps one colour everywhere, by its place in the list (then by its name, for one
// the list hasn't given yet).
const PALETTE = ['#c4574f', '#cf8a2e', '#a99a24', '#5c9a4a', '#2d978c', '#3a7cc0', '#6a61c9', '#a456b4', '#c2567f', '#7d8796'];
const colours = new Map();
export function colourThreads(threads) { colours.clear(); threads.forEach((t, i) => colours.set(t.path, PALETTE[i % PALETTE.length])); }
export const hasThreadColour = path => colours.has(path);
export function threadColour(path) {
  if (!colours.has(path)) { let h = 0; for (const ch of path) h = (h * 31 + ch.charCodeAt(0)) >>> 0; colours.set(path, PALETTE[h % PALETTE.length]); }
  return colours.get(path);
}

// A dream's key is its night, with -2, -3… for more dreams that night.
const ORDINAL = ['', '', 'second', 'third', 'fourth', 'fifth'];
export function night(key) {
  const m = String(key).match(/^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/);
  if (!m) return { short: key, long: key, title: key };
  const t = new Date(m[1] + 'T12:00:00'), nth = m[2] ? ORDINAL[+m[2]] || `${m[2]}th` : '';
  const short = t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const long = t.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return { short: nth ? `${short} · ${nth}` : short, long: nth ? `${long}, the ${nth}` : long,
    title: `The night of ${long}${nth ? `, the ${nth} dream` : ''}` };
}
// The dream's first words, to know it by: its first sentence, or about eight words of it.
export function firstWords(text) {
  const s = String(text || '').replace(/[#*_>`]/g, '').replace(/\s+/g, ' ').trim();
  const first = s.split(/(?<=[.!?。！？])\s/)[0] || '';
  if (first.length <= 70) return first.replace(/[.。]$/, '');
  return first.split(' ').slice(0, 8).join(' ') + '…';
}
