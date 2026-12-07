// Memory: Levels, Search, Log, and a block in the Detail panel.
import { iconButton } from '../../../work/src/icons.js';
import { h, $, $$, esc, ico, call, prefs, savePrefs, toast, dialog, act, emptyCard, blockRows, wireRows, copy, datePicker } from '../ui.js';

const KINDS = ['event', 'fact', 'person', 'plan', 'question', 'idea'];
const n = x => Number(x || 0).toLocaleString();
const on = (btn, yes) => { btn.classList.toggle('on', !!yes); return btn; };

export const blockMenu = r => [{ label: 'Copy block ID', action: () => copy(r.dataset.id) }, { label: 'Copy title', action: () => copy(r.querySelector('.c-title')?.textContent || '') }];
// latest: preview the newest block (by date; the later in the list on a tie), not the first row.
function openRows(v, list, latest = false, preview = true) {
  wireRows(list, '.dg-row[data-id]', (r, keep) => v.open('block', r.dataset.id, { label: r.querySelector('.c-title')?.textContent || r.dataset.id, keep }), blockMenu);
  if (!preview) return;
  const rows = [...list.querySelectorAll('.dg-row[data-id]')];
  const pick = latest ? rows.reduce((best, r) => (!best || (r.querySelector('.c-date')?.textContent || '') >= (best.querySelector('.c-date')?.textContent || '') ? r : best), null) : rows[0];
  if (latest) pick?.scrollIntoView({ block: 'nearest' });
  v.first(pick);
}

// ---------------------------------------------------------------- Levels
export async function levels(v) {
  v.filter('Filter these blocks');
  let level = prefs.level || 1;
  const statusLine = s => {
    const bits = [];
    if (s.waiting) bits.push(`${s.waiting} ${s.waiting === 1 ? 'summary' : 'summaries'} waiting`);
    bits.push(s.last ? `updated ${s.last.date.slice(5)}${s.last.status !== 'applied' ? ' (' + s.last.status + ')' : ''}` : 'no update yet');
    if (s.dry_run) bits.push('dry run on');
    if (s.rolled) bits.push('rolled back: ' + s.rolled);
    return bits.join(' · ');
  };
  let latest = 0, closeStorage = null;
  const load = async () => {
    const current = level, ticket = ++latest;
    v.crumb([`Level ${current}${current === 7 ? ', the archive' : ''}`]);
    v.el.innerHTML = '<div class="dg-loading">Loading…</div>';
    try {
      const r = await call('level', { n: current, storage: true });
      if (!v.current || ticket !== latest) return;
      const { bar } = r, count = bar?.count ?? r.rows.length;
      const tokens = bar?.size ?? (current === 7 ? null : r.rows.reduce((sum, row) => sum + (row.tokens || 0), 0));
      const size = tokens == null ? '' : ` · ${n(tokens)}${bar?.limit ? ' of ' + n(bar.limit) : ''} tokens${bar?.limit && tokens > bar.limit ? ', over' : ''}`;
      v.crumb([`Level ${current}${current === 7 ? ', the archive' : ''}`, `${count} ${count === 1 ? 'block' : 'blocks'}${size}`]);
      v.el.innerHTML = r.rows.length ? `<div class="dg-list">${blockRows(r.rows)}</div>` : emptyCard(`Nothing on level ${current}`);
      openRows(v, v.el, v.param === 'latest');
    } catch (e) {
      if (v.current && ticket === latest) v.el.innerHTML = emptyCard('Could not open this level', esc(e.message), true);
    }
  };
  const pick = l => { level = l; prefs.level = l; savePrefs(); load(); };
  v.onSuspend(() => closeStorage?.());
  // The storage button does two things: it shows how full each level is, and a click on a level opens it.
  v.actions(iconButton('database', 'Levels: how full each is; click one to open it', (_e, b) => {
    if (closeStorage) { closeStorage(); return; }
    closeStorage = storage(b, statusLine, () => level, pick, () => { closeStorage = null; });
  }),
    iconButton('refresh', 'Reload', () => load()));
  await load();
}

