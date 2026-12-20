'use strict';

// The browser through Work Remote, the host's end. Pages load and run on the host only; the PC in
// control sees them as pictures and sends what she does: tab actions (run by the host's browser
// panel, so both windows show the same tabs), clicks, wheel, keys and text (sent into the host's
// page as input, as the agent's tools are), and copying (the host's clipboard text comes back).
// What would open on the host's screen, where no one sees it, is asked on the PC in control
// instead: a page's alert, confirm or prompt, its file picker, a drop-down list, and (through
// `ask`) site permissions and download notices.
const { clipboard, dialog } = require('electron');
const { createHash } = require('node:crypto');
const path = require('node:path');
const filePicker = require('./file-picker.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const TAB_OPS = new Set(['new', 'navigate', 'activate', 'close', 'command', 'move']);
const MAX_WIDTH = 1600; // wider pictures are scaled down before they travel
const QUALITY = 62;
const WAIT = 1500; // a picture request waits this long for the page to change
const WORLD = 1004; // an isolated world of its own, for the drop-down lists
const CURSORS = new Set(['default', 'pointer', 'text', 'crosshair', 'move', 'wait', 'progress', 'help', 'not-allowed', 'grab', 'grabbing',
  'col-resize', 'row-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'e-resize', 'n-resize', 'ne-resize', 'nw-resize',
  's-resize', 'se-resize', 'sw-resize', 'w-resize', 'vertical-text', 'cell', 'context-menu', 'alias', 'copy', 'no-drop', 'zoom-in', 'zoom-out']);
const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
// The page's focused element (inside open shadow roots and same-site frames) takes typing.
const EDITING = `(() => { let e = document.activeElement;
  for (;;) { if (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; else if (e?.tagName === 'IFRAME') { try { e = e.contentDocument.activeElement; } catch { break; } } else break; }
  return !!e && (e.isContentEditable || e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i.test(e.type))); })()`;
const BUTTONS = { left: 1, right: 2, middle: 4 };
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const text = (v, max = 4000) => String(v ?? '').slice(0, max);
const inside = (root, file) => {
  if (typeof root !== 'string' || typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// pageFor(record, id): the host's page with that id ({ content, capture?, visible? }), or null.
// pagesOf(record): all its pages. controlled(record): another PC controls it now.
// view(record, method, ...args), given with each action: runs the host renderer's remoteWorkspace method.
// folderOf(record): the folder it shares.
function createRemoteBrowser({ pageFor, pagesOf = () => [], controlled = () => false, folderOf = () => null }) {
  const sizes = new WeakMap(); // content -> [innerWidth, innerHeight]
  const fitted = new Map(); // content -> { key, timer }: laid out at a phone's size (fit)
  const cursors = new WeakMap(); // content -> CSS cursor
  const watched = new WeakMap(); // content -> the record whose session watches its dialogs
  const questions = new Map(); // record -> Map(id -> { id, kind, ..., resolve })
  const dialogs = new WeakMap(); // content -> the question for its open dialog
  let seq = 0;

  // A question for the PC in control; null if the session ends first.
  function ask(record, question) {
    if (!questions.has(record)) questions.set(record, new Map());
    const id = ++seq;
    return new Promise(resolve => questions.get(record).set(id, { ...question, id, resolve }));
  }
  // What the PC in control has to answer; a notice is told once.
  function pending(record) {
    const list = [...(questions.get(record)?.values() || [])].map(({ resolve, ...q }) => q);
    for (const q of list) if (q.kind === 'notice') { questions.get(record).get(q.id).resolve(true); questions.get(record).delete(q.id); }
    return list;
  }
  function answer(record, id, value) {
    const q = questions.get(record)?.get(id);
    if (!q) return false;
    questions.get(record).delete(id);
    q.resolve(value ?? null);
    return true;
  }

  function cdp(content) {
    const connection = content.debugger;
    if (!connection.isAttached()) connection.attach('1.3');
    return (method, params) => connection.sendCommand(method, params);
  }
  // Input waits for the page to take it, but not for long: a click that opens the page's confirm
  // returns only once it's answered, and a call held 15 s would end the session (remote-service.cjs).
  const briefly = promise => Promise.race([promise, sleep(2000)]);

  // A page's own dialogs and file picker, while the PC in control uses it: asked there.
  function watchDialogs(record, content) {
    if (content.isDestroyed() || watched.get(content) === record) return;
    const first = !watched.has(content);
    watched.set(content, record);
    let send;
    try { send = cdp(content); } catch { return; } // its developer tools hold it
    // A dialog closed by the page itself, or by going elsewhere (a reload says nothing of it): its
    // question goes.
    const dropped = () => {
      const id = dialogs.get(content), owner = watched.get(content);
      dialogs.delete(content);
      if (owner && id) answer(owner, id, null);
    };
    // Going elsewhere with a dialog open: it's dismissed here (else the page would wait on it, unseen).
    if (first) content.on('did-start-navigation', e => {
      if (!e.isMainFrame || e.isSameDocument || !dialogs.has(content)) return;
      dropped();
      content.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    });
    if (first) content.debugger.on('message', (_e, method, params) => {
      const owner = watched.get(content);
      if (method === 'Page.javascriptDialogClosed') dropped();
      else if (method === 'Page.javascriptDialogOpening') {
        if (!owner || !controlled(owner)) return; // the host's own: the usual dialog, on the host
        const id = seq + 1; // the question's, below
        dialogs.set(content, id);
        ask(owner, { kind: 'dialog', type: text(params.type, 20), message: text(params.message), value: text(params.defaultPrompt), url: text(params.url, 300) })
          .then(a => (dialogs.get(content) === id ? send('Page.handleJavaScriptDialog', { accept: !!a?.accept, promptText: typeof a?.text === 'string' ? a.text : undefined }) : null))
          .catch(() => {}); // closed meanwhile (the page went on, or the session ended)
      } else if (method === 'Page.fileChooserOpened') {
        if (filePicker.agentsOwn(content)) return; // an agent's click: it gives the files itself (browser_upload)
        const multiple = params.mode === 'selectMultiple';
        const chosen = owner && controlled(owner)
          // Her files, uploaded into the host's folder first (browser-mirror.js): their paths there,
          // and only there (a page must not be handed the host's other files).
          ? ask(owner, { kind: 'files', multiple }).then(files => (Array.isArray(files) ? files.filter(f => inside(folderOf(owner), f)) : null))
          : dialog.showOpenDialog(owner?.win, { properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'] }).then(r => (r.canceled ? null : r.filePaths));
        chosen.then(files => Array.isArray(files) && files.length && send('DOM.setFileInputFiles', { files: files.map(String), backendNodeId: params.backendNodeId }))
          .catch(() => {});
      }
    });
    filePicker.hold(content, 'remote').catch(() => {});
  }

  function watch(content) {
    if (cursors.has(content)) return;
    cursors.set(content, 'default');
    content.on('cursor-changed', (_e, type) => cursors.set(content, CURSORS.has(type) ? type : type === 'hand' ? 'pointer' : 'default'));
  }

  async function size(content) {
    const s = await briefly(content.executeJavaScript('[innerWidth, innerHeight]', false).catch(() => null)); // a page in a dialog doesn't answer
    if (Array.isArray(s) && s.every(n => Number.isFinite(n) && n > 0)) sizes.set(content, s);
    return sizes.get(content) || [960, 640];
  }

  // Work Chat Android's browser panel: the page laid out at the phone's size while the phone shows it
  // (its pictures asked for with fit: { w, h, scale }), and back to the PC's a few seconds after the
  // phone stops asking. Seen on the PC meanwhile, it shows at that size too.
  async function fit(content, f) {
    const ok = f && [f.w, f.h].every(n => Number.isInteger(n) && n >= 100 && n <= 4000);
    const key = ok ? `${f.w}x${f.h}x${f.scale}` : '';
    const had = fitted.get(content);
    if (had) clearTimeout(had.timer);
    if (!key) { if (had) unfit(content); return; }
    const timer = setTimeout(() => unfit(content), 4000);
    timer.unref?.();
    fitted.set(content, { key, timer });
    if (had?.key === key) return;
    const scale = Number.isFinite(f.scale) ? Math.min(3, Math.max(1, f.scale)) : 2;
    await briefly(cdp(content)('Emulation.setDeviceMetricsOverride', { width: f.w, height: f.h, deviceScaleFactor: scale, mobile: true }).catch(() => {}));
    sizes.delete(content);
  }
  function unfit(content) {
    const had = fitted.get(content);
    if (!had) return;
    clearTimeout(had.timer);
    fitted.delete(content);
    sizes.delete(content);
    if (!content.isDestroyed()) cdp(content)('Emulation.clearDeviceMetricsOverride').catch(() => {});
  }

  async function picture(page) {
    const { content } = page;
    if (fitted.has(content)) { // the page's own size, as the phone has it laid out
      const shot = await briefly(cdp(content)('Page.captureScreenshot', { format: 'jpeg', quality: QUALITY }).catch(() => null));
      if (!shot?.data) return null;
      const jpeg = Buffer.from(shot.data, 'base64');
      return { jpeg, key: createHash('sha1').update(jpeg).digest('base64') };
    }
    const image = page.capture ? await page.capture().catch(() => null) : await content.capturePage().catch(() => null);
    if (!image || image.isEmpty()) return null;
    const { width } = image.getSize();
    const small = width > MAX_WIDTH ? image.resize({ width: MAX_WIDTH, quality: 'good' }) : image;
    const jpeg = small.toJPEG(QUALITY);
    return { jpeg, key: createHash('sha1').update(jpeg).digest('base64') };
  }

  // The host's tabs and questions, and the picture of one when it has changed since `last` (its key).
  async function frame(record, view, id, last, phoneFit) {
    for (const p of pagesOf(record)) if (p?.content) watchDialogs(record, p.content);
    // Each reading takes the host's asks (panels Claude opened): none may be lost between two.
    const asks = [];
    const read = async () => {
      const r = await view(record, 'browserPages');
      asks.push(...(r?.asks || []));
      return { ...r, asks, questions: pending(record) };
    };
    let tabs = await read();
    const page = id == null ? null : pageFor(record, id);
    if (!page || page.content.isDestroyed()) return tabs;
    watch(page.content);
    if (phoneFit !== undefined) {
      for (const c of fitted.keys()) if (c !== page.content) unfit(c); // one page at the phone's size: the one it shows
      await fit(page.content, phoneFit);
    }
    const end = Date.now() + WAIT;
    for (;;) {
      const shot = await picture(page);
      if (shot && shot.key !== last) {
        const [w, h] = await size(page.content);
        tabs = await read();
        return { ...tabs, frame: { id, key: shot.key, data: shot.jpeg.toString('base64'), w, h, cursor: cursors.get(page.content) } };
      }
      if (Date.now() > end || page.content.isDestroyed()) break;
      // A hidden page or a minimized host is drawn off screen for each picture: less often.
      const hidden = page.visible === false || record.win.isMinimized() || !record.win.isVisible();
      await sleep(hidden ? 600 : 110);
      if (questions.get(record)?.size) break; // a question waits: answer at once
    }
    return { ...(await read()), same: true, cursor: cursors.get(page.content) };
  }

  // A drop-down list under a press: its options, for the PC in control to show (a list open on the
  // host can't be clicked through input, and would show only there).
  async function dropDown(content, x, y) {
    const code = `(() => { const e = document.elementFromPoint(${x}, ${y});
      if (!e || e.tagName !== 'SELECT' || e.multiple || e.size > 1 || e.disabled) return null;
      globalThis.__workSelect = e;
      return { options: [...e.options].map(o => ({ label: o.label || o.text, disabled: o.disabled || !!o.parentElement?.disabled })), index: e.selectedIndex }; })()`;
    return briefly(content.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch(() => null));
  }
  function choose(content, index) {
    const code = `(() => { const e = globalThis.__workSelect; if (!e || !e.isConnected) return false;
      e.focus(); e.selectedIndex = ${index};
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
    return briefly(content.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch(() => false));
  }

  // One piece of her input, into the host's page. The host's own keyboard and mouse stay locked
  // (main.cjs blockNativeInput); this input is let through.
  async function input(record, id, ev) {
    const page = pageFor(record, id);
    if (!page || page.content.isDestroyed() || !ev || typeof ev !== 'object') return false;
    const { content } = page;
    watchDialogs(record, content);
    const raw = cdp(content), send = (method, params) => briefly(raw(method, params));
    const modifiers = (ev.mods || []).reduce((m, k) => m | (MODS[k] || 0), 0);
    content.workRemoteInput = (content.workRemoteInput || 0) + 1;
    try {
      if (ev.kind === 'mouse' || ev.kind === 'wheel') {
        const [w, h] = sizes.get(content) || await size(content);
        const x = Math.round(num(ev.fx, 0, 1) * w), y = Math.round(num(ev.fy, 0, 1) * h);
        const button = BUTTONS[ev.button] ? ev.button : 'none';
        if (ev.kind === 'wheel') {
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, modifiers, deltaX: num(ev.dx, -5000, 5000), deltaY: num(ev.dy, -5000, 5000) });
        } else {
          const type = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' }[ev.type];
          if (!type) return false;
          if (type === 'mousePressed' && button === 'left') {
            const list = await dropDown(content, x, y);
            if (list) return { select: list };
          }
          if (type === 'mousePressed') content.focus();
          await send('Input.dispatchMouseEvent', { type, x, y, modifiers, button, buttons: num(ev.buttons, 0, 31) | 0,
            clickCount: type === 'mouseMoved' ? 0 : num(ev.clicks, 1, 3) | 0 });
          // A tap on the phone: whether it landed in something to type into (its keyboard comes up then).
          if (ev.typing === true && type === 'mouseReleased') {
            await sleep(60);
            return { typing: (await briefly(content.executeJavaScriptInIsolatedWorld(WORLD, [{ code: EDITING }]).catch(() => false))) === true };
          }
        }
      } else if (ev.kind === 'select') {
        return choose(content, num(ev.index, 0, 100000) | 0);
      } else if (ev.kind === 'text' && typeof ev.text === 'string' && ev.text) {
        await send('Input.insertText', { text: ev.text.slice(0, 20000) });
      } else if (ev.kind === 'key' && typeof ev.key === 'string' && ev.key.length <= 32) {
        const typed = ev.key === 'Enter' ? '\r' : ev.key.length === 1 && !(modifiers & (MODS.ctrl | MODS.alt | MODS.meta)) ? ev.key : '';
        const key = { key: ev.key, code: String(ev.code || '').slice(0, 32), windowsVirtualKeyCode: num(ev.keyCode, 0, 255) | 0, modifiers };
        await send('Input.dispatchKeyEvent', { ...key, type: typed ? 'keyDown' : 'rawKeyDown', text: typed, unmodifiedText: typed });
        await send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
        // Copy or cut: what the page put on the host's clipboard comes back to her PC.
        if ((modifiers & MODS.ctrl) && /^[cx]$/i.test(ev.key)) { await sleep(150); return { copied: clipboard.readText() }; }
      } else return false;
      return true;
    } finally { if (!--content.workRemoteInput) delete content.workRemoteInput; }
  }

  return {
    ask,
    // The session ended: what it was asked goes unanswered (a page's dialog is dismissed), and the
    // host's pages have their own file picker back.
    release(record) {
      const open = questions.get(record);
      questions.delete(record);
      for (const q of open?.values() || []) q.resolve(null);
      for (const p of pagesOf(record)) {
        const content = p?.content;
        if (!content || content.isDestroyed() || watched.get(content) !== record) continue;
        watched.set(content, null);
        filePicker.free(content, 'remote');
      }
    },
    async action(record, view, args) {
      const [op, ...rest] = args;
      if (op === 'frame') return frame(record, view, rest[0] ?? null, typeof rest[1] === 'string' ? rest[1] : '', rest[2] && typeof rest[2] === 'object' ? rest[2] : undefined);
      if (op === 'input') return input(record, rest[0], rest[1]);
      if (op === 'answer') return answer(record, rest[0], rest[1]);
      if (TAB_OPS.has(op)) return view(record, 'browser', op, ...rest);
      throw new Error('Unknown browser action.');
    },
  };
}

module.exports = { createRemoteBrowser };
