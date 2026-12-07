// Life: Profile, Diary (read-only here), Milestones, Dreams. Each lists its files or threads in the
// main panel, as Levels lists blocks; what you open reads in the Detail panel, in Work's Markdown view.
import { iconButton, popupMenu } from '../../../work/src/icons.js';
import { $, esc, call, toast, dialog, act, emptyCard, wireRows, copy, ico, menu, moon, prefs } from '../ui.js';
import { diaryDays, longDate, colourThreads, hasThreadColour, threadColour, night, firstWords } from '../life-format.js';
import { md } from '../reading.js';
import { askSuggestions } from '../suggest.js';

// A file row's menu after Open: its path, Explorer, its own app.
const fileMenu = (area, rel) => [
  { label: 'Copy', submenu: [
    { label: 'Full path', action: async () => { const p = await window.dg.file('path', area, rel); if (p) copy(p); } },
    { label: 'File name', action: () => copy(rel.split('/').pop()) },
  ] },
  { label: 'Show in Explorer', action: () => window.dg.file('reveal', area, rel) },
  { label: 'Open with default app', action: () => window.dg.file('open', area, rel) },
];

const reading = html => `<article class="md-body dg-side">${html}</article>`;

// profile/public/bio.md: "bio" in public; diary/2026-10-17-the-day-courage.md: 2026-10-17, "the day courage".
function fileRow(area, f) {
  const parts = f.path.split('/'), stem = parts.pop().replace(/\.md$/i, '');
  const day = area === 'diary' && stem.match(/^(\d{4}-\d{2}-\d{2})-?(.*)$/);
  const title = day ? (day[2].replace(/-/g, ' ') || day[1]) : /^\d{4}-\d{2}-\d{2}$/.test(stem) ? stem : stem.replace(/[-_]/g, ' ');
  return { key: `${area}:${f.path}`, title, date: day ? day[1] : '', place: parts.join('/') };
}


// Profile: its folders open and close as in Explorer. The Markdown files come from the memory
// system (it leaves out suggestions decided and people/); folders and other files, pictures too,
// from the folder itself. A folder opened in a tab (Ctrl+Enter, or its menu) shows its pictures.
const PIC = /\.(png|jpe?g|gif|webp|bmp|avif|ico|svg)$/i;
const openDirs = new Set();   // kept while Dreaming is open
const parentOf = p => p.split('/').slice(0, -1).join('/');
const baseName = p => p.split('/').pop();

function profileTree(md, extra) {
  const root = { dirs: new Map(), files: [] };
  const node = p => { let n = root; for (const part of p ? p.split('/') : []) { if (!n.dirs.has(part)) n.dirs.set(part, { dirs: new Map(), files: [] }); n = n.dirs.get(part); } return n; };
  for (const d of extra.dirs) node(d);
  for (const f of md) node(parentOf(f.path)).files.push(f.path);
  for (const p of [...extra.files].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) node(parentOf(p)).files.push(p);
  const count = n => n.files.length + [...n.dirs.values()].reduce((s, x) => s + count(x), 0);
  const empty = root.dirs.get('suggestions');
  if (empty && !count(empty)) root.dirs.delete('suggestions');   // nothing waits there
  return { root, count };
}

function treeRows(tree, n = tree.root, at = '', depth = 0, out = []) {
  const dirs = [...n.dirs.keys()].sort((a, b) => (a === 'suggestions') - (b === 'suggestions') || a.localeCompare(b, undefined, { numeric: true }));
  for (const name of dirs) {
    const p = at ? `${at}/${name}` : name, open = openDirs.has(p);
    out.push({ dir: p, name, depth, open, count: tree.count(n.dirs.get(name)) });
    if (open) treeRows(tree, n.dirs.get(name), p, depth + 1, out);
  }
  for (const p of n.files) {
    const md = /\.md$/i.test(p);
    out.push({ key: `profile:${p}`, depth, pic: PIC.test(p), title: md ? fileRow('profile', { path: p }).title : baseName(p), ext: md ? '' : (p.match(/\.([^.\/]+)$/)?.[1] || '').toLowerCase() });
  }
  return out;
}

const folderMenu = (v, dir) => [
  { label: 'Show its pictures', action: () => v.open('file', `profile:${dir}/`, { label: baseName(dir) }) },
  { label: 'Show in Explorer', action: () => window.dg.file('reveal', 'profile', dir) },
  { label: 'Copy full path', action: async () => { const p = await window.dg.file('path', 'profile', dir); if (p) copy(p); } },
];

