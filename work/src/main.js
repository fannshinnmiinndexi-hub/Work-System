import '@xterm/xterm/css/xterm.css';
import '@fontsource-variable/source-serif-4'; // bundled, so text looks the same on every machine
import './styles.css';
import { createDockview, themeLight } from 'dockview-core/dist/dockview-core.js'; // UMD build bundles dockview's CSS
import { h, icon, iconButton, leave } from './icons.js';
import { FilesPanel } from './panels/files.js';
import { TerminalPanel } from './panels/terminal.js';
import { resolvePath } from './chat/paths.js';
import { BrowserPanel } from './panels/browser.js';
import { RemoteUI } from './remote/remote.js';
import { createWorkspaceMirror } from './remote/workspace.js';
import { ChatView } from './chat/chat.js';
import { phoneHost, startPhone } from './phone.js';
import { AgentPanels } from './agent-panels.js';

const TITLES = { files: 'Files', terminal: 'Terminal', browser: 'Browser' };

class App {
  constructor(info) {
    this.info = info;
    this.workspace = null;
    document.body.classList.add('platform-' + info.platform);
    // First, so its input guard runs before every other window listener while a remote PC controls Work.
    this.remote = new RemoteUI(this);
    this.files = new FilesPanel(this);
    this.terminal = new TerminalPanel(this);
    this.browser = new BrowserPanel(this);
    this.ctrl = { files: this.files, terminal: this.terminal, browser: this.browser };
    this.agentPanels = new AgentPanels(this);
    this.chatOn = false;
    this.chat = new ChatView(this);
    this.buildTitlebar();
    // The main process's saved theme wins; the browser's own copy is the fallback for older installs.
    if (info.appearance) this.applyAppearance(info.appearance);
    else this.setTheme((new URLSearchParams(location.search).get('theme') || localStorage.getItem('cw.theme')) === 'dark');
    this.buildDock();
    this.remoteWorkspace = createWorkspaceMirror(this);
    this.phoneHost = phoneHost(this);
    this.installShortcuts();
    window.addEventListener('beforeunload', (e) => {
      // On the phone the page starts again by itself when the line to the PC is back (phone-bridge.js):
      // nothing may hold it there.
      if (this.remote.mode === 'remote' || this.info?.phone || this.discardOnClose || !this.files.tabs.some(tab => tab.dirty)) return;
      e.preventDefault();
      e.returnValue = false;
    });
    window.cw.win.onCloseRequested(() => this.confirmClose());
  }

  async confirmClose() {
    if (this.confirmingClose) return;
    this.confirmingClose = true;
    try {
      await this.remoteWorkspace.ready().catch(() => {});
      const dirty = this.files.tabs.filter(tab => tab.dirty);
      if (dirty.length) {
        const choice = await window.cw.win.confirmClose(dirty.map(tab => tab.path));
        if (choice === 'discard') this.discardOnClose = true;
        else if (choice === 'save') {
          for (const tab of this.files.tabs.filter(tab => tab.dirty)) if (!await this.files.saveTab(tab)) return;
          if (this.files.tabs.some(tab => tab.dirty)) return;
        } else return;
      }
      window.cw.win.close();
    } catch (error) {
      this.toast(error.message);
    } finally {
      window.cw.win.cancelClose();
      this.confirmingClose = false;
    }
  }

