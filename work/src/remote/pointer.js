// The other PC's pointer, drawn over this window during a Work Remote session (her ask, 2026-12-11:
// "show mouse movement on the screen in use, on both the host and the PC in control"; the watching
// side's too, so either can point at something). The two windows differ in size and Work Remote keeps
// their layout in step, not their pixels, so a position goes as a part of the window and how far
// across it that is: a message of the conversation (by its time), Chat's box, sidebar or list, a
// panel, a dialog, the title bar; else the whole window. The other side finds the same part and puts
// the arrow there. Over a browser page (a native view above the HTML) the arrow isn't drawn.
import { h } from '../icons.js';

const RATE = 66; // ms between positions sent
const IDLE = 2500; // without moving that long, the other's arrow fades
const GONE = 10000; // and then goes, until it moves again
const visible = (el) => (el && el.isConnected && el.getClientRects().length ? el : null);
const last = (sel) => visible([...document.querySelectorAll(sel)].at(-1));

// The parts a position is told by, each with the element it is on this side now.
function parts(app) {
  const c = app.chat, ctrl = app.ctrl || {};
  const list = [
    ['ask', () => last('.rm-ask')],
    ['notice', () => last('.rm-notice')],
    ['talk', () => visible(document.querySelector('.rt-box:not([hidden])'))],
    ['talk-button', () => visible(document.querySelector('.rt-bubble:not([hidden])'))],
    ['menu', () => last('.popup-menu')],
    ['pop', () => last('#chat .chat-pop')],
    ['dialog', () => { const o = last('.prompt-overlay'); return visible(o?.firstElementChild); }],
    ['claude', () => last('.chat-term-pop:not(.away) .chat-term-box')],
    ['composer', () => last('#chat .chat-foot .chat-composer')],
    ['home-box', () => last('#chat .chat-home-box')],
    ['side', () => visible(c?.side)],
    ['conversation', () => visible(c?.scroller)],
    ['chat', () => visible(document.getElementById('chat'))],
    ['titlebar', () => visible(document.getElementById('titlebar'))],
  ];
  for (const name of ['files', 'terminal', 'browser']) {
    list.push([name + '-tab', () => visible(ctrl[name]?.headerEl)], [name, () => visible(ctrl[name]?.bodyEl)]);
  }
  return list;
}
// A message of the conversation, by the time it shows (the same on both sides, whatever came before).
const turnOf = (el) => el?.closest?.('.chat-turns > *') || null;
const turnKey = (turn) => { const ts = turn?.querySelector('[data-ts]')?.dataset.ts; return /^\d{1,16}$/.test(ts || '') ? 'turn:' + ts : null; };

export class RemotePointers {
  constructor(remote) {
    this.remote = remote;
    this.app = remote.app;
    this.service = remote.service;
    this.sent = null; this.next = null; this.timer = 0;
    this.arrow = h('div.rm-cursor', { 'aria-hidden': 'true', hidden: true },
      h('span.rm-cursor-arrow', { html: '<svg width="18" height="22" viewBox="0 0 18 22"><path d="M1.5 1.5v16.2l4.3-4.1 2.9 6.6 2.9-1.3-2.9-6.5h6z"/></svg>' }),
      this.label = h('span.rm-cursor-name'));
    this.service.onPointer?.((p) => this.show(p));
    addEventListener('pointermove', (e) => this.moved(e), true);
    addEventListener('pointerdown', (e) => this.moved(e, true), true);
    document.documentElement.addEventListener('pointerleave', () => this.queue({ gone: true }));
  }

  get on() { return ['controlled', 'viewed', 'remote'].includes(this.remote.mode); }

  // A session starts or ends: the other's arrow goes until it moves again.
  follow() {
    this.hide();
    if (!this.on) { this.arrow.remove(); this.sent = this.next = null; }
  }

  // ---------------- this side's pointer ----------------
  moved(e, click = false) {
    if (!this.on || e.pointerType === 'touch') return;
    this.queue({ x: e.clientX, y: e.clientY, click });
  }
  locate(x, y) {
    const target = document.elementsFromPoint(x, y).find((el) => !el.closest('.rm-shield, .rm-cursor')) || null;
    const frac = (key, el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { key, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height } : null;
    };
    const turn = turnOf(target), key = turnKey(turn);
    if (key) return frac(key, turn);
    const found = new Map();
    for (const [name, get] of parts(this.app)) { const el = get(); if (el && !found.has(el)) found.set(el, name); }
    for (let el = target; el; el = el.parentElement) if (found.has(el)) return frac(found.get(el), el);
    return { key: 'window', fx: x / innerWidth, fy: y / innerHeight };
  }
  // One position every RATE ms at most, the newest (found only then); a click goes at once.
  queue(p) {
    if (!this.on) return;
    this.next = p;
    if (p.click || p.gone) { clearTimeout(this.timer); this.timer = 0; }
    if (this.timer) return;
    this.flush();
    this.timer = setTimeout(() => { this.timer = 0; if (this.next) this.flush(); }, RATE);
  }
  flush() {
    const p = this.next;
    this.next = null;
    if (!p || (p.gone && this.sent?.gone)) return;
    const out = p.gone ? { gone: true } : this.locate(p.x, p.y);
    if (!out) return;
    if (p.click) out.click = true;
    this.sent = out;
    try { this.service.pointer(out); } catch {}
  }

  // ---------------- the other side's ----------------
  find(key) {
    if (key.startsWith('turn:')) {
      const ts = key.slice(5);
      const stamp = document.querySelector(`#chat .chat-turns [data-ts="${ts}"]`);
      return visible(turnOf(stamp));
    }
    if (key === 'window') return null;
    for (const [name, get] of parts(this.app)) if (name === key) return get();
    return null;
  }
  show(p) {
    if (!this.on || !p) return;
    if (p.gone) return this.hide();
    const el = this.find(p.key);
    let x, y;
    if (el) { const r = el.getBoundingClientRect(); x = r.left + p.fx * r.width; y = r.top + p.fy * r.height; }
    else { x = p.fx * innerWidth; y = p.fy * innerHeight; }
    x = Math.max(0, Math.min(innerWidth - 4, x));
    y = Math.max(0, Math.min(innerHeight - 4, y));
    this.label.textContent = this.remote.other;
    if (!this.arrow.isConnected) document.body.append(this.arrow);
    const fresh = this.arrow.hidden;
    this.arrow.hidden = false;
    this.arrow.classList.toggle('jump', fresh); // no glide from where it last was
    this.arrow.classList.remove('idle');
    this.arrow.style.transform = `translate(${x}px, ${y}px)`;
    // Its name stays inside the window: left of the arrow near the right edge, above it near the bottom.
    this.arrow.classList.toggle('flip-x', x > innerWidth - 180);
    this.arrow.classList.toggle('flip-y', y > innerHeight - 48);
    if (p.click) {
      const ring = h('span.rm-cursor-click', { style: { left: x + 'px', top: y + 'px' } });
      document.body.append(ring);
      setTimeout(() => ring.remove(), 600);
    }
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.arrow.classList.add('idle');
      this.idle = setTimeout(() => this.hide(), GONE - IDLE);
    }, IDLE);
  }
  hide() {
    clearTimeout(this.idle);
    this.arrow.hidden = true;
  }
}
