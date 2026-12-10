// The chat between the two PCs of a Work Remote session: a small window floating at the bottom
// right, folded into a round button. Each side is named by its PC: this one's name (state.device),
// the other's from the session. On the host it sits above the lock, the one thing its person can
// click and type in (remote.js lets its keys through; main.cjs too, while its box has the focus).
import { h, icon, iconButton } from '../icons.js';

const SPOT = 'work-remote-chat-spot';
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export class RemoteTalk {
  constructor(remote) {
    this.remote = remote;
    this.service = remote.service;
    this.lines = [];
    this.on = false; // in a session
    this.service.onTalk((line) => this.add(line));

    // A click opens it; a drag only moves it (dragged: set by drag(), read by the click after).
    this.bubble = h('button.rt-bubble', { type: 'button', title: 'Chat (drag to move)', 'aria-label': 'Chat',
      onclick: () => { if (!this.dragged) this.show(true); this.dragged = false; } }, icon('message', 20));
    this.title = h('span.rt-title');
    this.list = h('div.rt-list', { role: 'log', 'aria-live': 'polite' });
    this.input = h('textarea.rt-input', { rows: 1, placeholder: 'Message', 'aria-label': 'Message', maxlength: 2000 });
    this.input.addEventListener('keydown', (e) => this.key(e));
    this.input.addEventListener('input', () => this.fit());
    this.input.addEventListener('focus', () => this.service.typing(true).catch(() => {}));
    this.input.addEventListener('blur', () => this.service.typing(false).catch(() => {}));
    const head = h('div.rt-head', null, icon('message', 15), this.title, iconButton('minus', 'Fold', () => this.show(false), { size: 15 }));
    this.box = h('div.rt-box', { role: 'dialog', 'aria-label': 'Work Remote chat', hidden: true },
      head, this.list, h('div.rt-foot', null, this.input, iconButton('send', 'Send', () => this.send(), { size: 16, cls: 'rt-send' })));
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
    if (!this.on || !line?.text) return;
    const last = this.lines.at(-1);
    this.lines.push(line);
    const mine = line.side === this.side;
    const near = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    const head = !last || last.side !== line.side || line.at - last.at > 5 * 60000;
    this.list.append(h('div.rt-line' + (mine ? '.mine' : ''), null,
      head ? h('div.rt-who', null, h('b', { text: this.name(line.side) }), ' ' + clock(line.at)) : null,
      h('div.rt-text', { text: line.text, title: clock(line.at) })));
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
      this.remote.app.toast(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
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
