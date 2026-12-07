// Chat's general settings in the nearest .dreaming (chat-profile.cjs), on a throwaway folder tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const profile = require('../electron/chat-profile.cjs');

function tree(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deep = path.join(root, 'projects', 'a', 'b');
  fs.mkdirSync(deep, { recursive: true });
  fs.mkdirSync(path.join(root, '.dreaming'));
  return { root, deep };
}

test('the nearest .dreaming above a folder covers it, the folder itself first', (t) => {
  const { root, deep } = tree(t);
  assert.equal(profile.findDreaming(deep), path.join(root, '.dreaming'));
  fs.mkdirSync(path.join(root, 'projects', '.dreaming'));
  assert.equal(profile.findDreaming(deep), path.join(root, 'projects', '.dreaming'));
  assert.equal(profile.findDreaming(root), path.join(root, '.dreaming'));
  // A disposable Work looks only in its own folder.
  assert.equal(profile.findDreaming(deep, { ownOnly: true }), null);
  assert.equal(profile.findDreaming(root, { ownOnly: true }), path.join(root, '.dreaming'));
  assert.equal(profile.findDreaming('relative/path'), null);
  assert.equal(profile.findDreaming(path.join(root, 'missing')), null);
});

test('settings are written whole into chat-profile.json and read back checked', (t) => {
  const { root, deep } = tree(t);
  assert.deepEqual(profile.read(deep), { dir: path.join(root, '.dreaming'), settings: {} });
  const pic = 'data:image/webp;base64,UklGRg==';
  profile.write(deep, { name: 'Fangxin', initialColor: '#3B78D8', notify: 'ask', sound: false, picture: pic, account: 'claudee', evil: 1 });
  const file = path.join(root, '.dreaming', 'chat-profile.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { name: 'Fangxin', initialColor: '#3b78d8', notify: 'ask', sound: false, picture: pic });
  profile.write(root, { name: 'F' }); // a change keeps the rest
  assert.equal(profile.read(deep).settings.notify, 'ask');
  assert.equal(profile.read(deep).settings.name, 'F');
  // Bad values are dropped, not written.
  profile.write(deep, { notify: 'loud', initialColor: 'red', picture: 'javascript:alert(1)', sound: 'yes' });
  assert.deepEqual(profile.read(deep).settings, { name: 'F', initialColor: '#3b78d8', notify: 'ask', sound: false, picture: pic });
  // No .dreaming: nothing written anywhere.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-profile-bare-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  assert.equal(profile.write(bare, { name: 'x' }, { ownOnly: true }), null);
  assert.deepEqual(fs.readdirSync(bare), []);
});
