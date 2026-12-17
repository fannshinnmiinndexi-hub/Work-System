import {
  createElement, Terminal, Globe, Folder, FolderOpen, Minus, Square, Copy, X, Search, Ellipsis, Maximize2, Minimize2,
  Plus, List, ArrowLeft, ArrowRight, RotateCw, File, FileText, FileCode, ChevronRight, ChevronDown, CodeXml, Eye,
  PanelLeft, StickyNote, Image, FileJson, RefreshCw, FilePlus, FolderPlus, Save, ExternalLink, Trash, Loader, Moon, Sun,
  Server, Play, Mic, ALargeSmall, BookOpen, PanelTopClose, Pin, Undo2, AppWindow, Brain, SlidersHorizontal, GripVertical,
  RadioTower, KeyRound, LogIn, UserPlus, History, Monitor, Unplug, Laptop, Check, Settings2, Download, Upload,
  MessageCircle, SendHorizontal, ArrowUp, HardDrive, LogOut, Smartphone, Pencil, Paperclip,
} from 'lucide';

const map = {
  terminal: Terminal, globe: Globe, folder: Folder, 'folder-open': FolderOpen, minus: Minus, square: Square, copy: Copy,
  x: X, search: Search, ellipsis: Ellipsis, maximize: Maximize2, minimize: Minimize2, plus: Plus, list: List,
  'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, reload: RotateCw, file: File, 'file-text': FileText,
  'file-code': FileCode, 'chevron-right': ChevronRight, 'chevron-down': ChevronDown, code: CodeXml, eye: Eye,
  sidebar: PanelLeft, note: StickyNote, image: Image, json: FileJson, refresh: RefreshCw, 'file-plus': FilePlus,
  'folder-plus': FolderPlus, save: Save, external: ExternalLink, trash: Trash, loader: Loader, moon: Moon, sun: Sun, server: Server, play: Play, mic: Mic,
  'text-size': ALargeSmall, book: BookOpen, 'hide-bars': PanelTopClose, pin: Pin, release: Undo2, 'app-window': AppWindow, brain: Brain, sliders: SlidersHorizontal, grip: GripVertical,
  remote: RadioTower, key: KeyRound, 'log-in': LogIn, 'user-plus': UserPlus, history: History, monitor: Monitor, unplug: Unplug,
  laptop: Laptop, check: Check, settings: Settings2, download: Download, upload: Upload,
  message: MessageCircle, send: SendHorizontal, 'arrow-up': ArrowUp, 'hard-drive': HardDrive, 'log-out': LogOut, smartphone: Smartphone, pencil: Pencil, paperclip: Paperclip,
};

// Dreaming (dreaming/src) adds the icons it needs beyond Work's.
export function addIcons(more) { Object.assign(map, more); }

export function icon(name, size = 18, stroke = 1.5) {
  const node = map[name] || File;
  return createElement(node, { width: size, height: size, 'stroke-width': stroke, class: `ico ico-${name}` });
}

/** Small helper to build elements: h('div.cls', {attrs}, ...children) */
export function h(tag, attrs, ...children) {
  const [t, ...classes] = tag.split('.');
  const el = document.createElement(t || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function iconButton(name, title, onClick, opts = {}) {
  const b = h('button.icon-btn' + (opts.cls ? '.' + opts.cls : ''), { title, 'aria-label': title, type: 'button' }, icon(name, opts.size || 18));
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick?.(e, b); });
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  b.draggable = false;
  return b;
}

// Work's menu styles, for the layer that draws menus above a browser page.
let menuStyles = null;
function menuCss() {
  if (menuStyles !== null) return menuStyles;
  const rules = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } });
  menuStyles = rules.filter((r) => r.selectorText && /popup|^:root$|^:root\.dark$|^html, body$|^body\.dark$/.test(r.selectorText)).map((r) => r.cssText).join('\n');
  return menuStyles;
}

/** Simple popup menu anchored to an element, or at a point { x, y } (a right-click).
 *  items: [{label, icon, action, disabled} | '-'] */
// A press on the title bar's empty space (a window drag) leaves pop-ups open; its buttons don't.
export const onBar = (e) => !!e.target.closest?.('#titlebar') && !e.target.closest('button, input, select, a, [role="button"]');

