// Dreaming's window, built from Work's parts: Work's title bar, its dockview panels, the Files
// panel's sidebar tree and path row, its tabs with the accent line, its Markdown view.
// Two panels: Memory (the sidebar of views, and the chosen view) and Detail (what you opened:
// a block, a person, a dream, a fix), each with a header you can drag, as Work's panels.
import '@fontsource-variable/source-serif-4';
import '../../work/src/styles.css';
import './styles.css';
import { createDockview, themeLight } from 'dockview-core/dist/dockview-core.js';
import {
  Brain, Layers, ScrollText, Users, NotebookPen, Milestone, Sparkles, Wrench, SkipForward, Stethoscope, Gauge,
  Settings, Database, Pencil, Flag, Lock, Archive, UserPlus, FilePen, Check, ChevronLeft, SlidersHorizontal, PanelRight, FolderOpen, ListTree,
} from 'lucide';
import { addIcons, iconButton } from '../../work/src/icons.js';
import { middleClose } from '../../work/src/tab-close.js';
import { h, icon, call, prefs, savePrefs, toast, esc, emptyCard, menu, copy } from './ui.js';
import { tonight } from './views/tonight.js';

addIcons({
  brain: Brain, layers: Layers, 'scroll-text': ScrollText, users: Users, 'notebook-pen': NotebookPen, milestone: Milestone,
  sparkles: Sparkles, wrench: Wrench, 'skip-forward': SkipForward, stethoscope: Stethoscope, gauge: Gauge, settings: Settings, database: Database,
  pencil: Pencil, flag: Flag, lock: Lock, archive: Archive, 'user-plus': UserPlus, 'file-pen': FilePen, check: Check,
  'chevron-left': ChevronLeft, sliders: SlidersHorizontal, 'panel-right': PanelRight, 'folder-open': FolderOpen, 'list-tree': ListTree,
});

const NAV = [
  ['Today', [['tonight', 'Tonight', 'moon']]],
  ['Memory', [['levels', 'Levels', 'layers'], ['search', 'Search', 'search'], ['log', 'Log', 'scroll-text']]],
  ['Life', [['people', 'People', 'users'], ['profile', 'Profile', 'file-text'], ['diary', 'Diary', 'notebook-pen'],
    ['milestones', 'Milestones', 'milestone'], ['dreams', 'Dreams', 'sparkles']]],
  ['Care', [['fixes', 'Fixes', 'wrench'], ['skipped', 'Skipped', 'skip-forward'], ['doctor', 'Doctor', 'stethoscope'],
    ['evaluate', 'Evaluate', 'gauge'], ['settings', 'Settings', 'settings']]],
];
// Views with nothing to preview: the Detail panel steps aside while they're open.
const NO_DETAIL = new Set(['log', 'fixes', 'skipped', 'doctor', 'evaluate', 'settings']);
// The file behind what a Detail tab shows, when there is one: [area, path inside it].
const fileOf = it => it.kind === 'file' ? [it.key.slice(0, it.key.indexOf(':')), it.key.slice(it.key.indexOf(':') + 1)]
  : it.kind === 'thread' ? ['milestones', it.key] : it.kind === 'person' ? ['people', it.key + '.md'] : null;
const LABEL = Object.fromEntries(NAV.flatMap(([, items]) => items.map(([id, label]) => [id, label])));
const VIEWS = {
  tonight: () => tonight,
  levels: () => import('./views/memory.js').then(m => m.levels), search: () => import('./views/memory.js').then(m => m.search),
  log: () => import('./views/memory.js').then(m => m.log), people: () => import('./views/people.js').then(m => m.people),
  profile: () => import('./views/life.js').then(m => m.profile), diary: () => import('./views/life.js').then(m => m.diary),
  milestones: () => import('./views/life.js').then(m => m.milestones), dreams: () => import('./views/life.js').then(m => m.dreams),
  fixes: () => import('./views/care.js').then(m => m.fixes), skipped: () => import('./views/care.js').then(m => m.skipped),
  doctor: () => import('./views/care.js').then(m => m.doctor), evaluate: () => import('./views/care.js').then(m => m.evaluate),
  settings: () => import('./views/care.js').then(m => m.settings),
};
// What the Detail panel shows, by kind: each module registers its own.
const DETAILS = {
  block: () => import('./views/memory.js').then(m => m.blockDetail),
  person: () => import('./views/people.js').then(m => m.personDetail),
  dream: () => import('./views/life.js').then(m => m.dreamDetail),
  fix: () => import('./views/care.js').then(m => m.fixDetail),
  file: () => import('./views/life.js').then(m => m.fileDetail),
  thread: () => import('./views/life.js').then(m => m.threadDetail),
};
const startupCard = (title, text) => h('div.dg-startup-card', { html: emptyCard(title, text) });

// A tab in Work's style: label, an optional count after it, an optional close button.
function ptab({ label, count, title, warn, dot, active, toggle, onClick, onClose }) {
  const t = h('div.ptab' + (active ? '.active' : '') + (toggle ? '.dg-toggle' : ''), { title: title || label, role: 'tab', tabindex: '0' },
    dot ? h('span.dg-dot', { style: { background: dot } }) : null,
    h('span.ptab-label', { text: label }),
    count != null ? h('span.dg-count' + (warn ? '.warn' : ''), { text: String(count) }) : null,
    onClose ? iconButton('x', 'Close', () => onClose(), { cls: 'ptab-close', size: 14 }) : null);
  if (!onClose) t.style.paddingRight = '12px';
  if (warn && count == null) t.classList.add('dg-over');
  t.addEventListener('click', () => onClick?.());
  t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick?.(); } });
  if (onClose) middleClose(t, onClose);
  return t;
}

