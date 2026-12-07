'use strict';
// Previews on the PC in control: the host's images, video, audio and PDFs reach Work's page
// through the work-remote-file: scheme, read piece by piece from the host as the page asks for
// them. Video and audio ask for byte ranges, so playback starts before the whole file has come,
// and a seek asks only for the pieces it needs. Nothing is written to this PC's disk.
//
// A URL is work-remote-file://<token>/<path, base64url>/<name>. The token is made per window and
// session and dropped when the session ends, so no other page can guess a URL, and an old one
// leads nowhere. Only the kinds of file below are served, each with its own type.
const { randomBytes } = require('node:crypto');

const SCHEME = 'work-remote-file';
// For protocol.registerSchemesAsPrivileged (src/runtime.cjs makes the one call for the whole app).
const PRIVILEGED = { scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } };
const PIECE = 192 * 1024; // as for downloads: one crosses a slow tunnel well inside a call's 15 s
const AHEAD = 3; // pieces on their way while the page reads

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  pdf: 'application/pdf',
};
// Pages: the host's local HTML in the browser panel of the PC in control, with what it loads.
const PAGE_TYPES = {
  ...TYPES, html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  xml: 'application/xml', wasm: 'application/wasm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', avif: 'image/avif',
};
const extension = file => String(file).split(/[\\/]/).pop().split('.').pop().toLowerCase();
const typeOf = (file, types = TYPES) => types[extension(file)] || null;

const text = (status, message, extra = {}) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extra } });

// fetch(record, file, offset, length) -> { data (base64), size, modified }, from the host.
// alive(record): the window still controls the host.
// root(record), for pages: the host's folder. Their addresses are then paths under it
// (work-remote-file://<token>/dir/page.html), so a page's relative links resolve as on disk.
function createPreviews({ fetch, alive, piece = PIECE, types = TYPES, root = null }) {
  const tokens = new Map(); // token -> record
  const byRecord = new Map(); // record -> token
  const separator = folder => (folder.includes('\\') ? '\\' : '/');
  // The host's file for an address's path, or '' when it isn't one.
  function fileFor(record, url) {
    if (!root) {
      const encoded = url.pathname.split('/')[1] || '';
      return /^[A-Za-z0-9_-]+$/.test(encoded) ? Buffer.from(encoded, 'base64url').toString('utf8') : '';
    }
    const folder = root(record);
    if (!folder) return '';
    let parts;
    try { parts = url.pathname.split('/').slice(1).map(decodeURIComponent); } catch { return ''; }
    if (parts.at(-1) === '') parts[parts.length - 1] = 'index.html';
    if (!parts.length || parts.some(p => !p || p === '.' || p === '..' || /[\\/:\x00]/.test(p))) return '';
    return folder.replace(/[\\/]+$/, '') + separator(folder) + parts.join(separator(folder));
  }
  const tokenFor = record => {
    let token = byRecord.get(record);
    if (!token) {
      token = randomBytes(16).toString('hex');
      tokens.set(token, record);
      byRecord.set(record, token);
    }
    return token;
  };

  // The pieces from start to end (inclusive) as a stream; a few are fetched ahead.
  function body(record, file, start, end, first) {
    let next = start, stopped = false;
    const queue = [];
    const fill = () => {
      while (!stopped && queue.length < AHEAD && next <= end) {
        const offset = next, length = Math.min(piece, end - next + 1);
        next += length;
        const part = fetch(record, file, offset, length).then(part => {
          if (!part || typeof part.data !== 'string' || part.size !== first.size || part.modified !== first.modified) {
            throw new Error('The file changed on the host.');
          }
          const bytes = Buffer.from(part.data, 'base64');
          if (bytes.length !== length) throw new Error('The file changed on the host.');
          return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
        });
        part.catch(() => {}); // a stream cancelled meanwhile never reads it
        queue.push(part);
      }
    };
    return new ReadableStream({
      async pull(controller) {
        fill();
        if (!queue.length) return controller.close();
        try {
          controller.enqueue(await queue.shift());
          if (next > end && !queue.length) controller.close();
        } catch (error) {
          stopped = true;
          queue.length = 0;
          controller.error(error);
        }
      },
      cancel() { stopped = true; queue.length = 0; },
    });
  }

  async function handle(request) {
    let url;
    try { url = new URL(request.url); } catch { return text(400, 'Bad address.'); }
    const record = tokens.get(url.hostname);
    if (!record || !alive(record)) return text(404, 'This preview is no longer available.');
    if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Only GET.');
    const file = fileFor(record, url);
    const type = file && typeOf(file, types);
    if (!type) return text(404, file ? 'This kind of file isn’t previewed.' : 'Not a file in this folder.');
    let first;
    try { first = await fetch(record, file, 0, 0); }
    catch (error) { return text(404, String(error?.message || error)); }
    if (!first || !Number.isSafeInteger(first.size) || first.size < 0) return text(502, 'The host sent no file.');
    const size = first.size;
    let start = 0, end = size - 1, status = 200;
    const range = request.headers.get('range');
    const parts = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (parts && (parts[1] || parts[2])) {
      if (parts[1]) { start = Number(parts[1]); end = parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1; }
      else { start = Math.max(0, size - Number(parts[2])); end = size - 1; }
      if (start >= size || start > end) return text(416, 'Outside the file.', { 'Content-Range': `bytes */${size}` });
      status = 206;
    }
    const length = size ? end - start + 1 : 0;
    const headers = { 'Content-Type': type, 'Content-Length': String(length), 'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (request.method === 'HEAD' || !length) return new Response(null, { status, headers });
    return new Response(body(record, file, start, end, first), { status, headers });
  }

  return {
    handle,
    // The address of a host's file for this window; null for a kind that isn't previewed, or (for
    // pages) a file outside the host's folder.
    url(record, file) {
      if (typeof file !== 'string' || !file || !typeOf(file, types)) return null;
      if (!root) {
        const name = encodeURIComponent(file.split(/[\\/]/).pop());
        return `${SCHEME}://${tokenFor(record)}/${Buffer.from(file, 'utf8').toString('base64url')}/${name}`;
      }
      const folder = root(record)?.replace(/[\\/]+$/, '');
      const inside = folder && file.toLowerCase().startsWith(folder.toLowerCase()) && /^[\\/]/.test(file.slice(folder.length));
      if (!inside) return null;
      const parts = file.slice(folder.length + 1).split(/[\\/]/);
      return `${SCHEME}://${tokenFor(record)}/${parts.map(encodeURIComponent).join('/')}`;
    },
    // The host's file behind one of this window's addresses, or null: for the address bar.
    file(record, address) {
      let url;
      try { url = new URL(address); } catch { return null; }
      if (url.protocol !== SCHEME + ':' || tokens.get(url.hostname) !== record) return null;
      return fileFor(record, url) || null;
    },
    // The session ended: its addresses lead nowhere from now on.
    forget(record) {
      const token = byRecord.get(record);
      if (!token) return;
      byRecord.delete(record);
      tokens.delete(token);
    },
  };
}

module.exports = { createPreviews, typeOf, SCHEME, PRIVILEGED, PAGE_TYPES };