  // ---------------- title bar ----------------
  buildTitlebar() {
    const tb = document.getElementById('titlebar');
    this.toggles = {
      terminal: iconButton('terminal', 'Toggle terminal (Ctrl+`)', () => this.togglePanel('terminal'), { cls: 'tb-toggle', size: 17 }),
      browser: iconButton('globe', 'Toggle browser', () => this.togglePanel('browser'), { cls: 'tb-toggle', size: 17 }),
      files: iconButton('folder', 'Toggle files (Ctrl+B)', () => this.togglePanel('files'), { cls: 'tb-toggle', size: 17 }),
    };
    this.maxBtn = iconButton('square', 'Maximize', () => window.cw.win.toggleMaximize(), { cls: 'win-btn', size: 15 });
    this.themeBtn = iconButton('moon', 'Switch to dark mode', () => this.setTheme(!document.body.classList.contains('dark')), { cls: 'tb-toggle', size: 17 });
    this.textZoomBtn = iconButton('text-size', 'Text zoom: Ctrl + / - size only the file and chat text', () => this.setTextZoom(!this.textZoom.on), { cls: 'tb-toggle', size: 17 });
    this.bookBtn = iconButton('book', 'Book mode (4:3)', () => this.setBook(!this.book), { cls: 'tb-toggle', size: 17 });
    this.pinBtn = iconButton('pin', 'Keep on top (Ctrl+Shift+P)', () => window.cw.win.pin(), { cls: 'tb-toggle', size: 17 });
    this.barsBtn = iconButton('hide-bars', 'Hide top bars (Ctrl+Shift+H)', () => this.setBarsHidden(!this.barsHidden), { cls: 'tb-toggle', size: 17 });
    // Pressed state for screen readers, as in MiniBrowser.
    for (const b of [this.pinBtn, this.bookBtn, this.barsBtn, this.textZoomBtn]) b.setAttribute('aria-pressed', 'false');
    new MutationObserver((changes) => { for (const { target: b } of changes) if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(b.classList.contains('on'))); })
      .observe(tb, { subtree: true, attributes: true, attributeFilter: ['class'] });
    // The logo switches between Work and Chat (setChat).
    this.switchLogo = h('span.tb-logo', { 'aria-hidden': 'true' }, icon('code', 18, 1.6));
    this.switchName = h('span.tb-app', { text: this.workName });
    this.switchBtn = h('button.tb-switch', { type: 'button', title: 'Switch to Work Chat (Ctrl+Shift+L)', 'aria-label': 'Switch to Work Chat (Ctrl+Shift+L)', 'aria-pressed': 'false' }, this.switchLogo, this.switchName);
    this.switchBtn.addEventListener('click', () => this.switchView());
    tb.append(
      h('div.tb-left', null, this.switchBtn, this.chat.sideBtn),
      h('div.tb-drag', null, this.chat.titleBtn),
      // Theme, pin, window shape and hide bars come first, in the same order as in MiniBrowser.
      h('div.tb-toggles', null, this.remote.titlebarItem(), this.themeBtn, this.pinBtn, this.bookBtn, this.barsBtn, this.textZoomBtn, h('span.tb-sep'), this.toggles.terminal, this.toggles.browser, this.toggles.files),
      h('div.tb-win', null,
        iconButton('minus', 'Minimize', () => window.cw.win.minimize(), { cls: 'win-btn', size: 16 }),
        this.maxBtn,
        iconButton('x', 'Close', () => window.cw.win.close(), { cls: 'win-btn.close', size: 16 }),
      ),
    );
    window.cw.win.onState(({ maximized }) => this.maxBtn.replaceChildren(icon(maximized ? 'copy' : 'square', 15)));
    // The </> Work sign hides only when the buttons would run into it.
    const [left, , toggles, win] = tb.children;
    const fit = () => {
      tb.classList.remove('tb-narrow');
      const needed = left.offsetWidth + toggles.offsetWidth + 10 + win.offsetWidth + 8;
      tb.classList.toggle('tb-narrow', needed > tb.clientWidth);
    };
    const watch = new ResizeObserver(fit);
    watch.observe(tb); watch.observe(toggles);
    this.initViewModes(tb);
  }

  // ---------------- text zoom, book mode, hidden bars ----------------
  initViewModes(tb) {
    // Text zoom: the choice and its size are kept; the window starts at normal zoom.
    this.textZoom = { on: false, level: 0 };
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('cw.textZoom') || '{}'); } catch {}
    if (saved.on) {
      window.cw.win.textZoomMode(true).then(() => {
        this.textZoom = { on: true, level: Number(saved.level) || 0 };
        this.applyTextZoom();
      });
    }
    window.cw.win.onTextZoom((step) => {
      if (!this.textZoom.on) return;
      this.textZoom.level = step === 0 ? 0 : Math.max(-3, Math.min(4, this.textZoom.level + step * 0.5));
      this.applyTextZoom(true);
    });

    window.cw.win.onPinned((on) => {
      this.pinBtn.classList.toggle('on', on);
      this.pinBtn.title = on ? 'Unpin from top (Ctrl+Shift+P)' : 'Keep on top (Ctrl+Shift+P)';
      this.pinBtn.setAttribute('aria-label', this.pinBtn.title);
    });

    this.book = false;
    window.cw.win.onBook((on) => { this.book = on; this.bookBtn.classList.toggle('on', on); });

    // Hidden bars: a thin strip at the top edge brings the title bar back over the content
    // while the mouse is on it (also above a browser page, which keeps its own mouse events).
    this.barsHidden = false;
    const hot = h('div', { id: 'bars-hot' });
    document.body.append(hot);
    let hideTimer;
    const peek = (on) => { clearTimeout(hideTimer); document.body.classList.toggle('bars-peek', on); };
    hot.addEventListener('pointerenter', () => peek(true));
    tb.addEventListener('pointerenter', () => clearTimeout(hideTimer));
    tb.addEventListener('pointerleave', () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => peek(false), 650); });
    this.peekBars = peek;
    // Above a MiniBrowser page the main process watches the top edge (the page takes the mouse there).
    window.cw.win.onPeek((on) => { if (this.barsHidden) peek(on); });
    window.cw.win.onToggleBars(() => this.setBarsHidden(!this.barsHidden));
  }

  async setTextZoom(on) {
    if (on === this.textZoom.on) return;
    if (on) this.textZoom = { on: true, level: await window.cw.win.textZoomMode(true) };
    else { await window.cw.win.textZoomMode(false, this.textZoom.level); this.textZoom = { on: false, level: 0 }; }
    this.applyTextZoom();
    this.toast(on ? 'Text zoom on: Ctrl + / - size only the file and chat text' : 'Text zoom off: Ctrl + / - zoom the whole window');
  }

  // stepped: from Ctrl + / -, so Chat shows its pill.
  applyTextZoom(stepped = false) {
    const { on, level } = this.textZoom;
    const factor = on ? 1.2 ** level : 1;
    document.documentElement.style.setProperty('--text-zoom', String(factor));
    this.files.setTextZoom(factor);
    this.chat.setTextZoom(factor, stepped); // the conversation's text follows the file text
    this.textZoomBtn.classList.toggle('on', on);
    localStorage.setItem('cw.textZoom', JSON.stringify({ on, level }));
  }

  // Chat (chat/chat.js): a Claude-like view of the agent's conversation. Work's panels stay as
  // they are, hidden, or open on Chat's right (togglePanel).
  // The Work/Chat button and Ctrl+Shift+L. Chat is the tray window's (`chat`, Start), local only, and a
  // Work Remote window's (`work-r`: Chat for its one shared folder, the one way through Work Remote);
  // a temporary window (`work`, Files' Open folder, Open with) is Work alone, also for those who don't
  // use Claude Code. (A host following a PC in control into Chat calls setChat itself: chat.js follow.)
  // What the Work side of the title bar's switch is called: the Work Remote app's is Work Remote.
  get workName() { return this.info?.remoteOnly ? 'Work Remote' : 'Work'; }

  switchView() {
    if (this.info?.phone) return this.toast('Work is on the PC. The phone has Work Chat.');
    const no = this.chatOn ? null : this.noChat();
    if (no) return this.toast(no);
    this.setChat(!this.chatOn);
  }

  // Why Work Chat can't open in this window, or null.
  noChat() {
    if (this.info?.remoteOnly && this.remote.mode !== 'remote') return 'Work Chat is here only while you are connected to your home PC.';
    if (this.info && !this.info.phone && !this.info.argTray && !this.info.argRemote) return 'Work Chat isn’t available in a temporary Work window. Open it with chat or from Start.';
    return null;
  }

  // The Claude Code manager's Launch in UI: Work Chat, a new conversation with its ticks.
  launchInChat(config) {
    if (!this.chatOn) {
      const no = this.noChat();
      if (no) throw new Error(no);
      this.setChat(true);
    }
    this.chat.startWith(config);
  }

  setChat(on) {
    if (on === this.chatOn) return;
    if (!on) this.chat.keepPlace(); // while it still shows: hidden, its scrollers forget where they were
    this.chatOn = on;
    document.querySelectorAll('.popup-menu').forEach((m) => m.remove()); // a menu belongs to the view it opened in
    document.body.classList.toggle('chat-on', on);
    this.switchLogo.replaceChildren(icon(on ? 'message-circle' : 'code', 18, 1.6));
    this.switchName.textContent = on ? 'Work Chat' : this.workName;
    const tip = on ? 'Back to Work (Ctrl+Shift+L)' : 'Switch to Work Chat (Ctrl+Shift+L)';
    this.switchBtn.title = tip;
    this.switchBtn.setAttribute('aria-label', tip);
    this.switchBtn.setAttribute('aria-pressed', String(on));
    // In Chat, Ctrl+B is its sidebar: Files and the browser have Ctrl+Shift keys there.
    const tipOn = (b, text) => { b.title = text; b.setAttribute('aria-label', text); };
    tipOn(this.toggles.files, on ? 'Toggle files (Ctrl+Shift+F)' : 'Toggle files (Ctrl+B)');
    tipOn(this.toggles.browser, on ? 'Toggle browser (Ctrl+Shift+B)' : 'Toggle browser');
    // The same panels in both views (her ask): Chat opens with Work's, top to bottom in Work's order, and
    // Work comes back with Chat's. Each view keeps its own arrangement: Work's is saved on the way into
    // Chat and comes back on the way out, less what Chat closed, plus what it opened.
    this.setChatMax(null);
    if (on) { this.workLayout = this.api.toJSON(); this.chatPanels = this.workOrder(); this.chatFilesShown = false; this.applyChatLayout(); }
    else { this.restoreWorkLayout(); this.files.chatTree(); } // Work's tree as Work left it
    this.chat.shown(on);
    this.browser.follow(); // the conversation's own browser
    this.updateToggles();
  }

  // Work's open panels as they sit, left to right (then top to bottom).
  workOrder() {
    const at = (p) => p.group?.element?.getBoundingClientRect() || { left: 0, top: 0 };
    return this.api.panels.map((p) => [p.id, at(p)]).sort((a, b) => a[1].left - b[1].left || a[1].top - b[1].top)
      .map(([id]) => id).filter((id) => TITLES[id]);
  }

  // Where every part of the panels is scrolled to: moved to the other view's layout, they'd forget it.
  keepScrolls() {
    const kept = [];
    for (const c of Object.values(this.ctrl)) {
      for (const el of [c.bodyEl, ...c.bodyEl.querySelectorAll('*')]) if (el.scrollTop || el.scrollLeft) kept.push([el, el.scrollTop, el.scrollLeft]);
    }
    return () => {
      const put = () => { for (const [el, top, left] of kept) if (el.isConnected && (el.scrollTop !== top || el.scrollLeft !== left)) { el.scrollTop = top; el.scrollLeft = left; } };
      put(); requestAnimationFrame(put);
    };
  }

  // Chat's right side: its panels one above the other, sharing the height; the newest goes below.
  // With side chats shown, they all sit above them (chat.css).
  // The panels' grid told the dock's size now. Switching views moves the dock (Work's whole width,
  // Chat's right side) and the grid would only hear of it a frame later: panels placed before that
  // took sizes for the other view's width, then were stretched (her report, 2026-12-05: a panel opened
  // in Chat came to Work at two thirds, Files squeezed).
  fitDock() {
    const d = document.getElementById('dock');
    if (d?.clientWidth && d.clientHeight) this.api.layout(d.clientWidth, d.clientHeight, true);
  }

  applyChatLayout() {
    const back = this.keepScrolls();
    this.rebuilding = true;
    try {
      this.fitDock();
      this.api.clear();
      let above = null;
      for (const id of this.chatPanels) {
        this.api.addPanel({ id, component: id, tabComponent: id, title: TITLES[id], renderer: 'always',
          ...(above ? { position: { referencePanel: above, direction: 'below' } } : {}) });
        above = id;
      }
      const h = document.getElementById('dock').clientHeight, n = this.chatPanels.length;
      if (h && n > 1) for (const id of this.chatPanels.slice(0, -1)) this.api.getPanel(id)?.api.setSize({ height: Math.round(h / n) });
      if (this.chatMax && this.api.getPanel(this.chatMax) && n > 1) this.api.getPanel(this.chatMax).api.maximize();
    } finally { this.rebuilding = false; }
    if (this.chatMax && !this.chatPanels.includes(this.chatMax)) this.setChatMax(null);
    back();
    this.chat.setRight(this.chatPanels.length > 0);
    this.updateToggles();
    this.phoneUI?.laidOut();
  }

  // Chat's side chats shown or gone: the panels share the room above them.
  chatAsideShown(on) {
    this.chatAside = on;
    this.updateToggles();
  }

  restoreWorkLayout() {
    const back = this.keepScrolls();
    const want = this.chatPanels;
    this.rebuilding = true;
    try {
      this.fitDock();
      const saved = this.workLayout;
      this.workLayout = null;
      if (saved && Object.keys(saved.panels || {}).length) this.api.fromJSON(saved);
      else this.api.clear();
    } catch { this.api.clear(); }
    try {
      // As Chat left them: closed there, closed here; opened there, opened here (in Work's own places).
      for (const p of [...this.api.panels]) if (!want.includes(p.id)) p.api.close();
      for (const id of want) if (!this.api.getPanel(id)) this.addWorkPanel(id, true);
      // Completely in sync (her ask, 2026-12-06): Chat with no panels leaves Work with none, too. (Work
      // used to add Files here, which the next switch carried back to Chat as an empty Files panel.)
    } finally { this.rebuilding = false; }
    back();
  }

  async setBook(on) {
    this.book = await window.cw.win.book(on);
    this.bookBtn.classList.toggle('on', this.book);
    this.bookBtn.title = this.book ? 'Leave book mode' : 'Book mode (4:3)';
  }

  setBarsHidden(hidden) {
    this.barsHidden = hidden;
    this.peekBars(false);
    document.body.classList.toggle('bars-hidden', hidden);
    window.cw.win.barsHidden(hidden, document.getElementById('titlebar').offsetHeight);
    this.barsBtn.classList.toggle('on', hidden);
    this.barsBtn.title = hidden ? 'Show top bars (Ctrl+Shift+H)' : 'Hide top bars (Ctrl+Shift+H)';
    this.barsBtn.setAttribute('aria-label', this.barsBtn.title);
  }

  // The shared light/dark choice, from the main process: at start, and whenever Work or Mini
  // Browser changes it.
  applyAppearance(look) {
    this.look = look;
    this.setTheme(look.theme === 'dark', true);
  }

  // fromMain: the choice was made elsewhere (MiniBrowser or another Work window).
  setTheme(dark, fromMain = false) {
    document.body.classList.toggle('dark', dark);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.classList.remove('boot-dark');
    document.documentElement.style.background = '';
    localStorage.setItem('cw.theme', dark ? 'dark' : 'light');
    // Shared with MiniBrowser. The main process also opens the next window in this colour.
    if (!fromMain) window.cw.app.setState({ theme: dark ? 'dark' : 'light' });
    this.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon', 17));
    this.themeBtn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    this.themeBtn.setAttribute('aria-label', this.themeBtn.title);
    const css = getComputedStyle(document.documentElement);
    // Light: Work's original editor colours. Dark: the Clean colours.
    this.files.setEditorTheme(dark, dark && Object.fromEntries(['--bg', '--faint', '--muted', '--hover', '--accent', '--line', '--scroll-thumb', '--surface'].map((n) => [n, css.getPropertyValue(n).trim()])));
    this.terminal.setTheme(dark);
  }

  // ---------------- docking ----------------
  buildDock() {
    const el = document.getElementById('dock');
    const self = this;
    this.api = createDockview(el, {
      theme: { ...themeLight, className: 'dockview-theme-light cw-dock' },
      singleTabMode: 'fullwidth',
      disableFloatingGroups: true,
      createComponent: ({ name }) => ({
        element: self.ctrl[name].bodyEl,
        init() {},
      }),
      createTabComponent: ({ name }) => ({
        element: self.ctrl[name].headerEl,
        init() {},
      }),
    });
    // Keep exactly one panel per group: allow splitting, not stacking into tabs.
    this.api.onWillShowOverlay((e) => { if (e.kind === 'tab' || e.kind === 'header_space' || e.position === 'center') e.preventDefault(); });
    this.api.onDidAddPanel(() => this.updateToggles());
    this.chatPanels = []; // Chat's own panels, top first (applyChatLayout)
    this.api.onDidRemovePanel(panel => {
      if (this.chatOn && !this.rebuilding) this.chatPanels = this.chatPanels.filter((n) => n !== panel.id);
      // MiniBrowser tabs stay in Work while the browser panel is closed, and show again
      // with it. Release MiniBrowser (or MiniBrowser's own Work button) gives one back.
      this.updateToggles();
    });
    this.api.onDidLayoutChange(() => this.updateMaxButtons());
    this.api.onDidMaximizedGroupChange?.(() => this.updateMaxButtons());

    // Every window starts with the default layout: nothing from earlier windows is restored.
    this.defaultLayout();
    this.updateToggles();
    // Avoid browser views swallowing pointer events while dragging sashes / panels.
    // A sash resizes on the press; a panel header only once a drag starts, so a click on its
    // tabs or buttons never hides a MiniBrowser page (that was the flash).
    document.addEventListener('pointerdown', (e) => { if (e.target.closest('.dv-sash')) document.body.classList.add('resizing'); }, true);
    document.addEventListener('dragstart', (e) => { if (e.target.closest?.('.dv-tab')) document.body.classList.add('resizing'); }, true);
    document.addEventListener('pointerup', () => document.body.classList.remove('resizing'), true);
    document.addEventListener('dragend', () => document.body.classList.remove('resizing'), true);
  }

  defaultLayout() {
    this.api.clear();
    this.api.addPanel({ id: 'files', component: 'files', tabComponent: 'files', title: 'Files', renderer: 'always' });
  }

  // quiet: no first terminal or tab of its own, and no focus (Chat adds its Claude tab itself).
  addPanel(name, { focusBrowserAddress = true, mirror = false, quiet = false } = {}) {
    const had = !!this.api.getPanel(name);
    if (this.chatOn) {
      if (!this.chatPanels.includes(name)) {
        this.chatPanels = this.info?.phone ? [name] : [...this.chatPanels, name]; // below the others; on the phone, one at a time
        this.applyChatLayout();
      }
    } else this.addWorkPanel(name);
    if (!had) this.fadePanelIn(name);
    if (!mirror && !quiet && name === 'terminal') { this.terminal.ensureOne(); setTimeout(() => this.terminal.focus(), 50); }
    if (!mirror && !quiet && name === 'browser') this.browser.ensureOne(undefined, focusBrowserAddress);
  }

  // keep: the others stay (opened in Chat: both views show the same panels). Otherwise Work makes room
  // for the browser beside a terminal by closing Files, as it always has.
  addWorkPanel(name, keep = false) {
    if (!keep && name === 'terminal' && this.api.getPanel('browser')) this.api.getPanel('files')?.api.close();
    if (!keep && name === 'browser' && this.api.getPanel('terminal')) this.api.getPanel('files')?.api.close();
    const has = (n) => !!this.api.getPanel(n);
    let position;
    if (name === 'files') position = has('browser') ? { referencePanel: 'browser', direction: 'left' } : has('terminal') ? { referencePanel: 'terminal', direction: 'left' } : { direction: 'left' };
    else if (name === 'browser') position = has('terminal') ? { referencePanel: 'terminal', direction: 'left' } : has('files') ? { referencePanel: 'files', direction: 'right' } : { direction: 'left' };
    else position = { direction: 'right' };
    if (!this.api.panels.length) position = undefined;
    const width = document.getElementById('dock').clientWidth || 1350;
    this.api.addPanel({ id: name, component: name, tabComponent: name, title: TITLES[name], renderer: 'always', position,
      initialWidth: Math.round(width * (name === 'terminal' || (name === 'files' && has('browser')) ? 1 / 3 : 2 / 3)) });
  }

  togglePanel(name) {
    if (this.phoneUI) return this.phoneUI.toggle(name);
    // In Chat, the panels open on its right: a button shows its panel there, or closes it if it's showing.
    if (this.chatOn && !this.chat.rightOpen) { this.chat.setRight(true); if (!this.api.getPanel(name)) this.addPanel(name); this.updateToggles(); return; }
    const p = this.api.getPanel(name);
    if (p) this.closePanelFaded(name);
    else this.addPanel(name);
  }

  // Panels just appear and go (her ask, 2026-12-05: fades were too many and too slow; "panels should
  // just appear"). The names stay for their callers.
  fadePanelIn() {}

  closePanelFaded(name) {
    this.closePanel(name);
    this.browser.placeNative?.();
  }

  // Opens a panel and makes sure it shows: beside Chat while Chat is on.
  showPanel(name, opts) {
    if (this.chatOn) this.chat.setRight(true);
    if (!this.api.getPanel(name)) this.addPanel(name, opts);
    this.updateToggles();
  }

  // An agent's work_panel (agent-bridge.cjs): a panel shown or hidden for her, her typing left where it is.
  // 'right': all of them at once, on Chat's right; opened again, those it last closed.
  agentPanel(name, op) {
    if (name === 'right') {
      if (!this.chatOn) throw new Error('Only Work Chat has a right side, and it isn\'t showing: name files, terminal or browser.');
      const open = op === 'open' || (op === 'toggle' && !this.chat.rightOpen);
      if (open !== this.chat.rightOpen) {
        const panels = open ? (this.chatPanels.length ? this.chatPanels : this.rightClosed || ['files']) : this.chatPanels;
        if (!open) this.rightClosed = [...panels];
        for (const id of [...panels]) this.agentPanel(id, open ? 'open' : 'close');
      }
      return { panel: 'right', showing: this.chat.rightOpen, panels: this.chat.rightOpen ? [...this.chatPanels] : [] };
    }
    const showing = () => !!this.api.getPanel(name) && (!this.chatOn || this.chat.rightOpen);
    const open = op === 'open' || (op === 'toggle' && !showing());
    // On a controlled host, the PC in control leads the layout: it's asked to do the same (remote/browser-mirror.js).
    if (this.remote?.mode === 'controlled') (this.remoteAsks ||= []).push({ panel: name, op: open ? 'open' : 'close' });
    if (open) {
      this.showPanel(name, { quiet: true, focusBrowserAddress: false });
      if (name === 'terminal' && !this.terminal.terms.length) this.terminal.add({ focus: false }).catch(() => {});
      if (name === 'browser' && !this.browser.mirroring) this.browser.ensureOne?.(undefined, false); // the host's own when mirroring
    } else this.closePanel(name);
    return { panel: name, showing: showing() };
  }

  // Whether the agent in this terminal waits for her (agent-frame.cjs createTurns): a question on its
  // screen now, and when its last alert asked for something. Null for a terminal not here.
  agentAsking(ptyId) {
    const t = this.terminal.byPty(ptyId);
    return t ? { question: this.chat.askingOn(t), askedAt: t.askedAt || 0 } : null;
  }

  // An agent's work_open_file (agent-bridge.cjs): a file in Files (at its line), a folder in the tree.
  async agentOpen(raw, line) {
    const r = resolvePath(raw, this.files.root || this.workspace, this.info?.home);
    if (!r) throw new Error('No folder to find a relative path in: give the whole path.');
    const [kind] = await window.cw.fs.kinds([r.path]);
    if (!kind) throw new Error('Nothing at ' + r.path);
    this.agentPanel('files', 'open');
    const F = this.files;
    const root = F.root || '';
    const inside = root && (r.path.toLowerCase() === root.toLowerCase() || r.path.toLowerCase().startsWith(root.toLowerCase().replace(/[\\/]$/, '') + F.sep));
    const p = inside ? root + r.path.slice(root.length) : r.path; // the tree's own spelling
    if (kind === 'dir') {
      if (!inside) throw new Error('That folder is outside Work’s folder (' + root + '); Files shows only that one.');
      F.showSidebar?.(true);
      if (F.filter?.value) { F.filter.value = ''; await F.refreshTree(); }
      if (p.length > root.length) { F.expanded.add(p); await F.revealInTree(p); }
      return { opened: p, kind: 'folder' };
    }
    await F.openFile(p, line || r.line || undefined);
    if (inside) F.revealInTree(p);
    return { opened: p, kind: 'file', line: line || r.line || null };
  }

  // An agent's work_terminal (agent-bridge.cjs): Work's terminal panel, used where she sees it. Claude
  // Code's own terminals (Chat's, the manager's) aren't among its tabs.
  async agentTerminal({ op, tab, command, wait, lines }) {
    const T = this.terminal;
    const tabs = () => T.terms.filter((t) => !t.claudeSession);
    const describe = () => tabs().map((t, i) => ({ index: i, title: t.title, active: T.active === t, running: !!t.ptyId && !t.exited }));
    const tail = (t, n) => {
      const b = t.term.buffer.active, out = [];
      for (let i = Math.max(0, b.length - Math.max(n, 1) - 200); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
      while (out.length && !out.at(-1).trim()) out.pop();
      return out.slice(-n).join('\n');
    };
    const pick = () => {
      const list = tabs();
      if (tab != null) { if (!list[tab]) throw new Error(`No tab ${tab}: there are ${list.length}.`); return list[tab]; }
      return list.includes(T.active) ? T.active : list.at(-1) || null;
    };
    const ready = async (t, ms = 15000) => { // its shell up: a pty, its first output, then a quiet moment
      const end = Date.now() + ms;
      while (Date.now() < end && !(t.ptyId && t.lastData && Date.now() - t.lastData > 300)) await new Promise((r) => setTimeout(r, 100));
      if (!t.ptyId) throw new Error('The terminal did not start.');
    };
    const opened = async () => { this.agentPanel('terminal', 'open'); const t = tabs().at(-1) || await T.add({ focus: false }); await ready(t); return t; };
    if (op === 'list') return { tabs: describe() };
    if (op === 'new') {
      const before = T.terms.length;
      this.agentPanel('terminal', 'open'); // a panel opened empty gets its first tab: that one
      const t = T.terms.length > before ? T.terms.at(-1) : await T.add({ focus: false });
      await ready(t);
      return { tab: tabs().indexOf(t), tabs: describe() };
    }
    if (op === 'close') {
      const t = pick();
      if (!t) throw new Error('No terminal tab to close.');
      T.remove(t);
      return { tabs: describe() };
    }
    if (op === 'read') {
      const t = pick();
      if (!t) throw new Error('No terminal tab: run a command or open one with new.');
      return { tab: tabs().indexOf(t), quietFor: Math.round((Date.now() - (t.lastData || 0)) / 100) / 10, output: tail(t, lines) };
    }
    // run
    let t = pick();
    if (!t) t = await opened();
    else { this.agentPanel('terminal', 'open'); await ready(t); }
    if (t.exited) throw new Error('That tab\'s shell has ended: open a new one.');
    if (T.active !== t) T.activate(t, false);
    const sent = Date.now();
    window.cw.pty.write(t.ptyId, command + '\r');
    const end = sent + wait * 1000;
    let quiet = false;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 150));
      if (t.exited) break;
      if ((t.lastData || 0) > sent && Date.now() - t.lastData > 1000) { quiet = true; break; }
    }
    return { tab: tabs().indexOf(t), stillPrinting: !quiet && !t.exited, ended: !!t.exited, output: tail(t, lines) };
  }

  openInBrowser(url) {
    this.showPanel('browser');
    this.browser.newTab(url);
  }

  closePanel(name) {
    const p = this.api.getPanel(name);
    if (!p) return;
    if (p.api.isMaximized()) p.api.exitMaximized();
    if (this.chatMax === name) this.setChatMax(null);
    if (this.chatOn) { this.chatPanels = this.chatPanels.filter((n) => n !== name); return this.applyChatLayout(); }
    p.api.close();
    if ((name === 'browser' || (name === 'terminal' && this.api.getPanel('browser'))) && !this.api.getPanel('files') && !this.chatOn) this.addPanel('files');
    if (this.chatOn && !this.api.panels.length) this.chat.setRight(false); // the last one closed: Chat takes the width back
    this.updateToggles();
  }

  toggleMaximize(name) {
    const p = this.api.getPanel(name); if (!p) return;
    // In Chat, the panel takes the whole window, over the conversation (the right side alone has nowhere to grow).
    if (this.chatOn) {
      const max = this.chatMax !== name;
      if (p.api.isMaximized()) p.api.exitMaximized();
      this.setChatMax(max ? name : null);
      if (max && this.api.panels.length > 1) p.api.maximize();
      return this.updateMaxButtons();
    }
    p.api.isMaximized() ? p.api.exitMaximized() : p.api.maximize();
    this.updateMaxButtons();
  }

  // The panel Chat shows over the whole window (toggleMaximize), or null.
  setChatMax(name) {
    if (!name && this.chatMax) { const p = this.api.getPanel(this.chatMax); if (p?.api.isMaximized()) p.api.exitMaximized(); }
    this.chatMax = name || null;
    document.body.classList.toggle('chat-right-max', !!this.chatMax);
    this.updateMaxButtons();
  }

  updateMaxButtons() {
    if (!this.api) return;
    for (const [name, c] of Object.entries(this.ctrl)) {
      const p = this.api.getPanel(name);
      const maxed = !!p && (this.chatOn ? this.chatMax === name : p.api.isMaximized());
      const btn = c.headerEl.querySelector('button[aria-label="Maximize panel"], button[aria-label="Restore panel"]');
      if (btn) { btn.replaceChildren(icon(maxed ? 'minimize' : 'maximize', 18)); btn.title = btn.ariaLabel = maxed ? 'Restore panel' : 'Maximize panel'; btn.setAttribute('aria-label', btn.title); }
    }
  }

  updateToggles() {
    if (!this.api) return;
    const showing = !this.chatOn || this.chat.rightOpen; // in Chat, only what's open on its right
    for (const n of Object.keys(this.toggles)) this.toggles[n].classList.toggle('on', showing && !!this.api.getPanel(n));
    // Files coming into view on Chat's right: its tree closed if a file is open (files.chatTree).
    const files = this.chatOn && showing && !!this.api.getPanel('files');
    if (files && !this.chatFilesShown) this.files.chatTree(true);
    this.chatFilesShown = files;
  }


  // ---------------- workspace ----------------
  onWorkspaceChanged(p) {
    this.workspace = p;
    this.chat.rememberFolder(p);
    this.chat.loadProfile(); // the general settings of the .dreaming over it, if one is
    if (this.remote.overlay && this.remote.mode === 'local') this.remote.open('home');
    this.browser.refreshServers();
  }

  installShortcuts() {
    // Ctrl + / Ctrl - / Ctrl 0 zoom the window, or with text zoom on only the file and chat text (the main
    // process decides); the same in Work and Chat. Capture phase, so the editor and terminal don't swallow them.
    window.addEventListener('keydown', (e) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const step = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[e.code];
      if (step === undefined) return;
      e.preventDefault(); e.stopPropagation();
      window.cw.win.zoom(step);
    }, true);
    // Ctrl+Shift+H: hide or show the top bars. Ctrl+Shift+P: keep the window on top. Ctrl+Shift+L: Work or Chat.
    window.addEventListener('keydown', (e) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || !['KeyH', 'KeyP', 'KeyL'].includes(e.code)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.code === 'KeyH') this.setBarsHidden(!this.barsHidden);
      else if (e.code === 'KeyL') this.switchView();
      else window.cw.win.pin();
    }, true);
    // Ctrl+Tab: next tab in the panel that has focus (files by default); after the last, the first.
    // Ctrl+Shift+Tab goes the other way.
    window.addEventListener('keydown', (e) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.key !== 'Tab') return;
      e.preventDefault(); e.stopPropagation();
      const a = document.activeElement;
      const panels = [this.files, this.terminal, this.browser];
      const p = panels.find((x) => x.headerEl?.parentElement?.contains(a)) || this.files;
      const list = p === this.terminal ? p.terms : p.tabs;
      if (!list.length) return;
      const i = list.indexOf(p.active);
      const n = list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length];
      p.activate(n);
      if (p === this.terminal) p.focus?.();
    }, true);
    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); this.files.save(); }
      else if (mod && e.key === '`') { e.preventDefault(); this.togglePanel('terminal'); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b' && !this.chatOn) { e.preventDefault(); this.togglePanel('files'); } // in Chat: its sidebar (chat.js)
      else if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); this.files.pickFolder(); }
      else if (mod && e.key.toLowerCase() === 'p' && this.api.getPanel('files')) { e.preventDefault(); this.files.showSidebar(true); this.files.filter.focus(); this.files.filter.select(); }
    }, true);
  }

  // ---------------- small UI helpers ----------------
  toast(msg) {
    const t = h('div.toast', { text: msg });
    document.body.append(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 1800);
  }

  // A dialog in Work's colours: { title, text, detail, buttons }. Resolves to the chosen button's
  // index, or null (Escape, or a click beside it). Above a MiniBrowser page it shows like a prompt.
  choose({ title, text, detail, buttons }) {
    return new Promise((resolve) => {
      const done = (v) => { leave(overlay); document.removeEventListener('keydown', key, true); resolve(v); };
      const row = buttons.map((label, i) => h('button.btn' + (i === buttons.length - 1 ? '.primary' : ''), { type: 'button', onclick: () => done(i) }, label));
      const overlay = h('div.prompt-overlay', null, h('div.prompt-box.choose-box', { role: 'dialog', 'aria-label': title }, h('div.prompt-title', { text: title }),
        text ? h('div.choose-text', { text }) : null, detail ? h('pre.choose-detail', { text: detail }) : null, h('div.prompt-actions', null, ...row)));
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', key, true);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
      document.body.append(overlay);
      row[row.length - 1]?.focus();
    });
  }

  // selectEnd: select the value up to there, e.g. a file name without its extension.
  prompt(title, value = '', selectEnd = null) {
    return new Promise((resolve) => {
      const input = h('input.prompt-input', { value, spellcheck: 'false' });
      const done = (v) => { leave(overlay); resolve(v); };
      const overlay = h('div.prompt-overlay', null, h('div.prompt-box', null, h('div.prompt-title', { text: title }), input,
        h('div.prompt-actions', null, h('button.btn', { onclick: () => done(null) }, 'Cancel'), h('button.btn.primary', { onclick: () => done(input.value.trim()) }, 'OK'))));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value.trim()); if (e.key === 'Escape') done(null); });
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
      document.body.append(overlay);
      input.focus();
      if (selectEnd != null) input.setSelectionRange(0, selectEnd);
    });
  }
}