// ---------------------------------------------------------------- the Memory panel
class MemoryPanel {
  constructor(app) {
    this.app = app;
    this.tabStrip = h('div.ptabs', { role: 'tablist' });
    this.actionsEl = h('div.dg-actions');
    this.maxBtn = iconButton('maximize', 'Maximize panel', () => app.toggleMaximize('memory'));
    // The view's filter, at the left of the bar (Ctrl+F): it narrows what the view lists.
    this.find = h('input.filter-input', { spellcheck: 'false' });
    this.find.addEventListener('input', () => this.onFind?.(this.find.value));
    this.find.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.find.value) { e.stopPropagation(); this.find.value = ''; this.onFind?.(''); }
      if (e.key === 'Enter') this.content.querySelector('.dg-row:not([hidden])')?.click();
    });
    this.findWrap = h('div.filter-wrap.dg-bar-find', { hidden: true }, icon('search', 15), this.find);
    this.headerEl = h('div.phead', null,
      iconButton('list', 'Show or hide the views (Ctrl+B)', () => this.showSidebar(!this.sidebarVisible), { cls: 'sidebar-btn' }),
      this.findWrap, this.tabStrip, h('div.phead-spacer'), this.actionsEl, this.maxBtn);

    this.tree = h('div.tree', { tabindex: '-1', role: 'tree' });
    this.sidebar = h('div.files-sidebar', null, this.tree);
    this.splitter = h('div.files-splitter');
    this.crumb = h('div.crumb');
    this.toolsEl = h('div.dg-tools');
    this.content = h('div.dg-view');
    this.area = h('div.editor-area', null, h('div.editor-top', null, this.crumb, h('div.phead-spacer'), this.toolsEl),
      h('div.editor-stack', null, this.content), startupCard('Loading…', 'Reading your memory.'));
    this.bodyEl = h('div.panel-body.files-body', null, this.sidebar, this.splitter, this.area);
    this.initSplitter();
    this.showSidebar(prefs.sidebar !== false);
  }

  initSplitter() {
    if (prefs.sidebarWidth) this.sidebar.style.width = prefs.sidebarWidth + 'px';
    let startX = 0, startW = 0;
    const move = e => { this.sidebar.style.width = Math.max(160, Math.min(420, startW + e.clientX - startX)) + 'px'; };
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing'); prefs.sidebarWidth = this.sidebar.offsetWidth; savePrefs();
    };
    this.splitter.addEventListener('pointerdown', e => {
      startX = e.clientX; startW = this.sidebar.offsetWidth; document.body.classList.add('resizing');
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }

  showSidebar(v) {
    this.sidebarVisible = v;
    this.sidebar.style.display = this.splitter.style.display = v ? '' : 'none';
    if (prefs.sidebar !== v) { prefs.sidebar = v; savePrefs(); }
  }

  // The views as Work's tree rows, under three headings that are only names: nothing folds away.
  drawTree() {
    const rows = [];
    const counts = this.app.counts || {};
    for (const [group, items] of NAV) {
      const shown = items;
      rows.push(h('div.dg-group', { text: group }));
      for (const [id, label, ic] of shown) {
        const n = counts[id];
        const r = h('div.tree-row' + (this.app.view === id ? '.selected' : ''), { role: 'treeitem', 'data-view': id, title: label },
          icon(ic, 16), h('span.tree-name', { text: label }), n ? h('span.tree-dir.dg-badge' + (id === 'doctor' ? '.warn' : ''), { text: String(n) }) : null);
        r.style.paddingLeft = '12px';
        r.addEventListener('click', () => this.app.go(id));
        if (id === 'dreams') r.addEventListener('contextmenu', e => {
          e.preventDefault();
          menu([{ label: 'Open dreams folder in Explorer', action: () => window.dg.openFolder('dreams') }]);
        });
        rows.push(r);
      }
    }
    this.tree.replaceChildren(...rows);
  }

  // What a view gets to draw with. Each visit gets its own element and its own token: a view still
  // loading when you go elsewhere draws into nothing and can't touch the header of the next one.
  viewContext(name, param, savedFilter = '') {
    const leave = [], suspend = [], token = {};
    const app = this.app;
    let alive = true, parked = null, pendingFirst = null;
    this.token = token;
    const live = () => this.token === token;
    const only = fn => (...a) => { if (live()) return fn(...a); };
    this.tabStrip.replaceChildren(); this.actionsEl.replaceChildren(); this.toolsEl.replaceChildren();
    this.findObserver?.disconnect(); this.onFind = null; this.findWrap.hidden = true;
    this.find.value = savedFilter;
    const el = h('div.dg-view.dg-' + name);
    this.content.replaceWith(el);
    this.content = el;
    this.setCrumb([LABEL[name]]);
    // The usual filter: rows whose text doesn't hold what's typed hide, also rows drawn later.
    const rowFilter = () => {
      const q = this.find.value.trim().toLowerCase();
      let shown = 0, all = 0;
      el.querySelectorAll('.dg-row').forEach(r => { all++; const hit = !q || r.textContent.toLowerCase().includes(q); r.hidden = !hit; if (hit) shown++; });
      let none = el.querySelector(':scope > .dg-no-match');
      if (q && all && !shown) { if (!none) { none = h('div.dg-no-match'); el.append(none); } none.textContent = `Nothing here matches “${this.find.value.trim()}”.`; }
      else none?.remove();
    };
    const context = {
      name, param, el,
      // active: the chosen tab's id, or a test for each (People's types: several on at once)
      tabs: only((list, active, pick) => this.tabStrip.replaceChildren(...list.map(t => ptab({ ...t, active: typeof active === 'function' ? active(t.id) : t.id === active, onClick: () => pick(t.id) })))),
      crumb: parts => {
        if (live()) this.setCrumb([LABEL[name], ...parts]);
        else if (parked) parked.crumb = [LABEL[name], ...parts];
      },
      tools: only((...nodes) => this.toolsEl.replaceChildren(...nodes.filter(Boolean))),
      // The bar's filter: what it says, and what typing does (left out: it hides the rows that don't match).
      filter: only((placeholder, onInput) => {
        this.find.placeholder = placeholder;
        this.findWrap.hidden = false;
        if (onInput) { this.onFind = onInput; if (this.find.value) onInput(this.find.value); return; }
        this.onFind = rowFilter;
        this.findObserver = new MutationObserver(() => { this.findObserver.disconnect(); rowFilter(); this.findObserver.observe(el, { childList: true, subtree: true }); });
        this.findObserver.observe(el, { childList: true, subtree: true });
        rowFilter();
      }),
      actions: only((...nodes) => this.actionsEl.replaceChildren(...nodes.filter(Boolean))),
      // opts.keep: a tab of its own (a double-click); else the preview tab, replaced by the next one
      open: (kind, key, opts) => {
        if (!live()) return;
        this.app.previewed.add(name);
        pendingFirst = null;
        return this.app.detail.open(kind, key, opts);
      },
      syncDetail: only(() => this.markDetail(this.app.detail.active)),
      // A view just chosen previews its first row in the Detail panel (once; not on a reload).
      first: row => {
        if (!alive || !row || this.app.previewed.has(name)) return;
        if (!live()) { pendingFirst = row; return; }
        this.app.previewed.add(name);
        row.click();
        return this.app.detail.loading;
      },
      go: (view, p, force) => this.app.go(view, p, force),
      refreshStatus: () => this.app.refreshStatus(),
      onLeave: fn => leave.push(fn),
      onSuspend: fn => suspend.push(fn),
      park: () => {
        suspend.forEach(fn => fn());
        parked = { strip: [...this.tabStrip.childNodes], actions: [...this.actionsEl.childNodes],
          tools: [...this.toolsEl.childNodes], crumbs: [...this.crumb.childNodes], filter: this.find.value,
          placeholder: this.find.placeholder, hidden: this.findWrap.hidden, onFind: this.onFind, observer: this.findObserver, top: el.scrollTop };
        parked.observer?.disconnect();
        this.findObserver = null;
        this.token = null;
      },
      resume: () => {
        this.token = token;
        this.content.replaceWith(el); this.content = el;
        this.tabStrip.replaceChildren(...parked.strip);
        this.actionsEl.replaceChildren(...parked.actions); this.toolsEl.replaceChildren(...parked.tools);
        if (parked.crumb) this.setCrumb(parked.crumb); else this.crumb.replaceChildren(...parked.crumbs);
        this.find.value = parked.filter; this.find.placeholder = parked.placeholder;
        this.findWrap.hidden = parked.hidden; this.onFind = parked.onFind; this.findObserver = parked.observer;
        this.findObserver?.observe(el, { childList: true, subtree: true });
        el.scrollTop = parked.top;
        parked = null;
      },
      resumeFirst: () => { const row = pendingFirst; pendingFirst = null; context.first(row); },
      leave: () => {
        alive = false;
        if (live()) { this.findObserver?.disconnect(); this.findObserver = null; this.token = null; }
        parked?.observer?.disconnect();
        suspend.forEach(fn => fn());
        leave.splice(0).forEach(fn => fn());
      },
      get alive() { return alive; },
      get activeDetail() { return live() ? app.detail.active : null; },
      get current() { return live(); },
    };
    return context;
  }

  markDetail(it) {
    const name = this.app.view;
    const matches = r => {
      if (!it) return false;
      const a = r.dataset;
      if (name === 'tonight') return a.kind === it.kind && a.key === it.key;
      if (name === 'diary' || name === 'profile') return it.kind === 'file' &&
        (a.key === it.key || (name === 'profile' && a.dir && it.key === `profile:${a.dir}/`));
      if (name === 'milestones') return it.kind === 'thread' && a.path === it.key;
      if (name === 'dreams') return it.kind === 'dream' && a.k === it.key;
      if (name === 'people') return it.kind === 'person' && a.slug === it.key;
      return it.kind === (name === 'fixes' ? 'fix' : 'block') && a.id === it.key;
    };
    const rows = [...this.content.querySelectorAll('.dg-row, .dg-dday[data-key], .node[data-slug]')];
    const row = rows.find(r => matches(r) && r.classList.contains('selected')) || rows.find(matches);
    for (const r of rows) r.classList.toggle('selected', r === row);
  }

  setCrumb(parts) {
    const out = [];
    parts.filter(p => p != null && p !== '').forEach((p, i) => { if (i) out.push(h('span.crumb-sep', { text: ' \\ ' })); out.push(h('span', { text: String(p) })); });
    this.crumb.replaceChildren(...out);
  }
}

