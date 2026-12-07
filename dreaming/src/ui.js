// Small helpers every view uses: calls to the memory, Work's toasts and dialogs, saved choices.
import { h, icon, iconButton } from '../../work/src/icons.js';

export { h, icon };
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ico = (name, size = 16) => icon(name, size).outerHTML;

// A call to the memory (memsys/api.py through `memtool --pipe`). Throws with the program's message.
export const call = (name, args = {}) => window.dg.call(name, args);

// Choices kept between starts (in Dreaming's own settings, not the page's storage).
export const prefs = {};
let saveTimer;
export function savePrefs() { clearTimeout(saveTimer); saveTimer = setTimeout(() => window.dg.savePrefs({ ...prefs }), 300); }

// Work's toast. Errors stay longer.
export function toast(msg, kind = '') {
  const t = h('div.toast' + (kind ? '.' + kind : ''), { text: msg });
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  const ms = kind === 'error' ? 7000 : Math.min(6000, 1800 + msg.length * 25);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

// A dialog in Work's prompt style. fields: [{ name, label, type: text|password|textarea|select|code,
// options: [[value, label]], value, placeholder }]. Resolves with the values, or null.
// check(values) may return a message to show instead of closing. alt: a third button's label; it
// resolves with { alt: true }. html: trusted markup shown under the text.
export function dialog({ title, text = '', detail = '', html = '', fields = [], ok = 'OK', danger = false, wide = false, cancel = 'Cancel', alt = null, suggestion = false, check }) {
  return new Promise(resolve => {
    const inputs = fields.map(f => {
      let el;
      if (f.type === 'textarea' || f.type === 'code') el = h('textarea.prompt-input.dg-area' + (f.type === 'code' ? '.code' : ''), { spellcheck: 'false', placeholder: f.placeholder || '' });
      else if (f.type === 'select') el = h('select.prompt-input.dg-select', null, ...f.options.map(([v, l]) => h('option', { value: String(v) }, l)));
      else el = h('input.prompt-input', { type: f.type || 'text', placeholder: f.placeholder || '', autocomplete: 'off', spellcheck: 'false' });
      el.value = f.value == null ? '' : String(f.value);
      return el;
    });
    const err = h('div.dg-err');
    const okBtn = h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'button' }, ok);
    const cancelBtn = cancel ? h('button.btn', { type: 'button' }, cancel) : null;
    const altBtn = alt ? h('button.btn' + (suggestion ? '.danger' : ''), { type: 'button' }, alt) : null;
    const shown = html ? h('div.dg-dialog-html') : null;
    if (shown) shown.innerHTML = html;
    const grid = fields.length > 3 && wide;
    const body = h('div.dg-fields' + (grid ? '.grid' : ''), null, ...fields.map((f, i) => {
      const full = f.type === 'textarea' || f.type === 'code';
      return h('label.dg-field' + (full ? '.full' : ''), null, f.label ? h('span', { text: f.label }) : null, inputs[i]);
    }));
    const box = h('div.prompt-box.choose-box.dg-dialog' + (wide ? '.wide' : '') + (suggestion ? '.dg-suggestion-dialog' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div.prompt-title', { text: title }), text ? h('div.choose-text', { text }) : null,
      detail ? h('pre.choose-detail', { text: detail }) : null, shown, fields.length ? body : null, err,
      h('div.prompt-actions', null, cancelBtn, altBtn, okBtn));
    const overlay = h('div.prompt-overlay.dg-overlay', null, box);
    const values = () => Object.fromEntries(fields.map((f, i) => [f.name, inputs[i].value]));
    const dismissed = () => close(null);
    const close = v => {
      overlay.remove(); document.removeEventListener('keydown', key, true);
      window.removeEventListener('dg-dismiss-dialogs', dismissed);
      resolve(v);
    };
    const go = async () => {
      const v = values();
      okBtn.disabled = true;
      let message = null;
      try { message = check ? await check(v) : null; } finally { okBtn.disabled = false; }
      if (message) { err.textContent = message; return; }
      close(v);
    };
    const key = e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(null); }
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && overlay.contains(e.target)) { e.preventDefault(); go(); }
      if (e.key === 'Enter' && e.ctrlKey && overlay.contains(e.target)) { e.preventDefault(); go(); }
    };
    document.addEventListener('keydown', key, true);
    window.addEventListener('dg-dismiss-dialogs', dismissed);
    okBtn.onclick = go;
    if (cancelBtn) cancelBtn.onclick = () => close(null);
    if (altBtn) altBtn.onclick = () => close({ alt: true });
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(null); });
    document.body.append(overlay);
    (inputs[0] || okBtn).focus();
  });
}
export const confirmBox = (title, text, ok = 'OK', danger = true) => dialog({ title, text, ok, danger }).then(v => v !== null);

