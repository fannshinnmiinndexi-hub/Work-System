'use strict';
// Files in Work Remote's chat (src/remote/talk.js), either way (her ask, 2026-12-11: "send files from
// Work Remote's floating chat window, like WeChat"). A file is a line of the chat, with its name and
// size; it goes in pieces as uploads and downloads do (remote-upload.cjs, remote-download.cjs), and
// the other side saves it by itself in this PC's folder for Work Remote's files (Downloads, unless she
// chose another: the same folder as the PC in control's downloads). Only the PC in control calls the
// host, so:
//   from the PC in control: an upload into the host's folder (talk:upload:begin, piece, end, cancel);
//   from the host: a line offering it, which the PC in control fetches by its id (talk:piece), then
//   says it has it (talk:got). The host reads only the files it offered, whatever folder they're in,
//   and only while the session lasts.
// A file's line keeps its state on each side: sending or receiving (with progress), done, failed or
// cancelled; done on the sender's side means the other PC has it.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createUploadHost, createUploads } = require('./remote-upload.cjs');
const { createDownloads, safeName, MAX_RUNNING } = require('./remote-download.cjs');

const MAX_PIECE = 1024 * 1024;
const PROGRESS_MS = 200;
const MAX_FILES = 20; // chosen, dropped or pasted at once
const PASTE_MAX = 25 * 1024 * 1024;
const validId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const stamp = (d = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// call(record, name, args): a call to the host (on the PC in control). tell(record, line): a line to
// the PC in control (on the host). heard(record, line): a line on this side. changed(record, id,
// patch): a file line's new state on this side. folder(): where received files go. thumbnail(file):
// a small picture of an image file as a data URL, or null. temp: where pasted pictures are kept.
function createTalkFiles({ call, tell, heard, changed, folder, thumbnail = () => null, temp }) {
  const offers = new WeakMap(); // the host's: record -> Map(id -> { file, size })
  const progress = new Map(); // id -> { received, size, at }: the host's side of a transfer
  const waiting = new WeakMap(); // record -> [{ start, id }] beyond MAX_RUNNING at once
  const active = new WeakMap(); // record -> transfers started on this PC and not over

  // Transfers this PC starts go MAX_RUNNING at a time; the rest wait their turn (id: a file coming,
  // whose line is there already, so it can be cancelled while it waits). start() begins one and
  // returns a promise of its end: the next starts only once the last no longer counts as running.
  function turn(record, start, id = null) {
    const n = active.get(record) || 0;
    if (n >= MAX_RUNNING) {
      if (!waiting.has(record)) waiting.set(record, []);
      waiting.get(record).push({ start, id });
      return;
    }
    active.set(record, n + 1);
    let ends;
    try { ends = start(); } catch (error) { over(record); throw error; }
    Promise.resolve(ends).catch(() => {}).finally(() => over(record));
  }
  function over(record) {
    active.set(record, Math.max(0, (active.get(record) || 1) - 1));
    const next = waiting.get(record)?.shift();
    if (next) {
      try { turn(record, next.start, next.id); }
      catch (error) { if (next.id) changed(record, next.id, { state: 'failed', error: String(error.message || error).slice(0, 300) }); }
    }
  }
  const tellChange = (record, id, event, extra = {}) => {
    const patch = { state: event.state, ...extra };
    if (event.state === 'progress') Object.assign(patch, { received: event.received, size: event.size });
    if (event.state === 'failed') patch.error = String(event.error || 'It didn’t go through.').slice(0, 300);
    changed(record, id, patch);
  };

  // ---------------- the PC in control ----------------
  const uploads = createUploads({
    call: (record, name, args) => call(record, 'talk:' + name, args),
    send(record, event) { tellChange(record, event.id, event); },
  });
  const downloads = createDownloads({
    fetch: (record, id, offset, length) => call(record, 'talk:piece', [id, offset, length]),
    folder,
    send(record, event) {
      if (event.state === 'done') {
        tellChange(record, event.id, event, { path: event.path, thumb: thumbnail(event.path) });
        call(record, 'talk:got', [event.id, true]).catch(() => {});
      } else {
        tellChange(record, event.id, event);
        if (event.state === 'failed' || event.state === 'cancelled') call(record, 'talk:got', [event.id, false, event.state === 'failed' ? event.error : 'cancelled']).catch(() => {});
      }
    },
  });
  // A line from the host with a file: saved here by itself.
  function fetch(record, file) {
    if (!validId(file?.id)) return;
    turn(record, () => { downloads.start(record, file.id, { name: file.name, id: file.id }); return downloads.whenOver(file.id); }, file.id);
  }

  // ---------------- the host ----------------
  const uploadHost = createUploadHost({ root: () => folder() });
  const offered = record => { let m = offers.get(record); if (!m) offers.set(record, m = new Map()); return m; };
  function moved(record, id, received, size) {
    const p = progress.get(id) || { at: 0 };
    p.received = Math.max(p.received || 0, received);
    p.size = size;
    progress.set(id, p);
    const now = Date.now();
    if (now - p.at < PROGRESS_MS) return;
    p.at = now;
    changed(record, id, { state: 'progress', received: p.received, size });
  }
  async function readOffered(record, id, offset, length) {
    const offer = offers.get(record)?.get(id);
    if (!offer) throw new Error('That file is no longer offered.');
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_PIECE) {
      throw new Error('Not a valid piece of a file.');
    }
    let handle;
    try { handle = await fsp.open(offer.file, 'r'); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('That file is no longer on the other PC.');
      throw new Error('The other PC can’t read that file. Another program may be using it.');
    }
    try {
      const stat = await handle.stat();
      const wanted = Math.max(0, Math.min(length, stat.size - offset));
      const buffer = Buffer.alloc(wanted);
      let read = 0;
      while (read < wanted) {
        const { bytesRead } = await handle.read(buffer, read, wanted - read, offset + read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      moved(record, id, offset + read, stat.size);
      return { data: buffer.subarray(0, read).toString('base64'), size: stat.size, modified: stat.mtimeMs };
    } finally { await handle.close(); }
  }
  // The PC in control's calls about files, on the host.
  async function hostAction(record, name, args) {
    const [id] = args;
    if (!validId(id)) throw new Error('Not a file of this chat.');
    if (name === 'talk:upload:begin') {
      const [, , fileName, size, piece] = args;
      const dir = folder();
      await fsp.mkdir(dir, { recursive: true }).catch(() => {});
      await uploadHost.action(record, 'upload:begin', [id, dir, fileName, size, piece]);
      heard(record, { side: 'control', at: Date.now(), file: { id, name: safeName(fileName), size, state: 'progress', received: 0 } });
      progress.set(id, { received: 0, size, at: Date.now() });
      return true;
    }
    if (name === 'talk:upload:piece') {
      await uploadHost.action(record, 'upload:piece', args);
      const p = progress.get(id);
      if (p) moved(record, id, (p.received || 0) + Buffer.byteLength(String(args[2]), 'base64'), p.size);
      return true;
    }
    if (name === 'talk:upload:end') {
      const saved = await uploadHost.action(record, 'upload:end', [id]);
      progress.delete(id);
      changed(record, id, { state: 'done', path: saved, thumb: thumbnail(saved) });
      return path.basename(saved); // the host's folders stay its own
    }
    if (name === 'talk:upload:cancel') {
      const had = await uploadHost.action(record, 'upload:cancel', [id]);
      if (had) { progress.delete(id); changed(record, id, { state: 'cancelled' }); }
      return had;
    }
    if (name === 'talk:piece') return readOffered(record, id, args[1], args[2]);
    if (name === 'talk:got') {
      progress.delete(id);
      offers.get(record)?.delete(id); // read once: the offer ends
      const why = typeof args[2] === 'string' ? args[2].slice(0, 300) : '';
      changed(record, id, args[1] === true ? { state: 'done' } : why === 'cancelled' ? { state: 'cancelled' } : { state: 'failed', error: why || 'The other PC didn’t get it.' });
      return true;
    }
    throw new Error('Unknown chat file action.');
  }

  // ---------------- either side ----------------
  // Files of this PC into the chat: on the host, offered; on the PC in control, uploaded.
  function send(record, side, files) {
    if (!Array.isArray(files) || !files.length) return [];
    const sent = [];
    for (const file of files.slice(0, MAX_FILES)) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
      let stat;
      try { stat = fs.statSync(file); } catch { throw new Error(`${path.basename(file)} is no longer on this PC.`); }
      if (stat.isDirectory()) throw new Error(`${path.basename(file)} is a folder. Send the files inside it.`);
      if (!stat.isFile()) continue;
      const name = path.basename(file);
      if (side === 'host') {
        const id = randomBytes(16).toString('hex');
        offered(record).set(id, { file, size: stat.size });
        const line = { side: 'host', at: Date.now(), file: { id, name, size: stat.size } };
        heard(record, { ...line, file: { ...line.file, state: 'progress', received: 0, local: file, thumb: thumbnail(file) } });
        tell(record, line);
        sent.push(id);
      } else {
        // The id is the upload's (made in createUploads.start), so the line comes once it has one.
        turn(record, () => {
          const { id } = uploads.start(record, file, 'talk');
          heard(record, { side: 'control', at: Date.now(), file: { id, name, size: stat.size, state: 'progress', received: 0, local: file, thumb: thumbnail(file) } });
          sent.push(id);
          return uploads.whenOver(id);
        });
      }
    }
    return sent;
  }
  // A picture pasted into the chat (a screenshot has no file): kept in temp, then sent as a file.
  async function paste(record, side, data, type) {
    if (typeof data !== 'string' || !data || data.length > Math.ceil(PASTE_MAX / 3) * 4) throw new Error('That picture is too big to paste. Send it as a file.');
    const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp' }[type] || '.png';
    await fsp.mkdir(temp, { recursive: true });
    let file = path.join(temp, `Pasted image ${stamp()}${ext}`);
    for (let i = 1; fs.existsSync(file); i++) file = path.join(temp, `Pasted image ${stamp()} (${i})${ext}`);
    await fsp.writeFile(file, Buffer.from(data, 'base64'));
    return send(record, side, [file]);
  }
  // Stops a file going or coming; the other side is told by the transfer itself.
  async function cancel(record, side, id) {
    if (!validId(id)) return false;
    if (side === 'host') {
      const had = offers.get(record)?.delete(id) || await uploadHost.action(record, 'upload:cancel', [id]).catch(() => false);
      if (had) { progress.delete(id); changed(record, id, { state: 'cancelled' }); }
      return !!had;
    }
    const list = waiting.get(record), at = list ? list.findIndex(w => w.id === id) : -1;
    if (at >= 0) { // a file coming that hadn't started
      list.splice(at, 1);
      changed(record, id, { state: 'cancelled' });
      call(record, 'talk:got', [id, false, 'cancelled']).catch(() => {});
      return true;
    }
    return (await uploads.cancel(id)) || (await downloads.cancel(id));
  }
  // The session ended or the window closed: what was going stops; offers end.
  function closeAll(record) {
    offers.delete(record);
    waiting.delete(record);
    active.delete(record);
    return Promise.all([uploadHost.closeAll(record), uploads.cancelWindow(record), downloads.cancelWindow(record)]);
  }

  return { send, paste, cancel, fetch, hostAction, closeAll };
}

module.exports = { createTalkFiles, validId };
