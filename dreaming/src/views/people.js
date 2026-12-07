// People: the net. Rings by closeness around you, sectors by type; a head opens the person in the
// Detail panel. The people files are the user's (profile/people/); agents only suggest.
import { iconButton, popupMenu } from '../../../work/src/icons.js';
import { h, $, $$, esc, ico, call, prefs, savePrefs, toast, dialog, act, emptyCard, wireRows, menu, copy } from '../ui.js';
import { blockMenu } from './memory.js';
import { head } from '../heads.js';
import { askSuggestions } from '../suggest.js';

export const TYPES = {
  partner: ['Partner', '#e0574f'], family: ['Family', '#d08a3a'], friend: ['Friends', '#4f86f7'],
  online: ['Online', '#d1609b'], classmate: ['Classmates', '#3aa17e'], teacher: ['Teachers', '#8a6fd1'],
  colleague: ['Colleagues', '#4aa3b5'], other: ['Others', '#9a9a94'],
};
const CLOSE = ['', 'closest', 'close', 'friendly', 'distant', 'far'];
const NEAR = ['', 'in mind now (levels 1–3)', 'fading (level 4)', 'faint (levels 5–6)', 'archive (level 7), or no blocks yet'];
const RING = 92;
const page = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#ffffff';
// The net's place and zoom live on between visits to the view.
const view = { x: 0, y: 0, k: 1, fitted: false };
let selected = null;

