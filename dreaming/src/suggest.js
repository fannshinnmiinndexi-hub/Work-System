// The suggestions a wrap-up leaves (people, profile lines, milestones), one pop-up each, in the
// style of "New person": Add, Decline, or Later. Once she decides, it is marked in its file and
// never shown again. People, Profile and Milestones ask for theirs when opened; Later leaves the
// rest until the view's sparkles button.
import { esc, call, toast, dialog } from './ui.js';

const later = new Set();   // views whose pop-ups she put off, until the button or the next start

const fieldsLine = f => Object.entries(f || {}).map(([k, x]) => `<b>${esc(k)}</b> ${esc(x)}`).join(' · ');

function describe(s) {
  if (s.kind === 'people') {
    const title = s.action === 'new' ? `Add ${s.heading} to your people?` : s.action === 'blocks' ? `Add blocks to ${s.heading}?` : `Change ${s.heading}?`;
    const what = s.action === 'new' ? 'Someone new, with a file in profile/people/.' : s.action === 'blocks' ? 'These blocks join their file.' : 'These fields change in their file.';
    return { title, text: what, html: `<p class="dg-sg-fields">${fieldsLine(s.fields)}</p>` };
  }
  if (s.kind === 'profile') {
    const where = s.section ? `${s.target}, under “${s.section}”` : `the end of ${s.target}`;
    return { title: `Add this to ${s.target}?`, text: `It goes at ${where}.`,
      html: `<ul class="dg-sg-lines">${s.lines.map(l => `<li>${esc(l.replace(/^- /, ''))}</li>`).join('')}</ul>` };
  }
  return { title: `Add the milestone “${s.title}”?`, text: `${s.date}, on the thread ${s.thread || '(none named)'}.`,
    html: s.text ? `<p class="dg-sg-text">${esc(s.text)}</p>` : '' };
}

// Ask about what waits in `area` ('people', 'profile', 'milestones'), one at a time. force: even after Later.
// onAdded(s, result) runs after each Add. Resolves with how many are still waiting.
export async function askSuggestions(area, { force = false, onAdded, onDecided, current = () => true } = {}) {
  if (later.has(area) && !force) return count(area);
  later.delete(area);
  // The list is read again after each decision: marking one can move the lines of the next.
  const fetch = async () => { try { return (await call('suggestions', { area })).suggestions; } catch (e) { toast(e.message, 'error'); return null; } };
  let list = await fetch(), done = 0;
  if (force && list?.length === 0 && current()) toast('No suggestions yet.');
  const skipped = new Set();   // ones that failed: not asked again in this round
  const key = s => `${s.kind} ${s.file} ${s.heading || s.title || s.section || ''} ${(s.lines || []).join()}`;
  while (list && current()) {
    const left = list.filter(s => !skipped.has(key(s)));
    if (!left.length) break;
    const s = left[0], d = describe(s);
    const from = `From the wrap-up of ${esc(s.date || s.file.replace(/\.md$/, ''))}`
      + (done + left.length > 1 ? ` · ${done + 1} of ${done + left.length}` : '');
    const r = await dialog({ title: d.title, text: d.text, wide: true, ok: 'Add', alt: 'Decline', cancel: 'Later', suggestion: true,
      html: `${d.html}${s.why ? `<p class="dg-sg-why"><b>Why</b> ${esc(s.why)}</p>` : ''}<p class="dg-sg-from">${from}</p>` });
    if (!current()) return left.length;
    if (r === null) { later.add(area); return left.length; }
    try {
      const out = await call('suggestion/decide', { kind: s.kind, file: s.file, line: s.line, add: !r.alt });
      toast(r.alt ? 'Declined. It won’t come up again.' : 'Added.');
      if (!r.alt) onAdded?.(s, out);
      onDecided?.();
      done++;
    } catch (e) {
      toast(e.message, 'error');
      skipped.add(key(s));
    }
    list = await fetch();
  }
  return 0;
}

export async function count(area) {
  try { return (await call('suggestions', { area })).suggestions.length; } catch { return 0; }
}
