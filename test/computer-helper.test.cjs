'use strict';
// The computer-use helper (mcp/work-desktop.cs) against fixture windows only: listing, a window
// captured behind another, apps not allowed painted over, an app that isn't DPI aware, UI
// Automation of WinForms and Chromium controls, and Chromium's text styles. Nothing here moves
// the pointer or types; four small fixture windows show for a few seconds near the top left.
// Run with `npm.cmd run test:computer`.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { compileDesktop } = require('../scripts/compile-mcp.cjs');
const { createHelper } = require('../work/electron/computer-helper.cjs');

const root = path.join(__dirname, '..');
const dir = newRuntimeFixture('computer-helper-');
const COVER = '#8a8a8a';
const children = [];
let helper, A, B, C, E;

function decodePng(buffer) {
  let pos = 8, width, height, type;
  const parts = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos), kind = buffer.toString('latin1', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); type = data[9];
      assert.equal(data[8], 8, '8-bit PNG');
      assert.equal(data[12], 0, 'Not interlaced');
    } else if (kind === 'IDAT') parts.push(data);
    else if (kind === 'IEND') break;
    pos += 12 + length;
  }
  const channels = { 2: 3, 6: 4 }[type];
  assert.ok(channels, 'RGB or RGBA PNG');
  const raw = zlib.inflateSync(Buffer.concat(parts)), stride = width * channels, out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0, b = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y ? out[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = v & 255;
    }
  }
  return { width, height, at(x, y) {
    const i = Math.round(y) * stride + Math.round(x) * channels;
    return '#' + [out[i], out[i + 1], out[i + 2]].map(v => v.toString(16).padStart(2, '0')).join('');
  } };
}
const picture = result => decodePng(Buffer.from(result.png, 'base64'));
// Pixels read back from the screen can be a shade off (colour management rounds); grey covers are
// painted by the helper itself and must match exactly.
function near(actual, expected, label, tolerance = 4) {
  const channels = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const a = channels(actual), e = channels(expected);
  assert.ok(a.every((v, i) => Math.abs(v - e[i]) <= tolerance), `${label}: ${actual}, expected about ${expected}`);
}

// What each fixture printed ("clicked" when its button is pressed), by window handle.
const printed = new Map();

function ready(child, label) {
  children.push(child);
  return new Promise((resolve, reject) => {
    let text = '', hwnd = null;
    const timer = setTimeout(() => reject(new Error(label + ' did not show')), 30000);
    child.stdout.on('data', data => {
      text += data;
      if (hwnd !== null) { printed.set(hwnd, text); return; }
      const match = /ready (\d+)/.exec(text);
      if (match) { hwnd = Number(match[1]); printed.set(hwnd, text); clearTimeout(timer); resolve(hwnd); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`${label} exited (${code})`)); });
  });
}

const intersect = (a, b) => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return r > x && bottom > y ? { x, y, width: r - x, height: bottom - y } : null;
};

before(async () => {
  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  compileDesktop(path.join(dir, 'work-desktop.exe'));
  execFileSync(path.join(framework, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + path.join(dir, 'desktop-fixture.exe'), path.join(__dirname, 'fixtures', 'desktop-fixture.cs')], { stdio: 'inherit', windowsHide: true });
  // Copies under other names are other apps, as far as approvals go.
  for (const name of ['desktop-fixture-b.exe', 'desktop-fixture-c.exe']) fs.copyFileSync(path.join(dir, 'desktop-fixture.exe'), path.join(dir, name));
  helper = createHelper(path.join(dir, 'work-desktop.exe'));
  const fixture = (exe, args) => spawn(path.join(dir, exe), args, { stdio: ['ignore', 'pipe', 'ignore'] });
  const a = await ready(fixture('desktop-fixture.exe', ['Computer fixture A', '#2368ac', '60', '60', '560', '380']), 'Fixture A');
  const b = await ready(fixture('desktop-fixture-b.exe', ['Computer fixture B', '#c0392b', '380', '240', '420', '300']), 'Fixture B');
  const c = await ready(fixture('desktop-fixture-c.exe', ['Computer fixture C', '#27ae60', '900', '60', '420', '300', 'unaware']), 'Fixture C');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const e = await ready(spawn(require('electron'), [path.join(__dirname, 'fixtures', 'desktop-fixture-electron.cjs'),
    'Computer fixture E', '900', '420', '520', '320', path.join(dir, 'electron-data')], { stdio: ['ignore', 'pipe', 'ignore'], env }), 'Fixture E');
  await new Promise(resolve => setTimeout(resolve, 800));
  const { windows } = await helper.request('windows');
  [A, B, C, E] = [a, b, c, e].map(hwnd => windows.find(w => w.hwnd === hwnd));
});

