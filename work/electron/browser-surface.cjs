'use strict';

const { BaseWindow } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');

const FRAME_WORLD = 1002;
const SURFACE_TIMEOUT = 5000;
const borrowed = new WeakMap();

function releaseSurface(view) {
  borrowed.get(view)?.cancel();
}

// A hidden native view can have a running DOM but no compositor surface. Host
// that same view briefly in a fully transparent, click-through window so it can
// paint. The Work window itself keeps its visibility, focus and taskbar state.
async function withSurface(view, win, run, { force = false, timeoutMessage = 'The browser page did not respond in time.' } = {}) {
  const target = view.webContents;
  if (!target || target.isDestroyed() || win.isDestroyed()) throw new Error('The browser tab closed.');
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(new Error(timeoutMessage)), SURFACE_TIMEOUT);
  const interrupted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  let restore = () => {};
  try {
    return await Promise.race([interrupted, (async () => {
      if (force || !view.getVisible() || win.isMinimized() || !win.isVisible()) {
        restore = borrow(view, win, controller);
        await target.executeJavaScriptInIsolatedWorld(FRAME_WORLD, [{
          code: 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))',
        }]);
        signal.throwIfAborted();
      }
      return run(signal);
    })()]);
  } finally {
    clearTimeout(timer);
    restore();
  }
}

function borrow(view, win, controller) {
  const index = win.contentView.children.indexOf(view);
  if (index < 0) throw new Error('The browser tab has moved.');
  const bounds = view.getBounds();
  const visible = view.getVisible();
  const { width, height } = bounds;
  if (!width || !height) throw new Error('The browser page has no usable viewport.');
  const { x, y } = win.isMinimized() ? win.getNormalBounds() : win.getContentBounds();
  const host = new BaseWindow({ x, y, width, height, show: false, frame: false,
    transparent: true, opacity: 0, focusable: false, skipTaskbar: true });
  const content = view.webContents;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    borrowed.delete(view);
    if (host.isDestroyed()) return;
    try {
      host.contentView.removeChildView(view);
      if (!win.isDestroyed() && !content.isDestroyed()) {
        view.setVisible(visible);
        view.setBounds(bounds);
        win.contentView.addChildView(view, Math.min(index, win.contentView.children.length));
      }
    } finally { host.destroy(); }
  };
  try {
    win.contentView.removeChildView(view);
    view.setBounds({ x: 0, y: 0, width, height });
    host.contentView.addChildView(view);
    view.setVisible(true);
    host.setIgnoreMouseEvents(true);
    host.showInactive();
    borrowed.set(view, { cancel: () => {
      controller.abort(new Error('The browser tab moved or changed layout.'));
      restore();
    } });
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}

async function captureSurface(view, win) {
  const timeoutMessage = 'The page did not produce a screenshot.';
  const render = async signal => {
    const target = view.webContents;
    for (;;) {
      signal.throwIfAborted();
      const image = await target.capturePage(undefined, { stayHidden: true }).catch(() => null);
      if (image && !image.isEmpty()) return image;
      await delay(80, undefined, { signal });
    }
  };
  if (view.getVisible() && win.isVisible() && !win.isMinimized()) {
    if (win.isFocused()) return withSurface(view, win, render, { timeoutMessage });
    const image = await withSurface(view, win, () => view.webContents.capturePage(undefined, { stayHidden: true }),
      { timeoutMessage }).catch(() => null);
    if (image && !image.isEmpty()) return image;
  }
  return withSurface(view, win, render, { force: true, timeoutMessage });
}

module.exports = { withSurface, captureSurface, releaseSurface };
