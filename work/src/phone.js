import { h, icon, iconButton, popupMenu } from './icons.js';

// Work Chat Android (electron/phone.cjs, phone-link.cjs, phone-bridge.js): both of its sides in Work's page.
//   phoneHost: on the PC, what a phone showing this window's Chat needs of it.
//   startPhone: on the phone, Chat alone in this window's folder on the PC (info.phone), kept in
//   step with the PC (chat.js phoneStart), with Work's panels one at a time over the conversation.

// ---------- on the PC ----------
// state: the conversations and panel terminals running here, and what changed of Chat's saved state
// (cw.chat… in localStorage) since that phone last asked; getStore: one as it is here now; setStore: one changed on the phone, told to
// this page as another window's change would be; adopt: a conversation the phone started, taken in
// here at once; addTerm, closeTerm: a panel terminal opened or closed on the phone; usage: a fresh plan
// usage reading (a click on the phone's meter); screens: terminals as they show here now, for a phone
// that hasn't them yet (terminal-screen.mjs). Each phone also
// says which conversations it shows while she looks at it, and hears which this window shows while
// she looks here: neither alerts for what she is looking at on the other (chat.js notify).
const shared = (k) => /^cw\.chat(\.|$)/.test(k) && k !== 'cw.chat.side';
export function phoneHost(app) {
  const turns = new Map();
  const seen = new Map(); // phone -> Map(key -> the value it has)
  const lookers = new Map(); // phone -> { ids: the conversations she looks at there, at }
  let turnSeq = 0;
  return {
    state(phone, looking) {
      lookers.set(phone, { ids: Array.isArray(looking) ? looking.filter((x) => typeof x === 'string').slice(0, 8) : [], at: Date.now() });
      let had = seen.get(phone);
      if (!had) seen.set(phone, had = new Map());
      const store = {}, now = new Set();
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!shared(k)) continue;
        now.add(k);
        const v = localStorage.getItem(k);
        if (had.get(k) !== v) { store[k] = v; had.set(k, v); }
      }
      for (const k of had.keys()) if (!now.has(k)) { store[k] = null; had.delete(k); }
      const terms = app.terminal.terms.filter((t) => t.ptyId).map((t) => ({ ptyId: t.ptyId, title: t.title, exited: !!t.exited }));
      return { chats: app.chat?.remoteChats() ?? [], terms, store, looking: app.chat?.lookingAt() ?? [] };
    },
    // Is she looking at this conversation on a phone (as of its last ask, a few seconds at most)?
    looking: (id) => [...lookers.values()].some((l) => Date.now() - l.at < 5000 && l.ids.includes(id)),
    setStore(key, value, phone) {
      if (!shared(key)) return false;
      const oldValue = localStorage.getItem(key);
      if (value === null) seen.get(phone)?.delete(key); else seen.get(phone)?.set(key, value);
      if (oldValue === value) return true;
      if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: value, storageArea: localStorage, url: location.href }));
      return true;
    },
    // One of Chat's saved values as it is here now: a phone limited to some folders saves its lists
    // into the PC's (phone-link.cjs storeIn), keeping the rest where they are.
    getStore: (key) => (shared(key) ? localStorage.getItem(key) : null),
    forget(phone) { seen.delete(phone); lookers.delete(phone); return true; },
    adopt: (chat) => app.chat?.adoptChats([chat], []),
    // A phone's turn at typing into a Claude Code here (phone-link.cjs turn): a token to let go with.
    async turn(ptyId) {
      const release = await app.chat?.hostTurn(ptyId);
      if (!release) return null;
      const token = 'turn-' + (++turnSeq);
      const timer = setTimeout(() => turns.get(token)?.(), 120e3); // a phone gone quiet never keeps it
      turns.set(token, () => { clearTimeout(timer); turns.delete(token); release(); });
      return token;
    },
    release(token) { turns.get(token)?.(); return true; },
    // A new terminal of the panel, from the phone: here as a tab of this window's own (its panel shows
    // it when she opens it), its shell in the folder.
    async addTerm() {
      const t = await app.terminal.add({ focus: false });
      return t?.ptyId ? { id: t.ptyId, title: t.title } : null;
    },
    // A fresh plan usage reading, asked from the phone (a click on its meter): read here as a click here
    // would (chat.js refreshUsageLive); true once it came.
    usage() {
      return new Promise((resolve) => { if (!app.chat?.refreshUsageLive((ok) => resolve(!!ok), null, true)) resolve(false); });
    },
    // Terminals as they show here, drawn again on the phone: the screen whole (Claude Code's box too)
    // with the lines above it (terminal.js screens).
    screens: (ids) => app.terminal.screens(ids),
    closeTerm(ptyId) {
      const t = app.terminal.terms.find((x) => x.ptyId === ptyId);
      if (t) app.terminal.remove(t);
      return !!t;
    },
  };
}