// How full each level is, in Work's menu box under the button. Closes on a click outside or Escape.
function storage(anchor, statusLine, current, pick, onClose) {
  const box = h('div.popup-menu.dg-storage', { html: '<div class="dg-st-title">Levels, in tokens</div><div class="dg-st-foot" role="status">Counting tokens…</div>' });
  const listeners = new AbortController();
  const close = () => { listeners.abort(); box.remove(); onClose(); };
  const position = () => {
    const r = anchor.getBoundingClientRect();
    box.style.top = `${r.bottom + 4}px`;
    box.style.left = `${Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, r.right - box.offsetWidth))}px`;
  };
  document.body.append(box);
  position();
  document.addEventListener('mousedown', e => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); }, { signal: listeners.signal });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, { signal: listeners.signal });
  call('status').then(s => {
    if (listeners.signal.aborted) return;
    const rows = s.bars.map(b => {
      const pct = b.limit ? Math.min(100, Math.round(100 * b.size / b.limit)) : 0, over = b.limit && b.size > b.limit;
      return `<div class="dg-st-row${over ? ' over' : ''}${b.level === current() ? ' current' : ''}" data-level="${b.level}" tabindex="0" role="button" title="Open level ${b.level}"><span class="dg-st-l">L${b.level}</span>
      <span class="dg-st-bar">${b.limit ? `<i style="width:${pct}%"></i>` : ''}</span>
      <span class="dg-st-n">${b.count} ${b.count === 1 ? 'block' : 'blocks'}</span>
      <span class="dg-st-t">${b.limit ? `${n(b.size)} of ${n(b.limit)}` : `${n(b.size)}, the archive`}</span></div>`;
    }).join('');
    box.innerHTML = `<div class="dg-st-title">Levels, in tokens</div>${rows}<div class="dg-st-foot">${esc(statusLine(s))}</div>`;
    box.querySelectorAll('[data-level]').forEach(r => {
      const go = () => { close(); pick(+r.dataset.level); };
      r.addEventListener('click', go);
      r.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    });
    position();
  }).catch(e => { if (!listeners.signal.aborted) box.querySelector('.dg-st-foot').textContent = e.message; });
  return close;
}

// ---------------------------------------------------------------- Search
let searchWarm = false;
window.addEventListener('dg:memory-changed', () => { searchWarm = false; });

