'use strict';
const fs = require('node:fs');

// fs.renameSync for the last step of a save (temporary file -> the real one). Windows can hold a
// file just written for a moment (an antivirus scan, the search indexer) and refuse the rename
// with EPERM, EACCES or EBUSY; tried again for up to about half a second before giving up.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = new Int32Array(new SharedArrayBuffer(4));

function renameRetry(from, to) {
  for (let wait = 10; ; wait *= 2) {
    try { return fs.renameSync(from, to); } catch (error) {
      if (!BUSY.has(error?.code) || wait > 160) throw error;
      Atomics.wait(pause, 0, 0, wait);
    }
  }
}

module.exports = { renameRetry };