export async function profile(v) {
  v.filter('Filter these files');
  const area = 'profile';
  let tree = null;
  const load = async () => {
    const [r, extra] = await Promise.all([call('files', { area }), window.dg.profileEntries()]);
    if (v.current) tree = profileTree(r.files, extra);
  };
  const draw = focus => {
    const rows = treeRows(tree);
    if (!rows.length) { v.el.innerHTML = emptyCard('No profile yet', 'To make one, say <i>make my profile</i> in an agent session in this project.'); return; }
    const total = tree.count(tree.root);
    v.crumb([`${total} ${total === 1 ? 'file' : 'files'}`]);
    v.el.innerHTML = `<div class="dg-list">${rows.map(x => x.dir
      ? `<div class="dg-row file tree dir" tabindex="0" data-dir="${esc(x.dir)}" style="--depth:${x.depth}" title="${esc(x.dir)}"><span class="c-title">${ico(x.open ? 'chevron-down' : 'chevron-right', 14)}${ico(x.open ? 'folder-open' : 'folder', 15)}<span>${esc(x.name)}</span></span><span class="c-area">${x.count}</span></div>`
      : `<div class="dg-row file tree" tabindex="0" data-key="${esc(x.key)}" style="--depth:${x.depth}" title="${esc(x.key.slice(area.length + 1))}"><span class="c-title">${ico(x.pic ? 'image' : 'file-text', 15)}<span>${esc(x.title)}</span></span><span class="c-area">${esc(x.ext)}</span></div>`).join('')}</div>`;
    const toggle = dir => { if (openDirs.has(dir)) openDirs.delete(dir); else openDirs.add(dir); draw(dir); };
    wireRows(v.el, '.dg-row[data-key], .dg-row[data-dir]', (row, keep) => {
      const dir = row.dataset.dir;
      if (dir && keep) v.open('file', `profile:${dir}/`, { label: baseName(dir), keep });
      else if (dir) toggle(dir);
      else v.open('file', row.dataset.key, { label: rows.find(x => x.key === row.dataset.key).title, keep });
    }, row => row.dataset.dir ? folderMenu(v, row.dataset.dir) : fileMenu(area, row.dataset.key.slice(area.length + 1)));
    // Right and Left open and close a folder, as in Explorer.
    v.el.querySelectorAll('.dg-row[data-dir]').forEach(row => row.addEventListener('keydown', e => {
      const dir = row.dataset.dir;
      if ((e.key === 'ArrowRight' && !openDirs.has(dir)) || (e.key === 'ArrowLeft' && openDirs.has(dir))) { e.preventDefault(); toggle(dir); }
    }));
    v.syncDetail();
    if (focus) v.el.querySelector(`.dg-row[data-dir="${CSS.escape(focus)}"]`)?.focus();
  };
  const ask = async force => { const before = await call('files', { area }); await askSuggestions('profile', { force, current: () => v.current });
    if (v.current && JSON.stringify(before) !== JSON.stringify(await call('files', { area }))) v.go(v.name, null, true); };
  v.actions(iconButton('refresh', 'Reload', () => v.go(v.name, null, true)),
    iconButton('sparkles', 'Suggestions from your wrap-ups, one at a time', () => ask(true)),
    iconButton('folder-open', 'Open the folder in Explorer', () => window.dg.openFolder(area)));
  setTimeout(() => v.current && ask(false));
  await load();
  if (!v.current) return;
  draw();
  // personal.md is what Profile opens on; else its first file.
  v.first(v.el.querySelector('.dg-row[data-key="profile:personal.md"]') || v.el.querySelector('.dg-row[data-key]'));
}

// A picture, at the panel's width; a click shows it at its own size, and back.
async function pictureDetail(d, area, path) {
  d.label(baseName(path));
  d.actions(iconButton('external', 'Open with its own app', () => window.dg.file('open', area, path)),
    iconButton('folder-open', 'Show in Explorer', () => window.dg.file('reveal', area, path)));
  let r;
  try { r = await window.dg.image(area, path); } catch (e) { if (d.current) d.el.innerHTML = emptyCard('Can’t show this picture', esc(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')), true); return; }
  if (!d.current) return;
  if (!r) { d.el.innerHTML = emptyCard('This picture is gone', '', true); return; }
  const kb = r.size < 1024 * 1024 ? `${Math.round(r.size / 1024)} KB` : `${(r.size / 1024 / 1024).toFixed(1)} MB`;
  d.el.innerHTML = `<div class="dg-picture" title="Click: actual size / fit"><img alt="" src="${r.src}"></div><div class="dg-picture-info">${r.width ? `${r.width} × ${r.height} · ` : ''}${kb}</div>`;
  const box = d.el.querySelector('.dg-picture');
  box.addEventListener('click', () => box.classList.toggle('actual'));
}

// A folder's pictures, as a grid of thumbnails; one opens in the Detail panel (double-click: a tab of its own).
async function galleryDetail(d, area, dir) {
  const rel = dir.replace(/\/+$/, '');
  d.label(baseName(rel) || 'Pictures');
  d.actions(iconButton('folder-open', 'Show in Explorer', () => window.dg.file('reveal', area, rel)));
  const thumbs = await window.dg.thumbs(area, rel);
  if (!d.current) return;
  if (!thumbs.length) { d.el.innerHTML = emptyCard('No pictures in this folder', 'Pictures in its subfolders show when you open those.'); return; }
  d.el.innerHTML = `<div class="dg-gallery">${thumbs.map(t => `<button type="button" class="dg-thumb" data-rel="${esc(t.rel)}" title="${esc(t.name)}">${t.src ? `<img alt="" src="${t.src}">` : ico('image', 28)}<span>${esc(t.name)}</span></button>`).join('')}</div>`;
  d.el.querySelectorAll('.dg-thumb').forEach(b => {
    const open = keep => d.open('file', `${area}:${b.dataset.rel}`, { label: baseName(b.dataset.rel), keep });
    b.addEventListener('click', () => open(false));
    b.addEventListener('dblclick', () => open(true));
  });
}
// ---------------------------------------------------------------- One life, three ways
window.addEventListener('dg:memory-changed', () => colourThreads([]));

// The others of a day, as a quiet line of links at the end of a page.
function dayLinks({ day, milestones: ms, dreams: dr }, date) {
  const parts = [];
  if (day) parts.push(['That day’s diary', `<button type="button" class="dg-link" data-kind="file" data-key="${esc(day.key)}" data-label="${esc(day.title)}">${esc(day.title)}</button>`]);
  if (ms?.length) parts.push([ms.length === 1 ? 'That day’s milestone' : 'That day’s milestones', ms.map(m => `<button type="button" class="dg-link" data-kind="thread" data-key="${esc(m.path)}" data-label="${esc(m.name)}" data-date="${esc(date)}" data-title="${esc(m.title)}" style="--th:${threadColour(m.path)}"><i class="dg-th-dot"></i>${esc(m.title)}</button>`).join('')]);
  if (dr?.length) parts.push([dr.length === 1 ? 'That night’s dream' : 'That night’s dreams', dr.map(x => `<button type="button" class="dg-link" data-kind="dream" data-key="${esc(x.key)}" data-label="${esc(x.words || x.key)}">${moon(x.strength, 12)}${esc(x.words || x.key)}</button>`).join('')]);
  return parts.length ? `<div class="dg-links">${parts.map(([h, l]) => `<div class="dg-links-row"><span class="dg-links-h">${h}</span><span class="dg-links-l">${l}</span></div>`).join('')}</div>` : '';
}
// A link goes to its view, the sidebar and the list with it, and selects its row there, which
// opens it here: a day in Diary, a milestone in Milestones (its thread laid out), a night in Dreams.
function wireLinks(d, root = d.el) {
  root.querySelectorAll('.dg-link').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const k = b.dataset.kind;
    if (k === 'file') d.go('diary', b.dataset.key);
    else if (k === 'thread') d.go('milestones', JSON.stringify({ path: b.dataset.key, date: b.dataset.date, title: b.dataset.title }));
    else if (k === 'dream') d.go('dreams', b.dataset.key);
    else d.open(k, b.dataset.key, { label: b.dataset.label });
  }));
}
// What a view selects on its way in: the row asked for by a link (v.param), else its first.
function pick(v, wanted, first) {
  if (!wanted) { v.first(first); return; }
  v.first(wanted);
  if (!wanted.classList.contains('selected')) wanted.click();
  wanted.focus({ preventScroll: true });
  wanted.scrollIntoView({ block: 'nearest' });
}
// The page shows before its links. Ask once for the dates on a thread, not once per milestone.
async function fillLinks(d, slots, skip) {
  const dates = [...new Set(slots.map(([, date]) => date))];
  if (!dates.length) return;
  const draw = (slot, date, data) => {
    if (!d.current || !slot?.isConnected) return;
    slot.innerHTML = dayLinks(data, date);
    wireLinks(d, slot);
  };
  try {
    for (let i = 0; i < dates.length && d.current; i += 100) {
      const { days, threads } = await call('life/links', { dates: dates.slice(i, i + 100), skip });
      if (!d.current) return;
      if (threads) colourThreads(threads.map(path => ({ path })));
      for (const [slot, date] of slots) {
        const day = days[date];
        if (day) draw(slot, date, {
          day: diaryDays(day.diary).days.at(-1), milestones: day.milestones,
          dreams: day.dreams.map(x => ({ ...x, words: firstWords(x.opening) })),
        });
      }
    }
  } catch { /* The page stands without its links. */ }
}

