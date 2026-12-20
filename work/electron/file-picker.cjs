'use strict';
// A page's file picker, kept off the screen while something other than her mouse opens it: an agent,
// which can't see Windows' window (her ask, 2026-12-20), or the PC in control through Work Remote
// (remote-browser.cjs), whose window it would miss. Chromium then says which field asks for files
// (Page.fileChooserOpened) instead of opening it, and whoever opened it gives the files.
const LATE = 6000; // a page may open its picker for 5 s after a click (Chromium's user activation)

const holders = new WeakMap(); // page -> Set of who holds its picker back
const acts = new WeakMap(); // page -> { since, timer }: an agent acts there, or did within LATE
const asked = new WeakMap(); // page -> { backendNodeId, multiple }: the field that asked an agent for files
const wakes = new WeakMap(); // page -> Set of functions waiting for that
const heard = new WeakSet();

function send(content, method, params) {
  if (!content.debugger.isAttached()) content.debugger.attach('1.3');
  return content.debugger.sendCommand(method, params);
}
async function hold(content, who) {
  if (!holders.has(content)) holders.set(content, new Set());
  holders.get(content).add(who);
  await send(content, 'Page.enable');
  await send(content, 'Page.setInterceptFileChooserDialog', { enabled: true });
}
function free(content, who) {
  const all = holders.get(content);
  if (!all?.delete(who) || all.size || content.isDestroyed()) return;
  send(content, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
}

// An agent's picker: it acts there (or just did) and she hasn't used the page since.
const agentsOwn = (content) => acts.has(content) && !(content.workUserAt > acts.get(content).since);

// `usual(content, multiple)`: the Windows picker, resolving to paths or null; for her own click while
// an agent's hold is still on.
function listen(content, usual) {
  if (heard.has(content)) return;
  heard.add(content);
  content.debugger.on('message', (_event, method, params) => {
    if (method !== 'Page.fileChooserOpened') return;
    const multiple = params.mode === 'selectMultiple';
    if (agentsOwn(content)) {
      asked.set(content, { backendNodeId: params.backendNodeId, multiple });
      for (const wake of wakes.get(content) || []) wake();
    } else if (!holders.get(content)?.has('remote')) {
      Promise.resolve(usual(content, multiple))
        .then(files => files?.length && give(content, { backendNodeId: params.backendNodeId }, files)).catch(() => {});
    }
  });
  content.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) asked.delete(content); });
}

// Around what an agent does on a page. Never in the way of it: a page whose picker can't be held
// back (its debugger is taken) is used as before.
async function during(content, usual, run) {
  const act = { since: Date.now() };
  clearTimeout(acts.get(content)?.timer);
  acts.set(content, act);
  try { listen(content, usual); await hold(content, 'agent'); } catch {}
  try { return await run(); }
  finally {
    act.timer = setTimeout(() => {
      if (acts.get(content) !== act) return;
      acts.delete(content);
      free(content, 'agent');
    }, LATE);
    act.timer.unref?.();
  }
}

const pending = (content) => asked.get(content) || null;
const forget = (content) => asked.delete(content);
// The field that asks for files, now or within `ms`; null if none does.
function next(content, ms) {
  if (asked.has(content)) return Promise.resolve(asked.get(content));
  return new Promise(resolve => {
    const all = wakes.get(content) || new Set();
    wakes.set(content, all);
    const done = () => { clearTimeout(timer); all.delete(done); resolve(asked.get(content) || null); };
    const timer = setTimeout(done, ms);
    all.add(done);
  });
}
const give = (content, field, files) => send(content, 'DOM.setFileInputFiles', { files: files.map(String), backendNodeId: field.backendNodeId });

module.exports = { hold, free, during, agentsOwn, pending, forget, next, give };
