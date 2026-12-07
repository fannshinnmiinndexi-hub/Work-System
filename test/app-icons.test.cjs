'use strict';
// The apps' icons (src/app-icons.cjs): the files exist, the window icons stay fixed (both apps'
// original tiles), and the light/dark button switches only the tray.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const icons = require('../src/app-icons.cjs');

// A stand-in for BrowserWindow: what the module uses of it.
function fakeWindow() {
  const handlers = {};
  return { icon: null, destroyed: false, setIcon(icon) { this.icon = icon; }, isDestroyed() { return this.destroyed; },
    once(event, handler) { handlers[event] = handler; }, close() { this.destroyed = true; handlers.closed?.(); } };
}

test('every icon exists', () => {
  for (const dark of [false, true]) {
    icons.setDark(dark);
    for (const kind of ['mini', 'work', 'tray']) assert.ok(fs.existsSync(icons.appIcon(kind)), icons.appIcon(kind));
  }
  icons.setDark(false);
});

test('window icons stay fixed; the button switches only the tray', () => {
  icons.setDark(false);
  const mini = icons.followTheme(fakeWindow(), 'mini'), work = icons.followTheme(fakeWindow(), 'work');
  let trayChanges = 0;
  const stop = icons.onChange(() => trayChanges++);
  for (const dark of [false, true, false]) {
    icons.setDark(dark);
    assert.match(path.basename(mini.icon), /^icon\./);
    assert.match(path.basename(work.icon), /^work-icon-v3\./);
    assert.equal(path.basename(icons.appIcon('tray')), dark ? 'tray-dark.ico' : 'icon.ico');
  }
  assert.equal(trayChanges, 2);
  stop();
  mini.close(); work.close();
});
