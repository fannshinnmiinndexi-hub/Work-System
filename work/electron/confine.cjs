'use strict';
// Folder limits that hold (3.0): is a path inside a folder, links and junctions followed? A path
// whose text is inside a folder can still lead out of it through a junction or link there, so both
// are compared by where they really are. A path not there yet (a new file, a rename's target) counts
// by the nearest folder above it that is. Case-insensitive, as Windows' paths are.
// Used by Work Chat Android's accounts (phone-link.cjs) and Work Remote's shared folder (remote-workspace.cjs).
const fs = require('node:fs');
const path = require('node:path');

// Where a path really is: its nearest existing folder above (or itself) with links followed, and
// the rest of the path as written. null for a path that isn't absolute.
function realOf(p) {
  if (typeof p !== 'string' || !p || !path.isAbsolute(p)) return null;
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return path.join(cur, ...rest);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}

const key = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
function textWithin(root, file) {
  const rel = path.relative(key(root), key(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Is file the folder root, or inside it, where both really are?
function within(root, file) {
  const r = realOf(root), f = realOf(file);
  return !!(r && f) && textWithin(r, f);
}

// The file arguments of Work's file actions (files.cjs) that are paths; fs:rename's second is a name.
const FILE_ARGS = {
  'fs:readdir': [0], 'fs:list-all': [0], 'fs:search': [0], 'fs:read': [0], 'fs:read-piece': [0], 'fs:kinds': [0],
  'fs:write': [0], 'fs:create': [0], 'fs:rename': [0], 'fs:trash': [0], 'fs:restore': [0],
  'fs:place': [0, 1], 'fs:move-to': [0, 1],
};

// Are a file action's paths all inside one of the folders? Lists (fs:kinds, fs:restore) item by item.
function filesWithin(roots, channel, args) {
  const at = FILE_ARGS[channel];
  if (!at || !Array.isArray(args)) return false;
  const ok = (p) => typeof p === 'string' && roots.some((root) => within(root, p));
  for (const i of at) {
    const v = args[i];
    const list = Array.isArray(v) ? v : [v];
    if (!list.length || !list.every(ok)) return false;
  }
  if (channel === 'fs:rename') {
    const name = args[1];
    if (typeof name !== 'string' || !name || /[\\/]/.test(name) || name === '.' || name === '..') return false;
    if (!ok(path.join(path.dirname(args[0]), name))) return false;
  }
  return true;
}

// A whole file read from another device (Work Remote, the phone) goes in one message, so up to
// 4 MB; a bigger one is downloaded in pieces (fs:read-piece). On this PC fs:read takes up to 20 MB.
const WIRE_READ = 4 * 1024 * 1024;
async function readFits(file) {
  let size = 0;
  try { size = (await fs.promises.stat(file)).size; } catch { return; } // fs:read says what's wrong
  if (size > WIRE_READ) throw new Error('That file is too large to open from another device (over 4 MB). Download it instead.');
}

module.exports = { realOf, within, filesWithin, FILE_ARGS, readFits, WIRE_READ };