// ---------------------------------------------------------------- the Detail panel
class DetailPanel {
  constructor(app) {
    this.app = app;
    this.items = [];   // { kind, key, label }
    this.active = null;
    this.tabStrip = h('div.ptabs', { role: 'tablist' });
    this.actionsEl = h('div.dg-actions');
    this.maxBtn = iconButton('maximize', 'Maximize panel', () => app.toggleMaximize('detail'));
    this.headerEl = h('div.phead.dg-detail-head', null, this.tabStrip, h('div.phead-spacer'), this.actionsEl, this.maxBtn,
      iconButton('x', 'Hide the panel', () => app.hideDetail()));
    this.content = h('div.md-preview.dg-detail');
    this.content.innerHTML = emptyCard('Nothing open', 'Choose a block, a person, a dream or a fix.');
    this.bodyEl = h('div.panel-body.dg-detail-body', null, this.content,
      startupCard('Nothing open', 'Choose a block, a person, a dream or a fix.'));
    this.views = new Map();
  }

  same(a, b) { return a && b && a.kind === b.kind && a.key === b.key; }

  // As Work's file tabs: a click opens in the preview tab (its name in italics), which the next
  // click replaces. A double-click on a tab keeps it, so the next opens beside it; a double-click on
  // a kept tab makes it the preview again.
  async open(kind, key, { label, keep = false } = {}) {
    let item = this.items.find(x => this.same(x, { kind, key }));
    if (!item) {
      item = { kind, key, label: label || key, kept: keep };
      const preview = this.items.findIndex(x => !x.kept);
      if (preview >= 0) this.items[preview] = item; else this.items.push(item);
      while (this.items.length > 12) this.items.splice(this.items.findIndex(x => x !== item), 1);
    } else if (keep) item.kept = true;
    if (this.same(item, this.active) && this.app.api.getPanel('detail')) { this.drawTabs(); return; }
    this.active = item;
    if (!this.app.api.getPanel('detail')) this.app.addDetail(false);
    await (this.loading = this.show());
  }