// ---------------------------------------------------------------- Diary
// The days as a calendar, a month at a time (newest first); a day written on shows its title.
// An entry reads as a page: its date written out, its title, then the text; it leafs to the
// days before and after.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DIARY_ABOUT_PATH = 'README.md', DIARY_ABOUT_LABEL = 'About the diary';
export async function diary(v) {
  v.filter('Filter these days', q => {
    q = String(q ?? '').trim().toLowerCase();
    v.el.querySelectorAll('.dg-dday[data-key]').forEach(c => c.classList.toggle('dim', !!q && !c.dataset.title.toLowerCase().includes(q)));
  });
  const reload = iconButton('refresh', 'Reload', () => v.go(v.name, null, true));
  const folder = iconButton('folder-open', 'Open the folder in Explorer', () => window.dg.openFolder('diary'));
  v.actions(reload, folder);
  const r = await call('files', { area: 'diary' });
  if (!v.current) return;
  const { days, other } = diaryDays(r.files);
  if (other.some(f => f.path === DIARY_ABOUT_PATH)) {
    const open = keep => v.open('file', `diary:${DIARY_ABOUT_PATH}`, { label: DIARY_ABOUT_LABEL, keep });
    const about = iconButton('file-text', DIARY_ABOUT_LABEL, () => open(false));
    about.addEventListener('contextmenu', e => {
      e.preventDefault();
      menu([{ label: 'Open in a new tab', action: () => open(true) }, '-', ...fileMenu('diary', DIARY_ABOUT_PATH)]);
    });
    v.actions(reload, about, folder);
  }
  const files = other.filter(f => f.path !== DIARY_ABOUT_PATH);
  if (!days.length && !files.length) { v.el.innerHTML = emptyCard('No diary yet', 'To start one, say <i>write today’s diary</i> in an agent session in this project.'); return; }
  v.crumb([`${days.length} ${days.length === 1 ? 'day' : 'days'}`]);
  const byMonth = new Map();
  for (const d of days) { const m = d.date.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(d); }
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const month =([ym, list]) => {
    const [y, m] = ym.split('-').map(Number), first = new Date(y, m - 1, 1).getDay(), count = new Date(y, m, 0).getDate();
    const cells = Array.from({ length: first }, () => '<span class="dg-dday out"></span>');
    for (let day = 1; day <= count; day++) {
      const iso = `${ym}-${String(day).padStart(2, '0')}`, e = list.filter(x => x.date === iso);
      cells.push(e.length
        ? `<button type="button" class="dg-dday has" data-key="${esc(e[0].key)}" data-date="${iso}" data-title="${esc(e.map(x => x.title).join(' · '))}" title="${esc(e.map(x => x.title).join('\n'))}"><b>${day}${iso === today ? '<em>today</em>' : ''}</b><span>${esc(e[0].title)}</span></button>`
        : `<span class="dg-dday"><b>${day}${iso === today ? '<em>today</em>' : ''}</b></span>`);
    }
    return `<section class="dg-dmonth"><h3>${MONTHS[m - 1]} <span>${y}</span><small>${list.length} ${list.length === 1 ? 'day' : 'days'}</small></h3>
      <div class="dg-dcal">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(w => `<span class="dg-dwd">${w}</span>`).join('')}${cells.join('')}</div></section>`;
  };
  v.el.innerHTML = `<div class="dg-diary">${files.map(f => `<div class="dg-row file" tabindex="0" data-key="diary:${esc(f.path)}"><span class="c-title">${esc(f.label)}</span><span class="c-area"></span></div>`).join('')}
    ${[...byMonth].reverse().map(month).join('')}</div>`;
  wireRows(v.el, '.dg-row[data-key]', (row, keep) => v.open('file', row.dataset.key, { label: row.querySelector('.c-title').textContent, keep }), row => fileMenu('diary', row.dataset.key.slice(6)));
  // The days written on, earliest first: the arrow keys move through them. Left and Right: the day
  // before or after; Up and Down: a week earlier or later, or the nearest day written on beyond it.
  const written = [...v.el.querySelectorAll('.dg-dday[data-key]')].sort((a, b) => a.dataset.date.localeCompare(b.dataset.date));
  const shift = (iso, n) => { const t = new Date(iso + 'T12:00:00'); t.setDate(t.getDate() + n); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const step = (c, key) => {
    const i = written.indexOf(c);
    if (key === 'ArrowLeft') return written[i - 1];
    if (key === 'ArrowRight') return written[i + 1];
    if (key === 'ArrowUp') { const to = shift(c.dataset.date, -7); return written.filter(x => x.dataset.date <= to).pop(); }
    if (key === 'ArrowDown') { const to = shift(c.dataset.date, 7); return written.find(x => x.dataset.date >= to); }
    if (key === 'Home') return written[0];
    if (key === 'End') return written.at(-1);
  };
  v.el.querySelectorAll('.dg-dday[data-key]').forEach(c => {
    const open = keep => { v.el.querySelectorAll('.dg-dday.selected').forEach(x => x.classList.remove('selected')); c.classList.add('selected'); v.open('file', c.dataset.key, { label: c.dataset.title, keep }); };
    c.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); open(e.ctrlKey); return; }
      const to = step(c, e.key);
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      if (to) { to.focus(); to.scrollIntoView({ block: 'nearest' }); to.click(); }
    });
    c.addEventListener('click', () => open(false));
    c.addEventListener('dblclick', () => open(true));
    c.addEventListener('contextmenu', e => { e.preventDefault(); menu([{ label: 'Open', action: () => open(false) }, { label: 'Open in a new tab', action: () => open(true) }, '-', ...fileMenu('diary', c.dataset.key.slice(6))]); });
  });
  const el = v.el;
  const shown = e => {
    if (!v.current) return;
    const c = el.querySelector(`.dg-dday[data-key="${CSS.escape(e.detail)}"]`);
    if (!c || c.classList.contains('selected')) return;
    el.querySelectorAll('.dg-dday.selected').forEach(x => x.classList.remove('selected'));
    c.classList.add('selected');
    c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  window.addEventListener('dg:diary-shown', shown);
  v.onLeave(() => window.removeEventListener('dg:diary-shown', shown));
  pick(v, v.param && v.el.querySelector(`.dg-dday[data-key="${CSS.escape(v.param)}"]`), v.el.querySelector('.dg-dday[data-key]'));
}