export async function search(v) {
  const f = { level: '0', kind: '', people: '', topics: '', area: '', since: '', until: '', q: '' };
  v.el.innerHTML = `<div class="dg-form-top">
      <div class="filter-wrap dg-search">${ico('search', 15)}<input class="filter-input" id="q" placeholder="Words to look for, then Enter" spellcheck="false"></div>
      <select class="dg-select" id="s-level"><option value="0">Every level</option>${[1, 2, 3, 4, 5, 6, 7].map(i => `<option value="${i}">Level ${i}${i === 7 ? ' (archive)' : ''}</option>`).join('')}</select>
      <select class="dg-select" id="s-kind"><option value="">Any kind</option>${KINDS.map(k => `<option>${k}</option>`).join('')}</select>
    </div>
    <div class="dg-form-top">
      <input class="dg-input" id="s-people" placeholder="People (comma)"><input class="dg-input" id="s-topics" placeholder="Topics (comma)">
      <input class="dg-input short" id="s-area" placeholder="Area">
      <label class="dg-date">From <input class="dg-input" id="s-since" spellcheck="false"></label><label class="dg-date">to <input class="dg-input" id="s-until" spellcheck="false"></label>
    </div>
    <div id="list">${emptyCard('Search the memory', 'Words, people or topics, then Enter. Every level, or one; level 7 is the archive.')}</div>`;
  const ids = { q: 'q', level: 's-level', kind: 's-kind', people: 's-people', topics: 's-topics', area: 's-area', since: 's-since', until: 's-until' };
  for (const [k, id] of Object.entries(ids)) $('#' + id, v.el).value = f[k] || '';
  let latest = 0;
  const list = $('#list', v.el);
  const render = (q, rows, provisional = false) => {
    const selected = list.querySelector('.dg-row.selected')?.dataset.id;
    v.crumb([q.q || 'filters', `${rows.length} ${provisional ? 'word matches' : 'found'}`]);
    const status = provisional ? '<div class="dg-loading" data-meaning-status role="status">Searching by meaning…</div>' : '';
    list.innerHTML = status + (rows.length ? `<div class="dg-list">${blockRows(rows, { level: true })}</div>`
      : provisional ? '' : emptyCard('Nothing found'));
    if (selected) list.querySelector(`.dg-row[data-id="${CSS.escape(selected)}"]`)?.classList.add('selected');
    openRows(v, list, false, !provisional && !selected);
    v.syncDetail();
  };
  const go = async () => {
    const ticket = ++latest;
    const current = () => v.alive && ticket === latest;
    const q = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, $('#' + id, v.el).value.trim()]));
    if (!q.q && !q.people && !q.topics && !q.since && !q.until && !q.area) { list.innerHTML = emptyCard('Type something to look for'); return; }
    const args = Object.fromEntries(Object.entries(q).filter(([, x]) => x !== '' && x !== '0'));
    list.innerHTML = '<div class="dg-loading" role="status">Searching…</div>';
    let wordMatches = false;
    if (q.q && !searchWarm) {
      // Word matches first, while the model starts; the full ranker finishes either way.
      const quick = await call('search/keywords', args).catch(() => null);
      if (!current()) return;
      if (quick?.rows.length) { render(q, quick.rows, true); wordMatches = true; }
      else if (quick) list.innerHTML = '<div class="dg-loading" role="status">Searching by meaning…</div>';
    }
    try {
      const r = await call('search', args);
      if (!current()) return;
      searchWarm = true;
      render(q, r.rows);
    } catch (e) {
      if (!current()) return;
      if (wordMatches) list.querySelector('[data-meaning-status]').textContent = 'Showing word matches. Meaning search could not finish: ' + e.message;
      else list.innerHTML = emptyCard('Search failed', esc(e.message), true);
    }
  };
  $$('input', v.el).forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') go(); }));
  datePicker($('#s-since', v.el)); datePicker($('#s-until', v.el));
  $$('select, #s-since, #s-until', v.el).forEach(s => s.addEventListener('change', () => go()));
  $('#q', v.el).focus();
}

// ---------------------------------------------------------------- Log
export async function log(v) {
  v.el.innerHTML = `<div class="dg-form-top"><input class="dg-input" id="l-id" placeholder="Only this block ID"><input class="dg-input short" id="l-since" placeholder="Since YYYY-MM-DD"></div>
    <pre class="dg-pre" id="out">…</pre>`;
  const go = async () => {
    try {
      const r = await call('log', { id: $('#l-id', v.el).value.trim(), since: $('#l-since', v.el).value.trim() });
      $('#out', v.el).textContent = r.lines.join('\n') || 'Nothing.';
      v.crumb(['every change to the memory, newest last', `${r.lines.length} lines`]);
      v.el.scrollTop = v.el.scrollHeight;
    } catch (e) { toast(e.message, 'error'); }
  };
  $$('input', v.el).forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') go(); }));
  v.actions(iconButton('refresh', 'Reload', go));
  await go();
}

