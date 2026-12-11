'use strict';
// Downloads on the PC in control: a host's file comes piece by piece over Work Remote and goes
// straight to disk, so memory stays flat whatever its size. It is written to a temporary file
// beside the target and takes its name only when complete, so a cancelled or broken download
// leaves nothing behind. A name already there is kept: the new file becomes "name (1).ext".
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// 192 KB a piece: through a slow tunnel (about 60 KB/s, and a piece grows by about three quarters
// on its way) one still arrives well inside Work Remote's 15 s per call. Over a fast link several
// go at once: as many as the measured rate brings in about 4 s, at most 8.
const PIECE = 192 * 1024;
const MAX_AHEAD = 8;
const AHEAD_MS = 4000;
const PROGRESS_MS = 200;
const MAX_RUNNING = 3; // per window; with MAX_AHEAD, well under the session's 64 outstanding calls

// A name that is safe as one file in the folder, whatever the host sent.
function safeName(name) {
  let n = String(name ?? '').split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n) n = 'download';
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(n)) n = '_' + n;
  if (n.length > 180) {
    const ext = path.extname(n).slice(0, 20);
    n = n.slice(0, 180 - ext.length) + ext;
  }
  return n;
}

// Takes the first free name of "name.ext", "name (1).ext", ... by creating it empty, so a second
// download of the same name can't take it at the same moment.
async function reserve(dir, name) {
  const ext = path.extname(name), stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 0; i < 10000; i++) {
    const candidate = path.join(dir, i ? `${stem} (${i})${ext}` : name);
    try { await (await fsp.open(candidate, 'wx')).close(); return candidate; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('Too many files with that name in the folder.');
}

// A file just written is often held a moment by a virus scanner or the search indexer, and Windows
// refuses to rename it meanwhile (EPERM, EACCES, EBUSY): tried again for up to about 3 s.
async function renameSoon(from, to) {
  for (let wait = 50; ; wait *= 2) {
    try { return await fsp.rename(from, to); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || wait > 1600) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

function localError(error, dir) {
  if (error?.code === 'ENOSPC') return new Error(`Not enough space in ${dir}.`);
  if (['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) return new Error(`Work can’t save in ${dir}. Choose another folder from the Work Remote menu.`);
  return error;
}

// fetch(record, file, offset, length) -> { data (base64), size, modified }, from the host.
// folder() -> where downloads go. send(record, event): progress for that window's view.
function createDownloads({ fetch, folder, send, piece = PIECE }) {
  const running = new Map(); // id -> { record, controller, name }
  const finished = new Map(); // id -> the saved file, for Show in folder (the last 100)

  async function run(id, job, file) {
    const { signal } = job.controller;
    const emit = patch => { if (!job.quiet) send(job.record, { id, name: job.name, ...patch }); };
    const dir = folder();
    let temp = null, handle = null, target = null, failed = null;
    const inflight = new Set();
    try {
      try {
        await fsp.mkdir(dir, { recursive: true });
        temp = path.join(dir, `${job.name}.${id.slice(0, 8)}.workdownload`);
        handle = await fsp.open(temp, 'wx');
      } catch (error) { throw localError(error, dir); }
      let size = null, modified = null, received = 0, lastReport = 0, failure = null;
      const started = Date.now();
      const report = (force) => {
        const now = Date.now();
        if (!force && now - lastReport < PROGRESS_MS) return;
        lastReport = now;
        emit({ state: 'progress', received, size });
      };
      const changed = () => new Error('The file changed on the host while it was downloading. Try again.');
      const fetchAt = async offset => {
        const part = await fetch(job.record, file, offset, piece);
        if (signal.aborted) return;
        if (!part || typeof part.data !== 'string' || !Number.isSafeInteger(part.size) || part.size < 0) throw new Error('The host sent something that isn’t part of the file.');
        if (size === null) { size = part.size; modified = part.modified; }
        else if (part.size !== size || part.modified !== modified) throw changed();
        const bytes = Buffer.from(part.data, 'base64');
        if (bytes.length !== Math.max(0, Math.min(piece, size - offset))) throw changed();
        try { await handle.write(bytes, 0, bytes.length, offset); }
        catch (error) { throw localError(error, dir); }
        received += bytes.length;
        report(false);
      };
      // As many pieces at once as the measured rate brings in about AHEAD_MS.
      const ahead = () => {
        const rate = received / Math.max(1, Date.now() - started); // bytes per ms
        return Math.max(1, Math.min(MAX_AHEAD, Math.floor(rate * AHEAD_MS / piece)));
      };
      const aborted = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      // The first piece alone: it tells the size. Until it settles it counts as in flight, so a
      // cancel doesn't close the file under its write.
      const first = fetchAt(0);
      const firstSettled = first.then(() => {}, () => {});
      inflight.add(firstSettled);
      await Promise.race([first, aborted]);
      if (signal.aborted) return;
      inflight.delete(firstSettled);
      report(true);
      let next = piece;
      while (!signal.aborted && !failure && (next < size || inflight.size)) {
        while (!failure && next < size && inflight.size < ahead()) {
          const pending = fetchAt(next).catch(error => { failure ??= error; }).finally(() => inflight.delete(pending));
          inflight.add(pending);
          next += piece;
        }
        if (inflight.size) await Promise.race([...inflight, aborted]);
      }
      await Promise.allSettled(inflight);
      if (signal.aborted) return;
      if (failure) throw failure;
      if (received !== size) throw changed();
      await handle.close();
      handle = null;
      try {
        target = await reserve(dir, job.name);
        await renameSoon(temp, target);
      } catch (error) { throw localError(error, dir); }
      temp = null;
      finished.set(id, target);
      if (finished.size > 100) finished.delete(finished.keys().next().value);
      emit({ state: 'done', received: size, size, path: target });
    } catch (error) {
      failed = error;
    } finally {
      await Promise.allSettled(inflight);
      running.delete(id);
      await handle?.close().catch(() => {});
      if (temp) await fsp.unlink(temp).catch(() => {});
      // A name reserved for a rename that failed.
      if (target && temp) await fsp.unlink(target).catch(() => {});
      // Said once the partial file is gone, not before (the test looked in between and found it).
      if (failed && !signal.aborted) emit({ state: 'failed', error: String(failed?.message || failed).slice(0, 300) });
      job.done();
    }
  }

  return {
    // Starts a download of a host's file; returns { id, name } at once. Progress comes through send.
    // name, id: given by a file sent in Work Remote's chat (remote-talk-files.cjs), where file is its id.
    start(record, file, { name, id = randomUUID() } = {}) {
      if (typeof file !== 'string' || !file) throw new Error('Choose a file to download.');
      if ([...running.values()].filter(job => job.record === record).length >= MAX_RUNNING) {
        throw new Error(`${MAX_RUNNING} downloads are already running. Wait for one to finish.`);
      }
      if (running.has(id)) throw new Error('That download has already started.');
      let done;
      const job = { record, controller: new AbortController(), name: safeName(name ?? file), finished: new Promise(resolve => { done = resolve; }) };
      job.done = done;
      running.set(id, job);
      run(id, job, file);
      return { id, name: job.name };
    },
    // Resolves once its temporary file is gone.
    cancel(id) {
      const job = running.get(id);
      if (!job) return Promise.resolve(false);
      job.controller.abort();
      send(job.record, { id, name: job.name, state: 'cancelled' });
      return job.finished.then(() => true);
    },
    // A window that closes or stops controlling another PC: its downloads stop, without messages.
    cancelWindow(record) {
      const jobs = [...running.values()].filter(job => job.record === record);
      for (const job of jobs) { job.quiet = true; job.controller.abort(); }
      return Promise.all(jobs.map(job => job.finished));
    },
    saved: id => finished.get(id) || null,
    // Resolves once that download is over and no longer counts as running.
    whenOver: id => running.get(id)?.finished ?? Promise.resolve(),
    running: () => running.size,
  };
}

module.exports = { createDownloads, safeName, reserve, renameSoon, PIECE, MAX_RUNNING };
