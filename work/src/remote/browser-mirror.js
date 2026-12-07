import { h, popupMenu } from '../icons.js';

// The browser through Work Remote, on the PC in control. Every page loads and runs on the host;
// this panel shows the host's tabs and a live picture of the one showing, and sends what she does:
// tab actions, the address, clicks, wheel, keys and typed text (IME and voice typing included), to
// the host's page (electron/remote-browser.cjs). Nothing of a page loads here.
const PAGE_KEYS = ['id', 'url', 'title', 'loading', 'canBack', 'canForward', 'native'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const mods = e => ['alt', 'ctrl', 'meta', 'shift'].filter(k => e[k + 'Key']);
const BUTTON = ['left', 'middle', 'right'];
// Keys that are text go as text (from the box's input event); these go as keys.
const isTextKey = e => e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;

export function createBrowserMirror(app) {
  const browser = app.browser;
  const call = (...args) => window.cw.remote.browser(...args);
  let on = false, run = 0;

  const showing = () => {
    const t = browser.active;
    return !!(t?.mirror && t.host.isConnected && !browser.isBlank(t) && t.host.getClientRects().length && !document.hidden);
  };

  function send(op, ...args) {
    return call(op, ...args).then((r) => { if (r?.pages) update(r); return r; }, (error) => { if (on) app.toast(error.message); });
  }

  // A picture of the host's page, and her input on it.
  function surface(t) {
    const img = h('img.wv-mirror', { draggable: 'false', alt: '' });
    const box = h('textarea.wv-mirror-keys', { 'aria-label': 'Type into the page', spellcheck: 'false', autocomplete: 'off' });
    const point = (e) => {
      const r = img.getBoundingClientRect(), iw = t.frameW || img.naturalWidth, ih = t.frameH || img.naturalHeight;
      if (!iw || !ih || !r.width || !r.height) return null;
      const s = Math.min(r.width / iw, r.height / ih), dw = iw * s, dh = ih * s;
      const fx = (e.clientX - r.left) / dw, fy = (e.clientY - r.top) / dh; // drawn from the top left (styles.css .wv-mirror)
      return fx < 0 || fy < 0 || fx > 1 || fy > 1 ? null : { fx, fy };
    };
    const input = (ev) => call('input', t.id, ev).catch(() => {});
    let moving = null, pending = false;
    const move = () => {
      if (pending || !moving) return;
      const ev = moving; moving = null; pending = true;
      input(ev).finally(() => { pending = false; move(); });
    };
    // On the phone (src/phone.js) a tap is a click, and the keyboard comes up only when it lands in
    // something to type into there; a finger's swipe scrolls the page.
    const phone = !!app.phoneUI;
    img.addEventListener('mousedown', async (e) => {
      const p = point(e);
      e.preventDefault();
      if (!phone) box.focus({ preventScroll: true });
      if (!p) return;
      const at = { x: e.clientX, y: e.clientY };
      const r = await input({ kind: 'mouse', type: 'down', ...p, button: BUTTON[e.button] || 'left', buttons: e.buttons, clicks: e.detail || 1, mods: mods(e) });
      // A drop-down list on the host's page: its options here, the choice set there.
      if (r?.select && Array.isArray(r.select.options)) {
        popupMenu(at, r.select.options.map((o, i) => ({ label: String(o.label || ' '), disabled: !!o.disabled,
          icon: i === r.select.index ? 'check' : null, action: () => input({ kind: 'select', index: i }) })));
      }
    });
    img.addEventListener('mouseup', async (e) => {
      const p = point(e);
      if (!p) return;
      const r = await input({ kind: 'mouse', type: 'up', ...p, button: BUTTON[e.button] || 'left', buttons: e.buttons, clicks: e.detail || 1, mods: mods(e), typing: phone });
      if (phone) { if (r?.typing) box.focus({ preventScroll: true }); else box.blur(); }
    });
    if (phone) {
      let last = null, swiped = false;
      img.addEventListener('touchstart', (e) => { const t = e.touches[0]; last = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null; swiped = false; }, { passive: true });
      img.addEventListener('touchmove', (e) => {
        if (!last || e.touches.length !== 1) return;
        const f = e.touches[0], dx = last.x - f.clientX, dy = last.y - f.clientY;
        if (!swiped && Math.hypot(dx, dy) < 6) return;
        e.preventDefault();
        swiped = true;
        const p = point(f), r = img.getBoundingClientRect(), iw = t.frameW || img.naturalWidth || r.width;
        const scale = iw / Math.max(1, Math.min(r.width, iw)); // the page's pixels per pixel of the picture
        last = { x: f.clientX, y: f.clientY };
        if (!p) return;
        // While one is under way, the next ones add up, so no part of the swipe is lost.
        if (moving?.kind === 'wheel') { moving.dx += dx * scale; moving.dy += dy * scale; }
        else moving = { kind: 'wheel', ...p, dx: dx * scale, dy: dy * scale, mods: [] };
        move();
      }, { passive: false });
    }
    img.addEventListener('mousemove', (e) => {
      const p = point(e);
      if (!p) return;
      moving = { kind: 'mouse', type: 'move', ...p, button: e.buttons & 1 ? 'left' : 'none', buttons: e.buttons, mods: mods(e) };
      move();
    });
    img.addEventListener('wheel', (e) => {
      const p = point(e);
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
      if (p) input({ kind: 'wheel', ...p, dx: e.deltaX * scale, dy: e.deltaY * scale, mods: mods(e) });
    }, { passive: false });
    img.addEventListener('contextmenu', e => e.preventDefault());
    box.addEventListener('keydown', async (e) => {
      if (e.isComposing || e.key === 'Process' || e.key === 'Unidentified' || isTextKey(e)) return;
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      // A paste takes this PC's clipboard text into the host's page.
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'v') {
        const text = await navigator.clipboard.readText().catch(() => '');
        if (text) input({ kind: 'text', text });
        return;
      }
      const r = await call('input', t.id, { kind: 'key', key: e.key, code: e.code, keyCode: e.keyCode, mods: mods(e) }).catch(() => null);
      if (typeof r?.copied === 'string' && r.copied) navigator.clipboard.writeText(r.copied).catch(() => {});
    });
    // Typed text (and voice typing) arrives here; an IME's text once it's composed.
    box.addEventListener('input', (e) => {
      if (e.isComposing) return;
      if (box.value) input({ kind: 'text', text: box.value });
      box.value = '';
    });
    box.addEventListener('compositionend', (e) => {
      if (e.data) input({ kind: 'text', text: e.data });
      box.value = '';
    });
    t.host.append(img, box);
    t.img = img;
  }

  function tabFor(data) {
    let t = browser.tabs.find(x => x.mirror && x.id === data.id);
    if (!t) {
      t = browser.makeTab(data.url || 'about:blank');
      t.mirror = true;
      surface(t);
    }
    const wasBlank = browser.isBlank(t);
    Object.assign(t, Object.fromEntries(PAGE_KEYS.filter(k => data[k] !== undefined).map(k => [k, data[k]])));
    t.title = (t.url !== 'about:blank' && data.title) || 'New tab';
    t.favicon = null; // a page's icon would load here, on this PC
    const blank = t.url === 'about:blank';
    t.blank.style.display = blank ? '' : 'none';
    if (blank && !wasBlank) { browser.renderBlank(t); browser.refreshServers(); }
    return t;
  }

  // The host's tabs as they are now.
  // What the host would ask on its own screen: asked here, one at a time, answered there.
  const asked = new Set();
  let answering = Promise.resolve();
  async function answer(q) {
    if (q.kind === 'notice') return void app.toast(String(q.text || ''));
    let value = null;
    if (q.kind === 'dialog') {
      const where = q.url ? `The page ${q.url.replace(/^https?:\/\//, '').slice(0, 80)} says` : 'The page says';
      if (q.type === 'prompt') {
        const typed = await app.prompt(`${where}: ${q.message}`, q.value || '');
        value = { accept: typed !== null && typed !== undefined, text: typed ?? '' };
      } else {
        // The last button is the one focused: OK, Leave (Escape answers Cancel or Stay).
        const buttons = q.type === 'alert' ? ['OK'] : q.type === 'beforeunload' ? ['Stay', 'Leave'] : ['Cancel', 'OK'];
        const pick = await app.choose({ title: where, text: q.message || (q.type === 'beforeunload' ? 'Leave this page? Changes may not be saved.' : ''), buttons });
        value = { accept: pick === buttons.length - 1 };
      }
    } else if (q.kind === 'files') {
      // This PC's files, uploaded into the host's folder, then given to the page there.
      let paths = [];
      try { paths = await window.cw.remote.chooseUploads(); } catch (error) { app.toast(error.message); }
      const picked = q.multiple ? paths : paths.slice(0, 1);
      const there = [];
      for (const file of picked) {
        try { there.push(await app.remote.uploadTo(file, app.workspace)); } catch (error) { app.toast(error.message); }
      }
      value = there.length ? there : null;
    } else if (q.kind === 'permission') {
      const buttons = Array.isArray(q.buttons) ? q.buttons.map(String) : ['Cancel'];
      value = await app.choose({ title: String(q.title || 'Site permissions'), text: String(q.message || ''), detail: String(q.detail || ''), buttons });
    } else return;
    await call('answer', q.id, value).catch(() => {});
  }
  let onScreen = null; // { id, overlay } of the question on screen
  function questions(list) {
    // One the host no longer asks (the page closed its dialog, the request went): its box goes
    // (Escape answers nothing, and the answer would find no question there).
    if (onScreen && Array.isArray(list) && !list.some(q => q?.id === onScreen.id) && onScreen.overlay?.isConnected) {
      const field = onScreen.overlay.querySelector('input');
      const esc = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      if (field) field.dispatchEvent(esc()); else document.dispatchEvent(esc());
      onScreen = null;
    }
    for (const q of Array.isArray(list) ? list : []) {
      if (!q || !Number.isSafeInteger(q.id) || asked.has(q.id)) continue;
      asked.add(q.id);
      answering = answering.then(() => {
        if (!on) return null;
        const done = answer(q);
        // The box answer() just opened (Work's dialogs are the last overlay).
        if (['dialog', 'permission'].includes(q.kind)) onScreen = { id: q.id, overlay: [...document.querySelectorAll('.prompt-overlay')].at(-1) };
        return done;
      }).catch(() => {}).finally(() => { if (onScreen?.id === q.id) onScreen = null; });
    }
  }

  function update({ pages, active, asks, questions: waiting }) {
    if (!on || !Array.isArray(pages)) return;
    questions(waiting);
    // Panels Claude opened or closed on the host: here too, and the host follows this window again.
    for (const a of Array.isArray(asks) ? asks : []) {
      if (['files', 'terminal', 'browser'].includes(a?.panel) && ['open', 'close'].includes(a.op)) app.agentPanel(a.panel, a.op);
    }
    const before = JSON.stringify(browser.tabs.map(t => PAGE_KEYS.map(k => t[k]))) + browser.active?.id;
    const tabs = pages.filter(p => p && Number.isSafeInteger(p.id) && !p.native).map(tabFor); // MiniBrowser's stay out
    for (const t of browser.tabs) if (!tabs.includes(t)) t.host.remove();
    browser.tabs = tabs;
    const next = tabs.find(t => t.id === active) ?? tabs[0] ?? null;
    if (next !== browser.active || !next) {
      browser.active = next;
      for (const t of tabs) t.host.classList.toggle('hidden', t !== next);
    }
    if (before !== JSON.stringify(browser.tabs.map(t => PAGE_KEYS.map(k => t[k]))) + browser.active?.id) {
      browser.renderTabs();
      browser.syncNav();
    }
  }

  function draw(frame) {
    const t = browser.tabs.find(x => x.mirror && x.id === frame.id);
    if (!t) return;
    t.frameKey = frame.key;
    t.frameW = frame.w;
    t.frameH = frame.h;
    t.img.src = 'data:image/jpeg;base64,' + frame.data;
    if (frame.cursor) t.img.style.cursor = frame.cursor;
  }

  // One request at a time: each waits on the host until the page changes, so pictures come as
  // fast as the link carries them and stop when nothing moves.
  // On the phone the page is laid out at the phone's size (remote-browser.cjs fit), not the PC's.
  const fit = (t) => {
    if (!app.phoneUI || !t?.host) return null;
    const r = t.host.getBoundingClientRect();
    return r.width > 50 && r.height > 50 ? { w: Math.round(r.width), h: Math.round(r.height), scale: Math.min(3, window.devicePixelRatio || 1) } : null;
  };
  async function loop(mine) {
    while (on && run === mine) {
      const t = showing() ? browser.active : null;
      const r = await call('frame', t?.id ?? null, t?.frameKey || '', fit(t)).catch(() => null);
      if (!on || run !== mine) return;
      if (!r) { await sleep(1000); continue; }
      update(r);
      if (r.frame) draw(r.frame);
      else if (r.cursor && t?.img) t.img.style.cursor = r.cursor;
      if (!t) await sleep(500);
    }
  }

  return {
    get on() { return on; },
    // At the start of a session: the host's tabs from its snapshot, then pictures.
    start(view) {
      on = true;
      update({ pages: Array.isArray(view?.pages) ? view.pages : [], active: view?.pageActive });
      loop(++run);
    },
    stop() { on = false; run++; },
    newTab(url = 'about:blank') { send('new', url); },
    navigate(t, url) { t.url = url; send('navigate', t.id, url); },
    activate(t) {
      browser.active = t;
      for (const x of browser.tabs) x.host.classList.toggle('hidden', x !== t);
      browser.renderTabs();
      browser.syncNav();
      send('activate', t.id);
    },
    close(t) { send('close', t.id); },
    command(t, action) { send('command', t.id, action); },
    move(t, target, after) { send('move', t.id, target.id, after); },
  };
}
