'use strict';
// Uploads, the other way from downloads (remote-download.cjs): a file of the PC in control goes
// piece by piece over Work Remote into a folder of the host's shared window. Neither end holds it
// whole. On the host it is written to a hidden temporary file in that folder and takes its name
// only when every piece has come, so a cancelled or broken upload leaves nothing there. A name
// already there is kept: the new file becomes "name (1).ext". Only folders inside the shared
// window's folder take uploads (links followed).
//
// Calls from the PC in control to the host, inside the encrypted session:
//   upload:begin [id, folder, name, size, piece], upload:piece [id, offset, base64],
//   upload:end [id] -> the saved path, upload:cancel [id]
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { safeName, reserve, renameSoon, PIECE } = require('./remote-download.cjs');

const MAX_PIECE = 1024 * 1024;
// As for downloads: as many pieces at once as the measured rate sends in about 4 s, at most 8.
const MAX_AHEAD = 8;
const AHEAD_MS = 4000;
const PROGRESS_MS = 200;
const MAX_RUNNING = 3; // per window, on the PC in control
const MAX_OPEN = 8; // per window, on the host
const TEMP = '.work-upload-';
const validId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
// The host's temporary files: the files panel and its watcher leave them out.
const isUploadTemp = name => String(name).startsWith(TEMP);
// An upload the host no longer has: cancelled from the PC in control (which then shows nothing)
// or ended with the session, so this is what the user sees.
const GONE = 'That upload is no longer on the host.';

