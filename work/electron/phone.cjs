'use strict';
// Work Chat Android, on the PC's side: a small web server on the home network, on only while Settings ›
// Remote has Work Chat Android on. Every address carries a secret (kept until she turns it off), so a
// device on the same network without the QR code gets nothing. One port, two ways in:
//   plain http, with the code (the address the QR code opens in the phone's browser):
//     /chat-android/<code>/          the download page: the app, and "Open in Work Chat"
//     /chat-android/<code>/hello     what this PC is (its name, Work's version), for an app to update
//   https, with this PC's own certificate (phone-cert.cjs) and the key (2.6.40, her ask: encryption):
//     /chat-android/<key>/hello      the app's check that it reaches this PC
//     /chat-android/<key>/app/       Work Chat itself: Work's own interface (dist-renderer), started by
//                                    phone-bridge.js once the WebSocket is open; with file and upload
//     /chat-android/<key>/sign-in    POST an account's name and password: a token for this phone (2.6.44)
//     /chat-android/<key>/ws?t=<token> the WebSocket that carries window.cw between the phone and this PC
// The key and the certificate's fingerprint go to the phone in the QR code's fragment (after #), which
// a browser never sends: they cross no network. The download page hands them to the app, which then
// trusts this certificate only (android/src/.../Line.java). Plain http carries nothing of hers.
// The key comes from the pair code's seed (phone-pair.cjs), so a phone given the code instead of the
// QR code finds the same way in. Either way Chat needs an account's sign-in (phone-accounts.cjs).
// What a phone may do and see is main.cjs's (opts.link); this file is only the way there.
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { makeCert, fingerprintOf } = require('./phone-cert.cjs');
const pair = require('./phone-pair.cjs');
const { cleanSignal, DIRECT_WAIT } = require('./remote-service.cjs');

const PORT = 8871;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 48 * 1024 * 1024; // a picture attached on the phone travels as base64 in one message
let server = null, port = 0, code = '', key = '', seed = '', tls = null, fp = '', apkPath = '', version = '', appDir = '', link = null, join = null;
// Work Remote's direct links (remote-direct.cjs) and the STUN servers its Connection settings give, or
// null when this PC takes no direct links (main.cjs).
let direct = null, directStun = () => null;
const sockets = new Set(); // the WebSockets
const conns = new Set();   // every connection, ended when Work Chat Android goes off
const SECRET = /^[0-9a-f]{32}$/;

