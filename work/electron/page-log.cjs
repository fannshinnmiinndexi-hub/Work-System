'use strict';
// What a page in Work's browser logged, and what failed to load, for the agents' browser_console:
// console messages, failed page loads, crashes, and (for Work's own tabs) failed requests and
// HTTP errors. The last 300 entries per page, kept in memory only.
const LIMIT = 300;
const lists = new Map(); // webContents id -> entries
const LEVELS = ['verbose', 'info', 'warning', 'error'];

function listOf(id) {
  let list = lists.get(id);
  if (!list) { list = []; lists.set(id, list); }
  return list;
}
function add(id, entry) {
  const list = listOf(id);
  list.push({ time: new Date().toTimeString().slice(0, 8), ...entry });
  if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
}

const watched = new WeakSet();
function watch(contents) {
  if (!contents || contents.isDestroyed() || watched.has(contents)) return;
  watched.add(contents);
  const id = contents.id;
  contents.on('console-message', (event, level, message, line, sourceId) => {
    // Electron's newer form carries the details on the event; the older one as arguments.
    const d = event && typeof event.message === 'string' ? event : { level: LEVELS[level] || String(level), message, lineNumber: line, sourceId };
    add(id, { kind: 'console', level: d.level === 'warn' ? 'warning' : d.level, text: String(d.message).slice(0, 2000),
      source: d.sourceId ? `${d.sourceId}${d.lineNumber ? ':' + d.lineNumber : ''}` : undefined });
  });
  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (code === -3) return; // a load replaced by another one
    add(id, { kind: 'load failed', level: 'error', text: `${description} (${code})${isMainFrame ? '' : ' in a frame'}`, url });
  });
  contents.on('render-process-gone', (_e, details) => add(id, { kind: 'page crashed', level: 'error', text: details?.reason || 'gone' }));
  contents.once('destroyed', () => lists.delete(id));
}

// Requests of a session (Work's one-time browser session): failures and HTTP errors, by page.
const sessions = new WeakSet();
function watchSession(session) {
  if (!session || sessions.has(session)) return;
  sessions.add(session);
  const filter = { urls: ['http://*/*', 'https://*/*'] };
  session.webRequest.onErrorOccurred(filter, d => {
    if (d.webContentsId == null || d.error === 'net::ERR_ABORTED') return;
    add(d.webContentsId, { kind: 'request failed', level: 'error', text: `${d.method} ${d.error}`, url: d.url });
  });
  session.webRequest.onCompleted(filter, d => {
    if (d.webContentsId == null || d.statusCode < 400) return;
    add(d.webContentsId, { kind: 'http error', level: d.statusCode >= 500 ? 'error' : 'warning', text: `${d.method} ${d.statusCode}`, url: d.url });
  });
}

// The entries of a page, oldest first; `errors`: errors and warnings only; `clear`: forget them after.
function read(contents, { errors = false, clear = false } = {}) {
  const list = lists.get(contents.id) || [];
  const shown = errors ? list.filter(e => e.level === 'error' || e.level === 'warning') : list.slice();
  if (clear) lists.delete(contents.id);
  return shown;
}

module.exports = { watch, watchSession, read };