// ---------- on the phone ----------
const PANELS = [['files', 'folder', 'Files'], ['terminal', 'terminal', 'Terminal'], ['browser', 'globe', 'Browser']];
// Keys a phone's keyboard lacks, for a terminal: above it while a terminal shows.
const KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl+C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C']];
const sizeText = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

export async function startPhone(app, info) {
  document.documentElement.classList.add('phone');
  document.body.classList.add('phone');
  app.api.clear();
  app.setChat(true);
  app.chat.setSide(false, false);
  if (info.argWorkspace) app.onWorkspaceChanged(info.argWorkspace);
  app.phoneUI = new PhoneUI(app, info);
  await app.chat.phoneStart();
  let open = null;
  try { open = JSON.parse(new URLSearchParams(location.search).get('open') || 'null'); } catch {}
  if (open) await Promise.resolve(app.chat.openFrom(open)).catch(() => {});
}

class PhoneUI {
  constructor(app, info) {
    this.app = app;
    this.key = info.phone?.key || '';
    this.shown = null; // the panel over the conversation
    this.filesReady = null;
    // A phone restricted to folders has no terminals of the PC's (phone-link.cjs).
    const panels = info.phone?.access?.full === false ? PANELS.filter(([name]) => name !== 'terminal') : PANELS;
    this.buttons = Object.fromEntries(panels.map(([name, ico, label]) => [name, iconButton(ico, label, () => this.toggle(name), { cls: 'tb-toggle', size: 19 })]));
    document.getElementById('titlebar').append(h('div.tb-phone', null, ...panels.map(([name]) => this.buttons[name])));
    this.keys = h('div.phone-keys', { hidden: true }, ...KEYS.map(([label, seq]) => h('button', { type: 'button', text: label, onpointerdown: (e) => e.preventDefault(),
      onclick: () => { const t = app.terminal.active; if (t?.ptyId && !t.exited) window.cw.pty.write(t.ptyId, seq); } })));
    document.body.append(this.keys);
    // The keyboard's bar: only while a terminal has the keyboard.
    document.addEventListener('focusin', () => this.keyBar());
    document.addEventListener('focusout', () => setTimeout(() => this.keyBar(), 0));
    // Panel terminals take the phone's size when it shows them (chat.js phoneSize keeps Chat's at the PC's).
    window.addEventListener('resize', () => { if (this.shown === 'terminal') app.terminal.fitActive(); });
  }

  // ---- panels: one at a time, over the conversation ----
  toggle(name) { if (this.shown === name) this.close(); else this.show(name); }

  show(name) {
    const app = this.app;
    if (this.shown !== name) {
      app.chatPanels = [name];
      app.applyChatLayout();
    }
    app.chat.setRight(true);
    if (name === 'files' && !this.filesReady && app.workspace) this.filesReady = app.files.openRoot(app.workspace).catch((e) => { this.filesReady = null; app.toast(e.message); });
    if (name === 'terminal') { if (!app.terminal.terms.length) app.terminal.add().catch((e) => app.toast(e.message)); else requestAnimationFrame(() => app.terminal.fitActive()); }
    // The PC's pages; a new tab there only when it has none.
    if (name === 'browser') window.cw.remote.browser('frame', null, '').then((r) => { if (Array.isArray(r?.pages) && !r.pages.some((p) => !p.native)) app.browser.mirror.newTab(); }).catch(() => {});
  }

  close() {
    this.app.chatPanels = [];
    this.app.applyChatLayout();
  }