export async function people(v) {
  const f = prefs.peopleFilter || {};
  const st = { types: new Set(f.types || Object.keys(TYPES)), close: f.close || 5, gender: f.gender || '', orient: f.orient || '', together: !!f.together, archived: !!f.archived, q: '' };
  const saveF = () => { prefs.peopleFilter = { types: [...st.types], close: st.close, gender: st.gender, orient: st.orient, together: st.together, archived: st.archived }; savePrefs(); };
  let data = null;
  selected = prefs.person || null;

  v.el.innerHTML = '<div id="sugg"></div><div id="probs"></div><div id="net"></div>';
  v.filter('Find a person', q => { st.q = q; if (data) draw(); });

  const visible = p => {
    if (p.archived && !st.archived) return false;
    if (!st.types.has(p.type) || p.closeness > st.close) return false;
    if (st.gender && p.gender !== st.gender) return false;
    if (st.orient && p.orientation !== st.orient) return false;
    const q = st.q.trim().toLowerCase();
    return !q || [p.name, ...p.also].join(' ').toLowerCase().includes(q);
  };

  // The filter menu: the types first (each on or off, with its colour and count), then the rest.
  const filterMenu = b => {
    const opt = (label, on, action) => ({ label, icon: on ? 'check' : null, action });
    const items = [];
    const used = Object.keys(TYPES).filter(k => data.people.some(p => p.type === k));
    for (const k of used) items.push({ ...opt(TYPES[k][0], st.types.has(k), () => {
      st.types.has(k) ? st.types.delete(k) : st.types.add(k);
      if (!st.types.size) used.forEach(x => st.types.add(x));
      saveF(); draw();
    }), hint: String(data.people.filter(p => p.type === k && !p.archived).length), dot: TYPES[k][1] });
    if (used.length) items.push('-');
    for (const c of [5, 1, 2, 3, 4]) items.push(opt(c === 5 ? 'Any closeness' : c === 1 ? 'Closeness 1' : `Closeness 1–${c}`, st.close === c, () => { st.close = c; saveF(); draw(); }));
    items.push('-');
    for (const g of ['', ...data.genders]) items.push(opt(g ? g : 'Any gender', st.gender === g, () => { st.gender = g; saveF(); draw(); }));
    items.push('-');
    for (const o of ['', ...data.orientations]) items.push(opt(o ? o : 'Any orientation', st.orient === o, () => { st.orient = o; saveF(); draw(); }));
    items.push('-', opt('Lines between people named together', st.together, () => { st.together = !st.together; saveF(); draw(); }),
      opt('Show archived people', st.archived, () => { st.archived = !st.archived; saveF(); draw(); }));
    const menu = popupMenu(b, items);
    if (!menu) return;
    menu.classList.add('dg-menu-tall');
    items.filter(it => it !== '-').forEach((it, i) => {
      if (it.dot) menu.querySelector(`.popup-item[data-index="${i}"] > span:not(.popup-hint)`)?.prepend(h('span.dg-type-dot', { style: `background:${it.dot}` }));
    });
  };

  // Suggestions from a wrap-up: one pop-up each (suggest.js). The view reloads when any was decided.
  const suggestions = async (force = false) => {
    let added = null;
    const before = data ? data.suggestions.length : 0;
    const left = await askSuggestions('people', { force, current: () => v.current, onAdded: (s, out) => { added = [out.slug, s.heading]; } });
    if (!v.current) return;
    if (left !== before || added) { await load(false); if (added) choose(...added); }
  };

  const layout = () => {
    const pos = { me: [0, 0] };
    const groups = Object.keys(TYPES).map(t => data.people.filter(p => p.type === t).sort((a, b) => a.closeness - b.closeness || a.name.localeCompare(b.name))).filter(g => g.length);
    const total = data.people.length || 1, gap = groups.length > 1 ? 0.22 : 0;
    const span = 2 * Math.PI - gap * groups.length;
    let a = -Math.PI / 2 - Math.PI / 5;
    groups.forEach(g => {
      const w = span * g.length / total;
      g.forEach((p, i) => {
        const ang = a + w * (i + 0.5) / g.length, r = RING * p.closeness + (g.length > 6 && i % 2 ? RING * 0.28 : 0);
        pos[p.slug] = [r * Math.cos(ang), r * Math.sin(ang)];
      });
      a += w + gap;
    });
    return pos;
  };

  const draw = () => {
    const net = $('#net', v.el);
    if (!v.current || !data || !net) return;
    const activeSlug = v.activeDetail?.kind === 'person' ? v.activeDetail.key : null;
    const shown = data.people.filter(visible);
    const active = data.people.filter(p => !p.archived).length, archived = data.people.length - active;
    const typesShown = Object.entries(TYPES).filter(([k]) => shown.some(p => p.type === k));
    v.crumb([`${active} people${archived ? ` · ${archived} archived` : ''}`, shown.length < data.people.length ? `${shown.length} shown` : null]);
    if (!data.people.length) {
      net.innerHTML = emptyCard('Nobody here yet', 'Press + to add someone, or add someone a wrap-up suggests. Each person is a file in <code>profile/people/</code> you can also edit by hand.');
      return;
    }
    const pos = layout(), pg = page();
    const vis = new Set(shown.map(p => p.slug));
    const curve = (a, b) => {
      const [x1, y1] = pos[a], [x2, y2] = pos[b], mx = (x1 + x2) / 2, my = (y1 + y2) / 2, l = Math.hypot(mx, my) || 1;
      return `M${x1} ${y1} Q${mx + mx / l * 40} ${my + my / l * 40} ${x2} ${y2}`;
    };
    const maxRing = Math.max(5, ...data.people.map(p => p.closeness));
    const rings = [1, 2, 3, 4, 5].map(c => `<circle class="ring" r="${RING * c}"/><text class="ring-label" x="6" y="${-RING * c - 5}">${c}</text>`).join('');
    const edgesMe = shown.map(p => {
      const [x, y] = pos[p.slug];
      return `<line x1="0" y1="0" x2="${x}" y2="${y}" stroke="${TYPES[p.type][1]}" stroke-linecap="round" stroke-width="${(6 - p.closeness) * 0.75 + 0.4}" opacity="${p.archived ? .2 : [0, .85, .65, .45, .3][p.near]}"/>`;
    }).join('');
    const edgesPP = data.links.filter(l => vis.has(l.a) && vis.has(l.b)).map(l => `<path class="edge-pp" d="${curve(l.a, l.b)}"><title>${esc(l.how || 'they know each other')}</title></path>`).join('')
      + (st.together ? data.together.filter(l => vis.has(l.a) && vis.has(l.b)).map(l => `<path class="edge-co" d="${curve(l.a, l.b)}"><title>named together in ${l.blocks} block${l.blocks === 1 ? '' : 's'}</title></path>`).join('') : '');
    const S = 46;
    const nodes = shown.map(p => {
      const [x, y] = pos[p.slug];
      return `<g class="node ${p.archived ? 'archived' : 'near-' + p.near} ${activeSlug === p.slug ? 'selected' : ''}" data-slug="${esc(p.slug)}" data-name="${esc(p.name)}" transform="translate(${x},${y})" tabindex="0" role="button" aria-label="${esc(p.name)}">
        <g class="inv"><circle class="halo" r="${S / 2 + 4}"/><g transform="translate(${-S / 2},${-S / 2})">${head(p, S, pg)}</g>
        <text class="name" y="${S / 2 + 15}">${esc(p.name)}</text></g>
        <title>${esc(p.name)} · ${esc(p.type)} · closeness ${p.closeness} (${CLOSE[p.closeness]})</title></g>`;
    }).join('');
    const me = data.me || { name: 'You', gender: 'unknown', orientation: 'unknown', trans: 'unknown', colour: '#e6c3d8' };
    const meNode = `<g class="node ${activeSlug === 'me' ? 'selected' : ''}" data-slug="me" data-name="You" tabindex="0" role="button" aria-label="You"><g class="inv"><circle class="halo" r="38"/><g transform="translate(-34,-34)">${head(me, 68, pg)}</g><text class="name me" y="50">You</text></g></g>`;
    const legend = typesShown.map(([, [l, c]]) => `<span><i style="background:${c}"></i>${l}</span>`).join('')
      + (data.links.length ? '<span><i class="knows"></i>knows</span>' : '') + (st.together ? '<span><i class="together"></i>named together</span>' : '')
      + '<span class="faint">fainter: their blocks have faded</span>';
    net.innerHTML = `<svg class="netsvg"><g id="world">${rings}${edgesMe}${edgesPP}${nodes}${meNode}</g></svg><div class="dg-legend">${legend}</div><div class="dg-zoom"></div>`;
    $('.dg-zoom', net).append(iconButton('plus', 'Zoom in', () => zoom.in()), iconButton('minus', 'Zoom out', () => zoom.out()), iconButton('refresh', 'Fit the net to the panel', () => zoom.fit()));
    const svg = $('svg.netsvg', net);
    const fit = () => {
      const r = net.getBoundingClientRect(), ext = RING * maxRing + 60;
      view.k = Math.max(0.3, Math.min(1.6, Math.min(r.width, r.height) / (2 * ext))); view.x = r.width / 2; view.y = r.height / 2;
    };
    if (!view.fitted && net.clientWidth) { fit(); view.fitted = true; }
    const apply = () => { $('#world', svg).setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`); svg.style.setProperty('--inv', 1 / view.k); };
    apply();
    zoom.in = () => { view.k = Math.min(3, view.k * 1.2); apply(); };
    zoom.out = () => { view.k = Math.max(0.25, view.k / 1.2); apply(); };
    zoom.fit = () => { fit(); apply(); };
    svg.onwheel = e => {
      e.preventDefault();
      const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      const k2 = Math.max(0.25, Math.min(3, view.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      view.x = mx - (mx - view.x) * k2 / view.k; view.y = my - (my - view.y) * k2 / view.k; view.k = k2; apply();
    };
    let drag = null;
    svg.onpointerdown = e => { drag = { sx: e.clientX, sy: e.clientY, x: view.x, y: view.y, moved: false }; try { svg.setPointerCapture(e.pointerId); } catch { /* gone */ } };
    svg.onpointermove = e => {
      if (!drag) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; svg.classList.add('panning'); }
      if (drag.moved) { view.x = drag.x + dx; view.y = drag.y + dy; apply(); }
    };
    svg.onpointerup = e => {
      svg.classList.remove('panning');
      if (drag && !drag.moved) {
        const n = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest && el.closest('.node[data-slug]')).find(Boolean);
        if (n) choose(n.dataset.slug, n.dataset.name);
      }
      drag = null;
    };
    svg.oncontextmenu = e => {
      const n = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest && el.closest('.node[data-slug]')).find(Boolean);
      if (!n) return;
      e.preventDefault();
      const slug = n.dataset.slug, name = n.dataset.name, rel = slug + '.md';
      menu([{ label: 'Open', action: () => choose(slug, name) }, { label: 'Open in a new tab', action: () => choose(slug, name, true) }, '-',
        { label: 'Copy name', action: () => copy(slug === 'me' ? 'You' : name) },
        { label: 'Show the file in Explorer', action: () => window.dg.file('reveal', 'people', rel) },
        { label: 'Open the file with default app', action: () => window.dg.file('open', 'people', rel) }]);
    };
    svg.onkeydown = e => { const n = e.target.closest && e.target.closest('.node[data-slug]'); if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(n.dataset.slug, n.dataset.name); } };
  };
  const zoom = {};

  const choose = (slug, name, keep = false) => {
    selected = slug; prefs.person = slug; savePrefs();
    $$('.node', v.el).forEach(n => n.classList.toggle('selected', n.dataset.slug === slug));
    v.open('person', slug, { label: slug === 'me' ? 'You' : name || slug, keep });
  };

  const newPerson = async () => {
    const r = await dialog({ title: 'New person', ok: 'Add', fields: [{ name: 'name', label: 'Name or nickname' },
      { name: 'Type', type: 'select', label: 'Type', value: 'friend', options: (data ? data.types : Object.keys(TYPES)).map(t => [t, t]) }],
      check: x => x.name.trim() ? null : 'Type a name.' });
    if (!r) return;
    const made = await act(null, 'person/new', { name: r.name, fields: { Type: r.Type } }, `Added ${r.name}.`);
    if (made) { await load(false); choose(made.slug, r.name); }
  };

  const load = async (ask = true) => {
    try { data = await call('people'); } catch (e) { $('#net', v.el).innerHTML = emptyCard('Could not read your people', esc(e.message), true); return; }
    if (!v.current) return;
    const first = data.people.find(p => p.slug === selected && !p.archived);
    v.first({ click: () => choose(first ? first.slug : 'me', first ? first.name : 'You') });
    $('#probs', v.el).innerHTML = data.problems.length ? `<div class="dg-suggest problem">${ico('x', 15)}<span class="what">${data.problems.map(esc).join('<br>')}</span></div>` : '';
    draw();
    if (ask && data.suggestions.length) suggestions();
  };
  v.actions(
    iconButton('sliders', 'Filter: types, closeness, gender, orientation, archived', (_e, b) => data && filterMenu(b)),
    iconButton('user-plus', 'New person', newPerson),
    iconButton('sparkles', 'Suggestions from your wrap-ups, one at a time', () => suggestions(true)),
    iconButton('ellipsis', 'More', (_e, b) => popupMenu(b, [{ label: 'Open profile\\people in Explorer', icon: 'folder-open', action: () => window.dg.openFolder('people') }])));
  const ro = new ResizeObserver(() => { if (!view.fitted) draw(); });
  ro.observe(v.el);
  addEventListener('themechange', draw);
  v.onLeave(() => { ro.disconnect(); removeEventListener('themechange', draw); });
  await load();
}

// ---------------------------------------------------------------- a person, in the Detail panel
export async function personDetail(d, slug) {
  const [p, net] = await Promise.all([call('person', { slug }), call('people')]);
  if (!d.current) return;
  const isMe = slug === 'me';
  d.label(isMe ? 'You' : p.name);
  const byName = Object.fromEntries(net.people.map(x => [x.slug, x]));
  const knows = net.links.filter(l => l.a === slug || l.b === slug).map(l => {
    const o = byName[l.a === slug ? l.b : l.a];
    return o ? `<a href="#" data-go="${esc(o.slug)}" data-name="${esc(o.name)}">${esc(o.name)}</a>${l.how ? ' (' + esc(l.how) + ')' : ''}` : '';
  }).filter(Boolean);
  const dots = [1, 2, 3, 4, 5].map(i => `<i class="${i >= p.closeness ? 'on' : ''}"></i>`).join('');
  const band = lv => lv <= 3 ? 1 : lv === 4 ? 2 : lv <= 6 ? 3 : 4;
  const fact = (k, val) => `<div class="dg-fact"><span>${k}</span><span>${val}</span></div>`;
  d.el.innerHTML = `<div class="dg-person">
    <div class="dg-person-top">${head(p, 76, page())}<div><h2>${esc(isMe ? (p.name || 'You') : p.name)}</h2>${p.also.length ? `<div class="also">${esc(p.also.join(', '))}</div>` : ''}</div></div>
    <div class="dg-facts">
      ${isMe ? '' : fact('Closeness', `<span class="close-dots">${dots}</span>${p.closeness} · ${CLOSE[p.closeness]}`) + fact('Type', esc(p.type) + (p.group ? ' · ' + esc(p.group) : ''))}
      ${fact('Gender', esc(p.gender) + (p.trans === 'yes' ? ' · trans' : ''))}
      ${fact('Orientation', esc(p.orientation))}
      ${isMe ? '' : fact('Knows', knows.join(', ') || '<span class="faint">nobody listed</span>') + fact('In mind', NEAR[p.near] + (p.archived ? ' · archived by you' : '')) + fact('Memory name', esc(p.memory_name))}
    </div>
    <h3 class="dg-h">Notes</h3>
    <div class="dg-notes-text">${p.notes ? esc(p.notes) : '<span class="faint">Your own words go here (Edit). Agents never write them.</span>'}</div>
    ${isMe ? '' : `<h3 class="dg-h">Blocks · ${p.blocks_found.length}</h3>
    <div class="dg-list tight">${p.blocks_found.map(b => b.sealed
      ? `<div class="dg-row b${band(b.level)}"><span class="c-date">L${b.level}</span><span class="c-title">${ico('lock', 13)} ${esc(b.id)} is sealed</span></div>`
      : `<div class="dg-row b${band(b.level)}" tabindex="0" data-blk="${esc(b.id)}" title="${esc(b.title)}"><span class="c-date">${esc(b.date)}</span><span class="c-title">${esc(b.title)}</span><span class="c-num ${b.level <= 3 ? 'now' : ''}">L${b.level}</span></div>`).join('')
      || `<p class="dg-meta">No blocks yet. Blocks that name <b>${esc(p.memory_name)}</b> under People come here by themselves; you can also list block IDs under Blocks.</p>`}</div>`}
  </div>`;
  // What a person leads to opens beside them: the person keeps their tab.
  $$('[data-go]', d.el).forEach(a => a.onclick = e => { e.preventDefault(); d.keep(); d.open('person', a.dataset.go, { label: a.dataset.name }); });
  wireRows(d.el, '.dg-row[data-blk]', (r, keep) => { d.keep(); d.open('block', r.dataset.blk, { label: r.querySelector('.c-title').textContent, keep }); }, blockMenu);
  const done = () => { toast('Saved.'); d.reload(); d.changed(); };
  d.actions(
    iconButton('pencil', 'Edit', async () => { if (await editForm(p, net)) done(); }),
    iconButton('file-pen', 'Edit the file', async () => { if (await editRaw(slug)) done(); }),
    isMe ? null : iconButton('archive', p.archived ? 'Bring back to the net' : 'Archive: take off the net', async e => {
      if (await act(e.currentTarget, 'person/archive', { slug, archived: !p.archived }, p.archived ? `${p.name} is back on the net.` : `${p.name} is archived: off the net until you show archived people.`)) { d.reload(); d.changed(); }
    }));
}

async function editForm(p, data) {
  const isMe = p.slug === 'me';
  const sel = (name, opts, val) => ({ name, type: 'select', label: name, value: val, options: opts.map(o => Array.isArray(o) ? o : [o, o]) });
  const knowsText = p.knows.map(k => k.how ? `${k.name} (${k.how})` : k.name).join(', ');
  const fields = [{ name: 'name', label: 'Name (real name or nickname)', value: p.name }];
  if (!isMe) fields.push({ name: 'Also', label: 'Other names (comma)', value: p.also.join(', ') },
    sel('Type', data.types, p.type), { name: 'Group', label: 'Group', value: p.group },
    sel('Closeness', [1, 2, 3, 4, 5].map(c => [String(c), `${c} · ${CLOSE[c]}`]), String(p.closeness)));
  fields.push(sel('Gender', data.genders, p.gender), sel('Trans', data.trans, p.trans), sel('Orientation', data.orientations, p.orientation),
    { name: 'Colour', label: 'Colour (#rrggbb)', value: p.colour });
  if (!isMe) fields.push({ name: 'Knows', label: 'Knows: Name (how), …', value: knowsText },
    { name: 'Memory name', label: 'Memory name (as under People in blocks)', value: p.memory_name === p.name ? '' : p.memory_name },
    { name: 'Blocks', label: 'Blocks (IDs, comma)', value: p.blocks.join(', ') });
  fields.push({ name: 'notes', label: 'Notes', type: 'textarea', value: p.notes });
  const v = await dialog({ title: `Edit ${isMe ? 'yourself' : p.name}`, ok: 'Save', wide: true, fields,
    check: async x => {
      const f = { ...x }; delete f.name; delete f.notes;
      if (!isMe && p.archived) f.Archived = 'yes';
      try { await call('person/save', { slug: p.slug, name: x.name, fields: f, notes: x.notes }); } catch (e) { return e.message; }
    } });
  return !!v;
}

async function editRaw(slug) {
  const { text } = await call('person/raw', { slug });
  const v = await dialog({ title: `profile\\people\\${slug}.md`, wide: true, ok: 'Save',
    text: 'Fields: Also, Memory name, Type, Group, Closeness, Gender, Trans, Orientation, Colour, Archived, Knows, Blocks; then ## Notes. The file is checked when you save.',
    fields: [{ name: 'text', type: 'code', value: text }],
    check: async x => { try { await call('person/save', { slug, text: x.text }); } catch (e) { return e.message; } } });
  return !!v;
}
