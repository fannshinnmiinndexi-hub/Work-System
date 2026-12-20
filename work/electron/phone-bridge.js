// Work Chat Android, version 2: window.cw on the phone. Work's page (served by phone.cjs, the same one
// as on the PC) runs in the app's WebView; what the PC's preload gives a window, this gives over
// the WebSocket to phone-link.cjs, which answers as one folder's window of Work Chat. The app starts
// once the socket is open and this phone has Chat's saved state from the PC (cw.chat… in localStorage).
// A plain script, not built: it runs before Work's module (window.__phoneEntry).
(() => {
  'use strict';
  const base = location.pathname.replace(/app\/(index\.html)?$/, ''); // /chat-android/<code>/
  const query = new URLSearchParams(location.search);
  const folder = query.get('folder') || '';
  // Where she was (the folder and the conversation shown), kept on the phone: Android closes an app
  // left in the background, and the app opens Chat again with no place (start.html); it comes back
  // there, not to a new conversation. Per PC address (the code is in the path).
  const PLACE = 'phone.place';
  // A notification tapped while the app was closed comes with only the conversation (start.html):
  // in the folder she was in.
  if (!query.has('folder')) {
    try {
      const p = JSON.parse(localStorage.getItem(PLACE) || 'null');
      if (p && p.path === location.pathname && typeof p.search === 'string' && p.search) {
        const q = new URLSearchParams(p.search);
        if (query.has('open')) { q.set('open', query.get('open')); if (!q.has('folder')) q.set('folder', ''); }
        if (!query.has('open') || q.get('folder')) { location.replace(location.pathname + '?' + q); return; }
      }
    } catch {}
  }
  const LOCAL = new Set(['cw.chat.side']); // the phone's own, not the PC's
  const synced = (k) => typeof k === 'string' && /^cw\.chat(\.|$)/.test(k) && !LOCAL.has(k);
  // Over plain http (an app before 2.6.40, or the tests) the page isn't a secure one, and the browser
  // leaves out crypto.randomUUID and the clipboard there. Work's own, the same way (her report,
  // 2026-12-06: "crypto.randomUUID is not a function", nothing sent).
  if (window.crypto && typeof crypto.randomUUID !== 'function') {
    crypto.randomUUID = () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
  }
  // Copying: the app's own (MainActivity.Bridge.copy, Android's clipboard). A WebView gives the page
  // a navigator.clipboard over https, but refuses to write with it (her report, 2026-12-07: Copy under
  // a message said it couldn't). Without the app (the tests, an app before 2.6.41): the page's own,
  // else a selection copied the old way.
  {
    const own = navigator.clipboard, W = () => window.WorkChat;
    const viaPage = (text) => new Promise((resolve, reject) => {
      const t = document.createElement('textarea');
      t.value = String(text); t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.append(t); t.select();
      const ok = document.execCommand('copy'); t.remove();
      ok ? resolve() : reject(new Error('Could not copy.'));
    });
    const writeText = (text) => {
      if (W()?.copy) return W().copy(String(text)) ? Promise.resolve() : Promise.reject(new Error('Could not copy.'));
      return own?.writeText ? own.writeText(String(text)).catch(() => viaPage(text)) : viaPage(text);
    };
    const readText = () => (W()?.paste ? Promise.resolve(String(W().paste() || '')) : own?.readText ? own.readText() : Promise.reject(new Error('Not on the phone.')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, readText }, configurable: true });
  }
  // No browser tap flash, from the first frame (phone.css has the rest of the app's own feel).
  document.documentElement.style.setProperty('-webkit-tap-highlight-color', 'transparent');
  // Light or dark and Chat's background from the first frame, as the page had them last (main.js
  // setTheme keeps cw.theme; keepPlace the colour): the page drew white until the PC answered, a white
  // flash at every switch of folder (her report, 2026-12-07). The PC's own choice follows (hello).
  try {
    const bg = localStorage.getItem('phone.bg');
    if (localStorage.getItem('cw.theme') === 'dark') document.documentElement.classList.add('boot-dark', 'dark');
    if (bg && /^(#[0-9a-f]{3,8}|rgba?\([\d., ]+\))$/i.test(bg)) document.documentElement.style.background = bg;
  } catch {}
  const app = window.WorkChat; // the Android app's own bridge (MainActivity.Bridge), when in the app
  let ws = null, seq = 0, started = false, info = null, launches = 0, quiet = false, leaving = false, retry = 0, signedOut = false;
  const waiting = new Map(); // call id -> { resolve, reject }
  // A line that died without closing (the tunnel or the Wi-Fi dropped it): the phone heard nothing and
  // waited on, its message at "Sending…" for half a minute or more (her report, 2026-12-07), until
  // Android gave the socket up. Chat asks the PC something every 1.5 s (phone:sync), so a call
  // unanswered for 15 s with nothing at all heard since it was asked means the line is gone: it's
  // closed here and the page finds the PC again, as when it closes (onclose). A page Android paused
  // (in the background) heard nothing because it ran nothing: the count starts again when it runs.
  let heard = 0, ticked = Date.now();
  setInterval(() => {
    const now = Date.now(), paused = now - ticked > 5000;
    ticked = now;
    if (paused) { heard = now; for (const w of waiting.values()) w.at = Math.max(w.at || 0, now); return; }
    if (!ws || ws.readyState !== 1) return;
    const oldest = Math.min(...[...waiting.values()].map((w) => w.at || now));
    if (!(now - oldest > 15000 && heard < oldest)) return;
    const dead = ws;
    dead.onclose({ code: 4000, reason: 'no answer for 15 s' });
    try { dead.close(); } catch {}
  }, 2000);
  const listeners = new Map(); // channel -> Set of callbacks

  // ---- the line to the PC ----
  const banner = document.createElement('div');
  banner.className = 'phone-banner';
  banner.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:3000;display:flex;align-items:center;gap:10px;padding:12px 14px;'
    + 'border-radius:12px;background:#2b2b2b;color:#f2f2f2;font:15px system-ui,sans-serif;box-shadow:0 6px 24px #0000004d';
  const say = (text, buttons = []) => {
    banner.replaceChildren(Object.assign(document.createElement('span'), { textContent: text, style: 'flex:1' }), ...buttons.map(([label, fn]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = fn;
      b.style.cssText = 'padding:8px 12px;border:0;border-radius:8px;background:#454545;color:inherit;font:inherit';
      return b;
    }));
    if (!banner.isConnected) document.documentElement.append(banner);
  };
  const quietBanner = () => banner.remove();
  const home = () => (app?.home ? app.home() : location.assign(base));

  // What went wrong, said on the phone (her report, 2026-12-06: Send did nothing, and nothing said
  // why). Kept a few minutes in the phone's storage, so it is still said after the page starts again.
  const NOTE = 'phone.note';
  const UNSENT = 'phone.unsent'; // a message the line took with it (reachThenReload, unsent)
  const noteEl = document.createElement('div');
  noteEl.className = 'phone-note';
  noteEl.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(var(--titlebar-h, 48px) + 8px);z-index:3001;display:flex;align-items:flex-start;gap:10px;padding:12px 14px;'
    + 'border-radius:12px;background:#5c1f1a;color:#fbeae8;font:14px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px #0000004d;word-break:break-word';
  const showNote = (text) => {
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = 'OK';
    close.style.cssText = 'padding:6px 12px;border:0;border-radius:8px;background:#7a2c25;color:inherit;font:inherit;flex:none';
    close.onclick = () => { noteEl.remove(); try { localStorage.removeItem(NOTE); } catch {} };
    noteEl.replaceChildren(Object.assign(document.createElement('span'), { textContent: text, style: 'flex:1' }), close);
    if (!noteEl.isConnected) document.documentElement.append(noteEl);
  };
  const note = (text) => {
    text = String(text).slice(0, 400);
    try { localStorage.setItem(NOTE, JSON.stringify({ at: Date.now(), text })); } catch {}
    showNote(text);
  };
  window.addEventListener('error', (e) => note('Error: ' + (e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => note('Error: ' + (e.reason?.message || e.reason)));

  // ---- signing in (2.6.44) ----
  // Chat needs an account of the PC's (Settings › Remote there): its name and password, once; the PC
  // gives this phone a token of its own, kept here for this PC's address (base has its key).
  const TOKEN = 'phone.token:' + base;
  const token = () => { try { return localStorage.getItem(TOKEN) || ''; } catch { return ''; } };
  // The phone's model, for the PC's list of signed-in phones.
  const model = () => (/Android [^;)]*;\s*([^;)]+?)(?:\s+Build\/|\))/.exec(navigator.userAgent)?.[1] || 'Android phone').trim();
  function signInForm(message) {
    quietBanner();
    const dark = document.documentElement.classList.contains('dark') || (localStorage.getItem('cw.theme') || '') === 'dark';
    const c = dark ? { bg: '#262624', fg: '#ece9e1', muted: '#a6a39a', card: '#30302e', line: '#3d3d3a' } : { bg: '#faf9f5', fg: '#1f1e1d', muted: '#6b6a65', card: '#fff', line: '#e5e2da' };
    const el = (tag, css, props = {}) => Object.assign(document.createElement(tag), { style: css, ...props });
    const box = el('div', `position:fixed;inset:0;z-index:4000;overflow:auto;background:${c.bg};color:${c.fg};font:16px/1.5 system-ui,sans-serif;padding:28px 20px;box-sizing:border-box`);
    box.className = 'phone-sign-in';
    const field = (label, type, auto) => {
      const input = el('input', `display:block;width:100%;box-sizing:border-box;margin:6px 0 14px;padding:12px;border-radius:10px;border:1px solid ${c.line};background:${c.card};color:${c.fg};font:inherit`,
        { type, autocomplete: auto, autocapitalize: 'none', spellcheck: false });
      return [el('label', `font-size:14px;color:${c.muted}`, { textContent: label }), input];
    };
    const [nameLabel, name] = field('Account', 'text', 'username');
    const [passLabel, pass] = field('Password', 'password', 'current-password');
    const status = el('div', 'min-height:22px;font-size:14px;color:#c0453a', { textContent: message || '' });
    const go = el('button', 'display:block;width:100%;margin-top:8px;padding:13px;border-radius:12px;border:0;background:#c96442;color:#fff;font:inherit;font-weight:600', { type: 'button', textContent: 'Sign in' });
    const back = el('button', `display:block;width:100%;margin-top:12px;padding:13px;border-radius:12px;border:1px solid ${c.line};background:${c.card};color:${c.fg};font:inherit`, { type: 'button', textContent: 'Back' });
    back.onclick = () => { leaving = true; home(); };
    const submit = async () => {
      if (!name.value.trim() || !pass.value) { status.textContent = 'Type the account’s name and password.'; return; }
      go.disabled = true; status.style.color = c.muted; status.textContent = 'Signing in…';
      try {
        const r = await fetch(base + 'sign-in', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: name.value.trim(), password: pass.value, phone: model() }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.token) throw new Error(j.error || `The PC said no (${r.status}).`);
        realSet.call(localStorage, TOKEN, j.token);
        box.remove();
        retry = 0;
        connect();
      } catch (e) {
        go.disabled = false; status.style.color = '#c0453a';
        status.textContent = /fetch|network/i.test(String(e?.message)) ? 'Your PC is out of reach.' : String(e?.message || e);
      }
    };
    go.onclick = submit;
    pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') pass.focus(); });
    box.append(el('h1', 'font-size:24px;font-weight:600;margin:0 0 6px', { textContent: 'Sign in' }),
      el('div', `color:${c.muted};font-size:14px;margin-bottom:18px`, { textContent: 'With an account of your PC’s Work Chat (Settings › Remote there). Its folders are the ones this phone can open.' }),
      nameLabel, name, passLabel, pass, status, go, back);
    document.querySelector('.phone-sign-in')?.remove();
    document.documentElement.append(box);
    name.focus();
  }
  // Signed out on the phone (Settings › Phone): the token goes, and the PC's list forgets nothing
  // until she signs it out there; this phone asks for an account again.
  window.__phoneSignOut = () => { try { realRemove.call(localStorage, TOKEN); } catch {} leaving = true; location.reload(); };

  function connect() {
    if (!token()) return signInForm();
    const q = new URLSearchParams({ t: token() });
    if (folder) q.set('folder', folder);
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}ws?${q}`;
    ws = new WebSocket(url);
    const mine = ws;
    heard = Date.now();
    ws.onmessage = (e) => receive(e.data, mine);
    ws.onclose = (e) => {
      if (ws !== mine) return; // given up already (watch)
      if (D?.ws === mine) { const d = D; D = null; clearTimeout(d.timer); try { d.pc.close(); } catch {} }
      const busy = [...new Set([...waiting.values()].map((w) => w.ch))].filter((ch) => ch !== 'phone:sync');
      if (started && !leaving && e.code === 4000) note('The line to the PC went dead (nothing came back for 15 s), so the phone connected again. A message on its way then is back in the box: send it again.');
      else if (started && !leaving && e.code === 4002) note('The direct line to the PC closed, so the phone connected again. A message on its way then is back in the box: send it again.');
      else if (started && !leaving && e.code === 4001) note('This phone’s account was changed on the PC, so the phone connected again with what it now allows.');
      else if (started && !leaving) note(`The line to the PC closed (${e.code}${e.reason ? ' ' + e.reason : ''})${busy.length ? ' while asking: ' + busy.join(', ') : ''}.`);
      for (const w of waiting.values()) w.reject(new Error('Your PC is out of reach.'));
      waiting.clear();
      ws = null;
      if (leaving) return;
      if (signedOut) { signedOut = false; if (started) { leaving = true; location.reload(); } return; } // the form asks; started pages start over once signed in
      // Started: the state here is a moment old once the line is back, so the page starts again (on
      // the conversation it showed). Not yet: it tries again, a little later each time.
      say('Reaching your PC…', [['Back', home]]);
      setTimeout(() => (started ? reachThenReload() : connect()), Math.min(8000, 800 * 2 ** retry++));
    };
  }
  // What the PC says, on the socket or (after the switch) on the direct link.
  function receive(text, mine) {
    heard = Date.now();
    let m; try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'hello') { hello(m); direct(mine, m.direct); }
    else if (m.t === 'reply') {
      const w = waiting.get(m.id); if (!w) return;
      waiting.delete(m.id);
      if ('error' in m) { if (w.ch === 'claude-manager:launch') note('Claude Code did not start on the PC: ' + m.error); w.reject(new Error(m.error)); } else w.resolve(m.value);
    } else if (m.t === 'event') emit(m.ch, m.args || []);
    else if (m.t === 'rtc') signal(mine, m.data);
    else if (m.t === 'switch') switchIn(mine);
    else if (m.t === 'fail' && m.signIn) { signedOut = true; try { realRemove.call(localStorage, TOKEN); } catch {} signInForm(started ? m.error : token() ? m.error : ''); }
    else if (m.t === 'fail') say(m.error, [['Try again', () => location.reload()], ['Back', home]]);
  }

  // ---- the direct link, Work Remote's way (remote-direct.js; the PC's end: phone.cjs) ----
  // The socket reaches the PC straight on the same Wi-Fi only if Windows Firewall lets Work in there;
  // else, and away from home, it goes through EasyTier, through shared nodes when no direct way is
  // found (her phone on its own hotspot, 2026-12-10: about 70 KB/s, a conversation's 1 MB in 5.5 s).
  // So, once the PC has said hello (and takes direct links: Work Remote's Connection settings, whose
  // STUN servers it gives), the phone offers a WebRTC data channel, its signals on the socket. Started
  // from both ends, it gets through where a connection to the PC's port can't. Once it opens, each side
  // sends 'switch' on the socket and everything after it on the channel; what comes on the channel
  // waits until the socket's 'switch' is read, so the order holds. One that doesn't open in 10 s is
  // dropped, and the phone stays on the socket; one that closes after the switch ends the line (4002),
  // and the phone connects again. Large messages go in chunks, each marked 'm' (more follows) or 'e'.
  const CHUNK = 60000, HIGH_WATER = 1 << 20, MAX_FRAME = 64 * 1024 * 1024, MAX_QUEUED = 2 * MAX_FRAME, DIRECT_WAIT = 20000;
  let D = null; // the attempt: { ws, pc, channel, out, queued, incoming, pending, held, heldBytes, opened, switchedIn, timer }
  window.__phoneLink = () => (D?.opened ? 'direct' : 'socket'); // which way this phone's messages go (the tests)
  function direct(mine, opts) {
    if (D || !opts || !Array.isArray(opts.stun) || typeof RTCPeerConnection !== 'function') return;
    let pc;
    try { pc = new RTCPeerConnection({ iceServers: opts.stun.filter((s) => typeof s === 'string').map((s) => ({ urls: 'stun:' + s })) }); } catch { return; }
    const d = D = { ws: mine, pc, channel: null, out: [], queued: 0, incoming: '', pending: [], held: [], heldBytes: 0, opened: false, switchedIn: false, timer: 0 };
    const raw = (obj) => { if (mine.readyState === 1) mine.send(JSON.stringify(obj)); };
    pc.onicecandidate = (e) => { if (e.candidate && !d.opened) raw({ t: 'rtc', data: { candidate: e.candidate.toJSON() } }); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') ended(d); };
    const ch = d.channel = pc.createDataChannel('work-remote', { ordered: true });
    ch.bufferedAmountLowThreshold = HIGH_WATER / 4;
    ch.onopen = () => {
      if (D !== d || d.opened) return;
      clearTimeout(d.timer);
      raw({ t: 'switch' }); // the last message on the socket
      d.opened = true;
    };
    ch.onclose = ch.onerror = () => ended(d);
    ch.onbufferedamountlow = () => pump(d);
    ch.onmessage = (e) => {
      const data = e.data;
      if (typeof data !== 'string' || !data.length || (data[0] !== 'm' && data[0] !== 'e')) return ended(d);
      d.incoming += data.slice(1);
      if (d.incoming.length > MAX_FRAME) return ended(d);
      if (data[0] !== 'e') return;
      const text = d.incoming;
      d.incoming = '';
      if (d.switchedIn) return receive(text, mine);
      d.held.push(text);
      if ((d.heldBytes += text.length) > MAX_QUEUED) ended(d);
    };
    pc.createOffer().then((o) => pc.setLocalDescription(o))
      .then(() => raw({ t: 'rtc', data: { description: pc.localDescription.toJSON() } })).catch(() => ended(d));
    d.timer = setTimeout(() => { if (D === d && !d.opened) { ended(d); raw({ t: 'rtc', data: { end: true } }); } }, DIRECT_WAIT);
  }
  // The attempt over: before the switch the phone just stays on the socket; after it, the line is gone.
  function ended(d) {
    if (D !== d) return;
    D = null;
    clearTimeout(d.timer);
    try { d.pc.close(); } catch {}
    if ((d.opened || d.switchedIn) && ws === d.ws) {
      d.ws.onclose({ code: 4002, reason: 'the direct link closed' });
      try { d.ws.close(); } catch {}
    }
  }
  // A signal from the PC, or the end of its attempt.
  async function signal(mine, data) {
    const d = D;
    if (!d || d.ws !== mine || d.opened) return;
    if (data?.end || data?.refuse) { clearTimeout(d.timer); D = null; try { d.pc.close(); } catch {} return; }
    try {
      if (data?.description) {
        await d.pc.setRemoteDescription(data.description);
        for (const c of d.pending.splice(0)) await d.pc.addIceCandidate(c); // candidates that came before it
      } else if (data?.candidate) {
        if (d.pc.remoteDescription) await d.pc.addIceCandidate(data.candidate);
        else if (d.pending.length < 64) d.pending.push(data.candidate);
      }
    } catch { ended(d); }
  }
  function switchIn(mine) {
    const d = D;
    if (!d || d.ws !== mine || d.switchedIn) return;
    d.switchedIn = true;
    d.heldBytes = 0;
    for (const text of d.held.splice(0)) receive(text, mine);
  }
  function pump(d) {
    const ch = d.channel;
    while (d.out.length && ch?.readyState === 'open' && ch.bufferedAmount < HIGH_WATER) {
      const c = d.out.shift();
      d.queued -= c.length;
      ch.send(c);
    }
  }
  // A message for the PC: on the direct link once this side has switched, else on the socket.
  function out(obj) {
    const text = JSON.stringify(obj), d = D;
    if (!d?.opened || d.ws !== ws) return ws.send(text);
    for (let i = 0; i < text.length; i += CHUNK) {
      const c = (i + CHUNK >= text.length ? 'e' : 'm') + text.slice(i, i + CHUNK);
      d.out.push(c);
      d.queued += c.length;
    }
    if (d.queued > MAX_QUEUED) return ended(d);
    pump(d);
  }

  // The page again once the PC answers, where it was. In the app, when the same way no longer
  // answers (the phone left the Wi-Fi), the app finds the way again (start.html, Line.reach).
  async function reachThenReload() {
    try {
      const r = await fetch(base + 'hello', { cache: 'no-store', signal: AbortSignal.timeout?.(5000) });
      if (!r.ok) throw new Error();
      const q = new URLSearchParams(location.search);
      const S = window.__app?.chat?.current;
      if (S?.id && !S.sample) q.set('open', JSON.stringify({ session: S.id, account: S.account || '' })); else q.delete('open');
      // What she was sending when the line went (put back in the box, or still on its way): kept
      // through the reload, back in the box there (unsent), not lost.
      try {
        const box = [...document.querySelectorAll('#chat textarea')].find((t) => t.offsetParent)?.value || '';
        const text = box.trim() ? box : (S?.outbox || []).map((o) => o.text || '').filter(Boolean).join('\n\n');
        if (S?.id && text.trim()) sessionStorage.setItem(UNSENT, JSON.stringify({ session: S.id, text }));
      } catch {}
      location.replace(location.pathname + '?' + q.toString());
    } catch {
      if (app?.again && retry > 1) { leaving = true; return app.again(); }
      setTimeout(reachThenReload, Math.min(8000, 800 * 2 ** retry++));
    }
  }

  // The PC answered: its Chat state into this phone's localStorage, then Work's page starts.
  function hello(m) {
    retry = 0;
    quietBanner();
    if (!started) try { // said again after the page started over (kept 10 minutes)
      const n = JSON.parse(localStorage.getItem(NOTE) || 'null');
      if (n && Date.now() - n.at < 600e3) showNote('Before: ' + n.text); else localStorage.removeItem(NOTE);
    } catch {}
    if (started) return;
    started = true;
    info = m.info;
    // The app keeps this page for its folder, to show again at once (MainActivity.Bridge.page).
    try { app?.page?.(info?.phone?.folder || folder || ''); } catch {}
    quiet = true;
    try {
      for (const k of Object.keys(localStorage)) if (synced(k) && !Object.hasOwn(m.store || {}, k)) localStorage.removeItem(k);
      for (const [k, v] of Object.entries(m.store || {})) if (synced(k) && typeof v === 'string') localStorage.setItem(k, v);
      // The phone follows the PC's light or dark from the first frame.
      if (info?.appearance?.theme === 'dark') document.documentElement.classList.add('dark');
    } finally { quiet = false; }
    const s = document.createElement('script');
    s.type = 'module';
    s.src = window.__phoneEntry;
    document.head.append(s);
    unsent();
  }

  // The message kept through a reload (reachThenReload): back in its conversation's box once it shows.
  function unsent() {
    let u; try { u = JSON.parse(sessionStorage.getItem(UNSENT) || 'null'); } catch {}
    sessionStorage.removeItem(UNSENT);
    if (!u?.session || !u.text) return;
    const end = Date.now() + 20000;
    const put = () => {
      const ta = window.__app?.chat?.current?.id === u.session && [...document.querySelectorAll('#chat textarea')].find((t) => t.offsetParent);
      if (!ta) { if (Date.now() < end) setTimeout(put, 200); return; }
      if (!ta.value.trim()) { ta.value = u.text; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    put();
  }

  // ---- calls and events ----
  const b64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  function call(ch, ...args) {
    if (!ws || ws.readyState !== 1) {
      if (ch === 'claude-manager:launch') note('Claude Code did not start: the line to the PC was not open.');
      return Promise.reject(new Error('Your PC is out of reach.'));
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, ch, at: Date.now() });
      out({ t: 'call', id, ch, args });
    });
  }
  function send(ch, ...args) { if (ws && ws.readyState === 1) out({ t: 'send', ch, args }); }
  function on(ch, cb) {
    let set = listeners.get(ch);
    if (!set) listeners.set(ch, set = new Set());
    const f = (...a) => cb(...a);
    set.add(f);
    return () => set.delete(f);
  }
  function emit(ch, args) { for (const f of [...(listeners.get(ch) || [])]) { try { f(...args); } catch (e) { console.error(e); } } }
  const none = () => () => {};
  const nil = () => Promise.resolve(null);
  const no = (what) => () => Promise.reject(new Error(what + ' is on the PC.'));
  const pass = (ch) => (...args) => call(ch, ...args); // as the window's own, every argument

  // Chat's saved state: a change here goes to the PC (phone-link.cjs); the PC's come with each sync
  // (applyStore), told to the page as another window's change would be (a storage event).
  const realSet = Storage.prototype.setItem, realRemove = Storage.prototype.removeItem;
  Storage.prototype.setItem = function (k, v) {
    const was = this === localStorage ? localStorage.getItem(k) : null;
    realSet.call(this, k, v);
    if (this === localStorage && !quiet && synced(k) && was !== String(v)) call('phone:store', k, String(v)).catch(() => {});
  };
  Storage.prototype.removeItem = function (k) {
    const had = this === localStorage && localStorage.getItem(k) !== null;
    realRemove.call(this, k);
    if (this === localStorage && !quiet && synced(k) && had) call('phone:store', k, null).catch(() => {});
  };
  function applyStore(store) {
    quiet = true;
    const told = [];
    try {
      for (const [k, v] of Object.entries(store || {})) {
        if (!synced(k)) continue;
        const was = localStorage.getItem(k);
        if (was === v) continue;
        if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
        told.push([k, was, v]);
      }
    } finally { quiet = false; }
    for (const [key, oldValue, newValue] of told) window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage, url: location.href }));
  }

  // A notification of an alert tapped (MainActivity.alerted): that conversation.
  window.__phoneOpen = (json) => {
    try { const o = JSON.parse(json); if (started && window.__app?.chat) window.__app.chat.openFrom(o); } catch {}
  };

  // Android's back key (MainActivity): a menu, a dialog or the sidebar closes first; true if one did.
  window.__phoneBack = () => {
    const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    if (document.querySelector('.popup-menu, .prompt-overlay, .chat-dialog, .chat-pop, .phone-pick')) { esc(); return true; }
    const chat = window.__app?.chat;
    if (chat?.sideOpen) { chat.setSide(false, false); return true; }
    return false;
  };

  window.cw = {
    // Work Remote's, but for one thing: the browser's pages are the PC's, as pictures (src/phone.js).
    remote: new Proxy({ browser: (...args) => call('phone:browser', args, window.__app?.chat?.current?.id) }, { get: (t, name) => t[name] || (String(name).startsWith('on') ? none : no('Work Remote')) }),
    openExternal: (url) => { if (app?.open) app.open(String(url)); else window.open(url, '_blank'); return Promise.resolve(true); },
    win: {
      minimize() {}, toggleMaximize() {}, close() {}, cancelClose() {}, onCloseRequested: none, confirmClose: () => Promise.resolve('discard'),
      zoom() {}, isMaximized: () => Promise.resolve(false), onState: none, textZoomMode: () => Promise.resolve(0), onTextZoom: none,
      book: () => Promise.resolve(false), onBook: none, onToggleBars: none, pin: () => Promise.resolve(false), onPinned: none, barsHidden() {}, onPeek: none,
    },
    menu: { show: nil },
    agents: { status: () => call('agents:status'), set: no('Claude’s browser tools') },
    computer: { status: nil, set: no('Computer use'), clearApprovals: nil, settings: nil, setSettings: nil, runningApps: () => Promise.resolve([]), log: () => Promise.resolve([]), clearLog: nil },
    app: {
      info: () => Promise.resolve(info),
      setState: nil,
      // Another folder of the sidebar: the phone shows that folder's window instead (open: its conversation).
      openWindow: (p, opts = {}) => {
        const q = new URLSearchParams();
        q.set('folder', p);
        const open = {};
        if (typeof opts.session === 'string') { open.session = opts.session; open.account = opts.account || ''; } else if (opts.fresh) open.fresh = true;
        if (Object.keys(open).length) q.set('open', JSON.stringify(open));
        const url = location.pathname + '?' + q.toString();
        // In the app: that folder's own page, kept from before if she was there (no reload, no flash);
        // this one stays as it is, connected, for when she comes back.
        if (app?.openFolder) { keepPlace(url.slice(location.pathname.length)); app.openFolder(new URL(url, location.href).href, p, open.session ? JSON.stringify(open) : ''); }
        else location.assign(url);
        return Promise.resolve(true);
      },
      onChat: none, chatBusy() {}, chatShown() {},
      units: () => call('app:units'),
      defaultApps: nil,
      onUnits: (cb) => on('app:units', cb),
      onOpenFile: none, onToast: (cb) => on('app:toast', cb), onRemote: none,
      onTheme: (cb) => on('app:theme', cb),
      dictate: () => Promise.resolve(false),
    },
    // Files: the PC's folder, as the window's own Files has it (phone-link.cjs FILES). The PC's window
    // watches it; its changes come here too. Menus are drawn in the page (src/phone.js).
    fs: {
      // A folder of the PC's, picked on the phone (src/phone.js pickFolder: phone:dirs, within what
      // its account may open). It was nothing before 2.6.44, so Open folder… and Add a folder did nothing.
      pickFolder: () => (window.__app?.phoneUI?.pickFolder ? window.__app.phoneUI.pickFolder() : nil()), readdir: pass('fs:readdir'), listAll: pass('fs:list-all'), search: pass('fs:search'), read: pass('fs:read'),
      readPiece: pass('fs:read-piece'), kinds: pass('fs:kinds'), write: pass('fs:write'), saveCopy: no('Saving a copy'), create: pass('fs:create'),
      rename: pass('fs:rename'), trash: pass('fs:trash'), place: pass('fs:place'), moveTo: pass('fs:move-to'), restore: pass('fs:restore'),
      pathForFile: () => '', watch() {}, onChanged: (cb) => on('fs:changed', cb), onTreeAction: none, reveal: nil, contextMenu() {}, tabMenu() {}, onTabAction: none,
      openExternal: nil,
    },
    claudeManager: {
      load: pass('claude-manager:load'),
      // Counted (launches): a sync asked before one ends may not know it yet (chat.js phoneSync).
      launch: (config, size, session) => { launches++; return call('claude-manager:launch', config, size, session).finally(() => { launches++; }); },
      savePreset: pass('claude-manager:save'), replaceMode: pass('claude-manager:replace'), createPrompt: pass('claude-manager:create-prompt'), commands: pass('claude-manager:commands'),
      createCommand: pass('claude-manager:create-command'), renameMode: pass('claude-manager:rename-mode'), deleteMode: pass('claude-manager:delete-mode'),
      renameCommand: pass('claude-manager:rename-command'), deleteCommand: pass('claude-manager:delete-command'),
    },
    chat: {
      list: pass('chat:list'), read: pass('chat:read'), usage: pass('chat:usage'), commands: pass('chat:commands'), settings: pass('chat:settings'),
      plugins: pass('chat:plugins'), pluginsAvailable: pass('chat:plugins-available'), plugin: pass('chat:plugin'), servers: pass('chat:servers'),
      server: (account, name, on2) => call('chat:server', account, name, on2 === true),
      image: (bytes) => (bytes instanceof Uint8Array ? call('chat:image', b64(bytes)) : nil()),
      keepAwake: nil, // the PC's own Chat keeps it awake while Claude works
      profile: () => call('chat:profile'),
      setProfile: (patch) => call('chat:set-profile', patch),
    },
    pty: {
      attach: (id) => send('pty:attach', id),
      alive: (ids) => call('pty:alive', ids),
      // A panel terminal: a tab of the PC window's own (phoneHost.addTerm), with what it showed so far.
      spawn: (size) => call('phone:terminal', size && { cols: size.cols, rows: size.rows }),
      clipboard: nil,
      write: (id, d) => send('pty:write', id, d),
      resize: (id, cols, rows) => send('pty:resize', id, cols, rows), // a panel terminal's; Chat's keep the PC's size (onSize)
      kill: (id) => send('pty:kill', id),
      onData: (cb) => on('pty:data', cb),
      onExit: (cb) => on('pty:exit', cb),
      onSize: (cb) => on('pty:size', cb),
      notify() {},
      onOpen: none, onRing: none,
    },
    browser: { sets() {}, devTools() {}, view: no('The browser'), place() {}, onState: none, onOpenTab: none },
    dreaming: { open: no('Dreaming') },
    miniBrowser: { native: nil, placeNative() {}, onNativeState: none, onNativeMoved: none, onNativeReturned: none, onNativeSelect: none },
    servers: { list: pass('servers:list'), start: pass('servers:start'), stop: pass('servers:stop'), ensureFile: pass('servers:ensure-file') },
    // Chat on the phone (chat.js phoneSync): what runs on the PC, and Chat's state there.
    phone: {
      sync: (known, looking) => call('phone:sync', known, looking),
      // The PC window's turn at typing into a Claude Code (chat.js writeTurn): a token, or null.
      turn: (ptyId) => call('phone:turn', ptyId),
      release: (token) => call('phone:release', token),
      closeTerminal: (ptyId) => call('phone:close-terminal', ptyId),
      usage: () => call('phone:usage'), // a fresh plan usage reading, by the PC (chat.js refreshUsageLive)
      // The PC's folders, for the folder picker (phone-link.cjs dirs).
      dirs: (p) => call('phone:dirs', p || ''),
      signOut: () => window.__phoneSignOut(),
      applyStore,
      launches: () => launches,
      compressed: () => /permessage-deflate/.test(ws?.extensions || ''), // phone.cjs: the line is compressed
      onSize: (cb) => on('pty:size', cb),
    },
  };
  // The app's status and navigation bars follow Chat's light or dark (MainActivity.Bridge.theme).
  if (app?.theme) {
    let dark = null;
    const tell = () => { const d = document.documentElement.classList.contains('dark'); if (d !== dark) { dark = d; app.theme(d); } };
    new MutationObserver(tell).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    tell();
  }
  window.addEventListener('pagehide', () => { leaving = true; if (!document.hidden) keepPlace(); ws?.close(); }); // a kept page the app lets go of says nothing
  // Kept as she goes (Android may close the app without a word), by the page on screen only: the
  // app keeps other folders' pages in the background. to: the place of a folder she goes to.
  function keepPlace(to) {
    if (typeof to === 'string') {
      const place = JSON.stringify({ path: location.pathname, search: to });
      lastPlace = '';
      try { realSet.call(localStorage, PLACE, place); } catch {}
      return;
    }
    if (!started || !window.__app?.chat) return;
    const q = new URLSearchParams();
    const f = info?.phone?.folder || folder;
    if (f) q.set('folder', f);
    const S = window.__app.chat.current;
    if (S?.id && !S.sample && (S.started || S.loaded || S.term)) q.set('open', JSON.stringify({ session: S.id, account: S.account || '' }));
    const search = q.toString() ? '?' + q.toString() : '';
    const place = JSON.stringify({ path: location.pathname, search });
    try { const bg = getComputedStyle(document.body).backgroundColor; if (bg && localStorage.getItem('phone.bg') !== bg) realSet.call(localStorage, 'phone.bg', bg); } catch {}
    if (place === lastPlace) return;
    lastPlace = place;
    try { realSet.call(localStorage, PLACE, place); } catch {}
  }
  let lastPlace = '';
  setInterval(() => { if (!document.hidden) keepPlace(); }, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastPlace = ''; keepPlace(); } });
  connect();
})();