// The LAN addresses a phone can reach: IPv4, not loopback, link-local or Clash's fake-IP range.
function addresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\.|^198\.1[89]\./.test(a.address)) continue;
      out.push({ name, address: a.address });
    }
  }
  // Home networks first (192.168, 10, 172.16–31), then the rest (EasyTier's and others).
  const home = (ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  return out.sort((a, b) => Number(home(b.address)) - Number(home(a.address)));
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:32px 20px;background:#faf9f5;color:#1f1e1d}
@media (prefers-color-scheme:dark){body{background:#262624;color:#ece9e1}.note{color:#a6a39a}}
h1{font-size:22px;font-weight:600;margin:0 0 8px}.note{color:#6b6a65;font-size:14px}
a.btn{display:block;margin:24px 0;padding:14px;border-radius:12px;background:#c96442;color:#fff;text-align:center;text-decoration:none;font-weight:600}
</style></head><body>${body}</body></html>`;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.aff': 'text/plain; charset=utf-8', '.dic': 'text/plain; charset=utf-8' };
const zipped = new Map(); // file -> { mtime, body }: the app's files, gzipped once

// Work's own page for the phone: its module script waits for the bridge (phone-bridge.js), which
// opens the WebSocket, gets this PC's Chat state and then starts the app. The page may talk to this PC.
function appIndex() {
  let html = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8');
  const entry = /<script type="module" crossorigin src="([^"]+)"><\/script>/.exec(html);
  if (!entry) throw new Error('Work’s page has no entry script.');
  html = html.replace(entry[0], `<script>window.__phoneEntry = ${JSON.stringify(entry[1])};</script><script src="phone-bridge.js"></script>`)
    .replace("default-src 'self'", "connect-src 'self' ws: wss:; default-src 'self'")
    .replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content" />');
  return html;
}

function sendFile(req, res, file, cache) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end(); }
  if (!st.isFile()) { res.writeHead(404); return res.end(); }
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Cache-Control': cache ? 'max-age=31536000, immutable' : 'no-store' };
  const text = /^text\/|javascript|json|svg|wasm/.test(type);
  if (text && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    let z = zipped.get(file);
    if (!z || z.mtime !== st.mtimeMs) zipped.set(file, z = { mtime: st.mtimeMs, body: zlib.gzipSync(fs.readFileSync(file)) });
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': z.body.length });
    return res.end(z.body);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  fs.createReadStream(file).pipe(res);
}

// The download page's "Open in Work Chat": the app's link, made on the phone from the QR code's
// fragment (#k=<key>&f=<fingerprint>, and the network's n, s, a, p, peers), which never left it.
const CONNECT = `<script>
(() => {
  const f = new URLSearchParams(location.hash.slice(1)), a = document.getElementById('connect');
  if (!f.get('k') || !f.get('f')) { a.remove(); document.getElementById('scan').hidden = false; return; }
  const q = new URLSearchParams({ u: 'https://' + location.host + location.pathname.replace(/[^/]+\\/$/, '') + f.get('k') + '/', f: f.get('f'), d: location.origin + location.pathname });
  for (const n of ['n', 's', 'a', 'p', 'peers']) if (f.get(n)) q.set(n, f.get(n));
  a.href = 'workchat://connect?' + q;
})();
</script>`;

function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean); // chat-android/<code or key>/...
  const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  const secure = !!req.socket.encrypted;
  if (parts[0] !== 'chat-android' || !code || parts[1] !== (secure ? key : code)) return send(404, 'text/plain', 'Not found');
  if (parts.some((p) => p === '..' || p.includes('\\') || p.includes('\0'))) return send(404, 'text/plain', 'Not found');
  const what = parts[2] || '';
  // What this PC is: over https, for Chat; over http, for an app to see there's an update (not Chat).
  if (what === 'hello') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    // Over https also this PC's home addresses and its network's nodes: a phone that came in by the
    // pair code (through EasyTier) tries the Wi-Fi first next time (Line.java).
    return res.end(JSON.stringify({ app: 'work-chat', pc: os.hostname(), version, chat: secure && !!(link && appDir),
      ...(secure ? { signIn: true, lan: addresses().map((a) => a.address).slice(0, 6), port, peers: join?.peers || [] } : {}) }));
  }
  if (!secure) {
    if (what === '' && parts.length === 2) {
      const ready = apkPath && fs.existsSync(apkPath);
      return send(200, 'text/html; charset=utf-8', page('Work Chat Android', `<h1>Work Chat Android</h1>
<div class="note">From ${esc(os.hostname())}, Work ${esc(version)}.</div>
${ready ? `<a class="btn" href="Work-Chat-${esc(version)}.apk" download>Download the app</a>
<div class="note">Android asks once to allow installing apps from your browser. Allow it, then open the file.</div>
<a class="btn" id="connect" style="background:#5a5955" href="#">Open in Work Chat</a>
<div class="note">Installed already? This connects the app to this PC, encrypted. The app shows a check code: it must match the one under the QR code on the PC. Download and connect only on a Wi-Fi you trust, such as your home’s; elsewhere, pair with the pair code.</div>
<div class="note" id="scan" hidden>To connect the app, scan the code in Work Chat › Settings › Remote with the phone’s camera.</div>${CONNECT}`
    : '<p>This Work has no Work Chat Android app to give yet.</p>'}`));
    }
    if (what === `Work-Chat-${version}.apk` && apkPath && fs.existsSync(apkPath)) {
      const size = fs.statSync(apkPath).size;
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': size,
        'Content-Disposition': `attachment; filename="Work-Chat-${version}.apk"`, 'Cache-Control': 'no-store' });
      return fs.createReadStream(apkPath).pipe(res);
    }
    return send(404, 'text/plain', 'Not found');
  }
  // The app's update, over the same encrypted line as Chat (her ask, 2026-12-07: "work the same as
  // how chat is connected"), so it comes wherever the phone is, through EasyTier too.
  if (what === `Work-Chat-${version}.apk` && parts.length === 3 && apkPath && fs.existsSync(apkPath)) {
    const size = fs.statSync(apkPath).size;
    res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': size,
      'Content-Disposition': `attachment; filename="Work-Chat-${version}.apk"`, 'Cache-Control': 'no-store' });
    return fs.createReadStream(apkPath).pipe(res);
  }
  if (what === 'sign-in' && parts.length === 3 && link?.signIn) return signIn(req, res);
  if (what === 'app' && appDir && link) {
    const rest = parts.slice(3);
    if (!url.pathname.endsWith('/') && !rest.length) { res.writeHead(301, { Location: url.pathname + '/' + url.search }); return res.end(); }
    if (!rest.length || rest.join('/') === 'index.html') {
      try { return send(200, 'text/html; charset=utf-8', appIndex()); } catch (e) { return send(500, 'text/plain', e.message); }
    }
    if (rest.length === 1 && rest[0] === 'phone-bridge.js') return sendFile(req, res, path.join(__dirname, 'phone-bridge.js'), false);
    // A file of the phone's folder, shown (a picture, a video) or downloaded; and one uploaded into it.
    // Each asks with the phone's own key (phone-link.cjs connect), kept only while its socket is open.
    if (rest.length === 1 && rest[0] === 'file') return fileOut(req, res, url);
    if (rest.length === 1 && rest[0] === 'upload') return fileIn(req, res, url);
    if (rest[0] === 'assets') return sendFile(req, res, path.join(appDir, ...rest), true);
    return send(404, 'text/plain', 'Not found');
  }
  return send(404, 'text/plain', 'Not found');
}

// POST {account, password, phone}: { token, account } for this phone, or { error } (401 wrong, 429 wait).
function signIn(req, res) {
  const answer = (status, body) => { if (!res.headersSent) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); } };
  if (req.method !== 'POST') return answer(405, { error: 'POST only.' });
  if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return answer(403, { error: 'Not from the app.' });
  let body = '', big = false;
  req.setEncoding('utf8');
  req.on('data', (c) => { body += c; if (body.length > 8192) { big = true; req.destroy(); } });
  req.on('end', async () => {
    if (big) return;
    let m;
    try { m = JSON.parse(body); } catch { return answer(400, { error: 'Not a sign-in.' }); }
    try { answer(200, await link.signIn(String(m?.account ?? ''), String(m?.password ?? ''), String(m?.phone ?? ''))); }
    catch (e) { answer(e.code === 'wait' ? 429 : e.code === 'wrong' ? 401 : 500, { error: String(e?.message || e), wait: e.wait }); }
  });
}

// ---------- files to and from the phone ----------
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;
const UPLOAD_TEMP = '.work-upload-';
const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
// The name in a header, as RFC 6266 has it (a plain fallback, then the real one).
const disposition = (kind, name) => `${kind}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

function fileOut(req, res, url) {
  const file = link?.file?.(url.searchParams.get('k') || '', url.searchParams.get('p') || '');
  let st;
  try { st = file && fs.statSync(file); } catch {}
  if (!st?.isFile()) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); }
  const name = path.basename(file);
  const download = url.searchParams.has('dl');
  // Shown in the page: only what a page shows as itself (pictures, sound, video, PDFs, text); the
  // rest only downloads, so no file of hers runs as a page here.
  const type = download ? 'application/octet-stream' : MEDIA[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': disposition(download || type === 'application/octet-stream' ? 'attachment' : 'inline', name),
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox" };
  // Video and sound ask for pieces as they play (one range).
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = st.size - 1, status = 200;
  if (range && st.size) {
    start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (!(start <= end && start < st.size)) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = st.size ? end - start + 1 : 0;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !st.size) return res.end();
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

// PUT …/app/upload?k=<key>&d=<folder>&n=<name>: the body is the file. It goes in beside a free name
// (as "name (2).ext" when one is there), written to a part file first, so a broken upload leaves nothing.
function fileIn(req, res, url) {
  const answer = (status, body) => { if (!res.headersSent) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); } };
  if (req.method !== 'PUT') return answer(405, { error: 'PUT only.' });
  if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return answer(403, { error: 'Not from the app.' });
  const dir = link?.folder?.(url.searchParams.get('k') || '', url.searchParams.get('d') || '');
  const raw = String(url.searchParams.get('n') || '').normalize('NFC');
  const name = path.basename(raw.replace(/[\\/]/g, '_')).replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 200);
  const size = Number(req.headers['content-length']);
  if (!dir || !name || name === '.' || name === '..') return answer(403, { error: 'Not into that folder.' });
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_UPLOAD) return answer(413, { error: 'Too large.' });
  let st;
  try { st = fs.statSync(dir); } catch {}
  if (!st?.isDirectory()) return answer(404, { error: 'That folder isn’t there any more.' });
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let target = path.join(dir, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${stem} (${i})${ext}`);
  const part = path.join(dir, `${UPLOAD_TEMP}${crypto.randomBytes(6).toString('hex')}`); // hidden from Files and its watcher (remote-upload.cjs)
  const out = fs.createWriteStream(part, { flags: 'wx' });
  let got = 0, failed = false;
  const fail = (status, error) => { if (failed) return; failed = true; out.destroy(); fs.rm(part, { force: true }, () => {}); answer(status, { error }); };
  req.on('data', (chunk) => { got += chunk.length; if (got > size) { fail(413, 'More than it said.'); req.destroy(); } });
  req.on('aborted', () => fail(400, 'The upload broke off.'));
  out.on('error', (e) => fail(500, e.message));
  out.on('finish', () => {
    if (failed) return;
    if (got !== size) return fail(400, 'The upload broke off.');
    // Its final name, unless another came meanwhile.
    let final = target;
    for (let i = 2; fs.existsSync(final); i++) final = path.join(dir, `${stem} (${i})${ext}`);
    fs.rename(part, final, (e) => (e ? fail(500, e.message) : answer(200, { path: final, size: got })));
  });
  req.pipe(out);
}

// ---------- the WebSocket (RFC 6455, text frames only) ----------
// Compressed both ways when the phone offers it (RFC 7692 permessage-deflate, each message on its own):
// a conversation's transcript is mostly text and shrinks several times, which matters through
// EasyTier on mobile data (her report, 2026-12-07: switching took minutes). Small messages (a
// terminal's keystrokes) go as they are.
const DEFLATE_FROM = 600;
const TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
function frame(text, deflate = false) {
  let body = Buffer.from(text, 'utf8');
  let first = 0x81;
  if (deflate && body.length >= DEFLATE_FROM) {
    const z = zlib.deflateRawSync(body, { level: 6, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    body = z.subarray(z.length - 4).equals(TAIL) ? z.subarray(0, z.length - 4) : z;
    first = 0xc1; // RSV1: compressed
  }
  const n = body.length;
  const head = n < 126 ? Buffer.from([first, n]) : n < 65536 ? Buffer.from([first, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) { head[0] = first; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, body]);
}

function upgrade(req, socket) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  const wsKey = req.headers['sec-websocket-key'];
  // Only the app's own page, over https from this PC's address: another page the phone opens can't reach in.
  const origin = req.headers.origin;
  const fromApp = !origin || origin === `https://${req.headers.host}`;
  if (!socket.encrypted || parts[0] !== 'chat-android' || !code || parts[1] !== key || parts[2] !== 'ws' || parts.length !== 3 || !wsKey || !fromApp || !link) {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
  const deflate = /(^|,)\s*permessage-deflate\s*(;|,|$)/i.test(String(req.headers['sec-websocket-extensions'] || ''));
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n`
    + (deflate ? 'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n' : '') + '\r\n');
  socket.setNoDelay(true);
  sockets.add(socket);
  let buf = Buffer.alloc(0), parts2 = [], packed = false, closed = false, session = null, alive = Date.now();
  const queue = []; // messages that came before the session was ready
  // The direct link, Work Remote's way (remote-service.cjs tryDirect). This socket reaches the PC
  // straight on the same Wi-Fi only if Windows Firewall lets Work in on it; else, and away from home,
  // it comes through EasyTier, through shared nodes when no direct way is found (her phone on its
  // own hotspot, 2026-12-10: about 70 KB/s, a conversation's 1 MB in 5.5 s). So, once signed in, the
  // phone offers a WebRTC data channel, its signals on this socket; started from both ends, it gets
  // through where a connection to this port can't. Once it opens, each side sends 'switch' here and
  // everything after it there; what comes there waits until this socket's 'switch' is read, so the
  // order holds. One that doesn't open in DIRECT_WAIT is dropped and the phone stays on this socket;
  // one that closes after the switch ends the line (4002), and the phone connects again.
  let attempt = null, dc = null, opened = false, switchedIn = false, held = [], heldBytes = 0, wait = null;
  const peer = {
    send(obj) {
      if (closed || socket.destroyed) return;
      const text = JSON.stringify(obj);
      if (dc) dc.send(text).catch(() => finish(4002));
      else socket.write(frame(text, deflate));
    },
    // 'direct' once this side's messages go on the direct link (the tests, Settings).
    get link() { return dc ? 'direct' : 'socket'; },
    event(ch, args) { peer.send({ t: 'event', ch, args }); },
    // code: why, for the phone to say (4001: its account changed on the PC); none, a plain close.
    close(code) { finish(code); },
  };
  function finish(code) {
    if (closed) return;
    closed = true;
    sockets.delete(socket);
    clearInterval(ping);
    clearTimeout(wait);
    const a = attempt;
    attempt = null; dc = null;
    a?.close();
    try { session?.close(); } catch {}
    const why = Number.isInteger(code) && code >= 4000 && code < 5000 ? Buffer.from([code >> 8, code & 0xff]) : Buffer.alloc(0);
    if (!socket.destroyed) { try { socket.end(Buffer.concat([Buffer.from([0x88, why.length]), why])); } catch {} socket.destroy(); }
  }
  // A phone asleep or out of reach: pings unanswered for 45 s end the socket.
  const ping = setInterval(() => {
    if (Date.now() - alive > 45000) return finish();
    if (!socket.destroyed) socket.write(Buffer.from([0x89, 0]));
  }, 15000);
  async function message(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!session) { queue.push(m); return; }
    if (m.t === 'rtc') return rtc(m.data);
    if (m.t === 'switch') return switchIn();
    if (m.t === 'call' && Number.isSafeInteger(m.id) && typeof m.ch === 'string') {
      try { peer.send({ t: 'reply', id: m.id, value: await session.call(m.ch, Array.isArray(m.args) ? m.args : []) ?? null }); }
      catch (e) { peer.send({ t: 'reply', id: m.id, error: String(e?.message || e) }); }
    } else if (m.t === 'send' && typeof m.ch === 'string') {
      Promise.resolve().then(() => session.call(m.ch, Array.isArray(m.args) ? m.args : [])).catch(() => {});
    }
  }
  // A signal from the phone, or the end of its attempt.
  function rtc(data) {
    if (dc) return;
    if (data?.end || data?.refuse) { const a = attempt; attempt = null; clearTimeout(wait); a?.close(); return; }
    const clean = cleanSignal(data);
    if (!clean) return;
    if (!attempt) {
      const stun = direct ? directStun() : null;
      if (!stun) { peer.send({ t: 'rtc', data: { refuse: true } }); return; }
      tryDirect(stun);
    }
    attempt?.signal(clean);
  }
  function tryDirect(stun) {
    opened = false;
    const a = attempt = direct.open({
      role: 'answer', iceServers: stun.map((s) => ({ urls: 'stun:' + s })), maxFrame: MAX_MESSAGE,
      onSignal: (data) => { const clean = cleanSignal(data); if (clean && !dc && attempt === a) peer.send({ t: 'rtc', data: clean }); },
      onOpen: () => {
        if (attempt !== a || closed || opened) return;
        opened = true;
        clearTimeout(wait);
        peer.send({ t: 'switch' }); // the last message on the socket
        dc = a;
      },
      onMessage: (text) => {
        if (attempt !== a) return;
        alive = Date.now();
        if (switchedIn) return message(text);
        held.push(text);
        if (held.length > 4096 || (heldBytes += text.length) > MAX_MESSAGE) finish(4002);
      },
      onClose: () => {
        clearTimeout(wait);
        if (attempt !== a) return;
        attempt = null;
        if (dc === a || opened) finish(4002);
      },
    });
    wait = setTimeout(() => {
      if (opened || attempt !== a) return;
      attempt = null;
      a.close();
      peer.send({ t: 'rtc', data: { end: true } });
    }, DIRECT_WAIT);
    wait.unref?.();
  }
  function switchIn() {
    if (switchedIn) return;
    switchedIn = true;
    heldBytes = 0;
    for (const text of held.splice(0)) message(text);
  }
  socket.on('data', (chunk) => {
    alive = Date.now();
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const buf0 = buf[0], fin = buf0 & 0x80, op = buf0 & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (!masked || len > MAX_MESSAGE) return finish(); // a client's frames are masked (RFC 6455 5.1)
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const body = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + len);
      if (op === 0x8) return finish();
      if (op === 0x9) { if (!socket.destroyed) socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body.subarray(0, 125)])); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x0) {
        if (op === 0x1) packed = deflate && !!(buf0 & 0x40); // RSV1 on a message's first frame: compressed
        parts2.push(body);
        if (parts2.reduce((n, b) => n + b.length, 0) > MAX_MESSAGE) return finish();
        if (fin) {
          let data = Buffer.concat(parts2);
          parts2 = [];
          if (packed) {
            try { data = zlib.inflateRawSync(Buffer.concat([data, TAIL]), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_MESSAGE }); }
            catch { return finish(); }
          }
          message(data.toString('utf8'));
        }
      }
    }
  });
  socket.on('close', finish);
  socket.on('error', finish);
  // Which folder of Work Chat this phone shows (its window on the PC), then this PC's Chat state.
  // Signed in: the phone's token (phone-accounts.cjs), checked by main; without one, the page asks for an account.
  Promise.resolve(link.connect(peer, { folder: url.searchParams.get('folder') || '', token: url.searchParams.get('t') || '' })).then((s) => {
    if (closed) { s.close(); return; }
    session = s;
    const stun = direct ? directStun() : null; // the direct link the phone may offer (tryDirect)
    peer.send({ t: 'hello', ...s.hello, direct: stun ? { stun } : undefined });
    for (const m of queue.splice(0)) message(JSON.stringify(m));
  }, (e) => { peer.send({ t: 'fail', error: String(e?.message || e), ...(e?.code === 'sign-in' ? { signIn: true } : {}) }); finish(); });
}

// One port for both: a connection that opens with a TLS handshake (its first byte 0x16) goes to the
// https server, any other to the http one.
function listen(p) {
  const plain = http.createServer(handle);
  const secure = https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, handle);
  secure.on('upgrade', upgrade);
  secure.on('tlsClientError', (e, socket) => socket.destroy());
  const s = net.createServer((socket) => {
    conns.add(socket);
    socket.on('close', () => conns.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(30000, () => { if (!sockets.has(socket)) socket.destroy(); });
    socket.once('data', (first) => {
      socket.setTimeout(0);
      socket.pause();
      socket.unshift(first);
      (first[0] === 0x16 ? secure : plain).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });
  return new Promise((resolve, reject) => {
    s.once('error', reject);
    s.listen(p, '0.0.0.0', () => { s.removeListener('error', reject); resolve(s); });
  });
}

// opts: { apk, version, code, seed, tls, app, link, join, direct, directStun }. direct and directStun: the
// direct link's helper (remote-direct.cjs) and its STUN servers, or null for none (Work Remote's settings). code, seed and tls ({ key, cert }): the
// ones she has paired with before (kept by main), else new ones; the key comes from the seed. app: Work's renderer folder; link: main's
// side of Chat (connect); join: what the phone needs to join this PC's network from elsewhere
// (phone-network.cjs), for the QR code, or null. port: the one she paired on (the pair code carries it),
// tried first so a restart keeps it; else 8871, then the next few ports if one is taken.
async function start(opts = {}) {
  apkPath = opts.apk || apkPath; version = opts.version || version;
  if (opts.direct) { direct = opts.direct; directStun = typeof opts.directStun === 'function' ? opts.directStun : () => []; }
  appDir = opts.app || appDir; link = opts.link || link;
  if ('join' in opts) join = opts.join;
  if (server) return status();
  code = typeof opts.code === 'string' && SECRET.test(opts.code) ? opts.code : crypto.randomBytes(16).toString('hex');
  seed = pair.validSeed(opts.seed) ? opts.seed : pair.newSeed();
  key = pair.derive(seed).key;
  tls = opts.tls?.key && opts.tls?.cert ? { key: opts.tls.key, cert: opts.tls.cert } : makeCert();
  try { fp = fingerprintOf(tls.cert); new crypto.X509Certificate(tls.cert); crypto.createPrivateKey(tls.key); }
  catch { tls = makeCert(); fp = tls.fp; }
  const kept = Number.isInteger(opts.port) && opts.port >= PORT && opts.port < PORT + 10 ? [opts.port] : [];
  for (const p of [...kept, ...Array.from({ length: 10 }, (_, i) => PORT + i).filter((p) => p !== opts.port)]) {
    try { server = await listen(p); port = p; return status(); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  throw new Error('No free port for Work Chat Android (8871–8880).');
}

// What the phone needs from this PC, now that its port is known (main: phone-network.cjs join).
function setJoin(j) { join = j; return status(); }

function stop() {
  for (const s of [...conns]) s.destroy();
  conns.clear();
  sockets.clear();
  if (server) server.close();
  server = null; port = 0; code = ''; key = ''; seed = ''; tls = null; fp = '';
  return status();
}

// links: the QR code's address on each network: the download page, with the app's key, the
// certificate's fingerprint and the way in from elsewhere after #, which stays on the phone.
// check: the fingerprint's first 4 bytes, as the app shows them when a link pairs it (3.0): the page
// is plain http, so someone else on the Wi-Fi could change its link; a different code shows it.
const checkCode = (f) => { const b = Buffer.from(String(f || ''), 'base64url').subarray(0, 4).toString('hex').toUpperCase(); return b.length === 8 ? b.slice(0, 4) + ' ' + b.slice(4) : ''; };
function status() {
  const on = !!server;
  const fragment = () => {
    const q = new URLSearchParams({ k: key, f: fp });
    if (join) for (const [n, v] of Object.entries(join)) q.set(n, Array.isArray(v) ? v.join(',') : String(v));
    return '#' + q;
  };
  return { on, port, version, code: on ? code : '', key: on ? key : '', seed: on ? seed : '', fp: on ? fp : '', tls: on ? tls : null, apk: !!apkPath && fs.existsSync(apkPath),
    pair: on ? pair.pairCode(seed, fp, port) : '', check: on ? checkCode(fp) : '',
    links: on ? addresses().map((a) => ({ ...a, url: `http://${a.address}:${port}/chat-android/${code}/${fragment()}` })) : [] };
}

// The .apk this Work gives: beside the installed app (resources), or the repository's dist when run from source.
function findApk(resourcesPath, root, v) {
  const name = `Work-Chat-${v}.apk`;
  return [resourcesPath && path.join(resourcesPath, 'chat-android', name), root && path.join(root, 'dist', name)].find((p) => p && fs.existsSync(p)) || '';
}

module.exports = { start, stop, status, setJoin, findApk, addresses, checkCode, _handle: handle };