  // After every layout (main.js applyChatLayout): the buttons, and the browser's pictures only while it shows.
  laidOut() {
    const app = this.app;
    this.shown = app.chat.rightOpen ? app.chatPanels[0] || null : null;
    for (const [name, b] of Object.entries(this.buttons)) b.classList.toggle('on', this.shown === name);
    const mirror = app.browser.mirror;
    if (this.shown === 'browser' && !mirror.on) mirror.start({ pages: [], pageActive: null });
    else if (this.shown !== 'browser' && mirror.on) mirror.stop();
    this.keyBar();
  }

  keyBar() {
    const t = this.app.terminal.active;
    this.keys.hidden = !(this.shown === 'terminal' && t && document.activeElement && t.el.contains(document.activeElement));
    document.body.classList.toggle('phone-keys-on', !this.keys.hidden);
  }

  // ---- terminals: the PC window's panel terminals (phoneHost.addTerm, closeTerm) ----
  // From each sync (chat.js phoneSync): new ones come in, gone ones go; one just made here is kept
  // until the PC lists it.
  syncTerms(list, output, sizes = null) {
    const T = this.app.terminal;
    const pc = new Map((Array.isArray(list) ? list : []).filter((t) => Number.isSafeInteger(t?.ptyId)).map((t) => [t.ptyId, t]));
    const history = new Map(Array.isArray(output) ? output : []);
    for (const t of [...T.terms]) {
      if (!t.ptyId || pc.has(t.ptyId) || Date.now() - (t.born || 0) < 8000) continue;
      T.remove(t, false);
    }
    for (const [id, c] of pc) {
      const t = T.terms.find((x) => x.ptyId === id);
      if (t) { if (c.exited && !t.exited) { t.exited = true; t.term.write('\r\n\x1b[90m[process exited]\x1b[0m\r\n'); } continue; }
      T.add({ mirror: { ptyId: id, title: typeof c.title === 'string' ? c.title : 'Terminal', exited: !!c.exited }, output: history.get(id) || '', size: sizes?.get(id), focus: false })
        .then((tab) => { tab.born = 0; if (this.shown === 'terminal') requestAnimationFrame(() => T.fitActive()); }).catch(() => {});
    }
  }

  closeTerminal(ptyId) { window.cw.phone.closeTerminal(ptyId).catch(() => {}); }

  // ---------- alerts ----------
  // Claude finished or asks, and she isn't looking at it (chat.js notify): the phone's own notification
  // (MainActivity.Bridge.notify), whose tap opens the conversation here; with the app on screen, the
  // chime too.
  alert(S, kind, title) {
    const ask = kind === 'permission', W = window.WorkChat;
    const text = ask ? 'Claude is asking you something.' : 'Claude replied.', open = JSON.stringify({ session: S.id, account: S.account || '',
      folder: S.cwd || S.t?.meta.cwd || this.app.workspace || '' }); // its folder: tapped, the phone shows that folder's Chat (chat.js openFrom)
    // The app's chime and vibration, as Settings › Phone has them (Alerts.java); Chat's Sound still says whether it chimes.
    if (W?.alert) return W.alert(title, text, open, ask, !!this.app.chat.settings.sound);
    W?.notify?.(title, text, open, ask);
    if (!document.hidden) this.app.chat.ring(kind);
  }

