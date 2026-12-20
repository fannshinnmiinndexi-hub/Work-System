import { createBrowserMirror } from './browser-mirror.js';

/** The Work renderer mirrors data and panel state; the host alone talks to files, PTYs and pages. */
export function createWorkspaceMirror(app) {
  const bridge = window.cw.remote;
  let local = null, last = null, ready = Promise.resolve(), inflight = Promise.resolve();
  let joining = 0; // snapshots waiting for what came before them (onSnapshot)
  let applying = false;
  const pick = (record, keys) => Object.fromEntries(keys.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
  const tabKeys = ['path', 'name', 'dirty', 'kept', 'mode', 'binary', 'large', 'image', 'media', 'diskVersion'];
  const pageKeys = ['id', 'url', 'title', 'loading', 'canBack', 'canForward', 'native'];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // The host's screens in a snapshot's output: the size each was drawn at (remote-workspace.cjs snapshot).
  const sizesOf = delta => new Map((Array.isArray(delta.drawn) ? delta.drawn : []).filter(Array.isArray).map(([id, cols, rows]) => [id, [cols, rows]]));
  const files = app.files;
  const terminal = app.terminal;
  const browser = app.browser;
  const mirror = browser.mirror = createBrowserMirror(app);

  function snapshot() {
    return {
      workspace: app.workspace,
      panels: app.api.panels.map(p => p.id),
      selected: app.api.activePanel?.id,
      fileOrder: files.tabs.map(t => t.path),
      files: files.tabs.map(t => ({ ...pick(t, tabKeys), text: t.model?.getValue() ?? t.text })),
      fileActive: files.active?.path ?? null,
      terms: terminal.terms.filter(t => t.ptyId).map(t => pick(t, ['ptyId', 'title', 'exited', 'claudeSession'])),
      termActive: terminal.active?.ptyId ?? null,
      pages: browser.tabs.filter(t => t.id).map(t => pick(t, pageKeys)),
      pageActive: browser.active?.id ?? null,
      chats: app.chat?.remoteChats() ?? [], // Chat's running conversations (chat.js adoptChats)
      chat: app.chat?.viewState() ?? null, // what Chat shows, for the host to follow (chat.js follow)
      chatLook: app.chat?.lookState() ?? null, // and what changes seldom: settings, picture, pins, read marks (chat.js followLook)
    };
  }

  function updateFiles(delta) {
    const existing = new Map(files.tabs.map(tab => [tab.path, tab]));
    if (Array.isArray(delta.fileOrder)) {
      for (const t of files.tabs) if (!delta.fileOrder.includes(t.path)) { t.model?.dispose(); existing.delete(t.path); }
    }
    let changedView = false;
    for (const data of delta.files || []) {
      if (typeof data.path !== 'string') continue;
      let tab = existing.get(data.path);
      if (!tab) {
        tab = pick(data, tabKeys);
        tab.text = data.text;
        existing.set(tab.path, tab);
      } else {
        if (tab === files.active && (tab.mode !== data.mode || (tab.mode === 'preview' && tab.text !== data.text))) changedView = true;
        if (typeof data.text === 'string' && (tab.model?.getValue() ?? tab.text) !== data.text) files.setCleanText(tab, data.text);
        Object.assign(tab, pick(data, tabKeys));
      }
      if (tab.dirty && tab.model) tab.saved = -1;
    }
    if (Array.isArray(delta.fileOrder)) files.tabs = delta.fileOrder.map(path => existing.get(path)).filter(Boolean);
    if (Object.hasOwn(delta, 'fileActive') || changedView) files.activate(existing.get(delta.fileActive ?? (changedView ? files.active?.path : null)) ?? null);
    else if (delta.files || delta.fileOrder) files.renderTabs();
  }

  async function updateTerminal(delta) {
    if (Array.isArray(delta.terms)) {
      const output = new Map(delta.output || []), drawn = sizesOf(delta);
      for (const tab of [...terminal.terms]) if (!delta.terms.some(t => t.ptyId === tab.ptyId)) terminal.remove(tab, false);
      for (const data of delta.terms) {
        let tab = terminal.terms.find(t => t.ptyId === data.ptyId);
        // At this window's size once drawn, unless it watches the host (which keeps its own sizes).
        if (!tab) tab = await terminal.add({ mirror: pick(data, ['ptyId', 'title', 'exited', 'claudeSession']), output: output.get(data.ptyId), size: drawn.get(data.ptyId), refit: !app.remote.viewing });
        else Object.assign(tab, pick(data, ['title', 'exited', 'claudeSession']));
      }
      terminal.terms.sort((a, b) => delta.terms.findIndex(t => t.ptyId === a.ptyId) - delta.terms.findIndex(t => t.ptyId === b.ptyId));
      terminal.renderTabs();
    }
    if (delta.termActive) {
      const tab = terminal.terms.find(t => t.ptyId === delta.termActive);
      if (tab && terminal.active !== tab) terminal.activate(tab, false);
    }
  }

  // The browser panel isn't mirrored: on the PC in control it is that PC's own, and pages load
  // there (the host's dev servers and local files through Work Remote). This puts back this
  // window's own tabs after a session; their pages stayed open, set aside.
  // They were the tabs of the browser shown then (a session's own, browser.js); the others stayed as they were.
  // Until they are back, the panel stays on that browser, whatever conversation Chat goes to (browser.js `aside`).
  function restorePages(delta) {
    if (browser.aside !== null) { browser.set = browser.ownSet(browser.aside); browser.aside = null; }
    if (Array.isArray(delta.pages)) {
      browser.tabs = [];
      for (const data of delta.pages) {
        const t = browser.makeTab(data.url);
        Object.assign(t, pick(data, pageKeys));
        t.blank.style.display = t.url === 'about:blank' ? '' : 'none';
      }
    }
    if (delta.pages || Object.hasOwn(delta, 'pageActive')) {
      const id = Object.hasOwn(delta, 'pageActive') ? delta.pageActive : browser.active?.id;
      browser.active = browser.tabs.find(t => t.id === id) ?? null;
      for (const t of browser.tabs) t.host.classList.toggle('hidden', t !== browser.active);
      browser.renderTabs();
      browser.syncNav();
      browser.placeNative();
      browser.tellMain();
    }
    browser.follow();
  }

  // At the start of a session: the browser panel shows the host's pages (browser-mirror.js).
  function openHostPages(view) {
    mirror.start(view);
    if (app.api.getPanel('browser') && !(Array.isArray(view.pages) && view.pages.length)) browser.ensureOne(undefined, false);
  }

  // On the host: tab actions from the PC in control, run by this window's browser panel, so both
  // show the same tabs; and the tabs as they are (electron/remote-browser.cjs).
  // asks: panels Claude opened or closed here, for the PC in control to do too (main.js agentPanel).
  // MiniBrowser's tabs moved into this panel stay out of it (MiniBrowser isn't used through Work Remote).
  function browserPages() {
    const own = browser.active && !browser.active.native ? browser.active.id ?? null : null;
    return { pages: browser.tabs.filter(t => t.id && !t.native).map(t => pick(t, pageKeys)), active: own,
      asks: (app.remoteAsks || []).splice(0) };
  }
  // The phone's own conversation, whatever this window shows: its browser's tabs (phone-link.cjs). One
  // without a browser has no tabs yet; a new tab there makes it.
  function browserPagesOf(key) {
    const set = browser.sets.get(key);
    return { pages: (set?.tabs || []).filter(t => t.id && !t.native).map(t => pick(t, pageKeys)), active: set?.active && !set.active.native ? set.active.id ?? null : null,
      asks: (app.remoteAsks || []).splice(0) };
  }
  async function browserOf(key, op, ...args) {
    const set = browser.setFor(key);
    if (op === 'new') await browser.newTab(typeof args[0] === 'string' ? args[0] : 'about:blank', false, set)?.created;
    else if (op === 'navigate' && typeof args[1] === 'string') {
      const t = set.tabs.find(x => x.id === args[0]);
      if (t && !t.native) { browser.activate(t); t.url = args[1]; t.blank.style.display = args[1] === 'about:blank' ? '' : 'none'; browser.command(t, 'navigate', args[1]); }
    } else if (set.tabs.some(x => x.id === args[0])) await browserDo(op, ...args);
    return browserPagesOf(key);
  }
  async function browserDo(op, id, value, after) {
    const t = browser.allTabs().find(x => x.id === id);
    if (op === 'new') {
      if (!app.api.getPanel('browser') && !app.chatOn) app.addPanel('browser');
      await browser.newTab(typeof id === 'string' ? id : 'about:blank', false)?.created;
    } else if (op === 'navigate' && t && typeof value === 'string') {
      if (browser.active !== t) browser.activate(t);
      browser.navigate(value);
    } else if (op === 'activate' && t) browser.activate(t);
    else if (op === 'close' && t) await browser.closeTab(t, false);
    else if (op === 'command' && t && ['back', 'forward', 'reload', 'stop'].includes(value)) browser.command(t, value);
    else if (op === 'move' && t) { const target = browser.tabs.find(x => x.id === value); if (target) browser.moveTab(t, target, !!after); }
    return browserPages();
  }

  // Sets this window's own pages aside for a session (they stay open, hidden), or lets go of the
  // session's tabs at its end (the main process closes their pages).
  function clearPages(close) {
    mirror.stop();
    if (!close) browser.aside = browser.set.key;
    for (const t of browser.tabs) {
      if (t.mirror) { t.host.remove(); continue; }
      if (t.id && !t.native) {
        if (!close) window.cw.browser.place(t.id, null, false);
      } else if (t.native && !close) window.cw.miniBrowser.placeNative(t.id, null, false);
      t.host.remove();
    }
    browser.tabs = [];
    browser.active = null;
  }

  // restoring: this window's own state after a session (its pages are still open).
  async function apply(delta, client, restoring = false) {
    if (!delta || typeof delta !== 'object') throw new Error('Invalid Work view update.');
    applying = true;
    try {
      if (client && Object.hasOwn(delta, 'workspace') && delta.workspace !== app.workspace) {
        app.workspace = delta.workspace;
        files.root = delta.workspace;
        files.sep = delta.workspace?.includes('\\') ? '\\' : '/';
        files.expanded = new Set(delta.workspace ? [delta.workspace] : []);
        files.selected = null;
        files.selection.clear();
        files.allFiles = null;
        files.renderEmpty();
        files.refreshTree().catch(error => app.toast(error.message));
      }
      // The host follows the PC in control between Work and Chat, and in Chat (its panels too: Chat's
      // own layout, which Work's panel list doesn't describe).
      if (!client && delta.chatLook && typeof delta.chatLook === 'object') app.chat?.followLook(delta.chatLook);
      if (!client && delta.chat && typeof delta.chat === 'object') await app.chat?.follow(delta.chat);
      if (Array.isArray(delta.panels) && !(!client && app.chatOn)) {
        for (const p of [...app.api.panels]) if (!delta.panels.includes(p.id)) p.api.close();
        for (const panel of delta.panels) if (Object.hasOwn(app.ctrl, panel) && !app.api.getPanel(panel)) app.addPanel(panel, { mirror: true });
      }
      if (typeof delta.selected === 'string') app.api.getPanel(delta.selected)?.api.setActive();
      updateFiles(delta);
      await updateTerminal(delta);
      // Chat: on the PC in control the host's conversations take the place of its own; on the host,
      // those started from afar join its own. A host without Chat through Remote sends none: this
      // PC's own still step aside (their terminal IDs would reach the host's).
      if (client && !restoring) await app.chat?.enterRemote(Array.isArray(delta.chats) ? delta.chats : [], delta.output, sizesOf(delta));
      else if (!client && Array.isArray(delta.chats)) await app.chat?.adoptChats(delta.chats, delta.output, true);
      if (restoring) restorePages(delta);
      else if (client) openHostPages(delta);
    } finally { applying = false; }
  }

  // What changed of this window since old (a snapshot), for the other side.
  function changes(now, old) {
    const delta = {};
    for (const k of ['panels', 'selected', 'fileOrder', 'fileActive', 'terms', 'termActive', 'chats', 'chat', 'chatLook']) {
      if (!same(now[k], old?.[k])) delta[k] = now[k];
    }
    const previous = new Map((old?.files || []).map(t => [t.path, t]));
    const files = now.files.filter(t => !same(t, previous.get(t.path)));
    if (files.length) delta.files = files;
    return delta;
  }

  function flush() {
    // Watching the host (it has control): this window follows it instead (followHost).
    if (!local || applying || app.remote.mode !== 'remote' || app.remote.viewing) return inflight;
    const now = snapshot();
    const delta = changes(now, last);
    last = now;
    if (!Object.keys(delta).length) return inflight;
    const call = bridge.view(delta);
    call.catch(error => {
      if (app.remote.mode === 'remote') {
        app.toast(error.message);
        bridge.disconnect().catch(() => {});
      }
    });
    inflight = call;
    return call;
  }

  // ending: the session's views go (its pages close); else this window's own are set aside.
  function clearRemoteViews(ending) {
    for (const t of [...terminal.terms]) terminal.remove(t, false);
    clearPages(ending);
  }

  bridge.onSnapshot(view => {
    // After whatever came before: a session still closing (leave) puts this window's own state back
    // first, so that's what is set aside now, and Chat's own conversations step aside again.
    joining++;
    ready = ready.catch(() => {}).then(() => {
      // A snapshot after another (a fresh reconnect): the earlier session's pages close.
      const setAside = !local;
      local ??= snapshot();
      joining--;
      clearRemoteViews(!setAside);
      return apply(view, true);
    }).then(() => { last = { ...snapshot(), chat: null, chatLook: null }; }); // what Chat shows goes to the host at once (it follows)
    ready.catch(error => { app.toast(error.message); bridge.disconnect().catch(() => {}); });
  });

  function leave() {
    // A session that ends before its snapshot is applied: it leaves after that.
    if (!local && joining) { ready = ready.catch(() => {}).then(() => leave()); return; }
    if (!local) return;
    const previous = local;
    local = null;
    last = null;
    inflight = Promise.resolve();
    // Never carry host drafts or terminal input into the local window.
    // The session's pages are closed by the main process as the session ends.
    ready = ready.catch(() => {}).then(async () => {
      clearRemoteViews(true);
      await app.chat?.leaveRemote();
      return apply(previous, true, true);
    }).catch(error => app.toast(error.message));
  }

  // ---- control handed over within a session (3.1.2) ----
  // On the host while it has control: its window as it changes, for the PC that handed control over
  // to watch (remote-workspace.cjs hostView), all of it the first time; in order, one after another.
  let hostLast = null, hostSending = Promise.resolve();
  function hostFlush() {
    if (app.remote?.mode !== 'viewed') { hostLast = null; return; }
    if (applying) return;
    const now = snapshot();
    const delta = changes(now, hostLast);
    hostLast = now;
    if (Object.keys(delta).length) hostSending = hostSending.then(() => bridge.hostView(delta)).catch(() => {});
  }
  // The terminals at this window's own sizes, Claude Code drawing at them: on the host as it takes
  // control, on the PC in control as it takes it back (and all of its view goes to the host again).
  function ownSizes() {
    for (const t of [...terminal.terms, ...terminal.background]) {
      if (!t.ptyId || t.exited) continue;
      terminal.fitNow(t);
      window.cw.pty.resize(t.ptyId, t.term.cols, t.term.rows);
    }
  }
  function taken(byHost) {
    if (byHost) { hostLast = null; ownSizes(); return; }
    last = null;
    ready = ready.catch(() => {}).then(() => ownSizes());
  }
  // On the PC watching the host: the host's window as it changes, shown here, read-only.
  async function followHost(delta) {
    if (!local || app.remote.mode !== 'remote' || !app.remote.viewing || !delta || typeof delta !== 'object') return;
    applying = true;
    try {
      if (delta.chatLook && typeof delta.chatLook === 'object') app.chat?.followLook(delta.chatLook);
      if (delta.chat && typeof delta.chat === 'object') await app.chat?.follow(delta.chat);
      if (Array.isArray(delta.panels) && !app.chatOn) {
        for (const p of [...app.api.panels]) if (!delta.panels.includes(p.id)) p.api.close();
        for (const panel of delta.panels) if (Object.hasOwn(app.ctrl, panel) && !app.api.getPanel(panel)) app.addPanel(panel, { mirror: true });
      }
      if (typeof delta.selected === 'string') app.api.getPanel(delta.selected)?.api.setActive();
      updateFiles(delta);
      await updateTerminal(delta);
      if (Array.isArray(delta.chats)) await app.chat?.adoptChats(delta.chats, delta.output, false, sizesOf(delta));
      // Its terminals at the host's sizes, as Claude Code draws them there.
      for (const [id, cols, rows] of Array.isArray(delta.sizes) ? delta.sizes : []) {
        const t = terminal.byPty(id);
        if (t && [cols, rows].every(n => Number.isInteger(n) && n > 1) && (t.term.cols !== cols || t.term.rows !== rows)) t.term.resize(cols, rows);
      }
    } finally { applying = false; }
  }
  bridge.onHostView(delta => { ready = ready.catch(() => {}).then(() => followHost(delta)).catch(error => app.toast(error.message)); });

  setInterval(() => { if (local) flush(); hostFlush(); }, 110);
  return {
    snapshot, apply, flush, leave, ready: () => ready, browserPages, browser: browserDo, browserPagesOf, browserOf, taken,
    // On the host: a conversation the PC in control just started (remote-workspace.cjs), taken in at once.
    adoptChat: chat => app.chat?.adoptChats([chat], []),
    // Its terminals as they show here, for the PC in control to draw (terminal.js screens).
    screens: ids => terminal.screens(ids),
    saved(path, text, revision) {
      const t = files.tabs.find(t => t.path === path);
      if (!t) return;
      t.diskVersion = revision;
      if ((t.model?.getValue() ?? t.text) === text) {
        t.dirty = false;
        if (t.model) t.saved = t.model.getAlternativeVersionId();
        files.renderTabs();
      }
    },
  };
}
