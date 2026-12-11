'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_BYTES = 32 * 1024 * 1024;

// Claude treats a bracketed-pasted PNG path as an image drop. Keep the file
// in the user's temp folder just long enough for the CLI to open it.
// save(item): a clipboard item of this PC. saveBytes(bytes): a PNG of Work Chat's message, or one
// sent by the PC that controls this one through Work Remote. Both refuse anything but a PNG, and keep
// at most `files` at once, `bytes` in all: a terminal's paste is one image, but a Chat message can
// hold many (her report, 2026-12-11: with 8 at most, a message's 9th image was "Couldn't attach",
// and every send in the next minute failed while the first 8 still waited out their minute).
function pasteImages({ dir = os.tmpdir(), lifetime = 60000, files = 8, bytes: budget = Infinity } = {}) {
  const live = new Map(); // file -> { timer, size }
  let closed = false, pending = 0, held = 0; // held: the bytes of the files kept and being written
  const usable = () => !closed && live.size + pending < files && !/[\x00-\x1f"]/.test(dir);
  async function save(item) {
    if (!usable()) return null;
    pending++;
    try {
      const blob = await item.getType('image/png');
      if (closed || !blob.size || blob.size > MAX_BYTES) return null;
      return await write(Buffer.from(await blob.arrayBuffer()));
    } finally { pending--; }
  }
  async function saveBytes(bytes) {
    if (!usable()) return null;
    pending++;
    try { return await write(bytes); }
    finally { pending--; }
  }
  async function write(bytes) {
    if (closed || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES || !bytes.subarray(0, PNG.length).equals(PNG)) return null;
    if (held + bytes.length > budget) return null;
    const size = bytes.length;
    held += size;
    const file = path.join(dir, 'work-paste-' + randomUUID() + '.png');
    let created = false;
    try {
      const handle = await fs.promises.open(file, 'wx', 0o600);
      created = true;
      try { await handle.writeFile(bytes); }
      finally { await handle.close(); }
      if (closed) return null;
      live.set(file, { timer: setTimeout(() => discard(file), lifetime).unref(), size });
      return file;
    } finally {
      if (!live.has(file)) {
        held -= size;
        if (created) await fs.promises.unlink(file).catch(() => {});
      }
    }
  }
  function discard(file) {
    const kept = live.get(file);
    if (!kept) return;
    clearTimeout(kept.timer);
    live.delete(file);
    held -= kept.size;
    try { fs.unlinkSync(file); } catch {}
  }
  return { save, saveBytes, close() { closed = true; for (const file of live.keys()) discard(file); } };
}

module.exports = { pasteImages, PNG };