  // ---- the folder picker (2.6.44; before, Open folder… and Add a folder did nothing on the phone) ----
  // The PC's folders, as far as this phone's account may open them (phone-link.cjs dirs): a sheet from
  // the bottom; a tap goes into a folder, Open picks the one shown. Starts beside the folder Chat is in.
  // Resolves to the folder's path, or null.
  pickFolder() {
    document.querySelector('.phone-pick')?.remove();
    return new Promise((resolve) => {
      const here = this.app.workspace || '';
      const crumb = h('div.phone-pick-path');
      const list = h('div.phone-pick-list', { role: 'list' });
      const openBtn = h('button.btn.phone-pick-open', { type: 'button', text: 'Open this folder' });
      let at = '';
      const done = (value) => { sheet.remove(); document.removeEventListener('keydown', key, true); resolve(value); };
      const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
      const row = (ico, text, onclick, hint) => h('button.phone-pick-row', { type: 'button', onclick }, icon(ico, 17, 1.6),
        h('span.phone-pick-name', { text }), hint ? h('span.phone-pick-hint', { text: hint }) : null);
      const go = async (p, instead = '') => {
        list.replaceChildren(h('div.phone-pick-note', { text: 'Reading the PC’s folders…' }));
        let r;
        try { r = await window.cw.phone.dirs(p); } catch (e) {
          if (p) return go(instead); // gone, or not this account's: the folder Chat is in, else the start
          list.replaceChildren(h('div.phone-pick-note', { text: e.message }));
          return;
        }
        at = r.path || '';
        crumb.textContent = at || (this.app.info?.phone?.access?.full === false ? 'Your folders' : 'This PC');
        openBtn.disabled = !at;
        const rows = [];
        if (at) rows.push(row('arrow-up', r.parent ? '..' : 'Back to the start', () => go(r.parent || ''), r.parent || ''));
        // At the start: drives (full access) as they are; the account's folders by name, the path beside.
        const drive = (d) => /^[A-Za-z]:[\\/]?$/.test(d.path);
        for (const d of r.dirs) rows.push(at ? row('folder', d.name, () => go(d.path))
          : drive(d) ? row('hard-drive', d.name, () => go(d.path))
          : row('folder', d.path.split(/[\\/]/).filter(Boolean).pop() || d.path, () => go(d.path), d.path));
        if (at && !r.dirs.length) rows.push(h('div.phone-pick-note', { text: 'No folders in here.' }));
        list.replaceChildren(...rows);
        list.scrollTop = 0;
      };
      openBtn.onclick = () => { if (at) done(at); };
      const sheet = h('div.phone-pick', { onclick: (e) => { if (e.target === sheet) done(null); } },
        h('div.phone-pick-box', { role: 'dialog', 'aria-label': 'Open a folder' },
          h('div.phone-pick-head', null, h('span', { text: 'Open a folder' }),
            h('button.phone-pick-x', { type: 'button', 'aria-label': 'Cancel', onclick: () => done(null) }, icon('x', 16, 1.8))),
          crumb, list, h('div.phone-pick-foot', null, openBtn)));
      document.addEventListener('keydown', key, true);
      document.body.append(sheet);
      const parent = here.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
      go(parent && parent !== here && /[\\/]/.test(parent) ? (/^[A-Za-z]:$/.test(parent) ? parent + '\\' : parent) : here, here);
    });
  }