after(() => {
  helper?.close();
  for (const child of children) try { child.kill(); } catch {}
});

test('the helper lists windows topmost first, with program, app name and frame', () => {
  for (const [w, title, exe] of [[A, 'Computer fixture A', 'desktop-fixture.exe'], [B, 'Computer fixture B', 'desktop-fixture-b.exe'],
    [C, 'Computer fixture C', 'desktop-fixture-c.exe'], [E, 'Computer fixture E', 'electron.exe']]) {
    assert.ok(w, title + ' is listed');
    assert.equal(w.title, title);
    assert.equal(path.basename(w.exe).toLowerCase(), exe);
    assert.ok(w.width > 300 && w.height > 200 && !w.minimized);
  }
  assert.equal(A.app, 'desktop-fixture');
});

test('one window is captured even where another window covers it', async () => {
  const shot = await helper.request('capture-window', { hwnd: A.hwnd, maxEdge: 4000 });
  assert.equal(shot.method, 'window');
  assert.deepEqual([shot.width, shot.height, shot.x, shot.y], [A.width, A.height, A.x, A.y]);
  const overlap = intersect(A, B);
  assert.ok(overlap, 'B covers part of A');
  assert.equal(picture(shot).at(overlap.x + overlap.width / 2 - A.x, overlap.y + overlap.height / 2 - A.y), '#2368ac', "A's own colour under B");
});

test('an app that is not DPI aware is captured at its size on screen', async () => {
  const shot = await helper.request('capture-window', { hwnd: C.hwnd, maxEdge: 4000 });
  assert.deepEqual([shot.width, shot.height], [C.width, C.height]);
  assert.equal(picture(shot).at(C.width - 40, C.height - 40), '#27ae60', 'Its colour reaches the far corner, not black');
});

test('a screen capture shows approved apps and paints over everything else', async (t) => {
  const area = { x: Math.min(A.x, B.x) - 20, y: Math.min(A.y, B.y) - 20 };
  area.width = Math.max(A.x + A.width, B.x + B.width) + 20 - area.x;
  area.height = Math.max(A.y + A.height, B.y + B.height) + 20 - area.y;
  const { windows } = await helper.request('windows');
  const above = windows.slice(0, windows.findIndex(w => w.hwnd === A.hwnd))
    .filter(w => ![B.hwnd, C.hwnd, E.hwnd].includes(w.hwnd) && !w.clickThrough && !w.invisible && intersect(w, area));
  if (above.length) { t.skip('Another window is over the test area'); return; }
  const shot = await helper.request('capture-screen', { ...area, allow: [A.exe], hidePids: [], maxEdge: 4000 });
  const image = picture(shot), local = (x, y) => image.at(x - area.x, y - area.y);
  const overlap = intersect(A, B);
  near(local(Math.round((A.x + 220 + B.x) / 2), A.y + A.height - 30), '#2368ac', 'A, approved, shows');
  assert.equal(local(overlap.x + overlap.width / 2, overlap.y + overlap.height / 2), COVER, 'B over A is covered');
  assert.equal(local(B.x + B.width - 30, B.y + B.height - 15), COVER, 'B is covered');
  assert.equal(local(area.x + 4, area.y + 4), COVER, 'Whatever is around is covered');
  for (const [x, y] of [[A.x, A.y], [A.x + 1, A.y + A.height / 2], [A.x + A.width / 2, A.y]]) {
    assert.equal(local(x, y), COVER, 'Nothing from underneath shows at the edge of an approved window');
  }
  assert.ok(shot.hidden.includes('desktop-fixture-b'));
  assert.deepEqual(shot.shown, ['desktop-fixture']);
  const self = await helper.request('capture-screen', { ...area, allow: [A.exe], hidePids: [A.pid], selfLabel: 'Work', maxEdge: 4000 });
  assert.equal(picture(self).at(Math.round((A.x + 220 + B.x) / 2) - area.x, A.y + A.height - 30 - area.y), COVER, "Work's own windows are covered whatever is allowed");
  assert.ok(self.hidden.includes('Work'));
});

