// The chat between the two PCs of a Work Remote session: a small window floating at the bottom
// right, folded into a round button. Each side is named by its PC: this one's name (state.device),
// the other's from the session. On the host it sits above the lock, the one thing its person can
// click and type in (remote.js lets its keys through; main.cjs too, while its box has the focus).
// Files go through it too, either way, like WeChat (2026-12-11; remote-talk-files.cjs): chosen with
// the paperclip, dropped on it or pasted; each is a card, and the other side saves it by itself.
import { h, icon, iconButton, popupMenu } from '../icons.js';

const SPOT = 'work-remote-chat-spot';
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  : n < 1073741824 ? `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB` : `${(n / 1073741824).toFixed(1)} GB`);
const shortPath = (p) => (p && p.length > 44 ? '…' + p.slice(-43) : p || '');
const plain = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
// A pasted picture's bytes, as base64.
const base64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export class RemoteTalk {
  constructor(remote) {
    this.remote = remote;
    this.service = remote.service;
    this.lines = [];
    this.cards = new Map(); // a file's id -> { card, file, mine }
    this.on = false; // in a session
    this.service.onTalk((line) => this.add(line));
    this.service.onTalkFile?.((patch) => this.fileChanged(patch));

    // A click opens it; a drag only moves it (dragged: set by drag(), read by the click after).
    this.bubble = h('button.rt-bubble', { type: 'button', title: 'Chat (drag to move)', 'aria-label': 'Chat',
      onclick: () => { if (!this.dragged) this.show(true); this.dragged = false; } }, icon('message', 20));
    this.title = h('span.rt-title');
    this.list = h('div.rt-list', { role: 'log', 'aria-live': 'polite' });
    this.input = h('textarea.rt-input', { rows: 1, placeholder: 'Message', 'aria-label': 'Message', maxlength: 2000 });
    this.input.addEventListener('keydown', (e) => this.key(e));
    this.input.addEventListener('input', () => this.fit());
    this.input.addEventListener('paste', (e) => this.pasted(e)); // while locked, remote.js hands it over (key)
    this.input.addEventListener('focus', () => this.service.typing(true).catch(() => {}));
    this.input.addEventListener('blur', () => this.service.typing(false).catch(() => {}));
    const head = h('div.rt-head', null, icon('message', 15), this.title,
      iconButton('folder', 'Where received files go', (_e, b) => this.folderMenu(b), { size: 15, cls: 'rt-folder' }),
      iconButton('minus', 'Fold', () => this.show(false), { size: 15 }));
    this.box = h('div.rt-box', { role: 'dialog', 'aria-label': 'Work Remote chat', hidden: true },
      head, this.list, h('div.rt-foot', null,
        iconButton('paperclip', 'Send files', () => this.chooseFiles(), { size: 16, cls: 'rt-attach' }),
        this.input, iconButton('send', 'Send', () => this.send(), { size: 16, cls: 'rt-send' })));
    // Files dropped on the window, or on its folded button.
    for (const el of [this.box, this.bubble]) {
      el.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; el.classList.add('rt-drop'); });
      el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('rt-drop'); });
      el.addEventListener('drop', (e) => {
        el.classList.remove('rt-drop');
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        if (el === this.bubble) this.show(true);
        this.dropped([...e.dataTransfer.files]);
      });
    }
    // Where she put it: the distance of its bottom-right corner from the window's, shared by the
    // window and its button (folding keeps it in place), kept for next time.
    try { this.spot = JSON.parse(localStorage.getItem(SPOT)); } catch { this.spot = null; }
    this.drag(head);
    this.drag(this.bubble);
    addEventListener('resize', () => this.place());
  }

  // This side ('host' or 'control') and the names of the two.
  get hosting() { return this.remote.mode === 'controlled' || this.remote.mode === 'viewed'; }
  get side() { return this.hosting ? 'host' : 'control'; }
  get other() { return (this.hosting ? this.remote.controller : this.remote.session?.host) || 'Other PC'; }
  name(side) { return side === this.side ? (this.remote.device || 'This PC') : this.other; }
  owns(node) { return !!node && this.box.contains(node); }

  // Follows the window's Work Remote mode: there in a session, gone otherwise.
  async follow(mode) {
    const on = mode === 'controlled' || mode === 'viewed' || mode === 'remote';
    if (on === this.on) { this.title.textContent = this.other; return; }
    this.on = on;
    document.body.classList.toggle('rt-on', on);
    this.lines = [];
    this.cards.clear();
    this.list.replaceChildren();
    this.input.value = '';
    if (!on) { this.bubble.remove(); this.box.remove(); return; }
    this.title.textContent = this.other;
    this.box.hidden = true;
    this.bubble.hidden = false;
    document.body.append(this.bubble, this.box);
    this.place();
    // Lines from before a reload of this window, in the same session.
    const before = await this.service.talk().catch(() => []);
    if (this.on && !this.lines.length) for (const line of before) this.add(line, true);
  }

  show(open) {
    this.box.hidden = !open;
    this.bubble.hidden = open;
    this.place();
    if (open) {
      this.list.scrollTop = this.list.scrollHeight;
      this.input.focus();
    } else if (this.owns(document.activeElement)) document.activeElement.blur();
  }

  add(line, quiet = false) {
    if (!this.on || !(line?.text || line?.file)) return;
    const last = this.lines.at(-1);
    this.lines.push(line);
    const mine = line.side === this.side;
    const near = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    const head = !last || last.side !== line.side || line.at - last.at > 5 * 60000;
    this.list.append(h('div.rt-line' + (mine ? '.mine' : ''), null,
      head ? h('div.rt-who', null, h('b', { text: this.name(line.side) }), ' ' + clock(line.at)) : null,
      line.file ? this.fileCard(line) : h('div.rt-text', { text: line.text, title: clock(line.at) })));
    if (near || mine) this.list.scrollTop = this.list.scrollHeight;
    if (mine || quiet) return;
    // From the other PC: the window opens if it was folded (without taking the focus from her work).
    if (this.box.hidden) {
      this.box.hidden = false;
      this.bubble.hidden = true;
      this.place();
      this.list.scrollTop = this.list.scrollHeight;
    }
  }

  key(e) {
    if (e.type === 'paste') return this.pasted(e);
    if (e.type !== 'keydown' || e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
    else if (e.key === 'Escape') { e.preventDefault(); this.show(false); }
  }

  fit() {
    this.input.style.height = 'auto';
    this.input.style.height = Math.min(this.input.scrollHeight, 96) + 'px';
  }

  async send() {
    const text = this.input.value.trim();
    if (!text) return;
    this.input.value = '';
    this.fit();
    try { await this.service.say(text); } catch (error) {
      if (!this.input.value) { this.input.value = text; this.fit(); }
      this.remote.app.toast(plain(error));
    }
  }

  // ---------------- files ----------------
  async chooseFiles() {
    try {
      const paths = await this.service.talkChoose();
      if (paths?.length) await this.sendFiles(paths);
    } catch (error) { this.remote.app.toast(plain(error)); }
  }
  async sendFiles(paths) {
    try { await this.service.talkSend(paths); } catch (error) { this.remote.app.toast(plain(error)); }
  }
  dropped(files) {
    const paths = files.map((f) => { try { return window.cw.fs.pathForFile(f); } catch { return ''; } }).filter(Boolean);
    if (!paths.length) return this.remote.app.toast('Only files on this PC can be sent.');
    this.sendFiles(paths);
  }
  // Files copied in Explorer go as they are; a picture with no file (a screenshot) is kept first.
  async pasted(e) {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return; // words paste as usual
    e.preventDefault();
    const paths = files.map((f) => { try { return window.cw.fs.pathForFile(f); } catch { return ''; } });
    if (paths.some(Boolean)) this.sendFiles(paths.filter(Boolean));
    for (const f of files.filter((f, i) => !paths[i] && f.type.startsWith('image/'))) {
      try { await this.service.talkPaste(await base64(f), f.type); } catch (error) { this.remote.app.toast(plain(error)); }
    }
  }
  async folderMenu(anchor) {
    const folder = await this.service.talkFolder().catch(() => '');
    const r = anchor.getBoundingClientRect();
    popupMenu({ x: r.right - 280, y: r.bottom + 4 }, [
      { label: `Received files go to: ${shortPath(folder)}`, icon: 'download', disabled: true },
      '-',
      { label: 'Open the folder', icon: 'folder-open', action: () => this.service.talkOpenFolder().catch((error) => this.remote.app.toast(plain(error))) },
      { label: 'Change…', icon: 'folder', action: async () => {
        try { const to = await this.service.talkChooseFolder(); if (to) this.remote.app.toast(`Received files go to ${to}.`); }
        catch (error) { this.remote.app.toast(plain(error)); }
      } },
    ])?.classList.add('rm-menu'); // above the lock
  }

  // A file's card: a picture or an icon, its name and size, and how it's going. A click opens it
  // (this PC's copy: the one sent, or the one saved here once it has come).
  fileCard(line) {
    const file = { ...line.file };
    const card = h('div.rt-file', { role: 'button', tabindex: '0' });
    this.cards.set(file.id, { card, file, mine: line.side === this.side });
    card.addEventListener('click', (e) => { if (!e.target.closest('button')) this.openFile(file.id); });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.openFile(file.id); } });
    this.drawFile(file.id);
    return card;
  }
  drawFile(id) {
    const c = this.cards.get(id);
    if (!c) return;
    const f = c.file, going = f.state === 'progress', done = f.state === 'done';
    const pct = f.size ? Math.min(100, Math.floor(((f.received || 0) / f.size) * 100)) : 0;
    const status = going ? `${c.mine ? 'Sending' : 'Receiving'}… ${pct}%`
      : done ? (c.mine ? 'Sent' : 'Saved') : f.state === 'cancelled' ? 'Cancelled' : f.state === 'failed' ? `Didn’t go through. ${f.error || ''}`.trim() : '';
    const openable = done || (c.mine && f.state !== 'failed');
    c.card.className = `rt-file ${f.state || ''}${openable ? ' openable' : ''}`;
    c.card.title = done && !c.mine && f.path ? `Saved in ${f.path}` : f.name;
    c.card.replaceChildren(
      f.thumb ? h('img.rt-file-thumb', { src: f.thumb, alt: '' }) : h('span.rt-file-icon', null, icon('file', 22, 1.5)),
      h('span.rt-file-info', null,
        h('span.rt-file-name', { text: f.name }),
        h('span.rt-file-meta', { text: `${bytes(f.size)}${status ? ' · ' + status : ''}` }),
        going ? h('span.rt-file-bar', null, h('span', { style: { width: pct + '%' } })) : null),
      going ? iconButton('x', 'Cancel', () => this.service.talkCancel(id).catch((error) => this.remote.app.toast(plain(error))), { size: 14, cls: 'rt-file-act' })
        : done ? iconButton('folder-open', 'Show in folder', () => this.service.talkShow(id).catch((error) => this.remote.app.toast(plain(error))), { size: 14, cls: 'rt-file-act' }) : null);
  }
  fileChanged(patch) {
    const c = this.cards.get(patch?.id);
    if (!c) return;
    Object.assign(c.file, patch);
    this.drawFile(patch.id);
  }
  openFile(id) {
    const c = this.cards.get(id);
    if (!c || !(c.file.state === 'done' || (c.mine && c.file.state !== 'failed'))) return;
    this.service.talkOpen(id).catch((error) => this.remote.app.toast(plain(error)));
  }

  // Puts the window and its button at her spot (else the stylesheet's corner), each kept whole
  // inside Work's window.
  place() {
    for (const el of [this.box, this.bubble]) {
      if (!this.spot) { el.style.right = el.style.bottom = ''; continue; }
      if (el.hidden || !el.isConnected) continue;
      const { width, height } = el.getBoundingClientRect();
      el.style.right = Math.max(0, Math.min(innerWidth - width, this.spot.right)) + 'px';
      el.style.bottom = Math.max(0, Math.min(innerHeight - height, this.spot.bottom)) + 'px';
    }
  }

  // Dragged by the window's title bar or by the button; a press that doesn't move is a click.
  drag(handle) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (handle !== this.bubble && e.target.closest('button'))) return;
      const el = handle === this.bubble ? this.bubble : this.box;
      const r = el.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
      let moved = false;
      handle.setPointerCapture(e.pointerId);
      const move = (m) => {
        const dx = m.clientX - x0, dy = m.clientY - y0;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        el.classList.add('rt-dragging');
        this.spot = { right: Math.max(0, Math.min(innerWidth - r.width, innerWidth - r.right - dx)),
          bottom: Math.max(0, Math.min(innerHeight - r.height, innerHeight - r.bottom - dy)) };
        this.place();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        el.classList.remove('rt-dragging');
        if (!moved) return;
        this.dragged = handle === this.bubble; // the click that follows isn't one
        try { localStorage.setItem(SPOT, JSON.stringify(this.spot)); } catch {}
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }
}
