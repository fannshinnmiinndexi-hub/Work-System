// Work Remote's screens (work/REMOTE-ACCESS.md): the launch screen with its two choices, the
// history board, Manage accounts, and the window's state while shared or remotely controlled.
import './remote.css';
import { h, icon, iconButton, popupMenu } from '../icons.js';
import { CODE_MAX, isCode } from './code-pattern.js';
import { RemoteTalk } from './talk.js';
import { RemotePointers } from './pointer.js';
const LOGIN_ERRORS = {
  password: 'The account name or password is wrong.',
  'not-shared': "That folder's Work window isn't shared right now. On the host, open it with work-remote and share it.",
  'in-use': 'In use: another computer is controlling this window.',
  unreachable: "Can't reach the host. It has to be awake, with the shared Work window open.",
  deleted: 'The host no longer has this account.',
  wait: 'Too many attempts. Try again in a few minutes.',
  network: "Can't reach the home PC through the Work network. Work has to be open there.",
};
// An error from the main process, without Electron's wrapping.
const plain = (x) => String(x?.message || x).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const base = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p || '';
// A long folder path, shortened in the middle for a menu row.
const shortPath = (p) => (p.length <= 48 ? p : p.slice(0, 18) + '…' + p.slice(-27));
function bytes(n) {
  if (n < 1024) return `${n} B`;
  const [value, unit] = n < 1024 ** 2 ? [n / 1024, 'KB'] : n < 1024 ** 3 ? [n / 1024 ** 2, 'MB'] : [n / 1024 ** 3, 'GB'];
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}
const slug = (p) => base(p).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'work';
function when(t) {
  const d = new Date(t), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const days = Math.round((now - d) / 864e5);
  return days < 7 ? `${days === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long' })} ${time}` : d.toLocaleDateString();
}

export class RemoteUI {
  constructor(app) {
    this.app = app;
    this.service = window.cw.remote;
    this.service.onState(state => this.changed(state));
    this.service.onControl(event => this.controlEvent(event));
    // local | shared (waiting) | controlled (host, a remote PC has control) | viewed (host with control
    // back, the remote PC watching) | remote (this PC controls another; viewing: it handed control over)
    this.mode = 'local';
    this.viewing = false;
    this.account = null; // this folder's account, while shared
    this.controller = null; // the remote PC's name while controlled
    this.session = null; // { host, folder, account } while this PC controls another
    this.overlay = null;

    // While controlled, the host's typing and shortcuts reach nothing. Registered before Work's own
    // window listeners, so it stops them too.
    // Only the chat with the PC in control takes its keys (and nothing else of Work sees them).
    for (const type of ['keydown', 'keyup', 'keypress', 'paste', 'drop', 'contextmenu']) {
      window.addEventListener(type, (e) => {
        const locked = this.mode === 'controlled' || this.watching; // watching: the host has control
        if (locked && this.talk.owns(e.target) && type === 'drop') return; // files dropped on the chat (talk.js takes them)
        if (locked && this.talk.owns(e.target) && type !== 'contextmenu') {
          this.talk.key(e);
          e.stopImmediatePropagation();
          return;
        }
        if (locked && this.asking?.contains(e.target)) return; // the card asking for control
        if (locked) { e.preventDefault(); e.stopImmediatePropagation(); return; }
        // Behind the launch screen Work's shortcuts do nothing; typing in its fields still works.
        if (this.mode !== 'local' || !this.overlay) return;
        const inside = this.overlay.contains(e.target) || !!e.target?.closest?.('.prompt-overlay'); // its confirm dialogs too
        const editing = inside && (e.ctrlKey || e.metaKey) && /^[acvxyz]$/i.test(e.key || '');
        if (!inside || ((e.ctrlKey || e.metaKey) && !editing)) {
          if (!inside) e.preventDefault();
          e.stopImmediatePropagation();
        }
      }, true);
    }
    this.shield = h('div.rm-shield', { 'aria-hidden': 'true' });
    this.notice = h('div.rm-notice', { role: 'status' });
    // Downloads from the host and uploads to it, on the PC in control: one row each, bottom right.
    this.downloads = new Map();
    this.tray = h('div.rm-downloads', { role: 'status', 'aria-label': 'Downloads and uploads' });
    this.service.onDownload((event) => this.downloadEvent(event));
    this.service.onUpload((event) => this.downloadEvent({ ...event, upload: true }));
    this.talk = new RemoteTalk(this); // the chat between the two PCs of a session
    this.pointers = new RemotePointers(this); // each PC's pointer, shown on the other's window
  }

  // The status pill in the title bar, shown while shared or connected.
  titlebarItem() {
    this.pill = h('button.rm-pill', { type: 'button', hidden: true, onclick: () => this.pillMenu() });
    return this.pill;
  }

  get folder() { return this.app.workspace || this.app.info.argWorkspace || ''; }
  // This PC controls another but handed control over: it watches, read-only.
  get watching() { return this.mode === 'remote' && this.viewing; }
  // The other PC of the session, by name.
  get other() { return (this.mode === 'remote' ? this.session?.host : this.controller) || 'The other PC'; }

