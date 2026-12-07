'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_BYTES = 32 * 1024 * 1024;

// Claude treats a bracketed-pasted PNG path as an image drop. Keep the file
// in the user's temp folder just long enough for the CLI to open it.
// save(item): a clipboard item of this PC. saveBytes(bytes): a PNG sent by the PC that controls
// this one through Work Remote. Both keep at most 8 files at once and refuse anything but a PNG.
function pasteImages({ dir = os.tmpdir(), lifetime = 60000 } = {}) {
  const live = new Map();
  let closed = false, pending = 0;
  const usable = () => !closed && live.size + pending < 8 && !/[\x00-\x1f"]/.test(dir);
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
    const file = path.join(dir, 'work-paste-' + randomUUID() + '.png');
    let created = false;
    try {
      const handle = await fs.promises.open(file, 'wx', 0o600);
      created = true;
      try { await handle.writeFile(bytes); }
      finally { await handle.close(); }
      if (closed) return null;
      live.set(file, setTimeout(() => discard(file), lifetime).unref());
      return file;
    } finally {
      if (created && !live.has(file)) await fs.promises.unlink(file).catch(() => {});
    }
  }
  function discard(file) {
    clearTimeout(live.get(file));
    live.delete(file);
    try { fs.unlinkSync(file); } catch {}
  }
  return { save, saveBytes, close() { closed = true; for (const file of live.keys()) discard(file); } };
}

module.exports = { pasteImages, PNG };
