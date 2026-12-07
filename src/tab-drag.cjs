'use strict';
// Dragging a tab out of its strip: onto another window of the same profile (at the place it is
// dropped), or onto empty screen for a new window. Escape cancels.
const { screen } = require('electron');
const { randomUUID } = require('node:crypto');

function tabDrag({ windows, busy, createWindow, bringToFront, publishAll }) {
  let dragging = null;

  function start(source, id) {
    if (source.busy() || dragging) throw new Error('Please finish the current change first.');
    source.tabs.get(id);
    const token = randomUUID();
    dragging = { source, id, token };
    source.hold(true);
    return { ok: true, token };
  }

  async function finish(source, token, cancel) {
    const drag = dragging;
    if (!drag || drag.source !== source || drag.token !== token) throw new Error('Tab drag expired.');
    dragging = null;
    source.hold(false);
    if (cancel === true || drag.cancelled) return { ok: true };
    if (source.busy()) throw new Error('Please finish the current change first.');
    busy.profiles = true;
    try {
      const point = screen.getCursorScreenPoint();
      const contains = (bounds) => point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
      const candidates = [...windows.values()].filter((item) => !item.window.isMinimized() && item.window.isVisible() && contains(item.window.getContentBounds()));
      // Prefer the focused window when windows overlap; otherwise the most recently opened.
      let target = candidates.find((item) => item.window.isFocused()) || candidates.at(-1);
      let index;
      if (target) {
        if (target.profileId !== source.profileId) throw new Error('Tabs can move between windows of the same profile.');
        const bounds = target.window.getContentBounds();
        const local = { x: point.x - bounds.x, y: point.y - bounds.y };
        // The page showing the bars: the window's, or the layer while they peek.
        index = await target.chromeContent.executeJavaScript(`(() => {
          const strip = document.querySelector('.tab-strip');
          const rect = strip.getBoundingClientRect();
          const point = ${JSON.stringify(local)};
          if (strip.closest('[hidden]') || point.y < rect.top || point.y >= rect.bottom) return -1;
          const cards = [...document.querySelectorAll('.tab-card')];
          const found = cards.findIndex(card => { const r = card.getBoundingClientRect(); return point.x < r.x + r.width / 2; });
          return found < 0 ? cards.length : found;
        })()`);
        if (index < 0) return { ok: true };
      }
      source.exitVideo();
      if (!target) target = await createWindow(source.profileId, source, point, true);
      source.tabs.transfer(drag.id, target.tabs, index);
      if (source !== target && source.tabs.items.length === 0) source.window.close();
      await target.ready;
      bringToFront(target);
      return { ok: true };
    } finally { busy.profiles = false; publishAll(); }
  }

  return {
    start, finish,
    // Escape in the window being dragged from cancels the drag.
    escape(item) { if (dragging?.source === item) dragging.cancelled = true; },
    // A window that closes ends its drag.
    forget(item) { if (dragging?.source === item) dragging = null; },
  };
}

module.exports = { tabDrag };