  // ---------------- state ----------------
  setMode(mode) {
    this.mode = mode;
    this.askDone(); // control changed hands, or the session ended: no question is open any more
    document.body.classList.toggle('rm-controlled', mode === 'controlled');
    document.body.classList.toggle('rm-remote', mode === 'remote');
    document.body.classList.toggle('rm-viewing', this.watching);
    if (mode === 'controlled' || this.watching) {
      document.activeElement?.blur?.();
      document.querySelectorAll('.popup-menu').forEach((m) => m.remove());
      document.body.append(this.shield, this.notice);
    } else { this.shield.remove(); this.notice.remove(); }
    this.talk.follow(mode);
    this.pointers.follow();
    this.renderPill();
    this.renderNotice();
  }

  renderPill() {
    const p = this.pill; if (!p) return;
    const link = { direct: 'Direct', relay: 'Relay' }[this.link];
    const label = { shared: 'Shared', controlled: `Controlled from ${this.controller}`, viewed: `Watched by ${this.controller}`,
      remote: `${this.watching ? 'Watching' : 'Remote'} · ${this.session?.host}` }[this.mode];
    p.hidden = !label;
    if (!label) return;
    p.className = `rm-pill ${this.mode}${this.watching ? ' viewing' : ''}`;
    p.replaceChildren(h('span.rm-dot'), h('span', { text: label }), link && this.mode !== 'shared' ? h('span.rm-link-kind', { text: link }) : '');
    const via = { direct: ' Connected directly.', relay: ' Connected through the relay.' }[this.link] || '';
    p.title = { shared: `Work Remote: this window is shared as “${this.account?.name}”. Waiting for a login.`,
      controlled: `${this.controller} controls this window. Close disconnects it.${via}`,
      viewed: `You have control. ${this.controller} is watching this window.${via}`,
      remote: this.watching ? `${this.session?.host} has control of its ${base(this.session?.folder)} window. You're watching.${via}`
        : `You control ${this.session?.host}'s ${base(this.session?.folder)} window.${via}` }[this.mode];
  }

  renderNotice() {
    // While a question is open it says so, and asks nothing more (her report: a click that seemed to do nothing).
    const ask = h('button.rm-link.rm-ask-btn', { type: 'button', disabled: !!this.askPending, onclick: () => this.askControl() },
      this.askPending ? 'Asking…' : 'Ask for control');
    if (this.mode === 'controlled') {
      this.notice.replaceChildren(icon('laptop', 16),
        h('span', null, h('b', { text: this.controller }), ' is controlling this window. You see the changes here; Minimize and Maximize still work, Close disconnects it.'), ask);
    } else if (this.watching) {
      this.notice.replaceChildren(icon('eye', 16),
        h('span', null, h('b', { text: this.session?.host }), ' has control. You’re watching its window.'), ask);
    }
  }

