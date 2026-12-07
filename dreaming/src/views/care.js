// Care: Fixes, Skipped, Doctor, Evaluate, Settings.
import { iconButton, popupMenu } from '../../../work/src/icons.js';
import { h, icon, $, esc, call, prefs, savePrefs, toast, dialog, act, emptyCard, wireRows, copy, resultCard, tell } from '../ui.js';
import { md } from '../reading.js';

const btn = (label, ic, onClick, cls = '') => { const b = h('button.btn' + cls, { type: 'button' }, ic ? icon(ic, 15) : null, label); b.onclick = onClick; return b; };

// ---------------------------------------------------------------- Fixes
const FIX_KIND = { correct: 'Correct', 'take-out': 'Take out', 'undo-update': 'Undo update' };
const FIX_TITLE = { correct: 'Correct a block', 'take-out': 'Take a block out', 'undo-update': 'Undo the last update' };
export async function fixes(v) {
  v.filter('Filter these fixes');
  const load = async () => {
    const r = await call('fixes', { all: prefs.fixAll ? '1' : '' });
    if (!v.current) return;
    v.crumb([prefs.fixAll ? 'all, decided ones too' : 'waiting for you', `${r.rows.length}`]);
    // What it does first, then why (the room goes to the why), the block it touches, and whether it's decided.
    v.el.innerHTML = r.rows.length ? `<div class="dg-list">${r.rows.map(f => `<div class="dg-row fix" tabindex="0" data-id="${esc(f.id)}" data-block="${esc(f.block)}" title="${esc(f.reason)} (${esc(f.by)})">
        <span class="c-kind">${esc(FIX_KIND[f.kind] || f.kind)}</span><span class="c-title">${esc(f.reason)}</span>
        <span class="c-area">${esc(f.block || 'the last update')}</span><span class="c-num ${f.status === 'open' ? '' : 'faint'}">${f.status === 'open' ? '' : esc(f.status)}</span></div>`).join('')}</div>`
      : emptyCard(prefs.fixAll ? 'No fixes' : 'No fixes waiting', 'When an agent finds something wrong in an old block, it suggests a fix here. Nothing changes until you approve one.');
    wireRows(v.el, '.dg-row[data-id]', (row, keep) => v.open('fix', row.dataset.id, { label: 'Fix ' + row.dataset.id, keep }),
      row => [{ label: 'Copy fix ID', action: () => copy(row.dataset.id) }, { label: 'Copy block ID', visible: !!row.dataset.block, action: () => copy(row.dataset.block) }]);
  };
  v.actions(iconButton('ellipsis', 'More', (_e, b) => popupMenu(b, [
    { label: 'Show decided ones too', icon: prefs.fixAll ? 'check' : null, action: () => { prefs.fixAll = !prefs.fixAll; savePrefs(); load(); } },
  ])));
  await load();
}

export async function fixDetail(d, id) {
  d.el.innerHTML = '<div class="dg-loading">Working out what it would do…</div>';
  const f = await call('fix', { id });
  if (!d.current) return;
  d.label(`Fix ${id}`);
  d.el.innerHTML = `<article class="md-body dg-side dg-fix">${fixHtml(f.text)}<div class="dg-buttons"></div></article>`;
  if (!f.open) return;
  const approve = btn('Approve', 'check', async e => { if (await act(e.currentTarget, 'fix/approve', { id }, `Fix ${id} is applied.`)) { d.close(); d.changed(); } }, '.primary');
  const decline = btn('Decline…', null, async () => {
    const r = await dialog({ title: `Decline fix ${id}?`, text: 'The memory stays as it is.', fields: [{ name: 'reason', label: 'Why (optional)' }], ok: 'Decline', danger: true });
    if (r && await act(null, 'fix/decline', { id, reason: r.reason }, `Declined fix ${id}; memory is unchanged.`)) { d.close(); d.changed(); }
  });
  $('.dg-buttons', d.el).append(decline, approve);
}

