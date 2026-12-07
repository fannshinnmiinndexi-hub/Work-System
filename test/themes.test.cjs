'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const themes = require('../src/themes.cjs');
const { resolveAddress, isPageUrl, isFileUrl, isPlainTextFile } = require('../src/navigation.cjs');

const hex = /^#[0-9a-f]{6}([0-9a-f]{2})?$/;

test('both apps have every colour, light and dark', () => {
  const roles = Object.keys(themes.palette('work', false).vars).sort();
  for (const app of ['mini', 'work']) for (const dark of [false, true]) {
    const p = themes.palette(app, dark);
    assert.deepEqual(Object.keys(p.vars).sort(), roles, `${app} ${dark ? 'dark' : 'light'} has the same roles`);
    for (const [name, value] of Object.entries(p.vars)) if (name !== '--focus-ring') assert.match(value, hex, `${app} ${name}`);
  }
});

test('dark: Clean in both apps; light: Clean in MiniBrowser, Work\'s original white', () => {
  const mini = themes.palette('mini', false).vars, work = themes.palette('work', false).vars;
  assert.equal(mini['--strip'], '#f3f3f1');
  assert.equal(work['--strip'], '#ffffff');
  for (const vars of [mini, work]) assert.equal(vars['--accent'], '#2f6fec');
  assert.deepEqual(themes.palette('mini', true).vars, themes.palette('work', true).vars);
  const dark = themes.palette('mini', true).vars;
  assert.deepEqual([dark['--bg'], dark['--strip'], dark['--accent'], dark['--on-bg']], ['#1e1e1e', '#252525', '#7aa7ff', '#414140']);
});

test('the colour sheets match src/themes.cjs', () => {
  const sheet = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n').replace(/^\/\*.*\*\/\n/, '');
  assert.equal(sheet('src/ui/colours.css'), themes.css('mini'));
  assert.equal(sheet('work/src/colours.css'), themes.css('work'));
});

test('MiniBrowser can open local files, not network shares', () => {
  assert.equal(resolveAddress('C:\\notes\\a b.html'), 'file:///C:/notes/a%20b.html');
  assert.equal(resolveAddress('file:///C:/notes/page.md'), 'file:///C:/notes/page.md');
  assert.throws(() => resolveAddress('file://server/share/page.html'));
  assert.ok(isPageUrl('file:///C:/x.html') && isFileUrl('file:///C:/x.html'));
  assert.ok(!isFileUrl('file://server/x.html') && !isPageUrl('javascript:alert(1)'));
  assert.ok(isPlainTextFile('file:///C:/notes/README.md') && !isPlainTextFile('file:///C:/notes/page.html') && !isPlainTextFile('https://example.com/a.md'));
  // The extension must follow a dot: songs, documents, photos and bare names are not text.
  for (const name of ['song.flac', 'old.doc', 'photo.heic', 'users', 'happy']) assert.ok(!isPlainTextFile('file:///C:/x/' + name), name);
});