  close(item) {
    const i = this.items.findIndex(x => this.same(x, item));
    if (i < 0) return;
    this.items.splice(i, 1);
    if (this.same(item, this.active)) this.active = this.items[Math.min(i, this.items.length - 1)] || null;
    this.show();
  }

  closeMany(keep) {
    this.items = this.items.filter(keep);
    if (!this.items.includes(this.active)) this.active = this.items[this.items.length - 1] || null;
    this.show();
  }

  closeActive() { if (this.active) this.close(this.active); }

  keep(it) { if (!it.kept) { it.kept = true; this.drawTabs(); } }

  // Back to the preview: there is one preview tab, so the one there was closes.
  unkeep(it) {
    if (!it.kept) return;
    this.items = this.items.filter(x => x === it || x.kept);
    it.kept = false;
    this.drawTabs();
  }

  remember(view) {
    this.views.set(view, { preview: this.items.find(x => !x.kept), active: this.active,
      visible: !!this.app.api.getPanel('detail'),
      content: this.finished === this.content ? this.content : null,
      top: this.content.scrollTop, actions: [...this.actionsEl.childNodes] });
  }

  restore(view) {
    const state = this.views.get(view);
    this.items = this.items.filter(x => x.kept);
    if (state?.preview && !state.preview.kept && !this.items.some(x => this.same(x, state.preview))) this.items.push(state.preview);
    this.active = this.items.find(x => this.same(x, state?.active)) || null;
    if (state?.content && this.active === state.active) {
      this.content.replaceWith(state.content); this.content = state.content;
      this.finished = this.content;
      this.content.scrollTop = state.top;
      this.actionsEl.replaceChildren(...state.actions);
      this.drawTabs();
    } else this.show();
  }

  // The tab's right-click menu, as Work's file tabs.
  tabMenu(it) {
    const f = fileOf(it), i = this.items.indexOf(it), n = this.items.length;
    const filePath = () => window.dg.file('path', ...f);
    menu([
      { label: 'Copy', submenu: [
        { label: 'Title', action: () => copy(it.label) },
        { label: it.kind === 'block' ? 'Block ID' : it.kind === 'fix' ? 'Fix ID' : 'Name', visible: !f && it.kind !== 'person', action: () => copy(it.key) },
        { label: 'Full path', visible: !!f, action: async () => { const p = await filePath(); if (p) copy(p); } },
        { label: 'File name', visible: !!f, action: () => copy(f[1].split('/').pop()) },
      ] },
      { label: 'Show in Explorer', visible: !!f, action: () => window.dg.file('reveal', ...f) },
      { label: 'Open with default app', visible: !!f, action: () => window.dg.file('open', ...f) },
      { label: 'Copy what it says', action: () => this.active === it && copy(this.content.innerText) , enabled: this.active === it },
      { label: 'Reload', action: () => { if (this.active !== it) this.active = it; this.show(); } },
      '-',
      it.kept ? { label: 'Let the next one replace it', action: () => this.unkeep(it) } : { label: 'Keep open', action: () => this.keep(it) },
      { label: 'Close', key: 'Ctrl+W', action: () => this.close(it) },
      { label: 'Close the others', visible: n > 1, action: () => this.closeMany(x => x === it) },
      { label: 'Close the ones to the right', visible: n > 1, enabled: i < n - 1, action: () => this.closeMany(x => this.items.indexOf(x) <= i) },
      { label: 'Close all', visible: n > 1, action: () => this.closeMany(() => false) },
    ]);
  }

