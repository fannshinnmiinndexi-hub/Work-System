import { iconButton } from '../../../work/src/icons.js';
import { call, esc, moon, wireRows } from '../ui.js';
import { diaryDays, colourThreads, threadColour, night, firstWords, longDate } from '../life-format.js';

const row = (kind, key, label, date, title, extra = '', style = '') =>
  `<div class="dg-row file dg-tn-row" tabindex="0" data-kind="${kind}" data-key="${esc(key)}" data-label="${esc(label)}"${style ? ` style="${style}"` : ''}><span class="c-title">${extra}${esc(title)}</span><span class="c-area">${esc(date)}</span></div>`;
const section = (h, body) => `<section class="dg-tn-sec"><h3 class="dg-h">${h}</h3>${body}</section>`;
const none = text => `<p class="dg-tn-none">${text}</p>`;
const selector = '.dg-row[data-kind]';
const pick = v => (r, keep) => v.open(r.dataset.kind, r.dataset.key, { label: r.dataset.label, keep });

async function firstCards() {
  const { date, diary, dream, threads, milestones } = await call('tonight');
  return { date, day: diaryDays(diary).days.at(-1), dream, threads, milestones };
}

async function fadingRows() {
  try { return (await call('fading')).rows; } catch { return []; }
}

export async function tonight(v) {
  v.actions(iconButton('refresh', 'Reload', () => v.go(v.name, null, true)));
  v.el.innerHTML = `<div class="dg-tonight"><div class="dg-tn-head"><h1>Tonight</h1></div><div class="dg-loading" role="status">Loading…</div></div>`;
  const { date, day, dream, threads, milestones } = await firstCards();
  if (!v.current) return;
  if (threads) colourThreads(threads.map(path => ({ path })));
  const title = dream && (dream.words || firstWords(dream.opening) || dream.key);
  v.crumb([longDate(date)]);
  v.el.innerHTML = `<div class="dg-tonight">
    <div class="dg-tn-head"><div class="dg-page-date">${esc(longDate(date))}</div><h1>Tonight</h1></div>
    ${section('Today’s diary', day ? row('file', day.key, day.title, '', day.title) : none('Not written yet. To write it, say <i>write today’s diary</i> in an agent session.'))}
    ${section('Last night’s dream', dream ? row('dream', dream.key, title, night(dream.key).short, title, moon(dream.strength, 14)) : none('No dreams yet.'))}
    ${section(milestones.length > 1 ? 'The latest milestones' : 'The latest milestone',
      milestones.length ? milestones.map(m => row('thread', m.path, m.name, `${m.name} · ${new Date(m.date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, m.title, '<i class="dg-th-dot"></i>', `--th:${threadColour(m.path)}`)).join('') : none('No milestones yet.'))}
    <div data-tonight-fading></div><div data-tonight-status></div>
  </div>`;
  wireRows(v.el, selector, pick(v));
  // A launch always previews last night's dream; without one, the first row.
  const first = v.el.querySelector('.dg-row[data-kind="dream"]') || v.el.querySelector(selector);
  const preview = v.first(first);

  const loadStatus = async () => {
    const s = await v.refreshStatus();
    if (!v.alive || !s) return;
    const sentence = [s.waiting ? `${s.waiting} ${s.waiting === 1 ? 'summary' : 'summaries'} waiting for a wrap-up` : 'nothing waiting for a wrap-up',
      s.last ? `last updated ${longDate(s.last.date)}${s.last.status !== 'applied' ? ` (${s.last.status})` : ''}` : 'not updated yet',
      s.fixes ? `${s.fixes} ${s.fixes === 1 ? 'fix' : 'fixes'} to look at` : null].filter(Boolean).join(' · ');
    v.el.querySelector('[data-tonight-status]').innerHTML = section('The memory', none(esc(sentence) + '.'));
  };
  const loadFading = async () => {
    const rows = await fadingRows();
    if (!v.alive || !rows.length) return;
    const el = v.el.querySelector('[data-tonight-fading]');
    el.innerHTML = section('Fading', '<div class="dg-tn-note">The memories least likely to be recalled today, on levels 1 to 3.</div>' + rows.map(r => row('block', r.id, r.title, `L${r.level}`, r.title, `<span class="dg-recall" title="${Math.round(r.R * 100)}% likely recalled today">${moon(r.R, 13)}</span>`)).join(''));
    wireRows(v.el, selector, pick(v), undefined, el.querySelectorAll(selector));
    v.first(el.querySelector(selector));
  };
  // Without a diary, dream or milestone, Fading can supply the first preview.
  if (!first) await loadFading();
  Promise.resolve(preview).then(() => setTimeout(() => {
    if (!v.alive) return;
    loadStatus();
    if (first) loadFading();
  }, 0));
}