const sameOrWithin = (child, parent) => {
  const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

function hostError(error) {
  if (error?.code === 'ENOSPC') return new Error('Not enough space on the host.');
  if (['EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes(error?.code)) return new Error('The host can’t save in that folder.');
  if (error?.code === 'ENOENT') return new Error('That folder is no longer on the host.');
  return error;
}

// ---------------- the host ----------------
// root(record) -> the shared window's folder.
function createUploadHost({ root }) {
  const uploads = new Map(); // record -> Map(id -> upload)

  // Waits for its writes, then removes the temporary file.
  async function discard(upload) {
    upload.closed = true;
    await upload.opening;
    await Promise.allSettled(upload.writes);
    await upload.handle?.close().catch(() => {});
    if (upload.temp) await fsp.unlink(upload.temp).catch(() => {});
  }

  async function begin(record, id, dir, name, size, piece) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Choose a folder on the host.');
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(piece) || piece < 1 || piece > MAX_PIECE) {
      throw new Error('Not a valid upload.');
    }
    if (!uploads.has(record)) uploads.set(record, new Map());
    const own = uploads.get(record);
    if (own.has(id)) throw new Error('That upload has already started.');
    if (own.size >= MAX_OPEN) throw new Error('Too many uploads to the host at once.');
    // Held at once, so a second begin of the same id, or a cancel meanwhile, finds it.
    let opened;
    const upload = { name: safeName(name), size, piece, dir: null, temp: null, handle: null, closed: false,
      offsets: new Set(), writes: new Set(), failed: null, opening: new Promise(resolve => { opened = resolve; }) };
    own.set(id, upload);
    try {
      const base = root(record);
      if (typeof base !== 'string' || !base) throw new Error('This window has no folder to upload to.');
      const [realRoot, real] = await Promise.all([fsp.realpath(base), fsp.realpath(dir)]);
      if (!sameOrWithin(real, realRoot)) throw new Error('Uploads go only into the shared folder.');
      if (!(await fsp.stat(real)).isDirectory()) throw new Error('Choose a folder on the host.');
      if (upload.closed) throw new Error(GONE);
      upload.dir = real;
      upload.temp = path.join(real, `${TEMP}${id}`);
      upload.handle = await fsp.open(upload.temp, 'wx');
    } catch (error) {
      if (own.get(id) === upload) own.delete(id);
      opened();
      await discard(upload);
      throw hostError(error);
    }
    opened();
    if (upload.closed) { await discard(upload); throw new Error(GONE); }
    return true;
  }

  // Each piece at a multiple of the upload's piece size, whole (the last may be shorter), once.
  async function write(record, id, offset, data) {
    const upload = uploads.get(record)?.get(id);
    if (!upload?.handle || upload.closed) throw new Error(GONE);
    if (upload.failed) throw upload.failed;
    if (typeof data !== 'string' || data.length > Math.ceil(upload.piece / 3) * 4 + 4) throw new Error('Not a valid piece of a file.');
    const bytes = Buffer.from(data, 'base64');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % upload.piece || offset >= upload.size ||
        bytes.length !== Math.min(upload.piece, upload.size - offset) || upload.offsets.has(offset)) {
      throw new Error('Not a valid piece of a file.');
    }
    upload.offsets.add(offset);
    const job = upload.handle.write(bytes, 0, bytes.length, offset);
    upload.writes.add(job);
    try { await job; }
    catch (error) { upload.failed ??= hostError(error); throw upload.failed; }
    finally { upload.writes.delete(job); }
    return true;
  }

  async function end(record, id) {
    const own = uploads.get(record), upload = own?.get(id);
    if (!upload?.handle || upload.closed) throw new Error(GONE);
    await Promise.allSettled(upload.writes);
    if (upload.failed) throw upload.failed;
    if (upload.offsets.size !== Math.ceil(upload.size / upload.piece)) throw new Error('Not all of the file reached the host. Try again.');
    own.delete(id);
    upload.closed = true;
    let target = null, moved = false;
    try {
      await upload.handle.close();
      upload.handle = null;
      target = await reserve(upload.dir, upload.name);
      await renameSoon(upload.temp, target); // a scanner may hold the new file a moment
      moved = true;
      return target;
    } catch (error) {
      throw hostError(error);
    } finally {
      if (!moved) {
        await upload.handle?.close().catch(() => {});
        await fsp.unlink(upload.temp).catch(() => {});
        // A name reserved for a rename that failed.
        if (target) await fsp.unlink(target).catch(() => {});
      }
    }
  }

  async function cancel(record, id) {
    const own = uploads.get(record), upload = own?.get(id);
    if (!upload) return false;
    own.delete(id);
    await discard(upload);
    return true;
  }

  return {
    action(record, name, args) {
      const [id] = args;
      if (!validId(id)) throw new Error('Not an upload.');
      if (name === 'upload:begin') return begin(record, id, args[1], args[2], args[3], args[4]);
      if (name === 'upload:piece') return write(record, id, args[1], args[2]);
      if (name === 'upload:end') return end(record, id);
      if (name === 'upload:cancel') return cancel(record, id);
      throw new Error('Unknown upload action.');
    },
    // The session ended or the window closed: its unfinished uploads are removed.
    closeAll(record) {
      const own = uploads.get(record);
      uploads.delete(record);
      return Promise.all([...(own?.values() || [])].map(discard));
    },
    count: record => uploads.get(record)?.size || 0,
  };
}

// ---------------- the PC in control ----------------
function localError(error, file) {
  if (error?.code === 'ENOENT') return new Error(`${path.basename(file)} is no longer on this PC.`);
  if (['EACCES', 'EPERM', 'EBUSY'].includes(error?.code)) return new Error('Work can’t read that file. Another program may be using it.');
  return error;
}