  drawTabs() {
    this.app.memory.markDetail(this.active);
    this.tabStrip.replaceChildren(...this.items.map(it => {
      const t = ptab({
        label: it.label, title: `${it.kind}: ${it.label}${it.kept ? ' (kept: double-click to let the next one replace it)' : ' (preview: double-click to keep it open)'}`, active: this.same(it, this.active),
        onClick: () => { if (it !== this.active) { this.active = it; this.show(); } }, onClose: () => this.close(it),
      });
      if (!it.kept) t.classList.add('preview');
      t.addEventListener('dblclick', e => { if (e.target.closest('.ptab-close')) return; it.kept ? this.unkeep(it) : this.keep(it); });
      t.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); this.tabMenu(it); });
      return t;
    }));
    this.tabStrip.querySelector('.ptab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // Each showing gets its own element, so one still loading can't draw over the next.
  async show() {
    this.drawTabs();
    const it = this.active;
    this.actionsEl.replaceChildren();
    const el = h('div.md-preview.dg-detail');
    this.content.replaceWith(el);
    this.content = el;
    if (!it) { el.innerHTML = emptyCard('Nothing open', 'Choose a block, a person, a dream or a fix.'); this.finished = el; return; }
    el.innerHTML = '<div class="dg-loading">Loading…</div>';
    const panel = this;
    const current = () => it === panel.active && panel.content === el;
    const d = {
      el, key: it.key,
      get bookmark() { return it.bookmark; },
      set bookmark(value) { if (current()) it.bookmark = value; },
      label: text => { if (current()) { it.label = text; this.drawTabs(); } },
      actions: (...nodes) => { if (current()) this.actionsEl.replaceChildren(...nodes.filter(Boolean)); },
      open: (kind, key, opts) => this.open(kind, key, opts),
      // Another view, with what to select there (a page's link to another of its day).
      go: (view, param) => this.app.go(view, param),
      keep: () => this.keep(it),
      close: () => this.close(it),
      reload: () => { if (current()) this.show(); },
      changed: () => { this.app.reloadView(); this.app.refreshStatus(); },
      get current() { return current(); },
    };
    try { await (await DETAILS[it.kind]())(d, it.key); } catch (e) {
      if (current()) el.innerHTML = emptyCard(`Could not open ${it.label}`, esc(e.message), true);
    }
    if (current()) this.finished = el;
  }
}

// ---------------------------------------------------------------- the app
class App {
  constructor(info) {
    this.info = info;
    this.view = null;
    this.views = new Map();
    this.previewed = new Set();
    this.counts = {};
    Object.assign(prefs, info.prefs || {});
    if (prefs.milestoneAutoScroll !== undefined) {
      prefs.milestoneScrollToBottom ??= prefs.milestoneAutoScroll;
      delete prefs.milestoneAutoScroll;
    }
    // Every launch starts with the default layout: the sidebar shown at its width, the Detail panel at
    // its share. Within a session they are kept as you set them.
    delete prefs.detailShare; delete prefs.sidebarWidth; prefs.sidebar = true; savePrefs();
    document.body.classList.add('platform-' + info.platform);
    this.memory = new MemoryPanel(this);
    this.detail = new DetailPanel(this);
    this.ctrl = { memory: this.memory, detail: this.detail };
    this.buildTitlebar();
    this.initTextZoom();
    this.applyAppearance(info.appearance);
    this.buildDock();
    this.addDetail(false);
    this.installShortcuts();
  }

  buildTitlebar() {
    const tb = document.getElementById('titlebar');
    const tbtn = (name, title, fn) => iconButton(name, title, fn, { cls: 'tb-toggle', size: 17 });
    this.themeBtn = tbtn('moon', 'Switch to dark mode', () => this.setTheme(!document.body.classList.contains('dark')));
    this.pinBtn = tbtn('pin', 'Keep on top (Ctrl+Shift+P)', () => this.pin());
    this.barsBtn = tbtn('hide-bars', 'Hide top bars (Ctrl+Shift+H)', () => this.setBarsHidden(!this.barsHidden));
    this.detailBtn = tbtn('panel-right', 'Show or hide the detail panel', () => this.api.getPanel('detail') ? this.hideDetail() : this.addDetail());
    this.book = false;
    this.bookBtn = tbtn('book', 'Book mode (4:3)', () => this.setBook(!this.book));
    window.dg.onBook(on => this.showBook(on));
    this.textZoomBtn = tbtn('text-size', 'Text zoom: Ctrl + / - size only the reading text', () => this.setTextZoom(!this.textZoom.on));
    for (const b of [this.pinBtn, this.bookBtn, this.barsBtn, this.textZoomBtn]) b.setAttribute('aria-pressed', 'false');
    this.maxBtn = iconButton('square', 'Maximize', () => window.dg.win.toggleMaximize(), { cls: 'win-btn', size: 15 });
    tb.append(
      h('div.tb-left', null, h('span.tb-logo', { 'aria-hidden': 'true' }, icon('brain', 18, 1.6)), h('span.tb-app', { text: 'Dreaming' })),
      h('div.tb-drag'),
      h('div.tb-toggles', null, this.themeBtn, this.pinBtn, this.bookBtn, this.barsBtn, this.textZoomBtn, h('span.tb-sep'), this.detailBtn),
      h('div.tb-win', null,
        iconButton('minus', 'Minimize', () => window.dg.win.minimize(), { cls: 'win-btn', size: 16 }),
        this.maxBtn,
        iconButton('x', 'Close', () => window.dg.win.close(), { cls: 'win-btn.close', size: 16 })));
    window.dg.win.onState(({ maximized }) => this.maxBtn.replaceChildren(icon(maximized ? 'copy' : 'square', 15)));
    const [left, , toggles, win] = tb.children;
    const fit = () => { tb.classList.remove('tb-narrow'); tb.classList.toggle('tb-narrow', left.offsetWidth + toggles.offsetWidth + 10 + win.offsetWidth + 8 > tb.clientWidth); };
    const watch = new ResizeObserver(fit); watch.observe(tb); watch.observe(toggles);

    // Hidden bars, as in Work: a thin strip at the top edge brings the title bar back.
    this.barsHidden = false;
    const hot = h('div', { id: 'bars-hot' });
    document.body.append(hot);
    let timer;
    const peek = on => { clearTimeout(timer); document.body.classList.toggle('bars-peek', on); };
    hot.addEventListener('pointerenter', () => peek(true));
    tb.addEventListener('pointerenter', () => clearTimeout(timer));
    tb.addEventListener('pointerleave', () => { clearTimeout(timer); timer = setTimeout(() => peek(false), 650); });
    this.peekBars = peek;
  }