// A pop-up leaving: it fades out (styles.css .leaving), then goes. Clicks pass through it meanwhile.
export function leave(el, ms = 140) {
  if (!el || el.classList.contains('leaving')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return el.remove();
  el.classList.add('leaving');
  // Already gone for screen readers (and tests): a dialog reopened at once is the only one there.
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  setTimeout(() => el.remove(), ms);
}

// A fixed pop-up placed in the window, never past its edges (her report, 2026-12-17: the folder menu
// under the start page's box ran under the window's bottom, Open folder… out of reach). Under its
// button (right edges level, or left with align 'left'); over it when there's more room there; at a
// point { x, y } it stays inside. Taller than the room it has, it scrolls (.popup-menu overflow).
// Its inline top and max-height also go to the clear layer over a browser page (outerHTML).
export function placeMenu(menu, anchor, { align = 'right', gap = 4, edge = 8 } = {}) {
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.maxHeight = '';
  const own = parseFloat(getComputedStyle(menu).maxHeight); // a smaller cap of its own (Dreaming's tall menus) stays
  const cap = Math.min(vh - 2 * edge, own > 0 ? own : Infinity);
  menu.style.maxHeight = `${cap}px`;
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  const fitX = (x) => Math.max(edge, Math.min(vw - mw - edge, x));
  if (!(anchor instanceof Element)) {
    menu.style.top = `${Math.max(edge, Math.min(vh - mh - edge, anchor.y))}px`;
    menu.style.left = `${fitX(anchor.x)}px`;
    return;
  }
  const r = anchor.getBoundingClientRect();
  const below = vh - edge - (r.bottom + gap), above = r.top - gap - edge;
  const up = mh > below && above > below;
  const room = Math.max(0, up ? above : below);
  const ht = Math.min(mh, room);
  if (mh > room) menu.style.maxHeight = `${room}px`;
  menu.style.top = `${up ? r.top - gap - ht : r.bottom + gap}px`;
  menu.style.left = `${fitX(align === 'left' ? r.left : r.right - mw)}px`;
}

// The button whose menu was just closed by pressing on that button: its click that follows would
// open the menu again. Clicking a menu's button again closes it, as everywhere else.
let shutBy = null; // { anchor, at }
const justShut = (anchor) => anchor instanceof Element && shutBy?.anchor === anchor && Date.now() - shutBy.at < 600;
export function popupMenu(anchor, items) {
  if (justShut(anchor)) { shutBy = null; return null; }
  shutBy = null;
  document.querySelectorAll('.popup-menu').forEach((m) => m.remove());
  const menu = h('div.popup-menu');
  const rows = [];
  for (const it of items) {
    if (it === '-') { menu.append(h('div.popup-sep')); continue; }
    const row = h('div.popup-item' + (it.disabled ? '.disabled' : ''), { 'data-index': rows.length }, it.icon ? icon(it.icon, 15) : h('span.popup-ico-gap'), h('span', { text: it.label }), it.hint ? h('span.popup-hint', { text: it.hint }) : null);
    rows.push(it);
    row.addEventListener('click', () => { if (it.disabled) return; leave(menu); it.action?.(); });
    menu.append(row);
  }
  document.body.append(menu);
  placeMenu(menu, anchor);
  // A browser page is a native view above Work's HTML. While one shows, the same menu
  // is drawn in a clear layer above the page, so the page stays as it is.
  if (popupMenu.overPage?.()) {
    const html = menu.outerHTML;
    menu.remove();
    // Dismissed (a press outside it, maybe on its button): a click on the button right after doesn't reopen it.
    window.cw.menu.show({ html, css: menuCss(), dark: document.body.classList.contains('dark') })
      .then((i) => { const it = rows[i]; if (it && !it.disabled) it.action?.(); else shutBy = { anchor, at: Date.now() }; },
        () => { shutBy = { anchor, at: Date.now() }; });
    return null;
  }
  setTimeout(() => {
    const close = (e) => {
      // Gone already (an item chosen, another menu opened): only the listener is left to remove.
      if (!menu.isConnected || menu.classList.contains('leaving')) return document.removeEventListener('mousedown', close, true);
      if (menu.contains(e.target) || onBar(e)) return;
      if (anchor instanceof Element && anchor.contains(e.target)) shutBy = { anchor, at: Date.now() };
      leave(menu);
      document.removeEventListener('mousedown', close, true);
    };
    document.addEventListener('mousedown', close, true);
  });
  return menu;
}
