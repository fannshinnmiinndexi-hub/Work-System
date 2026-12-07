'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { moveTab } = require('../work/electron/native-mini-tab.cjs');

function fixture() {
  const content = Object.assign(new EventEmitter(), {
    id: 73, state: { draft: 'still live' }, isDestroyed: () => false,
    getURL: () => 'http://127.0.0.1/', getTitle: () => 'Live tab', isLoading: () => false,
    navigationHistory: { canGoBack: () => true, canGoForward: () => false },
    focus() { this.focused = true; }, reload() { assert.fail('moving must not reload the page'); },
  });
  const view = {
    bounds: { x: 0, y: 32, width: 480, height: 608 },
    getBounds() { return this.bounds; }, setBounds(bounds) { this.bounds = bounds; },
    setVisible(visible) { this.visible = visible; },
  };
  const window = (views = []) => ({
    isDestroyed: () => false, isMinimized: () => false, getContentSize: () => [720, 480],
    webContents: { getZoomFactor: () => 1 }, show() {}, focus() {},
    views,
    contentView: {
      addChildView(item) { views.push(item); },
      removeChildView(item) { assert.ok(views.includes(item)); views.splice(views.indexOf(item), 1); },
    },
  });
  const source = {
    window: window([view]), changed() {},
    select(id, options) { assert.equal(id, 1); this.active = this.items[0]; this.selectionOptions = options; },
  };
  const tab = { owner: source, id: 1, mode: 'page', content, view };
  source.items = [tab];
  source.active = tab;
  return { source, tab, view, content, target: window() };
}

test('native takeover and recovery reparent the same view and keep the live content', () => {
  const { source, tab, view, content, target } = fixture();
  const bounds = view.getBounds();
  let returned = 0;
  const moved = moveTab(tab, target, { record: {}, publish: () => {}, returned: () => returned++ });
  assert.deepEqual(source.window.views, []);
  assert.deepEqual(target.views, [view]);
  assert.equal(moved.content, content);
  source.active = null;
  moved.place({ x: 0, y: 40, width: 600, height: 900 }, true);
  assert.equal(view.getBounds().height, 480);
  assert.equal(view.visible, true);
  assert.deepEqual(source.selectionOptions, { focus: false });
  tab.workDock.recover();
  moved.release();
  assert.equal(returned, 1);
  assert.equal(tab.workDock, undefined);
  assert.deepEqual(target.views, []);
  assert.deepEqual(source.window.views, [view]);
  assert.equal(view.getBounds(), bounds);
  assert.equal(content.focused, true);
  assert.equal(content.state.draft, 'still live');
});
