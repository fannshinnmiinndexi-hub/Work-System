'use strict';
// The memory setup page (setup-window.cjs): choose, see what changes, agree.
const params = new URLSearchParams(location.search);
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark');

const main = document.getElementById('main'), footer = document.getElementById('footer');
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onclick') e.addEventListener('click', v);
    else if (k === 'text') e.textContent = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
};
const buttons = (...list) => { footer.replaceChildren(...list.filter(button => button != null)); };
let ticked = new Set(), data = null;
const errorLine = el('p', { id: 'error' });
const showError = msg => { errorLine.textContent = msg || ''; };

function rowNote(r) {
  const parts = [];
  if (r.isNew) parts.push(`A new memory for ${r.project}. Its installer makes the store.`);
  else parts.push(`Serves ${r.project}` + (r.except.length ? `, except ${r.except.join(', ')}, which ${r.except.length > 1 ? 'have their' : 'has its'} own memory` : '') + '.');
  if (r.within) parts.push(`It sits inside ${r.within}, whose memory leaves this folder to it.`);
  if (!r.isNew && !r.store) parts.push('No memory store yet: its installer makes one.');
  return parts.join(' ');
}

function choose() {
  main.replaceChildren(
    el('h1', { text: 'Set up your memory' }),
    el('p', { text: `Work System brings the memory system${data.version ? ' ' + data.version : ''}. Each memory folder you tick is updated: its code and docs are replaced, and every file that changes is kept in its backup folder first. Your memory itself (store, dreams, profile, people, milestones, diary, wake-up.md) is never touched.` }),
    el('p', { text: 'A session belongs to the nearest .dreaming above the folder it opens in, so a memory inside another one serves its own folders.' }),
    el('div', { class: 'rows' }, ...(data.rows.length ? data.rows.map(r => {
      const box = el('input', { type: 'checkbox', checked: ticked.has(r.folder), 'aria-label': r.folder });
      box.addEventListener('change', () => { box.checked ? ticked.add(r.folder) : ticked.delete(r.folder); draw(); });
      const version = r.version || 'Version unknown';
      const label = r.isNew ? 'new' : !r.next ? version
        : r.version === r.next ? `${version}, current` : `${version} → ${r.next}`;
      return el('label', { class: 'row' }, box, el('span', { class: 'path' }, r.folder, el('span', { class: 'tag', text: label })), el('span', { class: 'note', text: rowNote(r) }));
    }) : [el('div', { class: 'empty', text: 'No memory folder is set up on this account. Add one you have, or make a new one; or set it up later.' })])),
    errorLine,
  );
  const next = el('button', { class: 'primary', disabled: !ticked.size || !data.available, onclick: prepare, text: 'Update' });
  buttons(
    el('button', { text: 'Add a memory folder…', onclick: () => pick(window.setup.add) }),
    el('button', { text: 'Make a new memory in…', onclick: () => pick(window.setup.make) }),
    el('span', { class: 'grow' }),
    el('button', { text: 'Not now', onclick: () => window.setup.close() }),
    next,
  );
  if (!data.available) showError('This copy of Work System has no memory system to install.');
}
const draw = () => choose();

async function pick(fn) {
  showError('');
  const r = await fn();
  if (r.cancelled) return;
  if (r.rows) {
    const before = new Set(data.rows.map(x => x.folder));
    data = r;
    for (const x of r.rows) if (!before.has(x.folder)) ticked.add(x.folder);
  }
  choose();
  if (r.error) showError(r.error);
}

async function prepare() {
  const folders = data.rows.map(r => r.folder).filter(f => ticked.has(f));
  buttons(el('span', { class: 'grow', text: 'Updating…' }));
  let results;
  try { results = await window.setup.prepare(folders); } catch (e) { choose(); showError(e.message); return; }
  const plan = text => text.split(/\r?\n/).filter(l => l.startsWith('[dry run] would:')).map(l => l.replace('[dry run] would: ', '• ')).join('\n');
  main.replaceChildren(
    el('h1', { text: 'What changes outside the folders' }),
    el('p', { text: 'Review each folder below. Agree applies the listed changes to your agents’ start hooks and skills, and to the dreaming command.' }),
    ...results.flatMap(r => [
      el('h2', { text: r.folder }),
      r.error ? el('p', { text: 'The code update failed.' })
        : el('p', { text: r.made ? 'Made, with the system’s code.' : r.changed ? `${r.changed} file(s) updated` + (r.backup ? `; the old ones are in ${r.backup}.` : '.') : 'Its code was current.' }),
      r.ok ? el('pre', { text: plan(r.plan) || 'Nothing: it is all set up already.' }) : el('pre', { class: 'bad', text: r.error || r.plan || 'Its installer did not run.' }),
    ]),
    errorLine,
  );
  const ok = results.filter(r => r.ok).map(r => r.folder);
  buttons(el('span', { class: 'grow' }),
    results.some(r => !r.ok) ? el('button', { text: 'Back', onclick: async () => { data = await window.setup.list(); choose(); } }) : null,
    el('button', { text: 'Not now', onclick: () => window.setup.close() }),
    el('button', { class: 'primary', disabled: !ok.length, text: 'Agree', onclick: () => apply(ok) }));
}

async function apply(folders) {
  buttons(el('span', { class: 'grow', text: 'Setting up…' }));
  const results = await window.setup.apply(folders);
  const good = results.filter(r => r.ok);
  main.replaceChildren(
    el('h1', { text: good.length === results.length ? 'Your memory is set up' : 'Set up, with problems' }),
    el('p', { text: 'If Codex is installed, open it once, type /hooks and trust the new hook. Open a memory from Dreaming, or type `dreaming` in a terminal in its folder.' }),
    ...results.flatMap(r => [el('h2', { text: r.folder }), el('pre', { class: r.ok ? '' : 'bad', text: r.out })]), errorLine,
  );
  buttons(el('span', { class: 'grow' }),
    el('button', { text: 'Close', onclick: () => window.setup.close() }),
    good.length ? el('button', { class: 'primary', text: 'Open Dreaming', onclick: async e => {
      e.currentTarget.disabled = true;
      const button = e.currentTarget;
      try { await window.setup.openDreaming(good[0].folder); }
      catch (err) { showError(err.message); button.disabled = false; }
    } }) : null);
}

window.setup.list().then(r => {
  data = r;
  for (const x of r.rows) ticked.add(x.folder);   // found ones start ticked
  choose();
});