  // Settings › Phone (her ask, 2026-12-07): which volume the chime plays at, and a vibration, so a
  // reply is noticed with the volume at 0. The app keeps them (Alerts.java), not the PC. And the
  // account this phone signed in with (2.6.44), with Sign out.
  settingsSection(field) {
    const W = window.WorkChat;
    const p = this.app.info?.phone || {};
    const signOut = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); window.cw.phone.signOut(); } }, icon('log-out', 14, 1.7), 'Sign out');
    const account = p.account ? [field('Signed in as', signOut, `${p.account} on ${p.pc || 'your PC'}: ${p.access?.full === false
      ? 'only ' + (p.access.folders.length === 1 ? 'its folder' : `its ${p.access.folders.length} folders`) + ' (' + p.access.folders.map((f) => f.split(/[\\/]/).filter(Boolean).pop()).join(', ') + ')'
      : 'every folder'}. Sign out, and this phone asks for an account again.`)] : [];
    if (!W?.alertSettings) return account.length ? account : null;
    let now = {};
    try { now = JSON.parse(W.alertSettings()) || {}; } catch {}
    const select = (key, options) => {
      const s = h('select.chat-set-input');
      for (const [v, l] of options) s.append(h('option', { value: v, text: l, selected: v === now[key] }));
      s.onchange = () => { now[key] = s.value; W.setAlertSettings(JSON.stringify({ [key]: s.value })); };
      return h('span.chat-set-select', null, s, icon('chevron-down', 14, 1.8));
    };
    const tryIt = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); W.tryAlert(false, !!this.app.chat.settings.sound); } }, icon('play', 14, 1.7), 'Try');
    return [
      h('div.chat-set-note.chat-set-where', { text: 'For this phone’s notifications of Claude’s replies and questions. Saved on the phone.' }),
      field('Sound plays at', select('stream', [['media', 'Media volume'], ['alarm', 'Alarm volume']]), 'The volume the chime follows. Sound in General turns it off.'),
      field('Vibrate', select('vibrate', [['silent', 'When the volume is 0'], ['always', 'Always'], ['off', 'Never']]), 'So a reply is noticed when the phone is quiet.'),
      field('Try it', tryIt, 'A reply’s chime and vibration, as they are set now.'),
      ...account,
    ];
  }

  // Looked at here: its notification goes.
  seen(S) { if (S) window.WorkChat?.seen?.(JSON.stringify({ session: S.id, account: S.account || '' })); }

  // ---- files to and from the phone (phone.cjs file, upload) ----
  fileUrl(file, download = false) {
    const q = new URLSearchParams({ k: this.key, p: file });
    if (download) q.set('dl', '1');
    return 'file?' + q.toString();
  }

  // To the phone's Downloads (the app downloads them itself: MainActivity.Bridge.download).
  download(paths) {
    for (const p of paths) {
      const name = p.split(/[\\/]/).pop();
      const url = new URL(this.fileUrl(p, true), location.href).href;
      if (window.WorkChat?.download) window.WorkChat.download(url, name);
      else { const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); }
    }
    this.app.toast(paths.length > 1 ? `Downloading ${paths.length} files to the phone…` : `Downloading ${paths[0].split(/[\\/]/).pop()} to the phone…`);
  }

  // The phone's picker, then each file into that folder on the PC; its path there.
  pick(multiple = true) {
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', multiple, style: { display: 'none' } });
      input.onchange = () => { resolve([...input.files]); input.remove(); };
      document.body.append(input);
      input.click();
    });
  }

  async chooseUploads(folder) {
    const files = await this.pick(true);
    for (const f of files) {
      try { await this.upload(f, folder); } catch (e) { this.app.toast(e.message); }
    }
  }

  // One file into a folder of the PC: a line at the bottom while it goes, its path once it's in.
  upload(file, folder) {
    const row = h('div.phone-transfer', null, icon('upload', 15), h('span.phone-transfer-name', { text: file.name }), h('span.phone-transfer-pct', { text: '0%' }));
    (this.transfers ||= document.body.appendChild(h('div.phone-transfers'))).append(row);
    const q = new URLSearchParams({ k: this.key, d: folder, n: file.name });
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', 'upload?' + q.toString());
      x.upload.onprogress = (e) => { if (e.lengthComputable) row.lastChild.textContent = Math.floor((e.loaded / e.total) * 100) + '%'; };
      const end = (error, path) => {
        row.remove();
        if (error) reject(new Error(`${file.name}: ${error}`));
        else { this.app.toast(`${file.name} (${sizeText(file.size)}) is in ${folder.split(/[\\/]/).pop()} on the PC.`); resolve(path); }
      };
      x.onload = () => { let r = {}; try { r = JSON.parse(x.responseText); } catch {} x.status === 200 && r.path ? end(null, r.path) : end(r.error || 'upload failed.'); };
      x.onerror = () => end('the line to the PC broke off.');
      x.send(file);
    });
  }

  // The tree's menu on the phone (files.js treeMenu): a long press or the ⋯ of a row.
  treeMenu(files, at, p) {
    const info = files.menuInfo(p);
    const isRoot = p === files.root;
    const many = info.count > 1 ? ` ${info.count} items` : '';
    const act = (name) => () => files.treeAction(name, p);
    const copy = (text) => () => navigator.clipboard.writeText(text).catch(() => {});
    popupMenu(at, [
      ...(isRoot ? [] : [{ label: `Download${many} to the phone`, icon: 'download', action: () => files.downloadTargets(p) }]),
      { label: 'Upload from the phone…', icon: 'upload', action: () => files.uploadInto(p) },
      '-',
      { label: 'New file…', icon: 'file-plus', action: act('new-file') },
      { label: 'New folder…', icon: 'folder-plus', action: act('new-folder') },
      '-',
      ...(isRoot ? [] : [{ label: `Cut${many}`, action: act('cut') }, { label: `Copy${many}`, icon: 'copy', action: act('copy') }]),
      { label: 'Paste', action: act('paste'), disabled: !info.canPaste },
      ...(isRoot ? [] : [
        { label: `Duplicate${many}`, action: act('duplicate') },
        ...(many ? [] : [{ label: 'Rename…', action: act('rename') }]),
        { label: `Delete${many}`, icon: 'trash', action: act('delete') },
      ]),
      { label: info.undo ? `Undo ${info.undo}` : 'Undo', action: act('undo'), disabled: !info.undo },
      '-',
      { label: 'Copy path', action: copy(p) },
    ]);
  }
}