// call(record, name, args) -> a call to the host. send(record, event): progress for that window's
// view, as for downloads, with upload: true.
function createUploads({ call, send, piece = PIECE }) {
  const running = new Map(); // id -> job

  async function run(id, job) {
    const { signal } = job.controller;
    const emit = patch => { if (!job.quiet) send(job.record, { id, name: job.name, upload: true, ...patch }); };
    const changed = () => new Error('The file changed on this PC while it was uploading. Try again.');
    const inflight = new Set();
    let handle = null, begun = false;
    try {
      let stat;
      try {
        handle = await fsp.open(job.file, 'r');
        stat = await handle.stat();
      } catch (error) { throw localError(error, job.file); }
      if (!stat.isFile()) throw new Error('Only files can be uploaded.');
      const size = stat.size;
      emit({ state: 'progress', received: 0, size });
      await call(job.record, 'upload:begin', [id, job.dir, job.name, size, piece]);
      begun = true;
      if (signal.aborted) return;
      let received = 0, lastReport = 0, failure = null;
      const started = Date.now();
      const report = force => {
        const now = Date.now();
        if (!force && now - lastReport < PROGRESS_MS) return;
        lastReport = now;
        emit({ state: 'progress', received, size });
      };
      const sendAt = async offset => {
        const length = Math.min(piece, size - offset);
        const buffer = Buffer.alloc(length);
        let read = 0;
        try {
          while (read < length) {
            const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
            if (!bytesRead) break;
            read += bytesRead;
          }
        } catch (error) { throw localError(error, job.file); }
        if (read !== length) throw changed();
        if (signal.aborted) return;
        await call(job.record, 'upload:piece', [id, offset, buffer.toString('base64')]);
        received += length;
        report(false);
      };
      const ahead = () => {
        const rate = received / Math.max(1, Date.now() - started); // bytes per ms
        return Math.max(1, Math.min(MAX_AHEAD, Math.floor(rate * AHEAD_MS / piece)));
      };
      const aborted = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      let next = 0;
      while (!signal.aborted && !failure && (next < size || inflight.size)) {
        while (!failure && next < size && inflight.size < ahead()) {
          const pending = sendAt(next).catch(error => { failure ??= error; }).finally(() => inflight.delete(pending));
          inflight.add(pending);
          next += piece;
        }
        if (inflight.size) await Promise.race([...inflight, aborted]);
      }
      await Promise.allSettled(inflight);
      if (signal.aborted) return;
      if (failure) throw failure;
      const after = await fsp.stat(job.file).catch(() => null);
      if (!after || after.size !== size || after.mtimeMs !== stat.mtimeMs) throw changed();
      report(true);
      const saved = await call(job.record, 'upload:end', [id]);
      begun = false; // the host has it, under its name
      emit({ state: 'done', received: size, size, path: saved });
    } catch (error) {
      if (!signal.aborted) emit({ state: 'failed', error: String(error?.message || error).slice(0, 300) });
    } finally {
      job.over = true; // done, failed or cancelled: a later Cancel says nothing more
      await Promise.allSettled(inflight);
      await handle?.close().catch(() => {});
      // The host removes what has come so far (it does so too when the session ends).
      if (begun) await call(job.record, 'upload:cancel', [id]).catch(() => {});
      // Running until the host has removed it, so a new upload or a check never sees it half gone.
      running.delete(id);
      job.done();
    }
  }

  return {
    // Starts an upload of this PC's file into a folder of the host; returns { id, name } at once.
    start(record, file, dir) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Choose a file on this PC to upload.');
      if (typeof dir !== 'string' || !dir) throw new Error('Choose a folder on the host.');
      let stat;
      try { stat = fs.statSync(file); } catch (error) { throw localError(error, file); }
      if (stat.isDirectory()) throw new Error(`${path.basename(file)} is a folder. Folders can’t be uploaded yet; upload the files inside.`);
      if ([...running.values()].filter(job => job.record === record).length >= MAX_RUNNING) {
        throw new Error(`${MAX_RUNNING} uploads are already running. Wait for one to finish.`);
      }
      const id = randomBytes(16).toString('hex');
      let done;
      const job = { record, file, dir, controller: new AbortController(), name: path.basename(file),
        finished: new Promise(resolve => { done = resolve; }) };
      job.done = done;
      running.set(id, job);
      run(id, job);
      return { id, name: job.name };
    },
    // Resolves once the host has been told to remove what it has.
    cancel(id) {
      const job = running.get(id);
      if (!job) return Promise.resolve(false);
      if (!job.over) {
        job.controller.abort();
        send(job.record, { id, name: job.name, upload: true, state: 'cancelled' });
      }
      return job.finished.then(() => true);
    },
    // A window that closes or stops controlling another PC: its uploads stop, without messages.
    cancelWindow(record) {
      const jobs = [...running.values()].filter(job => job.record === record);
      for (const job of jobs) { job.quiet = true; job.controller.abort(); }
      return Promise.all(jobs.map(job => job.finished));
    },
    running: () => running.size,
    // Resolves once that upload is over and no longer counts as running.
    whenOver: id => running.get(id)?.finished ?? Promise.resolve(),
  };
}

module.exports = { createUploadHost, createUploads, isUploadTemp, MAX_PIECE };