// The memory's own preview of a fix, laid out: what it is, why, then what it would change.
// Its text: a head line ("Fix ID · kind · block · suggested by … on …"), "Why: …", maybe
// "Status: …", then the change: a diff, a block's text, or what an undo would take back.
function fixHtml(text) {
  const parts = text.split(/\n\s*\n/);
  const head = (parts.shift() || '').split(' · ');
  const kind = head[1] || '', by = head.find(x => x.startsWith('suggested by')) || '';
  const block = kind !== 'undo-update' && head[2] && !head[2].startsWith('suggested') ? head[2] : '';
  const extra = head.filter(x => x.startsWith('for loose end'));
  let html = `<h2 class="dg-title">${esc(FIX_TITLE[kind] || 'Fix')}</h2>
    <p class="dg-meta">${[block, by.replace(/^suggested/, 'Suggested'), ...extra].filter(Boolean).map(esc).join(' · ')}</p>`;
  for (const p of parts) {
    const lines = p.split('\n');
    if (p.startsWith('Why: ')) html += `<h3>Why</h3><p>${esc(p.slice(5))}</p>`;
    else if (p.startsWith('Status: ')) html += `<p class="dg-fix-status">${esc(p.slice(8))}</p>`;
    else if (p.startsWith('The block, now and after the fix')) html += '<h3>The block, now and after</h3>';
    else if (lines.some(l => /^@@ /.test(l))) {
      html += `<pre class="dg-pre dg-diff">${lines.filter(l => !/^@@ /.test(l)).map(l =>
        `<span class="${l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}">${esc(l)}</span>`).join('\n')}</pre>`;
    }
    else if (lines[0].startsWith('### ')) html += `<h3>The block</h3><pre class="dg-pre">${esc(p)}</pre>`;
    else {
      const prose = lines.filter(l => !l.startsWith('- ')), items = lines.filter(l => l.startsWith('- '));
      if (prose.length) html += `<h3>What it does</h3><p>${esc(prose.join(' '))}</p>`;
      if (items.length) html += `<ul>${items.map(l => `<li>${esc(l.slice(2))}</li>`).join('')}</ul>`;
    }
  }
  return html;
}

// ---------------------------------------------------------------- Skipped
export async function skipped(v) {
  v.filter('Filter these sessions');
  const load = async () => {
    const r = await call('skips');
    if (!v.current) return;
    v.crumb(['sessions a summary found nothing worth keeping in', `${r.rows.length}`]);
    v.el.innerHTML = r.rows.length ? `<div class="dg-list">${r.rows.map((s, i) => `<div class="dg-row skip" tabindex="0" data-i="${i}" title="Undo this skip">
        <span class="c-date">${esc(s.date)}</span><span class="c-title">${esc(s.reason)}</span><span class="c-kind">${esc(s.session)}</span><span class="c-area">${esc(s.from)} to ${esc(s.to)}</span></div>`).join('')}</div>`
      : emptyCard('No skipped sessions');
    wireRows(v.el, '.dg-row[data-i]', async row => {
      const s = r.rows[+row.dataset.i];
      const x = await dialog({ title: `Undo the skip of ${s.session}?`, text: `${s.from} to ${s.to}. Skipped because: ${s.reason}. Its entries are read again at the next /summarize of the day.`,
        fields: [{ name: 'reason', label: 'Why (kept in the log)' }], ok: 'Undo the skip', check: y => y.reason.trim() ? null : 'Say why; the reason is kept in the log.' });
      if (x && await act(null, 'unskip', { session: s.session, seq: s.seq, reason: x.reason }, y => `${s.session} ${y.from} to ${y.to} are unread again; the next /summarize of the day summarizes them.`)) load();
    }, false);
  };
  await load();
}

