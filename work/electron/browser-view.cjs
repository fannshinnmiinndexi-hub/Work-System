// Work's native pages stay live even while their panel is closed.
const { WebContentsView } = require('electron');
const { withSurface, captureSurface, releaseSurface } = require('./browser-surface.cjs');

const INITIAL_VIEWPORT = { x: 0, y: 0, width: 960, height: 640 };
const browserViewport = record => record.browserViewport || INITIAL_VIEWPORT;

function placeView(view, win, rect) {
  releaseSurface(view);
  let [width, height] = win.getContentSize();
  // Windows reports a 0×0 client area when iconic. Keep the page's viewport
  // usable for background browser tools instead of hiding or collapsing it.
  if (!width || !height) ({ width, height } = win.getNormalBounds());
  const zoom = win.webContents.getZoomFactor();
  const valid = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
  const x = valid ? Math.max(0, Math.min(width, Math.round(rect.x * zoom))) : 0;
  const y = valid ? Math.max(0, Math.min(height, Math.round(rect.y * zoom))) : 0;
  const w = valid ? Math.max(0, Math.min(width - x, Math.round(rect.width * zoom))) : 0;
  // With peeking bars, keep the page height and let the window clip it.
  const h = valid ? Math.max(0, Math.min(height, Math.round(rect.height * zoom))) : 0;
  if (w && h) view.setBounds({ x, y, width: w, height: h });
  view.setVisible(!!(w && h));
  return !!(w && h);
}

function createPage(record, { session, onKey, onTheme, send }) {
  const view = new WebContentsView({ webPreferences: {
    session, sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
    disableHtmlFullscreenWindowResize: true,
  } });
  const { webContents: content } = view;
  const id = content.id;
  const state = () => ({
    id, url: content.getURL() || 'about:blank', title: content.getTitle(), loading: content.isLoading(),
    canBack: content.navigationHistory.canGoBack(), canForward: content.navigationHistory.canGoForward(), favicon,
  });
  let favicon = null, failed = false;
  const update = () => send('browser:view-state', { ...state(), ...(failed ? { title: 'Failed to load' } : {}) });
  const page = {
    content,
    mode: 'page',
    navigationId: 0,
    visible: false,
    withSurface: run => withSurface(view, record.win, run),
    capture: () => captureSurface(view, record.win),
    place(rect, selected) {
      if (content.isDestroyed() || record.win.isDestroyed()) return;
      page.visible = placeView(view, record.win, rect);
      if (page.visible) record.browserViewport = view.getBounds();
      else if (selected) view.setBounds(browserViewport(record));
    },
    close() {
      releaseSurface(view);
      record.browserPages.delete(id);
      if (!record.win.isDestroyed()) record.win.contentView.removeChildView(view);
      if (!content.isDestroyed()) content.close();
    },
    command(action, value) {
      if (content.isDestroyed()) return;
      const h = content.navigationHistory;
      if (action === 'back' && h.canGoBack()) h.goBack();
      else if (action === 'forward' && h.canGoForward()) h.goForward();
      else if (action === 'reload') content.reload();
      else if (action === 'stop') content.stop();
      else if (action === 'navigate') {
        const url = new URL(value);
        // work-remote-file: the host's local pages, on the PC in control (remote-preview.cjs).
        if (!['http:', 'https:', 'about:', 'data:', 'file:', 'work-remote-file:'].includes(url.protocol)) throw new Error('Unsupported browser address.');
        content.loadURL(url.href).catch(() => {});
      }
    },
  };
  view.setBounds(browserViewport(record));
  view.setVisible(false);
  record.win.contentView.addChildView(view);
  record.browserPages.set(id, page);
  content.setZoomLevel(record.win.webContents.getZoomLevel());
  content.on('before-input-event', (event, input) => { if (!event.defaultPrevented) onKey(content, event, input, record.win.webContents); });
  content.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) page.navigationId++;
  });
  content.on('did-navigate', () => { onTheme(content); update(); });
  content.on('did-start-loading', () => { failed = false; update(); });
  content.on('did-fail-load', (_event, code, _name, _url, main) => { if (main && code !== -3) { failed = true; update(); } });
  for (const event of ['did-navigate-in-page', 'did-stop-loading', 'page-title-updated']) content.on(event, update);
  content.on('page-favicon-updated', (_event, urls) => { favicon = urls[0] || null; update(); });
  content.setWindowOpenHandler(({ url }) => {
    // Only the host's unprivileged browsing session opens the new page.
    send('browser:open-tab', url);
    return { action: 'deny' };
  });
  return page;
}

module.exports = { createPage, placeView, browserViewport };
