import { h, icon, iconButton, leave, popupMenu } from '../icons.js';
import { middleClose } from '../tab-close.js';
import { normalizeUrl } from './browser-address.mjs';

// Chat (chat/chat.js) covers the panels, except while they're open on its right.
const chatCovers = () => document.body.classList.contains('chat-on') && !document.body.classList.contains('chat-right');

// Each session has its own browser (her ask, 2026-12-20: "each session has its own browser and they can
// run in parallel"): a set of tabs, by its key. A Chat conversation's is its ID (NEW on the start page,
// until a message makes it one), a terminal's agent's 'term:' and its terminal. The panel shows one set,
// and nothing there leads to another session's (she had the button that did dropped, 2026-12-20): the
// conversation's on screen in Chat; in Work the agent's whose terminal tab she picks, else the last one
// shown. A side chat has none of its own (her ask): it uses its conversation's. FREE holds tabs of no session (opened in Work, or left by
// a closed terminal), and the first session that uses or shows a browser takes them.
// In a set, `active` is the tab that shows, and `agent` the one its agent works in until it has finished
// its reply: she can look at another tab meanwhile.
const FREE = '', NEW = 'new';
const makeSet = (key) => ({ key, tabs: [], active: null, agent: null });

export class BrowserPanel {
  constructor(app) {
    this.app = app;
    this.set = makeSet(FREE); // the one shown
    this.sets = new Map([[FREE, this.set]]);
    this.aside = null; // the shown set's key while a Work Remote session has its tabs set aside (remote/workspace.js)
    this.handoffs = new Map(); // a session's key -> its sign-in bar (agentHandoff)
    this.nativeTabs = new Map();
    this.tabStrip = h('div.ptabs.browser-tabs', { role: 'tablist', 'aria-label': 'Browser tabs' });
    this.headerEl = h('div.phead', null,
      this.tabStrip,
      iconButton('plus', 'New tab', () => this.newTab(), { cls: 'add-btn' }),
      h('div.phead-spacer'),
      iconButton('ellipsis', 'More', (_e, b) => this.menu(b)),
      iconButton('maximize', 'Maximize panel', () => app.toggleMaximize('browser')),
      iconButton('x', 'Close panel', () => app.closePanelFaded('browser')),
    );
    this.backBtn = iconButton('arrow-left', 'Back', () => this.command(this.active, 'back'));
    this.fwdBtn = iconButton('arrow-right', 'Forward', () => this.command(this.active, 'forward'));
    this.reloadBtn = iconButton('reload', 'Reload', () => { this.command(this.active, this.active?.loading ? 'stop' : 'reload'); });
    this.addr = h('input.addr', { spellcheck: 'false', placeholder: 'Enter address' });
    this.addr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.navigate(this.addr.value) !== false) this.addr.blur();
      if (e.key === 'Escape') { this.addr.value = this.active?.url || ''; this.addr.blur(); }
    });
    this.addr.addEventListener('focus', () => this.addr.select());
    this.stack = h('div.wv-stack');
    this.loadingBar = h('div.nav-loading', { hidden: true });
    this.bodyEl = h('div.panel-body.browser-body', null,
      h('div.navbar', null, this.backBtn, this.fwdBtn, this.reloadBtn, this.addr, this.loadingBar),
      this.stack,
    );
    popupMenu.overPage = () => this.pageShowing();
    // F12 in the panel's own bars (address bar, tabs); keys inside a page are caught by the main process.
    for (const el of [this.headerEl, this.bodyEl]) el.addEventListener('keydown', (e) => {
      if (e.key === 'F12' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { e.preventDefault(); this.devTools(); }
    });
    const update = state => {
      const tab = this.allTabs().find(t => t.id === state.id && !t.mirror);
      if (!tab) return; // a host's page through Work Remote (remote/browser-mirror.js)
      const newTab = state.url === 'about:blank';
      const repaint = tab.title !== (state.title || 'New tab') || tab.loading !== state.loading || tab.favicon !== state.favicon;
      const wasBlank = this.isBlank(tab);
      Object.assign(tab, state, { title: (!newTab && state.title) || 'New tab' }); // a blank page's title is its address
      tab.blank.style.display = newTab && !tab.native ? '' : 'none';
      if (newTab && !tab.native && !wasBlank) { this.renderBlank(tab); this.refreshServers(); }
      if (tab === this.active) { this.syncNav(); this.placeNative(); }
      if (repaint && this.tabs.includes(tab)) this.renderTabs();
    };
    window.cw.browser.onState(update);
    window.cw.miniBrowser.onNativeState(update);
    window.cw.miniBrowser.onNativeMoved(state => this.showMovedTab(state));
    // A tab selected in MiniBrowser is selected here too.
    window.cw.miniBrowser.onNativeSelect(id => {
      const tab = this.nativeTabs.get(id);
      if (tab && this.setOf(tab)?.active !== tab) this.activate(tab);
    });
    window.cw.miniBrowser.onNativeReturned(id => {
      const tab = this.nativeTabs.get(id);
      if (!tab) return;
      this.nativeTabs.delete(id);
      this.closeTab(tab, this.app.api.getPanel('browser') && !tab.agentClosing && this.tabs.includes(tab));
    });
    // A link to a new window: a tab beside the page it is on.
    window.cw.browser.onOpenTab((url, opener, hers) => {
      const set = this.setOf(this.allTabs().find(t => t.id === opener && !t.mirror)) || this.set;
      // Hers takes the typing focus once it's there; an agent's click never does.
      if (hers) this.newTab(url, false, set, false, true);
      else if (set.agent?.id === opener) this.forAgent(set, this.newTab(url, false, set, true));
      else this.newTab(url, false, set);
    });
    // Servers registered in <folder>/.work/launch.json and .claude/launch.json, listed on each new tab.
    this.serverData = null;
    this.starting = new Set();
    this.serverErrors = new Map();
    window.cw.fs.onChanged((_type, p) => { if (/[\\/]\.(work|claude)[\\/]launch\.json$/i.test(p)) this.refreshServers(); });
  }

  // ---- sessions' browsers ----
  get tabs() { return this.set.tabs; }
  set tabs(list) { this.set.tabs = list; }
  get active() { return this.set.active; }
  set active(tab) { this.set.active = tab; }
  allTabs() { return [...this.sets.values()].flatMap((s) => s.tabs); }
  setOf(tab) { return tab && [...this.sets.values()].find((s) => s.tabs.includes(tab)); }

  ownSet(key) {
    if (!this.sets.has(key)) this.sets.set(key, makeSet(key));
    return this.sets.get(key);
  }
  // A session's own, made when it first has one. Without tabs, it takes those of no session.
  setFor(key) {
    let set = this.ownSet(key);
    const free = this.sets.get(FREE);
    if (key !== FREE && !set.tabs.length && free?.tabs.length) {
      this.sets.delete(FREE);
      free.key = key;
      this.sets.set(key, free);
      if (this.set === set) this.set = free;
      set = free;
      this.renderTabs();
      this.tellMain();
    }
    return set;
  }

  // Which page main's browser tools act on, and which browser shows.
  tellMain() {
    if (this.mirroring) return;
    const id = (t) => (t && !t.mirror ? t.id ?? null : null);
    window.cw.browser.sets({ shown: this.set.key, sets: [...this.sets.values()].map((s) =>
      ({ key: s.key, active: id(s.active), agent: id(s.agent), pages: s.tabs.map(id).filter((x) => x !== null) })) });
  }

  show(set) {
    if (this.mirroring || this.aside !== null || this.set === set) return;
    const left = this.set;
    this.set = set;
    this.tidy(left);
    for (const t of this.allTabs()) t.host.classList.toggle('hidden', t !== set.active);
    for (const [key, x] of this.handoffs) x.bar.hidden = key !== set.key;
    if (this.app.api?.getPanel('browser')) this.ensureOne(undefined, false);
    this.refreshServers();
    this.renderTabs();
    this.syncNav();
    this.placeNative();
    this.tellMain();
  }
  // A browser left with only an empty new tab lets go of it.
  tidy(set) {
    if (set.agent || this.handoffs.has(set.key) || set.tabs.some((t) => t.native || t.loading || !this.isBlank(t))) return;
    for (const t of set.tabs.splice(0)) { this.command(t, 'close'); t.host.remove(); }
    set.active = null;
    if (set !== this.set) this.sets.delete(set.key);
  }

  // The panel follows the conversation on screen (chat.js); in Work, the terminal tab she picks, when its
  // agent has a browser.
  follow() {
    if (this.mirroring || this.aside !== null || this.app.phoneUI) return;
    const key = this.app.chatOn ? this.app.chat?.browserKey() : this.termKey(this.app.terminal?.active);
    if (key && this.app.chatOn) this.show(this.setFor(key));
    // A terminal with no browser of its own shows the tabs of no session: nothing else leads to them.
    else if (key) { const set = [this.sets.get(key), this.sets.get(FREE)].find((s) => s?.tabs.length); if (set) this.show(set); }
    const asks = this.handoffs.get(this.set.key);
    if (asks && !asks.seen) this.meet(asks);
  }
  termKey(t) {
    if (!t) return null;
    if (!t.chatId) return t.ptyId ? 'term:' + t.ptyId : null;
    const S = this.app.chat?.sessions.get(t.chatId);
    return S?.aside && S.parent ? S.parent : t.chatId;
  }
  // The start page's browser goes with the conversation its first message makes.
  began(id) {
    const set = this.sets.get(NEW);
    if (!set || this.mirroring || this.aside !== null) return;
    this.sets.delete(NEW);
    if (this.sets.get(id)?.tabs.length) return this.sets.set(NEW, set);
    set.key = id;
    this.sets.set(id, set);
    this.tellMain();
  }
  // A session is gone: its tabs stay, with the session given or with none.
  ended(key, to = FREE) {
    const set = this.sets.get(key);
    if (!set || key === to) return;
    this.handoffs.get(key)?.end('cancel');
    set.agent = null;
    const other = this.sets.get(to);
    this.sets.delete(key);
    if (!other?.tabs.length) {
      set.key = to;
      this.sets.set(to, set);
      if (this.set === other) this.set = set;
    } else {
      other.tabs.push(...set.tabs);
      if (this.set === set) { this.set = other; if (set.active) other.active = set.active; }
      for (const t of this.allTabs()) t.host.classList.toggle('hidden', t !== this.set.active);
    }
    this.renderTabs();
    this.syncNav();
    this.placeNative();
    this.tellMain();
  }

  // Native views sit above the HTML. Menus get a view of their own.
  pageShowing() { return !!this.active?.id && !this.active.mirror && !this.isBlank(this.active) && this.active.host.isConnected && !chatCovers(); }

  trackPages() {
    if (this.tracking) return;
    this.tracking = true;
    const track = () => {
      if (!this.allTabs().length) { this.tracking = false; return; }
      this.placeNative();
      requestAnimationFrame(track);
    };
    requestAnimationFrame(track);
  }

  // Tab operations do not mount Dockview or focus the address bar.
  // `key`: the agent's session, from its terminal (agentKey); its tools see and use only its own tabs.
  agentKey(ptyId) {
    const key = this.termKey(this.app.terminal.byPty(ptyId)) || 'term:' + ptyId;
    this.setFor(key);
    return key;
  }
  // The tab it works in: the one showing in its browser as it starts, then its own until it has finished.
  agentStart(key) {
    const set = this.setFor(key);
    if (!set.agent && set.active) { set.agent = set.active; this.tellMain(); }
    return set.agent?.id ?? null;
  }
  agentDone(key) {
    const set = this.sets.get(key);
    if (set?.agent) { set.agent = null; this.tellMain(); }
  }
  forAgent(set, tab) {
    const along = !set.agent || set.active === set.agent; // she isn't looking at another one
    set.agent = tab;
    if (along || !set.active) this.activate(tab);
    else { this.placeNative(); if (set === this.set) this.renderTabs(); this.tellMain(); }
    // In Work: the first browser there is, or that of the terminal tab she's in.
    if (!this.app.chatOn && (!this.set.tabs.length || this.termKey(this.app.terminal.active) === set.key)) this.show(set);
    return tab;
  }
  agentTabs(key) {
    const set = this.setFor(key), its = set.agent || set.active;
    return set.tabs.map((t, index) => ({ index, title: t.title || '', url: t.url || '', active: t === its, fromMiniBrowser: !!t.native,
      ...(its !== set.active && t === set.active ? { userIsLookingAtThis: true } : {}) }));
  }
  agentOpenPanel(key) {
    this.app.showPanel('browser', { focusBrowserAddress: false }); // in Chat, on its right, which opens too
    if (key !== undefined && !this.app.chatOn) this.show(this.setFor(key)); // in Chat, the conversation's on screen
    if (this.app.remote?.mode === 'controlled') (this.app.remoteAsks ||= []).push({ panel: 'browser', op: 'open' }); // main.js agentPanel
    return { opened: true };
  }
  async agentNewTab(key, url = 'about:blank') {
    const set = this.setFor(key);
    const t = this.forAgent(set, this.newTab(url, false, set, true));
    await t.created;
    return t.id ?? null;
  }
  agentSelect(key, index) { const set = this.setFor(key), t = set.tabs[index]; if (!t) return null; this.forAgent(set, t); return this.agentTabs(key); }
  // Sign-in handoff (browser_profiles handoff): a bar over the page says what the agent needs; the
  // user signs in, then Continue gives the tab back to the agent (Cancel says they won't).
  // It shows only where she is in that session (`onScreen`); from elsewhere its pop-up, or she herself,
  // goes there, and then the panel opens with it (follow, meet).
  agentHandoff(key, text, ptyId) {
    this.agentHandoffEnd(key);
    const set = this.setFor(key);
    if (set.agent && set.active !== set.agent) this.activate(set.agent);
    return new Promise((resolve) => {
      const end = (answer) => {
        bar.remove();
        this.handoffs.delete(key);
        resolve(answer);
      };
      const bar = h('div.handoff-bar', { role: 'status' },
        h('span.handoff-text', { text: `Claude is waiting: ${text}` }),
        h('button.btn.primary', { type: 'button', onclick: () => end('continue') }, 'Continue'),
        h('button.btn', { type: 'button', onclick: () => end('cancel') }, 'Cancel'));
      const asks = { bar, end, key, ptyId, seen: false };
      this.handoffs.set(key, asks);
      this.stack.before(bar);
      if (this.onScreen(key)) { this.show(set); this.meet(asks); }
      bar.hidden = this.set.key !== key;
    });
  }
  onScreen(key) {
    if (this.app.chatOn) return key === this.app.chat.browserKey();
    return key === this.set.key || key === this.termKey(this.app.terminal.active);
  }
  // She is where an agent waits for her: the panel opens, and its pop-up has nothing more to say. After
  // the conversation or terminal she goes to has been laid out.
  meet(asks) {
    asks.seen = true;
    setTimeout(() => {
      if (this.handoffs.get(asks.key) !== asks) return;
      this.app.showPanel('browser', { focusBrowserAddress: false });
      if (asks.ptyId) window.cw.pty.answered(asks.ptyId, false);
    });
  }
  agentHandoffEnd(key) { this.handoffs.get(key)?.end('timeout'); }
  async agentClose(key, index) {
    const t = this.setFor(key).tabs[index];
    if (!t) return null;
    await this.closeTab(t, false);
    return this.agentTabs(key);
  }
  // Only the tab with this page, whatever its place now.
  async agentClosePage(id) {
    const t = this.allTabs().find((x) => x.id === id && !x.mirror);
    if (t) await this.closeTab(t, false);
  }

  nativeCommand(action, value) {
    return window.cw.miniBrowser.native(action, value).catch(error => this.app.toast(error.message));
  }

  showMovedTab({ browserOnly, key, opener, ...state }) {
    if (this.nativeTabs.has(state.id)) return;
    // One an agent opened with a profile, or a link's on a page in some session's browser: there.
    const from = opener && this.setOf(this.allTabs().find((t) => t.id === opener && !t.mirror));
    const set = key !== undefined ? this.setFor(key) : from;
    if (set) {
      const tab = this.nativeTab(state, set);
      if (key !== undefined || set.agent?.id === opener) this.forAgent(set, tab); else this.activate(tab);
      return;
    }
    if (browserOnly && !this.app.api.getPanel('browser')) this.app.addPanel('browser');
    // Open in Work: only the browser, so the files button is off. The files panel keeps its tabs for when it comes back.
    if (browserOnly && this.app.api.getPanel('files')) this.app.closePanel('files');
    const placeholder = this.active?.url === 'about:blank' && !this.active.native
      && !this.active.loading ? this.active : null;
    this.activate(this.nativeTab(state));
    if (placeholder) this.closeTab(placeholder);
  }

  nativeTab(state, set = this.set) {
    const blank = h('div', { style: { display: 'none' } });
    const host = h('div.wv-host.mini-native-slot', null, blank);
    const tab = { ...state, host, blank, native: true };
    this.nativeTabs.set(tab.id, tab);
    this.stack.append(host);
    set.tabs.push(tab);
    this.trackPages();
    return tab;
  }

  placeNative() {
    // A native view sits above Work's HTML. Work's menus are drawn in a layer above
    // it (see popupMenu). While a prompt is open, a picture of the page takes
    // its place so the prompt can show above it.
    // While Dockview is moving a panel, the view is simply hidden.
    const resizing = document.body.classList.contains('resizing');
    // Chat covers the panels unless they're open beside it; the page waits behind it.
    const gate = document.body.classList.contains('rm-open') || chatCovers();
    // On the PC in control of another, its own pages show; MiniBrowser tabs are set aside.
    const remote = this.app.remote.mode === 'remote';
    const covered = !resizing && (!!document.querySelector('.popup-menu, .prompt-overlay'));
    // With the bars hidden, a peeking title bar pushes the page down without resizing it.
    const bar = document.body.classList.contains('bars-hidden') ? document.getElementById('titlebar').getBoundingClientRect().bottom : 0;
    for (const set of this.sets.values()) for (const tab of set.tabs) {
      if (!tab.id || tab.mirror || (tab.native && remote)) continue;
      // A page of a browser not shown keeps a size of its own; MiniBrowser follows only the one she sees.
      const selected = (set.active === tab || set.agent === tab) && (set === this.set || !tab.native);
      const showing = set === this.set && set.active === tab && tab.host.isConnected && !this.isBlank(tab) && tab.host.getClientRects().length;
      if (!covered && tab.snapshot) this.unfreeze(tab);
      if (covered && showing && !tab.snapshot) this.freeze(tab);
      const obscured = gate || resizing || (covered && tab.snapshot?.ready);
      const rect = showing && !obscured ? tab.host.getBoundingClientRect().toJSON() : null;
      if (rect && bar > rect.y) rect.y = Math.round(bar);
      const key = rect ? [rect.x, rect.y, rect.width, rect.height, devicePixelRatio].join(',') : String(selected);
      if (tab.positionKey === key) continue;
      tab.positionKey = key;
      if (tab.native) window.cw.miniBrowser.placeNative(tab.id, rect, selected);
      else window.cw.browser.place(tab.id, rect, selected);
    }
  }

  // The live page stays until its picture is ready, so the panel never flashes blank.
  freeze(tab) {
    const snapshot = tab.snapshot = { ready: false };
    const done = (url) => {
      if (tab.snapshot !== snapshot) return;
      if (url) tab.host.style.background = `url("${url}") 0 0 / 100% 100% no-repeat`;
      snapshot.ready = true;
    };
    const take = tab.native ? window.cw.miniBrowser.native('snapshot', { id: tab.id }) : window.cw.browser.view('snapshot', tab.id);
    take.then(done, () => done(null));
  }

  unfreeze(tab) {
    tab.snapshot = null;
    tab.host.style.background = '';
  }

  isBlank(t) { return t.blank.style.display !== 'none'; }

  async refreshServers() {
    if (!this.allTabs().some((t) => this.isBlank(t))) return;
    try { this.serverData = await window.cw.servers.list(); } catch { this.serverData = { servers: [] }; }
    for (const t of this.allTabs()) if (this.isBlank(t)) this.renderBlank(t);
  }

  renderBlank(t) {
    const d = this.serverData || { servers: [] };
    const list = d.servers || [];
    const shown = t.showAll ? list : list.slice(0, 5);
    const card = list.length ? h('div.srv-list', null, shown.map((s) => this.serverRow(t, s))) : null;
    const more = list.length > 5 && !t.showAll ? h('button.srv-more', { type: 'button', text: 'See all', onclick: () => { t.showAll = true; this.renderBlank(t); } }) : null;
    const err = d.error ? h('div.srv-error', { text: d.error }) : null;
    // One link per launch.json the folder has (.work, .claude); .work's is offered when it has none.
    const files = d.files?.length ? d.files : d.file ? [d.file] : [];
    const links = files.flatMap((file, i) => [i ? ' and ' : '', h('a.srv-edit', { href: '#',
      text: file.split(/[\\/]/).slice(-2).join('/'), onclick: (e) => { e.preventDefault(); this.editLaunch(file); } })]);
    const foot = h('div.srv-foot', null, 'Run a server to preview your app, or enter a URL.',
      files.length ? [h('br'), 'Edit this list in ', ...links, '.'] : null);
    t.blank.replaceChildren(h('div.srv-wrap', null, card, more, err), foot);
  }

  serverRow(t, s) {
    const busy = this.starting.has(s.name) || s.state === 'starting';
    const own = s.state === 'running' || s.state === 'starting';
    const label = s.state === 'stopped' ? `Start ${s.name} and open it` : `Open ${s.name}`;
    const play = h('button.srv-btn.srv-play' + (busy ? '.spin' : ''), { type: 'button', title: busy ? 'Starting…' : label, 'aria-label': label, disabled: busy, onclick: () => this.openServer(t, s.name) }, icon(busy ? 'loader' : 'play', 18));
    const stop = own && !busy ? h('button.srv-btn.srv-stop', { type: 'button', title: `Stop ${s.name}`, 'aria-label': `Stop ${s.name}`, onclick: async () => { await window.cw.servers.stop(s.name); this.refreshServers(); } }, icon('square', 14)) : null;
    const dot = !busy && s.state !== 'stopped' ? h('span.srv-dot', { title: s.state === 'running' ? 'Running (started by Work)' : 'Running' }) : null;
    const error = this.serverErrors.get(s.name);
    return h('div.srv-item', null,
      h('div.srv-row', null, h('span.srv-ico', null, icon('server', 18)), h('span.srv-name', { text: s.name }), dot, h('span.srv-port', { text: ':' + s.port }), stop, play),
      error ? h('pre.srv-row-error', { text: error }) : null);
  }

  async openServer(t, name) {
    this.starting.add(name);
    this.serverErrors.delete(name);
    for (const x of this.tabs) if (this.isBlank(x)) this.renderBlank(x);
    const r = await window.cw.servers.start(name);
    this.starting.delete(name);
    if (r?.url) {
      if (this.tabs.includes(t) && this.isBlank(t)) { this.activate(t); this.navigate(r.url); }
      else this.newTab(r.url);
    } else this.serverErrors.set(name, r?.error || 'Could not start the server.');
    this.refreshServers();
  }

  async editLaunch(wanted) {
    let file = null;
    try { file = await window.cw.servers.ensureFile(wanted); } catch (e) { return this.app.toast(String(e.message || e)); }
    if (!file) return this.app.toast('Open a folder first.');
    if (!this.app.api.getPanel('files')) this.app.addPanel('files');
    await this.app.files.openFile(file, undefined, true);
  }

  async menu(anchor) {
    const miniItems = [];
    // Through Work Remote the pages are the host's; this PC's MiniBrowser has no part in them.
    const status = this.mirroring || this.app.info.remoteOnly ? null : await this.nativeCommand('status');
    if (!anchor.isConnected) return;
    if (status?.taken) {
      miniItems.push({ label: 'Release MiniBrowser', icon: 'release', action: () => this.nativeCommand('return', { id: status.taken, focus: true }) });
    }
    if (status?.available && (!status.taken || status.canTake)) {
      miniItems.push({ label: 'Take over MiniBrowser', icon: 'globe', disabled: !status.canTake, action: () => this.nativeCommand('take') });
    }
    // No MiniBrowser window showing (closed to the tray, or none yet): open one at its default 3:4 size.
    if (status && !status.available) {
      miniItems.push({ label: 'Open MiniBrowser', icon: 'globe', action: () => this.nativeCommand('open-mini') });
    }
    const t = this.active;
    popupMenu(anchor, [
      { label: 'New tab', icon: 'plus', action: () => this.newTab() },
      ...miniItems,
      ...(this.mirroring || this.app.info.remoteOnly ? [] : [{ label: 'Start Dreaming', icon: 'brain', action: () => window.cw.dreaming.open() }]),
      { label: 'Open page in system browser', icon: 'external', action: () => window.cw.openExternal(t?.url), disabled: !t || !/^https?:/.test(t?.url || '') },
      { label: 'Developer tools', icon: 'code', hint: 'F12', action: () => this.devTools(t), disabled: !this.canDevTools(t) },
      // Computer use is switched in it too (but not through Work Remote).
      { label: 'Agent tools…', icon: 'terminal', action: () => this.agentTools().catch(error => this.app.toast(error.message)) },
      '-',
      { label: 'Close tab', icon: 'x', action: () => this.closeTab(t), disabled: !t },
    ]);
  }

  // Agent tools, in one panel: each agent's browser and computer tools as checkboxes, computer use
  // on or off, and links to its apps and activity. Through Work Remote: the host's agents and their
  // browser tools only (computer use stays out of it).
  agentTools() {
    const away = this.mirroring;
    return new Promise((resolve) => {
      const body = h('div.at-body', null, h('div.at-loading', { text: 'Reading the agents…' }));
      const close = () => { leave(overlay); document.removeEventListener('keydown', key, true); resolve(); };
      const overlay = h('div.prompt-overlay', null, h('div.prompt-box.at-box', { role: 'dialog', 'aria-label': 'Agent tools' },
        h('div.at-head', null, h('div.prompt-title', { text: 'Agent tools' }), iconButton('x', 'Close', close, { size: 16 })), body));
      // Escape closes it, unless a box opened from it (Apps, Activity) is on top.
      const key = (e) => {
        if (e.key !== 'Escape' || [...document.querySelectorAll('.prompt-overlay')].at(-1) !== overlay) return;
        e.stopPropagation();
        close();
      };
      document.addEventListener('keydown', key, true);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
      document.body.append(overlay);
      const render = async () => {
        let entries, status, settings, outside;
        try { [entries, status, settings, outside] = await Promise.all([window.cw.agents.status(), away ? null : window.cw.computer.status(), away ? null : window.cw.computer.settings(), away ? null : window.cw.sessions.outside()]); }
        catch (error) { body.replaceChildren(h('div.at-note', { text: error.message })); return; }
        if (!overlay.isConnected) return;
        const kinds = away ? [['browser', 'Browser']] : [['browser', 'Browser'], ['computer', 'Computer']];
        const tick = (e, kind) => {
          const box = h('input', { type: 'checkbox', 'aria-label': `${e.label}: ${kind} tools`, disabled: !e.installed || !e.canChange });
          box.checked = e.tools[kind].status === 'added';
          box.addEventListener('change', async () => {
            box.disabled = true;
            const ok = await window.cw.agents.set(e.name, box.checked ? 'add' : 'remove', kind).catch(() => false);
            if (!ok) await this.app.choose({ title: `Could not change ${e.label}’s ${kind} tools`, text: 'These commands do it by hand:', detail: e.tools[kind].commands, buttons: ['OK'] });
            render();
          });
          return h('label.at-cell', null, box);
        };
        const table = h('div.at-table', { style: { gridTemplateColumns: `1fr${' 84px'.repeat(kinds.length)}` } },
          h('span.at-th'), ...kinds.map(([, label]) => h('span.at-th.at-cell', { text: label })),
          ...entries.flatMap((e) => [
            h('span.at-name' + (e.installed ? '' : '.off'), null, e.label, e.installed ? null : h('span.at-note', { text: ' not installed' })),
            ...kinds.map(([kind]) => tick(e, kind)),
          ]));
        const copy = h('button.at-link', { type: 'button', text: 'Copy setup commands', onclick: async () => {
          await navigator.clipboard.writeText(entries.map((e) => kinds.map(([kind, label]) => `${e.label}, ${label.toLowerCase()} tools:\n${e.tools[kind].commands}`).join('\n\n')).join('\n\n'));
          this.app.toast('Commands copied');
        } });
        const parts = [h('div.choose-text', { text: away ? 'The host’s agents. Computer use isn’t used through Work Remote.' : 'Tools agents get in Work’s terminals.' }), table, h('div.at-links', null, copy)];
        if (!away) {
          const on = !!status?.on;
          const toggle = h('button.at-switch' + (on ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': 'Computer use',
            onclick: async () => {
              toggle.disabled = true;
              const now = await window.cw.computer.set(!on).catch((error) => { this.app.toast(error.message); return null; });
              if (now) this.app.toast(now.on ? 'Computer use is on' : 'Computer use is off; approvals are cleared');
              render();
            } }, h('i'));
          const using = status?.control ? ` Using the mouse and keyboard now: ${status.control}.` : '';
          // Approve every app (her ask, 2026-12-11): no pop-up to OK each app, browsers included (her choice).
          const all = !!settings?.approveAll;
          const allToggle = h('button.at-switch' + (all ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(all), 'aria-label': 'Approve every app',
            onclick: async () => {
              if (!all) {
                const ok = await this.app.choose({ title: 'Approve every app?',
                  text: 'Agents in Work’s terminals then get any app they ask for, to look at or to use, without the pop-up: browsers too, where you are signed in to mail, shops and banks. '
                    + 'Apps you never share and Work’s own windows stay out. You still see which agent is using which app, with Stop, and using the mouse or keyboard yourself pauses it. '
                    + 'Turning this off ends what it approved.',
                  buttons: ['Approve every app', 'Cancel'] });
                if (ok !== 0) return;
              }
              allToggle.disabled = true;
              await window.cw.computer.setSettings({ approveAll: !all }).catch((error) => this.app.toast(error.message));
              this.app.toast(all ? 'Each app needs your OK again' : 'Every app is approved without asking');
              render();
            } }, h('i'));
          parts.push(h('div.at-section', null,
            h('div.at-switch-row', null, h('span.at-name', { text: 'Computer use' }), toggle),
            h('div.at-note', { text: (!on ? 'Off. Agents can’t see or use other apps.'
              : all ? 'Agents get any app they ask for, browsers included, without the pop-up; using the mouse or keyboard yourself pauses them.'
                : 'Agents can ask to see or use other apps; each app needs your OK in a pop-up, and using the mouse or keyboard yourself pauses them.') + using }),
            on ? h('div.at-switch-row.at-sub', null, h('span.at-name', { text: 'Approve every app' }), allToggle) : null,
            on ? h('div.at-note', { text: all ? 'On: no pop-up to OK an app. Apps you never share and Work’s own windows stay out.' : 'Off: each app needs your OK.' }) : null,
            on ? this.notNowPart(settings.notNow, render) : null,
            h('div.at-links', null,
              h('button.at-link', { type: 'button', text: 'Apps…', onclick: async () => { await this.computerApps(); render(); } }),
              h('button.at-link', { type: 'button', text: 'Activity…', onclick: () => this.computerActivity() }))));
        }
        // work_session from outside Work's terminals (her ask, 2026-12-20: Claude's voice in the Claude app starts Work Chat sessions).
        if (!away && typeof outside === 'boolean') {
          const sessions = h('button.at-switch' + (outside ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(outside), 'aria-label': 'Sessions from outside Work',
            onclick: async () => {
              sessions.disabled = true;
              await window.cw.sessions.setOutside(!outside).catch((error) => this.app.toast(error.message));
              render();
            } }, h('i'));
          parts.push(h('div.at-section', null,
            h('div.at-switch-row', null, h('span.at-name', { text: 'Sessions from outside Work' }), sessions),
            h('div.at-note', { text: outside ? 'Claude Code in the Claude app or any terminal can start Work Chat sessions, go on in those and read their replies. They show in Work Chat’s sidebar.'
              : 'Off. Only agents in Work’s terminals can start Work Chat sessions.' })));
        }
        body.replaceChildren(...parts);
      };
      render();
    });
  }

  // Her "not now" list (her ask, 2026-12-13), in Agent tools: apps such as Cubase; while one is in front,
  // agents ask before they use the computer.
  notNowPart(list, render) {
    const save = async (next) => { await window.cw.computer.setSettings({ notNow: next }).catch((error) => this.app.toast(error.message)); render(); };
    const names = list.map((program) => h('span.at-chip', null, program.replace(/\.exe$/, ''),
      iconButton('x', `Take ${program} off the list`, () => save(list.filter((x) => x !== program)), { size: 13 })));
    const add = h('button.at-link', { type: 'button', text: 'Add an app…', onclick: async () => {
      const name = await this.pickApp('Not now', 'While it is in front, agents ask before they use the computer. Pick an open app, or type its program file.', (a) => !list.includes(a.program.toLowerCase()));
      if (!name) return;
      const next = await window.cw.computer.setSettings({ notNow: [...list, name] }).catch(() => null);
      if (!next || next.notNow.length === list.length) this.app.toast("That isn't a program file name, or it's on the list already");
      render();
    } });
    return h('div.at-notnow', null, h('div.at-switch-row.at-sub', null, h('span.at-name', { text: 'Not now' }), add),
      names.length ? h('div.at-chips', null, ...names) : null,
      h('div.at-note', { text: names.length ? 'While one of these is in front, agents ask before they use the computer.' : 'Choose apps you don’t want to be interrupted in: while one is in front, agents ask before they use the computer.' }));
  }

  // An open app's program file, or one typed; undefined if she went back.
  async pickApp(title, text, offer) {
    const running = await window.cw.computer.runningApps().catch(() => []);
    const open = running.filter(offer).slice(0, 12);
    const pick = await this.app.choose({ title, text, buttons: [...open.map((a) => a.app), 'Type a name…', 'Back'] });
    return pick === open.length ? await this.app.prompt('Program file, e.g. Weixin.exe') : open[pick]?.program;
  }

  // Computer use's apps: approvals now, browsers, and her never-shared list.
  async computerApps() {
    for (;;) {
      const [status, settings] = await Promise.all([window.cw.computer.status(), window.cw.computer.settings()]);
      const using = new Set(status.using || []);
      const allowed = status.approved.map((name) => `${name} (${using.has(name) ? 'to use' : 'to look'})`);
      const detail = [
        'Allowed now, until their terminals close:', allowed.length ? '  ' + allowed.join('\n  ') : '  none', '',
        'Browsers: ' + (settings.approveAll ? 'used without asking (Approve every app is on)' : settings.browserUse ? 'may be approved to use' : 'only looked at; web pages go through the browser tools'), '',
        'Never shared, always: ' + settings.builtIn.join(', ') + '.',
        'Never shared, your list: ' + (settings.neverShare.length ? settings.neverShare.join(', ') : 'empty') + '.',
      ].join('\n');
      const buttons = [...(allowed.length ? ['End approvals'] : []), settings.browserUse ? 'Browsers: look only' : 'Let browsers be used…',
        'Never share an app…', ...(settings.neverShare.length ? ['Share again…'] : []), 'Back'];
      const action = buttons[await this.app.choose({ title: 'Computer use: apps', detail, buttons })];
      if (!action || action === 'Back') return;
      if (action === 'End approvals') {
        await window.cw.computer.clearApprovals();
        this.app.toast('Approvals ended; agents must ask again');
      } else if (action === 'Browsers: look only') {
        await window.cw.computer.setSettings({ browserUse: false });
      } else if (action === 'Let browsers be used…') {
        const ok = await this.app.choose({ title: 'Let agents use browsers?',
          text: "Agents could then ask to click and type in Chrome, Edge and other browsers, where you are signed in to mail, shops and banks. Each browser still needs your OK in the pop-up, with that warning. Work's own browser panel is the safer way for web pages.",
          buttons: ['Let them', 'Cancel'] });
        if (ok === 0) await window.cw.computer.setSettings({ browserUse: true });
      } else if (action === 'Never share an app…') {
        const name = await this.pickApp('Never share an app', 'Agents will never see or use it, whatever they ask. Pick an open app, or type its program file.', (a) => !a.neverShared);
        if (name) {
          const next = await window.cw.computer.setSettings({ neverShare: [...settings.neverShare, name] });
          this.app.toast(next.neverShare.length > settings.neverShare.length ? 'Never shared: ' + next.neverShare.at(-1) : "That isn't a program file name, or it's on the list already");
        }
      } else if (action === 'Share again…') {
        const pick = await this.app.choose({ title: 'Share again', text: 'Take an app off your never-shared list. Agents can then ask for it again.',
          buttons: [...settings.neverShare, 'Back'] });
        if (pick !== null && pick < settings.neverShare.length) {
          await window.cw.computer.setSettings({ neverShare: settings.neverShare.filter((_, i) => i !== pick) });
        }
      }
    }
  }

  // What agents did with computer use since Work started, newest first.
  async computerActivity() {
    for (;;) {
      const entries = (await window.cw.computer.log()).reverse();
      const time = (at) => new Date(at).toLocaleTimeString([], { hour12: false });
      const who = (e) => (e.agent[0].toUpperCase() + e.agent.slice(1)) + ` · terminal ${e.terminal}` + (e.folder ? ` in ${e.folder}` : '');
      const text = entries.map((e) => `${time(e.at)}  ${who(e)}\n          ${e.text}`).join('\n');
      const buttons = [...(entries.length ? ['Copy', 'Clear'] : []), 'Back'];
      const action = buttons[await this.app.choose({ title: 'Computer use: activity',
        text: 'What agents did since Work started, newest first. Typed text is never kept, only its length.',
        detail: text || 'Nothing yet.', buttons })];
      if (action === 'Copy') { await navigator.clipboard.writeText(text); this.app.toast('Activity copied'); }
      else if (action === 'Clear') await window.cw.computer.clearLog();
      else return;
    }
  }

  // Developer tools in Work's own window (main process), for Work's pages and pages moved from
  // MiniBrowser.
  canDevTools(t) { return !!t?.id && !t.mirror && t.host.isConnected; }
  devTools(t = this.active) {
    if (this.canDevTools(t)) window.cw.browser.devTools(t.id);
  }

  // While this PC controls another, the tabs are the host's (remote/browser-mirror.js): what she
  // does goes there.
  get mirroring() { return !!this.mirror?.on; }

  command(tab, action, value, focus = false) {
    if (!tab?.id) return;
    if (tab.mirror) return this.mirroring && action !== 'close' ? this.mirror.command(tab, action) : undefined;
    if (tab.native && this.app.remote.mode !== 'remote') return this.nativeCommand(action, { id: tab.id, value });
    return window.cw.browser.view(action, tab.id, value, focus).catch(error => this.app.toast(error.message));
  }

  makeTab(url, set = this.set) {
    const blank = h('div.newtab');
    const host = h('div.wv-host', null, blank);
    const t = { host, blank, title: 'New tab', favicon: null, url, loading: false };
    blank.style.display = url === 'about:blank' ? '' : 'none';
    this.stack.append(host);
    set.tabs.push(t);
    if (url === 'about:blank') { this.renderBlank(t); this.refreshServers(); }
    this.trackPages();
    return t;
  }

  // `quiet`: made, not selected (an agent's: forAgent). `focusPage`: hers, so its page takes the typing focus.
  newTab(url = 'about:blank', focusAddress = true, set = this.set, quiet = false, focusPage = focusAddress) {
    if (this.mirroring && set === this.set) {
      this.mirror.newTab(url);
      if (focusAddress && url === 'about:blank') setTimeout(() => this.addr.isConnected && this.addr.focus(), 50);
      return null;
    }
    const t = this.makeTab(url, set);
    t.created = window.cw.browser.view('create').then(id => {
      t.id = id;
      if (!this.setOf(t)) return this.command(t, 'close');
      this.tellMain(); // whose it is, before it loads
      this.command(t, 'navigate', t.url, focusPage);
      this.placeNative();
    }).catch(error => { this.closeTab(t, false); this.app.toast(error.message); });
    if (quiet) t.host.classList.add('hidden'); else this.activate(t);
    if (focusAddress && url === 'about:blank') setTimeout(() => { if (this.active === t && this.addr.isConnected) this.addr.focus(); }, 50);
    return t;
  }

  navigate(input) {
    const url = normalizeUrl(input);
    if (!url) {
      this.app.toast('Enter a website address.');
      return false;
    }
    if (this.mirroring && !this.active?.mirror) return void this.mirror.newTab(url);
    if (!this.active) this.newTab();
    this.active.url = url;
    const t = this.active;
    if (t.mirror) this.mirror.navigate(t, url);
    else this.command(t, 'navigate', url, true);
    const wasBlank = this.isBlank(t);
    t.blank.style.display = url === 'about:blank' ? '' : 'none';
    if (url === 'about:blank' && !wasBlank) this.refreshServers();
    this.syncNav();
  }

  activate(t) {
    if (t?.mirror) return this.mirroring && this.mirror.activate(t);
    const set = this.setOf(t);
    if (!set) return;
    set.active = t;
    this.tellMain();
    set.tabs.forEach((x) => x.host.classList.toggle('hidden', x !== t || set !== this.set));
    this.placeNative();
    if (set !== this.set) return;
    if (this.isBlank(t)) this.refreshServers();
    this.renderTabs();
    this.syncNav();
  }

  closeTab(t, restore = true) {
    if (t?.mirror) return this.mirroring && this.mirror.close(t);
    // A MiniBrowser tab closes in both browsers; "Release MiniBrowser" gives it back instead.
    if (this.nativeTabs.has(t.id)) {
      t.agentClosing = !restore;
      return this.nativeCommand('close', { id: t.id });
    }
    const set = this.setOf(t);
    if (!set) return;
    const i = set.tabs.indexOf(t);
    set.tabs.splice(i, 1);
    if (set.agent === t) set.agent = null;
    if (!t.native) this.command(t, 'close');
    t.host.remove();
    if (set.active === t) {
      const next = set.tabs[i] || set.tabs[i - 1];
      if (next) return this.activate(next);
      set.active = null;
      if (restore) { this.newTab(undefined, true, set); return; }
      if (set === this.set) this.syncNav();
    }
    this.tellMain();
    this.renderTabs();
  }

  syncNav() {
    const t = this.active;
    if (document.activeElement !== this.addr) this.addr.value = t && t.url !== 'about:blank' ? t.url.replace(/^https?:\/\/(www\.)?/, (m) => (m.includes('www.') ? 'www.' : '')).replace(/\/$/, '') : '';
    this.backBtn.disabled = !t?.canBack;
    this.fwdBtn.disabled = !t?.canForward;
    const canStop = t?.loading;
    this.reloadBtn.replaceChildren(icon(canStop ? 'x' : 'reload', 18));
    this.reloadBtn.title = canStop ? 'Stop' : 'Reload';
    this.reloadBtn.setAttribute('aria-label', this.reloadBtn.title);
    this.loadingBar.hidden = !canStop;
  }

  moveTab(tab, target, after) {
    const from = this.tabs.indexOf(tab), to = this.tabs.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    if (tab.mirror) return this.mirror.move(tab, target, after);
    this.tabs.splice(from, 1);
    this.tabs.splice(to - (from < to ? 1 : 0) + (after ? 1 : 0), 0, tab);
    this.renderTabs();
  }

  renderTabs() {
    this.tabStrip.replaceChildren(...this.tabs.map((t) => {
      const fav = t.loading ? h('span.fav.spin', null, icon('loader', 14)) : t.favicon ? h('img.fav', { src: t.favicon, draggable: 'false', onerror: (e) => e.target.replaceWith(icon('globe', 14)) }) : h('span.fav', null, icon('globe', 14));
      const el = h('div.ptab' + (t === this.active ? '.active' : ''), { title: t.title, role: 'tab', tabindex: '0', draggable: 'true', 'data-tab-id': t.id, 'aria-selected': String(t === this.active) }, fav, h('span.ptab-label', { text: t.title || t.url }));
      const after = e => { const r = el.getBoundingClientRect(); return e.clientX >= r.left + r.width / 2; };
      const clear = () => { for (const tab of this.tabStrip.children) tab.classList.remove('drop-before', 'drop-after'); };
      el.addEventListener('dragstart', e => {
        e.stopPropagation(); // This moves a tab, not the surrounding Dockview panel.
        this.draggedTab = t;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-work-browser-tab', 'tab');
      });
      el.addEventListener('dragover', e => {
        if (!this.draggedTab) return;
        e.preventDefault();
        e.stopPropagation();
        clear();
        if (this.draggedTab !== t) el.classList.add(after(e) ? 'drop-after' : 'drop-before');
      });
      el.addEventListener('dragleave', e => {
        if (!el.contains(e.relatedTarget)) el.classList.remove('drop-before', 'drop-after');
      });
      el.addEventListener('drop', e => {
        if (!this.draggedTab) return;
        e.preventDefault();
        e.stopPropagation();
        const tab = this.draggedTab;
        this.draggedTab = null;
        clear();
        this.moveTab(tab, t, after(e));
      });
      el.addEventListener('dragend', () => { this.draggedTab = null; clear(); });
      el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); this.activate(t); } });
      el.append(iconButton('x', 'Close tab', () => this.closeTab(t), { size: 15, cls: 'ptab-close' }));
      el.addEventListener('click', () => this.activate(t));
      middleClose(el, () => this.closeTab(t));
      return el;
    }));
  }

  ensureOne(url, focusAddress) { if (!this.tabs.length) this.newTab(url, focusAddress); }
}