(async () => {
  const info = await window.cw.app.info();
  const app = (window.__app = new App(info));
  if (info.remoteOnly) document.title = 'Work Remote';
  window.cw.app.onToast((msg) => app.toast(msg));
  window.cw.app.onTheme((look) => app.applyAppearance(look));
  if (info.phone) return startPhone(app, info);
  window.cw.app.onRemote(() => { app.info.argRemote = true; app.remote.open(); }); // a Work Remote window now: Chat too
  // Chat in another window chose this folder: show Chat here, on the conversation it opened (chat.js openFrom).
  window.cw.app.onChat((open) => {
    app.setChat(true);
    // `chat` run in a folder while this one, the tray window's, has none yet: it takes that folder.
    if (typeof open?.root === 'string' && !app.workspace) { app.files.openRoot(open.root).catch(() => app.toast('Could not open ' + open.root)); return; }
    // Work shows this window once it's drawn (main.cjs whenChatDrawn): no flash of what it showed before.
    Promise.resolve(app.chat.openFrom(open)).catch(() => {}).finally(() => window.cw.app.chatShown?.());
  });
  // A file opened from Explorer (Open with Work) inside this window's folder: shown in Files.
  window.cw.app.onOpenFile?.((file) => {
    if (typeof file !== 'string') return;
    app.showPanel('files');
    Promise.resolve(app.files.openFile(file)).catch(() => app.toast('Could not open ' + file));
  });
  // `chat`, or a start with no folder: Chat with nothing open (Work shows Files when she goes there).
  if (info.argChat) { app.api.clear(); app.setChat(true); }
  const moved = await window.cw.miniBrowser.native('current');
  for (const tab of moved || []) app.browser.showMovedTab({ ...tab, browserOnly: true });
  const ws = info.argWorkspace;
  const treeReady = ws && app.files.openRoot(ws);
  if (app.api.getPanel('terminal')) app.terminal.ensureOne();
  if (app.api.getPanel('browser')) app.browser.ensureOne(info.argUrl);
  await treeReady;
  if (info.argChatOpen) { // opened from Chat in another window (chat.js openInWindow); shown once drawn
    await Promise.resolve(app.chat.openFrom(info.argChatOpen)).catch(() => {});
    window.cw.app.chatShown?.();
  }
  if (info.argOpen && ws) {
    const sep = ws.includes('\\') ? '\\' : '/';
    await app.files.openFile(ws + sep + info.argOpen.replace(/[\\/]/g, sep));
  }
  app.updateMaxButtons();
  if (info.argRemote) {
    const opened = app.remote.open();
    if (info.argShare) opened.then(() => window.cw.remote.shareAtSignIn()).catch(console.error); // main shares it (remote-workspace.cjs)
  }
})();