  // Text zoom, as Work's: on, Ctrl + / - size only the reading text (the window stays); off, the window.
  initTextZoom() {
    this.textZoom = { on: false, level: 0 };
    const saved = prefs.textZoom || {};
    if (saved.on) window.dg.textZoomMode(true).then(() => { this.textZoom = { on: true, level: Number(saved.level) || 0 }; this.applyTextZoom(); });
    window.dg.onTextZoom(step => {
      if (!this.textZoom.on) return;
      this.textZoom.level = step === 0 ? 0 : Math.max(-3, Math.min(4, this.textZoom.level + step * 0.5));
      this.applyTextZoom();
    });
  }
  async setTextZoom(on) {
    if (on === this.textZoom.on) return;
    if (on) this.textZoom = { on: true, level: await window.dg.textZoomMode(true) };
    else { await window.dg.textZoomMode(false, this.textZoom.level); this.textZoom = { on: false, level: 0 }; }
    this.applyTextZoom();
    toast(on ? 'Text zoom on: Ctrl + / - size only the reading text' : 'Text zoom off: Ctrl + / - zoom the whole window');
  }
  applyTextZoom() {
    const { on, level } = this.textZoom;
    document.documentElement.style.setProperty('--text-zoom', String(on ? 1.2 ** level : 1));
    this.textZoomBtn.classList.toggle('on', on);
    this.textZoomBtn.setAttribute('aria-pressed', String(on));
    prefs.textZoom = { on, level }; savePrefs();
  }

  async setBook(on) { this.showBook(await window.dg.book(on)); }
  showBook(on) {
    this.book = on;
    this.bookBtn.classList.toggle('on', on);
    this.bookBtn.setAttribute('aria-pressed', String(on));
    this.bookBtn.title = on ? 'Leave book mode' : 'Book mode (4:3)';
  }

  async pin() {
    const on = await window.dg.win.pin();
    this.pinBtn.classList.toggle('on', on);
    this.pinBtn.setAttribute('aria-pressed', String(on));
    this.pinBtn.title = on ? 'Unpin from top (Ctrl+Shift+P)' : 'Keep on top (Ctrl+Shift+P)';
  }

  setBarsHidden(hidden) {
    this.barsHidden = hidden;
    this.peekBars(false);
    document.body.classList.toggle('bars-hidden', hidden);
    this.barsBtn.classList.toggle('on', hidden);
    this.barsBtn.setAttribute('aria-pressed', String(hidden));
    this.barsBtn.title = hidden ? 'Show top bars (Ctrl+Shift+H)' : 'Hide top bars (Ctrl+Shift+H)';
  }

  // The light/dark choice Work, MiniBrowser and Dreaming share.
  applyAppearance(look) { this.setTheme(look?.theme === 'dark', true); }
  setTheme(dark, fromMain = false) {
    document.body.classList.toggle('dark', dark);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.classList.remove('boot-dark');
    document.documentElement.style.background = '';
    if (!fromMain) window.dg.setTheme(dark ? 'dark' : 'light');
    this.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon', 17));
    this.themeBtn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    this.themeBtn.setAttribute('aria-label', this.themeBtn.title);
    window.dispatchEvent(new Event('themechange'));
  }

  // ---------------- docking ----------------
  buildDock() {
    const el = document.getElementById('dock');
    this.api = createDockview(el, {
      theme: { ...themeLight, className: 'dockview-theme-light cw-dock' },
      singleTabMode: 'fullwidth', disableFloatingGroups: true,
      createComponent: ({ name }) => ({ element: this.ctrl[name].bodyEl, init() {} }),
      createTabComponent: ({ name }) => ({ element: this.ctrl[name].headerEl, init() {} }),
    });
    // One panel per group, as in Work: panels go beside each other, not into each other's tabs.
    this.api.onWillShowOverlay(e => { if (e.kind === 'tab' || e.kind === 'header_space' || e.position === 'center') e.preventDefault(); });
    this.api.addPanel({ id: 'memory', component: 'memory', tabComponent: 'memory', title: 'Memory', renderer: 'always' });
    this.api.onDidLayoutChange(() => this.updateButtons());
    this.api.onDidMaximizedGroupChange?.(() => this.updateButtons());
    document.addEventListener('pointerdown', e => { if (e.target.closest('.dv-sash')) document.body.classList.add('resizing'); }, true);
    document.addEventListener('pointerup', () => document.body.classList.remove('resizing'), true);
    this.updateButtons();
  }