// Run a write: disables the button, shows an error as a toast, resolves with the result or null.
export async function act(btn, name, args, okMsg) {
  if (btn) btn.disabled = true;
  try {
    const r = await call(name, args);
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    return r;
  } catch (e) {
    toast(e.message, 'error');
    return null;
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Work's empty card: a serif heading and a line under it.
export const emptyCard = (title, text = '', problem = false) =>
  `<div class="files-empty dg-empty"><div class="empty-card">${problem ? ico('x', 22) : ''}<h2>${esc(title)}</h2>${text ? `<p>${text}</p>` : ''}</div></div>`;

// A date field with a calendar of its own, in Work's menu box, so it follows light and dark (the
// browser's own picker stays light). The field takes YYYY-MM-DD typed too; a choice fires 'change'.
export function datePicker(input) {
  input.placeholder = 'YYYY-MM-DD';
  input.autocomplete = 'off';
  const pad = x => String(x).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  let box = null;
  const close = () => { box?.remove(); box = null; document.removeEventListener('mousedown', outside, true); };
  const outside = e => { if (box && !box.contains(e.target) && e.target !== input) close(); };
  const pick = v => { input.value = v; close(); input.dispatchEvent(new Event('change')); };
  const draw = month => {
    const chosen = /^\d{4}-\d{2}-\d{2}$/.test(input.value) ? input.value : '', today = iso(new Date());
    const start = new Date(month.getFullYear(), month.getMonth(), 1);
    start.setDate(1 - start.getDay());
    const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
    box.innerHTML = `<div class="dg-cal-head"><span>${month.toLocaleString('en', { month: 'long', year: 'numeric' })}</span></div>
      <div class="dg-cal-grid">${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(d => `<span class="dg-cal-wd">${d}</span>`).join('')}
      ${days.map(d => { const v = iso(d); return `<button type="button" data-v="${v}" class="${d.getMonth() !== month.getMonth() ? 'out ' : ''}${v === today ? 'today ' : ''}${v === chosen ? 'on' : ''}">${d.getDate()}</button>`; }).join('')}</div>
      <div class="dg-cal-foot"><button type="button" data-clear>Clear</button><button type="button" data-today>Today</button></div>`;
    const head = box.querySelector('.dg-cal-head');
    head.append(iconButton('chevron-left', 'Earlier month', () => draw(new Date(month.getFullYear(), month.getMonth() - 1, 1)), { size: 16 }),
      iconButton('chevron-right', 'Later month', () => draw(new Date(month.getFullYear(), month.getMonth() + 1, 1)), { size: 16 }));
    box.querySelectorAll('[data-v]').forEach(b => b.onclick = () => pick(b.dataset.v));
    box.querySelector('[data-clear]').onclick = () => pick('');
    box.querySelector('[data-today]').onclick = () => pick(today);
  };
  const open = () => {
    if (box) return;
    box = h('div.popup-menu.dg-cal');
    document.body.append(box);
    const v = input.value.match(/^(\d{4})-(\d{2})/);
    draw(v ? new Date(+v[1], +v[2] - 1, 1) : new Date(new Date().getFullYear(), new Date().getMonth(), 1));
    const r = input.getBoundingClientRect();
    box.style.top = `${Math.min(r.bottom + 4, window.innerHeight - box.offsetHeight - 8)}px`;
    box.style.left = `${Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, r.left))}px`;
    setTimeout(() => document.addEventListener('mousedown', outside, true));
  };
  input.addEventListener('click', open);
  input.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Tab') close(); else if (e.key === 'ArrowDown') { e.preventDefault(); open(); } });
  return input;
}

// One result in the middle of a view (the doctor's, say): a card with a heading and what follows.
export const resultCard = (title, html = '', problem = false) =>
  `<div class="dg-center"><div class="empty-card dg-result">${problem ? ico('x', 22) : ''}<h2>${esc(title)}</h2>${html}</div></div>`;

// A message that needs reading: a dialog in the middle of the window, with OK.
export const tell = (title, detail = '') => dialog({ title, detail, ok: 'OK', cancel: null });

// Block rows, in Work's tree-row style: date, title, kind, area, tokens (or level, for search).
// The moon: a chance drawn as a phase, full when strong, a thin crescent as it fades. Dreams use
// it for how likely a dream is still in mind; Levels for a block's chance of being recalled today.
export function moon(k, size = 18) {
  k = Math.max(0, Math.min(1, Number(k) || 0));
  const rx = (8 * Math.abs(1 - 2 * k)).toFixed(2), lit = k >= 0.995 ? '<circle cx="9" cy="9" r="8" class="lit"/>'
    : k > 0.005 ? `<path class="lit" d="M9 1A8 8 0 0 1 9 17A${rx} 8 0 0 ${k > 0.5 ? 1 : 0} 9 1Z"/>` : '';
  return `<svg class="dg-moon" viewBox="0 0 18 18" width="${size}" height="${size}" aria-hidden="true"><circle cx="9" cy="9" r="8" class="dark"/>${lit}</svg>`;
}

// A row's R (from a memory system that gives it): its moon before the number, the chance in its tooltip.
export function blockRows(rows, { level = false } = {}) {
  return rows.map(r => `<div class="dg-row blk" tabindex="0" data-id="${esc(r.id)}">
    <span class="c-date">${esc(r.date)}</span><span class="c-title">${esc(r.title)}</span>
    <span class="c-kind">${esc(r.kind + (r.status ? ' · ' + r.status : ''))}</span><span class="c-area">${esc(r.area)}</span>
    <span class="c-num">${r.R != null ? `<span class="dg-recall" title="${Math.round(r.R * 100)}% likely recalled today">${moon(r.R, 13)}</span>` : ''}${level ? 'L' + r.level : r.tokens}</span></div>`).join('');
}

// A right-click menu, native as Work's. items: { label, action, key, enabled }, '-', or
// { label, submenu: [...] }. Items with visible: false are left out.
export async function menu(items) {
  const actions = [];
  const plain = list => list.filter(it => it && (it === '-' || it.visible !== false)).map(it => it === '-' ? '-'
    : it.submenu ? { label: it.label, submenu: plain(it.submenu) }
      : { label: it.label, key: it.key, enabled: it.enabled !== false, id: String(actions.push(it.action) - 1) });
  const tidy = list => list.filter((it, i, a) => it !== '-' || (i > 0 && i < a.length - 1 && a[i - 1] !== '-'));
  const id = await window.dg.menu(tidy(plain(items)));
  if (id != null) actions[+id]?.();
}
export const copy = text => navigator.clipboard.writeText(String(text)).then(() => toast('Copied.'), () => toast('Could not copy.', 'error'));

// Rows become choosable: a click or Enter calls pick(row, false); Ctrl+Enter pick(row, true), "keep
// it open". (Keeping is otherwise a double-click on the tab.) The chosen row shows Work's selection.
// more(row): what the row's right-click menu adds after Open and Open in a new tab.
export function wireRows(list, sel, pick, more, rows = $$(sel, list)) {
  rows.forEach(r => {
    const go = keep => { $$('.dg-row.selected', list).forEach(x => x.classList.remove('selected')); r.classList.add('selected'); pick(r, keep); };
    r.addEventListener('click', () => go(false));
    if (more !== false) r.addEventListener('contextmenu', e => {
      e.preventDefault(); e.stopPropagation();
      menu([{ label: 'Open', action: () => go(false) }, { label: 'Open in a new tab', key: 'Ctrl+Enter', action: () => go(true) }, '-', ...(more ? more(r) : [])]);
    });
    r.addEventListener('keydown', e => {
      if (e.key === 'Enter') go(e.ctrlKey);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const all = $$(sel, list), i = all.indexOf(r), n = all[i + (e.key === 'ArrowDown' ? 1 : -1)];
        n?.focus();
      }
    });
  });
}
