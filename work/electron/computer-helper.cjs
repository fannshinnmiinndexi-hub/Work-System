'use strict';
// The client for work-desktop.exe (mcp/work-desktop.cs): JSON lines over its stdin and stdout, one
// request at a time. A request that takes too long stops the helper (a hung app can hold UI
// Automation or a capture), and the next request starts a new one. It exits after a while unused.
// Lines with "event" instead of an id (the user took the mouse or keyboard back) go to onEvent.
// No Electron here, so the helper's own test uses it too.
const { spawn } = require('node:child_process');

function createHelper(executable, { idleMs = 5 * 60 * 1000, onEvent = () => {} } = {}) {
  let child = null, buffer = '', seq = 0, idle = null;
  let queue = Promise.resolve();
  const waiting = new Map();

  function fail(proc, error) {
    if (child === proc) { child = null; buffer = ''; }
    for (const [id, job] of waiting) {
      if (job.proc !== proc) continue;
      waiting.delete(id);
      clearTimeout(job.timer);
      job.reject(error);
    }
  }

  function start() {
    const proc = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let reply;
        try { reply = JSON.parse(line); } catch { continue; }
        if (typeof reply?.event === 'string') { try { onEvent(reply); } catch {} continue; }
        const job = waiting.get(reply.id);
        if (!job) continue;
        waiting.delete(reply.id);
        clearTimeout(job.timer);
        if (reply.error) job.reject(new Error(reply.error));
        else job.resolve(reply.result);
      }
    });
    proc.on('error', error => fail(proc, new Error('The desktop helper could not start: ' + error.message)));
    proc.on('exit', () => fail(proc, new Error('The desktop helper stopped.')));
    proc.stdin.on('error', () => {});
    return proc;
  }

  function send(cmd, args, timeoutMs) {
    if (!child) child = start();
    const proc = child, id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`No answer within ${Math.round(timeoutMs / 1000)} s; the app may be busy. Work restarted its desktop helper; try again.`));
        if (child === proc) child = null;
        try { proc.kill(); } catch {}
      }, timeoutMs);
      waiting.set(id, { resolve, reject, timer, proc });
      proc.stdin.write(JSON.stringify({ ...args, id, cmd }) + '\n');
    });
  }

  function request(cmd, args = {}, timeoutMs = 15000) {
    clearTimeout(idle);
    const job = queue.then(() => send(cmd, args, timeoutMs));
    queue = job.catch(() => {});
    job.finally(() => {
      clearTimeout(idle);
      idle = setTimeout(close, idleMs);
      idle.unref?.();
    }).catch(() => {});
    return job;
  }

  function close() {
    clearTimeout(idle);
    const proc = child;
    child = null;
    if (!proc) return;
    try { proc.stdin.end(); } catch {}
    setTimeout(() => { try { proc.kill(); } catch {} }, 1000).unref?.();
  }

  return { request, close };
}

module.exports = { createHelper };