async function diaryPage(d, path) {
  const [t, list] = await Promise.all([call('file', { area: 'diary', path }), call('files', { area: 'diary' })]);
  if (!d.current) return;
  const { days } = diaryDays(list.files), i = days.findIndex(x => x.path === path), me = days[i];
  let text = t.text, title = me?.title || path;
  const h1 = text.match(/^\s*#\s+(.+)\r?\n/);
  if (h1) { title = h1[1].trim(); text = text.slice(h1[0].length); }
  if (me) text = text.replace(new RegExp(`^\\s*${me.date}\\.?\\s*\\r?\\n`), '');
  d.label(title);
  const leaf = (x, dir) => x ? `<button type="button" class="dg-leaf ${dir}" data-key="${esc(x.key)}" data-title="${esc(x.title)}">${dir === 'prev' ? '←' : ''}<span><small>${esc(longDate(x.date))}</small>${esc(x.title)}</span>${dir === 'next' ? '→' : ''}</button>` : '<span></span>';
  d.el.innerHTML = `<article class="dg-page">${me ? `<div class="dg-page-date">${esc(longDate(me.date))}</div>` : ''}<h1 class="dg-page-title">${esc(title)}</h1>
    <div class="md-body dg-side dg-page-text">${md(text)}</div><div class="dg-links-slot"></div>${me ? `<nav class="dg-leaves">${leaf(days[i - 1], 'prev')}${leaf(days[i + 1], 'next')}</nav>` : ''}</article>`;
  const links = me && fillLinks(d, [[d.el.querySelector('.dg-links-slot'), me.date]], 'diary');
  d.el.querySelectorAll('.dg-leaf').forEach(b => b.addEventListener('click', () => d.open('file', b.dataset.key, { label: b.dataset.title })));
  // The calendar marks the day shown, also when you leaf to it or switch tabs here.
  window.dispatchEvent(new CustomEvent('dg:diary-shown', { detail: `diary:${path}` }));
  d.actions(iconButton('folder-open', 'Open the folder in Explorer', () => window.dg.openFolder('diary')));
  await links;
}


// A profile or diary file, in the Detail panel. key: "profile:public/bio.md".
export async function fileDetail(d, key) {
  const at = key.indexOf(':'), area = key.slice(0, at), path = key.slice(at + 1);
  if (path.endsWith('/') || !path) return galleryDetail(d, area, path);
  if (PIC.test(path)) return pictureDetail(d, area, path);
  if (!/\.md$/i.test(path)) {
    d.label(baseName(path));
    d.actions(iconButton('external', 'Open with its own app', () => window.dg.file('open', area, path)),
      iconButton('folder-open', 'Show in Explorer', () => window.dg.file('reveal', area, path)));
    const r = await window.dg.text(area, path);
    if (!d.current) return;
    if (!r) d.el.innerHTML = emptyCard('This file is gone', '', true);
    else if (r.text != null) d.el.innerHTML = `<pre class="dg-pre dg-file-text">${esc(r.text)}</pre>`;
    else d.el.innerHTML = emptyCard(baseName(path), r.tooLarge ? 'This file is over 5 MB: open it with its own app.' : 'This isn’t text or a picture: open it with its own app.');
    return;
  }
  if (area === 'diary' && /^\d{4}-\d{2}-\d{2}/.test(path)) return diaryPage(d, path);
  const t = await call('file', { area, path });
  if (!d.current) return;
  d.label(area === 'diary' && path === DIARY_ABOUT_PATH ? DIARY_ABOUT_LABEL : fileRow(area, { path }).title);
  d.el.innerHTML = reading(md(t.text));
  d.actions(iconButton('folder-open', 'Open the folder in Explorer', () => window.dg.openFolder(area)));
}

// ---------------------------------------------------------------- Milestones
let editNext = null;   // a thread just made opens with its editor

// A thread's Markdown (as milestones/show gives it): its name and about, then each milestone with
// its steps, other fields, text and measure line; problems after a rule.
function parseThread(text) {
  const [main, ...rest] = String(text || '').replace(/\r\n/g, '\n').split(/\n---\n/);
  const parts = main.split(/^## /m);
  const head = parts.shift().trim(), name = (head.match(/^#\s+(.+)$/m) || [])[1] || '';
  const about = head.replace(/^#\s+.+$/m, '').trim();
  const milestones = parts.map(p => {
    const [line, ...after] = p.split('\n'), m = line.match(/^(\d{4}-\d{2}-\d{2})\s*[—–-]\s*(.*)$/);
    const paras = after.join('\n').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
    const out = { date: m ? m[1] : '', title: (m ? m[2] : line).trim(), steps: '', fields: [], measure: '', body: '' };
    const body = [];
    // Steps and other "Field: value" lines lead a paragraph, alone or with the text right under them.
    for (const x of paras) {
      const lines = x.split('\n');
      while (lines.length) {
        const l = lines[0].trim();
        if (/^Steps:/.test(l)) out.steps = l.replace(/^Steps:\s*/, '');
        else if (/^[A-Z][A-Za-z ]{0,24}: \S/.test(l) && l.length < 160 && !/[「」]/.test(l)) out.fields.push(l);
        else break;
        lines.shift();
      }
      const rest = lines.join('\n').trim();
      if (!rest) continue;
      if (/^\*[^*].*\*$/.test(rest) && !rest.includes('\n')) out.measure = rest.slice(1, -1);
      else body.push(rest);
    }
    out.body = body.join('\n\n');
    return out;
  });
  return { name, about, milestones, problems: rest.join('\n---\n').trim() };
}
let quietThread = null;   // a thread reloaded after an edit here: no run through it
let glideTarget = null;   // { path, date, title }: the milestone a row asked for; else its end
let openThread = null;   // the one thread laid out in the list; none until a click
let expandThreads = false;   // show nested rows only when asked, for this launch
// A run through a page: from the top (or from where it is), to `to()`, the scroll top to reach,
// asked each frame so links filling in on the way don't throw it off. Moving from the first frame,
// slowing at the end; scrolling, a click or a key stops it.
let gliding = null;
function glide(el, to = () => el.scrollHeight - el.clientHeight, fromTop = true) {
  gliding?.();
  if (fromTop) el.scrollTop = 0;
  let stop = false;
  gliding = () => { stop = true; };
  requestAnimationFrame(() => {
    const from = el.scrollTop, max = () => el.scrollHeight - el.clientHeight;
    const goal = () => Math.max(0, Math.min(max(), to()));
    if (Math.abs(goal() - from) < 2 || !el.isConnected) return;
    const time = Math.min(3200, Math.max(900, Math.abs(goal() - from) * 0.9));
    const ease = t => 1 - (1 - t) ** 2;
    let start = null;
    const halt = () => { stop = true; };
    for (const type of ['wheel', 'mousedown', 'keydown', 'touchstart']) el.addEventListener(type, halt, { once: true, passive: true });
    const step = now => {
      if (stop || !el.isConnected) return;
      start ??= now;
      const t = Math.min(1, (now - start) / time);
      el.scrollTop = from + (goal() - from) * ease(t);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
// The scroll top that shows a milestone's section at the top of the page, with a little room.
const sectionTop = (el, s) => s.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 16;
// A row of the Milestones list: its thread's page, run through to that milestone (or to its end).
function openMilestone(v, path, name, target, keep) {
  glideTarget = { path, ...(target || {}) };
  Promise.resolve(v.open('thread', path, { label: name, keep })).then(() => {
    // The page was open already, so it didn't draw again: it runs from where it is.
    if (glideTarget) { window.dispatchEvent(new CustomEvent('dg:glide-to', { detail: glideTarget })); glideTarget = null; }
  });
}
// 「…」 quotes in her words, set apart from the text around them.
const quotes = html => html.replace(/「([^」<]*)」/g, '<q class="dg-q">「$1」</q>');

export async function milestones(v) {
  v.filter('Filter these threads');
  const newThread = async () => {
    const r = await dialog({ title: 'New thread', text: 'A thread is a long line of your life; its milestones are the turning points on it.', fields: [{ name: 'name', label: 'Name' }], ok: 'Create',
      check: async x => x.name.trim() ? null : 'Type a name.' });
    if (!r) return;
    const made = await act(null, 'milestones/new', { name: r.name });
    if (!made) return;
    editNext = made.path;
    await load();
    v.open('thread', made.path, { label: r.name.trim(), keep: true });
  };
  let drawList, mark, shownMilestone, selectLink = v.param, selectingFirst = false;
  v.onLeave(() => { if (mark) window.removeEventListener('dg:thread-shown', mark); });
  const ask = async force => {
    let decided = false;
    await askSuggestions('milestones', { force, current: () => v.current, onDecided: () => { decided = true; } });
    if (decided && v.current) await load();
  };
  const expand = iconButton('list-tree', 'Expand milestone rows', () => {
    expandThreads = !expandThreads;
    if (expandThreads && v.activeDetail?.kind === 'thread') openThread ??= v.activeDetail.key;
    showExpand();
    drawList?.();
  });
  const showExpand = () => {
    expand.classList.toggle('on', expandThreads);
    expand.setAttribute('aria-pressed', String(expandThreads));
    expand.title = expandThreads ? 'Hide milestone rows under threads' : 'Expand milestone rows under threads';
  };
  showExpand();
  v.actions(iconButton('plus', 'New thread', newThread), expand,
    iconButton('sparkles', 'Suggested milestones from your wrap-ups, one at a time', () => ask(true)),
    iconButton('folder-open', 'Open the folder in Explorer', () => window.dg.openFolder('milestones')));
  // The threads, plainly, each with its colour; its page in Detail is where it reads as a story.
  const load = async () => {
    const r = await call('milestones');
    if (!v.current) return;
    if (!r.rows.length) { drawList = null; v.el.innerHTML = emptyCard('No threads yet', 'Press + to start one, or agree to a suggestion from a wrap-up.'); v.crumb([]); return; }
    const threads = r.rows.filter(t => t.count != null), waiting = r.rows.filter(t => t.count == null);
    colourThreads(threads);
    v.crumb([`${threads.length} ${threads.length === 1 ? 'thread' : 'threads'}`, waiting.length ? `${waiting.length} suggested` : null]);
    // Each thread opens like a folder of its milestones, newest first; the threads go by their
    // newest milestone, so the list's first milestone is the newest of all, and is what opens.
    const lanes = threads.map(t => ({ ...t, ms: (t.milestones || []).filter(m => m.date).sort((a, b) => b.date.localeCompare(a.date)) }))
      .sort((a, b) => (b.ms[0]?.date || '').localeCompare(a.ms[0]?.date || ''));
    const short = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    // One thread is laid out at a time, on a click; a click on another folds the one before.
    if (!lanes.some(t => t.path === openThread)) openThread = null;
    // A link from another page: its milestone's thread laid out, the milestone selected and run to.
    let want = null;
    try { want = selectLink ? JSON.parse(selectLink) : null; } catch {}
    selectLink = null;
    if (want && lanes.some(t => t.path === want.path)) openThread = want.path;
    const milestoneRow = ({ path, date, title } = {}) => date ? [...v.el.querySelectorAll('.dg-ms')]
      .find(x => x.dataset.path === path && x.dataset.date === date && x.dataset.title === title) : undefined;
    const draw = focus => {
      const thread = t => { const open = expandThreads && t.path === openThread;
        return `<div class="dg-row file tree dir${open ? ' open' : ''}" tabindex="0" data-path="${esc(t.path)}" data-name="${esc(t.name)}" style="--th:${threadColour(t.path)};--depth:0">
          <span class="c-title"><i class="dg-th-dot"></i><span>${esc(t.name)}</span></span><span class="c-area">${t.count}</span></div>
          ${open ? t.ms.map(m => `<div class="dg-row file tree dg-ms" tabindex="0" data-path="${esc(t.path)}" data-name="${esc(t.name)}" data-date="${esc(m.date)}" data-title="${esc(m.title)}" style="--th:${threadColour(t.path)};--depth:1" title="${esc(`${m.date} — ${m.title}`)}">
            <span class="c-title"><span>${esc(m.title)}</span></span><span class="c-area">${short(m.date)}</span></div>`).join('') : ''}`; };
      v.el.innerHTML = `<div class="dg-list">${lanes.map(thread).join('')}</div>
        ${waiting.length ? `<h3 class="dg-h dg-wait-h">Waiting for you</h3><div class="dg-list">${waiting.map(t => `<div class="dg-row file waiting" tabindex="0" data-path="${esc(t.path)}" data-name="${esc(t.name)}" style="--th:var(--line)">
          <span class="c-title"><i class="dg-th-dot"></i>${esc(t.name)}</span><span class="c-area">suggested</span></div>`).join('')}</div>` : ''}`;
      // A thread's row toggles its list and opens its page. Right and Left only lay out and fold.
      const toggle = path => { openThread = openThread === path ? null : path; draw(path); };
      wireRows(v.el, '.dg-row[data-path]', (r, keep) => {
        const dir = r.classList.contains('dir');
        if (dir && !selectingFirst) {
          if (expandThreads && openThread === r.dataset.path && !keep) toggle(r.dataset.path);
          else { openThread = r.dataset.path; draw(r.dataset.path); }
        }
        openMilestone(v, r.dataset.path, r.dataset.name, r.dataset.date ? { date: r.dataset.date, title: r.dataset.title } : null, keep);
      }, r => fileMenu('milestones', r.dataset.path));
      v.el.querySelectorAll('.dg-row.dir').forEach(r => r.addEventListener('keydown', e => {
        if (!expandThreads) return;
        const open = openThread === r.dataset.path;
        if ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open)) { e.preventDefault(); toggle(r.dataset.path); }
      }));
      milestoneRow(shownMilestone)?.classList.add('selected');
      v.syncDetail();
      if (focus) v.el.querySelector(`.dg-row.dir[data-path="${CSS.escape(focus)}"]`)?.focus();
    };
    drawList = draw;
    draw();
    // The row of what the page shows stays marked: the milestone glided to, else its thread.
    const el = v.el;
    if (mark) window.removeEventListener('dg:thread-shown', mark);
    mark = e => {
      if (!v.current) return;
      const { path } = e.detail;
      shownMilestone = e.detail;
      const r = milestoneRow(shownMilestone)
        || el.querySelector(`.dg-row.dir[data-path="${CSS.escape(path)}"], .dg-row.waiting[data-path="${CSS.escape(path)}"]`);
      if (!r || r.classList.contains('selected')) return;
      el.querySelectorAll('.dg-row.selected').forEach(x => x.classList.remove('selected'));
      r.classList.add('selected');
      r.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('dg:thread-shown', mark);
    const wanted = want && (milestoneRow(want)
      || v.el.querySelector(`.dg-row.dir[data-path="${CSS.escape(want.path)}"]`));
    if (wanted?.classList.contains('dg-ms')) pick(v, wanted);
    else if (wanted) { wanted.focus({ preventScroll: true }); openMilestone(v, want.path, wanted.dataset.name, want, false); }
    else {
      // The default preview scrolls like any whole thread, without toggling its list or taking focus.
      selectingFirst = true;
      v.first(v.el.querySelector('.dg-row[data-path]'));
      selectingFirst = false;
    }
  };
  await load();
  ask(false);
}

// A thread, in the Detail panel: read it, edit it, its history, delete from it.
export async function threadDetail(d, path) {
  const data = await call('milestones/show', { path });
  if (!d.current) return;
  // A page, as a diary entry is: the thread's name and what it is about, then each milestone with
  // its date written out; the steps and measures are references, set small under it.
  const th = parseThread(data.text);
  if (!hasThreadColour(path)) { const list = await call('milestones').catch(() => null); if (!d.current) return; if (list) colourThreads(list.rows.filter(t => t.count != null)); }
  const page = th.name && !data.suggestions
    ? `<article class="dg-page dg-tpage" style="--th:${threadColour(path)}"><div class="dg-page-date">A thread · ${th.milestones.length} ${th.milestones.length === 1 ? 'milestone' : 'milestones'}</div>
        <h1 class="dg-page-title">${esc(th.name)}</h1>${th.about ? `<div class="md-body dg-side dg-tabout">${quotes(md(th.about))}</div>` : ''}
        ${th.milestones.map(m => `<section class="dg-tm" data-date="${esc(m.date)}" data-title="${esc(m.title)}">
          <div class="dg-tm-date">${m.date ? esc(longDate(m.date)) : ''}</div><h2>${esc(m.title)}</h2>
          <div class="md-body dg-side">${quotes(md(m.body))}</div>
          <div class="dg-links-slot" data-date="${esc(m.date)}"></div>
          ${m.steps || m.fields.length || m.measure ? `<div class="dg-tm-refs">${m.steps ? `<span>Steps: ${esc(m.steps)}</span>` : ''}${m.fields.map(f => `<span>${esc(f)}</span>`).join('')}${m.measure ? `<span>${esc(m.measure)}</span>` : ''}</div>` : ''}</section>`).join('')}
        ${!th.milestones.length ? '<p class="dg-tm-none">No milestones on this thread yet.</p>' : ''}
        ${th.problems ? `<div class="md-body dg-side dg-tm-problems">${md(th.problems)}</div>` : ''}</article>`
    : reading(md(data.text));
  d.el.innerHTML = page + '<div class="dg-side-more" data-history></div>';
  const links = fillLinks(d, [...d.el.querySelectorAll('.dg-tm .dg-links-slot[data-date]')].map(slot => [slot, slot.dataset.date]), 'milestones');
  // A milestone always glides to its section. A whole thread glides to its end only if enabled.
  const article = d.el.querySelector('.dg-tpage');
  const run = (target, fromTop) => {
    const s = target?.date && [...d.el.querySelectorAll('.dg-tm')].find(x => x.dataset.date === target.date && x.dataset.title === target.title);
    d.bookmark = s ? target : null;
    window.dispatchEvent(new CustomEvent('dg:thread-shown', { detail: { path, date: s ? target.date : '', title: s ? target.title : '' } }));
    if (s) glide(d.el, () => sectionTop(d.el, s), fromTop);
    else if (!target?.date && prefs.milestoneScrollToBottom !== false) glide(d.el, undefined, fromTop);
    else gliding?.();
  };
  const target = glideTarget?.path === path ? glideTarget : null;
  glideTarget = null;
  if (quietThread === path) {
    quietThread = null; d.bookmark = null; d.el.scrollTop = 0;
    window.dispatchEvent(new CustomEvent('dg:thread-shown', { detail: { path } }));
  } else run(target || d.bookmark, true);
  const onGlide = e => {
    if (!d.current || (article && !article.isConnected) || !d.el.isConnected) { window.removeEventListener('dg:glide-to', onGlide); return; }
    if (e.detail.path === path) run(e.detail, false);
  };
  window.addEventListener('dg:glide-to', onGlide);
  const edit = async () => {
    const r = await dialog({ title: `Edit ${path}`, wide: true, ok: 'Save',
      text: 'A milestone is “## YYYY-MM-DD — title”, then “Steps: <block IDs>”, then what changed. Quotes in 「…」 must be found in a step.',
      fields: [{ name: 'text', type: 'code', value: data.raw }, { name: 'reason', label: 'Why (optional, kept in the milestones log)' }],
      check: async x => { try { const s = await call('milestones/save', { path, text: x.text, reason: x.reason }); toast('Saved.' + (s.notes || []).map(m => ' ' + m).join('')); } catch (e) { return e.message; } } });
    if (r) { d.keep(); quietThread = path; d.reload(); d.changed(); }
  };
  const history = async () => {
    const r = await call('milestones/history', { path });
    const box = $('[data-history]', d.el);
    if (!box) return;
    box.innerHTML = reading(md('## History\n\n' + (r.lines.map(l => '- ' + l).join('\n') || 'Nothing logged yet.')));
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const remove = async () => {
    const whole = data.suggestions ? 'The whole suggestions file' : 'The whole thread, every milestone';
    const opts = data.milestones.map((m, i) => [String(i), `${m.date} — ${m.title}`]).concat([['all', whole]]);
    const r = await dialog({ title: `Delete from ${path}`, text: 'For good. It is taken out of every kept version too, so it can’t be brought back.', danger: true, ok: 'Delete…',
      fields: [{ name: 'what', type: 'select', options: opts, value: opts[0][0] }, { name: 'reason', label: 'Why (optional, kept in the milestones log)' }] });
    if (!r) return;
    const label = r.what === 'all' ? whole.toLowerCase() : `the milestone ${opts.find(o => o[0] === r.what)[1]}`;
    if (await dialog({ title: `Delete ${label}?`, text: `From ${path}, for good. This can’t be undone.`, ok: 'Delete', danger: true }) === null) return;
    if (await act(null, 'milestones/delete', { path, what: r.what === 'all' ? 'all' : data.milestones[+r.what], reason: r.reason }, `Deleted ${label}.`)) {
      if (r.what === 'all') d.close(); else { quietThread = path; d.reload(); }
      d.changed();
    }
  };
  d.actions(iconButton('pencil', 'Edit this thread', edit), iconButton('scroll-text', 'History', history),
    iconButton('trash', 'Delete…', remove));
  if (editNext === path) { editNext = null; edit(); }
  await links;
}

// ---------------------------------------------------------------- Dreams
export async function dreams(v) {
  v.filter('Filter these dreams');
  let state = null, selectLink = v.param, shown;
  v.onLeave(() => { if (shown) window.removeEventListener('dg:dream-shown', shown); });
  // The nights plainly, newest first: when, the dream's first words, and the small moon of how
  // likely it is still in mind. The page in Detail is where it reads as a dream.
  const load = async () => {
    state = await call('dreams');
    if (!v.current) return;
    v.crumb([state.on ? 'they may come up by themselves' : 'off: only when you ask', `budget ${state.budget} tokens a session`]);
    if (!state.rows.length) { v.el.innerHTML = emptyCard('No dreams yet', 'Say “have a good dream” in an agent session, best after “wrap up”. A dream is for fun: it never becomes memory.'); return; }
    const rows = state.rows.map(r => ({ ...r, ...night(r.key), words: firstWords(r.opening) })).sort((a, b) => b.key.localeCompare(a.key, undefined, { numeric: true }));
    v.el.innerHTML = `<div class="dg-list">${rows.map(r => `<div class="dg-row dream" tabindex="0" data-k="${esc(r.key)}" data-label="${esc(r.words || r.key)}" title="${esc(r.key)}">
        <span class="dg-moon-cell" title="${r.strength ? Math.round(r.strength * 100) + '% likely still in mind' : 'Forgotten: it no longer comes to mind'}">${moon(r.strength, 16)}</span><span class="c-date">${esc(r.short)}</span><span class="c-title">${esc(r.words || r.key)}</span></div>`).join('')}</div>`;
    wireRows(v.el, '.dg-row[data-k]', (r, keep) => v.open('dream', r.dataset.k, { label: r.dataset.label, keep }),
      r => [{ label: 'Copy its name', action: () => copy(r.dataset.k) },
        { label: 'Open dreams folder in Explorer', action: () => window.dg.openFolder('dreams') }]);
    // The night the page shows stays marked, also when you leaf or switch tabs in Detail.
    const el = v.el;
    if (shown) window.removeEventListener('dg:dream-shown', shown);
    shown = e => {
      if (!v.current) return;
      const r = el.querySelector(`.dg-row[data-k="${CSS.escape(e.detail)}"]`);
      if (!r || r.classList.contains('selected')) return;
      el.querySelectorAll('.dg-row.selected').forEach(x => x.classList.remove('selected'));
      r.classList.add('selected');
      r.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('dg:dream-shown', shown);
    const wanted = selectLink && v.el.querySelector(`.dg-row[data-k="${CSS.escape(selectLink)}"]`);
    selectLink = null;
    pick(v, wanted, v.el.querySelector('.dg-row[data-k]'));
    v.syncDetail();
  };
  const toggle = async () => {
    const on = !state.on;
    if (await act(null, 'dreams/settings', { on }, on ? 'Dreams may come up by themselves.' : 'Dreaming is off: no dream comes up by itself. “Have a good dream” still works.')) load();
  };
  const budget = async () => {
    const r = await dialog({ title: 'Dream budget', text: 'Tokens a session may spend on dreams, on average. 0: none come up.', fields: [{ name: 'budget', type: 'number', value: state.budget }], ok: 'Set' });
    if (r && await act(null, 'dreams/settings', { budget: r.budget }, x => `Dream budget: ${x.budget} tokens a session on average.`)) load();
  };
  v.actions(iconButton('ellipsis', 'Dream settings', (_e, b) => popupMenu(b, [
    { label: 'Dreams may come up by themselves', icon: state?.on ? 'check' : null, action: toggle },
    { label: 'Budget…', hint: state ? String(state.budget) : '', action: budget },
  ])));
  await load();
}

export async function dreamDetail(d, key) {
  const x = await call('dream', { key, navigation: true });
  if (!d.current) return;
  let nav = x.navigation;
  if (!nav) { // Older memory systems don't include neighbours in the detail response.
    const all = await call('dreams').catch(() => null);
    const keys = (all?.rows || []).map(r => r.key).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const i = keys.indexOf(key);
    if (i >= 0) nav = { strength: all.rows.find(r => r.key === key)?.strength, prev: keys[i - 1], next: keys[i + 1] };
  }
  if (!d.current) return;
  const n = night(key);
  d.label(firstWords(x.text) || 'Dream ' + key);
  // A night page: deep blue paper with a few stars, the moon at this dream's phase over the date,
  // the dream, then what it was made from, small; it leafs to the nights before and after.
  const s = nav?.strength;
  const leaf = (k, dir) => k ? `<button type="button" class="dg-leaf ${dir}" data-k="${esc(k)}">${dir === 'prev' ? '←' : ''}<span><small>${esc(night(k).long)}</small></span>${dir === 'next' ? '→' : ''}</button>` : '<span></span>';
  d.el.innerHTML = `<article class="dg-night">
      <div class="dg-night-sky">${s == null ? '' : `${moon(s, 54)}<div class="dg-night-p">${s ? `<b>${Math.round(s * 100)}%</b> likely still in mind` : 'Forgotten'}</div>`}</div>
      <div class="dg-night-date">${esc(n.title)}</div>
      <div class="md-body dg-side dg-night-text">${md(x.text)}</div>
      <div class="dg-links-slot"></div>
      ${x.sources ? `<div class="dg-night-src"><div class="dg-night-h">What it was made from</div><div class="md-body dg-side">${md(x.sources)}</div></div>` : ''}
      ${nav ? `<nav class="dg-leaves">${leaf(nav.prev, 'prev')}${leaf(nav.next, 'next')}</nav>` : ''}</article>`;
  d.el.querySelectorAll('.dg-leaf').forEach(b => b.addEventListener('click', () => d.open('dream', b.dataset.k, { label: night(b.dataset.k).long })));
  const links = /^\d{4}-\d{2}-\d{2}/.test(key) && fillLinks(d, [[d.el.querySelector('.dg-links-slot'), key.slice(0, 10)]], 'dreams');
  window.dispatchEvent(new CustomEvent('dg:dream-shown', { detail: key }));
  d.actions(iconButton('trash', 'Delete this dream', async () => {
    if (await dialog({ title: `Delete dream ${key} for good?`, text: 'Its text and sources are removed and it never comes up again. This can’t be undone.', ok: 'Delete', danger: true }) === null) return;
    if (await act(null, 'dream/delete', { key }, `Dream ${key} is deleted.`)) { d.close(); d.changed(); }
  }));
  await links;
}

