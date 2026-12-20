const { placeView, browserViewport } = require('./browser-view.cjs');
const { withSurface, captureSurface, releaseSurface } = require('./browser-surface.cjs');

// The tab's MiniBrowser controller still owns its session, permissions, and
// lifetime. Work only hosts its native view while it is moved.
// The two browsers stay in step: the tab selected in Work is selected in MiniBrowser
// (its shortcuts, full screen and menus follow the selected tab), and selecting the
// tab in MiniBrowser selects it in Work (`selected`).
// `work.devTools` opens Work's developer tools for the page.
function moveTab(tab, target, { record, publish, returned, opened, selected }, work = {}) {
  const source = tab.owner;
  const { view, content } = tab;
  const original = view.getBounds();
  let attached = false, released = false;
  const events = ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated'];
  const state = () => ({
    id: content.id,
    url: content.getURL(), title: content.getTitle(), loading: content.isLoading(),
    canBack: content.navigationHistory.canGoBack(), canForward: content.navigationHistory.canGoForward(),
  });
  const update = () => { if (!released && !content.isDestroyed()) publish(state()); };
  function release(focus = false) {
    if (released) return;
    released = true;
    releaseSurface(view);
    delete tab.workDock;
    for (const event of events) content.removeListener(event, update);
    content.removeListener('destroyed', release);
    try {
      if (attached && !target.isDestroyed()) target.contentView.removeChildView(view);
      if (!content.isDestroyed() && !source.window.isDestroyed() && source.items.includes(tab)) {
        source.window.contentView.addChildView(view);
        view.setBounds(original);
        view.setVisible(source.active === tab && tab.mode === 'page');
        source.changed();
        if (focus) {
          source.select(tab.id);
          if (source.window.isMinimized()) source.window.restore();
          source.window.show();
          source.window.focus();
          content.focus();
        }
      }
    } finally { returned(); }
  }
  const moved = {
    content, visible: false, selected: false, state, release,
    withSurface: run => withSurface(view, target, run),
    capture: () => captureSurface(view, target),
    place(rect, selected) {
      if (released || content.isDestroyed() || target.isDestroyed()) return;
      moved.visible = placeView(view, target, rect);
      if (moved.visible) record.browserViewport = view.getBounds();
      else if (selected === true) view.setBounds(browserViewport(record));
      const chosen = selected === true && !moved.selected;
      moved.selected = selected === true;
      if (chosen && source.active !== tab && source.items.includes(tab) && !source.closed) source.select(tab.id, { focus: false });
    },
    // A picture of the page, shown in its place while a Work menu covers it.
    async snapshot() {
      if (released || content.isDestroyed() || !moved.visible) return null;
      const image = await content.capturePage();
      return image.isEmpty() ? null : 'data:image/jpeg;base64,' + image.toJPEG(90).toString('base64');
    },
    // Closing the tab in Work closes it in MiniBrowser too.
    close() {
      if (released || content.isDestroyed() || !source.items.includes(tab)) return release();
      return source.close(tab.id, { focus: false });
    },
    command(action, value) {
      if (released || content.isDestroyed()) return;
      content.workUserAt = Date.now(); // her own use of it: an agent there waits (user-pause.cjs)
      const history = content.navigationHistory;
      if (action === 'back' && history.canGoBack()) history.goBack();
      if (action === 'forward' && history.canGoForward()) history.goForward();
      if (action === 'reload') content.reload();
      if (action === 'stop') content.stop();
      if (action === 'navigate') {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS address.');
        source.load(url.href, tab);
      }
    },
  };
  // `opened`: MiniBrowser made a new tab from a link on this page. `selected`: MiniBrowser
  // selected this tab. `window`: where the page is shown, for its menus and pop-ups.
  // `devTools(page)`: F12 on the page (or a pop-up of it), in Work's tools window.
  tab.workDock = { window: target, appDetails: work.appDetails, disconnect: () => release(), recover: () => release(true),
    devTools: (page = content) => { if (!released && !page.isDestroyed()) work.devTools?.(page); },
    opened: created => { if (!released) opened(created); },
    selected: () => { if (!released && !moved.selected) selected(); } };
  try {
    view.setVisible(false);
    source.window.contentView.removeChildView(view);
    target.contentView.addChildView(view);
    view.setBounds(browserViewport(record));
    attached = true;
    for (const event of events) content.on(event, update);
    content.once('destroyed', release);
    source.changed();
    return moved;
  } catch (error) {
    release();
    throw error;
  }
}

module.exports = { moveTab };
