'use strict';
// Reading a workspace file piece by piece, for Work Remote: downloads to the PC in control, and
// the previews streamed to it. Only files inside the window's folder; one piece at a time, so a
// large file is never held whole.
const fs = require('node:fs');
const path = require('node:path');

const MAX_PIECE = 1024 * 1024;

const within = (child, parent) => {
  const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase();
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

// { data (base64), size, modified }: up to length bytes from offset, with the file's size and
// change time, so the reader sees if the file changes between pieces.
async function readPiece(root, file, offset, length) {
  if (typeof root !== 'string' || !root || typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Not a file in this folder.');
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_PIECE) {
    throw new Error('Not a valid piece of a file.');
  }
  // Both through realpath: a link inside the folder may not lead out of it.
  let realRoot, real, handle;
  try {
    [realRoot, real] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(file)]);
    if (!within(real, realRoot)) throw new Error('Not a file in this folder.');
    handle = await fs.promises.open(real, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('That file is no longer on the host.');
    if (['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw new Error('The host can’t read that file. Another program may be using it.');
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Only files can be downloaded.');
    const wanted = Math.max(0, Math.min(length, stat.size - offset));
    const buffer = Buffer.alloc(wanted);
    let read = 0;
    while (read < wanted) {
      const { bytesRead } = await handle.read(buffer, read, wanted - read, offset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    return { data: buffer.subarray(0, read).toString('base64'), size: stat.size, modified: stat.mtimeMs };
  } finally {
    await handle.close();
  }
}

module.exports = { readPiece, MAX_PIECE };