test('pictures fit the long side and a zoomed region is enlarged', async () => {
  const small = await helper.request('capture-window', { hwnd: A.hwnd, maxEdge: 200 });
  assert.equal(Math.max(small.width, small.height), 200);
  assert.ok(Math.abs(small.scale - 200 / Math.max(A.width, A.height)) < 0.01);
  const zoomed = await helper.request('capture-window', { hwnd: A.hwnd, maxEdge: 1280, region: [0, 0, 200, 120], upscale: 3 });
  assert.deepEqual([zoomed.width, zoomed.height, zoomed.scale, zoomed.regionWidth, zoomed.regionHeight], [600, 360, 3, 200, 120]);
  await assert.rejects(helper.request('capture-window', { hwnd: A.hwnd, region: [5000, 5000, 5100, 5100] }), /empty or outside/);
});

test('UI Automation reads WinForms controls; a password field gives no value', async () => {
  const { elements, snapshot, ms } = await helper.request('inspect', { hwnd: A.hwnd });
  assert.ok(snapshot && ms < 5000);
  const find = (role, name) => elements.find(e => e.role === role && e.name === name);
  assert.equal(find('Window', 'Computer fixture A').depth, 0);
  assert.equal(find('Button', 'Fixture action').invoke, true);
  assert.equal(find('CheckBox', 'Fixture check').toggle, 'On');
  assert.equal(find('Edit', 'Fixture note').value, 'Fixture text');
  const secret = find('Edit', 'Fixture password');
  assert.equal(secret.password, true);
  assert.equal(secret.value, undefined);
  assert.ok(!JSON.stringify(elements).includes('secret-value'), 'The password never leaves the helper');
  assert.equal(find('ListItem', 'Beta').selected, true);
  assert.equal(find('ListItem', 'Alpha').selected, false);
});

test("Chromium's page shows on the first inspect, with its text styles", async () => {
  const { elements, snapshot } = await helper.request('inspect', { hwnd: E.hwnd });
  const heading = elements.find(e => e.name === 'Fixture heading');
  assert.ok(heading, 'The page is in the tree on the first request');
  assert.equal(heading.kind, 'heading');
  assert.ok(elements.some(e => e.role === 'Button' && e.name === 'Fixture web button'));
  const styles = await helper.request('styles', { snapshot, ref: heading.ref });
  assert.equal(styles.supported, true);
  assert.deepEqual(styles.runs.map(({ text, font, sizePx, weight, colour, background }) => ({ text, font, sizePx, weight, colour, background })),
    [{ text: 'Fixture heading', font: 'Georgia', sizePx: 28, weight: 600, colour: '#d97757', background: '#f4efe6' }]);
  const paragraph = elements.find(e => e.name === 'Fixture paragraph');
  const plain = await helper.request('styles', { snapshot, ref: paragraph.ref });
  assert.deepEqual([plain.runs[0].font, plain.runs[0].sizePx, plain.runs[0].colour], ['Segoe UI', 16, '#333333']);
  await assert.rejects(helper.request('styles', { snapshot: 'gone', ref: 0 }), /Inspect the window again/);
});

test('a window that is gone is an error, not a crash', async () => {
  await assert.rejects(helper.request('capture-window', { hwnd: 1 }), /gone/);
  await assert.rejects(helper.request('inspect', { hwnd: 1 }), /gone/);
  assert.equal((await helper.request('ping')).version, 1);
});