  // ---------------- control within a session (3.1.2) ----------------
  // The side with control can give it to the other; the other asks for it, and the side with control
  // says yes or no (her ask: "host can ask to control and control computer can ask back").
  // The button says "Asking…" from the click until the other side answers (or a minute goes by).
  async askControl() {
    if (this.askPending) return;
    this.askPending = true;
    this.renderNotice();
    clearTimeout(this.askTimer);
    this.askTimer = setTimeout(() => {
      if (!this.askPending) return;
      this.askDone();
      this.app.toast(`${this.other} hasn’t answered. Ask again if you still need control.`);
    }, 60000);
    try { await this.service.control('ask'); }
    catch (error) { this.askDone(); this.app.toast(plain(error)); }
  }
  askDone() {
    clearTimeout(this.askTimer);
    if (!this.askPending) return;
    this.askPending = false;
    this.renderNotice();
  }
  async giveControl() {
    this.closeAsk();
    try { await this.service.control('give'); } catch (error) { this.app.toast(plain(error)); }
  }
  // From the other PC: it asks for control, or said no to this PC's asking.
  controlEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.refused) { this.askDone(); this.app.toast(`${this.other} kept control.`); }
    if (!event.ask) return;
    const mine = this.mode === 'viewed' || (this.mode === 'remote' && !this.viewing); // this side has control
    if (!mine) return;
    this.closeAsk();
    const no = () => { this.closeAsk(); this.service.control('refuse').catch(() => {}); };
    this.asking = h('div.rm-ask', { role: 'alertdialog', 'aria-label': 'Control asked for' },
      icon('log-in', 18),
      h('span.rm-ask-text', null, h('b', { text: this.other }), ' asks for control.'),
      h('button.btn', { type: 'button', onclick: no }, 'Keep control'),
      h('button.btn.primary', { type: 'button', onclick: () => this.giveControl() }, 'Give control'));
    document.body.append(this.asking);
    this.asking.querySelector('.primary').focus();
  }
  closeAsk() { this.asking?.remove(); this.asking = null; }

  // An answer from the host is late (remote-service.cjs ANSWER_WAIT, her ask): in the middle of the
  // window, stop the session or wait. Waiting, the service checks again every few minutes and asks
  // again only if nothing came from the host meanwhile; the card goes once the answers are in.
  stallCard(stall, host) {
    if (!stall?.asking) { this.stalling?.remove(); this.stalling = null; return; }
    if (this.stalling) return;
    const who = host || 'The other PC';
    const stop = () => { this.stallCard(null); this.disconnect(); };
    const wait = () => { this.stallCard(null); this.service.keepWaiting().catch(error => this.app.toast(plain(error))); };
    const card = h('div.rm-stall-card', { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'rm-stall-title' },
      h('div.rm-stall-head', null, icon('unplug', 20),
        h('b', { id: 'rm-stall-title', text: `${who} hasn't answered for over ${stall.after} seconds` })),
      h('p.rm-stall-text', { text: 'The connection may be dead. Or a large file is still on its way over a slow link.' }),
      h('p.rm-stall-text', { text: `If you wait, Work checks every ${stall.recheck} minutes and asks again only if nothing came from ${who}.` }),
      h('div.rm-stall-buttons', null,
        h('button.btn', { type: 'button', onclick: stop }, 'Stop'),
        h('button.btn.primary', { type: 'button', onclick: wait }, 'Wait')));
    this.stalling = h('div.rm-stall', null, card);
    this.stalling.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); wait(); } });
    document.body.append(this.stalling);
    card.querySelector('.primary').focus();
  }

  async pillMenu() {
    if (this.mode === 'shared') return this.open('shared');
    if (this.mode === 'viewed') {
      popupMenu(this.pill, [
        { label: `${this.controller} is watching`, icon: 'eye', disabled: true },
        '-',
        { label: `Give control to ${this.controller}`, icon: 'log-in', action: () => this.giveControl() },
        { label: `Disconnect ${this.controller}`, icon: 'unplug', action: () => this.service.control('end').catch((error) => this.app.toast(plain(error))) },
      ]);
      return;
    }
    if (this.mode !== 'remote') return;
    const folder = await this.service.downloadFolder().catch(() => '');
    if (this.mode !== 'remote') return;
    popupMenu(this.pill, [
      { label: `${base(this.session.folder)} on ${this.session.host}`, icon: 'monitor', disabled: true },
      '-',
      { label: `Downloads go to: ${shortPath(folder)}`, icon: 'download', disabled: true },
      { label: 'Change…', icon: 'folder-open', action: () => this.chooseDownloads() },
      '-',
      this.viewing ? { label: this.askPending ? 'Asking for control…' : 'Ask for control', icon: 'log-in', disabled: !!this.askPending, action: () => this.askControl() }
        : { label: `Give control to ${this.session.host}`, icon: 'eye', action: () => this.giveControl() },
      { label: 'Disconnect', icon: 'unplug', action: () => this.disconnect() },
    ])?.classList.add('rm-menu'); // above the lock while watching
  }

  // ---------------- downloads (on the PC in control) ----------------
  // Downloads a host's files to this PC, one after another in the tray.
  async download(paths) {
    for (const file of paths) {
      try { this.downloadEvent({ ...(await this.service.download(file)), state: 'starting' }); }
      catch (error) { this.app.toast(plain(error)); return; }
    }
  }

  // Uploads this PC's files into a folder of the host, in the same tray. Each file is tried, so one
  // that can't go (a folder, a fourth at once) doesn't stop the rest.
  async upload(paths, folder) {
    const errors = [];
    for (const file of paths) {
      try { this.downloadEvent({ ...(await this.service.upload(file, folder)), upload: true, state: 'starting' }); }
      catch (error) { errors.push(plain(error)); }
    }
    if (errors.length) this.app.toast(errors[0]);
  }

  // One file of this PC into a folder of the host, in the tray too: its path there once it's in
  // (Chat's attachments, chat.js addFiles).
  async uploadTo(file, folder) {
    this.uploadWaits ??= new Map();
    this.uploadEnds ??= new Map();
    let started;
    try { started = await this.service.upload(file, folder); } catch (error) { throw new Error(plain(error)); }
    const finished = new Promise((resolve, reject) => this.uploadWaits.set(started.id, { resolve, reject }));
    const early = this.uploadEnds.get(started.id); // a small file can be in before its start is answered
    if (early) { this.uploadEnds.delete(started.id); this.uploadEnded(early); }
    else this.downloadEvent({ ...started, upload: true, state: 'starting' });
    return finished;
  }

  uploadEnded(event) {
    const wait = this.uploadWaits?.get(event.id);
    if (!wait) { if (this.uploadWaits) this.uploadEnds.set(event.id, event); return; }
    this.uploadWaits.delete(event.id);
    if (event.state === 'done' && event.path) wait.resolve(event.path);
    else wait.reject(new Error(event.state === 'cancelled' ? `${event.name}: upload cancelled.` : `${event.name}: ${event.error || 'upload failed.'}`));
  }

  // This PC's file picker, then upload of what was chosen.
  async chooseUploads(folder) {
    let paths;
    try { paths = await this.service.chooseUploads(); } catch (error) { this.app.toast(plain(error)); return; }
    if (paths?.length) await this.upload(paths, folder);
  }

  async chooseDownloads() {
    try {
      const folder = await this.service.chooseDownloads();
      if (folder) this.app.toast(`Downloads now go to ${folder}`);
    } catch (error) { this.app.toast(plain(error)); }
  }

  // From the main process: { id, name, state: progress | done | failed | cancelled, received, size, error },
  // with upload: true for an upload (received: what the host has taken).
  downloadEvent(event) {
    if (event.upload && ['done', 'failed', 'cancelled'].includes(event.state)) this.uploadEnded(event);
    let d = this.downloads.get(event.id);
    if (d && event.state === 'starting') return; // progress came first
    if (!d) {
      if (event.state === 'cancelled') return;
      d = { id: event.id, row: h('div.rm-download') };
      this.downloads.set(event.id, d);
      this.tray.append(d.row);
      if (!this.tray.isConnected) document.body.append(this.tray);
    }
    Object.assign(d, event);
    this.renderDownload(d);
    clearTimeout(d.timer);
    if (d.state === 'cancelled') d.timer = setTimeout(() => this.dismissDownload(d), 1500);
    if (d.state === 'done') d.timer = setTimeout(() => this.dismissDownload(d), 20000);
  }

  renderDownload(d) {
    const running = d.state === 'starting' || d.state === 'progress';
    const share = d.size ? Math.min(1, (d.received || 0) / d.size) : d.state === 'done' ? 1 : 0;
    const folder = base((d.path || '').replace(/[\\/][^\\/]*$/, ''));
    const sub = {
      starting: 'Starting…',
      progress: d.size != null ? `${bytes(d.received || 0)} of ${bytes(d.size)}` : 'Starting…',
      done: d.upload ? `${bytes(d.size || 0)} · uploaded to ${folder} on the host` : `${bytes(d.size || 0)} · saved in ${folder}`,
      failed: d.error || (d.upload ? 'The upload failed.' : 'The download failed.'),
      cancelled: 'Cancelled',
    }[d.state] || '';
    d.row.dataset.state = d.state;
    d.row.replaceChildren(...[ // filtered: replaceChildren writes a null out as the text "null"
      h('span.rm-download-ico', null, icon(d.state === 'done' ? 'check' : d.upload ? 'upload' : 'download', 16)),
      h('span.rm-download-text', null,
        h('span.rm-download-name', { text: d.name, title: d.path || d.name }),
        h('span.rm-download-sub', { text: sub, title: sub }),
        running ? h('span.rm-download-bar', null, h('span', { style: { width: `${Math.round(share * 100)}%` } })) : null),
      d.state === 'done' && !d.upload ? h('button.rm-link', { type: 'button', onclick: () => this.service.showDownload(d.id) }, 'Show in folder') : null,
      running
        ? iconButton('x', d.upload ? 'Cancel upload' : 'Cancel download', () => (d.upload ? this.service.cancelUpload(d.id) : this.service.cancelDownload(d.id)), { cls: 'rm-download-x', size: 15 })
        : iconButton('x', 'Close', () => this.dismissDownload(d), { cls: 'rm-download-x', size: 15 })].filter(Boolean));
  }

  dismissDownload(d) {
    clearTimeout(d.timer);
    d.row.remove();
    this.downloads.delete(d.id);
    if (!this.downloads.size) this.tray.remove();
  }

  // The remote PC took control (it signed in), or it left.
  remoteJoined(name) {
    this.controller = name;
    this.close();
    this.setMode('controlled');
  }
  remoteLeft(why = 'disconnected') {
    if (this.mode !== 'controlled' && this.mode !== 'viewed') return;
    const who = this.controller, had = this.mode === 'viewed'; // viewed: this PC had control already
    this.controller = null;
    this.closeAsk();
    this.setMode(this.account?.sharing ? 'shared' : 'local');
    if (had) { this.app.toast(why === 'lost' ? `Lost the connection to ${who}.` : `${who} disconnected.`); return; }
    this.app.chat?.unfollow(); // its own settings, marks and drafts again, nothing of the other PC's left open
    this.app.chat?.reload(); // its conversations, list and usage again (Chat waited while controlled)
    this.app.toast(why === 'lost' ? `Lost the connection to ${who}. You have control again.` : `${who} disconnected. You have control again.`);
  }

  disconnect() { return this.service.disconnect().catch(error => this.app.toast(error.message)); }

  changed(state) {
    this.stallCard(state.mode === 'remote' ? state.stalled : null, state.session?.host);
    const previous = this.mode, wasWatching = this.watching;
    const session = this.session;
    this.account = state.account;
    this.session = state.session;
    this.device = state.device; // this PC's name, as the other side sees it
    this.link = state.link;
    this.viewing = !!state.viewing;
    if (state.mode === previous && (state.mode === 'controlled' || state.mode === 'viewed')) return this.renderPill(); // e.g. it went direct
    // Control handed over within the session: on the host, its own again (the PC in control watches)…
    if (state.mode === 'viewed' && previous === 'controlled') {
      this.closeAsk();
      this.setMode('viewed');
      this.app.chat?.unfollow(); // its own settings, marks and drafts again
      this.app.chat?.reload();
      this.app.remoteWorkspace.taken(true);
      this.app.toast(`You have control. ${this.controller} is watching.`);
      return;
    }
    // …or taken back by the PC in control.
    if (state.mode === 'controlled' && previous === 'viewed') {
      this.closeAsk();
      this.setMode('controlled'); // its notice says so
      return;
    }
    if (state.mode === 'controlled') return this.remoteJoined(state.controller);
    if (previous === 'controlled' || previous === 'viewed') this.remoteLeft(state.reason);
    // On the PC in control: it handed control over and watches, or has it back.
    if (state.mode === 'remote' && previous === 'remote' && wasWatching !== this.watching) {
      this.closeAsk();
      this.setMode('remote');
      if (!this.watching) { // watching: its notice says so
        this.app.chat?.unfollow(); // its own settings and drafts again (it showed the host's)
        this.app.remoteWorkspace.taken(false);
        this.app.toast('You have control again.');
      }
      return;
    }
    if (wasWatching && state.mode !== 'remote') this.app.chat?.unfollow();
    this.setMode(state.mode);
    if (previous === 'remote' && state.mode !== 'remote') {
      this.app.remoteWorkspace.leave();
      this.app.toast(state.reason === 'lost' ? 'Lost the connection to ' + session?.host + '.' : 'Disconnected from ' + session?.host + '.');
    }
    if (previous !== 'local' && state.mode === 'local') this.open('home');
    // Shared by itself at sign-in (remote-workspace.cjs shareAtSignIn), not from this screen: show that it is.
    if (previous === 'local' && state.mode === 'shared' && this.overlay && this.view === 'home') this.open('shared');
  }

  // ---------------- screens ----------------
  async open(view = 'home', data) {
    if (this.mode === 'controlled') return;
    if (!this.overlay) {
      this.card = h('div.rm-card', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Work Remote' });
      this.overlay = h('div.rm-overlay', null, this.card);
      // No way past this screen until the folder is shared or this PC signs in to another; only the
      // window buttons stay usable (Close quits as usual).
      this.overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (this.mode !== 'local') this.close(); } });
      document.body.append(this.overlay);
      document.body.classList.add('rm-open');
    }
    this.view = view;
    const ticket = this.ticket = (this.ticket || 0) + 1;
    try {
      // The Work Remote app (info.remoteOnly) is only the controller: no account of its own, nothing to manage.
      if (view === 'home') [this.own, this.board] = await Promise.all([this.app.info.remoteOnly ? null : this.service.accountFor(this.folder), this.service.history()]);
      if (view === 'manage') this.list = await this.service.accounts();
      if (view === 'settings') this.settings = await this.service.settings();
    } catch (error) {
      if (this.ticket === ticket && this.overlay) this.card.replaceChildren(this.head('Work Remote'), h('p.rm-error', { text: error.message }));
      return;
    }
    if (this.ticket !== ticket || !this.overlay || this.mode === 'controlled') return;
    this.card.replaceChildren(...this[`view_${view}`](data).filter(Boolean));
    (this.card.querySelector('[autofocus]') || this.card.querySelector('input, .rm-choice, button.primary'))?.focus();
  }

  close() { this.ticket = (this.ticket || 0) + 1; this.overlay?.remove(); this.overlay = null; document.body.classList.remove('rm-open'); }

  head(title, back) {
    return h('div.rm-head', null,
      back ? iconButton('arrow-left', 'Back', back, { cls: 'rm-back', size: 17 }) : h('span.rm-mark', null, icon('remote', 20, 1.6)),
      h('div.rm-title', { text: title }));
  }

  folderChip(folder = this.folder) {
    return h('div.rm-folder', { title: folder }, icon('folder', 15), h('span.rm-folder-name', { text: base(folder) }), h('span.rm-folder-path', { text: folder }));
  }

  view_home(error) {
    const only = !!this.app.info.remoteOnly;
    const own = this.own;
    const sharing = own?.sharing;
    const board = this.board || [];
    return [
      this.head('Work Remote'),
      h('p.rm-lead', { text: only ? 'Sign in to the Work account on your home PC to control its Work and Work Chat from here.' : 'Open this window from another computer, or open a window shared from one. One computer controls it at a time.' }),
      only ? null : this.folderChip(),
      h('div.rm-choices', null,
        only ? null : own
          ? this.choice('remote', sharing ? 'This folder is shared' : 'Share this folder', sharing ? `As “${own.name}”. Show the connection code.` : `It already has an account, “${own.name}”.`, () => this.shareExisting(own))
          : this.choice('user-plus', 'Create a Work account', 'For this folder on this PC. Another PC can then sign in to this window.', () => this.open('create')),
        this.choice('log-in', 'Sign in to a Work account', 'Enter the connection code from the host, then the account name and password.', () => this.open('login')),
      ),
      board.length ? h('div.rm-section', null,
        h('div.rm-label', null, icon('history', 14), 'History'),
        h('div.rm-board', null, ...board.map((e) => this.boardRow(e)))) : null,
      error ? h('div.rm-error', { role: 'alert', text: error }) : null,
      h('div.rm-foot', null,
        h('button.rm-link', { type: 'button', onclick: () => this.open('settings') }, icon('globe', 14), 'Connection settings'),
        only ? null : h('button.rm-link', { type: 'button', onclick: () => this.open('manage') }, icon('settings', 14), 'Manage accounts')),
    ];
  }

  // How the two PCs connect: directly when they can (like RustDesk), or always through the relay,
  // plus the relay address and the STUN servers a direct link needs across networks.
  view_settings() {
    const s = this.settings;
    const option = (value, title, text) => h('label.rm-option', null,
      h('input', { type: 'radio', name: 'rm-connection', value, checked: s.connection === value }),
      h('span.rm-option-text', null, h('span.rm-option-title', { text: title }), h('span.rm-option-sub', { text })));
    const relay = h('input.rm-input', { value: s.relay, placeholder: s.network ? '' : s.relayInUse || 'https://…', spellcheck: 'false', autocomplete: 'off' });
    const stun = h('input.rm-input', { value: s.stun.join(', '), spellcheck: 'false', autocomplete: 'off' });
    const nodes = h('input.rm-input', { value: s.nodes.join(', '), spellcheck: 'false', autocomplete: 'off' });
    const withNetwork = s.networkAvailable || !!s.network;
    const err = h('div.rm-error', { role: 'alert' });
    const submit = h('button.btn.primary', { type: 'submit' }, 'Save');
    const form = h('form.rm-form', null,
      h('div.rm-field', { role: 'radiogroup', 'aria-label': 'Connection' },
        h('span.rm-field-label', { text: 'Connection' }),
        option('direct', 'Direct when possible', 'After signing in, the two PCs try to connect to each other, which is much faster. If they can’t, the session stays on the relay.'),
        option('relay', 'Always through the relay', 'Every message goes through the relay. Slower, but works on any network.'),
        s.directAvailable ? null : h('span.rm-hint', { text: 'Direct links aren’t available in this copy of Work.' })),
      this.field('Relay address', relay, s.relayFromEnvironment
        ? `In use now: ${s.relayInUse}, set by WORK_REMOTE_RELAY, which overrides this.`
        : `Both PCs use the relay to sign in and to find each other. In use now: ${s.relayInUse || 'none'}. A code from a quick tunnel carries its own address.`),
      this.field('STUN servers', stun, 'They tell each PC its public address, for a direct link across networks. Third-party services; separate them with commas.'),
      withNetwork ? this.field('Shared nodes', nodes, 'For the Work network: free servers run by EasyTier’s community. They introduce your PCs, and pass traffic on when the PCs can’t connect directly; it stays encrypted. Use the same list on every PC.') : null,
      h('p.rm-note', { text: 'Changes apply the next time you share or sign in. Each PC has its own settings; the host decides whether it accepts direct links.' }),
      err,
      h('div.rm-actions', null, h('button.btn', { type: 'button', onclick: () => this.open('home') }, 'Cancel'), submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        this.settings = await this.service.saveSettings({
          connection: form.querySelector('input[name="rm-connection"]:checked')?.value || 'direct',
          relay: relay.value, stun: stun.value, ...(withNetwork ? { nodes: nodes.value } : {}),
        });
        this.app.toast('Connection settings saved.');
        this.open('home');
      } catch (x) { err.textContent = plain(x); submit.disabled = false; }
    });
    return [this.head('Connection settings', () => this.open('home')), this.networkBlock(s), form];
  }

  // The Work network (work/electron/remote-network.cjs): made on the PC that stays at home, joined
  // once from each other PC with its pair code. While in one, Work Remote goes through it.
  networkBlock(s) {
    const n = s.network;
    if (!s.networkAvailable && !n) return null;
    const err = h('div.rm-error', { role: 'alert' });
    const act = async (button, work) => {
      err.textContent = '';
      button.disabled = true;
      try { this.settings = await work(); this.open('settings'); }
      catch (x) { err.textContent = plain(x); button.disabled = false; }
    };
    const box = h('div.rm-code-box.rm-network', { 'data-network': n ? n.role : 'none' }, h('div.rm-label', null, icon('globe', 14), 'Work network'));
    if (!n) {
      const code = h('input.rm-input.rm-code-input', { placeholder: 'Pair code from the home PC', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Pair code' });
      const join = h('button.btn', { type: 'button' }, 'Join');
      const make = this.app.info.remoteOnly ? null : h('button.btn', { type: 'button' }, 'Make one on this PC');
      join.onclick = () => code.value.trim() ? act(join, () => this.service.joinNetwork(code.value)) : code.focus();
      if (make) make.onclick = () => act(make, () => this.service.createNetwork());
      box.append(
        h('p.rm-note', { text: this.app.info.remoteOnly
          ? 'A private network for Work Remote only, with no relay address or tunnel to set up. The home PC makes it in its Work (Connection settings) and shows a pair code; paste it here once.'
          : 'A private network for Work Remote only, with no relay address or tunnel to set up. Make it on the PC that stays at home; each other PC joins once with the home PC’s pair code.' }),
        h('div.rm-network-row', null, code, join),
        make ? h('div.rm-network-row', null, make) : null, err);
      return box;
    }
    const copy = iconButton('copy', 'Copy the pair code', async (e, b) => {
      await navigator.clipboard?.writeText(n.code).catch(() => {});
      b.replaceChildren(icon('check', 16)); setTimeout(() => b.replaceChildren(icon('copy', 16)), 1200);
    }, { cls: 'rm-copy', size: 16 });
    const [tone, text] = n.error ? ['bad', n.error]
      : !n.running ? ['wait', 'Starting…']
      : n.role === 'home' ? ['ok', 'Running. PCs in this network can reach this PC’s Work Remote.']
      : n.reached === true ? ['ok', 'Connected to the home PC.']
      : n.reached === false ? ['bad', 'Can’t reach the home PC yet. Work has to be open there.']
      : ['wait', 'Looking for the home PC…'];
    const leave = h('button.btn', { type: 'button' }, 'Leave the network');
    leave.onclick = () => {
      if (!leave.dataset.sure) { leave.dataset.sure = '1'; leave.textContent = 'Leave? Sessions through it end. Click again'; return; }
      act(leave, () => this.service.leaveNetwork());
    };
    box.append(
      h('div.rm-network-status', { 'data-tone': tone }, h(tone === 'wait' ? 'span.rm-dot.pulse' : 'span.rm-dot'), h('span', { text: (n.role === 'home' ? 'This PC is home. ' : 'Joined. ') + text })),
      h('div.rm-label.rm-network-code-label', { text: 'Pair code' }),
      h('div.rm-code-row', null, h('span.rm-code', { text: n.code }), copy),
      h('div.rm-code-sub', { text: 'Enter it once on each other PC. Keep it private: anyone with it can join the network, though they still need an account and its password to sign in.' }),
      h('div.rm-network-row', null, leave), err);
    // While it starts or looks for the home PC, the status updates itself.
    if (tone === 'wait') setTimeout(() => { if (this.view === 'settings' && box.isConnected) this.refreshNetwork(box); }, 1500);
    return box;
  }

  async refreshNetwork(box) {
    const s = await this.service.settings().catch(() => null);
    if (!s || this.view !== 'settings' || !box.isConnected) return;
    this.settings = s;
    box.replaceWith(this.networkBlock(s) || h('div'));
  }

  choice(ico, title, text, onclick) {
    return h('button.rm-choice', { type: 'button', onclick },
      h('span.rm-choice-ico', null, icon(ico, 20, 1.6)),
      h('span.rm-choice-text', null, h('span.rm-choice-title', { text: title }), h('span.rm-choice-sub', { text })),
      icon('chevron-right', 16));
  }

  boardRow(e) {
    const row = h('div.rm-entry', { role: 'button', tabindex: '0', title: `Sign in to ${base(e.folder)} on ${e.host}` },
      h('span.rm-entry-ico', null, icon('monitor', 18)),
      h('span.rm-entry-text', null,
        h('span.rm-entry-title', { text: base(e.folder) }),
        h('span.rm-entry-sub', { text: `${e.host} · ${e.account} · ${when(e.lastUsed)}` })),
      h('span.rm-entry-status'),
      iconButton('x', 'Remove from history', async () => { await this.service.forget(e.id); this.open('home'); }, { cls: 'rm-entry-x', size: 15 }));
    const go = () => this.signIn({ entryId: e.id }, row);
    row.addEventListener('click', go);
    row.addEventListener('keydown', (k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); go(); } });
    return row;
  }

  view_create() {
    const name = h('input.rm-input', { value: slug(this.folder), spellcheck: 'false', autocomplete: 'off', autofocus: true });
    const pass = h('input.rm-input', { type: 'password', autocomplete: 'new-password' });
    const again = h('input.rm-input', { type: 'password', autocomplete: 'new-password' });
    const err = h('div.rm-error', { role: 'alert' });
    const submit = h('button.btn.primary', { type: 'submit' }, 'Create and share');
    const form = h('form.rm-form', null,
      this.field('Folder', this.folderChip()),
      this.field('Account name', name),
      this.field('Password', pass),
      this.field('Confirm password', again),
      h('p.rm-note', { text: 'The account belongs to this folder on this PC. Work keeps it in its own app data, not in the folder or its repository. You keep control here until a remote login takes over.' }),
      err,
      h('div.rm-actions', null, h('button.btn', { type: 'button', onclick: () => this.open('home') }, 'Cancel'), submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (pass.value !== again.value) { err.textContent = "The passwords don't match."; again.focus(); return; }
      submit.disabled = true;
      try {
        const a = await this.service.createAccount({ folder: this.folder, name: name.value, password: pass.value });
        this.startSharing(await this.service.share(a.id));
      } catch (x) { err.textContent = x.message; submit.disabled = false; }
    });
    return [this.head('Create a Work account', () => this.open('home')), form];
  }

  async shareExisting(a) {
    try { this.startSharing(a.sharing ? a : await this.service.share(a.id)); }
    catch (error) { this.open('home', error.message); }
  }

  startSharing(account) {
    this.account = account;
    this.open('shared');
  }

  view_shared() {
    const a = this.account;
    const copy = iconButton('copy', 'Copy the code', async (e, b) => {
      await navigator.clipboard?.writeText(a.code).catch(() => {});
      b.replaceChildren(icon('check', 16)); setTimeout(() => b.replaceChildren(icon('copy', 16)), 1200);
    }, { cls: 'rm-copy', size: 16 });
    return [
      this.head('Sharing this window'),
      this.folderChip(),
      h('div.rm-code-box', null,
        h('div.rm-label', { text: 'Connection code' }),
        h('div.rm-code-row', null, h('span.rm-code', { text: a.code }), copy),
        h('div.rm-code-sub', null, 'Account ', h('b', { text: a.name }), '. Give the other PC the code, the account name and the password.')),
      h('div.rm-wait', null, h('span.rm-dot.pulse'), h('span', { text: 'Waiting for a remote login. You still control Work here; it stays reachable while this window is open, minimized too.' })),
      h('div.rm-actions', null,
        h('button.btn', { type: 'button', onclick: () => this.stopSharing() }, 'Stop sharing'),
        h('button.btn.primary', { type: 'button', onclick: () => this.close() }, 'Back to Work')),
    ];
  }

  async stopSharing() {
    try { await this.service.stopSharing(this.account.id); }
    catch (error) { this.app.toast(error.message); return; }
    this.app.toast('Sharing is off. The account stays; share it again from Work Remote.');
    this.open('home');
  }

  view_login() {
    const code = h('input.rm-input.rm-code-input', { placeholder: 'Paste the connection code', spellcheck: 'false', autocomplete: 'off', maxlength: String(CODE_MAX), autofocus: true });
    const account = h('input.rm-input', { spellcheck: 'false', autocomplete: 'username' });
    const pass = h('input.rm-input', { type: 'password', autocomplete: 'current-password' });
    const err = h('div.rm-error', { role: 'alert' });
    const submit = h('button.btn.primary', { type: 'submit' }, 'Sign in');
    const form = h('form.rm-form', null,
      this.field('Connection code', code, 'Shown on the host when it shares the window.'),
      this.field('Account name', account),
      this.field('Password', pass),
      h('p.rm-note', { text: "After you sign in, the history board remembers this login. The password is kept encrypted by Windows on this PC and isn't shown." }),
      err,
      h('div.rm-actions', null, h('button.btn', { type: 'button', onclick: () => this.open('home') }, 'Cancel'), submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isCode(code.value)) { err.textContent = 'Paste the full connection code shown by the host.'; code.focus(); return; }
      this.signIn({ code: code.value.trim(), account: account.value.trim(), password: pass.value }, null, { err, submit });
    });
    return [this.head('Sign in to a Work account', () => this.open('home')), form];
  }

  // From the form (err, submit), or from a history entry (row).
  async signIn(request, row, form) {
    if (row) {
      row.classList.add('busy');
      row.querySelector('.rm-entry-status').replaceChildren(h('span.spin', null, icon('loader', 15)));
    }
    if (form) { form.err.textContent = ''; form.submit.disabled = true; form.submit.textContent = 'Signing in…'; }
    const res = await this.service.login(request).catch(() => ({ ok: false, error: 'unreachable' }));
    if (!res.ok) {
      const msg = LOGIN_ERRORS[res.error] || 'Sign in failed.';
      if (row) return this.open('home', msg);
      form.err.textContent = msg; form.submit.disabled = false; form.submit.textContent = 'Sign in';
      return;
    }
    try { await this.app.remoteWorkspace.ready(); } catch { return; }
    if (this.mode !== 'remote') return;
    this.close();
    this.app.toast(`You control ${base(res.folder)} on ${res.host}.`);
  }

  view_manage() {
    const list = this.list || [];
    return [
      this.head('Manage accounts', () => this.open('home')),
      h('p.rm-lead', { text: 'Work accounts created on this PC. Each belongs to one folder.' }),
      list.length ? h('div.rm-accounts', null, ...list.map((a) => this.accountRow(a))) : h('div.rm-empty', { text: 'No accounts on this PC yet.' }),
    ];
  }

  accountRow(a) {
    const here = this.account?.id === a.id;
    const toggle = h('button.rm-switch' + (a.sharing ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(!!a.sharing), title: a.sharing ? 'Turn sharing off' : 'Share again' });
    toggle.addEventListener('click', async () => {
      if (a.sharing) {
        await this.service.stopSharing(a.id);
        if (here) { this.account = null; this.setMode('local'); }
      } else if (a.folder.toLowerCase() === this.folder.toLowerCase()) return this.shareExisting(a);
      else return this.app.toast(`Open ${base(a.folder)} with work-remote to share it; only its own window can be shared.`);
      this.open('manage');
    });
    const row = h('div.rm-account', null,
      h('div.rm-account-main', null,
        h('span.rm-entry-ico', null, icon('key', 17)),
        h('span.rm-entry-text', null,
          h('span.rm-entry-title', { text: a.name }),
          h('span.rm-entry-sub', { text: a.folder, title: a.folder })),
        h('span.rm-share-state', { text: a.sharing ? `Shared · ${a.code}` : 'Not shared' }),
        toggle),
      h('div.rm-account-actions', null,
        h('button.rm-link', { type: 'button', onclick: () => this.changePassword(a, row) }, 'Change password'),
        h('button.rm-link.danger', { type: 'button', onclick: () => this.deleteAccount(a) }, 'Delete')));
    return row;
  }

  changePassword(a, row) {
    if (row.querySelector('.rm-pw')) return;
    const pass = h('input.rm-input', { type: 'password', placeholder: 'New password', autocomplete: 'new-password' });
    const again = h('input.rm-input', { type: 'password', placeholder: 'Confirm', autocomplete: 'new-password' });
    const err = h('div.rm-error', { role: 'alert' });
    const form = h('form.rm-pw', null, h('div.rm-pw-row', null, pass, again,
      h('button.btn', { type: 'button', onclick: () => form.remove() }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, 'Save')), err);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (pass.value !== again.value) { err.textContent = "The passwords don't match."; return; }
      try { await this.service.changePassword(a.id, pass.value); form.remove(); this.app.toast(`Password changed for “${a.name}”. Saved logins elsewhere need the new one.`); }
      catch (x) { err.textContent = x.message; }
    });
    row.append(form);
    pass.focus();
  }

  async deleteAccount(a) {
    const i = await this.app.choose({ title: `Delete “${a.name}”?`,
      text: 'Any connection using it ends now, and no one can sign in with it again, even from a PC that saved the password. The folder itself is not touched.',
      buttons: ['Cancel', 'Delete'] });
    if (i !== 1) return this.open('manage');
    try { await this.service.deleteAccount(a.id); this.open('manage'); }
    catch (error) { this.app.toast(error.message); }
  }

  field(label, control, hint) {
    return h('label.rm-field', null, h('span.rm-field-label', { text: label }), control, hint ? h('span.rm-hint', { text: hint }) : null);
  }
}