  // The Detail panel is open by default. show: draw what it holds (open() draws it itself).
  addDetail(show = true) {
    if (!this.api.getPanel('detail')) {
      const width = document.getElementById('dock').clientWidth || 1280;
      this.api.addPanel({ id: 'detail', component: 'detail', tabComponent: 'detail', title: 'Detail', renderer: 'always',
        position: { referencePanel: 'memory', direction: 'right' }, initialWidth: Math.round(width * this.detailShare()) });
    }
    if (show && this.detail.finished !== this.detail.content) this.detail.show();
  }
  detailShare() { return Math.max(0.2, Math.min(0.7, Number(prefs.detailShare) || 0.4)); }

  // Hidden, it keeps its tabs: they come back with it.
  hideDetail() {
    const p = this.api.getPanel('detail');
    if (!p) return;
    if (p.api.isMaximized()) p.api.exitMaximized();
    const dock = document.getElementById('dock').clientWidth;
    if (dock && p.api.width) { prefs.detailShare = p.api.width / dock; savePrefs(); }
    p.api.close();
  }

  toggleMaximize(name) {
    const p = this.api.getPanel(name);
    if (!p) return;
    p.api.isMaximized() ? p.api.exitMaximized() : p.api.maximize();
    this.updateButtons();
  }

  updateButtons() {
    for (const [name, c] of Object.entries(this.ctrl)) {
      const maxed = !!this.api.getPanel(name)?.api.isMaximized();
      c.maxBtn.replaceChildren(icon(maxed ? 'minimize' : 'maximize', 18));
      c.maxBtn.title = maxed ? 'Restore panel' : 'Maximize panel';
      c.maxBtn.setAttribute('aria-label', c.maxBtn.title);
    }
    this.detailBtn?.classList.toggle('on', !!this.api.getPanel('detail'));
  }

  // ---------------- views ----------------
  async go(name, param = null, force = false, duringStartup = false) {
    if (this.preparing && !duringStartup) return;
    if (!VIEWS[name]) name = 'levels';
    if (this.view === name && (param == null || param === this.param) && !force) return;
    const fresh = name !== this.view;
    const savedFilter = !fresh ? this.memory.find.value : '';
    if (this.view && fresh) {
      this.detail.remember(this.view);
      if (this.ctx?.ready) { this.ctx.park(); this.views.set(this.view, this.ctx); }
      else this.ctx?.leave();
    } else this.ctx?.leave();
    this.view = name; this.param = param;
    prefs.view = name; savePrefs();
    this.memory.drawTree();
    // A view of things to open has the Detail panel beside it; Log and Care's views don't.
    if (fresh) {
      const show = this.detail.views.get(name)?.visible ?? !NO_DETAIL.has(name);
      if (show) this.addDetail(false); else this.hideDetail();
    }
    window.dispatchEvent(new Event('dg-dismiss-dialogs'));
    const cached = this.views.get(name);
    this.views.delete(name);
    if (cached && param == null && !force) {
      this.ctx = cached; this.param = cached.param;
      cached.resume();
      this.detail.restore(name);
      cached.resumeFirst();
      return;
    }
    cached?.leave();
    const ctx = this.ctx = this.memory.viewContext(name, param, savedFilter);
    if (fresh) this.detail.restore(name);
    if (name !== 'tonight' && this.counts.fixes == null) this.refreshStatus();
    try {
      if (!this.info.memory.folder) throw Object.assign(new Error(this.info.memory.error || 'Choose your memory folder.'), { noMemory: true });
      await (await VIEWS[name]())(ctx);
      if (ctx.current) { ctx.ready = true; this.memory.markDetail(this.detail.active); }
    } catch (e) {
      if (!ctx.current) return;
      this.memoryProblem(ctx, e);
    }
  }

  reloadView() { if (this.view) this.go(this.view, this.param, true); }

  async prepare() {
    const ticket = this.prepareTicket = (this.prepareTicket || 0) + 1;
    const current = () => this.prepareTicket === ticket;
    this.preparing = true;
    document.body.classList.add('dg-preparing');
    this.ctx?.leave();
    this.memory.token = null;
    this.ctx = null;
    this.view = null;
    this.detail.loading = null;
    this.memory.drawTree();
    this.memory.content.replaceChildren();
    this.memory.tabStrip.replaceChildren(); this.memory.actionsEl.replaceChildren(); this.memory.toolsEl.replaceChildren();
    this.memory.findWrap.hidden = true;
    this.addDetail(false);
    this.detail.show();
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Reading the memory timed out.')), 120000); });
    try {
      await Promise.race([deadline, this.go('tonight', null, false, true).then(() => current() && this.detail.loading)]);
      // Warm milestone details after Tonight can paint. Other views read when opened.
      if (current() && this.info.memory.ok) requestIdleCallback(() => {
        if (current()) call('milestones/prepare').catch(() => {});
      }, { timeout: 1000 });
    } catch (e) {
      if (current()) {
        this.ctx?.leave();
        this.previewed.clear();
        this.detail.closeMany(() => false);
        this.memoryProblem({ el: this.memory.content }, e);
      }
    } finally {
      clearTimeout(timer);
      if (current()) {
        this.preparing = false;
        document.body.classList.remove('dg-preparing');
      }
    }
  }