// These change the fixture's controls, so they come after the tests that read them.
test('act uses controls through UI Automation, in allowed apps only, never a password field', async () => {
  const { elements, snapshot } = await helper.request('inspect', { hwnd: A.hwnd });
  const ref = (role, name) => elements.find(e => e.role === role && e.name === name).ref;
  const act = (name, action, more = {}) => helper.request('act', { snapshot, hwnd: A.hwnd, ref: name, action, allow: [A.exe], hidePids: [], ...more });
  const check = ref('CheckBox', 'Fixture check');
  assert.equal((await act(check, 'toggle', { allow: [B.exe] })).refused, 'not-allowed', 'Only apps Work allows');
  assert.equal((await act(check, 'toggle', { hidePids: [A.pid] })).refused, 'own', "Never Work's own");
  await assert.rejects(helper.request('act', { snapshot, hwnd: B.hwnd, ref: check, action: 'toggle', allow: [A.exe, B.exe], hidePids: [] }), /another window/);
  const toggled = await act(check, 'toggle');
  assert.equal(toggled.done, true);
  assert.equal(toggled.element.toggle, 'Off');
  const note = await act(ref('Edit', 'Fixture note'), 'set_value', { value: 'Set by act, 你好' });
  assert.equal(note.element.value, 'Set by act, 你好');
  const secret = await act(ref('Edit', 'Fixture password'), 'set_value', { value: 'nope' });
  assert.equal(secret.refused, 'password');
  assert.equal((await act(ref('ListItem', 'Alpha'), 'select')).element.selected, true);
  await assert.rejects(act(ref('ListItem', 'Alpha'), 'invoke'), /can't be invoked\. It can: .*select/);
  await assert.rejects(act(check, 'fly'), /Unknown action/);
  const pressed = await act(ref('Button', 'Fixture action'), 'invoke');
  assert.equal(pressed.done, true);
  for (let i = 0; i < 40 && !/clicked/.test(printed.get(A.hwnd)); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(printed.get(A.hwnd), /clicked/, 'The button ran its click handler');
});

test('pointer and keys are refused before anything is sent: other apps, Work, the window in front', async () => {
  // A point on B alone (B is below and right of A).
  const onB = { x: B.x + B.width - 30, y: B.y + B.height - 15 };
  const other = await helper.request('pointer', { op: 'click', ...onB, allow: [A.exe], hidePids: [] });
  assert.deepEqual([other.refused, other.app], ['not-allowed', 'desktop-fixture-b']);
  assert.equal((await helper.request('pointer', { op: 'move', ...onB, allow: [B.exe], hidePids: [B.pid] })).refused, 'own');
  const onA = { x: A.x + A.width - 30, y: A.y + A.height - 30 };
  const drag = await helper.request('pointer', { op: 'drag', ...onA, x2: onB.x, y2: onB.y, allow: [A.exe], hidePids: [] });
  assert.deepEqual([drag.refused, drag.end], ['not-allowed', true], 'Both ends of a drag are checked');
  const allowNothing = { allow: ['C:\\nowhere\\nothing.exe'], hidePids: [] };
  assert.ok((await helper.request('key', { chords: [{ mods: [], vk: 0x41 }], ...allowNothing })).refused, 'A key needs an allowed window in front');
  assert.ok((await helper.request('type', { text: 'never typed', ...allowNothing })).refused);
  assert.equal((await helper.request('pointer', { op: 'click', bring: A.hwnd, ...onA, ...allowNothing })).refused, 'not-allowed', 'Nothing not allowed is brought forward');
  const watch = await helper.request('watch', { on: true, reset: true });
  assert.deepEqual(watch, { watching: true, hooked: true }, 'The watch for her own input starts');
  assert.deepEqual(await helper.request('watch', { on: false }), { watching: false, hooked: false });
});

// For the ring before a press and her "not now" list (3.3.7).
test('aim says what a press would hit and sends nothing; front names the app in front', async () => {
  const { elements } = await helper.request('inspect', { hwnd: A.hwnd });
  const box = elements.find(e => e.role === 'Button' && e.name === 'Fixture action').rect;
  const at = { x: box[0] + Math.round(box[2] / 2), y: box[1] + Math.round(box[3] / 2) };
  const before = await helper.request('cursor'), clicks = printed.get(A.hwnd);
  const aimed = await helper.request('pointer', { op: 'click', aim: true, bring: A.hwnd, ...at, allow: [A.exe], hidePids: [] });
  assert.deepEqual([aimed.app, aimed.done, aimed.box], ['desktop-fixture', undefined, box], "The button's own place");
  assert.equal((await helper.request('pointer', { op: 'click', aim: true, ...at, allow: [B.exe], hidePids: [] })).refused, 'not-allowed', 'The checks are those of a press');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(printed.get(A.hwnd), clicks, 'Nothing was pressed');
  const front = await helper.request('front');
  assert.deepEqual([front.app, front.exe.toLowerCase(), front.refused], ['desktop-fixture', A.exe.toLowerCase(), undefined]);
  assert.deepEqual(await helper.request('cursor'), before, 'The pointer stays where it is');
});
