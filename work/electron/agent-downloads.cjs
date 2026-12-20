'use strict';
// A file a page an agent uses downloaded, for browser_tabs downloads: where it was saved, once it's done.
const path = require('node:path');

// Call it after the handler that chooses where the file goes (main.cjs saveDownload, MiniBrowser's
// downloads.cjs), so the path is known from the start. One with no path yet waits on someone (a dialog).
function followDownload(item, more = {}) {
  const entry = { ...more, name: item.getFilename(), url: item.getURL(), state: 'progressing', path: '', received: 0, total: item.getTotalBytes(), started: new Date().toISOString() };
  const update = () => {
    entry.received = item.getReceivedBytes(); entry.total = item.getTotalBytes(); entry.path = item.getSavePath() || entry.path;
    if (entry.path) entry.name = path.basename(entry.path);
    if (entry.state === 'progressing' && !entry.path) entry.waitingForUser = 'save dialog'; else delete entry.waitingForUser;
  };
  update();
  item.on('updated', (_e, state) => { entry.state = state; update(); });
  item.once('done', (_e, state) => { entry.state = state; update(); if (state !== 'completed') entry.path = ''; });
  return entry;
}

module.exports = { followDownload };
