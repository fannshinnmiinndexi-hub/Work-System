'use strict';

// Chat's general settings for a folder tree: the nearest .dreaming above the window's folder (the
// folder itself first) holds them in chat-profile.json, so a memory and everything under it share
// one name, picture, initial colour, notifications and sound. Read and written only here; the
// renderer never names a path. A disposable Work looks only in its own folder (`ownOnly`): its
// test folders sit under the owner's, whose .dreaming must stay out of reach.
const fs = require('node:fs');
const { renameRetry } = require('../../src/rename-retry.cjs');
const path = require('node:path');

const FILE = 'chat-profile.json';
const NOTIFY = ['all', 'ask', 'off'];
const PICTURE_MAX = 400 * 1024; // a 160 px webp is about 10 KB; a data URL well over that isn't one of Chat's

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// The .dreaming that covers a folder, or null.
function findDreaming(folder, { ownOnly = false } = {}) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || !isDir(folder)) return null;
  let dir = path.resolve(folder);
  for (;;) {
    const here = path.join(dir, '.dreaming');
    if (isDir(here)) return here;
    const up = path.dirname(dir);
    if (ownOnly || up === dir) return null;
    dir = up;
  }
}

// Only the general settings, each checked; anything else is dropped.
function clean(data) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  if (typeof data.name === 'string') out.name = data.name.slice(0, 100);
  if (typeof data.initialColor === 'string' && /^(#[0-9a-f]{6})?$/i.test(data.initialColor)) out.initialColor = data.initialColor.toLowerCase();
  if (NOTIFY.includes(data.notify)) out.notify = data.notify;
  if (typeof data.sound === 'boolean') out.sound = data.sound;
  if (typeof data.picture === 'string' && data.picture.length <= PICTURE_MAX
    && (data.picture === '' || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data.picture))) out.picture = data.picture;
  return out;
}

// { dir, settings }: dir is the .dreaming (null when none covers the folder), settings what its file holds.
function read(folder, opts) {
  const dir = findDreaming(folder, opts);
  if (!dir) return { dir: null, settings: {} };
  let data = {};
  try { data = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')); } catch {}
  return { dir, settings: clean(data) };
}

// Merges a change into the file (made on the first change), atomically. Null when no .dreaming covers the folder.
function write(folder, patch, opts) {
  const { dir, settings } = read(folder, opts);
  if (!dir) return null;
  const next = { ...settings, ...clean(patch) };
  const file = path.join(dir, FILE), tmp = `${file}.tmp.work.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameRetry(tmp, file);
  return { dir, settings: next };
}

module.exports = { findDreaming, read, write, clean, FILE };
