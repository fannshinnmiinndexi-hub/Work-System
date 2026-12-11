'use strict';
// The task list's window (tasks.cjs): what is due today, open loops, what is waited on, runs waiting
// for her go and agents' suggestions; every item's fields to change. Every change goes to the list
// (taskman, through Work), whose log says she made it.

const OWNERS = { user: 'You', claude: 'Claude Code', codex: 'Codex', grok: 'Grok' };
const AGENT = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', agent: 'An agent', user: 'You' };
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const PERMS = [['ask', 'Ask while it runs'], ['acceptEdits', 'Accept edits'], ['auto', 'Auto'], ['bypass', 'Bypass permissions']];
let board = null, showClosed = false, editing = null;

const $ = (sel) => document.querySelector(sel);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') el.textContent = v;
    else if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
}

function applyColours(c) {
  for (const [k, v] of Object.entries(c.vars || {})) document.documentElement.style.setProperty(k, v);
  document.body.classList.toggle('dark', !!c.dark);
}

// ---------- times, in words ----------
const pad = (n) => String(n).padStart(2, '0');
function dayWord(date, today) {
  const d = new Date(date + 'T00:00'), t = new Date(today + 'T00:00');
  const diff = Math.round((d - t) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  const name = d.toLocaleDateString(undefined, { weekday: 'short' });
  return Math.abs(diff) < 7 ? name : `${name} ${d.getMonth() + 1}/${d.getDate()}`;
}
function when(item) {
  const w = item.when;
  if (item.repeat === 'interval') return `every ${item.every} min${item.between ? `, ${item.between[0]}–${item.between[1]}` : ''}${item.running ? '' : ' (stopped)'}`;
  if (item.repeat === 'weekdays') {
    const days = item.days.length === 7 ? 'every day' : item.days.join(',') === 'mon,tue,wed,thu,fri' ? 'weekdays' : item.days.map((d) => DAY_NAMES[d]).join(' ');
    return w ? `${days} at ${w}` : days;
  }
  if (!w) return '';
  return w.includes('T') ? `${dayWord(w.slice(0, 10), board.today)} ${w.slice(11, 16)}` : dayWord(w, board.today);
}
const guess = (item, field) => item.set_by?.[field] && item.set_by[field] !== 'user';

// ---------- the list ----------
function sections(items) {
  const out = { today: [], habits: [], reminders: [], open: [], waiting: [], later: [], otherHabits: [], closed: [] };
  const waiting = new Set(board.missed_runs.map((m) => m.id)); // shown under Waiting for your go
  for (const i of items) {
    if (i.state !== 'open') { out.closed.push(i); continue; }
    if (waiting.has(i.id)) continue;
    if (i.repeat === 'interval') out.reminders.push(i);
    else if (i.repeat === 'weekdays') (i.flags.today ? out.habits : out.otherHabits).push(i);
    else if (i.when && (i.flags.today || i.flags.late)) out.today.push(i);
    else if (i.when) out.later.push(i);
    else if (i.check_by) out.waiting.push(i);
    else out.open.push(i);
  }
  const at = (i) => (i.when || '') + (i.check_by || '');
  out.today.sort((a, b) => at(a).localeCompare(at(b)));
  out.later.sort((a, b) => at(a).localeCompare(at(b)));
  out.waiting.sort((a, b) => (a.check_by || '').localeCompare(b.check_by || ''));
  out.habits.sort((a, b) => (a.group || '').localeCompare(b.group || '') || (a.when || '').localeCompare(b.when || ''));
  out.closed.sort((a, b) => (b.closed?.at || '').localeCompare(a.closed?.at || ''));
  return out;
}

function act(promise) {
  return promise.catch((e) => flash(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
}
function flash(text) {
  const n = h('div', { class: 'note', role: 'alert', text });
  $('#list').prepend(n);
  setTimeout(() => n.remove(), 6000);
}

function row(i) {
  const meta = [];
  const w = when(i);
  if (w) meta.push(h('span', { class: (i.flags.late ? 'late ' : '') + (guess(i, 'when') ? 'guess' : ''), title: guess(i, 'when') ? `${AGENT[i.set_by.when]}’s guess` : null, text: (i.flags.late ? 'was ' : '') + w + (guess(i, 'when') ? ' (guess)' : '') }));
  if (i.flags.ran) {
    meta.push(h('span', { text: 'started in Work Chat' }));
    if (typeof i.flags.ran === 'string') meta.push(h('button', { class: 'link', text: 'Open', onclick: () => act(window.tasks.open(i.folder || board.folder, i.flags.ran)) }));
  }
  if (i.owner !== 'user') meta.push(h('span', { class: 'tag agent', text: OWNERS[i.owner] }));
  if (i.owner !== 'user' && i.owner !== 'claude' && i.repeat !== 'interval' && i.when) meta.push(h('span', { title: 'Work Chat starts Claude Code only', text: 'not started by Work' }));
  if (i.check_by) {
    const cb = i.check_by.includes('T') ? `${dayWord(i.check_by.slice(0, 10), board.today)} ${i.check_by.slice(11, 16)}` : dayWord(i.check_by, board.today);
    meta.push(h('span', { class: (i.flags.overdue ? 'overdue ' : '') + (guess(i, 'check_by') ? 'guess' : ''), text: `${i.flags.overdue ? 'overdue: ' : ''}check by ${cb}${guess(i, 'check_by') ? ' (guess)' : ''}` }));
  }
  if (i.folder) meta.push(h('span', { title: i.folder, text: '📁 ' + i.folder.split(/[\\/]/).filter(Boolean).pop() }));
  if (i.made?.by && i.made.by !== 'user') meta.push(h('span', { text: `from ${AGENT[i.made.by] || i.made.by}` }));
  if (i.sound && i.state === 'open') meta.push(h('span', { title: typeof i.sound === 'string' ? i.sound : 'Work’s chime', text: '♪ ' + (typeof i.sound === 'string' ? i.sound.split(/[\\/]/).pop() : 'chime') }));
  if (i.note) meta.push(h('span', { title: i.note, text: '✎ ' + (i.note.length > 40 ? i.note.slice(0, 40) + '…' : i.note) }));
  let box;
  if (i.state !== 'open') box = h('span', { class: 'spacer' });
  else if (i.repeat === 'weekdays') {
    box = h('input', { type: 'checkbox', title: 'Ticked today', 'aria-label': `Tick ${i.what} for today` });
    box.checked = !!i.flags.ticked;
    box.addEventListener('change', () => act(window.tasks.call(box.checked ? 'tick' : 'untick', { id: i.id, day: board.today })));
  } else if (i.repeat === 'interval') box = h('span', { class: 'spacer', text: '↻' });
  else {
    box = h('input', { type: 'checkbox', title: 'Done', 'aria-label': `Done: ${i.what}` });
    box.addEventListener('change', () => act(window.tasks.call('close', { id: i.id, state: 'done' })));
  }
  const actions = h('div', { class: 'actions' });
  if (i.state === 'open') {
    if (i.repeat === 'interval') actions.append(h('button', { text: i.running ? 'Stop' : 'Start', onclick: () => act(window.tasks.call(i.running ? 'stop' : 'start', { id: i.id })) }));
    actions.append(h('button', { text: 'Check', title: 'A new Work Chat conversation finds out where it stands and updates it', onclick: () => act(window.tasks.check(i.id)) }));
    actions.append(h('button', { text: 'Edit', onclick: () => openEditor(i) }));
    actions.append(h('button', { text: 'Drop', title: 'Close it as dropped', onclick: () => act(window.tasks.call('close', { id: i.id, state: 'dropped' })) }));
  } else actions.append(h('button', { text: 'Reopen', onclick: () => act(window.tasks.call('reopen', { id: i.id })) }));
  return h('div', { class: 'item' + (i.state !== 'open' ? ' closed' : ''), 'data-id': i.id },
    box, h('div', { class: 'body' }, h('div', { class: 'what', text: i.what }), meta.length ? h('div', { class: 'meta' }, meta) : null), actions);
}

function describeChange(s) {
  const c = s.change, it = board.items.find((i) => i.id === c.id);
  const name = it ? `“${it.what}”` : '';
  // A run's first message and permissions are said too: accepting gives them.
  const perm = c.item?.permissions && c.item.permissions !== 'ask' ? (PERMS.find(([k]) => k === c.item.permissions) || [, c.item.permissions])[1] : '';
  if (c.op === 'add') return `add “${c.item.what}”${c.item.check_by ? `, check by ${c.item.check_by.replace('T', ' ')}` : ''}${c.item.when ? `, ${c.item.when.replace('T', ' ')}` : ''}`
    + `${c.item.message ? `, starting with “${c.item.message}”` : ''}${perm ? `, with permissions: ${perm}` : ''}`;
  if (c.op === 'close') return `close ${name} as ${c.state}`;
  if (c.op === 'reopen') return `reopen ${name}`;
  if (c.op === 'tick') return `tick ${name} for ${c.day}`;
  return `change ${name}: ` + Object.entries(c.set || {}).map(([k, v]) => `${k.replace('_', '-')} ${v == null ? 'cleared' : Array.isArray(v) ? v.join(',') : String(v).replace('T', ' ')}`).join('; ');
}

function render() {
  const list = $('#list');
  list.textContent = '';
  if (!board) return;
  if (board.error) { list.append(h('div', { class: 'note', text: board.error })); $('#summary').textContent = ''; return; }
  const s = sections(board.items);
  const overdue = board.items.filter((i) => i.state === 'open' && i.flags.overdue).length;
  const todayCount = s.today.length + s.habits.filter((i) => !i.flags.ticked).length;
  $('#summary').textContent = '';
  $('#summary').append(`· ${todayCount} today`);
  if (overdue) $('#summary').append(' · ', h('span', { class: 'late', text: `${overdue} overdue` }));
  if (board.missed_runs.length) {
    list.append(h('h2', { text: 'Waiting for your go' }));
    for (const m of board.missed_runs) {
      const i = board.items.find((x) => x.id === m.id);
      if (!i) continue;
      list.append(h('div', { class: 'item needs' }, h('span', { class: 'spacer', text: '▶' }), h('div', { class: 'body' },
        h('div', { class: 'what', text: i.what }), h('div', { class: 'meta' }, h('span', { text: `missed its time: ${dayWord(m.at.slice(0, 10), board.today)} ${m.at.slice(11, 16)}` }), h('span', { class: 'tag agent', text: OWNERS[i.owner] })),
        h('div', { class: 'pair' }, h('button', { class: 'main', text: 'Start now', onclick: () => act(window.tasks.run(i.id, m.at)) }), h('button', { text: 'Skip', onclick: () => act(window.tasks.call('skip', { id: i.id, due: m.at })) })))));
    }
  }
  if (board.suggestions.length) {
    list.append(h('h2', { text: 'Suggested by agents' }));
    for (const sg of board.suggestions) {
      list.append(h('div', { class: 'item needs' }, h('span', { class: 'spacer', text: '?' }), h('div', { class: 'body' },
        h('div', { class: 'what', text: `${AGENT[sg.by] || sg.by} suggests: ${describeChange(sg)}` }),
        sg.why ? h('div', { class: 'meta' }, h('span', { text: sg.why })) : null,
        h('div', { class: 'pair' }, h('button', { class: 'main', text: 'Accept', onclick: () => act(window.tasks.call('accept', { sid: sg.sid })) }), h('button', { text: 'Decline', onclick: () => act(window.tasks.call('decline', { sid: sg.sid })) })))));
    }
  }
  const section = (title, items) => { if (items.length) { list.append(h('h2', { text: title })); for (const i of items) list.append(row(i)); } };
  if (s.today.length || s.habits.length || s.reminders.length) {
    list.append(h('h2', { text: 'Today' }));
    for (const i of s.today) list.append(row(i));
    let group = null;
    for (const i of s.habits) {
      if ((i.group || '') !== group) { group = i.group || ''; if (group) list.append(h('h3', { text: group })); }
      list.append(row(i));
    }
    for (const i of s.reminders) list.append(row(i));
  }
  section('Open loops', s.open);
  section('Waiting on', s.waiting);
  section('Coming up', s.later);
  section('Habits on other days', s.otherHabits);
  if (!board.items.some((i) => i.state === 'open') && !board.suggestions.length) list.append(h('div', { class: 'empty', text: 'Nothing on the list. + adds an item.' }));
  if (s.closed.length) {
    list.append(h('button', { id: 'showClosed', text: showClosed ? 'Hide closed items' : `Show closed items (${s.closed.length})`, onclick: () => { showClosed = !showClosed; render(); } }));
    if (showClosed) for (const i of s.closed.slice(0, 50)) list.append(row(i));
  }
}

// ---------- the editor: every field ----------
function openEditor(item) {
  editing = item || null;
  const f = $('#editor');
  f.textContent = '';
  const v = item || { what: '', owner: 'user', repeat: 'once' };
  const field = (label, input, hint) => h('label', {}, label, input, hint ? h('span', { class: 'hint', text: hint }) : null);
  const what = h('textarea', { name: 'what', rows: 2, required: true, 'aria-label': 'What it is' }); what.value = v.what || '';
  const owner = h('select', { name: 'owner' }, Object.entries(OWNERS).map(([k, n]) => h('option', { value: k, text: n })));
  owner.value = v.owner;
  const repeat = h('select', { name: 'repeat' }, h('option', { value: 'once', text: 'Once' }), h('option', { value: 'weekdays', text: 'On chosen days (a habit)' }), h('option', { value: 'interval', text: 'Every so many minutes (a reminder)' }));
  repeat.value = v.repeat;
  // Once: a date and time, or a whole day.
  const allDay = h('input', { type: 'checkbox', name: 'allDay' }); allDay.checked = !!(v.repeat === 'once' && v.when && !v.when.includes('T'));
  const at = h('input', { type: 'datetime-local', name: 'at' });
  const day = h('input', { type: 'date', name: 'day' });
  if (v.repeat === 'once' && v.when) { if (v.when.includes('T')) at.value = v.when; else day.value = v.when; }
  const once = h('fieldset', {}, h('legend', { text: 'When (leave empty for an open loop)' }), h('div', { class: 'row' }, field('Date and time', at), field('Or a whole day', day)));
  // A habit: its days and a time of day.
  const days = h('div', { class: 'days' }, DAYS.map((d) => { const c = h('input', { type: 'checkbox', name: 'd-' + d }); c.checked = (v.days || ['mon', 'tue', 'wed', 'thu', 'fri']).includes(d); return h('label', { class: 'inline' }, c, DAY_NAMES[d]); }));
  const habitTime = h('input', { type: 'time', name: 'habitTime' }); if (v.repeat === 'weekdays' && v.when) habitTime.value = v.when;
  const group = h('input', { type: 'text', name: 'group', placeholder: 'Morning, Evening…' }); group.value = v.group || '';
  const habit = h('fieldset', {}, h('legend', { text: 'Its days' }), days, h('div', { class: 'row' }, field('At (optional)', habitTime), field('Group', group)));
  // A reminder: every so many minutes, within hours if given.
  const every = h('input', { type: 'number', name: 'every', min: 1, max: 1440 }); every.value = v.every || 30;
  const from = h('input', { type: 'time', name: 'from' }), to = h('input', { type: 'time', name: 'to' });
  if (v.between) { from.value = v.between[0]; to.value = v.between[1]; }
  const interval = h('fieldset', {}, h('legend', { text: 'Every so many minutes, while it runs' }), field('Minutes', every), h('div', { class: 'row' }, field('From (optional)', from), field('Until', to)));
  const checkBy = h('input', { type: 'datetime-local', name: 'checkBy' });
  const checkDay = h('input', { type: 'date', name: 'checkDay' });
  if (v.check_by) { if (v.check_by.includes('T')) checkBy.value = v.check_by; else checkDay.value = v.check_by; }
  const soundKind = h('select', { name: 'soundKind', 'aria-label': 'Sound' }, h('option', { value: 'none', text: 'No sound' }), h('option', { value: 'chime', text: 'Work’s chime' }), h('option', { value: 'file', text: 'An audio file' }));
  soundKind.value = typeof v.sound === 'string' ? 'file' : v.sound ? 'chime' : 'none';
  // The file's name shows; its full path is kept (and in the tooltip).
  const soundFile = h('input', { type: 'text', name: 'soundFile', readonly: true, placeholder: 'Choose an audio file' });
  const setSoundFile = (p) => { soundFile.dataset.path = p || ''; soundFile.value = p ? p.split(/[\\/]/).pop() : ''; soundFile.title = p || ''; };
  setSoundFile(typeof v.sound === 'string' ? v.sound : '');
  const chooseSound = h('button', { type: 'button', text: 'Choose…', onclick: async () => { const p = await window.tasks.pickSound(); if (p) { setSoundFile(p); soundKind.value = 'file'; syncSound(); } } });
  const hear = h('button', { type: 'button', name: 'hear', text: '▶ Hear it', onclick: () => (playing ? stopHearing() : hearIt(soundKind.value, soundFile.dataset.path)) });
  const fileRow = h('div', { class: 'row' }, soundFile, chooseSound);
  const syncSound = () => { fileRow.hidden = soundKind.value !== 'file'; hear.hidden = soundKind.value === 'none'; stopHearing(); };
  soundKind.addEventListener('change', syncSound);
  const folder = h('input', { type: 'text', name: 'folder', placeholder: 'Its project folder' }); folder.value = v.folder || '';
  const browse = h('button', { type: 'button', text: 'Browse…', onclick: async () => { const p = await window.tasks.pickFolder(); if (p) folder.value = p; } });
  const block = h('input', { type: 'text', name: 'block', placeholder: '20261210-4241.11' }); block.value = v.block || '';
  const message = h('textarea', { name: 'message', rows: 3, placeholder: 'What the run starts with' }); message.value = v.message || '';
  const perms = h('select', { name: 'permissions' }, PERMS.map(([k, n]) => h('option', { value: k, text: n }))); perms.value = v.permissions || 'ask';
  const note = h('textarea', { name: 'note', rows: 2 }); note.value = v.note || '';
  const run = h('fieldset', {}, h('legend', { text: 'Its run (at its time, as a Work Chat conversation)' }),
    field('First message', message), field('Permissions', perms, 'Ask while it runs: it asks as any conversation does. The others are given now, for this run.'));
  const soundRow = h('fieldset', {}, h('legend', { text: 'Sound when it pops up' }), h('div', { class: 'row' }, soundKind, hear), fileRow);
  const error = h('div', { class: 'error', role: 'alert' });
  const sync = () => {
    once.hidden = repeat.value !== 'once'; habit.hidden = repeat.value !== 'weekdays'; interval.hidden = repeat.value !== 'interval';
    const agent = owner.value !== 'user';
    run.hidden = !agent; soundRow.hidden = agent;
    if (agent && repeat.value === 'interval') repeat.value = 'once';
    repeat.querySelector('option[value="interval"]').disabled = agent;
    run.querySelector('.hint').textContent = owner.value === 'claude' || !agent ? 'Ask while it runs: it asks as any conversation does. The others are given now, for this run.' : 'Work Chat starts Claude Code only: this item is listed, not started.';
  };
  owner.addEventListener('change', sync); repeat.addEventListener('change', sync);
  f.append(h('h2', { text: item ? 'Change the item' : 'Add an item' }), field('What it is', what), h('div', { class: 'row' }, field('Who owes it', owner), field('How it repeats', repeat)),
    once, habit, interval, h('div', { class: 'row' }, field('Check by', checkBy), field('Or by a day', checkDay)), soundRow, run,
    h('div', { class: 'row' }, field('Folder', folder), browse), field('Memory block (the plan it came from)', block), field('Note', note), error,
    h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'main', text: item ? 'Save' : 'Add' }), h('button', { type: 'button', text: 'Cancel', onclick: closeEditor }), h('span', { class: 'grow' }),
      item ? h('button', { type: 'button', text: 'Drop it', onclick: () => act(window.tasks.call('close', { id: item.id, state: 'dropped' })).then(closeEditor) }) : null));
  sync(); syncSound();
  f.onsubmit = async (e) => {
    e.preventDefault();
    error.textContent = '';
    const r = repeat.value, fields = { what: what.value.trim(), owner: owner.value, repeat: r };
    if (r === 'once') fields.when = at.value || day.value || null;
    if (r === 'weekdays') { fields.days = DAYS.filter((d) => f.elements['d-' + d].checked); fields.when = habitTime.value || null; fields.group = group.value.trim() || null; }
    if (r === 'interval') { fields.every = Number(every.value); fields.between = from.value && to.value ? [from.value, to.value] : null; fields.when = null; }
    if (r !== 'weekdays') fields.days = null;
    if (r !== 'interval') { fields.every = null; fields.between = null; }
    fields.check_by = checkBy.value || checkDay.value || null;
    fields.folder = folder.value.trim() || null;
    fields.block = block.value.trim() || null;
    fields.note = note.value.trim() || null;
    if (owner.value === 'user') {
      if (soundKind.value === 'file' && !soundFile.dataset.path) { error.textContent = 'Choose an audio file, or another sound.'; return; }
      fields.sound = soundKind.value === 'file' ? soundFile.dataset.path : soundKind.value === 'chime';
      fields.message = null; fields.permissions = null;
    }
    else { fields.message = message.value.trim() || null; fields.permissions = perms.value; fields.sound = null; }
    try {
      if (item) {
        // Only what changed: the log says what she changed.
        const set = {};
        const was = (k) => item[k] ?? (k === 'sound' && item.owner === 'user' ? false : null);
        for (const [k, val] of Object.entries(fields)) if (JSON.stringify(val ?? null) !== JSON.stringify(was(k))) set[k] = val;
        if (Object.keys(set).length) await window.tasks.call('change', { id: item.id, set });
      } else {
        const add = Object.fromEntries(Object.entries(fields).filter(([, val]) => val != null && val !== false));
        await window.tasks.call('add', { item: add });
      }
      closeEditor();
    } catch (err) { error.textContent = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  };
  $('#list').hidden = true; f.hidden = false;
  what.focus();
}
function closeEditor() { stopHearing(); editing = null; $('#editor').hidden = true; $('#list').hidden = false; render(); }

// ---------- an item's sound, to hear in the editor ----------
let playing = null;
function chime() {
  try {
    const ctx = new AudioContext();
    [[880, 0], [1318.5, 0.16]].forEach(([f, t]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.5);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.55);
    });
    setTimeout(() => ctx.close(), 1200);
  } catch {}
}
function hearLabel(on) { const b = document.querySelector('#editor [name=hear]'); if (b) b.textContent = on ? '■ Stop' : '▶ Hear it'; }
async function hearIt(kind, file) {
  if (kind === 'chime') return chime();
  const url = await window.tasks.soundUrl(file);
  if (!url) { const e = document.querySelector('#editor .error'); if (e) e.textContent = 'That audio file isn’t there any more.'; return; }
  const a = new Audio(url);
  playing = a;
  a.addEventListener('ended', () => { if (playing === a) { playing = null; hearLabel(false); } });
  a.play().then(() => hearLabel(true)).catch(() => { playing = null; hearLabel(false); });
}
function stopHearing() { if (playing) { playing.pause(); playing = null; } hearLabel(false); }

// ---------- the window ----------
$('#add').addEventListener('click', () => openEditor(null));
$('#hide').addEventListener('click', () => window.tasks.window('hide'));
$('#collapse').addEventListener('click', () => window.tasks.window('collapse'));
$('#ontop').addEventListener('click', async () => { const s = await window.tasks.window('on-top'); $('#ontop').setAttribute('aria-pressed', String(!!s.onTop)); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#editor').hidden) closeEditor(); });
window.tasks.onBoard((b) => { board = b; if ($('#editor').hidden) render(); }); // while editing, the list redraws on close
window.tasks.onColours(applyColours);
window.tasks.colours().then(applyColours);
window.tasks.window('state').then((s) => {
  $('#ontop').setAttribute('aria-pressed', String(!!s.onTop));
  // Hiding only with the shortcut to bring it back (another app may hold it).
  $('#hide').hidden = !s.shortcut;
  if (s.shortcut) $('#hide').title = `Hide (${s.shortcut} brings it back)`;
});
window.tasks.board().then((b) => { board = b; render(); });
