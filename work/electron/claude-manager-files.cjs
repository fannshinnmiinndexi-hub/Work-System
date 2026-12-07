'use strict';

const fs = require('node:fs');
const { renameRetry } = require('../../src/rename-retry.cjs');
const path = require('node:path');

// Replace a file atomically using a sibling staging directory on the same volume.
function replaceFile(file, bytes) {
  const temp = fs.mkdtempSync(path.join(path.dirname(file), '.work-mode-'));
  const staged = path.join(temp, 'write');
  try {
    fs.writeFileSync(staged, bytes, { flag: 'wx' });
    renameRetry(staged, file);
  } finally {
    // Staging files are ours alone. Don't throw a cleanup error after a committed rename.
    try { fs.unlinkSync(staged); } catch {}
    try { fs.rmdirSync(temp); } catch {}
  }
}

// Renames publish the manifest last. Roll back filesystem changes in reverse
// order if an operation fails.
function transaction(build) {
  const undo = [];
  function requireBytes(file, expected) {
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(expected)) {
      throw new Error('File changed outside the manager: ' + file);
    }
  }
  const tx = {
    create(file, data) {
      const fd = fs.openSync(file, 'wx');
      undo.push(() => fs.unlinkSync(file));
      try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    },
    replace(file, before, after) {
      requireBytes(file, before);
      replaceFile(file, after);
      undo.push(() => { requireBytes(file, Buffer.from(after)); replaceFile(file, before); });
    },
    remove(file, before) {
      requireBytes(file, before);
      fs.unlinkSync(file);
      undo.push(() => fs.writeFileSync(file, before, { flag: 'wx' }));
    },
    moveDirectory(from, to) {
      if (path.dirname(from) !== path.dirname(to) || !fs.lstatSync(from).isDirectory()) {
        throw new Error('Not a manager mode directory: ' + from);
      }
      // Both paths are checked names under the same modes directory (no junctions).
      if (fs.existsSync(to)) throw new Error('Mode already exists: ' + path.basename(to));
      fs.renameSync(from, to);
      undo.push(() => fs.renameSync(to, from));
    },
  };
  try { return build(tx); }
  catch (error) {
    const issues = [];
    for (const revert of undo.reverse()) {
      try { revert(); } catch (e) { issues.push(e.message); }
    }
    if (issues.length) throw new Error(error.message + '. Rollback could not finish: ' + issues.join('; '), { cause: error });
    throw error;
  }
}

module.exports = { replaceFile, transaction };