  memoryChanged(state) {
    const before = this.info.memory;
    this.info.memory = state;
    if (!state.ok && state.error && state.error !== before.error) toast(state.error, 'error');
    const switched = state.folder !== before.folder || state.generation !== before.generation;
    if (switched) {
      this.statusRequest = null;
      this.counts = {};
      window.dispatchEvent(new Event('dg:memory-changed'));
      for (const view of this.views.values()) view.leave();
      this.views.clear();
      this.previewed.clear();
      this.detail.views.clear();
      if (this.detail.items.length) this.detail.closeMany(() => false);
      this.prepare();
      return;
    }
    // A pipe becoming ready during launch isn't a change of memory. Its queued requests
    // are already waiting on readiness. Reload only on a switch or recovery from an error.
    if (!this.preparing && state.ok && before.error) {
      this.reloadView();
    }
  }

  memoryProblem(ctx, e) {
    const message = e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    ctx.el.innerHTML = emptyCard(e.noMemory ? 'No memory open' : 'Something went wrong', esc(message), true);
    const card = ctx.el.querySelector('.empty-card');
    if (this.info.memory.folder) card.append(h('button.btn', { type: 'button', text: 'Try again',
      onclick: () => window.dg.restartMemory().catch(error => toast(error.message, 'error')) }));
    const pick = h('button.btn.primary', { type: 'button' }, icon('folder-open', 15), 'Choose the memory folder');
    pick.onclick = async () => {
      const r = await window.dg.pickMemory();
      if (r.error) toast(r.error, 'error');
      else if (r.folder) toast('Opened ' + r.folder);
    };
    card.append(pick);
    // A new user has none yet: memory setup makes one (or brings an old one up to date).
    if (e.noMemory) card.append(h('button.btn', { type: 'button', onclick: () => window.dg.memorySetup().catch(error => toast(error.message, 'error')) },
      icon('sparkles', 15), 'Set up a memory'));
  }

  // The counts after Fixes and Doctor, and the status the Levels view shows.
  refreshStatus() {
    if (!this.info.memory.folder) return Promise.resolve(null);
    if (this.statusRequest) return this.statusRequest;
    const request = call('status', { summary: true }).then(s => {
      if (this.statusRequest !== request) return null;
      this.counts = { fixes: s.fixes, doctor: s.loose_ends };
      this.memory.drawTree();
      return s;
    }).catch(() => null).finally(() => {
      if (this.statusRequest === request) this.statusRequest = null;
    });
    return this.statusRequest = request;
  }

  installShortcuts() {
    window.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      if (e.shiftKey && e.code === 'KeyH') { e.preventDefault(); this.setBarsHidden(!this.barsHidden); }
      else if (e.shiftKey && e.code === 'KeyP') { e.preventDefault(); this.pin(); }
      else if (!e.shiftKey && k === 'b') { e.preventDefault(); this.memory.showSidebar(!this.memory.sidebarVisible); }
      else if (!e.shiftKey && k === 'f' && !this.memory.findWrap.hidden) { e.preventDefault(); this.memory.find.focus(); this.memory.find.select(); }
      else if (!e.shiftKey && k === 'w' && this.detail.active) { e.preventDefault(); this.detail.closeActive(); }
      else if (e.key === 'Tab' && this.detail.items.length > 1) {   // Ctrl+Tab: the next Detail tab, as in Work
        e.preventDefault();
        const d = this.detail, i = d.items.indexOf(d.active), n = d.items.length;
        d.active = d.items[i < 0 ? (e.shiftKey ? n - 1 : 0) : (i + (e.shiftKey ? n - 1 : 1)) % n]; d.show();
      }
    }, true);
  }
}

(async () => {
  const info = await window.dg.info();
  const app = (window.__dreaming = new App(info));
  window.dg.onTheme(look => app.applyAppearance(look));
  // The memory program started, stopped, or another folder was opened by `dreaming`.
  window.dg.onMemory(state => app.memoryChanged(state));
  // Every launch starts the same way: Tonight, with last night’s dream previewed. Nothing from last
  // time is reopened; Levels opens on level 1.
  delete prefs.detail; delete prefs.detailActive; delete prefs.search; delete prefs.person; prefs.level = 1; savePrefs();
  app.prepare();
  setInterval(() => { if (!app.preparing) app.refreshStatus(); }, 60000);
  installTextMenu();
})();

// Right-click on a field: Cut, Copy, Paste, Select all; on selected text: Copy. (Rows and tabs
// have their own menus.)
function installTextMenu() {
  document.addEventListener('contextmenu', e => {
    if (e.defaultPrevented) return;
    const field = e.target.closest('input:not([type=checkbox]), textarea');
    const picked = String(getSelection() || '');
    if (!field && !picked) return;
    e.preventDefault();
    const run = cmd => () => { field?.focus(); document.execCommand(cmd); };
    menu(field ? [
      { label: 'Cut', key: 'Ctrl+X', action: run('cut') }, { label: 'Copy', key: 'Ctrl+C', action: run('copy') },
      { label: 'Paste', key: 'Ctrl+V', action: run('paste') }, '-', { label: 'Select all', key: 'Ctrl+A', action: run('selectAll') },
    ] : [{ label: 'Copy', key: 'Ctrl+C', action: () => copy(picked) }]);
  });
}