// ---------------------------------------------------------------- a block, in the Detail panel
export async function blockDetail(d, id) {
  const b = await call('block', { id });
  if (!d.current) return;
  if (b.sealed) {
    d.label(id);
    d.el.innerHTML = `<article class="md-body dg-side">${ico('lock', 18)}<p><b>${esc(id)}</b> is sealed: its text is encrypted and hidden from every agent. <code>memtool sealed ${esc(id)}</code> reads it with your passphrase.</p></article>`;
    return;
  }
  const live = b.copies[0], blk = live.block;
  d.label(blk ? blk.title : id);
  const hide = ['Replaced by', 'Settled by', 'Recalled'];
  const tags = blk ? blk.tags.filter(([k]) => !hide.includes(k)) : [];
  const meta = blk ? [blk.date, ...tags.map(([k, val]) => ['Kind', 'Status', 'Area'].includes(k) ? val : `${k}: ${val}`)] : [];
  const older = b.copies.slice(1);
  d.el.innerHTML = blk ? `<article class="md-body dg-side">
      <h2 class="dg-title">${esc(blk.title)}</h2>
      <p class="dg-meta">${meta.map(esc).join(' · ')} · level ${b.level}${b.public ? ' · public' : ''}</p>
      <div class="dg-text">${esc(blk.text)}</div>
      <p class="dg-meta">${esc(id)}${blk.source ? ' · ' + esc(blk.source) : ''}</p>
      <h3 class="dg-h">Uses</h3><p class="dg-meta">${b.uses.length ? b.uses.map(u => esc(u.date + ' ' + u.kind)).join(', ') : 'none yet'}</p>
      ${older.map(c => `<h3 class="dg-h">Older copy · level ${c.level}</h3><pre class="dg-pre">${esc(c.raw)}</pre>`).join('')}
      <div data-history></div></article>`
    : `<article class="md-body dg-side"><pre class="dg-pre">${esc(live.raw)}</pre></article>`;

  const history = async () => {
    const r = await call('block/history', { id });
    const box = $('[data-history]', d.el);
    if (!box) return;
    box.innerHTML = `<h3 class="dg-h">History</h3><pre class="dg-pre">${esc(r.lines.join('\n') || 'Nothing in the log yet.')}</pre>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const edit = async () => {
    const r = await dialog({ title: `Correct ${id}`, wide: true, ok: 'Save', text: 'Quotes in 「…」 must stay word for word. The program checks the block when you save.',
      fields: [{ name: 'text', type: 'code', value: live.raw }, { name: 'reason', label: 'Why (kept in the log with the change)' }],
      check: async x => {
        if (!x.reason.trim()) return 'Say why; the reason is kept in the log.';
        try { const res = await call('block/correct', { id, text: x.text, reason: x.reason }); toast(`Corrected ${id}.` + (res.notices || []).map(m => ' ' + m).join('')); } catch (e) { return e.message; }
      } });
    if (r) { d.reload(); d.changed(); }
  };
  const pub = async () => {
    const r = await dialog({ title: `Make ${id} ${b.public ? 'private' : 'public'}?`, text: b.public ? 'Only you and your agents will see it.' : 'Public means other people may see it.',
      fields: [{ name: 'reason', label: 'Why (optional)' }] });
    if (r && await act(null, 'block/public', { id, public: !b.public, reason: r.reason }, `${id} is now ${b.public ? 'private' : 'public'}.`)) d.reload();
  };
  const seal = async () => {
    const { set_up } = await call('seal');
    const fields = set_up ? [{ name: 'p1', type: 'password', label: 'Passphrase' }]
      : [{ name: 'p1', type: 'password', label: 'Choose a passphrase. Without it, sealed blocks can’t be read again.' }, { name: 'p2', type: 'password', label: 'The passphrase again' }];
    fields.push({ name: 'reason', label: 'Why (optional)' });
    const r = await dialog({ title: `Seal ${id}`, text: 'Its text is encrypted and hidden from every agent and every search. The passphrase is not kept.', fields, ok: 'Seal', danger: true,
      check: async x => { try { await call('block/seal', { id, ...x }); } catch (e) { return e.message; } } });
    if (r) { toast(`Sealed ${id}. No agent or search will see it.`); d.close(); d.changed(); }
  };
  d.actions(
    blk ? iconButton('pencil', 'Correct this block', edit) : null,
    iconButton('scroll-text', 'History', history),
    on(iconButton('flag', b.public ? 'Public: make it private' : 'Private: make it public', pub), b.public),
    iconButton('lock', 'Seal', seal));
}