// ---------------------------------------------------------------- Doctor
export async function doctor(v) {
  v.el.innerHTML = emptyCard('The doctor changes nothing', 'It looks at the checks, a refused update, sessions that can’t be read, loose ends still open, the install and the tests. A full run takes about half a minute.');
  const full = btn('Run the doctor', 'stethoscope', () => run(false), '.primary');
  const quick = btn('Quick', null, () => run(true));
  quick.title = 'Without the sessions, the install and the tests';
  v.tools(quick, full);
  const run = async q => {
    full.disabled = quick.disabled = true;
    v.el.innerHTML = `<div class="dg-loading">Looking…${q ? '' : ' (about half a minute)'}</div>`;
    try {
      const r = await call('doctor', { quick: q });
      if (!v.current) return;
      v.crumb([q ? 'quick' : 'full', r.problems.length ? `${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}` : 'no problems']);
      const list = (cls, xs) => xs.length ? `<ul class="${cls}">${xs.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : '';
      v.el.innerHTML = resultCard(r.problems.length ? `${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}` : 'No problems found',
        list('dg-problems', r.problems) + list('dg-notes', r.notes)
        + (r.problems.some(m => m.startsWith('loose end ')) ? '<p class="dg-meta">A loose end closes at a wrap-up, once a session says what is true now.</p>' : ''));
    } catch (e) { v.el.innerHTML = emptyCard('The doctor could not run', esc(e.message), true); }
    full.disabled = quick.disabled = false;
    v.refreshStatus();
  };
}

// ---------------------------------------------------------------- Evaluate
export async function evaluate(v) {
  const load = async () => {
    const r = await call('evaluate');
    if (!v.current) return;
    v.el.innerHTML = r.text ? `<div class="md-preview dg-read"><article class="md-body">${md(r.text)}</article></div>` : emptyCard('No evaluation yet', 'It measures how well the memory serves, and keeps the result in eval/log.md.');
  };
  const run = btn('Run', 'play', async e => {
    const x = await dialog({ title: 'Evaluate the memory', text: 'This can take a while. The result is kept in eval/log.md.', fields: [{ name: 'note', label: 'Why you’re running it (kept with the result)' }], ok: 'Run' });
    if (!x) return;
    toast('Evaluating…');
    if (await act(e.currentTarget, 'evaluate/run', { note: x.note }, y => y.message)) load();
  }, '.primary');
  v.crumb(['kept in eval/log.md']);
  v.tools(run);
  await load();
}

// ---------------------------------------------------------------- Settings
export async function settings(v) {
  const s = await call('settings');
  if (!v.current) return;
  // Progress shows as a toast; a result to read, in a dialog in the middle of the window.
  const say = t => { if (t) toast(t); };
  const done = (title, t) => { if (t) tell(title, t); };
  const row = (title, text, ...controls) => h('div.srv-item', null, h('div.srv-row.dg-set', null,
    h('div.dg-set-what', null, h('div.srv-name', { text: title }), h('div.dg-set-text', { text })), ...controls));
  const dry = h('input', { type: 'checkbox' }); dry.checked = !!s.dry_run;
  dry.onchange = async () => { if (await act(null, 'settings/dry-run', { on: dry.checked }, dry.checked ? 'Dry run is on: updates only write a report.' : 'Dry run is off: an update that passes is applied.')) v.refreshStatus(); };
  const scrollToBottom = h('input', { type: 'checkbox', 'aria-label': 'Scroll to bottom' });
  scrollToBottom.checked = prefs.milestoneScrollToBottom !== false;
  scrollToBottom.onchange = () => { prefs.milestoneScrollToBottom = scrollToBottom.checked; savePrefs(); };
  const fading = h('select.dg-select', null, h('option', { value: 'last_use' }, 'used longest ago'), h('option', { value: 'need' }, 'need score'));
  fading.value = s.fading;
  fading.onchange = async () => {
    const x = await dialog({ title: 'Change how levels 4 to 6 fade?', text: fading.value === 'need' ? 'Blocks with the lowest need score move down first.' : 'Blocks used longest ago move down first.',
      fields: [{ name: 'reason', label: 'Why (needed)' }], check: y => y.reason.trim() ? null : 'Say why.' });
    if (!x) { fading.value = s.fading; return; }
    const r = await act(null, 'settings/fading', { rule: fading.value, reason: x.reason }, y => `Fading on levels 4 to 6 now uses ${y.fading}.`);
    if (r) s.fading = r.fading; else fading.value = s.fading;
  };
  const check = btn('Check', null, async e => { const r = await act(e.currentTarget, 'check', {}); if (r) tell(r.ok ? 'All checks pass' : `${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}`, r.ok ? '' : r.errors.map(x => '- ' + x).join('\n')); });
  const rollback = btn('Roll back…', null, async () => {
    const x = await dialog({ title: 'Roll back to the end of a day', fields: [{ name: 'day', label: 'The day, YYYY-MM-DD' }, { name: 'reason', label: 'Why (kept in the log, optional)' }], ok: 'Next…',
      check: y => /^\d{4}-\d{2}-\d{2}$/.test(y.day.trim()) ? null : 'Type the day as YYYY-MM-DD.' });
    if (!x) return;
    const day = x.day.trim();
    try {
      say(`Working out what rolling back to ${day} would undo…`);
      const p = await call('rollback/plan', { day, reason: x.reason });
      const y = await dialog({ title: `Roll the memory back to the end of ${day}?`, detail: p.text, fields: [{ name: 'word', label: `Type ${day} to go on` }], ok: 'Roll back', danger: true,
        check: z => z.word.trim() === day ? null : `Type ${day} exactly to go on.` });
      if (!y) return;
      say(`Rolling back to ${day}…`);
      const r = await act(null, 'rollback/do', { day, reason: x.reason, word: y.word });
      if (r) done('Done', r.message); v.refreshStatus();
    } catch (e) { toast(e.message, 'error'); }
  });
  const undoRollback = btn('Undo…', null, async () => {
    try {
      const p = await call('rollback-undo/plan', {});
      if (await dialog({ title: 'Take the last rollback back?', detail: p.text, ok: 'Take it back', danger: true }) === null) return;
      const r = await act(null, 'rollback-undo/do', {}); if (r) done('Done', r.message); v.refreshStatus();
    } catch (e) { toast(e.message, 'error'); }
  });
  const undoUpdate = btn('Undo…', null, async () => {
    try {
      say('Working out what undoing the last update would do…');
      const p = await call('update-undo/plan', {});
      const x = await dialog({ title: `Undo the update of ${p.day}?`, detail: p.text, fields: [{ name: 'reason', label: 'Why (kept in the log, optional)' }], ok: 'Undo it', danger: true });
      if (!x) return;
      const r = await act(null, 'update-undo/do', { reason: x.reason }); if (r) done('Done', r.message); v.refreshStatus();
    } catch (e) { toast(e.message, 'error'); }
  });
  v.crumb([`memory in ${window.__dreaming?.info?.memory?.folder || ''}`]);
  v.el.innerHTML = '';
  v.el.append(h('div.dg-settings', null,
    h('div.srv-list', null,
      row('Dry run', 'Updates change nothing; they only write a report.', h('label.dg-switch', null, dry, h('span', { text: 'On' }))),
      row('Fading on levels 4 to 6', 'Which blocks move down first.', fading),
      row('Check the whole store', 'Every check, on every block. Changes nothing.', check)),
    h('div.dg-set-group', { text: 'Going back' }),
    h('div.srv-list', null,
      row('Roll back to the end of a day', 'Nothing is deleted: undoing the rollback brings it all back while the memory hasn’t changed since.', rollback),
      row('Undo the last rollback', 'Everything it undid is in force again.', undoRollback),
      row('Undo the last update', 'Only the last wrap-up: its summaries wait to be placed again; nothing is summarized again.', undoUpdate)),
    h('div.dg-set-group', { text: 'This app' }),
    h('div.srv-list', null,
      row('Scroll to bottom', 'Scroll to the bottom when the first thread opens in Milestones or when you click a thread. Clicking an individual milestone always scrolls to it.', h('label.dg-switch', null, scrollToBottom, h('span', { text: 'On' }))),
      row('Memory folder', window.__dreaming?.info?.memory?.folder || 'none', btn('Choose…', 'folder-open', async () => {
        const r = await window.dg.pickMemory();
        if (r.error) toast(r.error, 'error'); else if (r.folder) { window.__dreaming.info.memory = { folder: r.folder, ok: true }; toast('Opened ' + r.folder); v.go('levels'); }
      })),
      // Setup no longer opens it when it finishes (her word: nothing open after the install).
      row('Memory setup', 'Finds the memories on this account, brings each one the memory system this Work System carries, or makes a new one. It shows what would change first.',
        btn('Open…', 'sparkles', () => window.dg.memorySetup().catch(error => toast(error.message, 'error')))))));
}
