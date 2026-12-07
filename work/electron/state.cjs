'use strict';
// Work's saved state (theme, last folder, agent settings): read from disk once, then kept in
// memory. Only one Work runs on a data folder (the single-instance lock and the data lease), so
// the copy in memory is always the current one. Saves go to a temporary file that is then
// swapped in, so a crash mid-save leaves the old state whole.

const fs = require('node:fs');
const { renameRetry } = require('../../src/rename-retry.cjs');
const path = require('node:path');

function createStateStore(directory) {
  const file = path.join(directory, 'state.json');
  let state;

  function load() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
    try {
      const value = JSON.parse(text);
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      // A damaged file is kept as state.corrupt.json before the next save replaces it.
      try { fs.copyFileSync(file, path.join(directory, 'state.corrupt.json'), fs.constants.COPYFILE_EXCL); } catch {}
      return {};
    }
  }

  // The returned object is shared: read from it, change it only through write().
  function read() {
    if (!state) state = Object.freeze(load());
    return state;
  }

  function write(patch) {
    state = Object.freeze({ ...read(), ...patch });
    const temporary = file + '.tmp';
    try {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(state, null, 2));
      renameRetry(temporary, file);
    } catch (error) { console.error('Could not save Work state:', error.message); }
    return state;
  }

  return { read, write };
}

module.exports = { createStateStore };
