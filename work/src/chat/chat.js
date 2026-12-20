// Chat: a Claude-like view of Claude Code conversations inside Work. The logo in the title bar
// switches between Work and Chat (main.js, setChat). One session, two views: in Work it's a
// terminal tab running Claude Code, in Chat the conversation.
//
// Layout: the sidebar (conversations, New, Search, settings) | the conversation | Work's own
// panels, opened on the right by the title bar's buttons (main.js togglePanel; setRight here).
//
// How it talks to Claude Code: New starts `claude --session-id <id>` (a Claude Code manager
// mode) in a terminal tab; a past conversation is resumed with --resume. Chat reads the
// session's transcript (~/.claude/projects/…/<id>.jsonl, read-only, through chat-sessions.cjs)
// and shows it as it grows. What she sends is pasted into Claude Code's input and entered, as if
// typed; Esc interrupts. Permission prompts are answered in the terminal, which opens on the right.
import DOMPurify from 'dompurify';
import qrcode from 'qrcode-generator';
import { CircleUserRound, ArrowDown, ArrowUp, MessageCircle, LoaderCircle, Info, TriangleAlert, Archive, Split, RotateCcw, CornerDownLeft, Pencil, TextQuote, Puzzle, Plug, SquareSlash, Paperclip, Reply, PinOff, Mail, MailOpen } from 'lucide';
import { h, icon, iconButton, popupMenu, addIcons, leave, onBar } from '../icons.js';
import { renderMarkdown } from '../md.js';
import { presetConfig, openClaudeManager } from '../panels/claude-manager.js';
import { Transcript, parseTranscript, modelName, quoteParts, typedText } from './transcript.js';
import { toolLine, groupLine, toolInput, todoList } from './tools.js';
import { parsePrompt, mainLines } from './prompt.js';
import { shellTokens } from './shell.js';
import { composeText } from './compose.js';
import { CLAUDE_COMMANDS, CHAT_COMMANDS, matchCommands, shortDesc, opensScreen, slashOf, slashPieces, commandsOff } from './commands.js';
import { spark } from './spark.js';
import { CONTEXT, contextWindow, contextReport, reportWindow,fastBlocked, spinnerLine, parseUsageScreen, BYPASS, permissionKey, footerMode, kTokens, shorten, ago,
  rewindList as readRewindList, rewindOptions as readRewindOptions, isPrompt, promptKey, sameKey, promptText, cleanText,
  greeting, listTitle, blocks, INTERRUPTED } from './screens.js';
import { chime } from './chime.js';
import { linkPaths, resolvePath, protectPaths, BROWSER_FILE } from './paths.js';
import './chat.css';
import './phone.css';
// A Claude Code session ID, as the sidebar's search takes one (lower case: the search's query is).
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

addIcons({ 'circle-user': CircleUserRound, 'message-circle': MessageCircle, 'arrow-down': ArrowDown, 'arrow-up': ArrowUp, 'loader-circle': LoaderCircle, info: Info, warn: TriangleAlert, archive: Archive, split: Split, 'rotate-ccw': RotateCcw,
  'corner-down-left': CornerDownLeft, pencil: Pencil, quote: TextQuote, puzzle: Puzzle, plug: Plug, slash: SquareSlash, paperclip: Paperclip, reply: Reply,
  'pin-off': PinOff, mail: Mail, 'mail-open': MailOpen });

// Where an MCP server is set up (Claude Code's scopes), for the Connectors card.
const SCOPES = { local: 'This folder, yours', project: 'This folder (.mcp.json)', user: 'All folders' };
// Settings › General: kept in the .dreaming over the window's folder while one covers it (with the picture).
const GENERAL = ['name', 'initialColor', 'notify', 'sound'];
const LIMIT_HIGH = 80;    // % from which a plan limit shows red (guess: the app showed 91% red, 40% blue)

// Permission modes, as the app's Mode menu. Bypass only starts a new conversation and then stays.
const PERMISSIONS = [
  ['auto', 'Auto', 'Claude handles permission decisions'],
  ['manual', 'Manual', 'Always ask before making changes'],
  ['acceptEdits', 'Accept edits', 'Automatically accept all file edits'],
  ['plan', 'Plan', 'Create a plan before making changes'],
];
const permissionLabel = (m) => ({ [BYPASS]: 'Bypass permissions', dontAsk: 'Don’t ask' })[m] || PERMISSIONS.find(([v]) => v === m)?.[1] || m;
// The mode Claude Code's footer names (screens.js footerMode), from the terminal's rows on screen.
const footerPermission = (t) => (t?.term?.buffer.active ? footerMode(rawLines(t)) : null);
// Images in the conversation, redrawn at each refresh: once one has loaded, its copies get its size
// before they decode, so the page doesn't shrink and grow back (the view tweaked). box: the CSS limits.
const FADE_MS = 220; // a message fading in (chat.css .chat-in)

// Her message's text to put back in the box: Claude Code's "[Image #n]" labels aren't her words.
const backText = (b) => promptText(b).replace(/\[Image #\d+\]\s?/g, '').trim();
// A picture the transcript keeps (a data: URL) as a Blob, to send again.
function dataBlob(src) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(src || '');
  if (!m) return null;
  const bytes = m[2] ? Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[3]));
  return new Blob([bytes], { type: m[1] || 'image/png' });
}

const IMG_SIZE = new Map();
function sizedImg(src, props, box) {
  const el = h('img', { src, ...props });
  const s = IMG_SIZE.get(src);
  if (s) {
    if (box.width) { const k = Math.min(1, box.width / s[0], box.height / s[1]); el.style.width = `${Math.round(s[0] * k)}px`; el.style.height = `${Math.round(s[1] * k)}px`; }
    else { el.style.width = `min(100%, ${s[0]}px)`; el.style.aspectRatio = `${s[0]} / ${s[1]}`; }
  } else el.addEventListener('load', () => { if (!el.naturalWidth) return; if (IMG_SIZE.size > 500) IMG_SIZE.delete(IMG_SIZE.keys().next().value); IMG_SIZE.set(src, [el.naturalWidth, el.naturalHeight]); }, { once: true });
  return el;
}
const RIGHT_SHARE = 0.32; // Work's panels beside Chat, as a share of the window (measured from her screenshot)

// The models the picker offers (aliases Claude Code takes: /model <alias>, --model <alias>).
const MODELS = [
  { alias: 'fable', label: 'Fable 5.2', id: 'claude-fable-5-2', note: 'For your toughest challenges', flag: 'Requires usage credits' },
  { alias: 'opus', label: 'Opus 5.5', id: 'claude-opus-5-5', note: 'For complex work and everyday tasks' },
  { alias: 'sonnet', label: 'Sonnet 5.5', id: 'claude-sonnet-5-5', note: 'Most efficient for simpler tasks' },
  { alias: 'haiku', label: 'Haiku 5.5', id: 'claude-haiku-5-5', note: 'Fastest for quick answers' },
];
// More models: the others Claude Code 2.1.334 takes (by ID, as the app's "More models").
const MORE_MODELS = ['claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-fable-5-1', 'claude-fable-5', 'claude-haiku-4-5'];
// DeepSeek's models through its Anthropic API (api-docs.deepseek.com, 2026-12-04), in the picker when
// Settings › Claude Code › Model provider is DeepSeek (Flash first: the one its environment starts on).
// A conversation there launches through claude-deepseek-env.cmd, which takes DEEPSEEK_API_KEY
// (claude-manager.cjs). DeepSeek runs Claude's names too (opus → V4 Pro, the rest Flash).
const DEEPSEEK_MODELS = [['deepseek-flash[1m]', 'DeepSeek Flash', 'Fast, with a 1M context'], ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'Stronger, slower, no images']];
const isDeepSeek = (m) => /^deepseek-/i.test(m || '');
const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra'], ['max', 'Max']];
// On the phone, how much of a running conversation she isn't looking at is read (pull).
const PHONE_TAIL = 256 * 1024;
const effortLabel = (e) => EFFORTS.find(([v]) => v === e)?.[1] || '';
const modelOf = (aliasOrLabel) => MODELS.find((m) => m.alias === aliasOrLabel || m.label === aliasOrLabel || m.id === aliasOrLabel);

const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i; // what Claude Code takes as an image when its path is pasted
// A blob as PNG bytes (Claude Code's temp image is a PNG, as from its own terminal).
async function pngBytes(blob) {
  if (blob.type !== 'image/png') {
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, 0, 0);
    blob = await c.convertToBlob({ type: 'image/png' });
  }
  return new Uint8Array(await blob.arrayBuffer());
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// p, or an error after ms.
const timed = (p, ms, msg) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error(msg)), ms);
  Promise.resolve(p).then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
});
// Colours offered behind her initial; the first is the red it always had.
const INITIAL_COLORS = ['#d6453d', '#d9782b', '#c9a227', '#3f9a5b', '#2a9d8f', '#3b78d8', '#8a5cd0', '#d0508f', '#6b6b6b'];
// A colour light enough to want dark letters (perceived brightness).
const lightColor = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 165; };
// A reply as safe HTML. Every new transcript line redraws the conversation, so each reply's HTML is
// kept (by its text; the oldest go past 600) instead of rendering all the Markdown again.
const replyCache = new Map();
function replyHtml(text) {
  let html = replyCache.get(text);
  if (html === undefined) {
    html = linkPaths(DOMPurify.sanitize(renderMarkdown(protectPaths(text), { breaks: true })));
    if (replyCache.size >= 600) replyCache.delete(replyCache.keys().next().value);
  } else replyCache.delete(text); // most recently used goes last
  replyCache.set(text, html);
  return html;
}

// The terminal's rows on screen, for the readers in screens.js.
function rawLines(t) {
  const term = t.term, b = term.buffer.active, out = [];
  for (let i = b.viewportY; i < b.viewportY + term.rows; i++) out.push(b.getLine(i)?.translateToString(true) || '');
  return out;
}
const screenLines = (t) => mainLines(rawLines(t)); // without the panel a wide terminal has on the right
const questionOn = (t) => parsePrompt(rawLines(t), t.term.cols); // Claude Code asking something (prompt.js), or null
const rewindList = (t) => readRewindList(screenLines(t));
const rewindOptions = (t) => readRewindOptions(screenLines(t));
async function until(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(60);
  }
}


// A box's children made the list given, moving only what isn't in place already: an element left
// where it was keeps its state (a running fade, a selection, a caret).
function placeChildren(box, els) {
  let at = box.firstChild;
  for (const el of els) {
    if (el === at) { at = at.nextSibling; continue; }
    box.insertBefore(el, at);
  }
  while (at) { const n = at.nextSibling; at.remove(); at = n; }
}

export class ChatView {
  constructor(app) {
    this.app = app;
    this.on = false;
    // Chat on the phone (Work Chat Android, src/phone.js startPhone): this window's Chat on the PC, kept in step
    // with it (phoneStart); Claude Code, its terminals and Chat's saved state are the PC's.
    this.phone = !!app.info?.phone;
    this.sessions = new Map(); // id -> session (see session())
    this.current = null;       // the session shown; null: a new conversation (the greeting). See the setter.
    this.list = [];            // this folder's conversations, from chat-sessions.cjs
    this.picked = new Set(); this.pickFrom = null; // rows picked with Ctrl or Shift (pickRow)
    this.archived = new Set(); // IDs taken off the list (archive())
    try { for (const id of JSON.parse(localStorage.getItem('cw.chat.archived') || '[]')) this.archived.add(id); } catch {}
    // Pinned conversations, in the order pinned (cw.chat.pinned); when each was last read (cw.chat.seen:
    // id -> ms, -1 marked unread). One never opened counts as read up to when this began (seenSince).
    this.pins = [];
    try { const p = JSON.parse(localStorage.getItem('cw.chat.pinned') || '[]'); if (Array.isArray(p)) this.pins = p.filter((x) => typeof x === 'string'); } catch {}
    this.seen = {};
    try { const s = JSON.parse(localStorage.getItem('cw.chat.seen') || '{}'); if (s && typeof s === 'object') this.seen = s; } catch {}
    this.seenSince = Number(localStorage.getItem('cw.chat.seenSince')) || Date.now();
    localStorage.setItem('cw.chat.seenSince', String(this.seenSince));
    // The sidebar's folders folded shut (cw.chat.sideShut: their keys); their order is cw.chat.sideFolders (sideFolders).
    this.sideShut = new Set();
    try { const s = JSON.parse(localStorage.getItem('cw.chat.sideShut') || '[]'); if (Array.isArray(s)) for (const k of s) if (typeof k === 'string') this.sideShut.add(k); } catch {}
    // Each folder is a window of its own: one folded open or shut in another window is read again here,
    // so switching folders never shows a sidebar folded the old way (her report, 2026-12-06: folders
    // "open and close automatically"). Only a click on a folder folds it.
    const loadShut = () => {
      try { const s = JSON.parse(localStorage.getItem('cw.chat.sideShut') || '[]'); this.sideShut = new Set(Array.isArray(s) ? s.filter((k) => typeof k === 'string') : []); } catch {}
      if (this.side) this.renderSide();
    };
    window.addEventListener('storage', (e) => { if (e.key === 'cw.chat.sideShut' && !this.controlled()) loadShut(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !this.controlled()) loadShut(); });
    this.folderLists = new Map(); // folder key -> its conversations, for the sidebar's other folders (refreshList)
    // The folders with a window running behind this one (main.cjs unitsChanged): lit in the sidebar.
    this.liveFolders = new Set();
    const units = (list) => {
      this.liveFolders = new Set((Array.isArray(list) ? list : []).filter((p) => typeof p === 'string').map((p) => this.folderKey(p)));
      if (this.side) this.renderSide();
    };
    window.cw.app.onUnits?.(units);
    window.cw.app.units?.().then(units, () => {});
    this.usage = null;
    this.usageWaiting = []; // callers waiting for the /usage reading under way (refreshUsageLive)
    this.defaults = { model: '', efforts: {}, permissionMode: '', connected: true }; // Claude Code's own (settings.json)
    this.stick = true;
    this.query = '';
    this.loadSettings();
    // Changed in another window: its Notifications and Sound cover this one's terminals too.
    window.addEventListener('storage', (e) => { if (e.key === 'cw.chat') this.loadSettings(); else if (e.key === 'cw.chat.profileAt') this.loadProfile(); });
    // The list's marks and the sidebar's folders, changed in another window or on the phone: read
    // again here, so this window doesn't show (and later save over) the old ones.
    window.addEventListener('storage', (e) => {
      if (this.controlled() || this.away || !this.side) return;
      if (['cw.chat.pinned', 'cw.chat.archived', 'cw.chat.seen', 'cw.chat.seenSince'].includes(e.key)) { this.loadOwnLists(); this.renderSide(); }
      else if (e.key === 'cw.chat.sideFolders') this.renderSide();
    });
    this.choice = { mode: '', model: '', effort: '', permission: '' }; // for the next new conversation

    // ---- the conversation ----
    this.origin = h('div.chat-origin');
    this.turns = h('div.chat-turns', { role: 'log', 'aria-label': 'Conversation' });
    this.tail = h('div.chat-tail'); // working, a permission prompt, the messages on their way
    // Room below the last turn: never less than a line's worth (Working… stays off the bottom), and
    // after she sends, enough for her message to sit at the top while the reply grows below (placePin).
    this.pinSpace = h('div.chat-pin-space', { 'aria-hidden': 'true' });
    // Chapters (her ask, "like the Markdown file in Work"): Work's outline rail, one dash per message of hers.
    this.rail = h('nav.md-rail.chat-rail', { 'aria-label': 'Your messages' });
    this.scroller = h('div.chat-scroll', null, this.rail, h('div.chat-col', null, this.origin, this.turns, this.tail, this.pinSpace));
    this.jump = h('button.chat-jump', { type: 'button', title: 'Jump to the latest', 'aria-label': 'Jump to the latest', onclick: () => { this.pinned = null; this.stick = true; this.toBottom(true); } }, icon('arrow-down', 16.5, 1.8));
    // On the phone the outline rail has no room beside the conversation: a round button at the
    // conversation's right edge, above the box, opens her messages as a sheet from the bottom
    // (chaptersMenu; her 2026-12-06 ask, first beside the title, then "the outline is ugly"). A tap on one goes there.
    this.chaptersBtn = h('button.chat-chapters-btn.chat-pop-anchor', { type: 'button', title: 'Your messages', 'aria-label': 'Your messages', hidden: true,
      onclick: () => this.chaptersMenu() }, icon('list', 16.5, 1.8));
    this.input = this.makeInput('Type / for commands');
    this.status = h('div.chat-status');
    this.status.addEventListener('touchstart', () => { this.status.touched = Date.now(); }, { passive: true }); // renderStatus
    this.queueEl = h('div.chat-queue', { hidden: true }); // messages waiting for the turn to end (send())
    this.tasksEl = h('div.chat-tasks', { hidden: true }); // Claude Code's background tasks still running (renderTasks)
    this.foot = h('div.chat-foot', null, this.jump, this.chaptersBtn, h('div.chat-col', null, this.tasksEl, this.queueEl, this.composer(this.input), this.status));
    this.homeInput = this.makeInput('How can I help you today?');
    this.home = this.makeHome();
    this.zoomText = h('span.chat-zoom-level');
    this.zoomPill = h('div.chat-zoom', { role: 'status' }, icon('search', 14, 1.8), this.zoomText,
      h('button', { type: 'button', text: 'Reset', onclick: () => window.cw.win.zoom(0) }));
    this.zoomPill.addEventListener('pointerenter', () => clearTimeout(this.zoomTimer));
    this.zoomPill.addEventListener('pointerleave', () => this.hideZoomSoon());
    // Text selected in the conversation: a small bar over it (Quote, Ask aside, Copy). Quote turns it into
    // a reply box, as the Claude app's: her reply and Enter put the quote (with the reply) in the message box.
    this.askBtn = h('button', { type: 'button', title: 'Ask about it in a side chat', onclick: () => this.askAsideSelection() }, icon('message-circle', 14, 1.8), 'Ask aside');
    this.selTools = h('div.chat-sel-tools', { role: 'toolbar', 'aria-label': 'Selection' },
      h('button', { type: 'button', title: 'Quote it, with a reply', onclick: () => this.openReplyBox() }, icon('quote', 14, 1.8), 'Quote'),
      this.askBtn,
      h('button', { type: 'button', title: 'Copy', onclick: () => this.copySelection() }, icon('copy', 14, 1.8), 'Copy'));
    this.selQuote = h('div.chat-reply-quote');
    this.selInput = h('textarea.chat-reply-input', { rows: 1, placeholder: 'Reply to Claude', 'aria-label': 'Reply to Claude', spellcheck: 'true' });
    // Taller as she writes, up to about eight lines; then it scrolls.
    this.selInput.grow = () => { const t = this.selInput; t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 168)}px`; t.style.overflowY = t.scrollHeight > 168 ? 'auto' : 'hidden'; };
    // Growing, the box keeps its side of the selection: above it, it grows upward (placeSelBar).
    this.selInput.addEventListener('input', () => { this.selInput.grow(); if (this.selRange && !this.selBar.hidden) this.placeSelBar(true); });
    this.selInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.quoteSelection(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.hideSelBar(true); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && this.selInput.selectionStart === this.selInput.selectionEnd) { e.preventDefault(); this.copySelection(); } // nothing of hers picked: the quote
    });
    // Once open, the reply box stays while she does other things, the focus elsewhere: a path clicked in a reply,
    // Files, a selection in the terminal or the conversation, scrolling (her ask, 2026-12-11: she copies a path in
    // and pastes it). It closes only on Esc, on Enter, on a click on empty space (emptyClick), or when another
    // conversation is shown (the `current` setter).
    this.selReply = h('div.chat-reply', { role: 'dialog', 'aria-label': 'Reply to this', hidden: true },
      this.selQuote,
      h('div.chat-reply-row', null, this.selInput)); // Ask aside and Copy stay on the first bar only
    this.selBar = h('div.chat-selbar', { hidden: true }, this.selTools, this.selReply);
    // The bar keeps the focus where it is; a click on the reply box's quote puts it back in her reply.
    this.selBar.addEventListener('mousedown', (e) => { if (e.target !== this.selInput) { e.preventDefault(); if (this.replyOpen) this.selInput.focus({ preventScroll: true }); } });
    // Side chats of the conversation shown: a column on its right (makeAside), or, minimized, this pill.
    this.asideRecords = this.loadAsides(); // side chats she has written in, by ID (each conversation keeps its open ones in S.asides)
    this.asidePill = h('button.chat-aside-pill', { type: 'button', hidden: true, title: 'Show the side chats', onclick: () => this.minimizeAside(false) });
    this.main = h('div.chat-main', null, this.scroller, this.foot, this.home, this.zoomPill, this.asidePill);
    this.side = this.makeSide();
    this.aside = this.makeAside();
    this.el = h('div.chat', { id: 'chat', 'aria-hidden': 'true' }, this.side, this.main, this.aside.el, this.selBar);
    this.sash = h('div.chat-sash', { title: 'Drag to resize' });
    this.termPop = this.makeTermPop();
    document.body.append(this.el, this.sash, this.termPop.el);
    localStorage.removeItem('cw.chatZoom'); // Chat's own zoom, before it followed text zoom
    this.setTextZoom(1);
    this.initRight();

    // ---- its part of Work's title bar: the sidebar button, the title with its menu ----
    this.sideBtn = iconButton('sidebar', 'Hide sidebar', () => this.setSide(!this.sideOpen), { cls: 'tb-toggle.chat-side-btn', size: 17 });
    // Her ask (2026-12-05): Chat starts with nothing open, the sidebar too (a folder opened from the
    // sidebar keeps it open: openFrom's side). Shown or hidden after that as she likes, not saved for the next start.
    this.setSide(false, false);
    this.titleText = h('span');
    this.titleBtn = h('button.tb-chat-title.chat-pop-anchor', { type: 'button', title: 'Conversation' }, this.titleText, icon('chevron-down', 13, 1.8));
    this.titleBtn.addEventListener('click', () => this.titleMenu());

    this.scroller.addEventListener('scroll', () => { this.updateJump(); if (!this.pop?.classList.contains('chat-chapters')) this.closePop(); this.hideSelBarOnScroll(); this.chapterSpy?.(); }, { passive: true }); // her messages' list stays while she picks
    new ResizeObserver(() => this.chapterFit?.()).observe(this.scroller);
    // She scrolls herself (wheel, scrollbar, keys): her pinned message is no longer held in place.
    // While Claude works, only scrolling up lets go (down is where the view follows anyway); back at
    // the end, it follows again (updateJump).
    // userScrollAt / scrollDrag: her own scrolling, the only thing that lets go of the end (updateJump).
    const moved = (up = true) => { this.userScrollAt = Date.now(); this.glideTo = null; if (this.pinned && (up || !this.pinned.working)) this.pinMoved = true; };
    this.scroller.addEventListener('wheel', (e) => moved(e.deltaY < 0), { passive: true });
    this.scroller.addEventListener('pointerdown', (e) => { if (e.target === this.scroller) { this.scrollDrag = true; moved(); } });
    document.addEventListener('pointerup', () => { if (this.scrollDrag) { this.scrollDrag = false; this.userScrollAt = Date.now(); } });
    this.scroller.addEventListener('keydown', (e) => { if (/^(Page|Arrow)(Up|Down)$|^(Home|End)$/.test(e.key)) moved(/Up$|^Home$/.test(e.key)); });
    // A finger on the phone (her report, 2026-12-06: "I cannot scroll up"): a swipe is hers too, held
    // like a scrollbar drag while the finger is down; the finger going down scrolls up.
    let touchY = null;
    this.scroller.addEventListener('touchstart', (e) => { touchY = e.touches[0]?.clientY ?? null; this.scrollDrag = true; moved(false); }, { passive: true });
    this.scroller.addEventListener('touchmove', (e) => { const y = e.touches[0]?.clientY; if (y != null && touchY != null && y !== touchY) moved(y > touchY); touchY = y ?? touchY; }, { passive: true });
    const lift = () => { touchY = null; if (this.scrollDrag) { this.scrollDrag = false; this.userScrollAt = Date.now(); } };
    this.scroller.addEventListener('touchend', lift, { passive: true });
    this.scroller.addEventListener('touchcancel', lift, { passive: true });
    document.addEventListener('mouseup', () => { if (this.selecting) { this.selecting = false; this.onSelection(); } });
    document.addEventListener('selectionchange', () => { if (!this.selecting) this.onSelection(); });
    this.el.addEventListener('click', (e) => this.emptyClick(e));
    // Esc with the focus nowhere in particular (after a click on a reply's text) closes the reply box too; in a
    // box, the terminal or Files, Esc stays theirs (the reply box's own keydown takes it there).
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.on || !this.replyOpen || (document.activeElement && document.activeElement !== document.body)) return;
      if (this.pop || this.dialog || document.querySelector('.prompt-overlay, .popup-menu')) return;
      e.preventDefault(); e.stopPropagation(); this.hideSelBar(true);
    }, true);
    new ResizeObserver(() => { this.placePin(); if (this.stick && !this.gliding) this.toBottom(false, true); else this.updateJump(); if (this.replyOpen) this.placeSelBar(true); }).observe(this.scroller);
    // What's shown growing late (images loading, Markdown and code laid out after the render's frame)
    // keeps a conversation at its end where it was: without this the view stayed put, the end moved
    // down, and switching back and forth drifted (her 2.6.6 test). The pin space isn't watched (placePin sets it).
    const grown = new ResizeObserver(() => { if (this.pinned === this.current && this.pinned) this.placePin(); else if (this.stick) this.toBottom(); });
    grown.observe(this.turns); grown.observe(this.tail);
    // The conversation and the side chat shown: selecting, links, and what she opens or closes,
    // which stays so (opened by the view, Transcript view: only a close is kept).
    for (const [turns, of] of [[this.turns, () => this.current], [this.aside.turns, () => this.shownAside()]]) {
      turns.addEventListener('mousedown', (e) => { if (e.button === 0) { this.selecting = true; if (!this.replyOpen) this.hideSelBar(); } });
      turns.addEventListener('click', (e) => this.onClick(e, of()));
      turns.addEventListener('contextmenu', (e) => { const a = e.target.closest('a.chat-path'); if (a) { e.preventDefault(); this.pathMenu(a, { x: e.clientX, y: e.clientY }, of()); } });
      turns.addEventListener('toggle', (e) => {
        const k = e.target.dataset?.key, S = of();
        if (!k || !S) return;
        const byView = this.viewOpens(k);
        if (e.target.open) { S.shut.delete(k); if (!byView) S.open.add(k); }
        else { S.open.delete(k); if (byView) S.shut.add(k); }
      }, true);
    }
    document.addEventListener('mousedown', (e) => { if (this.pop && !this.pop.contains(e.target) && !e.target.closest?.('.chat-pop-anchor') && !onBar(e)) this.closePop(); }, true);
    window.addEventListener('keydown', (e) => this.onKey(e), true);

    this.newConversation();
    this.start();
  }

  async start() {
    await Promise.all([this.loadDefaults(), this.loadProfile()]);
    // A preview on throwaway data has no Claude Code of its own: the sample shows instead.
    if (!this.defaults.connected && import.meta.env.DEV) this.loadSample();
    this.renderStatus();
    this.refreshHome();
    this.timer = setInterval(() => this.tick(), 800);
  }

  // ---------- settings (the gear in the sidebar) ----------
  // Two layers: what Chat keeps in this Work (cw.chat, cw.chat.picture), and the general settings
  // (GENERAL and the picture) of the .dreaming over the window's folder (this.profile, from
  // chat-profile.json), which win while one covers it.
  loadSettings() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('cw.chat') || '{}'); } catch {}
    this.ownSettings = s;
    if (this.profile?.dir) s = { ...s, ...this.profile.settings };
    this.settings = { name: typeof s.name === 'string' ? s.name : '', mode: s.mode || '',
      notify: ['all', 'ask', 'off'].includes(s.notify) ? s.notify : 'all', sound: s.sound !== false,
      awake: s.awake === true, // the computer doesn't sleep while Claude works (updateAwake)
      // Claude Code's profile: '' (~/.claude) or 'claudee' (~/.claudee, another account). New
      // conversations start in it, and the list, usage and "/" list are its; a conversation keeps its own.
      account: s.account === 'claudee' ? 'claudee' : '',
      initialColor: /^#[0-9a-f]{6}$/i.test(s.initialColor) ? s.initialColor : '', // behind her initial; '' is the red
      // Who new conversations run on: '' (Anthropic) or 'deepseek'; the picker then has its models.
      provider: s.provider === 'deepseek' ? 'deepseek' : '',

      view: ['normal', 'thinking', 'verbose'].includes(s.view) ? s.view : 'normal' }; // Transcript view (the title menu)

    // Model and effort aren't settings: Claude Code's own default, or the status line's picker.
    // Her profile picture: a small square image of her own, kept apart from the settings (cw.chat.picture).
    const pic = this.profile?.dir && typeof this.profile.settings.picture === 'string' ? this.profile.settings.picture : localStorage.getItem('cw.chat.picture') || '';
    this.picture = /^data:image\/(png|jpeg|webp);base64,/.test(pic) ? pic : '';
  }

  // The .dreaming over this window's folder, and its general settings; again when the folder changes
  // or another window changed them.
  async loadProfile() {
    let p = null;
    try { p = await window.cw.chat.profile?.(); } catch {}
    this.profile = p?.dir ? p : null;
    this.loadSettings();
    this.refreshHome?.();
    this.renderSide?.();
    this.renderStatus?.();
  }

  // The general settings as they stand, all of them: a .dreaming's file is whole from its first change
  // (until then it showed what this Work keeps).
  generalNow() {
    const out = { picture: this.picture || '' };
    for (const k of GENERAL) out[k] = this.settings[k];
    return out;
  }

  async saveProfile(patch) {
    if (this.controlled()) return;
    const got = await window.cw.chat.setProfile({ ...this.generalNow(), ...patch });
    if (!got?.dir) { this.profile = null; throw new Error('The .dreaming folder for this folder is gone; saved in Work instead.'); }
    this.profile = got;
    localStorage.setItem('cw.chat.profileAt', String(Date.now())); // other windows read it again (storage event)
  }

  // A picture she chose: she crops it first (cropPicture), then it's made 160 px, so it stays small.
  // False when she cancels the crop.
  async setPicture(file) {
    if (!file) { this.picture = ''; await this.storePicture(); this.renderSide(); return true; }
    if (!/^image\//.test(file.type)) throw new Error('That isn’t a picture.');
    const bmp = await createImageBitmap(file).catch(() => { throw new Error('Couldn’t read that picture.'); });
    try {
      const sq = await this.cropPicture(bmp);
      if (!sq) return false;
      const size = 160;
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, sq.x, sq.y, sq.side, sq.side, 0, 0, size, size);
      this.picture = c.toDataURL('image/webp', 0.9);
    } finally { bmp.close(); }
    await this.storePicture();
    this.renderSide();
    return true;
  }

  // The picture where the general settings live now: the .dreaming's file, or this Work.
  async storePicture() {
    if (this.controlled()) return;
    if (this.profile?.dir) return this.saveProfile({ picture: this.picture || '' });
    if (this.picture) localStorage.setItem('cw.chat.picture', this.picture);
    else localStorage.removeItem('cw.chat.picture');
  }

  // The crop, over the settings: the picture behind a round frame (as the avatar shows it). Drag to
  // move it, the wheel or the slider to zoom, arrow keys to nudge; Enter applies, Esc cancels.
  // Resolves to the square inside the frame, in the picture's own pixels ({ x, y, side }), or null.
  cropPicture(bmp) {
    return new Promise((resolve) => {
      const W = bmp.width, H = bmp.height, STAGE = 280, MAX = 5;
      const cover = STAGE / Math.min(W, H); // zoom 1: the frame's square fills the picture's short side
      let zoom = 1, cx = W / 2, cy = H / 2; // the picture's point at the frame's centre
      const dpr = devicePixelRatio || 1;
      const canvas = h('canvas.chat-crop-stage', { width: Math.round(STAGE * dpr), height: Math.round(STAGE * dpr), tabIndex: 0, 'aria-label': 'Picture: drag to move, the wheel to zoom' });
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      const scale = () => cover * zoom;
      const clamp = () => {
        const half = STAGE / 2 / scale();
        cx = Math.min(W - half, Math.max(half, cx));
        cy = Math.min(H - half, Math.max(half, cy));
      };
      const draw = () => {
        const s = scale();
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, STAGE, STAGE);
        g.drawImage(bmp, STAGE / 2 - cx * s, STAGE / 2 - cy * s, W * s, H * s);
        // Shade outside the round frame, and its edge.
        g.beginPath(); g.rect(0, 0, STAGE, STAGE); g.arc(STAGE / 2, STAGE / 2, STAGE / 2 - 1, 0, Math.PI * 2);
        g.fillStyle = '#00000080'; g.fill('evenodd');
        g.beginPath(); g.arc(STAGE / 2, STAGE / 2, STAGE / 2 - 1, 0, Math.PI * 2);
        g.strokeStyle = '#ffffffcc'; g.lineWidth = 1.5; g.stroke();
      };
      // Zoom about a point of the frame (the pointer, or its centre): that point stays where it is.
      const zoomTo = (z, mx = STAGE / 2, my = STAGE / 2) => {
        const before = scale();
        const px = cx + (mx - STAGE / 2) / before, py = cy + (my - STAGE / 2) / before;
        zoom = Math.min(MAX, Math.max(1, z));
        cx = px - (mx - STAGE / 2) / scale(); cy = py - (my - STAGE / 2) / scale();
        clamp(); draw();
        slider.value = String(zoom);
      };
      const slider = h('input.chat-crop-zoom', { type: 'range', min: '1', max: String(MAX), step: '0.01', value: '1', 'aria-label': 'Zoom' });
      slider.addEventListener('input', () => zoomTo(+slider.value));
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = canvas.getBoundingClientRect();
        zoomTo(zoom * Math.exp(-e.deltaY / 500), e.clientX - r.left, e.clientY - r.top);
      }, { passive: false });
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add('dragging');
        let lx = e.clientX, ly = e.clientY;
        const move = (m) => { cx -= (m.clientX - lx) / scale(); cy -= (m.clientY - ly) / scale(); lx = m.clientX; ly = m.clientY; clamp(); draw(); };
        const up = () => { canvas.classList.remove('dragging'); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up); };
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', up);
        canvas.addEventListener('pointercancel', up);
      });
      canvas.addEventListener('dblclick', () => { cx = W / 2; cy = H / 2; zoomTo(1); }); // back to the start
      const finish = (ok) => {
        window.removeEventListener('keydown', key, true);
        watch.disconnect();
        leave(overlay);
        if (!ok) return resolve(null);
        const side = STAGE / scale();
        resolve({ x: cx - side / 2, y: cy - side / 2, side });
      };
      // Before the settings' own keys (they listen on the document): Esc cancels only the crop.
      const key = (e) => {
        const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
        else if (e.key === 'Enter' && !e.target.closest?.('button')) { e.preventDefault(); e.stopPropagation(); finish(true); }
        else if (nudge && e.target !== slider) { e.preventDefault(); const step = (e.shiftKey ? 20 : 4) / scale(); cx += nudge[0] * step; cy += nudge[1] * step; clamp(); draw(); }
        else if ((e.key === '+' || e.key === '=' || e.key === '-') && e.target !== slider) { e.preventDefault(); zoomTo(zoom * (e.key === '-' ? 1 / 1.1 : 1.1)); }
      };
      const step = (f) => iconButton(f > 1 ? 'plus' : 'minus', f > 1 ? 'Zoom in' : 'Zoom out', () => zoomTo(zoom * f), { cls: 'chat-crop-step', size: 15 });
      const box = h('div.prompt-box.chat-crop', { role: 'dialog', 'aria-label': 'Crop your picture' },
        h('div.chat-crop-title', { text: 'Crop your picture' }),
        canvas,
        h('div.chat-crop-zoomrow', null, step(1 / 1.25), slider, step(1.25)),
        h('div.chat-crop-note', { text: 'Drag to move it, scroll to zoom.' }),
        h('div.chat-crop-actions', null,
          h('button.btn', { type: 'button', text: 'Cancel', onclick: () => finish(false) }),
          h('button.btn.primary', { type: 'button', text: 'Apply', onclick: () => finish(true) })));
      const overlay = h('div.prompt-overlay.chat-set-overlay.chat-crop-overlay', null, box);
      const watch = this.placeDialog(box);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) e.preventDefault(); }); // a stray click outside doesn't lose the crop
      window.addEventListener('keydown', key, true);
      document.body.append(overlay);
      clamp(); draw();
      box.tabIndex = -1; box.focus({ preventScroll: true }); // the keys work from here, with no ring on the picture
    });
  }

  // Her picture, or her initial on the colour she picked (red by default); dark letters on a light colour.
  fillAvatar(el) {
    el.classList.toggle('has-pic', !!this.picture);
    const bg = this.picture ? '' : this.settings.initialColor;
    el.style.background = bg;
    el.style.color = bg && lightColor(bg) ? '#1a1a1a' : '';
    if (this.picture) el.replaceChildren(h('img', { src: this.picture, alt: '', draggable: 'false' }));
    else el.textContent = (this.settings.name || 'You')[0].toUpperCase();
  }

  // A host another PC controls: it shows what that PC shows (follow), and saves none of it as its own.
  // Another PC drives this window's Chat now: it's controlled, or (3.1.2) it handed control to the host
  // and watches. Chat follows the one in control, read-only, and saves nothing of what it shows.
  controlled() { const r = this.app.remote; return r?.mode === 'controlled' || (r?.mode === 'remote' && !!r.viewing); }

  saveSettings(patch) {
    if (this.controlled()) return;
    const was = this.settings.account;
    Object.assign(this.settings, patch);
    // General ones to the .dreaming's file while one covers this folder; the rest (and all, without one) here.
    const toProfile = !!this.profile?.dir && Object.keys(patch).some((k) => GENERAL.includes(k));
    for (const [k, v] of Object.entries(patch)) if (!this.profile?.dir || !GENERAL.includes(k)) this.ownSettings[k] = v;
    localStorage.setItem('cw.chat', JSON.stringify(this.ownSettings));
    if (toProfile) this.saveProfile({}).catch((err) => this.report(err));
    if (this.settings.account !== was) this.switchAccount();
    this.refreshHome();
    this.renderSide();
    this.renderStatus();
    this.updateAwake();
  }

  // Claude Code's defaults and files for the profile in use.
  async loadDefaults() {
    try { this.defaults = { ...this.defaults, ...(await window.cw.chat.settings(this.settings.account)) }; } catch {}
  }

  // Another profile: its defaults, conversations, usage and commands. A new conversation not yet
  // sent starts over in it; a conversation already going keeps its own.
  async switchAccount() {
    const S = this.current;
    if (S && !S.sample && !S.started && !this.isLive(S) && !S.outbox.length) {
      this.sessions.delete(S.id);
      this.newConversation();
    }
    this.list = [];
    this.diskCommands = null;
    await this.loadDefaults();
    this.refreshList();
    this.refreshUsage();
    this.loadCommands();
    this.renderStatus();
  }

  // Keep the computer awake (a setting): while any conversation here works, the computer doesn't
  // sleep (Electron's power-save blocker, in main.cjs; the screen still may).
  updateAwake() {
    const on = !!this.settings.awake && [...this.sessions.values()].some((S) => S.working || S.delivering);
    if (on === !!this.awake) return;
    this.awake = on;
    window.cw.chat.keepAwake?.(on).catch(() => { this.awake = !on; });
  }

  // Claude Code's settings.json, or her personal instructions (CLAUDE.md, made empty if there are
  // none yet), the profile's, in Files on the right.
  async openClaudeFile(kind) {
    await this.loadDefaults(); // the profile may have just changed
    const file = this.defaults.files?.[kind];
    if (!file) return this.app.toast('Claude Code’s files aren’t known in this preview.');
    if (kind === 'instructions') await window.cw.fs.create(file, false).catch(() => {}); // one already there stays as it is
    this.app.showPanel('files');
    await this.app.files.openFile(file);
  }

  async openSettings() {
    this.closePop();
    const modes = await this.loadModes().catch(() => null);
    // A row: its name and a short line on the left, the control on the right.
    const field = (label, control, note) => h(control.tagName === 'BUTTON' || control.classList.contains('chat-set-pic') ? 'div.chat-set-row' : 'label.chat-set-row', null, // a label would click its button
      h('span.chat-set-text', null, h('span.chat-set-label', { text: label }), note ? h('span.chat-set-note', { text: note }) : null), control);
    // Each control saves as it changes, as the Claude app's settings do.
    const toggle = (key) => { const c = h('input.chat-set-switch', { type: 'checkbox', role: 'switch' }); c.checked = this.settings[key]; c.onchange = () => this.saveSettings({ [key]: c.checked }); return c; };
    const select = (key, options) => {
      const s = h('select.chat-set-input');
      for (const [v, l] of options) s.append(h('option', { value: v, text: l, selected: v === this.settings[key] }));
      s.onchange = () => this.saveSettings({ [key]: s.value });
      return h('span.chat-set-select', null, s, icon('chevron-down', 14, 1.8));
    };
    const name = h('input.chat-set-input', { value: this.settings.name, spellcheck: 'false', placeholder: 'Your name' });
    const saveName = () => { const v = name.value.trim(); if (v !== this.settings.name) this.saveSettings({ name: v }); };
    name.onchange = saveName;
    // Profile picture: hers beside her name in the sidebar. Choose… opens a picker; Remove goes back to her initial.
    const picFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/bmp', hidden: true });
    const picShown = h('span.chat-avatar.chat-set-avatar');
    const picRemove = h('button.btn.chat-set-btn', { type: 'button', text: 'Remove', onclick: (e) => { e.preventDefault(); this.setPicture(null).then(drawPic); } });
    // The initial's colour: a swatch each, then one of her own (the system colour picker).
    const colorNow = () => this.settings.initialColor || INITIAL_COLORS[0];
    const pickColor = (c) => { this.saveSettings({ initialColor: c === INITIAL_COLORS[0] ? '' : c }); drawPic(); };
    const ownColor = h('input.chat-set-own-color', { type: 'color', 'aria-label': 'Your own colour', title: 'Your own colour' });
    ownColor.oninput = () => pickColor(ownColor.value.toLowerCase());
    const swatches = INITIAL_COLORS.map((c) => h('button.chat-set-swatch', { type: 'button', style: { background: c }, 'aria-label': c, title: c,
      onclick: (e) => { e.preventDefault(); pickColor(c); } }));
    const colors = h('div.chat-set-colors', { role: 'group', 'aria-label': 'Initial colour' }, ...swatches, h('span.chat-set-own', null, ownColor));
    const drawColors = () => {
      const now = colorNow();
      swatches.forEach((b, i) => b.classList.toggle('on', INITIAL_COLORS[i] === now));
      ownColor.value = now;
      const own = !INITIAL_COLORS.includes(now); // her own colour shows in its swatch, the rainbow otherwise
      ownColor.parentElement.classList.toggle('on', own);
      ownColor.parentElement.style.background = own ? now : '';
    };
    const drawPic = () => { this.fillAvatar(picShown); picRemove.hidden = !this.picture; drawColors(); if (colorRow) colorRow.hidden = !!this.picture; };
    let colorRow = null;
    picFile.onchange = () => { const f = picFile.files?.[0]; picFile.value = ''; if (f) this.setPicture(f).then(drawPic, (err) => this.report(err)); };
    const picture = h('div.chat-set-pic', null, picShown,
      h('button.btn.chat-set-btn', { type: 'button', text: 'Choose…', onclick: (e) => { e.preventDefault(); picFile.click(); } }), picRemove, picFile);
    colorRow = h('div.chat-set-row', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Initial colour' }),
      h('span.chat-set-note', { text: 'Behind your initial when there’s no picture.' })), colors);
    drawPic();
    // The modes there are, the one new conversations start in selected (the latest picked).
    const presets = modes?.presets || [];
    const curMode = this.defaultMode(presets) || this.settings.mode || 'full';
    const mode = select('mode', presets.length ? this.orderedModes(presets).map((p) => [p.id, p.label]) : [[curMode, curMode]]);
    mode.querySelector('select').value = curMode;
    const notify = select('notify', [['all', 'Replies and approvals'], ['ask', 'Approvals only'], ['off', 'Never']]);
    const sound = toggle('sound');
    // Start at sign-in (her ask, 2026-12-11): this PC's own, so not on the phone or through Work Remote.
    const signIn = !this.phone && !this.away && (this.app.remote?.mode || 'local') === 'local' && window.cw.app.signInOptions ? this.signInSettings(field) : null;
    // Agents in the task list (her ask, 2026-12-11): limited, or able to do all she can there. This PC's
    // only, and only where there is a list (a .dreaming with tasks/).
    let taskAgents = null, taskAgentsRow = null;
    if (!this.phone && !this.away && (this.app.remote?.mode || 'local') === 'local' && window.cw.app.taskAgents) {
      taskAgents = h('input.chat-set-switch', { type: 'checkbox', role: 'switch', disabled: true });
      taskAgentsRow = field('Agents in the task list', taskAgents, 'Off: agents add and change items, and suggest the rest. On: they can do all you can there, permissions included.');
      taskAgentsRow.hidden = true; // shown once Work says there is a list here
      window.cw.app.taskAgents().then((on) => {
        if (on === null || on === undefined) return;
        taskAgents.checked = on === true; taskAgents.disabled = false; taskAgentsRow.hidden = false;
      }).catch(() => {});
      taskAgents.onchange = async () => {
        const want = taskAgents.checked;
        if (want) {
          const ok = await this.app.choose({ title: 'Let agents do all you can in the task list?',
            text: 'Agents can then give a run its permissions (Bypass permissions too), change what a run you set up runs, where and when, '
              + 'accept or decline suggestions, and skip a missed run, without asking you. Every change still says which agent made it. '
              + 'Turning this off limits them again; what they did stays.',
            buttons: ['Let agents do all I can', 'Cancel'] });
          if (ok !== 0) { taskAgents.checked = false; return; }
        }
        taskAgents.disabled = true;
        try { taskAgents.checked = (await window.cw.app.setTaskAgents(want)) === true; } catch (e) { this.report(e); taskAgents.checked = !want; }
        taskAgents.disabled = false;
      };
    }
    const awake = toggle('awake');
    // claudee shows when ~/.claudee is there (or it's the one in use).
    // Named as their commands are.
    const account = select('account', this.profileChoices());
    // DeepSeek shows when claude-deepseek-env.cmd is there (or it's the one in use).
    const provider = select('provider', [['', 'Anthropic'], ...(this.defaults.deepseek || this.settings.provider === 'deepseek' ? [['deepseek', 'DeepSeek']] : [])]);
    // Another provider: the model picked for the next new conversation was the other's.
    provider.querySelector('select').addEventListener('change', () => { this.choice.model = ''; this.renderStatus(); });
    const file = (kind) => h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); done(); this.openClaudeFile(kind).catch((err) => this.report(err)); } }, icon('file-text', 14, 1.7), 'Open');
    // Usage: every profile's plan limits in one place, the newest reading of each, then a fresh
    // /usage from a free conversation of that profile when there is one (on opening the section, or Refresh).
    const newestUsage = async (acc) => {
      const u = await this.readUsage(acc);
      const shown = this.usage && (this.usage.account || '') === acc ? this.usage : null;
      return shown && (!u || shown.at > u.at) ? shown : u;
    };
    const usageCard = ([acc, label]) => {
      const body = h('div.chat-set-use-body');
      const note = h('span.chat-set-use-note');
      const refresh = h('button.btn.chat-set-btn', { type: 'button', text: 'Refresh' });
      const card = h('div.chat-set-use', null,
        h('div.chat-set-use-head', null, h('span.chat-set-label', { text: label }),
          acc === (this.settings.account || '') ? h('span.chat-set-badge', { text: 'In use' }) : null, note, refresh), body);
      let first = true;
      const draw = async () => {
        const u = await newestUsage(acc);
        this.fillUsage(body, u ? [...this.limitRows(u), h('div.chat-set-note.chat-set-use-foot', { text: this.usageSource(u) })]
          : [h('div.chat-set-note.chat-set-use-foot', { text: 'No reading yet. It comes after a reply on this profile, or from Refresh while one of its conversations is open.' })], first);
        first = false;
      };
      // A fresh /usage, in a Claude Code started unseen just for it (probeUsage). Not on a host another PC controls (it only shows).
      const ask = async () => {
        if (this.controlled() || refresh.disabled) return;
        refresh.disabled = true; note.textContent = 'Refreshing…';
        // Its own Claude Code, started unseen for it (probeUsage), never a conversation's.
        const got = await this.probeUsage(acc);
        note.textContent = got ? '' : 'Couldn’t read it from Claude Code just now.';
        refresh.disabled = false;
        await draw();
      };
      refresh.onclick = (e) => { e.preventDefault(); ask(); };
      return { card, draw, ask };
    };
    const usageCards = this.profileChoices().map(usageCard);
    // A reading that arrives while this shows (on a host, the PC in control's: followLook) is drawn at once.
    this.redrawUsage = () => { if (usageCards[0]?.card.isConnected) usageCards.forEach((c) => c.draw()); };
    // Each time the section shows: the saved readings at once, then fresh ones (one profile after the
    // other: Claude Code's /usage one at a time), at most every 30 s; the times kept current while it shows.
    const showUsage = async () => {
      await Promise.all(usageCards.map((c) => c.draw()));
      clearInterval(this.usageTimer);
      this.usageTimer = setInterval(() => {
        if (!usageCards[0]?.card.isConnected) return clearInterval(this.usageTimer);
        usageCards.forEach((c) => c.draw());
      }, 30e3);
      if (Date.now() - (this.usageRoundAt || 0) < 30e3) return;
      this.usageRoundAt = Date.now();
      for (const c of usageCards) await c.ask();
    };
    const archived = h('div.chat-set-archived');
    const drawArchived = () => {
      const ids = [...this.archived];
      archived.replaceChildren(...(ids.length ? ids.map((id) => h('div.chat-set-arch-row', null,
        h('span.chat-set-arch-title', { text: this.archivedTitle(id), title: id }),
        h('button.btn.chat-set-btn', { type: 'button', text: 'Unarchive', onclick: (e) => { e.preventDefault(); this.unarchive(id); drawArchived(); } }))) : [h('div.chat-set-empty', { text: 'No archived conversations.' })]));
    };
    drawArchived();
    const done = () => {
      if (this.dialog?.box === box) this.dialog = null;
      saveName();
      watch.disconnect();
      leave(overlay); document.removeEventListener('keydown', key, true);
    };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } else if (e.key === 'Enter' && e.target === name) { e.preventDefault(); saveName(); name.blur(); } };
    // Sections on the left, one shown at a time.
    const sections = [
      ['General', [h('div.chat-set-note.chat-set-where', { text: this.profile?.dir
          ? `For ${this.profile.dir.replace(/[\\/]\.dreaming$/, '')} and every folder in it, saved in its .dreaming (chat-profile.json).`
          : 'For folders with no .dreaming above them, saved in Work.' }),
        field('Your name', name, 'Used in the greeting.'),
        field('Profile picture', picture, 'Beside your name in the sidebar.'),
        colorRow,
        field('Notifications', notify, 'For conversations and Work’s terminals, while you’re not looking at them.'),
        field('Sound', sound, 'Play a sound with notifications.'),
        ...(signIn ? signIn.general : []),
        ...(taskAgentsRow ? [taskAgentsRow] : [])]],
      // With one choice (no DeepSeek, no claudee) there's nothing to pick: the field doesn't show.
      ['Claude Code', [...(provider.querySelectorAll('option').length > 1 ? [field('Model provider', provider, 'For new conversations; their models are in the picker under the box. DeepSeek uses your DEEPSEEK_API_KEY (claude-deepseek-env.cmd) and the claude profile.')] : []),
        ...(account.querySelectorAll('option').length > 1 ? [field('Profile', account, 'For new conversations, the list and plan usage. Each conversation keeps its own.')] : []),
        field('Mode', mode, 'Tools, skills and system prompt. New conversations start in the one picked last.'),
        field('Keep awake', awake, 'The computer won’t sleep while Claude works.'),
        field('Personal instructions', file('instructions'), 'CLAUDE.md, sent to Claude in every conversation.'),
        field('settings.json', file('settings'), 'Claude Code’s own settings file.')]],
      ['Usage', [h('div.chat-set-note.chat-set-use-intro', { text: 'Plan usage limits for each profile.' }), ...usageCards.map((c) => c.card)]],
      ['Remote', [this.remoteSection(), ...(signIn ? [signIn.remote] : [])]],
      ['Archived', [archived]],
    ];
    const phone = this.app.phoneUI?.settingsSection(field);
    if (phone) sections.splice(1, 0, ['Phone', phone]);
    const pane = h('div.chat-set-pane');
    const nav = h('nav.chat-set-nav');
    const show = (i) => {
      this.setSection = i; // the next time opens here
      nav.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j));
      pane.replaceChildren(h('div.chat-set-title', { text: sections[i][0] }), ...sections[i][1]);
      pane.scrollTop = 0;
      if (sections[i][0] === 'Usage') showUsage().catch((err) => this.report(err));
    };
    sections.forEach(([title], i) => nav.append(h('button.chat-set-tab', { type: 'button', text: title, onclick: () => show(i) })));
    show(this.setSection || 0);
    const box = h('div.prompt-box.chat-set', { role: 'dialog', 'aria-label': 'Settings' },
      h('div.chat-set-side', null, h('div.chat-set-heading', { text: 'Settings' }), nav),
      pane,
      iconButton('x', 'Close', () => done(), { cls: 'chat-set-close', size: 16 }));
    const overlay = h('div.prompt-overlay.chat-set-overlay', null, box);
    const watch = this.placeDialog(box); // in the middle of the window
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(); });
    document.addEventListener('keydown', key, true);
    document.body.append(overlay);
    box.tabIndex = -1; box.focus(); // out of the message box, with no ring on anything
    this.dialog = { kind: 'settings', box, close: done, show, section: () => this.setSection || 0, sig: this.settingsSig() }; // Work Remote: the host shows it too
  }

  // Settings › Remote: Work Chat Android. A phone connects as a PC does to Work Remote (2.6.44, her ask:
  // "pair code, account, and password. So the QR code becomes a option"): the pair code (or the QR
  // code, which also downloads the app from this PC on the home Wi-Fi) gives the app the way to this
  // PC and its certificate (phone.cjs, phone-pair.cjs); then an account's name and password sign it
  // in. The manager below (her ask: "manage the folder permissions for each phone", "full access and
  // restricted to certain selected folder") keeps the accounts, what each may open and its phones
  // (phone-accounts.cjs). The switch is off by default; each time it's turned on the codes are new.
  // Start at sign-in and what it opens (her asks, 2026-12-11 and 12): in General the start itself and whether
  // Work's window shows; in Remote the Work accounts shared again then, and whether their windows show.
  signInSettings(field) {
    const sw = () => h('input.chat-set-switch', { type: 'checkbox', role: 'switch', disabled: true });
    const start = sw(), show = sw(), remoteShow = sw();
    const showRow = field('Show the window at sign-in', show, 'Off: Work waits in the tray. On: Work Chat opens on your screen.');
    const remoteShowRow = field('Show Work Remote at sign-in', remoteShow, 'Off: the shared folders’ windows wait in the tray, each with its own icon. On: they open on your screen.');
    const list = h('div.chat-set-start-list');
    const off = h('div.chat-set-row.chat-set-start-off', null,
      h('span.chat-set-note', { text: 'Start at sign-in is off, so these folders won’t be shared until you turn it on.' }),
      h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); save(() => window.cw.app.setSignIn(true)); } }, 'Turn on'));
    let last = null;
    const draw = (o) => {
      last = o;
      start.checked = o.on; show.checked = o.show; remoteShow.checked = o.remoteShow;
      start.disabled = show.disabled = remoteShow.disabled = false;
      const any = o.accounts.some((a) => a.share);
      showRow.hidden = !o.on;
      remoteShowRow.hidden = !o.on || !any;
      off.hidden = o.on || !any;
      list.replaceChildren(...(o.accounts.length ? o.accounts.map((a) => {
        const box = sw();
        box.checked = a.share; box.disabled = false;
        box.onchange = () => save(() => window.cw.app.setSignInOptions({ account: a.id, share: box.checked }));
        const row = field(a.name, box, a.folder + (a.sharing ? ' · shared now' : ''));
        row.title = a.folder;
        return row;
      }) : [h('div.chat-set-note.chat-set-start-none', { text: 'No Work accounts on this PC yet. Run work-remote in a folder’s terminal and choose Create a Work account.' })]));
    };
    const read = () => window.cw.app.signInOptions().then(draw);
    // Each change is read back, so a switch shows what Windows and Work kept; a failed one goes back.
    const save = async (change) => {
      start.disabled = show.disabled = remoteShow.disabled = true;
      try { await change(); await read(); } catch (e) { this.report(e); await read().catch(() => { if (last) draw(last); }); }
    };
    start.onchange = () => save(() => window.cw.app.setSignIn(start.checked));
    show.onchange = () => save(() => window.cw.app.setSignInOptions({ show: show.checked }));
    remoteShow.onchange = () => save(() => window.cw.app.setSignInOptions({ remoteShow: remoteShow.checked }));
    showRow.hidden = remoteShowRow.hidden = off.hidden = true;
    read().catch((e) => this.report(e));
    return {
      general: [field('Start at sign-in', start, 'Work starts when you sign in to Windows.'), showRow],
      remote: h('div.chat-set-start', null,
        h('div.chat-set-row.chat-set-start-top', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Work Remote: share at sign-in' }),
          h('span.chat-set-note', { text: 'These folders are shared again each time you sign in to Windows, so your other PC can connect after a restart. It still needs the connection code, the account name and the password.' }))),
        list, off, remoteShowRow),
    };
  }
  remoteSection() {
    const box = h('div.chat-set-remote');
    if (this.away || this.controlled() || !window.cw.chat.phone) {
      box.append(h('div.chat-set-note', { text: 'Work Chat Android is set up on the PC it connects to.' }));
      return box;
    }
    const P = window.cw.chat.phone;
    const sw = h('input.chat-set-switch', { type: 'checkbox', role: 'switch' });
    const body = h('div.chat-set-phone');
    const row = h('label.chat-set-row', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Work Chat Android' }),
      h('span.chat-set-note', { text: 'Work Chat on your phone. It pairs with this PC by the pair code or the QR code, then signs in with an account below.' })), sw);
    let shown = 0, qrOpen = false;
    const draw = (st) => {
      sw.checked = !!st?.on;
      body.replaceChildren();
      if (!st?.on) return;
      if (!st.apk) body.append(h('div.chat-set-note', { text: `This Work (${st.version}) has no Work Chat Android app to give yet.` }));
      const copy = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); navigator.clipboard.writeText(st.pair).then(() => { copy.lastChild.textContent = 'Copied'; setTimeout(() => { copy.lastChild.textContent = 'Copy'; }, 1500); }, (err) => this.report(err)); } },
        icon('copy', 14, 1.7), h('span', { text: 'Copy' }));
      body.append(
        h('div.chat-set-row.chat-set-pair', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Pair code' }),
          h('span.chat-set-code', { text: st.pair || '—' }),
          h('span.chat-set-note', { text: 'In the app: Pair with a code, type this, then an account’s name and password. It works on any network: away from this Wi-Fi the app reaches this PC through its own private network (EasyTier).' })), copy),
        h('div.chat-set-note', { text: st.far?.available ? (st.far.error ? `The private network for phones away from home: ${st.far.error}` : '')
          : 'This Work has no EasyTier, so the app reaches this PC only on its Wi-Fi.' }));
      const qrBody = h('div.chat-set-qr-body');
      const qrBtn = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); qrOpen = !qrOpen; drawQr(); } });
      const drawQr = () => {
        qrBtn.replaceChildren(icon(qrOpen ? 'chevron-down' : 'chevron-right', 14, 1.8), h('span', { text: qrOpen ? 'Hide the QR code' : 'Show the QR code' }));
        qrBody.replaceChildren();
        if (!qrOpen) return;
        if (!st.links.length) return qrBody.append(h('div.chat-set-note', { text: 'This PC isn’t on a network a phone can reach.' }));
        const link = st.links[Math.min(shown, st.links.length - 1)];
        const qr = qrcode(0, 'M'); qr.addData(link.url); qr.make();
        qrBody.append(
          h('div.chat-set-qr', { html: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }), title: link.url }),
          h('div.chat-set-note', { text: 'Instead of the pair code: scan it with the phone’s camera on the same Wi-Fi as the PC, to download the app from this PC and pair it (Open in Work Chat). Use it only on a Wi-Fi you trust, such as your home’s: its page isn’t encrypted. If Windows asks whether Work may use the network, allow private networks.' }),
          st.check ? h('div.chat-set-row.chat-set-check', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Check code' }), h('span.chat-set-code', { text: st.check }),
            h('span.chat-set-note', { text: 'The app shows this code when the QR code pairs it. If it shows another, cancel there: something else on this Wi-Fi changed the link.' }))) : '',
          h('div.chat-set-links', null, st.links.map((l, i) => h('button.btn.chat-set-btn' + (l === link ? '.on' : ''), { type: 'button', title: l.url,
            text: `${l.address} · ${l.name}`, onclick: (e) => { e.preventDefault(); shown = i; drawQr(); } }))));
      };
      drawQr();
      body.append(h('div.chat-set-qr-row', null, qrBtn), qrBody);
    };
    sw.onchange = () => P.set(sw.checked).then(draw, (err) => { this.report(err); sw.checked = false; });
    P.status().then(draw, () => draw(null));
    box.append(row, body, this.phoneAccountsSection());
    return box;
  }

  // Work Chat Android's accounts: each a name and password, Full access or Selected folders, with the
  // phones signed in to it (each can be signed out). Read again every few seconds while shown, for
  // which phones are connected.
  phoneAccountsSection() {
    const P = window.cw.chat.phone;
    const wrap = h('div.chat-set-accounts');
    if (!P.accounts) return wrap;
    const list = h('div.chat-set-acc-list');
    const add = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); edit(null); } }, icon('user-plus', 14, 1.7), 'Add account');
    wrap.append(h('div.chat-set-row.chat-set-acc-top', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Phone accounts' }),
      h('span.chat-set-note', { text: 'A phone signs in with one of these. Full access opens every folder on this PC; Selected folders opens only those you pick, and what’s inside them. Terminals and Claude Code still run as on this PC, in those folders.' })), add), list);
    let editing = null; // the account being edited ('' a new one), kept across the list's redraws
    let accounts = [];
    const folderName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
    const access = (a) => (a.access === 'full' ? 'Full access' : a.folders.length === 1 ? `1 folder: ${folderName(a.folders[0])}` : `${a.folders.length} folders: ${a.folders.map(folderName).join(', ')}`);
    const draw = () => {
      if (editing !== null) return;
      list.replaceChildren();
      if (!accounts.length) { list.append(h('div.chat-set-note.chat-set-acc-empty', { text: 'No accounts yet. Add one, then sign in with it on the phone.' })); return; }
      for (const a of accounts) {
        let sure = false;
        const del = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => {
          e.preventDefault();
          if (!sure) { sure = true; del.textContent = 'Delete for good?'; setTimeout(() => { sure = false; if (del.isConnected) del.textContent = 'Delete'; }, 3000); return; }
          P.deleteAccount(a.id).then((l) => { accounts = l; draw(); }, (err) => this.report(err));
        } }, 'Delete');
        const phones = a.phones.map((p) => h('div.chat-set-acc-phone', null, icon('smartphone', 14, 1.6),
          h('span.chat-set-acc-pname', { text: p.name }),
          h('span.chat-set-note', { text: p.online ? 'connected now' : p.seen ? `last seen ${ago(p.seen)}` : '' }),
          h('button.btn.chat-set-btn.chat-set-acc-out', { type: 'button', onclick: (e) => { e.preventDefault(); P.signOut(a.id, p.id).then((l) => { accounts = l; draw(); }, (err) => this.report(err)); } }, icon('log-out', 13, 1.7), 'Sign out')));
        list.append(h('div.chat-set-acc', null,
          h('div.chat-set-acc-head', null,
            h('span.chat-set-text', null, h('span.chat-set-label.chat-set-acc-name', { text: a.name }), h('span.chat-set-note', { text: access(a), title: a.folders.join('\n') })),
            h('span.chat-set-acc-btns', null, h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); edit(a); } }, icon('pencil', 13, 1.7), 'Edit'), del)),
          phones.length ? h('div.chat-set-acc-phones', null, phones) : h('div.chat-set-note.chat-set-acc-none', { text: 'No phone signed in yet.' })));
      }
    };
    // Adding or editing an account, in place of the list.
    const edit = (a) => {
      editing = a ? a.id : '';
      const name = h('input.chat-set-input', { value: a?.name || '', placeholder: 'Her phone', maxlength: '64', spellcheck: 'false' });
      const pass = h('input.chat-set-input', { type: 'password', autocomplete: 'new-password', placeholder: a ? 'Unchanged' : 'At least 8 characters' });
      let mode = a?.access === 'full' ? 'full' : a ? 'folders' : 'full';
      let folders = [...(a?.folders || [])];
      const radio = (value, label) => h('label.chat-set-acc-mode', null, h('input', { type: 'radio', name: 'phone-access', value, checked: mode === value,
        onchange: () => { mode = value; drawFolders(); } }), h('span', { text: label }));
      const fbox = h('div.chat-set-acc-folders');
      const drawFolders = () => {
        fbox.replaceChildren();
        if (mode !== 'folders') return;
        for (const f of folders) fbox.append(h('div.chat-set-acc-folder', null, icon('folder', 14, 1.6), h('span', { text: f, title: f }),
          iconButton('x', 'Take this folder off', () => { folders = folders.filter((x) => x !== f); drawFolders(); }, { size: 13 })));
        fbox.append(h('button.btn.chat-set-btn', { type: 'button', onclick: async (e) => {
          e.preventDefault();
          const p = await window.cw.fs.pickFolder().catch(() => null);
          if (p && !folders.some((x) => x.toLowerCase() === p.toLowerCase())) { folders.push(p); drawFolders(); }
        } }, icon('folder-plus', 14, 1.7), 'Add a folder'));
      };
      const err = h('div.chat-set-acc-err');
      const save = h('button.btn.primary.chat-set-btn', { type: 'button', onclick: (e) => {
        e.preventDefault();
        save.disabled = true; err.textContent = '';
        P.saveAccount({ id: a?.id, name: name.value, password: pass.value || undefined, access: mode, folders })
          .then((l) => { accounts = l; editing = null; draw(); }, (x) => { save.disabled = false; err.textContent = String(x?.message || x).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); });
      } }, a ? 'Save' : 'Add');
      const cancel = h('button.btn.chat-set-btn', { type: 'button', onclick: (e) => { e.preventDefault(); editing = null; draw(); } }, 'Cancel');
      drawFolders();
      list.replaceChildren(h('div.chat-set-acc.chat-set-acc-edit', null,
        h('div.chat-set-row', null, h('span.chat-set-label', { text: 'Name' }), name),
        h('div.chat-set-row', null, h('span.chat-set-text', null, h('span.chat-set-label', { text: 'Password' }),
          a ? h('span.chat-set-note', { text: 'A new one signs this account’s phones out.' }) : null), pass),
        h('div.chat-set-row.chat-set-acc-access', null, h('span.chat-set-label', { text: 'Opens' }), h('span.chat-set-acc-modes', null, radio('full', 'Full access'), radio('folders', 'Selected folders'))),
        fbox, err, h('div.chat-set-acc-foot', null, cancel, save)));
      name.focus();
    };
    const load = () => P.accounts().then((l) => { accounts = l; draw(); }, () => {});
    load();
    const timer = setInterval(() => { if (!wrap.isConnected) clearInterval(timer); else load(); }, 4000);
    return wrap;
  }

  // What Settings shows, so a host showing them as the PC in control does opens them again when it changes.
  settingsSig() { return JSON.stringify([this.settings, this.picture.length, this.profile?.dir || '', [...this.archived].length, Object.values(this.followReadings || {}).map((r) => r.at)]); }

  // The Claude Code manager (as from a terminal's menu). Its Start begins a new conversation with
  // what's picked there; modes saved there show in the mode lists next time.
  openManager() {
    this.modes = null;
    openClaudeManager(this.app, null, (config) => this.startWith(config));
  }

  // A new conversation whose first message starts Claude Code with the manager's ticks (its Launch in UI).
  startWith(config) {
    this.modes = null;
    this.newConversation();
    this.choice = { mode: '', model: '', effort: '', permission: '', config };
    this.renderStatus();
    this.app.toast('Your next message starts Claude Code with these tools.');
  }

  // Claude Code manager's modes: { catalog, presets }.
  async loadModes() {
    if (!this.modes) this.modes = await window.cw.claudeManager.load();
    return this.modes;
  }

  async modeFor(id) {
    const { catalog, presets } = await this.loadModes();
    const p = presets.find((x) => x.id === id) || presets.find((x) => x.id === this.settings.mode) || presets.find((x) => x.id === 'full') || presets[0];
    if (!p) throw new Error('No Claude Code mode to start.');
    // saved: the mode as it is, so a launch whose lists went stale starts it as the mode is now (claude-manager.cjs current).
    return { preset: p, config: { ...presetConfig(p, catalog), saved: true } };
  }

  // ---------- zoom ----------
  // Ctrl + / - zoom the whole window (main.js); with Work's text zoom on, only the file text and
  // Chat's conversation, by the same factor (setTextZoom). The pill shows it for a moment.
  setTextZoom(factor, show = false) {
    this.el.style.setProperty('--chat-zoom', String(factor));
    this.zoomText.textContent = `${Math.round(factor * 100)}%`;
    this.regrowBoxes();
    if (this.stick) requestAnimationFrame(() => this.toBottom(false, true));
    if (show && this.on) { this.zoomPill.classList.add('show'); this.hideZoomSoon(); }
  }

  // The message boxes fitted again to their text, after a zoom or a resize changed what a pixel holds.
  regrowBoxes() {
    requestAnimationFrame(() => { for (const ta of this.boxes || []) if (ta.isConnected) ta.grow(); });
  }

  hideZoomSoon() {
    clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => this.zoomPill.classList.remove('show'), 2000);
  }

  // ---------- the sidebar ----------
  makeSide() {
    const row = (name, label, onclick, extra) => h('div.chat-side-row', { role: 'button', tabindex: '0', onclick, onkeydown: (e) => { if (e.key === 'Enter') onclick(e); } },
      icon(name, 17, 1.6), h('span.chat-side-text', { text: label }), extra);
    this.newModeBtn = iconButton('chevron-down', 'Start in another mode', (_e, b) => this.modeMenu(b, (id) => { this.choice.mode = id; this.choice.config = null; this.newConversation(); }), { cls: 'chat-side-more', size: 14 });
    this.search = h('input.chat-search', { placeholder: 'Search conversations', spellcheck: 'false', 'aria-label': 'Search conversations' });
    this.search.addEventListener('input', () => { this.query = this.search.value.trim().toLowerCase(); this.renderSide(); });
    // The box closes with Escape, the Search row again, or a click elsewhere while it's empty.
    this.closeSearch = () => { this.searchClosedAt = Date.now(); this.search.value = ''; this.query = ''; this.side.classList.remove('searching'); this.renderSide(); };
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); this.closeSearch(); this.search.blur(); }
      // A session ID typed or pasted (her ask, 2026-12-11): Enter opens that conversation.
      if (e.key === 'Enter' && SESSION_ID.test(this.query)) { e.preventDefault(); this.openById(this.query); }
    });
    this.search.addEventListener('blur', () => setTimeout(() => { if (!this.search.value.trim() && document.activeElement !== this.search) this.closeSearch(); }, 120));
    this.sideLabel = h('div.chat-side-label.chat-folders-label', null, h('span', { text: 'Folders' }),
      iconButton('folder-plus', 'Add a folder', () => this.addSideFolder(), { cls: 'chat-folder-add', size: 14 }));
    this.sideList = h('div.chat-list', { role: 'list' });
    this.sideList.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.picked.size) { e.stopPropagation(); this.picked.clear(); this.pickFrom = null; this.renderSide(); } });
    this.avatar = h('span.chat-avatar');
    this.account = h('span.chat-side-text');
    const foot = h('div.chat-side-foot', null, this.avatar, this.account,
      iconButton('settings', 'Work Chat settings', () => this.openSettings(), { cls: 'chat-side-gear', size: 16 }));
    foot.addEventListener('click', (e) => { if (!e.target.closest('button')) this.openSettings(); });
    return h('nav.chat-side', { 'aria-label': 'Conversations' },
      h('div.chat-side-top', null,
        row('plus', 'New', (e) => { if (!e.target.closest('.chat-side-more')) { this.choice.mode = ''; this.choice.config = null; this.newConversation(); } }, this.newModeBtn),
        row('search', 'Search', () => {
          if (this.side.classList.contains('searching')) return this.closeSearch();
          if (Date.now() - (this.searchClosedAt || 0) < 400) return; // the click that just closed it (blur)
          this.side.classList.add('searching'); this.search.focus();
        }),
        this.search),
      this.sideLabel, this.sideList, foot);
  }

  setSide(open, save = true) {
    this.sideOpen = open;
    // Shown, it fades in (chat.css); hidden while Chat shows, it fades out first, then goes.
    clearTimeout(this.sideTimer);
    if (!open && this.on && this.side && !this.el.classList.contains('side-hidden')) {
      this.side.classList.add('leaving');
      this.sideTimer = setTimeout(() => { this.side.classList.remove('leaving'); if (!this.sideOpen) this.el.classList.add('side-hidden'); }, 140);
    } else {
      this.side?.classList.remove('leaving');
      this.el.classList.toggle('side-hidden', !open);
    }
    if (save) localStorage.setItem('cw.chat.side', open ? 'shown' : 'hidden');
    if (this.sideBtn) { this.sideBtn.title = open ? 'Hide sidebar' : 'Show sidebar'; this.sideBtn.setAttribute('aria-label', this.sideBtn.title); this.sideBtn.classList.toggle('on', open); }
  }

  renderSide() {
    // Not while a row is dragged: the row would go from under the pointer, and the drag with it.
    if (this.dragging || this.folderDrag) { this.sideDirty = true; return; }
    const name = this.settings.name || 'You';
    this.fillAvatar(this.avatar);
    this.account.textContent = name;
    // The sidebar's folders (sideFolders): the window's own and the others she keeps, each with its conversations.
    const here = this.app.workspace;
    const folders = this.sideFolders();
    const key = (p) => this.folderKey(p);
    const keys = new Set(folders.map(key));
    const live = [...this.sessions.values()].filter((S) => this.isLive(S) && !S.aside && !S.probe);
    const liveIds = new Set(live.map((S) => S.id));
    const listRow = (x, folder) => ({ id: x.id, title: listTitle(x), live: false, busy: Date.now() - x.mtime < 90e3, mtime: x.mtime, folder });
    const rows = [
      ...live.map((S) => ({ id: S.id, title: this.titleOf(S), live: true, working: S.working, alert: S.prompt ? 'permission' : S.alert, mtime: S.lastSeen, folder: S.cwd || S.t?.meta.cwd || here })),
      ...this.list.filter((x) => !liveIds.has(x.id) && !this.asideRecords.has(x.id)).map((x) => listRow(x, here)),
    ];
    const ids = new Set(rows.map((r) => r.id));
    for (const p of folders) {
      if (key(p) === key(here)) continue;
      for (const x of this.folderLists?.get(key(p)) || []) if (!ids.has(x.id) && !this.asideRecords.has(x.id)) { ids.add(x.id); rows.push(listRow(x, p)); }
    }
    // A row's folder group: its own when the sidebar has it, else the window's.
    for (const r of rows) r.group = r.folder && keys.has(key(r.folder)) ? key(r.folder) : key(here);
    if (this.current && !this.current.sample && !rows.some((r) => r.id === this.current.id) && this.current.started) rows.unshift({ id: this.current.id, title: this.titleOf(this.current), live: false, group: key(here) });
    if (this.sample) rows.push({ id: 'sample', title: 'Sample conversation (preview)', sample: true, group: key(here) });
    const q = this.query;
    // Side chats stay off the list; a search finds them (this folder's), to open beside their conversation.
    if (q) {
      for (const rec of this.asideRecords.values()) {
        const listed = this.list.find((x) => x.id === rec.id), F = this.sessions.get(rec.id);
        if (listed || F?.started) rows.push({ id: rec.id, title: `Side chat: ${rec.title}`, aside: rec, live: this.isLive(F), working: F?.working, mtime: listed?.mtime || 0, group: key(here) });
      }
    }
    const kept = rows.filter((r) => !this.archived.has(r.id));
    // A search matches titles, and IDs too: a whole session ID, or its first 8 characters or more.
    const byId = /^[0-9a-f-]{8,36}$/.test(q || '');
    const shown = q ? kept.filter((r) => r.title.toLowerCase().includes(q) || (byId && !r.sample && String(r.id).toLowerCase().startsWith(q))) : kept;
    // A whole ID listed in no folder here: looked for in Claude Code's transcripts (findById), in its
    // own folder and profile, and shown on its own above the folders.
    const whole = SESSION_ID.test(q || '') && !shown.some((r) => String(r.id).toLowerCase() === q);
    if (whole && this.idFound?.q !== q) this.findById(q);
    const found = whole && this.idFound?.q === q ? this.idFound : null;
    // The one shown, while Chat is in view, is read (unless she just marked it unread).
    const cur = this.current && !this.current.sample ? this.current.id : null;
    const curRow = cur && rows.find((r) => r.id === cur);
    if (curRow && this.on && document.visibilityState === 'visible' && this.seen[cur] !== -1 && this.isUnread(curRow)) this.markRead(cur, false);
    // Pinned ones first, in the order pinned; a search lists them in place.
    const pinnable = (r) => !r.sample && !r.aside;
    const pins = q ? [] : this.pins.map((id) => shown.find((r) => r.id === id)).filter((r) => r && pinnable(r));
    const rest = q ? shown : shown.filter((r) => !pins.includes(r));
    // By folder, in the sidebar's order; a folder folded shows none (a search opens them all).
    const groups = folders.map((p) => ({ p, k: key(p), open: !!q || !this.sideShut.has(key(p)), rows: rest.filter((r) => r.group === key(p)) }));
    if (!groups.length) groups.push({ p: '', k: '', open: true, rows: rest });
    this.shownRows = [...pins, ...groups.flatMap((g) => (g.open ? g.rows : []))]; // for Ctrl+Shift+[ and ]
    // Picked with Ctrl or Shift (pickRow): only rows still listed stay picked.
    const listed = new Set(this.shownRows.filter(pinnable).map((r) => r.id));
    for (const id of this.picked) if (!listed.has(id)) this.picked.delete(id);
    const rowEl = (r) => {
      const dot = r.alert === 'permission' ? h('span.chat-dot.ask', { title: 'Needs your input' })
        : r.working ? h('span.chat-dot.work', { title: 'Working' }) : r.live ? h('span.chat-dot.live', { title: 'Running in a terminal here' })
          : r.busy && !(this.quietDots?.get(r.id) >= r.mtime) ? this.elseDot(r) : null;
      const unread = this.isUnread(r);
      const more = iconButton('ellipsis', 'More', (_e, b) => this.rowMenu(b, r), { cls: 'chat-row-more', size: 15 });
      const el = h('div.chat-row' + (this.current?.id === r.id || (r.sample && this.current?.sample) ? '.on' : '') + (unread ? '.unread' : '') + (this.picked.has(r.id) ? '.picked' : '') + (dot ? '.dotted' : ''),
        { role: 'listitem', tabindex: '0', title: r.title + (unread ? ' (unread)' : ''), draggable: pinnable(r) ? 'true' : 'false', 'aria-selected': String(this.picked.has(r.id)) },
        h('span.chat-row-title', { text: r.title }), dot, more);
      const open = () => (r.sample ? this.loadSample() : r.aside ? this.reopenAside(r.aside) : this.openRow(r));
      el.addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); }); // no text selected by Shift+click
      el.addEventListener('click', (e) => {
        if (e.target.closest('.chat-row-more, .chat-dot-btn')) return;
        if ((e.ctrlKey || e.metaKey || e.shiftKey) && pinnable(r)) return this.pickRow(r.id, e.shiftKey ? 'range' : 'toggle');
        const had = this.picked.size;
        this.picked.clear(); this.pickFrom = null;
        open();
        if (had) this.renderSide();
      });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.target.closest('.chat-dot-btn')) open(); });
      // Right-click: the same menu as ⋯, at the pointer.
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.rowMenu({ x: e.clientX, y: e.clientY }, r); });
      if (pinnable(r)) this.dragRow(el, r.id);
      return el;
    };
    // Pinned: shown with pins, or while a row is dragged (then it takes a drop to pin). The folder's
    // part takes a pinned row dropped back to unpin it.
    const drop = (icon_, text) => h('div.chat-drop', null, icon(icon_, 16, 1.7), h('span', { text }));
    const pinZone = h('div.chat-pins' + (pins.length ? '' : '.empty'), { 'data-zone': 'pin' },
      h('div.chat-side-label.chat-pins-label', { text: 'Pinned' }), ...pins.map(rowEl), drop('pin', 'Let go to pin'));
    const groupEls = groups.filter((g) => !q || g.rows.length).flatMap((g) => {
      const els = g.p ? [this.folderHead(g, folders)] : [];
      if (g.open) els.push(...g.rows.map(rowEl));
      if (g.open && !g.rows.length && !q) els.push(h('div.chat-list-empty', { text: g.k === key(here) || this.folderLists?.has(g.k) ? 'No conversations in this folder yet.' : 'Loading…' }));
      return els;
    });
    const foundEls = !found ? [] : !found.hit
      ? (found.looking ? [] : [h('div.chat-list-empty', { text: 'No conversation has this ID.' })])
      : [h('div.chat-side-label', { text: 'By session ID' }),
        h('div.chat-row.chat-row-found', { role: 'listitem', tabindex: '0', title: found.hit.folder,
          onclick: () => this.openById(q), onkeydown: (e) => { if (e.key === 'Enter') this.openById(q); } },
        h('span.chat-row-title', { text: found.title }))];
    const restZone = h('div.chat-rest', { 'data-zone': 'unpin' }, ...foundEls, this.sideLabel, ...groupEls, drop('pin-off', 'Let go to unpin'));
    if (q && !shown.length && !found?.hit && !(found && !found.looking)) restZone.append(h('div.chat-list-empty', { text: 'No conversation matches.' }));
    for (const zone of [pinZone, restZone]) this.dropZone(zone);
    this.sideList.replaceChildren(...(q ? [] : [pinZone]), restZone);
  }

  // The grey dot (its file changed in the last 90 s, from outside this Work: it may be open
  // elsewhere), a button: a click hides it until the file changes again (quietDots: id -> mtime).
  elseDot(r) {
    const tip = 'Changed in the last minutes: it may be open elsewhere. Click to hide.';
    return h('button.chat-dot-btn', { type: 'button', title: tip, 'aria-label': 'Hide the “may be open elsewhere” dot',
      onclick: (e) => { e.stopPropagation(); (this.quietDots ||= new Map()).set(r.id, r.mtime); this.renderSide(); } },
    h('span.chat-dot.else'), icon('x', 12, 2));
  }

  // ---------- pins and read state (the list's ⋯ menu, right-click, dragging) ----------
  savePins() { if (!this.controlled()) localStorage.setItem('cw.chat.pinned', JSON.stringify(this.pins)); }
  pin(id, on) {
    this.pins = this.pins.filter((x) => x !== id);
    if (on) this.pins.push(id);
    this.savePins();
    this.renderSide();
  }

  // The time a row last changed: its file's, or the last lines read from a running one.
  isUnread(r) {
    if (r.sample || r.aside) return false;
    const s = this.seen[r.id];
    if (s === -1) return true;
    return (r.mtime || 0) > (s ?? this.seenSince);
  }

  saveSeen() {
    if (this.controlled()) return;
    const ids = Object.keys(this.seen);
    if (ids.length > 1000) for (const id of ids.sort((a, b) => this.seen[a] - this.seen[b]).slice(0, ids.length - 1000)) delete this.seen[id];
    localStorage.setItem('cw.chat.seen', JSON.stringify(this.seen));
  }
  markRead(id, render = true) {
    this.seen[id] = Date.now();
    this.saveSeen();
    if (render) this.renderSide();
  }
  markUnread(id) {
    this.seen[id] = -1;
    this.saveSeen();
    this.renderSide();
  }

  // A row dragged: the Pinned part takes it to pin it, the folder's part a pinned one to unpin it.
  dragRow(el, id) {
    el.addEventListener('dragstart', (e) => {
      this.dragging = { id, pinned: this.pins.includes(id) };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
      // A frame later, so the browser takes its picture of the row first.
      requestAnimationFrame(() => { el.classList.add('dragged'); this.sideList.classList.add('dragging', this.dragging?.pinned ? 'drag-pinned' : 'drag-unpinned'); });
    });
    el.addEventListener('dragend', () => {
      this.dragging = null;
      this.sideList.classList.remove('dragging', 'drag-pinned', 'drag-unpinned');
      el.classList.remove('dragged');
      this.sideList.querySelectorAll('.over').forEach((z) => z.classList.remove('over'));
      this.sideDirty = false;
      this.renderSide();
    });
  }

  dropZone(zone) {
    const wants = () => this.dragging && (zone.dataset.zone === 'pin' ? !this.dragging.pinned : this.dragging.pinned);
    zone.addEventListener('dragover', (e) => { if (!wants()) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; zone.classList.add('over'); });
    zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
    zone.addEventListener('drop', (e) => {
      if (!wants()) return;
      e.preventDefault();
      zone.classList.remove('over');
      const id = this.dragging.id;
      this.pins = this.pins.filter((x) => x !== id);
      if (zone.dataset.zone === 'pin') this.pins.push(id);
      this.savePins(); // dragend renders
    });
  }

  // More than one row: Ctrl+click adds or takes one away, Shift+click picks from the last one clicked
  // (else the one open) to this one, as in Explorer. The conversation open counts as picked at the start.
  pickRow(id, how) {
    const ids = this.shownRows.filter((r) => !r.sample && !r.aside).map((r) => r.id);
    const open = this.current && !this.current.sample && ids.includes(this.current.id) ? this.current.id : null;
    if (!this.picked.size && open) this.picked.add(open);
    if (how === 'range') {
      const from = ids.indexOf(this.pickFrom ?? open ?? id), to = ids.indexOf(id);
      this.picked = new Set(ids.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1));
    } else {
      if (this.picked.has(id)) this.picked.delete(id); else this.picked.add(id);
      this.pickFrom = id;
    }
    this.renderSide();
  }

  // The ⋯ menu or right-click on a picked row, with others picked: what goes for all of them.
  pickedMenu(anchor) {
    const ids = [...this.picked], n = ids.length;
    const all = (fn) => () => { for (const id of ids) fn(id); this.picked.clear(); this.pickFrom = null; this.renderSide(); };
    const rows = ids.map((id) => this.shownRows.find((r) => r.id === id)).filter(Boolean);
    const anyUnpinned = ids.some((id) => !this.pins.includes(id)), anyUnread = rows.some((r) => this.isUnread(r));
    popupMenu(anchor, [
      anyUnpinned ? { label: `Pin ${n} conversations`, icon: 'pin', action: all((id) => { if (!this.pins.includes(id)) this.pins.push(id); this.savePins(); }) }
        : { label: `Unpin ${n} conversations`, icon: 'pin-off', action: all((id) => { this.pins = this.pins.filter((x) => x !== id); this.savePins(); }) },
      anyUnread ? { label: 'Mark as read', icon: 'mail-open', action: all((id) => this.markRead(id, false)) }
        : { label: 'Mark as unread', icon: 'mail', action: all((id) => { this.seen[id] = -1; this.saveSeen(); }) },
      '-',
      { label: 'Copy conversation IDs', icon: 'copy', action: () => { navigator.clipboard.writeText(ids.join('\n')); this.app.toast('Copied'); } },
      { label: `Archive ${n} conversations`, icon: 'archive', action: all((id) => this.archive(id)) },
      '-',
      { label: 'Clear the selection', icon: 'x', action: all(() => {}) },
    ]);
  }

  rowMenu(anchor, r) {
    if (this.picked.size > 1 && this.picked.has(r.id)) return this.pickedMenu(anchor);
    if (r.sample) return popupMenu(anchor, [{ label: 'Open the sample', icon: 'eye', action: () => this.loadSample() }]);
    if (r.aside) return popupMenu(anchor, [
      { label: 'Open beside its conversation', icon: 'message-circle', action: () => this.reopenAside(r.aside) },
      { label: 'Copy conversation ID', icon: 'copy', action: () => { navigator.clipboard.writeText(r.id); this.app.toast('Copied'); } },
    ]);
    const S = this.sessions.get(r.id);
    const live = S && this.isLive(S);
    const pinned = this.pins.includes(r.id), unread = this.isUnread(r);
    // Another folder's, not running: it opens in that folder's window (openRow), where resuming and forking are.
    if (!live && r.folder && this.folderKey(r.folder) !== this.folderKey(this.app.workspace)) return popupMenu(anchor, [
      pinned ? { label: 'Unpin', icon: 'pin-off', action: () => this.pin(r.id, false) } : { label: 'Pin', icon: 'pin', action: () => this.pin(r.id, true) },
      unread ? { label: 'Mark as read', icon: 'mail-open', action: () => this.markRead(r.id) } : { label: 'Mark as unread', icon: 'mail', action: () => this.markUnread(r.id) },
      '-',
      { label: `Open (in ${folderName(r.folder)}’s window)`, icon: 'folder-open', action: () => this.openRow(r) },
      { label: 'Copy conversation ID', icon: 'copy', action: () => { navigator.clipboard.writeText(r.id); this.app.toast('Copied'); } },
      { label: 'Archive', icon: 'archive', action: () => this.archive(r.id) },
    ]);
    popupMenu(anchor, [
      pinned ? { label: 'Unpin', icon: 'pin-off', action: () => this.pin(r.id, false) } : { label: 'Pin', icon: 'pin', action: () => this.pin(r.id, true) },
      unread ? { label: 'Mark as read', icon: 'mail-open', action: () => this.markRead(r.id) } : { label: 'Mark as unread', icon: 'mail', action: () => this.markUnread(r.id) },
      '-',
      live ? { label: 'Show its terminal', icon: 'terminal', action: () => this.showTerminal(S) }
        : { label: 'Resume and show its terminal', icon: 'play', action: () => this.resumeShown(this.session(r.id)) },
      live ? { label: 'Rename', icon: 'pencil', action: () => this.renameConversation(S) } : null,
      { label: 'Fork', icon: 'split', action: () => this.forkListed(r.id).catch((e) => this.report(e)) },
      { label: 'Copy conversation ID', icon: 'copy', action: () => { navigator.clipboard.writeText(r.id); this.app.toast('Copied'); } },
      { label: 'Archive', icon: 'archive', action: () => this.archive(r.id) },
    ].filter(Boolean));
  }

  unarchive(id) {
    if (this.controlled()) return;
    this.archived.delete(id);
    localStorage.setItem('cw.chat.archived', JSON.stringify([...this.archived]));
    this.renderSide();
  }

  archivedTitle(id) {
    const listed = this.list.find((x) => x.id === id);
    return listed ? listTitle(listed) : `Another folder · ${id.slice(0, 8)}`;
  }

  // Archiving only takes it off Chat's list (kept in localStorage); its transcript stays where Claude Code keeps it.
  archive(id) {
    if (this.controlled()) return;
    this.archived.add(id);
    localStorage.setItem('cw.chat.archived', JSON.stringify([...this.archived]));
    if (this.current?.id === id) this.newConversation();
    this.renderSide();
  }

  // The mode new conversations start in: the one she picked last, else lite, else the first.
  defaultMode(presets) {
    return presets.find((p) => p.id === this.settings.mode)?.id || (presets.some((p) => p.id === 'full') ? 'full' : presets[0]?.id || '');
  }

  modeMenu(anchor, pick) {
    this.loadModes().then(({ presets }) => {
      const cur = this.choice.mode || this.defaultMode(presets);
      const list = this.orderedModes(presets);
      // The latest pick stays: new conversations start in it until she picks another (settings.mode).
      const menu = popupMenu(anchor, list.map((p) => ({ label: p.label, icon: p.id === cur ? 'check' : null, action: () => { this.saveSettings({ mode: p.id }); pick(p.id); } })));
      if (menu) this.dragModes(menu, list, () => this.modeMenu(anchor, pick));
    }, (e) => this.report(e));
  }

  // The modes in her order (her ask, 2026-12-07: dragged above or below one another in the start
  // page's list): cw.chat.modeOrder, in step with the phone; modes it doesn't name keep their place after.
  orderedModes(presets) {
    let order = [];
    try { order = JSON.parse(localStorage.getItem('cw.chat.modeOrder') || '[]'); } catch {}
    if (!Array.isArray(order)) order = [];
    const at = (p) => { const i = order.indexOf(p.id); return i < 0 ? order.length : i; };
    return presets.map((p, i) => [p, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([p]) => p);
  }

  // A row of the open list dragged (a mouse, or a finger after a short hold so a tap still picks):
  // a line shows where it goes; let go, the order is kept and the list drawn again in it.
  dragModes(menu, list, reopen) {
    const rows = [...menu.querySelectorAll('.popup-item')];
    rows.forEach((row, from) => {
      row.classList.add('chat-mode-drag');
      row.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const y0 = e.clientY;
        let dragging = false, to = from, held = null;
        const start = () => { dragging = true; row.classList.add('dragging'); menu.classList.add('reordering'); try { row.setPointerCapture(e.pointerId); } catch {} };
        if (e.pointerType === 'touch') held = setTimeout(start, 260);
        // Where it goes: after each other row whose middle is above the pointer.
        const mark = (y) => {
          const others = rows.filter((r) => r !== row);
          to = others.filter((r) => { const b = r.getBoundingClientRect(); return y > b.top + b.height / 2; }).length;
          rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
          if (to === from) return;
          if (to < others.length) others[to].classList.add('drop-before'); else others[others.length - 1].classList.add('drop-after');
        };
        const move = (ev) => {
          if (!dragging) {
            if (Math.abs(ev.clientY - y0) < 6) return;
            if (held) { clearTimeout(held); held = null; return end(); } // a finger moving at once: not a drag
            start();
          }
          ev.preventDefault();
          row.style.transform = `translateY(${ev.clientY - y0}px)`;
          mark(ev.clientY);
        };
        const end = () => {
          clearTimeout(held);
          document.removeEventListener('pointermove', move, true);
          document.removeEventListener('pointerup', up, true);
          document.removeEventListener('pointercancel', end, true);
          row.style.transform = '';
          rows.forEach((r) => r.classList.remove('drop-before', 'drop-after', 'dragging'));
          menu.classList.remove('reordering');
        };
        const up = (ev) => {
          const was = dragging;
          end();
          if (!was) return;
          ev.preventDefault();
          // The click that follows isn't a pick.
          const eat = (c) => c.stopImmediatePropagation();
          row.addEventListener('click', eat, { capture: true, once: true });
          setTimeout(() => row.removeEventListener('click', eat, { capture: true }), 400);
          if (to === from) return;
          const ids = list.map((p) => p.id);
          const [id] = ids.splice(from, 1);
          ids.splice(to, 0, id);
          try { localStorage.setItem('cw.chat.modeOrder', JSON.stringify(ids)); } catch {}
          menu.remove();
          reopen();
        };
        document.addEventListener('pointermove', move, true);
        document.addEventListener('pointerup', up, true);
        document.addEventListener('pointercancel', end, true);
      });
    });
  }

  async refreshList() {
    const account = this.settings.account;
    const here = this.folderKey(this.app.workspace);
    // The sidebar's other folders: their conversations too (read by ID wherever they are). Folded ones as
    // well, so their pinned conversations stay in Pinned.
    const others = this.sideFolders().filter((p) => this.folderKey(p) !== here);
    let list, lists;
    try { list = await window.cw.chat.list(account); } catch { list = []; }
    try { lists = await Promise.all(others.map((p) => window.cw.chat.list(account, p).catch(() => []))); } catch { lists = []; }
    if (account !== this.settings.account) return; // the profile changed meanwhile
    this.list = list;
    others.forEach((p, i) => this.folderLists.set(this.folderKey(p), lists[i] || []));
    this.renderSide();
  }

  // ---------- the sidebar's folders ----------
  // Her ask (2026-12-05): more than the window's folder in the sidebar, each folding open or shut, to
  // reach another folder's old conversations at once; right-click to remove; drag to reorder. No pins.
  folderKey(p) { return (p || '').replace(/[\\/]+$/, '').toLowerCase(); }

  // In her order (cw.chat.sideFolders); the window's folder always among them (first, if new).
  // Through Work Remote, only the host's shared folder.
  sideFolders() {
    const here = this.app.workspace;
    // While another PC controls this one, it shows what the PC in control sees: the shared folder alone.
    // So does a Work Remote window (`work-r`) at all times: Chat there is for its one folder.
    if (this.away || this.controlled() || this.app.info?.argRemote) return here ? [here] : [];
    let list = null;
    try { const a = JSON.parse(localStorage.getItem('cw.chat.sideFolders') || 'null'); if (Array.isArray(a)) list = a.filter((p) => typeof p === 'string'); } catch {}
    if (!list) list = this.recentFolders(); // the first time: the folders opened lately
    if (here && !list.some((p) => this.folderKey(p) === this.folderKey(here))) list = [here, ...list];
    const seen = new Set();
    return list.filter((p) => { const k = this.folderKey(p); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  }

  saveSideFolders(list) { if (!this.controlled() && !this.away) localStorage.setItem('cw.chat.sideFolders', JSON.stringify(list)); }

  toggleFolder(k, open = this.sideShut.has(k)) {
    if (open) this.sideShut.delete(k); else this.sideShut.add(k);
    if (!this.controlled()) localStorage.setItem('cw.chat.sideShut', JSON.stringify([...this.sideShut]));
    this.renderSide();
    if (open && !this.folderLists.has(k)) this.refreshList();
  }

  async addSideFolder() {
    if (this.away || this.app.info?.argRemote) return this.app.toast('Through Work Remote, Work Chat uses the host’s shared folder.');
    const p =await window.cw.fs.pickFolder().catch(() => null);
    if (!p) return;
    const list = this.sideFolders();
    if (!list.some((x) => this.folderKey(x) === this.folderKey(p))) this.saveSideFolders([...list, p]);
    this.toggleFolder(this.folderKey(p), true);
    this.refreshList();
  }

  // Off the sidebar (its conversations stay where Claude Code keeps them). The window's own folder stays.
  removeSideFolder(p) {
    this.saveSideFolders(this.sideFolders().filter((x) => this.folderKey(x) !== this.folderKey(p)));
    this.folderLists.delete(this.folderKey(p));
    this.renderSide();
  }

  // A folder dragged onto another: it goes before or after it.
  moveSideFolder(from, to, after) {
    const list = this.sideFolders();
    const item = list.find((p) => this.folderKey(p) === from);
    if (!item || from === to) return;
    const rest = list.filter((p) => p !== item);
    const i = rest.findIndex((p) => this.folderKey(p) === to);
    if (i < 0) return;
    rest.splice(after ? i + 1 : i, 0, item);
    this.saveSideFolders(rest);
  }

  // A folder's row: click folds it open or shut; right-click (or ⋯) for its menu; drag to move it.
  folderHead(g) {
    const here = g.k === this.folderKey(this.app.workspace);
    const more = iconButton('ellipsis', 'More', (_e, b) => this.sideFolderMenu(b, g.p), { cls: 'chat-row-more', size: 15 });
    // Lit: this folder, and the others opened since Work started (each its own window behind this one: liveFolders).
    const live = here || !!this.liveFolders?.has(g.k);
    const el = h('div.chat-folder' + (g.open ? '.open' : '') + (here ? '.here' : '') + (live ? '.live' : ''),
      { role: 'button', tabindex: '0', 'aria-expanded': String(g.open), title: g.p + (here ? ' (this window’s folder)' : live ? ' (open)' : ''), draggable: this.away ? 'false' : 'true', 'data-folder': g.k },
      icon('chevron-right', 13, 2), icon(g.open ? 'folder-open' : 'folder', 15, 1.6), h('span.chat-folder-name', { text: folderName(g.p) || g.p }), more);
    el.addEventListener('click', (e) => { if (!e.target.closest('.chat-row-more')) this.toggleFolder(g.k); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.toggleFolder(g.k); } });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.sideFolderMenu({ x: e.clientX, y: e.clientY }, g.p); });
    // Dragging (its own kind: a conversation's drag pins, this one only reorders).
    el.addEventListener('dragstart', (e) => {
      this.folderDrag = g.k;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-chat-folder', g.k);
      requestAnimationFrame(() => el.classList.add('dragged'));
    });
    el.addEventListener('dragend', () => {
      this.folderDrag = null;
      this.sideList.querySelectorAll('.chat-folder.drop-before, .chat-folder.drop-after, .chat-folder.dragged').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'dragged'));
      this.sideDirty = false;
      this.renderSide();
    });
    const after = (e) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
    el.addEventListener('dragover', (e) => {
      if (!this.folderDrag || this.folderDrag === g.k) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      el.classList.toggle('drop-after', after(e)); el.classList.toggle('drop-before', !after(e));
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
    el.addEventListener('drop', (e) => {
      if (!this.folderDrag || this.folderDrag === g.k) return;
      e.preventDefault(); e.stopPropagation();
      this.moveSideFolder(this.folderDrag, g.k, after(e)); // dragend redraws
    });
    return el;
  }

  sideFolderMenu(anchor, p) {
    const k = this.folderKey(p), here = k === this.folderKey(this.app.workspace), shut = this.sideShut.has(k);
    const list = this.sideFolders(), i = list.findIndex((x) => this.folderKey(x) === k);
    const move = (to) => () => { const l = [...list]; const [item] = l.splice(i, 1); l.splice(to, 0, item); this.saveSideFolders(l); this.renderSide(); };
    popupMenu(anchor, [
      { label: 'New conversation here', icon: 'plus', action: () => this.newIn(p) },
      here ? null : { label: 'Open its window', icon: 'folder-open', action: () => this.openInWindow(p) },
      { label: shut ? 'Expand' : 'Collapse', icon: shut ? 'chevron-down' : 'chevron-right', action: () => this.toggleFolder(k) },
      '-',
      i > 0 ? { label: 'Move up', icon: 'arrow-up', action: move(i - 1) } : null,
      i >= 0 && i < list.length - 1 ? { label: 'Move down', icon: 'arrow-down', action: move(i + 1) } : null,
      { label: 'Copy path', icon: 'copy', action: () => { navigator.clipboard.writeText(p); this.app.toast('Copied'); } },
      here ? { label: 'Remove from the sidebar', hint: 'This window’s folder', icon: 'x', disabled: true, action: () => {} }
        : { label: 'Remove from the sidebar', icon: 'x', action: () => this.removeSideFolder(p) },
    ].filter(Boolean));
  }

  // Each folder its own Work window (her ask, 2026-12-05): its browser, terminals and files apart from
  // the others'. Another folder: true when it's for that folder's window (opened or brought forward,
  // in Chat, on `open`); a window with no folder yet takes it itself (as Files' picker does).
  openInWindow(p, open = {}) {
    if (!p || this.away || this.folderKey(p) === this.folderKey(this.app.workspace)) return false;
    if (!this.app.workspace && !this.phone) { this.app.files.openRoot(p).catch((e) => this.report(e)); return false; }
    window.cw.app.openWindow(p, { chat: true, side: !!this.sideOpen, ...open });
    return true;
  }

  // From another window (main.js onChat, or this window's start): the conversation it opened, or a new one.
  openFrom(o) {
    if (!o || typeof o !== 'object') return;
    if (o.side === true) this.setSide(true, false); // opened from the sidebar: it stays in sight
    // A phone notification tapped while another folder shows: that folder's page, on the conversation.
    if (typeof o.folder === 'string' && o.folder && typeof o.session === 'string' && o.session
      && this.openInWindow(o.folder, { session: o.session, account: o.account === 'claudee' ? 'claudee' : '' })) return;
    if (typeof o.session === 'string' && o.session) {
      const S = this.session(o.session);
      if (!S.loaded && !S.term) S.account = o.account === 'claudee' ? 'claudee' : '';
      return this.openSession(S.id);
    } else if (o.fresh) { this.choice.mode = ''; this.choice.config = null; return this.newConversation(); }
  }

  // The task list's run or Check (work/electron/tasks.cjs): a new conversation in this window's folder,
  // started with the item's first message, in the permission mode she gave it (ask: Manual, as any
  // conversation asks). It runs whether or not it's on screen; tasks.cjs shows it for Check. Its id.
  startTask({ message, permission, mode: preset } = {}) {
    if (typeof message !== 'string' || !message.trim()) throw new Error('No first message.');
    if (!this.defaults.connected) throw new Error('Work Chat has no Claude Code here.');
    const mode = { ask: 'manual', acceptEdits: 'acceptEdits', auto: 'auto', bypass: BYPASS }[permission] || 'manual';
    const S = this.session(crypto.randomUUID());
    S.mode = preset || this.settings.mode;
    S.config = null;
    S.pending = { permission: mode };
    S.loaded = true;
    const text = message.trim();
    this.post(S, { text, images: [], dirs: [], at: Date.now(), draft: { value: text, attach: [] } }).catch(() => {});
    this.renderSide();
    return S.id;
  }

  // work_session (work/electron/agent-sessions.cjs): an agent starts a conversation here, goes on in it and
  // reads it. Nothing here shows it or moves the typing focus.
  async agentOptions() {
    const { presets } = await this.loadModes();
    return { folders: this.sideFolders(), modes: presets.map((p) => p.id), defaultMode: this.defaultMode(presets) || this.settings.mode || 'full' };
  }
  async agentStart({ message, permission, mode }) {
    if (this.paused()) throw new Error('Work Remote is using this window.');
    this.modes = null; // a mode saved a moment ago counts
    const { modes, defaultMode } = await this.agentOptions();
    if (mode && !modes.includes(mode)) throw new Error(`No mode "${mode}". There are: ${modes.join(', ')}.`);
    return { id: this.startTask({ message, permission, mode: mode || defaultMode }), mode: mode || defaultMode };
  }
  async agentSession(id, account) {
    if (this.paused()) throw new Error('Work Remote is using this window.');
    const S = this.session(id);
    if (!S.loaded) { if (!S.term) S.account = account === 'claudee' ? 'claudee' : ''; await this.pull(S); S.loaded = true; }
    return S;
  }
  async agentSend(id, text, account) {
    const S = await this.agentSession(id, account);
    if (S.covered || S.screen) throw new Error('Claude Code is waiting for the user in its terminal there.');
    const msg = { text, images: [], dirs: [], at: Date.now(), draft: { value: text, attach: [] }, byAgent: true };
    if (S.working || S.delivering || S.rewinding || S.prompt || S.answering || S.quietRun || S.queue?.length) {
      (S.queue ||= []).push(msg);
      this.renderQueue(S);
      return { state: S.prompt ? 'waiting for the user' : 'working', queued: true };
    }
    this.post(S, msg).catch(() => {});
    return { state: 'working' };
  }
  async agentRead(id, account) {
    const S = await this.agentSession(id, account);
    await this.pull(S);
    const asks = S.prompt || S.alert === 'permission' || S.covered;
    const state = asks ? 'waiting for the user' : S.working || S.delivering || S.outbox.length || S.queue?.length ? 'working' : this.isLive(S) ? 'ready' : 'not running';
    // The reply to the last message; none while that message is still on its way.
    const list = S.t.entries, last = list.findLastIndex((e) => e.kind === 'user' || e.kind === 'paste');
    const reply = S.outbox.length ? '' : list.slice(last + 1).filter((e) => e.kind === 'agent' || e.kind === 'error').map((e) => e.text).join('\n\n');
    const note = S.notes?.at(-1);
    return { title: this.titleOf(S), state, ...(S.prompt?.question ? { question: S.prompt.question } : {}),
      reply: reply.length > 12000 ? '…' + reply.slice(-12000) : reply, ...(typeof note === 'string' && note.startsWith('Not sent') ? { note } : {}) };
  }

  // A conversation in the list: shown; one of another folder, not running here, in that folder's window.
  // Its own Claude Code runs in its folder either way.
  // A conversation by its session ID (the sidebar's search): listed here, it opens as its row does;
  // else where Claude Code keeps it (cw.chat.find), in its folder's window and its own profile.
  async findById(q) {
    this.idFound = { q, looking: true };
    let hit = null;
    try { hit = await window.cw.chat.find(q); } catch { hit = null; }
    if (this.idFound?.q !== q) return; // she typed on
    const folderName = (f) => String(f).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || f;
    this.idFound = { q, hit, title: hit ? `${hit.entry ? listTitle(hit.entry) : q.slice(0, 8)} · ${folderName(hit.folder)}` : '' };
    this.renderSide();
  }
  async openById(q) {
    const id = String(q).toLowerCase();
    const row = (this.shownRows || []).find((r) => String(r.id).toLowerCase() === id);
    if (row) return row.aside ? this.reopenAside(row.aside) : this.openRow(row);
    if (this.idFound?.q !== id || this.idFound.looking) await this.findById(id);
    const hit = this.idFound?.q === id ? this.idFound.hit : null;
    if (!hit) return;
    if (this.openInWindow(hit.folder, { session: hit.id, account: hit.account })) return;
    const S = this.session(hit.id);
    if (!S.loaded && !S.term) S.account = hit.account;
    this.openSession(S.id);
  }

  openRow(r) {
    if (r.folder && !this.isLive(this.sessions.get(r.id))
      && this.openInWindow(r.folder, { session: r.id, account: this.settings.account || '' })) return;
    this.openSession(r.id);
  }

  newIn(p) {
    if (this.openInWindow(p, { fresh: true })) return;
    this.choice.mode = ''; this.choice.config = null;
    this.newConversation();
  }

  // The newest reading there is for the profile shown: usage-meter's record (after each reply, if that
  // plugin is on), or the last /usage Chat read (kept per profile, so it outlasts a restart).
  async refreshUsage() {
    const account = this.usageAccount();
    const usage = await this.readUsage(account);
    if (account !== this.usageAccount()) return;
    if (this.usage?.live && this.usage.account === account && (!usage || usage.at < this.usage.at)) return; // a newer reading from /usage stays
    this.usage = usage ? { ...usage, account } : null;
    this.renderStatus();
  }

  // A reply ended: usage-meter writes its reading as Claude Code's status line updates after it, so the
  // meter reads it a moment later, and again in case it came late (her report, 2026-12-10: "the sync is
  // slow"; it read once a minute). Only the file usage-meter keeps: nothing is run.
  usageAfterReply(S) {
    if ((S.account || '') !== this.usageAccount()) return;
    clearTimeout(this.usageSoon);
    this.usageSoon = setTimeout(() => { this.refreshUsage(); this.usageSoon = setTimeout(() => this.refreshUsage(), 4000); }, 1500);
  }

  // The profile whose plan usage shows: the conversation's own (her ask: a session's usage is its
  // profile's, whatever Settings picks), else, on the start page, the one new conversations start in.
  usageAccount() {
    const S = this.current;
    return (S && !S.sample ? S.account : this.settings.account) || '';
  }

  // The shown profile changed (another conversation, the start page): its reading, at once.
  usageFollow() {
    if ((this.usage?.account || '') !== this.usageAccount()) { this.usage = null; this.renderStatus(); this.refreshUsage(); }
  }

  // A profile's newest reading: usage-meter's or the last /usage Chat saved.
  async readUsage(account) {
    let usage;
    try { usage = await window.cw.chat.usage(account); } catch { usage = null; }
    const saved = this.away ? null : this.savedUsage(account); // through Work Remote: only the host's
    if (saved && (!usage || saved.at > usage.at)) usage = saved;
    const live = this.liveReadings?.[account || ''];
    if (live && !!live.away === !!this.away && (!usage || live.at > usage.at)) usage = live;
    const followed = this.controlled() ? this.followReadings?.[account || ''] : null; // read by the PC in control
    if (followed && (!usage || followed.at > usage.at)) usage = followed;
    return usage;
  }

  savedUsage(account) {
    try { const u = JSON.parse(localStorage.getItem('cw.chat.usage') || '{}')[account || '']; return u && Number.isFinite(u.at) ? u : null; } catch { return null; }
  }

  saveUsage(account, reading) {
    if (this.away) return; // the host's, through Work Remote: not kept on this PC
    let all = {};
    try { all = JSON.parse(localStorage.getItem('cw.chat.usage') || '{}') || {}; } catch {}
    all[account || ''] = reading;
    localStorage.setItem('cw.chat.usage', JSON.stringify(all));
  }

  // A past conversation opened: the panel brought up to date (at most every 20 s, so going through
  // the list doesn't run /usage again and again): the saved readings, and a fresh /usage when a
  // conversation of this profile is running and free.
  usageOnOpen(S) {
    if (Date.now() - (this.usageOpenAt || 0) < 20e3) return;
    this.usageOpenAt = this.usageAt = Date.now();
    this.refreshUsage();
    // Its own Claude Code, running: the tick reads it there, before its context. Else another free one.
    if (this.isFree(S) && (S.account || '') === this.usageAccount()) S.usageDue = true;
    else this.refreshUsageLive(() => {});
  }

  // ---------- the right side: Work's panels ----------
  initRight() {
    this.rightOpen = false;
    // RIGHT_SHARE of the window. Dragging lasts until Work closes; each start comes back to this.
    this.rightShare = RIGHT_SHARE;
    localStorage.removeItem('cw.chat.right');
    this.sash.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.sash.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing'); // browser pages step aside while dragging (browser.js)
      const move = (ev) => {
        const w = Math.max(320, Math.min(innerWidth - (this.sideOpen ? this.side.offsetWidth : 0) - 380, innerWidth - ev.clientX));
        this.rightShare = w / innerWidth;
        this.applyRight();
      };
      const up = () => {
        this.sash.removeEventListener('pointermove', move); this.sash.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing');
      };
      this.sash.addEventListener('pointermove', move); this.sash.addEventListener('pointerup', up);
    });
    addEventListener('resize', () => { this.applyRight(); this.regrowBoxes(); }); // the window's zoom (Ctrl + / -) comes as a resize
  }

  applyRight() {
    const w = Math.round(Math.max(320, Math.min(innerWidth - 380, innerWidth * this.rightShare)));
    document.body.style.setProperty('--chat-right-w', `${w}px`);
  }

  setRight(open) {
    if (open === this.rightOpen) return;
    this.rightOpen = open;
    this.applyRight();
    document.body.classList.toggle('chat-right', open);
    this.app.updateToggles?.();
  }

  // ---------- conversations ----------
  // A conversation Chat knows: its transcript as read so far, and its terminal tab while running.
  session(id) {
    let S = this.sessions.get(id);
    if (!S) {
      // prompt: Claude Code's question on its screen (readPrompt); queue: messages waiting for the turn
      // to end; turnAt: when the turn going on started (the working line's timer).
      // account: the Claude Code profile it lives in (the setting's when Chat first meets it).
      S = { id, t: new Transcript(), offset: 0, started: false, loaded: false, term: null, working: false, sentAt: 0, alert: null,
        pending: {}, outbox: [], open: new Set(), shut: new Set(), mode: '', lastSeen: 0, pulling: null, prompt: null, promptAt: 0, queue: [], turnAt: 0,
        account: this.settings.account };
      this.sessions.set(id, S);
    }
    return S;
  }

  isLive(S) { return !!S?.term && !S.term.exited && this.app.terminal.owns(S.term); }

  // The PC's clock against this one's, on the phone and through Work Remote. A transcript's times are
  // the PC's (Claude Code writes them there), and Chat compares them with its own: when she sent, when
  // the turn started. Her report (2026-12-10): a reply done on the PC, "but on the phone it's still
  // working". The PC's clock was 25 s behind the phone's, so a turn shorter than that never ended there
  // (updateWorking), and Claude Code's status line kept its terminal from going quiet. Each read
  // carries the PC's time (main.cjs chat:read); the read that came back fastest in the last minute
  // gives the gap. skew: the PC's clock minus this one's (0 on the PC itself).
  hostClock(now, t0, t1) {
    if (!(this.phone || this.away) || typeof now !== 'number' || !Number.isFinite(now)) return;
    const rtt = t1 - t0, c = this.clock;
    if (!c || rtt <= c.rtt || t1 - c.at > 60e3) this.clock = { skew: now - (t0 + t1) / 2, rtt, at: t1 };
  }
  get skew() { return (this.phone || this.away) && this.clock ? this.clock.skew : 0; }

  // The conversation shown. Another one shown closes a reply box left open on a quote of the last one.
  get current() { return this.shownS; }
  set current(S) {
    if (S !== this.shownS && this.selFor !== undefined && this.selFor !== S && this.replyOpen) this.hideSelBar(true);
    this.shownS = S;
    this.app.browser?.follow(); // its own browser beside it
  }
  // Whose browser the panel shows: this conversation's, or the start page's.
  browserKey() { return this.shownS ? this.shownS.id : 'new'; }
  // A transcript time (the PC's clock) on this one's.
  localTime(ts) { return Date.parse(ts || '') - this.skew; }

  titleOf(S) {
    if (S.sample) return S.t.title();
    if (S.forkTitle) return S.forkTitle; // Claude Code's copy carries the original's title
    const listed = this.list.find((x) => x.id === S.id);
    if (S.t.meta.title) return S.t.meta.title;
    if (listed?.name) return listed.name;
    const own = S.t.title();
    if (own !== 'New conversation') return own;
    return S.outbox[0] ? shorten(typedText(S.outbox[0].text)) : listed ? listTitle(listed) : 'New conversation';
  }

  async openSession(id) {
    if (this.phone) this.setSide(false, false); // on the phone the sidebar covers the conversation
    const S = this.session(id);
    await this.whole(S);
    // Kept first, the one shown too: opened again (its folder's window brought back on it, openFrom),
    // it comes back exactly as it was, box and place (her ask, 2026-12-05: "every folder keeps its texts",
    // "the views are fixed whatever happens"; only a new start of Work opens it at its end).
    this.keepView();
    this.current = S;
    this.usageFollow(); // its own profile's plan usage
    if (this.seen[id] === -1) delete this.seen[id]; // opened again: read from now (renderSide)
    this.el.classList.remove('is-empty');
    // Back where she left it (keepView), at once; the first time, at its end.
    this.stick = !S.view || S.view.bottom;
    if (S.view?.follow) { this.pinned = S; this.pinMoved = false; this.snapUntil = Date.now() + 400; this.stick = false; } // placePin takes it from here (at once: no glide across)
    this.showDraft(S);
    this.renderSide();
    this.renderAside();
    if (!S.loaded) {
      // Loading; taking long (or failing), a Resume in the middle: Claude Code picks it up and it shows from there.
      const wait = h('div.chat-loading', null, h('div.chat-note', { text: 'Loading…' }));
      this.turns.replaceChildren(wait);
      const slow = setTimeout(() => { if (this.current === S && !S.loaded) wait.append(this.resumeCard(S)); }, 2500);
      S.opening = true; // Loading… stays until it's read (render)
      await this.pull(S);
      clearTimeout(slow);
      S.opening = false;
      S.loaded = true;
    }
    if (this.current === S && S.readError && !S.t.entries.length) {
      // Nothing read, and the read failed: why, and Resume, in the middle (not an empty conversation).
      this.turns.replaceChildren(h('div.chat-loading', null, this.resumeCard(S)));
      S.loaded = false; // opened again, it tries again
    } else if (this.current === S) {
      try {
        this.render();
        if (S.view && !S.view.bottom && !S.view.follow) this.scroller.scrollTop = S.view.top;
      } catch (e) {
        console.error('[chat] render', e);
        this.turns.replaceChildren(h('div.chat-loading', null, h('div.chat-error', { role: 'status' }, icon('warn', 15, 2), h('span', { text: `Couldn’t show this conversation: ${e?.message || e}` })), this.resumeCard(S)));
      }
      if (this.on) this.input.focus();
    }
    if (!S.sample) this.usageOnOpen(S);
  }

  // In the middle of a conversation that won't show: Resume starts its Claude Code (as a reply would)
  // and shows it once it's read again.
  resumeCard(S) {
    const btn = h('button.btn.chat-resume-btn', { type: 'button' }, icon('play', 14, 2), 'Resume conversation');
    const card = h('div.chat-resume', null, h('span.chat-note', { text: S.readError ? `Couldn’t read it: ${S.readError}` : 'This conversation isn’t running. Resume it to pick it up again.' }), btn);
    // While it resumes: a spinner and each step, in place of the button; an error back with the button.
    const step = (text) => card.replaceChildren(h('div.chat-resuming', null, icon('loader-circle', 16, 2), h('span', { text })));
    const failed = (msg) => card.replaceChildren(h('div.chat-error', { role: 'status' }, icon('warn', 15, 2), h('span', { text: msg })), btn);
    btn.onclick = async () => {
      try {
        if (!this.isLive(S)) {
          step('Starting Claude Code…');
          if (!(await this.resume(S))) return failed('Not resumed.');
        }
        step('Loading the conversation…');
        S.opening = false; S.loaded = true; S.offset = 0; S.t = new Transcript(); S.pulling = null;
        await this.pull(S);
        if (S.readError) return failed(`Couldn’t read it: ${S.readError}`);
        if (this.current === S) this.render();
      } catch (e) { failed(e?.message || String(e)); }
    };
    return card;
  }

  // Reads what's new in the transcript; true if anything was added.
  pull(S) {
    if (S.sample) return Promise.resolve(false);
    if (S.pulling) return S.pulling;
    // On the phone, a conversation running on the PC that she isn't looking at is read from its last
    // part only: enough to know whether Claude works, asks or is done (her report, 2026-12-07: after a
    // switch the phone read a running 3.6 MB conversation through the relay, holding up the rest).
    // Opened, it's read whole (whole()).
    if (this.phone && !S.loaded && !S.offset && !S.aside && S !== this.current && this.isLive(S)) { S.partial = true; S.offset = -PHONE_TAIL; }
    S.pulling = (async () => {
      let changed = false;
      try {
        S.readError = '';
        for (let n = 0; n < 200; n++) {
          // A read that doesn't come back gives up, so the next one (or Resume) can try again.
          // On the phone a piece is larger (main.cjs PHONE_READ) and may come through a slow tunnel.
          const t0 = Date.now();
          const r = await timed(window.cw.chat.read(S.id, S.offset, S.account), this.phone ? 30e3 : 10e3, 'Reading the conversation took too long.');
          this.hostClock(r?.now, t0, Date.now());
          if (r.missing) { if (S.offset < 0) S.offset = 0; break; }
          S.started = true;
          // The file was replaced, or a fork's copy is here at last (until then Chat showed its own): read it from the start.
          if (r.next < S.offset || S.seeded) {
            S.t = new Transcript(); S.seeded = false; changed = true;
            if (S.hold) S.t.hold = S.hold; // a rewind Claude Code hasn't written yet
            if (r.next < S.offset) { S.offset = 0; continue; }
          }
          const from = S.offset;
          S.offset = r.next;
          // Nothing to show in this piece (a line too long to send): on to the next, unless that's all there is.
          if (!r.text) { if (r.next >= r.size || r.next === from) break; continue; }
          const { added, updated, cut } = S.t.feed(r.text);
          if (added.length || updated.length || cut) changed = true;
          if (S.hold && !S.t.hold) S.hold = null; // Claude Code's next message made the rewind its own
          if (r.next >= r.size) break;
        }
      } catch (e) { console.warn('[chat] read', e); S.readError = e?.message || String(e); }
      if (S.takenAt && this.dropTaken(S)) changed = true;
      if (changed) this.settle(S);
      return changed;
    })().finally(() => { S.pulling = null; });
    return S.pulling;
  }

  // A message taken back with Stop (takeBack) that Claude Code's transcript only showed afterwards:
  // hidden as soon as it's read. Until her next message (post clears takenAt).
  dropTaken(S) {
    const mine = blocks(S.t.entries).filter(isPrompt).find((b) => this.localTime(b.ts) >= S.takenAt - 2000);
    if (!mine) return false;
    S.hold = mine.uuid; S.t.rewindTo(mine.uuid); S.takenAt = 0;
    return true;
  }

  // New lines came in: messages she sent show from the transcript now, a prompt answered is gone.
  settle(S) {
    if (S.outbox.length) {
      const entries = S.t.entries;
      const user = (e) => e.kind === 'user' || e.kind === 'command' || e.kind === 'paste';
      const plain = (s) => s.replace(/\[Image #\d+\]/g, '').replace(/\s+/g, ' ').trim(); // Claude Code puts "[Image #1]" where an image went
      // New since it was sent: written after it (by the clock), or after the lines there were then
      // (mark). Through Work Remote the transcript's times are the host's clock, which can be behind this PC's.
      const after = (u, i, o) => i >= (o.mark ?? Infinity) || this.localTime(u.ts) >= o.at - 2000;
      // An unknown command isn't written as hers, only Claude Code's "Unknown command: /x" (answers: x).
      const answered = (u, o) => u.answers && u.answers === slashOf(o.text)?.name;
      S.outbox = S.outbox.filter((o) => !entries.some((u, i) => after(u, i, o) && ((user(u) && (plain(u.text) === plain(o.text) || o.text.length > 400)) || answered(u, o))));
    }
    // A slash command answered by its result (what it printed, or Claude Code's error), with Claude
    // not started: done, no turn to wait for (commandQuiet).
    if (S.cmd) {
      const since = S.t.entries.slice(S.cmd.mark);
      if (since.some((e) => ['agent', 'thinking', 'tool'].includes(e.kind))) S.cmd = null;
      else if (since.some((e) => e.kind === 'note' || e.kind === 'error')) { clearTimeout(S.cmd.timer); S.cmd = null; S.sentAt = 0; S.working = false; }
    }
    if (S.alert === 'permission' && Date.now() - S.alertAt > 1500) S.alert = null;
    S.lastSeen = Date.now();
  }

  // Leaving a conversation: where it was scrolled to and what was in its box (text and attachments),
  // for when she comes back (openSession). Kept while Work runs.
  keepView() {
    const S = this.current;
    if (!S || S.sample) return;
    const sc = this.scroller;
    // At its end: near it, or following it (stick) though something grew in just now. follow: her
    // last message's turn was being followed (placePin) and she hadn't scrolled away; coming back,
    // it's followed again: its end while Claude works, the reply's start once done.
    S.view = { top: sc.scrollTop, bottom: this.stick || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40, follow: this.pinned === S && !this.pinMoved };
    S.draft = { value: this.input.value, attach: [...(this.input.attach || [])] };
    if (this.pinned === S) this.pinned = null;
    this.glideTo = null; // a glide under way stays with this one
  }

  // A conversation's own box: what she left in it, or empty.
  showDraft(S) {
    const ta = this.input, d = S?.draft;
    ta.value = d?.value || '';
    ta.attach = d?.attach ? [...d.attach] : [];
    ta.slashDone = null;
    this.closeSlash(ta);
    this.renderChips(ta);
    ta.grow?.();
    this.updateSend(ta);
  }

  newConversation() {
    if (this.phone && this.sideOpen) this.setSide(false, false);
    this.keepView();
    this.current = null;
    this.usageFollow(); // the start page: the profile new conversations start in
    // The conversation box empties too: a message sent from the home box shows its conversation
    // with this box, which would still hold the last one's text and quote chips.
    this.showDraft(null);
    // A new greeting at most every five minutes: clicking New again and again keeps the same one.
    if (this.greetSeed == null || Date.now() - (this.greetAt || 0) >= 5 * 60e3) { this.greetSeed = Math.random(); this.greetAt = Date.now(); }
    this.el.classList.add('is-empty');
    this.refreshHome();
    this.renderStatus();
    this.updateTitle();
    this.renderSide();
    this.renderAside();
    this.homeInput.grow?.();
    if (this.on) this.homeInput.focus();
  }

  updateTitle() {
    const title = this.current ? this.titleOf(this.current) : 'New conversation';
    this.titleText.textContent = title;
    this.titleBtn.title = title;
    this.titleBtn.classList.toggle('no-menu', !this.current); // as the app's "New session": no menu yet
  }

  // About to be hidden by the logo (main.js setChat, before Chat stops showing): where the conversation
  // and its side chat are scrolled to, and whether the view follows the end. Hidden, a scroller has no
  // size and forgets its place; shown again, everything comes back exactly as it was.
  keepPlace() {
    if (!this.on) return;
    const A = this.aside;
    this.place = { S: this.current, top: this.scroller.scrollTop, stick: this.stick, pinned: this.pinned, pinMoved: this.pinMoved,
      asideTop: A?.scroller?.scrollTop, asideStick: A?.stick };
  }

  // Shown or hidden by the logo.
  shown(on) {
    this.on = on;
    this.el.setAttribute('aria-hidden', String(!on));
    this.closePop();
    if (!on) return;
    const p = this.place; this.place = null;
    if (p && this.aside?.scroller && p.asideTop != null) { this.aside.stick = p.asideStick; this.aside.scroller.scrollTop = p.asideTop; }
    this.refreshList();
    this.refreshUsage();
    if (!this.current) { this.refreshHome(); this.homeInput.focus(); return; }
    if (p && p.S === this.current) {
      this.stick = p.stick; this.pinned = p.pinned; this.pinMoved = p.pinMoved;
      this.glideTo = null;
      this.scroller.scrollTop = p.top;
    }
    this.render(); // the times ("6 minutes ago") move on while Chat is hidden
    this.input.focus({ preventScroll: true });
  }

  // Chat waits (Work Remote): while another PC controls this window, which drives these conversations
  // meanwhile (nor does a queued message go from here); and while controlling another PC, before its
  // conversations came (enterRemote) and after, until this PC's own are back (leaveRemote): this PC's
  // own would type into the host's terminals of the same IDs.
  paused() {
    const mode = this.app.remote?.mode;
    return this.controlled() || (mode === 'remote' && !this.away) || (!!this.away && mode !== 'remote');
  }

  // Everything Chat types into Claude Code goes here (pastes through the terminal's own onData,
  // which checks the same): nothing while Chat waits.
  ptyWrite(id, data) { if (!this.paused()) window.cw.pty.write(id, data); }

  // Every 0.8 s: running conversations read on, the list and usage now and then.
  tick() {
    if (this.controlled()) return this.watch(); // follows the PC in control (or the host it watches), read-only
    if (this.paused()) return;
    const now = Date.now();
    const aside = this.shownAside();
    this.updateAwake();
    // How many it's working in, for the tray's Exit to ask first (main.cjs exitTray).
    const busy = [...this.sessions.values()].filter((S) => S.working && !S.probe && this.isLive(S)).length;
    if (busy !== this.busyTold) { this.busyTold = busy; window.cw.app.chatBusy?.(busy); }
    for (const S of this.sessions.values()) {
      const live = this.isLive(S);
      if (!live && S !== this.current && S !== aside) continue;
      if (!live && now - (S.lastPull || 0) < 3000) continue; // a past one, in case another terminal writes to it
      S.lastPull = now;
      // Shift+Tab pressed in the terminal itself: the footer says so.
      const footer = live ? footerPermission(S.term) : null;
      if (footer && footer !== S.permission) { S.permission = footer; if (S === this.current) this.renderStatus(); }
      // A rewind list Chat didn't open and she can't see (Esc Esc reached it somehow): closed, so
      // Chat's messages reach Claude Code's box again. Shown in the terminal, it's hers. Only the PC
      // does this, and not while someone has the turn: a rewind driven from the other side (the phone's,
      // or the PC's seen on the phone) is no stray list, and closing it failed her rewinds on both.
      if (live && !this.phone && !S.rewinding && !(S.writers > 0) && this.termShown !== S && !S.screen && rewindList(S.term)) this.ptyWrite(S.term.ptyId, '\x1b');
      if (live) { this.readPrompt(S); this.watchCovered(S); }
      else if (S.prompt) S.prompt = null;
      this.pull(S).then((changed) => {
        const was = S.working;
        this.updateWorking(S);
        if (S.working && !S.turnAt) S.turnAt = Date.now();
        else if (!S.working && !S.prompt) { S.turnAt = 0; S.spin = null; }
        if (S.working) this.updateTimer(S);
        if (S === this.current) this.renderTasks(S); // their times, and the ones that ended
        if (was && !S.working && !S.alert && S.awaiting) this.notify(S, 'reply');
        if (was && !S.working && !S.probe) this.usageAfterReply(S);
        if (!S.working) this.flush(S); // the turn is over: a queued message goes
        if (S.usageDue && this.isFree(S) && !this.usageAsking) { S.usageDue = false; this.usageAt = now; this.refreshUsageLive(() => {}, S); } // once per start
        // No /context of Chat's own (her 2026-12-06 ask, as the app has it): the meter is the last
        // reply's, the breakdown the last report there is; Refresh in its pop-up asks again.
        if (changed || was !== S.working) { this.redraw(S); if (!S.aside) this.renderSide(); }
      });
    }
    if (!this.on) return;
    // Through Work Remote the list comes from the host, less often.
    if (now - (this.listAt || 0) > (this.away ? 30e3 : 10e3)) { this.listAt = now; this.refreshList(); }
    if (now - (this.usageAt || 0) > 60e3) { this.usageAt = now; this.refreshUsage(); }
  }

  // Working: from her message until Claude Code goes quiet (its spinner redraws the terminal
  // while it works) or says the turn is over.
  updateWorking(S) {
    if (S.delivering) { S.working = true; return; } // Claude Code is starting, or the message is on its way
    if (!this.isLive(S)) { S.working = false; return; }
    const now = Date.now();
    const quiet = now - (S.term.lastData || 0);
    const last = S.t.entries.at(-1);
    const open = last && (last.kind === 'user' || last.kind === 'paste' || last.kind === 'peer' || (last.kind === 'tool' && !last.result));
    const ended = S.sentAt && S.t.meta.turnEnd && this.localTime(S.t.meta.turnEnd) > S.sentAt;
    if (S.sentAt && (ended || (now - S.sentAt > 4000 && quiet > 3000))) S.sentAt = 0;
    S.working = !!S.sentAt || (open && quiet < 2500);
    if (S.alert === 'permission' || S.prompt) S.working = false;
  }

  // Claude Code's box covered by something Chat has no card for (her report, 2026-12-07: auto mode's
  // "set it up?" answered Yes ran /auto-mode-setup, whose own screen Chat didn't show, and the next
  // message was typed into it and stayed at "Sending…"). After a quiet moment its terminal shows over
  // Chat with a note, and nothing is typed there (waitForPrompt, send) until the box is back.
  watchCovered(S) {
    const t = S.term, term = this.app.terminal;
    if (S.probe || !t?.term) return;
    const box = term.findInput(t);
    if (box) {
      S.boxSeen = true; S.coveredAt = 0;
      if (S.covered) {
        S.covered = false;
        // Shown by Chat for it (cover): it goes with it.
        if (S.coverShown && this.termShown === S) this.hideTerminal();
        S.coverShown = false;
        this.redraw(S); this.flush(S);
      }
      return;
    }
    // Watched only on the PC where Claude Code runs and Chat drives it: a phone or a controlled host
    // sees the screens the other side opens (a rewind list) without its flags. There a send finds
    // the box gone (waitForPrompt) instead.
    if (this.phone || this.controlled()) { S.coveredAt = 0; return; }
    // Still starting (waitForPrompt has its own wait), or Chat's own screens and answers.
    if (!S.boxSeen || S.covered || S.screen || S.prompt || S.rewinding || S.driving || S.answering || S.delivering || S.quietRun || S.writers > 0) { S.coveredAt = 0; return; }
    // Scrolled up, the box is out of view, not gone.
    const b = t.term.buffer.active;
    if (b.viewportY !== b.baseY || Date.now() - (t.lastData || 0) < 700 || questionOn(t)) { S.coveredAt = 0; return; }
    if (!S.coveredAt) { S.coveredAt = Date.now(); return; }
    if (Date.now() - S.coveredAt < 1200) return;
    this.cover(S);
  }
  cover(S) {
    S.coveredAt = 0;
    if (S.covered || S.probe) return;
    S.covered = true; S.working = false; S.sentAt = 0;
    // A message typed just before (not in the transcript by now): it didn't reach Claude, so it's back in the box.
    const lost = [...S.outbox];
    for (const m of lost) { this.unsend(S, m); this.putBackTo(S, m); }
    if (lost.length) (S.notes ||= []).push('Not sent: it’s back in the box.');
    const note = 'Claude Code is showing something in its terminal that Work Chat can’t show here. Answer it there; Chat goes on when its message box is back.';
    if ((S.notes ||= []).at(-1) !== note) S.notes.push(note);
    if (this.on && this.isShown(S) && this.termShown !== S) { this.showTerminal(S); S.coverShown = true; }
    else if (!this.isShown(S)) this.notify(S, 'permission');
    this.redraw(S); this.renderSide();
  }

  // A terminal whose Claude Code asks her something now, Chat's or not: a question, or a screen of its
  // own over its message box (main.js agentAsking).
  askingOn(t) { return !!questionOn(t) || !!this.sessions.get(t.chatId)?.covered; }

  // Claude Code asking something in its terminal (prompt.js): a card in the conversation instead.
  readPrompt(S) {
    if (S.probe) return; // a usage reading's own Claude Code: nothing to ask her
    if (S.rewinding || S.driving || S.answering) return; // Chat is answering its own (rewind, /add-dir)
    const t = S.term;
    const p = questionOn(t);
    if ((p?.key || '') === (S.prompt?.key || '')) { // the same (❯ may have moved)
      const changed = p && p.state !== S.prompt.state; // a box checked, her own answer typed (here or in the terminal)
      if (p) S.prompt = p;
      if (changed) this.redraw(S);
      return;
    }
    S.prompt = p;
    S.promptAt = Date.now();
    // A question already on the screen of a conversation just taken over (Work Remote) was news on
    // the other side, not here.
    const old = Date.now() < (S.quietUntil || 0);
    if (p) { S.working = false; if (S.alert !== 'permission' && !old) this.notify(S, 'permission'); }
    else if (S.alert === 'permission') S.alert = null;
    this.redraw(S);
    this.renderSide();
  }

  // The effort a conversation ran at: an /effort in it, else what it was started with, else what its
  // own profile keeps for its model (settings.json modelSettings). '' if none of these says.
  // Each conversation's mode (cw.chat.modes: id → mode), the PC's and the phone's alike; the last 1000.
  keptModes() { try { const m = JSON.parse(localStorage.getItem('cw.chat.modes') || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } }
  keptMode(id) { const m = this.keptModes()[id]; return typeof m === 'string' ? m : ''; }
  keepMode(id, mode) {
    if (!id || this.controlled?.()) return;
    const m = this.keptModes();
    if (m[id] === mode) return;
    delete m[id]; m[id] = mode;
    const ids = Object.keys(m);
    for (const old of ids.slice(0, Math.max(0, ids.length - 1000))) delete m[old];
    try { localStorage.setItem('cw.chat.modes', JSON.stringify(m)); } catch {}
  }

  async effortOf(S) {
    const known = this.ranAt(S);
    if (known) return known;
    return this.profileEffort(S, S.t?.meta.model);
  }

  // What its own profile keeps for a model (settings.json modelSettings), '' if nothing.
  async profileEffort(S, model) {
    const raw = String(model || '').replace(/-\d{8}$/, '');
    const id = modelOf(raw)?.id || raw;
    if (!id || isDeepSeek(id)) return '';
    try { return (await window.cw.chat.settings(S.account || ''))?.efforts?.[id] || ''; } catch { return ''; }
  }

  // The effort a conversation runs at now (her 2026-12-07 report: the label "just change itself
  // without changing the real effort in use"). Each start's effort is kept (cw.chat.efforts, in step
  // with the phone, so a reload or a restart of Work doesn't lose it) with how many transcript lines
  // were read then: an /effort in the transcript counts only if it came after that start. Without
  // either, '' (the label then shows the profile's default, as Claude Code would start with).
  ranAt(S) {
    const meta = S.t?.meta || {};
    const kept = this.keptEffort(S.id) || (S.launched?.effort ? { e: S.launched.effort, at: S.launched.at || 0 } : null);
    if (meta.effort && (!kept || meta.effortAt > kept.at)) return meta.effort;
    return kept?.e || meta.effort || '';
  }
  keptEfforts() { try { const m = JSON.parse(localStorage.getItem('cw.chat.efforts') || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } }
  keptEffort(id) { const k = this.keptEfforts()[id]; return k && typeof k.e === 'string' && k.e && Number.isFinite(k.at) ? k : null; }
  keepEffort(id, effort, at) {
    if (!id || this.controlled?.()) return;
    const m = this.keptEfforts();
    if (!effort) { if (!(id in m)) return; delete m[id]; } else {
      if (m[id]?.e === effort && m[id]?.at === at) return;
      delete m[id]; m[id] = { e: effort, at };
    }
    const ids = Object.keys(m);
    for (const old of ids.slice(0, Math.max(0, ids.length - 1000))) delete m[old];
    try { localStorage.setItem('cw.chat.efforts', JSON.stringify(m)); } catch {}
  }

  // ---------- connecting ----------
  // Starts Claude Code for a conversation in a terminal tab (hidden on Chat's right until shown).
  async launch(S, { resume }) {
    if (!this.defaults.connected) throw new Error('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.');
    // Picked up again (after Work restarted, say), it goes on in its own mode, kept here when it first
    // started (her 2026-12-06 report: lite picked on the phone for new ones, and her running
    // conversation came back in lite). One from before that was kept goes on in full, never short of tools.
    if (!S.config && !S.mode && (resume || S.started || S.forkFrom)) S.mode = this.keptMode(S.forkFrom || S.id) || 'full';
    const { preset, config } = S.config ? { preset: { id: 'custom', label: 'custom' }, config: S.config } : await this.modeFor(S.mode);
    // The mode it starts in is its own from now on: a later pick on the start page is for new conversations only.
    if (!S.config && preset.id !== 'custom') { S.mode = preset.id; this.keepMode(S.id, preset.id); }
    S.cmdOff = this.modes ? this.offOf(config) : null; // what this Claude Code starts without
    const permission = S.pending.permission || (resume || S.started || S.forkFrom ? this.resumePermission(S) : '') || undefined;
    // Its own folder, kept when the window moves on to another (folderMenu): from its transcript, or
    // the window's when it first starts.
    S.cwd ||= S.t?.meta.cwd || this.app.workspace || undefined;
    // On DeepSeek: a new conversation with it as Settings' provider, a DeepSeek model picked, or one
    // that ran there (its replies, its side chats and forks: onDeepSeek).
    const model = S.pending.model || undefined;
    if (isDeepSeek(model) || this.onDeepSeek(S) || this.providerOf(S) === 'deepseek') S.provider = 'deepseek';
    // A conversation resumed with no effort picked goes on at the one it had. Claude Code would take
    // the effort its profile keeps for the default model (her 2026-12-06 report: "the effort always
    // switch back to medium": an Opus conversation resumed at the default Sonnet's medium).
    const effort = S.pending.effort || ((resume || S.started) && !model ? await this.effortOf(S) : '') || undefined;
    const session = { id: S.id, cwd: S.cwd, model, provider: S.provider || undefined, effort, permissionMode: permission, addDirs: S.pending.addDirs || undefined,
      account: S.account || undefined, chat: this.launchInfo(S) };
    // A fork is copied from its original until Claude Code has written it (her first message).
    const fork = () => (!resume && !S.started && S.forkFrom ? S.forkFrom : undefined);
    // The effort it starts at, kept: the one picked or carried on, else what its profile keeps for the
    // model it starts on (Claude Code's own pick), so a later change of that default doesn't move its label.
    const at = S.t?.meta.lines || 0;
    const startEffort = effort || (S.probe ? '' : await this.profileEffort(S, model || S.t?.meta.model || (S.account === (this.settings.account || '') ? this.defaults.model : '') || 'opus'));
    if (!S.probe) this.keepEffort(S.id, startEffort, at);
    if (model || effort || S.pending.ultracode) S.launched = { model, effort, ultracode: S.pending.ultracode, at }; // shown until its replies say
    // Ultracode has no launch flag: /effort ultracode on goes in once Claude Code's box is up (send).
    S.ultracodeDue = !!S.pending.ultracode && !S.probe;
    S.pending = {};
    S.permission = permission || '';
    const tab = await this.app.terminal.add({
      title: S.aside ? 'Side chat' : 'Claude' + (preset.id === 'full' ? '' : ' · ' + preset.label), claudeSession: true, chatId: S.id, focus: false,
      host: this.termPop.body, // in the background, not a tab of the Terminal panel
      // A restart (Enter after it exits) picks the conversation up again.
      // Bypass stays with the Claude Code it started; a restart picks up in Claude Code's default.
      launch: (size) => {
        const again = !!(resume || S.started);
        return window.cw.claudeManager.launch(config, size, { ...session, resume: again, forkFrom: again ? undefined : fork(),
          permissionMode: again && permission === BYPASS ? undefined : permission });
      },
    });
    S.term = tab;
    S.startedAt = Date.now();
    S.usageDue = !S.aside; // its plan usage read once, when it's first free (tick)
    this.renderSide();
    return tab;
  }

  // Who a conversation runs on ('' Anthropic, 'deepseek'): its own once it ran (onDeepSeek); a new
  // one, Settings'. Without one: the next new conversation's.
  providerOf(S) {
    if (!S) return this.settings.provider;
    if (this.onDeepSeek(S)) return 'deepseek';
    return !S.started && !S.term && !S.forkFrom && !S.aside ? this.settings.provider : '';
  }

  // On DeepSeek: started there, its replies DeepSeek's, or a side chat or fork of one that is.
  onDeepSeek(S, seen = new Set()) {
    if (!S || seen.has(S)) return false;
    seen.add(S);
    if (S.provider === 'deepseek' || isDeepSeek(S.t?.meta.model)) return true;
    return this.onDeepSeek(this.sessions.get(S.parent), seen) || this.onDeepSeek(this.sessions.get(S.forkFrom), seen);
  }

  // Resumed in the background, then its screen shown.
  async resumeShown(S) {
    try { if (await this.resume(S)) this.showTerminal(S); } catch (e) { this.report(e); }
  }

  // /exit: Claude Code's own (it writes its goodbye, a note here), then its terminal goes. The
  // conversation stays; the next message resumes it (send), without "Resume here?": Chat ended it.
  async exitClaude(S) {
    if (!this.isLive(S)) return this.app.toast('Claude Code isn’t running for this conversation.');
    if (this.workingBlock(S)) return; // Stop ends the turn; /exit waits for it
    const tab = S.term, gone = () => tab.exited || !this.app.terminal.owns(tab);
    try {
      await this.deliver(S, '/exit');
      S.working = false; S.awaiting = false;
      // With background tasks running it asks first ("Exit and stop tasks", "Move to background and
      // exit"): its screen shows, and she answers there. Claude Code still running after (she
      // cancelled, or closed the screen): it stays, as it is.
      // Only that question shows the terminal: a Claude Code that takes a moment to close stays hidden.
      const asking = () => screenLines(tab).some((l) => /Exit and stop tasks|Move to background and exit/i.test(l));
      const how = await until(() => (gone() ? 'gone' : asking() ? 'asking' : null), 15e3);
      if (how === 'asking') {
        if (this.isShown(S)) this.showTerminal(S);
        await until(() => gone() || this.termShown !== S, 600e3);
        if (!(await until(gone, 3000))) return;
      } else if (!how) return this.app.toast('Claude Code didn’t exit. It’s still running.');
    } catch (e) { this.report(e); return; }
    {
      if (this.termShown === S) this.hideTerminal();
      if (this.app.terminal.owns(tab)) this.app.terminal.remove(tab);
      if (S.term === tab) S.term = null;
      S.endedHere = Date.now();
      this.redraw(S); this.renderStatus(); this.renderSide();
    }
  }

  async resume(S) {
    if (this.isLive(S)) return this.showTerminal(S);
    const listed = this.list.find((x) => x.id === S.id);
    const mtime = listed ? listed.mtime - this.skew : 0; // the PC's file time, on this clock
    if (listed && Date.now() - mtime < 90e3 && !(S.endedHere && mtime < S.endedHere + 10e3)) {
      const ok = await this.app.choose({ title: 'Resume here?', text: 'This conversation changed in the last minute or two, so it may still be open in another terminal. Resuming it here as well can mix the two.', buttons: ['Cancel', 'Resume'] });
      if (ok !== 1) return false;
    }
    await this.launch(S, { resume: true });
    return true;
  }

  // Waits for Claude Code's input (bracketed paste on, the box drawn, output quiet), then pastes
  // the text and presses Enter, as if she typed it.
  async deliver(S, m) {
    const msg = typeof m === 'string' ? { text: m } : m;
    const release = await this.writeTurn(S);
    try {
      const t = await this.waitForPrompt(S, { atBox: !!msg.atBox });
      await this.emptyBox(t);
      if (msg.dirs?.length) {
        S.driving = true; // Chat answers Claude Code's question itself
        try { for (const dir of msg.dirs) await this.addDir(t, dir); } finally { S.driving = false; }
      }
      await this.typeMessage(t, msg);
      S.sentAt = Date.now();
      S.working = true;
      S.awaiting = true; // a reply to notify about (notify)
    } finally { release(); }
  }

  // One writer at a time in a conversation's Claude Code box (her 2026-12-06 report: a waiting
  // /effort high and a /rewind typed into it together, so "/rewind/effort high" went to Claude as a
  // message). Resolves to a release, once the writers before have finished. While any is under way
  // the buttons that would type there are shown unusable (#chat.sending, markSending).
  writeTurn(S) {
    const before = S.writeChain || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    S.writeChain = before.then(() => mine);
    S.writers = (S.writers || 0) + 1;
    this.markSending();
    let done = false;
    return before.then(async () => {
      // On the phone, the PC's Chat types into the same Claude Code (its quiet /context, what she
      // sends there), so the turn is the PC window's too (hostTurn). Without it, the phone's message
      // went between the PC's /context and its Enter: "/contextPhone joins in", lost.
      const pc = this.phone && S.term?.ptyId ? await window.cw.phone.turn(S.term.ptyId).catch(() => null) : null;
      return () => {
        if (done) return;
        done = true;
        if (pc) window.cw.phone.release(pc).catch(() => {});
        S.writers--; release(); this.markSending();
      };
    });
  }
  // On the PC: a phone's turn at typing into this conversation's Claude Code (src/phone.js phoneHost.turn),
  // in line with this window's own. Resolves to its release, or null if no conversation here has it.
  hostTurn(ptyId) {
    const S = [...this.sessions.values()].find((x) => !x.sample && x.term?.ptyId === ptyId && this.isLive(x));
    if (!S) return Promise.resolve(null);
    return this.writeTurn(S).then((release) => () => { S.phoneAt = Date.now(); release(); });
  }
  async typeLocked(S, t, msg) {
    const release = await this.writeTurn(S);
    try { await this.emptyBox(t); await this.typeMessage(t, msg); } finally { release(); }
  }
  markSending() {
    const S = this.current;
    this.el?.classList.toggle('sending', !!(S && (S.writers > 0 || S.rewinding)));
  }
  // Before typing: the box empty. What she took back after a stop is read and cleared first
  // (takeBack); anything still left (a command half typed) is cleared, so nothing runs together.
  async emptyBox(t) {
    const term = this.app.terminal;
    if (await until(() => term.findInput(t)?.empty, 2500)) return;
    if (term.findInput(t)) await term.clearAll(t);
  }

  // Into Claude Code's box, as if she typed it: each image's path pasted on its own (Claude Code
  // shows "[Image #1]" for it), then the text, then Enter.
  async typeMessage(t, msg) {
    const images = () => (this.boxText(t).match(/\[Image #\d+\]/g) || []).length;
    for (const img of msg.images || []) {
      const path = img.path || await window.cw.chat.image(await pngBytes(img.blob)).catch(() => null);
      if (!path) throw new Error(`Couldn’t attach ${img.name}.`);
      const n = images();
      t.term.paste('"' + path + '"');
      await until(() => images() > n, 5000);
    }
    if (msg.text) t.term.paste((msg.images?.length ? ' ' : '') + msg.text); // a space after "[Image #1]", as Claude Code leaves one
    await sleep(160 + Math.min(1200, (msg.text || '').length / 8));
    this.ptyWrite(t.ptyId, '\r');
  }

  // The text in Claude Code's box, as on screen.
  boxText(t) {
    const box = this.app.terminal.findInput(t);
    if (!box) return '';
    const b = t.term.buffer.active, rows = [];
    for (let i = box.top; i <= box.bottom; i++) rows.push(b.getLine(i)?.translateToString(true) || '');
    return rows.join('\n');
  }

  // A folder for this conversation: /add-dir (the path as is: it doesn't take quotes), then
  // "1. Yes, for this session" on Claude Code's question (2.1.334: "Add directory to workspace").
  async addDir(t, dir) {
    const pty = (d) => this.ptyWrite(t.ptyId, d);
    const asking = () => screenLines(t).some((l) => /Add directory to workspace/.test(l));
    t.term.paste('/add-dir ' + dir);
    await sleep(250);
    pty('\r');
    await sleep(400);
    await until(() => asking() || (Date.now() - (t.lastData || 0) > 400 && this.app.terminal.findInput(t)?.empty), 6000);
    if (asking()) {
      if (!(await until(() => screenLines(t).some((l) => /❯\s*1\.\s*Yes, for this session/.test(l)), 1500))) { pty('\x1b'); throw new Error('Claude Code didn’t offer to add the folder.'); }
      pty('\r');
      await until(() => !asking() && this.app.terminal.findInput(t)?.empty, 5000);
    }
    await sleep(200);
  }

  // Until Claude Code shows its message box and is quiet; returns its terminal tab.
  // idle: a conversation already running and free (a quiet /usage or /context): no start-up wait.
  async waitForPrompt(S, { idle = false, atBox = false } = {}) {
    const term = this.app.terminal;
    const t = S.term;
    const start = Date.now();
    // Already at its box between turns (a running conversation, not one starting): no start-up to
    // wait out. Each message waited at least 0.6 s, then for 0.7 s of a quiet screen, which on the
    // phone the PC's screen updates coming over the network kept putting off (her report, 2026-12-07:
    // "The message from the phone to the host is too slow").
    // atBox: so it was when she sent it (post), before the message marked it working.
    if (!idle && atBox && t?.ptyId && t.term.modes.bracketedPasteMode && term.findInput(t) && !questionOn(t)) idle = true;
    // Something Chat can't show covers the box (watchCovered): nothing is typed into it. The message
    // goes back to the box (post) and the terminal shows.
    const covered = () => Object.assign(new Error('Claude Code is showing something in its terminal that Work Chat can’t show. Answer it there, then send again.'), { covered: true });
    // The time Claude Code spends asking (a card: "Resume this conversation?" for an old, long one) is
    // hers, not a slow start: it doesn't count toward the 90 s.
    let asked = 0, last = start;
    for (;;) {
      if (!this.isLive(S) || S.term !== t) throw new Error('Claude Code stopped before the message was sent.');
      if (S.covered) throw covered();
      const quiet = Date.now() - (t.lastData || 0) > (idle ? 250 : 700);
      // Not while Claude Code asks something (its question would take the text).
      const asking = !!questionOn(t);
      const now = Date.now();
      if (asking) asked += now - last;
      last = now;
      const ready = t.ptyId && t.term.modes.bracketedPasteMode && quiet && (idle || Date.now() - start > 600) && !asking;
      const box = term.findInput(t);
      if (ready && box) { S.boxSeen = true; return t; }
      // Its box was there (a running conversation) and now, quiet, isn't: covered. Starting, the
      // same after 20 s (its first-run screens, a sign-in): before 3.0 the message was typed in anyway.
      const atEnd = t.term.buffer.active.viewportY === t.term.buffer.active.baseY; // scrolled up, the box is only out of view
      // A start that has drawn nothing yet (a slow first start) isn't covered: it waits, up to 90 s.
      if (quiet && !box && !asking && atEnd && ((S.boxSeen || idle) ? Date.now() - start > 1500 : t.lastData && Date.now() - start > 20e3)) { this.cover(S); throw covered(); }
      if (Date.now() - start - asked > 90e3) throw new Error('Claude Code took too long to start.');
      await sleep(150);
    }
  }

  async leaveScreen(S) {
    const t = S.term;
    for (let i = 0; i < 4; i++) {
      if (!this.isLive(S) || S.term !== t || this.termShown === S) return;
      await sleep(500);
      if (this.app.terminal.findInput(t) && !questionOn(t)) return;
      this.ptyWrite(t.ptyId, '\x1b');
    }
  }

  // A slash command into the running session (the model and effort pickers, /context).
  async command(S, text) {
    if (!this.isLive(S) || this.workingBlock(S)) return false;
    S.cmd = { at: Date.now(), mark: S.t.entries.length }; // commandQuiet
    await this.deliver(S, text);
    return true;
  }

  interrupt(S) {
    if (!this.isLive(S) || this.paused()) return;
    // One Esc per stop: more, pressed while the first lands, would reach Claude Code idle, and two
    // there open its rewind list (Esc Esc) on a screen she doesn't see.
    if (Date.now() - (S.escAt || 0) < 1500) return;
    S.escAt = Date.now();
    this.ptyWrite(S.term.ptyId, '\x1b');
    S.sentAt = 0;
    // As Claude Code does with its own queue: what waited comes back to the box.
    if (S.queue?.length && (S === this.current || S.aside)) {
      for (const m of S.queue.reverse()) this.putBack(this.boxOf(S), m);
      S.queue = [];
      this.renderQueue(S);
    }
  }

  // Each conversation's Claude Code runs in the background (terminal.js `background`), never as a
  // tab in Work's Terminal panel. Its screen shows here, over Chat, for what has no card (/login,
  // /config, a question Chat can't read). Closing only hides it: Claude Code goes on.
  makeTermPop() {
    const title = h('span.chat-term-title');
    const body = h('div.chat-term-body');
    const box = h('div.chat-term-box', { role: 'dialog', 'aria-label': 'Claude Code' },
      h('div.chat-term-head', null, icon('terminal', 15, 1.8), title,
        h('span.chat-term-note', { text: 'Closing this keeps the conversation going.' }),
        iconButton('x', 'Close', () => this.hideTerminal(), { cls: 'chat-term-close', size: 16 })),
      body);
    const el = h('div.chat-term-pop.away', null, box);
    el.addEventListener('mousedown', (e) => { if (e.target === el) this.hideTerminal(); });
    // The terminals keep the pop-up's size while it's hidden, so Claude Code doesn't redraw on each showing.
    new ResizeObserver(() => { for (const t of this.app.terminal?.background || []) this.app.terminal.fitNow(t); }).observe(body);
    return { el, body, title };
  }

  showTerminal(S) {
    if (!S?.term || !this.app.terminal.owns(S.term)) return;
    this.termShown = S;
    for (const x of this.termPop.body.children) x.classList.toggle('on', x === S.term.el);
    this.termPop.title.textContent = (S.aside ? 'Side chat: ' : '') + this.titleOf(S);
    this.termPop.el.classList.remove('away');
    this.app.terminal.fitNow(S.term);
    requestAnimationFrame(() => S.term?.term.focus());
  }

  hideTerminal() {
    if (!this.termShown) return;
    const S = this.termShown;
    this.termShown = null;
    this.termPop.el.classList.add('away');
    // A screen opened by a command (/config…) is left as Esc leaves it, a level at a time, until
    // Claude Code's input is back; the queue then goes on.
    if (S.screen) {
      S.screen = false;
      this.leaveScreen(S).then(() => this.flush(S));
    }
    if (this.on) (this.boxOf(S) || this.input).focus();
  }

  report(e) { this.app.toast(String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '')); }

  // From terminal.js: Claude Code's notifications, and its tab closing or exiting.
  onTerminalAlert(tab, kind) {
    const S = this.sessions.get(tab.chatId);
    if (!S) return;
    if (kind === 'permission') {
      const known = !!S.prompt; // already read from the screen, and notified
      S.alert = 'permission'; S.alertAt = Date.now(); S.working = false;
      if (!known) this.notify(S, 'permission');
      // The card answers it; the terminal shows only for a question the card can't read.
      setTimeout(() => {
        if (this.isLive(S)) this.readPrompt(S);
        if (S.alert === 'permission' && !S.prompt && this.on && this.isShown(S)) this.showTerminal(S);
      }, 1200);
    } else if (kind === 'reply' || kind === 'complete') {
      // Claude Code says the turn is over up to a second before its reply is in the transcript: read on
      // first, and keep Working… while her message is still the last thing there (updateWorking; the
      // tick ends it when the reply comes, or after 2.5 s of a quiet terminal).
      S.sentAt = 0; S.alert = null;
      if (S.awaiting) this.notify(S, 'reply');
      this.pull(S).then(() => {
        if (S.sentAt) return; // a new message went meanwhile
        this.updateWorking(S);
        if (!S.working) { S.turnAt = 0; this.flush(S); }
        this.redraw(S);
        this.renderSide();
      });
      return;
    }
    this.redraw(S);
    this.renderSide();
  }

  // Work's alert in the corner (and a chime), by the setting, when she isn't looking at this conversation,
  // here or on her phone (Work Chat Android: there, the phone's own notification, src/phone.js alert).
  notify(S, kind) {
    if (S.probe) return;
    if (kind === 'reply') S.awaiting = false;
    if (!this.wants(kind)) return;
    const looking = (this.on && this.isShown(S) && document.hasFocus() && !document.hidden)
      || (this.app.phoneUI ? this.pcLooking?.includes(S.id) : this.app.phoneHost?.looking(S.id));
    if (looking || !S.term?.ptyId) return;
    this.alert(S, kind);
  }

  alert(S, kind) {
    const title = (S.aside ? 'Side chat: ' : '') + this.titleOf(S);
    if (this.app.phoneUI) return this.app.phoneUI.alert(S, kind, title);
    window.cw.pty.notify(S.term.ptyId, title, kind, false, true);
    if (kind === 'permission') this.app.terminal.awaitAnswer(S.term);
    this.ring(kind);
  }

  // A conversation's terminal (terminal.js awaitAnswer): the conversation shows here.
  inView(t) {
    const S = this.sessions.get(t.chatId);
    return !!S && this.on && this.isShown(S) && !document.hidden;
  }

  // The conversations she is looking at here now (for the other side of Work Chat Android: chat.js notify).
  lookingAt() {
    if (!this.on || !document.hasFocus() || document.hidden) return [];
    return [...this.sessions.values()].filter((S) => !S.sample && this.isShown(S)).map((S) => S.id);
  }

  // The Notifications and Sound settings, for Chat and Work's terminals (terminal.js alert) alike.
  // While another PC controls this window (Work Remote), alerts are that PC's, never this one's.
  wants(kind) {
    const how = this.settings.notify;
    return !this.controlled() && (how === 'all' || (how === 'ask' && kind === 'permission'));
  }

  ring(kind) { if (this.settings.sound) chime(kind === 'permission'); }

  // The alert's Open: Chat, on this conversation (a side chat: its conversation, with it beside).
  openFromAlert(tab) {
    const S = this.sessions.get(tab.chatId);
    if (!S) return false;
    if (!this.on) this.app.setChat(true);
    const P = S.aside ? this.sessions.get(S.parent) : S;
    if (S.aside && P) { P.asideTab = S; P.asideMin = false; }
    if (P && this.current !== P) this.openSession(P.id);
    else this.renderAside();
    if (S.alert === 'permission' && !S.prompt) this.showTerminal(S);
    return true;
  }

  onTerminalGone(tab) {
    const S = this.sessions.get(tab.chatId);
    if (!S) return;
    S.working = false; S.sentAt = 0; S.alert = null;
    if (!this.app.terminal.owns(tab)) { S.term = null; if (this.termShown === S) this.hideTerminal(); }
    this.redraw(S);
    this.renderSide();
  }

  // ---------- Chat on the phone ----------
  // The phone's Chat follows the PC's: what runs there (each Claude Code a mirror of the PC's
  // terminal here, at the PC's size) and Chat's saved state, asked for every second and a half
  // (phone-link.cjs sync). What she does here goes to the PC as she does it.
  async phoneStart() {
    window.cw.phone.onSize((id, cols, rows) => this.phoneSize(id, cols, rows));
    // A tap beside the sidebar's drawer (on the dimmed conversation, phone.css) closes it.
    this.el.addEventListener('click', (e) => { if (e.target === this.el && this.sideOpen) this.setSide(false, false); });
    await this.phoneSync();
    setInterval(() => this.phoneSync(), 1500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.phoneSync(); });
  }

  // A terminal's size on the PC. Chat's Claude Code: the phone's copy takes it. A panel terminal the
  // phone shows now: the phone's size goes to the PC instead (whoever looks at it last has it).
  phoneSize(id, cols, rows) {
    const T = this.app.terminal, t = T.byPty(id);
    if (!t || !Number.isInteger(cols) || !Number.isInteger(rows)) return;
    if (!t.bg && T.active === t && this.app.phoneUI?.shown === 'terminal') {
      T.fitNow(t);
      if (!t.exited && (t.term.cols !== cols || t.term.rows !== rows)) window.cw.pty.resize(id, t.term.cols, t.term.rows);
      return;
    }
    if (t.term.cols !== cols || t.term.rows !== rows) t.term.resize(cols, rows);
  }

  async phoneSync() {
    if (this.phoneSyncing) return;
    this.phoneSyncing = true;
    try {
      const T = this.app.terminal;
      const known = [...T.background, ...T.terms].map((t) => t.ptyId).filter(Number.isSafeInteger);
      const launches = window.cw.phone.launches();
      const looking = this.lookingAt();
      const t0 = Date.now();
      const r = await window.cw.phone.sync(known, looking);
      this.hostClock(r?.now, t0, Date.now()); // before the first read: adoptChats takes the PC's times
      if (r.store) window.cw.phone.applyStore(r.store);
      this.pcLooking = Array.isArray(r.looking) ? r.looking : [];
      // What she looks at here: its notification goes.
      for (const id of looking) if (!this.phoneSeen?.includes(id)) this.app.phoneUI?.seen(this.sessions.get(id));
      this.phoneSeen = looking;
      const chats = Array.isArray(r.chats) ? r.chats : [];
      // What each terminal's output was drawn at: the PC's size, or a screen's own (phone-link.cjs drawn).
      const sizes = new Map([...(r.sizes || []), ...(r.drawn || [])].filter((x) => Array.isArray(x)).map(([id, cols, rows]) => [id, [cols, rows]]));
      // A conversation started here meanwhile may not be in the PC's list yet: nothing is let go this time.
      const settled = launches === window.cw.phone.launches();
      const key = JSON.stringify(chats);
      const gone = settled && [...this.sessions.values()].some((S) => S.term?.ptyId && T.owns(S.term) && !chats.some((c) => c.ptyId === S.term.ptyId));
      if (key !== this.phoneChats || gone) {
        this.phoneChats = key;
        await this.adoptChats(chats, r.output, settled, sizes);
      }
      this.app.phoneUI?.syncTerms(r.terms, r.output, sizes);
      for (const [id, cols, rows] of r.sizes || []) this.phoneSize(id, cols, rows);
    } catch {} finally { this.phoneSyncing = false; }
  }

  // ---------- Work Remote ----------
  // Through Work Remote Claude Code runs on the host. The PC in control shows the host's
  // conversations, and its Chat drives them: their terminals there are mirrors of the host's.
  // Each side tells the other which conversations run (remote/workspace.js: a snapshot from the
  // host, view updates from the PC in control), so the host keeps those started from afar.

  // The conversations running in this window: what the other side needs to show and drive them.
  remoteChats() {
    return [...this.sessions.values()].filter((S) => !S.sample && !S.probe && S.term?.ptyId && this.app.terminal.owns(S.term)).map((S) => ({
      id: S.id, ptyId: S.term.ptyId, exited: !!S.term.exited, title: S.term.title, account: S.account || '', started: !!S.started,
      aside: !!S.aside, parent: S.parent || null, since: S.since ? S.since + this.skew : 0, forkFrom: S.forkFrom || null, forkTitle: S.forkTitle || null,
      mode: S.mode || '', config: S.config || null, cwd: S.cwd || null, permission: S.permission || '', startedAt: S.startedAt ? S.startedAt + this.skew : 0 })); // times on the host's clock
  }

  // What Chat shows (sent from the PC in control): the host follows it (follow), so whoever is at
  // the host sees what's going on. current: a conversation once it has started (a new one not yet
  // sent is the home page there too).
  viewState() {
    const S = this.current;
    const shown = S && !S.sample && (S.started || S.outbox.length || this.isLive(S));
    const v = { on: !!this.app.chatOn, current: shown ? S.id : null, account: shown ? S.account || '' : '',
      panels: [...(this.app.chatPanels || [])], right: !!this.rightOpen, side: !!this.sideOpen,
      max: this.app.chatMax || null, fold: this.sideShut.has(this.folderKey(this.app.workspace)) };
    if (!v.on) return v;
    // Everything else she sees, for the host to show the same (follow): read-only there, never saved there.
    const sc = this.scroller, room = sc.scrollHeight - sc.clientHeight;
    const F = this.shownAside();
    v.ui = {
      search: this.side.classList.contains('searching') ? this.search.value : null,
      scroll: room <= 0 || room - sc.scrollTop < 4 ? 1 : Math.round((sc.scrollTop / room) * 1000) / 1000,
      dialog: this.dialog ? { kind: this.dialog.kind, section: this.dialog.section() } : null,
      pop: this.popKind(),
      term: this.termShown?.id || null,
      aside: shown ? { tab: S.asideTab?.id || null, min: !!S.asideMin } : null,
      drafts: { home: this.homeInput.value, main: this.input.value, aside: F?.box?.value ?? null },
      open: shown ? [...S.open] : [], shut: shown ? [...S.shut] : [],
      greet: this.greetSeed, choice: { mode: this.choice.mode, model: this.choice.model, effort: this.choice.effort, permission: this.choice.permission },
    };
    return v;
  }

  // What changes seldom (sent apart from viewState, which a scroll changes): her settings and
  // picture, and the list's pins, archived and read marks.
  lookState() {
    if (!this.app.chatOn) return null;
    const listed = new Set([...this.list.map((x) => x.id), ...this.sessions.keys()]);
    return { settings: { ...this.settings }, picture: this.picture || '', pins: [...this.pins], archived: [...this.archived],
      seen: Object.fromEntries(Object.entries(this.seen).filter(([id]) => listed.has(id))), seenSince: this.seenSince,
      readings: Object.fromEntries(Object.entries(this.liveReadings || {}).filter(([, r]) => r.away)) }; // the host's /usage, read from here
  }

  // Which pop-up above the status line is open (the hover tip isn't one).
  popKind() {
    const c = this.pop?.classList;
    if (!c || c.contains('hover')) return null;
    return ['usage', 'context', 'colors', 'models', 'perms', 'plus-menu'].find((k) => c.contains('chat-' + k)) || null; // colors before models: its menu is both
  }

  // Its button, where the host opens the same pop-up: the home page's or the conversation's.
  popAnchor(kind) {
    const root = this.el.classList.contains('is-empty') ? this.home : this.main;
    const sel = { colors: '.chat-composer', usage: '.chat-ring-btn', context: '.chat-ctx', models: '.chat-model:not(.chat-perm)', perms: '.chat-perm', 'plus-menu': '.chat-btn.chat-pop-anchor' }[kind];
    return sel ? [...root.querySelectorAll(sel)].find((b) => b.offsetParent) || null : null;
  }

  // On the host while another PC controls it: Chat shown or not, the same conversation, the same
  // panels on the right, read-only (watch keeps it up to date; nothing is typed from here).
  async follow(v) {
    const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (typeof v.on === 'boolean' && v.on !== !!this.app.chatOn) this.app.setChat(v.on);
    if (!v.on) return;
    const panels = (Array.isArray(v.panels) ? v.panels : []).filter((p, i, all) => Object.hasOwn(this.app.ctrl, p) && all.indexOf(p) === i);
    if (panels.join() !== (this.app.chatPanels || []).join()) {
      const was = this.app.chatPanels || [];
      this.app.chatPanels = panels; this.app.applyChatLayout();
      for (const p of panels) if (!was.includes(p)) this.app.fadePanelIn(p); // as it faded in there
    }
    this.setRight(!!v.right && panels.length > 0);
    // A panel maximized there (main.js toggleMaximize), and the shared folder folded shut or open in the sidebar.
    const max = typeof v.max === 'string' && panels.includes(v.max) ? v.max : null;
    if (max !== (this.app.chatMax || null)) {
      if (max) { this.app.setChatMax(max); if (panels.length > 1) this.app.api.getPanel(max)?.api.maximize(); } else this.app.setChatMax(null);
    }
    if (typeof v.fold === 'boolean') {
      const k = this.folderKey(this.app.workspace);
      if (v.fold !== this.sideShut.has(k)) { if (v.fold) this.sideShut.add(k); else this.sideShut.delete(k); this.renderSide(); } // not saved: the host's own state comes back after
    }
    if (typeof v.side === 'boolean' && v.side !== !!this.sideOpen) this.setSide(v.side, false); // the sidebar too, not saved as the host's own
    this.following = true;
    const ui = v.ui && typeof v.ui === 'object' ? v.ui : {};
    if (v.current == null) { if (this.current) this.newConversation(); }
    else if (ID.test(String(v.current)) && this.current?.id !== v.current) {
      const S = this.session(v.current);
      if (!S.loaded && !S.term) S.account = v.account === 'claudee' ? 'claudee' : '';
      await this.openSession(S.id);
    }
    // The greeting and the picks for a new conversation (after newConversation, which may pick its own).
    if (typeof ui.greet === 'number' && ui.greet !== this.greetSeed) { this.greetSeed = ui.greet; this.greetAt = Date.now(); this.refreshHome(); }
    if (ui.choice && typeof ui.choice === 'object') {
      const c = ui.choice, str = (x) => (typeof x === 'string' ? x : '');
      const next = { mode: str(c.mode), model: str(c.model), effort: str(c.effort), permission: str(c.permission) };
      if (['mode', 'model', 'effort', 'permission'].some((k) => (this.choice[k] || '') !== next[k])) { Object.assign(this.choice, next); this.renderStatus(); this.refreshHome(); }
    }
    this.followUi(ui);
  }

  // The rest of what the PC in control shows: search, opened tool calls, side chats, drafts, the
  // Claude Code screen, pop-ups, dialogs, and where the conversation is scrolled to.
  followUi(ui) {
    const S = this.current;
    // The sidebar's search.
    const q = typeof ui.search === 'string' ? ui.search : null;
    if ((q !== null) !== this.side.classList.contains('searching') || (q !== null && q !== this.search.value)) {
      this.side.classList.toggle('searching', q !== null);
      this.search.value = q || '';
      this.query = (q || '').trim().toLowerCase();
      this.renderSide();
    }
    // Tool calls and thinking opened or closed there.
    if (S && !S.sample && Array.isArray(ui.open) && Array.isArray(ui.shut)) {
      const key = (set) => JSON.stringify([...set].sort());
      if (key(S.open) !== key(ui.open) || key(S.shut) !== key(ui.shut)) { S.open = new Set(ui.open.map(String)); S.shut = new Set(ui.shut.map(String)); this.redraw(S); }
    }
    // Side chats: the one shown, or minimized.
    if (S && ui.aside && typeof ui.aside === 'object') {
      const F = ui.aside.tab && S.asides?.find((x) => x.id === ui.aside.tab);
      if ((F && S.asideTab !== F) || S.asideMin !== !!ui.aside.min) {
        if (F) S.asideTab = F;
        S.asideMin = !!ui.aside.min;
        this.renderAside();
      }
    }
    // What she's typing, in each box (not kept: the host's own come back when control ends).
    const drafts = ui.drafts && typeof ui.drafts === 'object' ? ui.drafts : {};
    const F = this.shownAside();
    for (const [ta, text] of [[this.homeInput, drafts.home], [this.input, drafts.main], [F?.box, drafts.aside]]) {
      if (!ta || typeof text !== 'string' || ta.value === text) continue;
      this.ownDrafts ||= new Map();
      if (!this.ownDrafts.has(ta)) this.ownDrafts.set(ta, ta.value);
      ta.value = text.slice(0, 100000);
      ta.grow?.();
    }
    // Claude Code's own screen.
    const termS = typeof ui.term === 'string' ? this.sessions.get(ui.term) : null;
    if (termS && this.termShown !== termS) this.showTerminal(termS);
    else if (!termS && this.termShown) this.hideTerminal();
    // A pop-up above the status line.
    const pop = typeof ui.pop === 'string' ? ui.pop : null;
    if (pop !== this.popKind()) {
      const anchor = pop && this.popAnchor(pop);
      if (!anchor) this.closePop();
      else if (pop === 'usage') this.usagePop(anchor, true);
      else if (pop === 'context') this.contextPop(anchor, false, true); // shown as the other side has it, nothing run
      else if (pop === 'models') this.modelPop(anchor);
      else if (pop === 'colors') { if (S && !S.sample) this.colorMenu(S, this.input); }
      else if (pop === 'perms') this.permissionPop(anchor);
      else if (pop === 'plus-menu') this.plusMenu(anchor, this.el.classList.contains('is-empty') ? this.homeInput : this.input);
    }
    // A dialog: Settings, Plugins or the keys; its section; Settings again when what they show changed.
    const d = ui.dialog && typeof ui.dialog === 'object' && ['settings', 'plugins', 'keys'].includes(ui.dialog.kind) ? ui.dialog : null;
    const section = Number.isInteger(d?.section) ? d.section : 0;
    if (this.dialog && (!d || d.kind !== this.dialog.kind || (d.kind === 'settings' && this.dialog.sig !== this.settingsSig()))) this.dialog.close();
    if (d && !this.dialog && !this.dialogOpening) {
      this.dialogOpening = true;
      const open = d.kind === 'settings' ? (this.setSection = section, this.openSettings()) : d.kind === 'plugins' ? this.openPlugins(section) : this.showKeys();
      Promise.resolve(open).catch(() => {}).finally(() => { this.dialogOpening = false; });
    } else if (d && this.dialog && this.dialog.section() !== section) this.dialog.show(section);
    // Where the conversation is scrolled to: the same share of it (1: at the end, following it).
    if (S && typeof ui.scroll === 'number') {
      const sc = this.scroller, room = sc.scrollHeight - sc.clientHeight;
      this.stick = ui.scroll >= 1;
      this.pinned = null;
      const top = this.stick ? room : Math.round(Math.max(0, Math.min(1, ui.scroll)) * room);
      if (room > 0 && Math.abs(sc.scrollTop - top) > 2) sc.scrollTop = top;
    }
  }

  // Seldom-changing state from the PC in control (lookState): her settings and picture, and the
  // list's marks, shown here in memory only (saveSettings and the others don't save while controlled).
  followLook(look) {
    if (!look || typeof look !== 'object') return;
    this.following = true;
    if (look.settings && typeof look.settings === 'object') {
      const was = this.settings.account;
      const next = { ...this.settings };
      for (const [k, val] of Object.entries(look.settings)) if (Object.hasOwn(next, k) && typeof val === typeof next[k]) next[k] = val;
      next.account = next.account === 'claudee' ? 'claudee' : '';
      this.settings = next;
      if (next.account !== was) { this.list = []; this.loadDefaults().then(() => { this.refreshList(); this.refreshUsage(); this.renderStatus(); }); }
    }
    if (typeof look.picture === 'string' && (look.picture === '' || /^data:image\/(png|jpeg|webp);base64,/.test(look.picture))) this.picture = look.picture;
    if (Array.isArray(look.pins)) this.pins = look.pins.filter((x) => typeof x === 'string');
    if (Array.isArray(look.archived)) this.archived = new Set(look.archived.filter((x) => typeof x === 'string'));
    if (look.seen && typeof look.seen === 'object') this.seen = Object.fromEntries(Object.entries(look.seen).filter(([, t]) => typeof t === 'number'));
    if (typeof look.seenSince === 'number') this.seenSince = look.seenSince;
    // Its own /usage readings, read from there: the newest the host shows (readUsage).
    if (look.readings && typeof look.readings === 'object') {
      const ok = (r) => r && Number.isFinite(r.at) && r.fiveHour && r.weekly;
      const next = Object.fromEntries(Object.entries(look.readings).filter(([k, r]) => (k === '' || k === 'claudee') && ok(r)));
      if (JSON.stringify(next) !== JSON.stringify(this.followReadings || {})) { this.followReadings = next; this.refreshUsage(); this.redrawUsage?.(); }
    }
    this.renderSide();
    this.refreshHome();
    this.renderStatus();
    if (this.current && !this.current.sample) this.redraw(this.current); // the transcript view may have changed
  }

  // Control ended: the host's own again, as it saved them (settings, picture, list marks, drafts),
  // and nothing of the PC in control's left open.
  unfollow() {
    if (!this.following) return;
    this.following = false;
    if (this.dialog) this.dialog.close();
    this.closePop();
    this.hideTerminal();
    this.side.classList.remove('searching'); this.search.value = ''; this.query = '';
    for (const [ta, text] of this.ownDrafts || []) { ta.value = text; ta.grow?.(); }
    this.ownDrafts = null;
    this.followReadings = null;
    this.setSide(localStorage.getItem('cw.chat.side') !== 'hidden', false);
    this.loadOwnLists();
    this.loadSettings();
    this.choice = { mode: '', model: '', effort: '', permission: '', config: null };
  }

  // The list's marks as this Work saved them.
  loadOwnLists() {
    this.archived = new Set();
    try { for (const id of JSON.parse(localStorage.getItem('cw.chat.archived') || '[]')) this.archived.add(id); } catch {}
    this.pins = [];
    try { const p = JSON.parse(localStorage.getItem('cw.chat.pinned') || '[]'); if (Array.isArray(p)) this.pins = p.filter((x) => typeof x === 'string'); } catch {}
    this.seen = {};
    try { const s = JSON.parse(localStorage.getItem('cw.chat.seen') || '{}'); if (s && typeof s === 'object') this.seen = s; } catch {}
    this.seenSince = Number(localStorage.getItem('cw.chat.seenSince')) || this.seenSince;
  }

  // The read-only Chat of a controlled host: the conversation shown (and its side chat) read on, the
  // list now and then. No questions answered, no queue sent, no alerts.
  watch() {
    const now = Date.now();
    for (const S of [this.current, this.shownAside()]) {
      if (!S || S.sample || now - (S.lastPull || 0) < 800) continue;
      S.lastPull = now;
      this.pull(S).then((changed) => {
        const was = S.working;
        this.updateWorking(S);
        if (changed || was !== S.working) this.redraw(S);
      });
    }
    if (this.on && now - (this.listAt || 0) > 10e3) { this.listAt = now; this.refreshList(); }
  }

  // The other side's running conversations, each with its terminal as a mirror here (output: the
  // host's last output of its terminals, or its screen of one whose output was cut, [[ptyId, text]];
  // sizes: Map(ptyId -> [cols, rows]), what that was drawn at: terminal-history.cjs). Through Work
  // Remote the mirror then takes this window's size (refit). pruned: on the host, its conversations
  // whose terminal is gone (closed from afar) are let go.
  async adoptChats(list, output, pruned = false, sizes = null) {
    const T = this.app.terminal;
    const history = new Map(Array.isArray(output) ? output : []);
    const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const sized = {}; // ptyId -> [cols, rows]: the size given here to one started on the phone (phone-link.cjs launch)
    if (pruned) {
      for (const S of this.sessions.values()) if (S.term?.ptyId && T.owns(S.term) && !history.has(S.term.ptyId)) T.remove(S.term, false);
    }
    for (const c of Array.isArray(list) ? list : []) {
      if (!c || c.probe || !ID.test(String(c.id)) || !Number.isSafeInteger(c.ptyId) || (pruned && !history.has(c.ptyId))) continue; // a usage reading's own Claude Code isn't a conversation
      const known = this.sessions.get(c.id);
      if (known?.term && T.owns(known.term) && (known.term.ptyId === c.ptyId || !known.term.ptyId)) continue;
      if (known?.term && T.owns(known.term)) T.remove(known.term, false); // restarted on the other side: a new terminal
      const P = c.aside && ID.test(String(c.parent)) ? this.session(c.parent) : null;
      const S = P ? this.asideSession(P, c.id) : this.session(c.id);
      if (P && !P.asides?.includes(S)) (P.asides ||= []).push(S);
      S.account = c.account === 'claudee' ? 'claudee' : '';
      S.mode = typeof c.mode === 'string' ? c.mode : '';
      S.config = c.config && typeof c.config === 'object' ? c.config : null;
      if (typeof c.cwd === 'string') S.cwd = c.cwd;
      if (typeof c.permission === 'string') S.permission = c.permission;
      if (c.started) S.started = true;
      // When its Claude Code started, by the host's clock (its transcript's): runningTasks. Just launched: now.
      // The other side's times come on its clock (the host's: remoteChats); kept on this one's.
      S.startedAt = Number.isFinite(c.startedAt) && c.startedAt ? c.startedAt - this.skew : Date.now();
      if (Number.isFinite(c.since) && c.since) S.since = c.since - this.skew;
      if (ID.test(String(c.forkFrom))) S.forkFrom = c.forkFrom;
      if (typeof c.forkTitle === 'string') S.forkTitle = c.forkTitle;
      S.quietUntil = Date.now() + 5000; // its screen comes with its history: a question there isn't news (readPrompt)
      const tab = await T.add({ mirror: { ptyId: c.ptyId, title: typeof c.title === 'string' ? c.title : 'Claude', exited: !!c.exited, claudeSession: true },
        output: history.get(c.ptyId), size: sizes?.get(c.ptyId), refit: !!this.away && !this.controlled(), host: this.termPop.body, chatId: S.id, focus: false, launch: (size) => this.relaunch(S, size) });
      S.term = tab;
      // The mirror was fitted before it had its terminal's ID: Claude Code draws at this window's size
      // from now on (as a panel mirror does), so Chat reads its screen right. The PC in control only:
      // a controlled host doesn't resize.
      // One started on the phone (c.phone) also draws at this PC's size: the phone follows the PC's (pty:size).
      if ((this.away || (c.phone && !this.phone)) && tab.ptyId && !tab.exited && tab.term.cols > 1) {
        window.cw.pty.resize(tab.ptyId, tab.term.cols, tab.term.rows);
        sized[tab.ptyId] = [tab.term.cols, tab.term.rows];
      }
      // A side chat: under its conversation, minimized (its pill brings it back), and off the list.
      if (P) {
        if (!P.asides.includes(P.asideTab)) { P.asideTab = S; P.asideMin = true; }
        if (S.since && this.away) this.asideRecords.set(S.id, { id: S.id, parent: P.id, title: S.forkTitle, at: S.since });
        else if (S.since) this.rememberAside(S);
      }
    }
    this.renderSide();
    if (this.current) this.redraw(this.current);
    return sized;
  }

  // A mirrored conversation's Claude Code exited and she pressed Enter: it starts again, on the host
  // through Work Remote, picking the conversation up.
  async relaunch(S, size) {
    const { config } = S.config ? { config: S.config } : await this.modeFor(S.mode);
    const permission = this.resumePermission(S) || undefined;
    const fork = !S.started && S.forkFrom ? S.forkFrom : undefined;
    // At the effort it ran at (ranAt), not the profile's default of the moment.
    const effort = (S.started && (await this.effortOf(S))) || undefined;
    if (effort) this.keepEffort(S.id, effort, S.t?.meta.lines || 0);
    return window.cw.claudeManager.launch(config, size, { id: S.id, cwd: S.cwd || this.app.workspace || undefined, permissionMode: permission, effort,
      account: S.account || undefined, resume: !!S.started, forkFrom: fork, chat: this.launchInfo(S) });
  }

  // Through Work Remote, what the host's Chat needs to take a conversation in the moment it starts
  // (remote-workspace.cjs: adoptChat): main reads only the launch's own fields.
  launchInfo(S) {
    if (!this.away && !this.phone) return undefined; // through Work Remote, or from the phone (phone-link.cjs)
    return { title: S.aside ? 'Side chat' : 'Claude', aside: !!S.aside, probe: !!S.probe, parent: S.parent || null, mode: S.mode || '', since: S.since ? S.since + this.skew : 0, forkTitle: S.forkTitle || null };
  }

  // On the PC in control, as a session starts: this PC's own conversations step aside (their
  // terminals too, whose IDs could be the host's), and the host's take their place.
  async enterRemote(list, output, sizes = null) {
    const T = this.app.terminal;
    this.hideTerminal();
    if (!this.away) {
      this.away = { sessions: this.sessions, current: this.current, list: this.list, usage: this.usage, defaults: this.defaults,
        diskCommands: this.diskCommands, pluginCache: this.pluginCache, modes: this.modes, awake: this.awake, tabs: T.background.splice(0) };
      for (const t of this.away.tabs) t.el.remove();
    } else for (const t of [...T.background]) T.remove(t, false); // a fresh snapshot (reconnected): the last session's go
    this.sessions = new Map();
    this.current = null;
    this.list = [];
    this.usage = null;
    this.diskCommands = null;
    this.pluginCache = null;
    this.modes = null;
    this.awake = false;
    this.newConversation();
    await this.adoptChats(list, output, false, sizes);
    await this.reload();
  }

  // At the session's end: this PC's own conversations come back; the host keeps those it ran.
  async leaveRemote() {
    const A = this.away;
    if (!A) return;
    const T = this.app.terminal;
    this.hideTerminal();
    for (const t of [...T.background]) T.remove(t, false);
    this.away = null;
    Object.assign(this, { sessions: A.sessions, list: A.list, usage: A.usage, defaults: A.defaults, diskCommands: A.diskCommands,
      pluginCache: A.pluginCache, modes: A.modes, awake: A.awake });
    for (const t of A.tabs) { T.background.push(t); this.termPop.body.append(t.el); }
    // Nor did their exits: one that ended meanwhile is ended here too (Enter starts it again).
    const ids = A.tabs.filter((t) => t.ptyId && !t.exited).map((t) => t.ptyId);
    const alive = new Set(ids.length ? await window.cw.pty.alive(ids).catch(() => ids) : []);
    for (const t of A.tabs) {
      if (!t.ptyId || t.exited || alive.has(t.ptyId)) continue;
      t.exited = true;
      t.clearSpelling?.();
      t.term.write('\r\n\x1b[90m[process exited — press Enter to restart]\x1b[0m\r\n');
      this.onTerminalGone(t);
    }
    // Their output didn't come here during the session: a resize has Claude Code draw its screen again.
    for (const t of A.tabs) {
      if (!t.ptyId || t.exited) continue;
      const { cols, rows } = t.term;
      window.cw.pty.resize(t.ptyId, Math.max(2, cols - 1), rows);
      setTimeout(() => { if (t.ptyId) window.cw.pty.resize(t.ptyId, t.term.cols, t.term.rows); }, 150);
    }
    if (A.current && this.sessions.has(A.current.id)) this.openSession(A.current.id);
    else this.newConversation();
    await this.reload();
  }

  // The defaults, list, usage and commands again, from wherever Claude Code now is.
  async reload() {
    // General settings from the .dreaming over the folder now in view (through Work Remote, the host's).
    await Promise.all([this.loadDefaults(), this.loadProfile()]);
    this.refreshList();
    this.refreshUsage();
    this.loadCommands();
    this.renderStatus();
    this.refreshHome();
  }

  // ---------- the sample (preview only) ----------
  async loadSample() {
    if (!import.meta.env.DEV) return;
    const { default: text } = await import('../../test/fixtures/chat-sample.jsonl?raw');
    const t = parseTranscript(text);
    // The sample's times, moved so its last reply was six minutes ago.
    const last = Math.max(...t.entries.map((e) => Date.parse(e.ts) || 0));
    const shift = Date.now() - 6 * 60e3 - last;
    for (const e of t.entries) if (e.ts) e.ts = new Date(Date.parse(e.ts) + shift).toISOString();
    this.sample = { id: 'sample', t, sample: true, outbox: [], open: new Set(), shut: new Set(), pending: {}, started: true, loaded: true };
    this.keepView();
    this.current = this.sample;
    this.showDraft(null);
    this.el.classList.remove('is-empty');
    this.stick = true;
    this.render();
    this.renderSide();
    this.renderAside();
  }

  // ---------- the conversation on screen ----------
  render() {
    const S = this.current;
    if (!S) return;
    // Still being read for the first time (openSession): Loading… stays. The phone's first sync redrew it
    // with nothing read yet, and a long conversation was a blank page (her report, 2026-12-20). A question
    // of Claude's or a message she just sent shows all the same.
    if (S.opening && !S.prompt && !S.outbox.length) { this.updateTitle(); this.renderStatus(); return; }
    if (this.pinned && this.pinned !== S) this.pinned = null;
    // Another conversation on screen: placed at once, not glided to (toBottom, glide), nothing fading.
    this.fxFresh = this.drawn !== S;
    if (this.drawn !== S) { this.drawn = S; this.snapUntil = Date.now() + 400; this.glideTo = null; }
    const t = S.t;
    this.updateTitle();
    const parts = [S.sample ? 'Sample conversation, for the preview' : null, t.meta.cwd, t.meta.version && `Claude Code ${t.meta.version}`].filter(Boolean);
    // One line: the way to the folder gives way (an ellipsis, the whole path on hover); its own name and the version stay.
    this.origin.replaceChildren(...parts.flatMap((p, i) => [i ? h('span.sep', { text: '·' }) : null,
      p === t.meta.cwd ? h('span.chat-origin-dir', { title: p }, ...p.split(/(?=[\\/][^\\/]+[\\/]?$)/).map((x) => h('span', { text: x }))) : h('span', { text: p })]).filter(Boolean));
    const list = blocks(t.entries, { done: !S.working && !S.delivering });
    // The last reply shows its row (copy, fork, read aloud, time) without hovering only while it's the
    // answer to her last message: a message of hers after it closes that, whatever Chat thinks of the turn.
    // Not following the end or a pinned turn: the redraw leaves the view exactly where it was.
    const keepTop = !this.stick && !this.pinned && !this.glideTo ? this.scroller.scrollTop : null;
    let lastAgent = list.findLastIndex((b) => b.type === 'agent');
    if (list.slice(lastAgent + 1).some((b) => b.type === 'user')) lastAgent = -1;
    // A reply's Fork from here forks before her next message (or the whole conversation after the last).
    // A block drawn before with the same signature is kept as it is (its element, what's open in it);
    // only new and changed ones are built. Kept ones stay in the page, so a fade under way goes on.
    const cache = (S.drawnBlocks ||= new Map()), nextCache = new Map();
    const running = new Set(this.runningTasks(S).map((x) => x.tool));
    const items = list.map((b, i) => {
      const fx = this.blockFx(S, b, i);
      const next = b.type === 'agent' && b.end ? list.slice(i + 1).find(isPrompt) : null;
      const sig = this.blockSig(S, b, i === lastAgent, next, running);
      const had = sig && cache.get(fx.key);
      const el = had && had.sig === sig ? had.el : this.block(b, i === lastAgent, S, next);
      if (sig) nextCache.set(fx.key, { sig, el });
      return { el, ...fx, kept: el === had?.el };
    });
    S.drawnBlocks = nextCache;
    this.fadeOut(S, 'turns', this.turns, new Set(items.map((x) => x.key)));
    placeChildren(this.turns, items.map((x) => x.el));
    this.fadeIn(S, 'turns', items);
    this.refreshTimes(this.turns);
    this.renderTail(S);
    this.renderChapters();
    this.fxFresh = false;
    this.renderStatus();
    this.renderQueue();
    this.input.placeholder = S.sample ? 'Type / for commands' : S.working || S.delivering ? 'Queue a message: it goes when Claude is done'
      : this.isLive(S) ? 'Type / for commands' : 'Reply to pick this conversation up again';
    this.updateSend(this.input);
    if (this.asideFor !== S) this.renderAside(); // another conversation: its own side chats
    // Placed now, before this frame is painted: a redraw from the transcript's tick comes after the
    // frame's callbacks, and one painted frame at the old position flashed the reply's row at the top.
    this.input.grow(); // fitted now it shows (a zoom or resize while it was hidden left it as it was)
    this.placePin();
    if (this.stick) this.toBottom();
    else if (keepTop != null && Math.abs(this.scroller.scrollTop - keepTop) > 1) this.scroller.scrollTop = keepTop;
    requestAnimationFrame(() => { this.placePin(); if (this.stick) this.toBottom(); });
  }

  // What a block's drawing depends on, as one string: its content (long texts by length and ends),
  // whether it's the last reply and where its Fork goes, which of its calls still run, what's open in
  // it, the view, and long outputs shown whole. Null: not kept (built every time).
  blockSig(S, b, last, next, running) {
    let body;
    try {
      body = JSON.stringify(b, (k, v) => (typeof v === 'string' && v.length > 4000 ? `${v.length}:${v.slice(0, 600)}…${v.slice(-600)}` : v));
    } catch { return null; }
    const ids = b.type === 'tools' ? b.tools.map((t) => t.id) : [];
    const keys = b.type === 'tools' ? ['g:' + ids[0], ...ids.map((id) => 't:' + id)] : b.type === 'thinking' ? [`th:${b.ts}:${b.text.length}`] : b.type === 'peer' ? [`pe:${b.ts}:${b.text.length}`] : [];
    return [b.type, last ? 'L' : '', next?.uuid || '', this.settings.view, S.sample ? 's' : '',
      ids.map((id) => (running.has(id) ? 'r' : '') + (this.fullOut?.has(id) ? 'f' : '')).join(','),
      keys.map((k) => (this.isOpen(S, k) ? 'o' : '')).join(','), body].join('|');
  }

  // Times under messages ("5 min ago") kept up to date in blocks drawn before.
  refreshTimes(box) {
    const now = Date.now();
    for (const el of box.querySelectorAll('.chat-time[data-ts]')) {
      const text = ago(el.dataset.ts, now + this.skew);
      if (el.textContent !== text) el.textContent = text;
    }
  }

  // ---------- messages fading in and out ----------
  // A box's children are rebuilt on each redraw, so each carries a key (data-fx) and what was shown
  // is remembered per conversation (S.fx[name]: key -> how many parts: a reply's paragraphs, a
  // group's tools). New keys fade in, and so do new parts of one already shown; nothing fades the
  // first time a conversation is drawn, or when it's drawn again after another. Keys that went
  // fade out where they stood (fadeOut, before the box is rebuilt).
  fadeOut(S, name, box, keys, keep = () => false) {
    if (!S?.fx?.[name] || this.fxFresh) return;
    for (const old of box.children) {
      const k = old.dataset.fx;
      if (k && !keys.has(k) && !keep(k)) this.ghost(box, old);
    }
  }

  fadeIn(S, name, items) {
    const fx = (S.fx ||= {});
    const seen = this.fxFresh ? null : fx[name];
    // When each fade started: a redraw during one rebuilds the element, which goes on from there.
    const started = (fx.at ||= new Map()), now = performance.now();
    for (const [sig, at] of started) if (now - at > 1000) started.delete(sig);
    const running = (sig) => started.has(sig) && now - started.get(sig) < FADE_MS;
    const fade = (node, sig) => {
      if (!started.has(sig)) started.set(sig, now);
      const gone = now - started.get(sig);
      if (gone >= FADE_MS) return;
      node.classList.add('chat-in');
      if (gone > 0) node.style.animationDelay = `-${Math.round(gone)}ms`;
      // Done, it's an ordinary element again: kept across redraws, a move must not fade it again.
      setTimeout(() => { node.classList.remove('chat-in'); node.style.animationDelay = ''; }, FADE_MS - gone + 60);
    };
    const next = new Map();
    for (const { el, key, parts = 1, quiet, kept } of items) {
      el.dataset.fx = key;
      next.set(key, parts);
      if (!seen || quiet || kept) continue; // kept: still in the page, its fade (if any) going on
      const was = seen.get(key);
      if (was == null || running(key)) { fade(el, key); continue; }
      const pieces = parts > 1 || was > 1 ? el.querySelectorAll(':scope > .chat-md, :scope > .chat-tools-box > .chat-tool') : [];
      pieces.forEach((p, i) => { if (i >= was || running(`${key}#${i}`)) fade(p, `${key}#${i}`); });
    }
    fx[name] = next;
  }

  // A block's key, its parts, and whether it comes in without fading: her message sent from Chat
  // this turn, which already faded in as "Sending…" (renderTail) and only moves into the transcript.
  blockFx(S, b, i) {
    if (b.type === 'user') return { key: 'u:' + (b.uuid || i), quiet: !!S.turnAt && this.localTime(b.ts) >= S.turnAt - 2000 };
    return { key: `${i}:${b.type}`, parts: b.type === 'agent' ? b.texts.length : b.type === 'tools' ? b.tools.length : 1 };
  }

  // A copy of what went, in its place over the conversation, fading out; the space it left closes at once.
  ghost(box, el) {
    const host = box.parentElement;
    if (!host || !el.isConnected) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const r = el.getBoundingClientRect(), at = host.getBoundingClientRect();
    if (!r.height) return;
    const g = el.cloneNode(true);
    g.removeAttribute('data-fx');
    g.classList.remove('chat-in');
    g.classList.add('chat-ghost');
    g.setAttribute('aria-hidden', 'true');
    Object.assign(g.style, { top: `${r.top - at.top}px`, left: `${r.left - at.left}px`, width: `${r.width}px` });
    host.append(g);
    const done = () => g.remove();
    g.addEventListener('animationend', done, { once: true });
    setTimeout(done, 400);
  }

  // After the turns: her messages on their way, Claude Code's question, Working… (in the
  // conversation, or in the side chat shown).
  tailEl(S) { return !S ? null : S === this.current ? this.tail : S === this.shownAside() ? this.aside.tail : null; }

  renderTail(S) {
    const el = this.tailEl(S);
    if (!el) return;
    // A new reply under way: the last one's actions (copy, fork, read aloud, time) only on hover.
    if (S === this.current) this.el.classList.toggle('replying', !!(S.working || S.delivering || S.outbox?.length));
    const out = [];
    const add = (key, el) => out.push({ key, el });
    for (const o of S.outbox) {
      const parts = (o.images || []).filter((i) => i.src).map((i) => ({ kind: 'image', src: i.src }));
      if (o.text) parts.push({ kind: o.text.startsWith('/') ? 'command' : 'user', text: o.text });
      add('o:' + o.at, this.userBlock({ ts: new Date(o.at).toISOString(), parts }, true));
    }
    if (S.prompt) add('prompt', this.promptCard(S));
    else if (S.alert === 'permission') {
      add('perm', h('div.chat-ask', null, icon('terminal', 15, 1.8), h('span', { text: 'Claude is asking for permission. Answer it on Claude Code’s screen.' }),
        h('button.chat-ask-btn', { type: 'button', text: 'Show terminal', onclick: () => this.showTerminal(S) })));
    } else if (S.working && !this.commandQuiet(S)) {
      const todos = S.t ? todoList(S.t.entries) : null;
      if (todos) add('todo', this.todoCard(todos));
      this.verb(S);
      const line = h('div.chat-working', null, h('span.chat-glyph', { 'aria-hidden': 'true' }), h('span.chat-verb'), h('span.chat-timer', { text: this.elapsed(S) }), h('span.chat-hint', { text: 'Esc to interrupt' }));
      line.session = S;
      add('work', line);
      this.spinWorking();
    }
    if (S.rewinding && !S.working) add('rewinding', h('div.chat-note', { text: 'Rewinding…' }));
    if (S.notes) S.notes.forEach((n, i) => add(`n:${i}:${n?.text ?? n}`, n?.error ? this.block({ type: 'error', text: n.text }) : h('div.chat-note', { text: n })));
    // What goes without fading: Working… (the reply takes its place), and her message on its way,
    // which moves into the transcript, unless it was taken back or not sent (S.fxDrop).
    this.fadeOut(S, 'tail', el, new Set(out.map((x) => x.key)), (k) => k === 'work' || (k.startsWith('o:') && !S.fxDrop?.has(k)));
    S.fxDrop?.clear();
    el.replaceChildren(...out.map((x) => x.el));
    this.fadeIn(S, 'tail', out);
  }

  // A slash command just sent (S.cmd, from command() and post()): no "Working…" for its first moment.
  // Most finish at once without Claude (/color, /model…): their result ends the turn (settle) and the
  // line never shows. It shows once Claude starts (a reply, thinking, a tool) or the moment is over (/compact).
  commandQuiet(S) {
    const c = S.cmd;
    if (!c) return false;
    if (S.t.entries.slice(c.mark).some((e) => ['agent', 'thinking', 'tool'].includes(e.kind))) { S.cmd = null; return false; }
    const left = c.at + 1500 - Date.now();
    if (left <= 0) return false;
    clearTimeout(c.timer);
    c.timer = setTimeout(() => this.redraw(S), left + 20);
    return true;
  }

  // How long Claude has worked on this turn: "12s", "3m 05s".
  elapsed(S) {
    const s = S.turnAt ? Math.floor((Date.now() - S.turnAt) / 1000) : 0;
    return s < 1 ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  }

  // Claude Code's working line, read off its screen at each tick (spinnerLine): its word ("Pondering…",
  // "Working…" until there is one), the color its glyph has now (orange; toward red when stalled, toward
  // amber while thinking: Claude Code works those out, Chat takes them as drawn), bold, and its mode
  // for the shimmer: tool-use (a tool still running), responding (its token count moving), requesting.
  verb(S) {
    const sp = (S.spin ||= { word: '', tokens: '', color: null, bold: false, mode: 'requesting' });
    const line = S.term && this.isLive(S) ? spinnerLine(screenLines(S.term)) : null;
    if (line) {
      sp.mode = line.tokens && line.tokens !== sp.tokens ? 'responding' : 'requesting';
      sp.word = line.word; sp.tokens = line.tokens;
      try {
        const b = S.term.term.buffer.active, row = b.getLine(b.viewportY + line.row), text = row.translateToString(true);
        const cell = row.getCell(text.search(/\S/));
        sp.color = cell?.isFgRGB() ? cell.getFgColor() : null; sp.bold = !!cell?.isBold();
      } catch { sp.color = null; }
    }
    const E = S.t.entries;
    let from = E.length;
    while (from > 0 && !['user', 'command', 'paste'].includes(E[from - 1].kind)) from--; // this turn
    if (E.slice(from).some((e) => e.kind === 'tool' && !e.result)) sp.mode = 'tool-use';
    // Retrying a failed request (transcript api_error), until anything newer comes: what Claude Code says.
    const r = S.t.meta.retry;
    sp.retry = r && S.turnAt && this.localTime(r.ts) >= S.turnAt - 1000 && !(E.at(-1)?.ts > r.ts) ? r.text : null;
    return sp.retry || sp.word || 'Working…';
  }

  updateTimer(S) {
    const el = this.tailEl(S)?.querySelector('.chat-timer');
    if (el) el.textContent = this.elapsed(S);
    this.verb(S);
  }

  // The working line's motion, as Claude Code 2.1.336 draws its spinner, in Chat's type. Every 50 ms:
  //   glyph: · ✢ * ✶ ✻ ✽ (its Windows set), out and back on a 2 s cosine, in the glyph's color.
  //   word: in Claude orange with a 3-letter shimmer sweeping it, right to left a letter per 200 ms
  //     (left to right a letter per 50 ms while requesting); with a tool running the whole word
  //     pulses orange to shimmer on a 2 s sine; stalled or thinking, the whole word takes the glyph's color.
  spinWorking() {
    if (this.spinTimer) return;
    const FRAMES = ['·', '✢', '*', '✶', '✻', '✽'];
    const ORANGE = 0xd77757, step = (x) => Math.round(x * 8) / 8;
    const rgb = (n) => `rgb(${n >> 16 & 255},${n >> 8 & 255},${n & 255})`;
    this.spinTimer = setInterval(() => {
      const lines = [...this.el.querySelectorAll('.chat-working')];
      if (!lines.length) { clearInterval(this.spinTimer); this.spinTimer = null; return; }
      for (const el of lines) {
        const S = el.session, sp = S?.spin;
        if (!sp) continue;
        const t = Date.now() - (S.turnAt || Date.now());
        const glyph = el.querySelector('.chat-glyph'), verb = el.querySelector('.chat-verb');
        const own = sp.color != null && sp.color !== ORANGE ? rgb(sp.color) : null; // stalled or thinking
        glyph.classList.toggle('bold', sp.bold);
        // Windows' animations off: Claude Code's reduced motion. A still ●, from half dark to its
        // color and back on a 2 s cosine; the word without its shimmer.
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
          const d = 1 - (1 - Math.cos(2 * Math.PI * t / 2000)) / 2;
          glyph.textContent = '●';
          glyph.style.color = `color-mix(in srgb, ${own || 'var(--c-claude)'} ${50 + 50 * step(d)}%, black)`;
          verb.style.color = sp.retry ? 'var(--c-warn)' : own || '';
          verb.textContent = sp.retry || sp.word || 'Working…';
          continue;
        }
        glyph.textContent = FRAMES[Math.round(((1 - Math.cos(2 * Math.PI * t / 2000)) / 2) * (FRAMES.length - 1))];
        glyph.style.color = own || '';
        const chars = Array.from(sp.word || 'Working…');
        verb.style.color = '';
        if (sp.retry) { verb.style.color = 'var(--c-warn)'; verb.textContent = sp.retry; continue; }
        if (own) { verb.style.color = own; verb.textContent = chars.join(''); continue; }
        if (sp.mode === 'tool-use') {
          verb.style.color = `color-mix(in srgb, var(--c-claude-shimmer) ${step((Math.sin(t / 1000 * Math.PI) + 1) / 2) * 100}%, var(--c-claude))`;
          verb.textContent = chars.join(''); continue;
        }
        const W = chars.length, Q = W + 20;
        const at = sp.mode === 'requesting' ? Math.floor(t / 50) % Q - 10 : W + 10 - Math.floor(t / 200) % Q;
        const a = Math.max(0, at - 1), z = Math.max(0, at + 2);
        verb.replaceChildren(chars.slice(0, a).join(''), h('span.shine', { text: chars.slice(a, z).join('') }), chars.slice(z).join(''));
      }
    }, 50);
  }

  // Claude's to-do list while it works: done ✓, the current one turning, the rest waiting.
  todoCard(todos) {
    return h('div.chat-todos', { role: 'list', 'aria-label': 'To-do list' }, todos.map((t) => h('div.chat-todo.' + (t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'now' : 'next'), { role: 'listitem' },
      t.status === 'completed' ? icon('check', 14, 2.2) : t.status === 'in_progress' ? icon('loader-circle', 14, 2.2) : h('span.chat-todo-dot'),
      h('span', { text: t.text }))));
  }

  // ---------- Claude Code's questions, answered here ----------
  // The question as a card: what it's about, the question, one button per option. The buttons wake
  // a moment after it shows, so a click meant for something else can't answer it.
  promptCard(S) {
    const p = S.prompt;
    const wait = Math.max(0, 600 - (Date.now() - S.promptAt));
    // The same question, though each read of the screen gives a new object (readPrompt).
    if (wait) setTimeout(() => { if (S.prompt?.key === p.key) this.renderTail(S); }, wait + 30);
    const off = !!wait || !!S.answering;
    const card = h('div.chat-prompt', { role: 'group', 'aria-label': 'Claude Code is asking' },
      h('div.chat-prompt-head', null, h('span.chat-prompt-pill', { text: 'Needs your input' }),
        p.header ? h('span.chat-prompt-tool', { text: p.header }) : p.tool ? h('span.chat-prompt-tool', { text: p.tool }) : null));
    if (p.body.length) card.append(this.promptBody(p));
    card.append(h('div.chat-prompt-q', { text: p.question }));
    const list = h('div.chat-prompt-opts');
    const many = !!p.next; // several answers: each box checks or unchecks, Next goes on
    for (const o of p.options) {
      const own = o.own || /^Type something\.?$/i.test(o.label); // AskUserQuestion's "Other": her own answer
      const boxed = 'checked' in o;
      const typed = own && boxed && !/^Type something$/i.test(o.label); // her own answer, typed already
      const b = h('button.chat-prompt-opt' + (o.on ? '.on' : '') + (o.checked ? '.checked' : ''), { type: 'button', disabled: off,
        ...(boxed ? { role: 'checkbox', 'aria-checked': String(!!o.checked) } : {}) },
        boxed ? h('span.chat-prompt-box', null, o.checked ? icon('check', 13, 2.4) : null) : h('span.chat-prompt-n', { text: String(o.n) }),
        h('span.chat-prompt-label', null, h('span', { text: own && !typed ? 'Something else…' : o.label }), o.detail ? h('span.chat-prompt-detail', { text: o.detail }) : null));
      b.addEventListener('click', () => (own ? this.ownAnswer(S, o, b, many) : boxed ? this.toggle(S, o.n) : this.answer(S, o.n)));
      list.append(b);
    }
    card.append(list, h('div.chat-prompt-foot', null,
      /Esc to cancel/i.test(p.hint) ? h('button.chat-ask-btn', { type: 'button', text: 'Cancel', title: 'Esc', disabled: off, onclick: () => this.cancelPrompt(S) }) : null,
      this.askIndex(S, p) > 0 ? h('button.chat-ask-btn', { type: 'button', text: 'Back', title: 'The question before (←)', disabled: off, onclick: () => this.goBack(S) }) : null,
      h('span.grow'),
      h('button.chat-pop-link', { type: 'button', text: 'Show terminal', onclick: () => this.showTerminal(S) }),
      many ? h('button.chat-ask-btn.chat-prompt-next', { type: 'button', text: p.next.label, disabled: off, onclick: () => this.goOn(S) }) : null));
    return card;
  }

  // What a question is about. An edit's diff, as the terminal draws it ("148 -  old", "148 +  new",
  // kept lines with a space for the sign), is coloured as it is there.
  promptBody(p) {
    const edit = /^(Edit|Update|MultiEdit|Write|NotebookEdit)\(/.test(p.tool) || /^(Edit|Update|Create|Overwrite) file\b/.test(p.body[0] || '');
    if (!edit) return h('pre.chat-prompt-body', { text: p.body.join('\n') });
    return h('pre.chat-prompt-body.chat-diff', null, p.body.map((l) => {
      const m = /^(\s*\d+ )([-+])(.*)$/.exec(l);
      return h('div' + (m ? (m[2] === '-' ? '.del' : '.ins') : ''), { text: l || ' ' });
    }));
  }

  // "Type something": a field in place of the button; Enter answers with it. In a question of several
  // answers it is typed into its box (Claude Code checks it) and the question stays, for Next.
  ownAnswer(S, o, b, many = false) {
    const typed = many && !/^Type something$/i.test(o.label) ? o.label : '';
    const field = h('input.chat-prompt-own', { type: 'text', placeholder: 'Your answer', 'aria-label': 'Your answer', value: typed });
    const go = () => { const v = field.value.trim(); if (v) (many ? this.typeOwn(S, o, v) : this.answer(S, o.n, v)); };
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } else if (e.key === 'Escape') { e.stopPropagation(); this.renderTail(S); } });
    b.replaceWith(h('div.chat-prompt-ownrow', null, field, h('button.chat-ask-btn', { type: 'button', text: many ? 'Add' : 'Answer', onclick: go })));
    field.focus();
  }

  // Moves Claude Code's ❯ to a place in its list, an option's number or the Next row's (p.next.pos),
  // checking each step on its screen. Returns the screen's question with ❯ there.
  async moveTo(S, pos, key) {
    const read = () => questionOn(S.term);
    const at = (q) => (q.next?.on ? q.next.pos : q.options.find((o) => o.on)?.n ?? 0);
    let p = read();
    if (!p || p.key !== key) throw new Error('Claude Code’s question changed. Look again.');
    for (let i = 0; i < 40 && at(p) !== pos; i++) {
      const from = at(p);
      this.ptyWrite(S.term.ptyId, from < pos ? '\x1b[B' : '\x1b[A');
      const next = await until(() => { const q = read(); return q && q.key === key && at(q) !== from ? q : null; }, 1200);
      if (!next) throw new Error('Couldn’t pick that answer in Claude Code. Answer it in its terminal.');
      p = next;
    }
    return p;
  }

  // Answering the question on Claude Code's screen, one step at a time: the card waits meanwhile.
  async drive(S, fn) {
    if (S.answering || !this.isLive(S) || this.paused()) return;
    const key = S.prompt?.key;
    S.answering = true;
    this.renderTail(S);
    try { await fn(key); } catch (e) { this.report(e); } finally {
      S.answering = false;
      this.redraw(S);
      this.renderSide();
    }
  }

  // Moves ❯ to the option, types her own answer if there is one, and presses Enter.
  answer(S, n, text = '') {
    return this.drive(S, async (key) => {
      await this.moveTo(S, n, key);
      if (text) { S.term.term.paste(text); await sleep(250); }
      this.ptyWrite(S.term.ptyId, '\r');
      S.prompt = null; S.alert = null;
      S.sentAt = Date.now(); S.working = true; // Claude goes on
    });
  }

  // A box of a question of several answers: Enter checks or unchecks it, and the question stays.
  toggle(S, n) {
    return this.drive(S, async (key) => {
      const was = !!(await this.moveTo(S, n, key)).options.find((o) => o.n === n)?.checked;
      this.ptyWrite(S.term.ptyId, '\r');
      const now = await until(() => { const q = questionOn(S.term); return q && q.key === key && !!q.options.find((o) => o.n === n)?.checked !== was ? q : null; }, 1500);
      if (!now) throw new Error('Couldn’t check that answer in Claude Code. Answer it in its terminal.');
      S.prompt = now;
    });
  }

  // Her own answer in a question of several answers: typed into its box, in place of what was there.
  typeOwn(S, o, text) {
    return this.drive(S, async (key) => {
      const p = await this.moveTo(S, o.n, key);
      const had = p.options.find((x) => x.n === o.n)?.label || '';
      if (!/^Type something$/i.test(had)) { this.ptyWrite(S.term.ptyId, '\x7f'.repeat([...had].length)); await sleep(200); }
      S.term.term.paste(text);
      const now = await until(() => { const q = questionOn(S.term); return q && q.key === key && q.options.find((x) => x.n === o.n)?.label === text ? q : null; }, 1500);
      if (!now) throw new Error('Couldn’t type that answer in Claude Code. Answer it in its terminal.');
      S.prompt = now;
    });
  }

  // Next: on to the following question, or the review of the answers. Claude doesn't go on yet.
  goOn(S) {
    return this.drive(S, async (key) => {
      await this.moveTo(S, S.prompt.next.pos, key);
      this.ptyWrite(S.term.ptyId, '\r');
      S.prompt = null; // the next question comes as a new card (readPrompt)
    });
  }

  // Which of Claude's questions a card is, when it asked several at once (its tabs end in "✔ Submit"):
  // 0 the first, more for later ones and the review of the answers; -1 not one of several. Claude
  // Code writes the call to the transcript only once it's answered, so this is from the screen: it
  // always starts on the first question, so the order they first show in is theirs (per set of tabs).
  askIndex(S, p) {
    if (!/✔\s*Submit\s*$/.test(p.header || '')) return -1;
    const tabs = p.header.replace(/[☐☒✔]/g, '').replace(/\s+/g, ' ').trim();
    if (S.askSeen?.tabs !== tabs) S.askSeen = { tabs, order: [] };
    const order = S.askSeen.order;
    if (p.question === 'Review your answers') return Math.max(1, order.length);
    if (!order.includes(p.question)) order.push(p.question);
    return order.indexOf(p.question);
  }

  // Back: the question before, with what she chose there (Claude Code's ← between its questions).
  // ❯ goes to the first option first, so a typed answer's field doesn't take the arrow.
  goBack(S) {
    return this.drive(S, async (key) => {
      await this.moveTo(S, 1, key);
      this.ptyWrite(S.term.ptyId, '\x1b[D');
      S.prompt = null; // the question before comes as a new card (readPrompt)
    });
  }

  // Cancel (Esc): Claude Code's answer for "no" (a step declined, a question not answered).
  cancelPrompt(S) {
    if (!this.isLive(S)) return;
    S.escAt = Date.now(); // the Esc that stops it too (interrupt)
    this.ptyWrite(S.term.ptyId, '\x1b');
    S.prompt = null; S.alert = null; S.sentAt = 0; // Claude Code stops the turn
    this.redraw(S);
    this.renderSide();
  }

  block(b, last, S, next = null) {
    if (b.type === 'user') return this.userBlock(b, false, S);
    if (b.type === 'agent') return this.agentBlock(b, last, S, next);
    if (b.type === 'tools') return this.toolsBlock(b.tools, S);
    if (b.type === 'thinking') {
      const key = `th:${b.ts}:${b.text.length}`;
      return h('details.chat-think', { 'data-key': key, open: this.isOpen(S, key) },
        h('summary.chat-fold', null, h('span', { text: 'Thought' }), icon('chevron-right', 14, 1.8)),
        h('div.chat-think-text', { text: b.text }));
    }
    // Another agent's message to Claude (a subagent's report, another session's): folded, not hers.
    if (b.type === 'peer') {
      const key = `pe:${b.ts}:${b.text.length}`;
      const el = h('details.chat-think.chat-peer', { 'data-key': key, open: this.isOpen(S, key) },
        h('summary.chat-fold', null, h('span', { text: b.label || 'Message from an agent' }), icon('chevron-right', 14, 1.8)),
        this.codeCopies(h('div.chat-md.chat-peer-text', { html: replyHtml(b.text) })));
      this.checkPaths(el, S);
      return el;
    }
    // Claude Code's error in place of a reply (a hit limit, a lost connection): said, not dropped.
    if (b.type === 'error') return h('div.chat-error', { role: 'status' }, icon('warn', 15, 2), h('span', { text: b.text }));
    return h('div.chat-note', { text: b.text });
  }

  // Her message; under it, as the app's: the time, Fork from here, Rewind to here, Copy.
  userBlock(b, sending = false, S = null) {
    const images = b.parts.filter((p) => p.kind === 'image');
    const parts = b.parts.filter((p) => p.kind !== 'image');
    const wrap = h('div.chat-user' + (sending ? '.sending' : ''));
    if (images.length) wrap.append(h('div.chat-thumbs', null, images.map((p) => sizedImg(p.src, { alt: 'Attached image', onclick: () => this.viewImage(p.src) }, { width: 208, height: 148 }))));
    if (parts.length) wrap.append(h('div.chat-bubble', null, parts.map((p) => this.userPart(p))));
    const copy = parts.map((p) => (p.kind === 'user' ? cleanText(p.text) : p.text)).join('\n\n');
    const turnable = !sending && S && b.uuid && isPrompt(b);
    wrap.append(h('div.chat-meta', null, h('span.chat-time', { text: sending ? 'Sending…' : ago(b.ts, Date.now() + this.skew), title: new Date(b.ts).toLocaleString(), ...(sending ? {} : { 'data-ts': b.ts }) }),
      turnable ? iconButton('split', 'Fork from here', () => this.forkAt(S, b), { cls: 'chat-fork-btn', size: 14 }) : null,
      turnable ? iconButton('rotate-ccw', 'Rewind to here', () => this.rewindAt(S, b), { size: 14 }) : null,
      this.copyButton(copy)));
    return wrap;
  }

  // ---------- rewind and fork, through Claude Code's own /rewind ----------
  // Rewind to here: the conversation (and, if she says, the code) goes back to before this message,
  // which comes back to the box.
  async rewindAt(S, b) {
    if (S.sample) return this.app.toast('The sample isn’t connected to Claude Code.');
    if (!this.defaults.connected) return this.app.toast('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.');
    if (S.working || S.delivering || S.rewinding) return this.app.toast('Claude is still working. Stop it (Esc) or wait, then rewind.');
    if (S.writers > 0) return this.app.toast('A moment: a command is still on its way to Claude Code.');
    const pick = await this.app.choose({ title: 'Rewind to here?',
      text: 'The conversation goes back to before this message, and the message comes back to the box so you can change it or send it again.',
      buttons: ['Cancel', 'Code and conversation', 'Conversation only'] }); // the last is Enter's: the safer one
    if (pick !== 1 && pick !== 2) return;
    S.rewinding = true;
    // The message is back in the box at once, to change while Claude Code rewinds (a send waits in
    // the queue until it's done); her edits stay, and it goes if the rewind fails.
    const early = S === this.current && !this.input.value.trim() && !this.input.attach.length ? backText(b) : null;
    if (early != null) this.refillFrom(this.input, b);
    this.redraw(S);
    let done = false;
    try {
      if (!this.isLive(S) && !(await this.resume(S))) return;
      const note = await this.driveRewind(S, b, pick === 1 ? 'both' : 'conversation', S.t.entries);
      this.cutAt(S, b, early == null);
      done = true;
      if (note) this.app.toast(note);
    } catch (e) { this.report(e); } finally {
      S.rewinding = false;
      if (!done && early != null && this.input.value === early) { this.input.value = ''; this.input.attach = this.input.attach.filter((a) => !a.back); this.renderChips(this.input); this.input.grow(); this.updateSend(this.input); }
      this.redraw(S);
    }
  }

  // Fork from here: a new conversation with everything before this message (Claude Code's
  // --fork-session, then /rewind in the copy); this one stays as it is.
  async forkAt(S, b, { refill = true } = {}) {
    if (S.sample) return this.app.toast('The sample isn’t connected to Claude Code.');
    if (!this.defaults.connected) return this.app.toast('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.');
    const F = this.session(crypto.randomUUID());
    F.forkFrom = S.id; F.mode = S.mode; F.config = S.config || null;
    F.account = S.account; // a fork is read from, and written to, its conversation's profile
    F.loaded = true; F.seeded = true; // Claude Code writes the copy at her first message; until then, these
    const i = S.t.entries.findIndex((e) => e.uuid === b.uuid);
    F.t.entries = S.t.entries.slice(0, i < 0 ? S.t.entries.length : i);
    F.t.meta = { ...S.t.meta, title: `${this.titleOf(S)} (fork)`, named: false };
    F.forkTitle = F.t.meta.title;
    F.hold = b.uuid;
    this.keepView();
    this.current = F;
    this.showDraft(F); // its own box (empty), not the one it was forked from
    this.el.classList.remove('is-empty');
    this.stick = true;
    this.render(); this.renderSide(); this.updateTitle();
    F.rewinding = true;
    try {
      await this.launch(F, { resume: false });
      await this.driveRewind(F, b, 'conversation', S.t.entries);
      this.cutAt(F, b, refill);
    } catch (e) { this.report(e); } finally { F.rewinding = false; }
  }

  // After a rewind: her message and what followed leave the screen, and the message goes to the box
  // (not for a fork from a reply: that one keeps the reply and starts empty).
  cutAt(S, b, refill = true) {
    S.hold = b.uuid;
    S.t.rewindTo(b.uuid);
    if (S !== this.current) return;
    this.render(); this.renderSide();
    if (refill) this.refillFrom(this.input, b);
    this.input.grow(); this.input.focus();
  }

  // Her message back in the box after a rewind or a fork from it: its text, less Claude Code's
  // "[Image #n]" labels, and its pictures again as attachments (the transcript keeps them), so a
  // resend carries them (her 2026-12-04 rewind lost two screenshots).
  refillFrom(ta, b) {
    ta.value = backText(b);
    ta.attach = [...ta.attach.filter((a) => !a.back), ...(b.parts || []).filter((p) => p.kind === 'image' && p.src).map((p, i) =>
      ({ kind: 'image', name: `Image ${i + 1}`, src: p.src, back: true, blob: dataBlob(p.src) }))];
    this.renderChips(ta); ta.grow(); ta.focus(); this.updateSend(ta);
  }

  // Fork: a new conversation with all of this one; Claude Code copies it (--fork-session) when she
  // first writes there. This one stays as it is.
  forkAll(S) {
    if (S.sample) return this.app.toast('The sample isn’t connected to Claude Code.');
    if (!this.defaults.connected) return this.app.toast('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.');
    if (!S.started) return this.app.toast('Nothing to fork yet.');
    const F = this.session(crypto.randomUUID());
    F.forkFrom = S.id; F.mode = S.mode; F.config = S.config || null;
    F.account = S.account; // a fork is read from, and written to, its conversation's profile
    F.loaded = true; F.seeded = true;
    F.t.entries = S.t.entries.slice();
    F.t.meta = { ...S.t.meta, title: `${this.titleOf(S)} (fork)`, named: false };
    F.forkTitle = F.t.meta.title;
    this.keepView();
    this.current = F;
    this.showDraft(F);
    this.el.classList.remove('is-empty');
    this.stick = true;
    this.render(); this.renderSide();
    this.input.focus();
  }

  // Read only from its last part (pull, on the phone): from the start now, as it's opened.
  async whole(S) {
    if (!S.partial) return;
    await S.pulling?.catch?.(() => {});
    if (!S.partial) return;
    S.partial = false; S.loaded = false; S.offset = 0; S.t = new Transcript(); S.pulling = null;
  }

  // Fork from the list: the conversation read first.
  async forkListed(id) {
    const S = this.session(id);
    await this.whole(S);
    if (!S.loaded) { await this.pull(S); S.loaded = true; }
    this.forkAll(S);
  }

  // ---------- side chats ----------
  // A side question that leaves the conversation as it is: a fork of it (Claude Code's
  // --resume <id> --fork-session, so Claude knows all of it), in a column on the conversation's
  // right, a tab each. Claude Code writes the copy at her first side message, keeping the original's
  // lines and their times, so the column shows only what came from that message on. Side chats stay
  // off the list; Search finds them (localStorage cw.chat.asides), to open beside their conversation.
  loadAsides() {
    const map = new Map();
    try { for (const r of JSON.parse(localStorage.getItem('cw.chat.asides') || '[]')) if (r?.id && r.parent) map.set(r.id, r); } catch {}
    return map;
  }

  rememberAside(F) {
    this.asideRecords.set(F.id, { id: F.id, parent: F.parent, title: F.forkTitle, at: F.since });
    localStorage.setItem('cw.chat.asides', JSON.stringify([...this.asideRecords.values()]));
  }

  // The side chat beside the conversation shown (none while the column is minimized).
  shownAside() {
    const S = this.current;
    return S && !S.asideMin && S.asides?.includes(S.asideTab) ? S.asideTab : null;
  }

  isShown(S) { return !!S && (S === this.current || S === this.shownAside()); }

  // Something changed in a conversation or a side chat: drawn again where it shows.
  redraw(S) {
    if (!S) return;
    if (S === this.current) this.render();
    else if (S.aside && S.parent === this.current?.id) { if (S === this.shownAside()) this.renderAside(); else this.renderAsideTabs(); }
  }

  makeAside() {
    const tabs = h('div.chat-aside-tabs', { role: 'tablist', 'aria-label': 'Side chats' });
    const head = h('div.chat-aside-head', null, tabs,
      iconButton('plus', 'Another side chat', () => this.askAside(this.current), { cls: 'chat-aside-btn', size: 15 }),
      h('span.grow'),
      iconButton('minus', 'Minimize', () => this.minimizeAside(true), { cls: 'chat-aside-btn', size: 15 }),
      iconButton('x', 'Close the side chats', () => this.closeAsides(this.current), { cls: 'chat-aside-btn', size: 15 }));
    const intro = h('div.chat-aside-intro', { text: 'Ask about anything in this conversation. Claude sees all of it; the conversation itself stays as it is.' });
    const turns = h('div.chat-aside-turns', { role: 'log', 'aria-label': 'Side chat' });
    const tail = h('div.chat-aside-tail');
    const scroller = h('div.chat-aside-scroll', null, intro, turns, tail);
    const foot = h('div.chat-aside-foot');
    const el = h('aside.chat-aside', { hidden: true, 'aria-label': 'Side chats' }, head, scroller, foot);
    const A = { el, tabs, intro, turns, tail, scroller, foot, stick: true };
    scroller.addEventListener('scroll', () => { if (scroller.clientHeight) A.stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40; this.hideSelBarOnScroll(); }, { passive: true });
    new ResizeObserver(() => { if (A.stick) scroller.scrollTop = scroller.scrollHeight; }).observe(scroller);
    return A;
  }

  // A side chat's box: its own, small (no + or microphone; files and images can still be dropped or pasted).
  sideComposer(ta) {
    ta.chips = h('div.chat-chips', { hidden: true });
    ta.sendBtn = this.sendButton(ta);
    ta.slashEl = h('div.chat-slash', { role: 'listbox', 'aria-label': 'Commands', hidden: true });
    const row = h('div.chat-compose-row', null, ta, ta.sendBtn);
    const box = h('div.chat-composer.chat-aside-box', null, ta.slashEl, ta.chips, row);
    box.addEventListener('mousedown', (e) => { if (e.target === box || e.target === row) { e.preventDefault(); ta.focus(); } });
    this.dropTarget(box, ta);
    return box;
  }

  // A new side chat on conversation S, its box focused (a quote in it, from Ask aside). It carries
  // the conversation's model, effort and permission mode (not Bypass: only a new conversation takes it).
  askAside(S, { attach = [] } = {}) {
    if (!S) return null;
    if (S.sample) { this.app.toast('The sample isn’t connected to Claude Code.'); return null; }
    if (!this.defaults.connected) { this.app.toast('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.'); return null; }
    if (!S.started) { this.app.toast('Nothing to ask aside about yet: send a message first.'); return null; }
    const F = this.asideSession(S, crypto.randomUUID());
    F.forkFrom = S.id;
    const now = this.shownModel(S), mode = this.shownPermission(S);
    F.pending = { model: now.model?.alias || (MORE_MODELS.includes(now.id) ? now.id : undefined),
      effort: EFFORTS.some(([v]) => v === now.effort) ? now.effort : undefined,
      permission: PERMISSIONS.some(([v]) => v === mode) ? mode : undefined };
    (S.asides ||= []).push(F);
    S.asideTab = F; S.asideMin = false;
    for (const a of attach) this.addAttach(F.box, a);
    this.renderAside();
    F.box.focus();
    return F;
  }

  // A side chat's conversation: a session of its own, with its own box and queue.
  asideSession(P, id) {
    const F = this.session(id);
    if (F.box) return F;
    F.aside = true; F.parent = P.id; F.mode = P.mode; F.config = P.config || null; F.loaded = true;
    F.account = P.account; // a fork is read from, and written to, its conversation's profile
    F.cwd = P.cwd || P.t?.meta.cwd; // and runs in its folder
    F.box = this.makeInput('Ask a side question');
    F.box.session = F;
    F.boxEl = this.sideComposer(F.box);
    F.queueEl = h('div.chat-queue', { hidden: true });
    return F;
  }

  // Her first side message, and what followed. Copied lines keep the original's times, so the first
  // message of hers from the side chat's start on begins it.
  sideEntries(F) {
    if (!F.since) return [];
    const all = F.t.entries;
    // Copies also keep the conversation's uuids: a message sent there just before the fork (its
    // time inside the side chat's) is the conversation's, not hers here.
    const theirs = this.sessions.get(F.parent)?.t.marks;
    // Claude Code's answer may come first: a command it won't run writes only its error ("Unknown command…").
    const i = all.findIndex((e) => ['user', 'paste', 'command', 'image', 'error', 'note'].includes(e.kind) && this.localTime(e.ts) >= F.since
      && !(e.uuid && theirs?.has(e.uuid)));
    return i < 0 ? [] : all.slice(i);
  }

  // The column for the conversation shown: its side chats' tabs, the one picked, its box.
  // Minimized, a pill at the conversation's top right brings it back.
  renderAside() {
    const S = this.current;
    this.asideFor = S;
    const list = S?.asides || [];
    const F = this.shownAside();
    if (this.replyOpen && this.selIn && this.selIn !== F) this.hideSelBar(true); // its side chat closed or another shown
    this.aside.el.hidden = !F;
    this.setAsideShown(!!F);
    this.asidePill.hidden = !(list.length && S.asideMin);
    if (list.length) {
      const dot = list.some((x) => x.prompt || x.alert === 'permission') ? h('span.chat-dot.ask') : list.some((x) => x.working) ? h('span.chat-dot.work') : null;
      this.asidePill.replaceChildren(...[icon('message-circle', 14, 1.8), list.length === 1 ? 'Side chat' : `${list.length} side chats`, dot].filter(Boolean));
    }
    if (!F) return;
    this.renderAsideTabs();
    const A = this.aside;
    const entries = this.sideEntries(F);
    A.intro.hidden = !!entries.length || !!F.outbox.length;
    const bl = blocks(entries, { done: !F.working });
    // Her messages and the replies with Copy, no fork or rewind: a side chat is short.
    const items = bl.map((b, i) => ({ el: b.type === 'user' ? this.userBlock(b, false, null)
      : b.type === 'agent' ? this.agentBlock(b, i === bl.length - 1, null) : this.block(b, false, F), ...this.blockFx(F, b, i) }));
    // Another side chat on screen: drawn at once, as a conversation is (fadeIn).
    const fresh = this.fxFresh;
    this.fxFresh = this.asideDrawn !== F;
    this.asideDrawn = F;
    this.fadeOut(F, 'turns', A.turns, new Set(items.map((x) => x.key)));
    A.turns.replaceChildren(...items.map((x) => x.el));
    this.fadeIn(F, 'turns', items);
    this.renderTail(F);
    this.fxFresh = fresh;
    this.renderQueue(F);
    if (A.foot.firstChild !== F.queueEl) A.foot.replaceChildren(F.queueEl, F.boxEl); // the same box, so the focus stays
    F.box.placeholder = F.working || F.delivering ? 'Queue a message: it goes when Claude is done' : F.since && !this.isLive(F) ? 'Reply to pick this side chat up again' : 'Ask a side question';
    this.updateSend(F.box);
    F.box.grow();
    this.paintColor(F.box, F.t.meta.color);
    if (A.stick) requestAnimationFrame(() => { A.scroller.scrollTop = A.scroller.scrollHeight; });
  }

  // The side chats take one of the right side's two places, as wide as Work's panels there (chat.css):
  // the conversation gives up that width, and Work's panels share the room above them (main.js chatAsideShown).
  setAsideShown(on) {
    on = on && !this.el.classList.contains('is-empty') && !!this.current;
    if (on === !!this.asideOn) return;
    this.asideOn = on;
    if (on) this.applyRight();
    document.body.classList.toggle('chat-aside-on', on);
    this.app.chatAsideShown?.(on);
  }

  renderAsideTabs() {
    const S = this.current;
    if (!S?.asides?.length) return;
    this.aside.tabs.replaceChildren(...S.asides.map((F) => {
      const title = F.forkTitle || 'New side chat';
      const dot = F.prompt || F.alert === 'permission' ? h('span.chat-dot.ask', { title: 'Needs your input' }) : F.working ? h('span.chat-dot.work', { title: 'Working' }) : null;
      const tab = h('div.chat-aside-tab' + (F === S.asideTab ? '.on' : ''), { role: 'tab', tabindex: '0', title, 'aria-selected': String(F === S.asideTab) },
        h('span.chat-aside-tab-title', { text: title }), dot,
        iconButton('x', 'Close this side chat', () => this.closeAside(F), { cls: 'chat-aside-tab-x', size: 13 }));
      const pick = () => { if (S.asideTab === F) return; S.asideTab = F; this.aside.stick = true; this.renderAside(); F.box.focus(); };
      tab.addEventListener('click', (e) => { if (!e.target.closest('.chat-aside-tab-x')) pick(); });
      tab.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
      tab.addEventListener('auxclick', (e) => { if (e.button === 1) this.closeAside(F); });
      return tab;
    }));
    if (!this.aside.el.hidden) return;
    this.renderAside(); // the pill's dots
  }

  minimizeAside(min) {
    const S = this.current;
    if (!S?.asides?.length) return;
    S.asideMin = min;
    this.renderAside();
    (this.shownAside()?.box || this.input).focus();
  }

  // Closing a tab stops its Claude Code (its terminal tab goes). The side chat stays findable
  // through Search once she has written in it.
  async closeAside(F, ask = true) {
    const P = this.sessions.get(F.parent);
    if (ask && (F.working || F.delivering) && this.isLive(F)) {
      const ok = await this.app.choose({ title: 'Close this side chat?', text: 'Claude is still answering. Closing stops it; Search finds the side chat later.', buttons: ['Cancel', 'Close'] });
      if (ok !== 1) return;
    }
    if (F.term && this.app.terminal.owns(F.term)) this.app.terminal.remove(F.term);
    F.term = null; F.queue = []; F.prompt = null; F.working = false;
    if (P) {
      const at = P.asides.indexOf(F);
      P.asides = P.asides.filter((x) => x !== F);
      if (P.asideTab === F) P.asideTab = P.asides[Math.min(at, P.asides.length - 1)] || null;
    }
    if (!F.since) this.sessions.delete(F.id); // nothing sent: nothing to keep
    if (P === this.current) { this.renderAside(); (this.shownAside()?.box || this.input).focus(); }
  }

  // The column's Close: all of this conversation's side chats.
  async closeAsides(S) {
    if (!S?.asides?.length) return;
    if (S.asides.some((F) => (F.working || F.delivering) && this.isLive(F))) {
      const ok = await this.app.choose({ title: 'Close the side chats?', text: 'Claude is still answering one. Closing stops it; Search finds the side chats later.', buttons: ['Cancel', 'Close'] });
      if (ok !== 1) return;
    }
    for (const F of S.asides.slice()) await this.closeAside(F, false);
  }

  // From Search: the side chat again, beside its conversation. A message picks it up (--resume).
  async reopenAside(rec) {
    const P = this.session(rec.parent);
    const F = this.asideSession(P, rec.id);
    F.since ||= rec.at; F.forkTitle ||= rec.title;
    if (!P.asides?.includes(F)) (P.asides ||= []).push(F);
    P.asideTab = F; P.asideMin = false;
    if (!F.started) await this.pull(F);
    await this.openSession(P.id);
    this.renderAside();
  }

  // Opens /rewind in her conversation's terminal, picks this message and what to restore. Returns
  // a note, or ''. The list is counted from the top: what came before her message is the same in
  // Claude Code and here (after it, a fork's copy can still hold turns Chat has rewound).
  async driveRewind(S, b, how, entries) {
    const release = await this.writeTurn(S);
    try { return await this.driveRewindNow(S, b, how, entries); } finally { release(); }
  }
  async driveRewindNow(S, b, how, entries) {
    const term = this.app.terminal;
    const t = await this.waitForPrompt(S);
    const pty = (d) => this.ptyWrite(t.ptyId, d);
    const fail = (msg) => { pty('\x1b'); throw new Error(msg); };
    const prompts = blocks(entries).filter(isPrompt);
    const key = promptKey(b);
    const at = prompts.findIndex((x) => x.uuid === b.uuid);
    const earlier = prompts.slice(0, Math.max(0, at)).filter((x) => sameKey(promptKey(x), key)).length;
    const box = term.findInput(t);
    if (box && !box.empty) await term.clearAll(t);
    const open = async () => {
      pty('/rewind'); await sleep(300); pty('\r');
      const l = await until(() => rewindList(t), 6000);
      if (!l) throw new Error('Claude Code’s rewind list didn’t open.');
      return l;
    };
    let list = await open();
    // Fast: the list ends with "(current)" below her last message, so this one is as many rows up as
    // her messages after it, plus one: all the presses at once, then a look at the row it landed on.
    if (at >= 0) {
      const up = prompts.length - at;
      const start = list.sig;
      pty('\x1b[A'.repeat(up));
      let last = null, same = 0; // settled: moved, then the same for two looks
      await until(() => { const l = rewindList(t); if (l && l.sig !== start && l.sig === last?.sig) same++; else same = 0; last = l; return same >= 2 ? l : null; }, 3000);
      if (last && sameKey(last.selected, key)) list = last;
      else { pty('\x1b'); await until(() => !rewindList(t) && term.findInput(t), 3000); list = await open(); list.slow = true; }
    }
    if (at >= 0 && !list.slow) {
      pty('\r');
      return this.pickRestore(S, t, how);
    }
    const move = async (keys) => {
      const before = list.sig;
      pty(keys);
      const next = await until(() => { const l = rewindList(t); return l && l.sig !== before ? l : null; }, 1200);
      if (next) list = next;
      return !!next;
    };
    // Up through the list, noting each row, until the top (or, if the list goes round, "(current)" again).
    const bottom = list.selected;
    const rows = [bottom];
    let wrapped = false;
    for (let i = 0; i < 1000 && (await move('\x1b[A')); i++) {
      if (list.selected === bottom) { wrapped = true; break; }
      rows.push(list.selected);
    }
    rows.reverse(); // top first; the last row is "(current)"
    let target = -1;
    for (let i = 0, seen = 0; i < rows.length; i++) if (sameKey(rows[i], key) && seen++ === earlier) { target = i; break; }
    if (target < 0) fail('Couldn’t find this message in Claude Code’s rewind list.');
    if (wrapped) { for (let i = 0; i < rows.length - 1 - target; i++) if (!(await move('\x1b[A'))) break; }
    else for (let i = 0; i < target; i++) if (!(await move('\x1b[B'))) break;
    if (!sameKey(list.selected, key)) fail('Couldn’t find this message in Claude Code’s rewind list.');
    pty('\r');
    return this.pickRestore(S, t, how);
  }

  // The rewind's second screen: what to restore (code and conversation, or the conversation), then
  // back to Claude Code's box, emptied (the message goes to Chat's). Returns a note, or ''.
  async pickRestore(S, t, how) {
    const term = this.app.terminal;
    const pty = (d) => this.ptyWrite(t.ptyId, d);
    const fail = (msg) => { pty('\x1b'); throw new Error(msg); };
    const opts = await until(() => rewindOptions(t), 5000);
    if (!opts) fail('Claude Code didn’t offer what to restore.');
    let want = how === 'both' ? opts.find((o) => /^Restore code and conversation/i.test(o.text)) : null;
    const note = how === 'both' && !want ? 'This message has no code checkpoint, so only the conversation went back.' : '';
    want ||= opts.find((o) => /^Restore conversation\b/i.test(o.text));
    if (!want) fail('Claude Code didn’t offer to restore the conversation.');
    const from = Math.max(0, opts.findIndex((o) => o.on)), to = opts.indexOf(want);
    for (let n = 0; n < Math.abs(to - from); n++) { pty(to > from ? '\x1b[B' : '\x1b[A'); await sleep(120); }
    await sleep(200);
    pty('\r');
    if (!(await until(() => !rewindOptions(t) && term.findInput(t), 8000))) throw new Error('Claude Code didn’t come back from the rewind.');
    await sleep(300);
    const back = term.findInput(t);
    if (back && !back.empty) await term.clearAll(t); // the message goes to Chat's box instead
    return note;
  }

  userPart(p) {
    if (p.kind === 'command') {
      // A folder added (Add folder, or /add-dir typed): its name, the path on hover.
      const dir = /^\/add-dir\s+(\S[\s\S]*)$/.exec(p.text);
      if (dir) return h('div.chat-cmd-dir', { title: dir[1].trim() }, icon('folder-plus', 15, 1.7), h('span', { text: `Added the folder ${folderName(dir[1].trim().replace(/^"|"$/g, ''))}` }));
      // The command's name in blue, as the Claude app shows it; its arguments as typed.
      const [, name, rest] = /^(\/\S+)([\s\S]*)$/.exec(p.text) || [, '', p.text];
      return h('div.chat-cmd', null, name ? h('span.chat-slash-cmd', { text: name }) : null, rest);
    }
    // Pasted text (kind 'paste') shows as she sent it, whole, as typed text does: not folded (her word).
    // Quotes (Markdown "> " lines) as a muted block with a bar; the rest as typed.
    const parts = quoteParts(p.text);
    if (parts.some((x) => x.kind === 'quote')) {
      const frag = document.createDocumentFragment();
      for (const x of parts) frag.append(x.kind === 'quote' ? h('div.chat-quote', { text: x.text }) : this.typed(x.text));
      return frag;
    }
    return this.typed(p.text);
  }

  // "[Image #1]", which Claude Code puts where an image was attached, as a small label.
  // Slash commands she wrote, anywhere in it, in blue (slashPieces).
  typed(text) {
    const el = h('div.chat-typed');
    const known = this.commandNames();
    for (const piece of text.split(/(\[Image #\d+\])/)) {
      if (/^\[Image #\d+\]$/.test(piece)) el.append(h('span.chat-ref', { text: piece.slice(1, -1) }));
      else if (piece) for (const [cmd, part] of slashPieces(piece, known)) el.append(cmd ? h('span.chat-slash-cmd', { text: part }) : part);
    }
    return el;
  }

  // Every command name and alias the "/" list knows (its own, Claude Code's, skills and plugins'), lowercase.
  commandNames() {
    const list = this.diskCommands?.list;
    if (!this.knownNames || this.knownNames.list !== list) { // built at first even before the disk's are read
      if (!this.diskCommands) this.loadCommands();
      const names = new Set();
      for (const c of [...CHAT_COMMANDS, ...CLAUDE_COMMANDS, ...(list || [])]) {
        if (c?.name) names.add(String(c.name).toLowerCase());
        for (const a of c?.aliases || []) names.add(String(a).toLowerCase());
      }
      this.knownNames = { list, names };
    }
    return this.knownNames.names;
  }

  // A reply; where its turn ends: Copy, Fork from here (keeping this reply), the time.
  agentBlock(b, last, S = null, next = null) {
    const wrap = h('div.chat-agent' + (last ? '.last' : ''), null, b.texts.map((text) => this.codeCopies(h('div.chat-md', { html: replyHtml(text) }))));
    this.checkPaths(wrap, S);
    if (b.end) {
      const real = S && !S.sample;
      wrap.append(h('div.chat-meta', null, this.copyButton(b.texts.join('\n\n')),
        real ? iconButton('split', 'Fork from here', () => (next ? this.forkAt(S, next, { refill: false }) : this.forkAll(S)), { cls: 'chat-fork-btn', size: 14 }) : null,
        h('span.chat-time', { text: ago(b.ts, Date.now() + this.skew), title: new Date(b.ts).toLocaleString(), 'data-ts': b.ts })));
    }
    return wrap;
  }

  // Transcript view, as the app's: Normal folds thinking and tool calls; Thinking opens thinking;
  // Verbose opens both.
  viewOpens(key) {
    const v = this.settings.view;
    return key.startsWith('th:') ? v !== 'normal' : v === 'verbose';
  }

  isOpen(S, key) {
    if (!S) return false;
    return S.open.has(key) || (this.viewOpens(key) && !S.shut?.has(key));
  }

  setView(view) {
    if (this.current) this.current.shut?.clear();
    this.saveSettings({ view });
    this.render();
  }

  // A run of tool calls: one line, folded. Open, a box with a line per call, each opening again.
  // What's open stays open while the conversation grows (keys: the calls' IDs).
  toolsBlock(tools, S) {
    const one = tools.length === 1;
    const key = 'g:' + tools[0].id;
    const running = new Set(this.runningTasks(S).map((x) => x.tool));
    const still = tools.filter((t) => running.has(t.id)).length;
    const head = h('summary.chat-fold', null, h('span', { text: one ? toolLine(tools[0]) + (still ? ', still running' : '') : groupLine(tools, still) }), ...this.flags(tools), one ? this.diffStat(tools[0]) : null, icon('chevron-right', 14, 1.8), one ? this.errorLine(tools[0]) : null);
    const box = h('div.chat-tools-box', null, one ? h('div.chat-io-wrap', null, this.toolDetail(tools[0])) : tools.map((t) => this.toolRow(t, S)));
    return h('details.chat-tools', { 'data-key': key, open: this.isOpen(S, key) }, head, box);
  }

  toolRow(t, S) {
    const key = 't:' + t.id;
    return h('details.chat-tool', { 'data-key': key, open: this.isOpen(S, key) },
      h('summary.chat-tool-head', null, h('span', { text: toolLine(t) }), ...this.flags([t]), this.diffStat(t), icon('chevron-right', 14, 1.8), this.errorLine(t)),
      h('div.chat-tool-body', null, this.toolDetail(t)));
  }

  flags(tools) {
    const running = tools.filter((t) => !t.result).length;
    const stopped = tools.filter((t) => t.result && INTERRUPTED.test(t.result.text)).length;
    const declined = tools.filter((t) => t.result?.declined).length;
    const failed = tools.filter((t) => t.result?.isError && !t.result.declined && !INTERRUPTED.test(t.result.text)).length;
    const out = [];
    if (running) out.push(h('span.chat-flag.run', { title: 'Running' }, icon('loader-circle', 12, 2)));
    if (failed) out.push(h('span.chat-flag.err', { text: tools.length === 1 ? 'failed' : `${failed} failed` }));
    if (declined) out.push(h('span.chat-flag.stop', { text: tools.length === 1 ? 'declined' : `${declined} declined` }));
    if (stopped) out.push(h('span.chat-flag.stop', { text: 'interrupted' }));
    return out;
  }

  // An opened call, as the app shows it: what it ran in a bordered box (a command in shell
  // colours after "$"), then its output, plain. No labels.
  toolDetail(t) {
    const inp = toolInput(t);
    const out = [];
    if (inp.kind === 'shell') out.push(h('pre.chat-code', null, h('span.prompt', { text: '$ ' }), this.shell(inp.text)));
    else if (inp.kind === 'diff') out.push(t.result?.patch ? this.patchView(t.result.patch) : this.diff(inp.old, inp.new));
    else if (t.result?.patch && t.name === 'Write') out.push(this.patchView(t.result.patch)); // a file written over: what changed
    else if (inp.kind === 'file') out.push(h('pre.chat-code', { text: inp.text }));
    else if (inp.kind === 'path') out.push(h('pre.chat-code.dim', { text: inp.text }));
    else if (inp.kind === 'ask') {
      // Her answers, under each question; nothing more to show.
      out.push(h('div.chat-asked', null, inp.questions.map(([q, a]) => h('div.chat-asked-q', null, h('div', { text: q }), h('div.chat-asked-a', { text: a || (t.result ? 'No answer' : '…') })))));
      if (t.result && !t.result.declined) return h('div.chat-io', null, out);
    } else out.push(h('pre.chat-code', { text: inp.text }));
    const r = t.result;
    if (!r) out.push(h('div.chat-io-note', null, icon('loader-circle', 13, 2), 'Running…'));
    else if (r.declined) out.push(h('div.chat-io-note', { text: 'Declined.' }));
    else if (INTERRUPTED.test(r.text)) out.push(h('div.chat-io-note', { text: 'Interrupted before it finished.' }));
    else {
      const quiet = !r.isError && (t.name === 'Edit' || t.name === 'MultiEdit' || t.name === 'Write');
      if (r.text.trim() && !quiet) out.push(...this.output(t, r));
      if (r.images.length) out.push(h('div.chat-io-images', null, r.images.map((src) => sizedImg(src, { alt: 'Tool result image', onclick: () => this.viewImage(src) }, {}))));
    }
    return h('div.chat-io', null, out);
  }

  // A call's output; a long one shows its first lines and the rest on asking (the terminal's
  // "… +N lines"), kept open across redraws.
  output(t, r) {
    const cls = 'pre.chat-out' + (r.isError ? '.err' : '');
    const text = r.isError ? r.text.replace(/<\/?tool_use_error>/g, '').trim() : r.text; // Claude Code's wrapper, not the error
    const lines = text.replace(/\n+$/, '').split('\n');
    const SHOWN = 12;
    if (lines.length <= 24) return [h(cls, { text: lines.join('\n') })];
    if ((this.fullOut ||= new Set()).has(t.id)) return [h(cls + '.full', { text: lines.join('\n') })];
    return [h(cls, { text: lines.slice(0, SHOWN).join('\n') }),
      h('button.chat-more-lines', { type: 'button', text: `Show ${lines.length - SHOWN} more lines`, onclick: (e) => {
        this.fullOut.add(t.id);
        e.currentTarget.closest('.chat-io')?.replaceWith(this.toolDetail(t));
      } })];
  }

  shell(src) {
    const frag = document.createDocumentFragment();
    for (const [type, text] of shellTokens(src)) frag.append(type === 'space' ? text : h('span.sh-' + type, { text }));
    return frag;
  }

  // An edit as the terminal shows it: removed and added lines among the kept ones around them, each
  // with its line number (the old file's for a removed line, the new one's otherwise); ⋯ between hunks.
  patchView(patch) {
    const rows = [];
    patch.forEach((k, i) => {
      if (i) rows.push(h('div.gap', { text: '⋯' }));
      let o = k.oldStart, n = k.newStart;
      for (const l of k.lines) {
        const sign = l[0], text = l.slice(1);
        if (sign === '-') rows.push(this.diffLine('del', o++, '−', text));
        else if (sign === '+') rows.push(this.diffLine('ins', n++, '+', text));
        else if (sign !== '\\') { rows.push(this.diffLine('ctx', n, ' ', text)); o++; n++; } // "\ No newline at end of file" is left out
      }
    });
    return h('pre.chat-code.chat-diff', null, rows);
  }

  diffLine(cls, no, sign, text) {
    return h('div.' + cls, null, h('span.no', { text: no === '' ? '' : String(no) }), h('span.sign', { text: sign }), text);
  }

  // Before Claude Code has worked out the patch (the edit still running or asked about): the lines
  // that stay are matched (longest common run), so only what changes is marked.
  diff(before, after) {
    const a = before.split('\n'), b = after.split('\n');
    if (a.length * b.length > 250000) {
      return h('pre.chat-code.chat-diff', null, a.map((l) => this.diffLine('del', '', '−', l)), b.map((l) => this.diffLine('ins', '', '+', l)));
    }
    const L = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const rows = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { rows.push(this.diffLine('ctx', '', ' ', a[i])); i++; j++; }
      else if (i < a.length && (j >= b.length || L[i + 1][j] >= L[i][j + 1])) rows.push(this.diffLine('del', '', '−', a[i++])); // removed before added, as the terminal
      else rows.push(this.diffLine('ins', '', '+', b[j++]));
    }
    return h('pre.chat-code.chat-diff', null, rows);
  }

  // "+3 −1" beside an edit's row, from its patch.
  diffStat(t) {
    const lines = t.result?.patch?.flatMap((k) => k.lines);
    if (!lines?.length) return null;
    const add = lines.filter((l) => l[0] === '+').length, del = lines.filter((l) => l[0] === '-').length;
    return h('span.chat-diffstat', null, add ? h('span.ins', { text: '+' + add }) : null, del ? h('span.del', { text: '−' + del }) : null);
  }

  // A failed call's first line, under its row while it's folded (the terminal's "⎿ Error: …").
  errorLine(t) {
    const r = t.result;
    if (!r?.isError || r.declined || INTERRUPTED.test(r.text)) return null;
    const first = r.text.replace(/<\/?tool_use_error>/g, '').trim().split('\n')[0].slice(0, 240);
    return first ? h('span.chat-tool-err', { text: first }) : null;
  }

  // A code block in a reply: Copy at its top right, as the app's (her ask, 2026-12-06: "no Copy
  // button in markdown in chats"). It shows on hover, and always on the phone.
  codeCopies(md) {
    for (const pre of md.querySelectorAll('pre')) {
      const box = h('div.chat-pre');
      pre.replaceWith(box);
      box.append(pre, this.copyButton(pre.textContent.replace(/\n$/, '')));
    }
    return md;
  }

  // Copied: the icon fades into a tick, holds it a moment, then slowly fades back (chat.css .chat-copy).
  // A redraw meanwhile rebuilds the button, so the tick is remembered by its text (copiedText) and carries on.
  copyButton(text) {
    const HOLD = 1200;
    const b = iconButton('copy', 'Copy', async () => {
      try { await navigator.clipboard.writeText(text); } catch { this.app.toast('Could not copy'); return; }
      this.copied = { text, at: Date.now() };
      tick(HOLD);
    }, { size: 14, cls: 'chat-copy' });
    b.append(icon('check', 14, 2));
    const tick = (ms) => {
      b.classList.add('copied');
      b.title = 'Copied'; b.setAttribute('aria-label', 'Copied');
      clearTimeout(b.copyTimer);
      b.copyTimer = setTimeout(() => { b.classList.remove('copied'); b.title = 'Copy'; b.setAttribute('aria-label', 'Copy'); }, ms);
    };
    const left = this.copied?.text === text ? HOLD - (Date.now() - this.copied.at) : 0;
    if (left > 0) tick(left);
    return b;
  }

  // ---------- the line under the message box: context, model and effort, plan usage ----------
  // What a conversation (or the next new one) runs on: { model, effort } as labels.
  shownModel(S) {
    // A conversation: what's picked for its next start, else what its replies say, else what it started with.
    const pick = S ? S.pending?.model || (!S.t.meta.modelLabel ? S.launched?.model : '') : this.choice.model;
    let m = pick ? modelOf(pick) : null;
    let label = m?.label || (pick ? modelName(pick) : '') || (S && S.t.meta.modelLabel) || '';
    const ds = this.providerOf(S) === 'deepseek';
    if (!label && ds) label = modelName(DEEPSEEK_MODELS[0][0]); // its environment's own
    if (!label) { m = modelOf(this.defaults.model || 'opus'); label = m?.label || modelName(this.defaults.model) || 'Claude'; }
    m = m || modelOf(label);
    const effort = (S ? S.pending?.effort || this.ranAt(S) : this.choice.effort) || (m && this.defaults.efforts[m.id]) || '';
    const id = m?.id || (pick?.startsWith('claude-') ? pick : '') || MORE_MODELS.find((x) => x === S?.t.meta.model?.replace(/-\d{8}$/, '')) || '';
    const ultracode = !!(S ? S.pending?.ultracode ?? S.t.meta.ultracode ?? S.launched?.ultracode : this.choice.ultracode);
    return { label, effort, model: m, id, ultracode };
  }

  // Each model's context window, as /context reports named it (cw.chat.windows: model → tokens; in step
  // with the phone). Chat runs no /context of its own, so a conversation without a report counts
  // against what an earlier one said for its model.
  windows(t) {
    let known = {};
    try { known = JSON.parse(localStorage.getItem('cw.chat.windows') || '{}') || {}; } catch {}
    const seen = t && reportWindow(t.meta);
    if (seen && known[seen[0]] !== seen[1] && !this.controlled?.()) {
      known[seen[0]] = seen[1];
      try { localStorage.setItem('cw.chat.windows', JSON.stringify(known)); } catch {}
    }
    return known;
  }

  renderStatus() {
    const S = this.current;
    const t = S?.t;
    const used = t ? t.contextTokens() : 0;
    const ctxWindow = t ? contextWindow(t.meta, this.windows(t)) : CONTEXT; // the model's own, once a /context report has named it
    const share = Math.min(1, used / ctxWindow);
    const { label, effort, ultracode } = this.shownModel(S);
    const squares = h('span.chat-sq', null, Array.from({ length: 10 }, (_, i) => h('i' + (i < Math.max(used ? 1 : 0, Math.round(share * 10)) ? '.on' : ''))));
    const ctx = used ? h('button.chat-ctx.chat-pop-anchor', { type: 'button', title: 'What fills the context', onclick: (e) => this.busyBlock('chat-context') || this.contextPop(e.currentTarget) },
      'ctx', squares, h('span', { text: `${Math.round(share * 100)}%` }), h('span.chat-ctx-counts', { text: `· ${kTokens(used)} / ${kTokens(ctxWindow)}` })) : null;
    this.status.replaceChildren(...[S && !S.sample ? this.modeTag(S) : null, ctx, this.modelButton(label, effort, ultracode), this.permissionButton(S), this.ringButton()].filter(Boolean));
    this.markSending();
    // On the phone the line starts at its beginning (her report, 2026-12-06: it started cut off on the
    // left, "ctx" clipped), unless she has just moved it herself.
    if (this.phone && !(Date.now() - (this.status.touched || 0) < 8000)) this.status.scrollLeft = 0;
    this.paintColor(this.input, t?.meta.color);
    this.renderTasks(S);
    this.homeModel.replaceChildren(this.modelButton(label, effort, ultracode), this.permissionButton(S));
    this.homeMode.textContent = this.choice.config ? 'custom tools' : this.choice.mode || this.settings.mode || 'full';
    if (this.homeProfile) this.homeProfile.textContent = this.settings.account === 'claudee' ? 'claudee' : 'claude';
  }

  // The mode a conversation runs in (as the start page names it: lite, minimal… or custom tools), on
  // the left under its box. Claude Code takes it at the start, so it's said, not picked: a new
  // conversation can start in another. One not started here starts in what launch() would pick.
  modeTag(S) {
    let id = S.config ? '' : S.mode || (S.started ? this.keptMode(S.id) || 'full' : '');
    const presets = this.modes?.presets;
    if (!S.config && presets && !presets.some((p) => p.id === id)) {
      id = (presets.find((p) => p.id === this.settings.mode) || presets.find((p) => p.id === 'full') || presets[0])?.id || id;
    }
    const name = S.config ? 'custom tools' : id || this.settings.mode || 'full';
    // And its profile beside it (claude or claudee): it lives in one, whatever Settings picks for new ones.
    const profile = S.account === 'claudee' ? 'claudee' : 'claude';
    // On the phone, one button (her ask, 2026-12-06: "merge them into one button and pressing on it
    // would show the two. And if we add more buttons we get there"): its menu lists them.
    if (this.phone) {
      return h('button.chat-mode-tag.chat-phone-more.chat-pop-anchor', { type: 'button', title: 'Mode and profile', 'aria-label': 'Mode and profile', onclick: (e) => {
        if (this.pop?.classList.contains('chat-phone-menu')) return this.closePop();
        const row = (ico, label, value) => h('div.chat-menu-row.chat-phone-info', null, icon(ico, 16, 1.6), h('span.chat-menu-name', { text: label }), h('span.chat-menu-value', { text: value }));
        this.showPop(e.currentTarget, h('div.chat-phone-menu', { role: 'menu', 'aria-label': 'This conversation' },
          row('sliders', 'Mode', name), row('circle-user', 'Profile', profile),
          h('div.chat-pop-foot', { text: 'Both set when the conversation started; New starts one in another.' })), { left: true });
      } }, icon('sliders', 16, 1.6));
    }
    return h('span.chat-mode-tag', { title: `Claude Code mode: ${name}; profile: ${profile} (~/.${profile}). Both set when the conversation started; New starts one in another.` },
      icon('sliders', 14, 1.6), h('span', { text: name }),
      h('span.chat-tag-profile', null, h('span.chat-tag-sep', { text: '·' }), icon('circle-user', 14, 1.6), h('span', { text: profile }))); // goes when the line is narrow (chat.css)
  }

  // /color typed bare: Chat's own menu instead of Claude Code's picker (its terminal would open): the
  // colors Claude Code 2.1.336 takes, and Default. A pick sends /color <name>; Claude Code writes it
  // to the transcript (agent-color), and the box's edge follows (paintColor).
  colorMenu(S, ta) {
    if (this.workingBlock(S)) return;
    const now = S.t.meta.color || '';
    const anchor = ta.closest('.chat-composer') || ta;
    const row = (name, label) => h('button.chat-menu-row', { type: 'button', role: 'menuitemradio', 'aria-checked': String(now === name),
      onclick: () => { this.closePop(); this.command(S, `/color ${name || 'default'}`).catch((e) => this.report(e)); } },
    h('span.chat-menu-name', null, h('span.chat-color-dot', name ? { 'data-color': name } : null), label), now === name ? icon('check', 16, 2) : null);
    const menu = h('div.chat-models.chat-colors', { role: 'menu', 'aria-label': 'Session color' },
      h('div.chat-flyout-note', { text: 'The color of this conversation’s box, as Claude Code’s prompt bar.' }),
      ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'].map((c) => row(c, c[0].toUpperCase() + c.slice(1))),
      h('div.chat-pop-sep'), row('', 'Default'));
    this.showPop(anchor, menu, { left: true });
  }

  // The session's /color on its message box's edge, as Claude Code draws its prompt bar (chat.css).
  paintColor(ta, color) {
    const box = ta?.closest('.chat-composer');
    if (!box) return;
    if (color) box.dataset.color = color; else delete box.dataset.color;
  }

  modelButton(label, effort, ultracode) {
    const shown = [effort ? effortLabel(effort) || effort : '', ultracode ? 'Ultracode' : ''].filter(Boolean).join(' · ');
    return h('button.chat-model.chat-pop-anchor', { type: 'button', title: 'Model and effort', onclick: (e) => this.busyBlock('chat-models') || this.modelPop(e.currentTarget) },
      h('span', { text: label }), shown ? h('span.chat-effort', { text: shown }) : null);
  }

  // ---------- permission mode (the app's "Auto" button) ----------
  // What a conversation runs in (live: what its terminal's footer last said), or the next new one.
  shownPermission(S) {
    const def = permissionKey(this.defaults.permissionMode) || 'auto';
    if (!S) return permissionKey(this.choice.permission) || def;
    if (this.isLive(S)) return S.permission || permissionKey(S.t.meta.permissionMode) || def;
    return S.pending.permission || this.resumePermission(S) || def;
  }

  // A past conversation picks up in its last mode, except Bypass, which only a new one takes.
  resumePermission(S) {
    const m = permissionKey(S.t.meta.permissionMode);
    // A mode main.cjs takes (Don't ask too); one Chat doesn't know starts in Claude Code's default, not a refused launch.
    return m !== BYPASS && (m === 'dontAsk' || PERMISSIONS.some(([v]) => v === m)) ? m : '';
  }

  permissionButton(S) {
    return h('button.chat-model.chat-perm.chat-pop-anchor', { type: 'button', title: 'Permission mode', onclick: (e) => this.permissionPop(e.currentTarget) },
      permissionLabel(this.shownPermission(S)));
  }

  // The Mode menu: four modes, keys 1–4. A new conversation can also start in Bypass, which then
  // stays (Claude Code can't leave it or go into it later).
  permissionPop(anchor) {
    if (this.pop?.classList.contains('chat-perms')) return this.closePop();
    const S = this.current;
    const now = this.shownPermission(S);
    const locked = !!S && now === BYPASS;
    const def = permissionKey(this.defaults.permissionMode) || 'auto';
    const rows = PERMISSIONS.map(([v, label, note], i) => h('button.chat-menu-row.chat-perm-row', { type: 'button', disabled: locked, onclick: () => this.pickPermission(v) },
      h('span.chat-perm-text', null, h('span.chat-menu-name', null, label, v === def ? h('span.chat-badge', { text: 'Default' }) : null), h('span.chat-perm-note', { text: note })),
      now === v ? icon('check', 16, 2) : h('span.chat-menu-key', { text: String(i + 1) })));
    const bypass = S ? null : h('button.chat-menu-row', { type: 'button', onclick: () => this.pickPermission(BYPASS) },
      h('span.chat-menu-name', { text: 'Bypass permissions' }), now === BYPASS ? icon('check', 16, 2) : h('span.chat-menu-value', { text: 'Enable' }));
    const foot = locked ? 'Set when this conversation started. It stays until its Claude Code ends.'
      : S && !S.sample && !this.isLive(S) ? 'Used when the conversation picks up again.' : '';
    this.showPop(anchor, h('div.chat-perms', { role: 'menu', 'aria-label': 'Permission mode' },
      h('div.chat-pop-head', null, h('span', { text: 'Mode' })), rows,
      bypass ? [h('div.chat-pop-sep'), bypass] : null, foot ? h('div.chat-pop-foot', { text: foot }) : null));
    this.popKeys = (e) => {
      const i = Number(e.key) - 1;
      if (locked || e.ctrlKey || e.altKey || e.metaKey || !(i >= 0 && i < PERMISSIONS.length)) return;
      e.preventDefault(); e.stopPropagation();
      this.pickPermission(PERMISSIONS[i][0]);
    };
    document.addEventListener('keydown', this.popKeys, true);
  }

  async pickPermission(mode) {
    this.closePop();
    const S = this.current;
    try {
      if (mode === BYPASS) {
        if (S) return;
        const ok = await this.app.choose({ title: 'Bypass permissions?', text: 'Claude Code will use every tool without asking, for this whole conversation. Once it starts, the mode can’t be changed.', buttons: ['Cancel', 'Enable'] });
        if (ok !== 1) return;
      }
      if (!S) this.choice.permission = mode;
      else if (S.sample || !this.isLive(S)) S.pending.permission = mode; // a past one starts in it when it picks up
      else await this.switchPermission(S, mode);
    } catch (e) { this.report(e); }
    this.renderStatus();
  }

  // Live, as Shift+Tab in Claude Code: it cycles Manual → Accept edits → Plan → Auto and the footer
  // names the mode, so Chat presses until the footer shows the one picked.
  async switchPermission(S, mode) {
    if (this.shownPermission(S) === BYPASS) throw new Error('Bypass permissions stays until this conversation’s Claude Code ends.');
    if (S.delivering) throw new Error('A message is on its way. Try again in a moment.');
    const t = S.term;
    if (!this.app.terminal.findInput(t)) throw new Error('Claude Code isn’t showing its message box (it may be asking something). Try again when it is.');
    for (let i = 0; i < 5; i++) {
      const was = footerPermission(t);
      if (was === mode) { S.permission = mode; return; }
      this.ptyWrite(t.ptyId, '\x1b[Z');
      for (let w = 0; w < 25 && footerPermission(t) === was && this.app.terminal.findInput(t); w++) await sleep(60);
      if (!this.isLive(S) || S.term !== t) throw new Error('Claude Code stopped.');
      // Claude Code asks first (auto mode's "Auto mode can learn your environment: set it up?"): no
      // more Shift+Tab into its question. A card answers it; anything else shows in the terminal.
      if (!this.app.terminal.findInput(t)) {
        await sleep(400);
        if (this.app.terminal.findInput(t)) continue;
        this.readPrompt(S);
        if (S.prompt) return;
        this.cover(S);
        return;
      }
    }
    const got = footerPermission(t);
    if (got) S.permission = got;
    if (got !== mode) throw new Error(`Couldn’t switch to ${permissionLabel(mode)}.`);
  }

  // The ring, as the app's: whichever plan limit is closer to full (usage-meter's last reading), red
  // near the limit. Hover: that limit in a line; click: both.
  ringButton() {
    const top = this.topLimit();
    const share = top ? top.used / 100 : 0;
    const ns = 'http://www.w3.org/2000/svg', r = 7.5, c = 2 * Math.PI * r;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'chat-ring'); svg.setAttribute('width', '17'); svg.setAttribute('height', '17'); svg.setAttribute('viewBox', '0 0 20 20');
    const circle = (cls, dash) => {
      const el = document.createElementNS(ns, 'circle');
      Object.entries({ class: cls, cx: 10, cy: 10, r, fill: 'none', 'stroke-width': 2.6, transform: 'rotate(-90 10 10)', 'stroke-linecap': 'round', ...(dash ? { 'stroke-dasharray': `${dash} ${c}` } : {}) }).forEach(([k, v]) => el.setAttribute(k, v));
      return el;
    };
    svg.append(circle('track'));
    if (share > 0) svg.append(circle('used' + (top.used >= LIMIT_HIGH ? ' high' : ''), Math.max(1.5, share * c)));
    const b = h('button.chat-ring-btn.chat-pop-anchor', { type: 'button', 'aria-label': 'Plan usage', onclick: (e) => this.usagePop(e.currentTarget, 'toggle') }, svg); // read in a Claude Code of its own (probeUsage): fine while Claude works
    b.addEventListener('pointerenter', () => { clearTimeout(this.popTimer); this.usagePop(b); });
    b.addEventListener('pointerleave', () => this.closePopSoon());
    return b;
  }

  // A limit as it stands now: a reading taken before its reset counts as zero since.
  limit(l) {
    if (!l) return null;
    const reset = Date.parse(l.resetsAt || '');
    if (reset && reset < Date.now()) return { used: 0, resetsAt: null, reset: true };
    return { used: l.used, resetsAt: reset || null };
  }

  // The limit the ring shows: the fuller of the two (the 5-hour one on a tie).
  topLimit() {
    const u = this.usage;
    if (!u) return null;
    const all = [['5-hour limit', this.limit(u.fiveHour)], ['weekly limit', this.limit(u.weekly)]]
      .filter(([, l]) => l?.used != null).map(([name, l]) => ({ name, ...l }));
    return all.reduce((a, b) => (!a || b.used > a.used ? b : a), null);
  }

  usageTime(t, weekly) {
    const time = new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return weekly ? new Date(t).toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + time : 'at ' + time;
  }

  // ---------- pop-ups above the status line ----------
  showPop(anchor, el, { hover = false, left = false } = {}) {
    this.closePop();
    this.pop = el;
    el.classList.add('chat-pop');
    this.main.append(el);
    // Above its button, inside the conversation's part (pop-ups stay at 100%, whatever the zoom).
    const box = this.main.getBoundingClientRect(), a = anchor.getBoundingClientRect();
    const w = el.getBoundingClientRect().width;
    const x = left ? a.left - box.left - 4 : a.right - box.left - w + 4; // left: from the button's left edge (the + menu)
    el.style.left = `${Math.max(8, Math.min(box.width - w - 8, x))}px`;
    el.style.bottom = `${box.bottom - a.top + 8}px`;
    // Kept in the window (her 2026-12-17 ask, after the folder menu ran out of it): one that scrolls
    // gets no taller than the room over its button; one with side menus (it can't scroll) opens under
    // the button when it doesn't fit over it and there's more room there.
    const above = a.top - Math.max(box.top, 0) - 16, below = Math.min(box.bottom, innerHeight) - a.bottom - 16;
    if (getComputedStyle(el).overflowY !== 'visible') el.style.maxHeight = `${Math.max(80, Math.min(above, innerHeight * 0.7))}px`;
    else if (el.offsetHeight > above && below > above) { el.style.bottom = ''; el.style.top = `${a.bottom - box.top + 8}px`; }
    if (hover) {
      el.addEventListener('pointerenter', () => clearTimeout(this.popTimer));
      el.addEventListener('pointerleave', () => this.closePopSoon());
    }
  }

  // Where Chat's own part ends: the window's edge, or the panels' (or a side chat's) when they're on
  // the right (#chat stops there). Side menus that would pass it open to the left instead.
  roomRight() {
    const r = document.getElementById('chat')?.getBoundingClientRect().right;
    return Math.min(innerWidth, r > 0 ? r : innerWidth);
  }

  closePop() {
    clearTimeout(this.popTimer);
    leave(this.pop); this.pop = null;
    if (this.popKeys) { document.removeEventListener('keydown', this.popKeys, true); this.popKeys = null; }
  }
  closePopSoon() { clearTimeout(this.popTimer); this.popTimer = setTimeout(() => { if (this.pop?.classList.contains('hover')) this.closePop(); }, 250); }

  // Hover: the ring's limit in a line, as the app's tooltip; click: both limits with their bars.
  // clicked: true from /usage (opens it, or leaves it open); 'toggle' from the ring (a second click closes it).
  usagePop(anchor, clicked = false) {
    if (this.pop?.classList.contains('chat-usage')) return clicked === 'toggle' ? this.closePop() : undefined;
    if (!clicked && this.pop?.classList.contains('chat-usage-tip')) return;
    const u = this.usage;
    if (!clicked) {
      const top = this.topLimit();
      const tip = h('div.chat-usage-tip.hover', { role: 'tooltip' }, top
        ? [h('div', { text: `${Math.round(top.used)}% of ${top.name}` }),
          top.resetsAt ? h('div.chat-usage-tip-sub', { text: 'Resets ' + this.usageTime(top.resetsAt, top.name === 'weekly limit') }) : null]
        : h('div', { text: u ? 'Plan usage' : 'No usage reading yet' }));
      return this.showPop(anchor, tip, { hover: true });
    }
    const body = (u, note) => [h('div.chat-pop-head', null, h('span', { text: 'Plan usage limits' }), note ? h('span.chat-ctx-note', { text: note }) : null),
      ...(u ? [...this.limitRows(u), h('div.chat-pop-foot', { text: this.usageSource(u) })]
        : [h('div.chat-pop-foot', { text: note ? 'Asking Claude Code…' : 'No reading yet. It comes after a reply, or from Claude Code’s /usage while a conversation of this profile is open and free.' })])];
    const el = h('div.chat-usage', { role: 'dialog', 'aria-label': 'Plan usage limits' });
    // At each opening (/usage or a click on the ring): the saved reading, then a fresh one from
    // Claude Code's /usage screen, run unseen in a free conversation of this profile.
    this.usageAt = Date.now();
    // A click always asks again (her 2026-12-10 ask: "update once it's clicked"), not a reading from the last minute.
    const asking = this.refreshUsageLive(() => { if (this.pop === el) this.fillUsage(el, body(this.usage)); this.renderStatus(); }, null, true);
    el.replaceChildren(...body(u, asking ? 'Refreshing…' : ''));
    this.showPop(anchor, el); // placed with its rows, then they grow in from empty
    this.fillUsage(el, body(u, asking ? 'Refreshing…' : ''), true);
    this.refreshUsage().then(() => { if (this.pop === el) this.fillUsage(el, body(this.usage, this.usageAsking ? 'Refreshing…' : '')); });
  }

  // A reading's two limits, a bar each (the usage panel, Settings › Usage).
  limitRows(u) {
    const row = (name, l, weekly) => {
      const v = this.limit(l);
      const pct = v?.used == null ? null : Math.round(v.used);
      return h('div.chat-limit', null,
        h('div.chat-limit-line', null, h('span.chat-limit-name', { text: name }), h('span.chat-limit-reset', { text: v?.reset ? 'Reset since the last reading' : v?.resetsAt ? 'Resets ' + this.usageTime(v.resetsAt, weekly) : '' }),
          h('span.chat-limit-pct', { text: pct == null ? '—' : `${pct}%` })),
        h('div.chat-bar', null, h('i' + (pct >= LIMIT_HIGH ? '.high' : ''), { style: { width: `${pct || 0}%` } })));
    };
    return [row('5-hour limit', u.fiveHour, false), row('Weekly · all models', u.weekly, true)];
  }

  // Where the numbers come from and how old they are: an old reading says it may be behind, and why
  // there's no newer one (her 2026-12-04 report: numbers off, "without knowing why").
  usageSource(u) {
    const where = u.live ? `From Claude Code’s /usage, ${ago(u.at)}.` : `From usage-meter’s last reading in this profile, ${ago(u.at)}.`;
    if (Date.now() - u.at < 3600e3) return where + (u.live ? '' : ' It saves one after each reply.');
    return where + ' It may be behind: a fresh reading comes from Claude Code’s /usage when a conversation of this profile is open and not working.';
  }

  // A Claude Code of its own, started unseen in this window's folder just to read /usage (every
  // reading: refreshUsageLive), then closed. Nothing is sent, so it leaves no conversation.
  // Never on a folder Claude Code hasn't been trusted in: its question is left alone, and it closes.
  async probeUsage(account = '') {
    if (this.phone || this.controlled() || this.paused() || !this.defaults.connected) return false;
    if (this.probing) return this.probing;
    const run = async () => {
      const S = this.session(crypto.randomUUID());
      Object.assign(S, { probe: true, account: account || '' });
      try {
        await this.launch(S, { resume: false });
        S.usageDue = false;
        const end = Date.now() + 40e3;
        // Its box, or its trust question (then nothing is typed).
        while (Date.now() < end) {
          if (!this.isLive(S)) return false;
          if (questionOn(S.term)) return false;
          if (this.app.terminal.findInput(S.term) && S.term.term.modes.bracketedPasteMode && Date.now() - (S.term.lastData || 0) > 700) break;
          await sleep(200);
        }
        if (Date.now() >= end) return false;
        return await new Promise((res) => { if (!this.refreshUsageLive((ok) => res(!!ok), S)) res(false); });
      } catch { return false; }
      finally {
        if (S.term && this.app.terminal.owns(S.term)) this.app.terminal.remove(S.term);
        this.sessions.delete(S.id);
      }
    };
    this.probing = run().finally(() => { this.probing = null; });
    return this.probing;
  }

  // The panel's rows, the blue bars growing to their new length from the last one shown (from empty
  // at the opening) and the percentages counting with them.
  fillUsage(el, nodes, fromEmpty = false) {
    const before = fromEmpty ? [] : [...el.querySelectorAll('.chat-bar > i')].map((i) => parseFloat(i.style.width) || 0);
    el.replaceChildren(...nodes);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const bars = [...el.querySelectorAll('.chat-bar > i')], pcts = [...el.querySelectorAll('.chat-limit-pct')];
    bars.forEach((bar, k) => {
      const from = before[k] || 0, to = parseFloat(bar.style.width) || 0;
      if (from === to) return;
      bar.style.transition = 'none'; bar.style.width = `${from}%`;
      void bar.offsetWidth;
      bar.style.transition = ''; bar.style.width = `${to}%`;
      const label = pcts[k];
      if (!label || !/^\d+%$/.test(label.textContent)) return;
      const t0 = performance.now(), ms = 700;
      const step = (now) => {
        const p = Math.min(1, (now - t0) / ms), e = 1 - (1 - p) ** 3;
        label.textContent = `${Math.round(from + (to - from) * e)}%`;
        if (p < 1 && label.isConnected) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  // Free for Chat's own commands (/usage, /context): never while Chat waits (Work Remote).
  isFree(S) {
    // On the phone Chat never types its own commands into Claude Code: the PC's Chat does, once.
    return !this.phone && !this.paused() && !!S && !S.sample && !S.aside && this.isLive(S) && !S.working && !S.delivering && !S.prompt && !S.screen && !S.covered && !S.quietRun && !S.outbox?.length && !S.queue?.length && !(S.writers > 0);
  }
  // Someone is typing into its Claude Code, or a phone has just sent there (its reply under way,
  // though this window doesn't know it yet): no quiet command of Chat's now (refreshContext).
  typing(S) {
    return S.writers > 0 || Date.now() - (S.phoneAt || 0) < 4000;
  }

  // Claude Code's /usage, read off its screen and closed again (Esc); the reading is saved for its
  // profile and goes to this.usage when that's the profile shown. S: a free conversation (else one is found).
  refreshUsageLive(done, S = null, fresh = false) {
    // Never in a conversation's own Claude Code: a /usage screen left open there took her next
    // messages (her 2026-12-04 report, two stuck at "Sending…"). Always a Claude Code started unseen
    // for it (probeUsage), which reads it and closes; a reading under a minute old is used as it is.
    if (!S?.probe) {
      const account = (S ? S.account : this.usageAccount()) || '';
      const recent = this.liveReadings?.[account];
      if (!fresh && recent && !!recent.away === !!this.away && Date.now() - recent.at < 60e3) { done(true); return false; }
      // A click on the phone's meter (her ask, 2026-12-10: "add update once it's clicked"; on the phone it
      // did nothing): the PC reads it (phone.js phoneHost usage), and it comes over with the next sync.
      if (this.phone && fresh && window.cw.phone?.usage) {
        const before = this.savedUsage(account)?.at || 0;
        window.cw.phone.usage().then(async (ok) => {
          // Its sync may be under way already (phoneSync returns at once then): until the reading is here, 3 s at most.
          for (let i = 0; ok && i < 20 && (this.savedUsage(account)?.at || 0) <= before; i++) { await this.phoneSync(); await sleep(150); }
          if (ok) await this.refreshUsage();
          done(!!ok);
        }, () => done(false));
        return true;
      }
      if (this.phone || this.controlled() || this.paused() || !this.defaults.connected) return false; // the phone shows the PC's readings
      this.probeUsage(account).then((ok) => done(!!ok), () => done(false));
      return true;
    }
    // One reading at a time; asking while one is under way (a start's own, say) waits for it.
    if (this.usageAsking) { this.usageWaiting.push(done); return true; }
    if (!this.isFree(S)) return false;
    this.usageAsking = true;
    this.usageWaiting = [done];
    S.quietRun = true;
    (async () => {
      let got = null, shown = false;
      // The panel gets the reading the moment it's on the screen; backing out of the screen comes after.
      const show = () => {
        if (shown) return;
        shown = true;
        this.usageAsking = false;
        const waiting = this.usageWaiting;
        this.usageWaiting = [];
        if (got) {
          const reading = { at: Date.now(), live: true, account: S.account || '', ...got };
          (this.liveReadings ||= {})[S.account || ''] = { ...reading, away: !!this.away }; // kept here too: through Work Remote nothing is saved (away: the host's)
          this.saveUsage(S.account, reading);
          if ((S.account || '') === this.usageAccount()) this.usage = { ...reading, account: S.account || '' };
          this.renderStatus();
        }
        for (const f of waiting) { try { f(!!got); } catch (e) { console.warn('[chat] usage', e); } } // true: a reading came
      };
      try {
        const t = await this.waitForPrompt(S, { idle: true });
        if (this.typing(S)) return; // the phone began meanwhile
        await this.typeLocked(S, t, { text: '/usage' });
        const end = Date.now() + 15e3;
        while (!got && Date.now() < end) { await sleep(100); got = parseUsageScreen(rawLines(t)); }
        show();
        // Back out of the screen, a level at a time, until Claude Code's box is back.
        for (let i = 0; i < 3 && this.isLive(S); i++) {
          if (this.app.terminal.findInput(t) && !/Current session|Esc to close/.test(rawLines(t).join('\n'))) break;
          this.ptyWrite(t.ptyId, '\x1b');
          await sleep(450);
        }
      } catch (e) { this.report(e); }
      finally {
        S.quietRun = false;
        show();
        this.flush?.(S);
      }
    })();
    return true;
  }

  modelPop(anchor) {
    if (this.pop?.classList.contains('chat-models')) return this.closePop();
    // As the app's picker in a conversation: the models with their keys (1–4), Effort opening a
    // menu on the side. Live it sends /model or /effort; otherwise the choice waits for the start.
    const S = this.current?.sample ? null : this.current;
    const now = this.shownModel(S);
    // DeepSeek (Settings' provider, or a conversation on it): its models, by their IDs.
    const ds = this.providerOf(S) === 'deepseek';
    const order = ds ? DEEPSEEK_MODELS.map(([id, label, note]) => ({ alias: id, label, note })) : ['opus', 'sonnet', 'fable', 'haiku'].map(modelOf);
    const def = ds ? order[0] : modelOf(this.defaults.model || 'opus');
    const badge = (text, cls = '', ico = null) => h('span.chat-badge' + cls, null, ico ? icon(ico, 12, 2) : null, text);
    const on = (m) => (ds ? now.label === m.label : now.model?.alias === m.alias);
    const rows = order.map((m, i) => h('button.chat-menu-row', { type: 'button', title: ds ? m.note : '', onclick: () => this.pickModel(m.alias) },
      h('span.chat-menu-name', null, m.label, m === def ? badge('Default') : null, m.flag ? badge(m.flag, '', 'info') : null),
      on(m) ? icon('check', 16, 2) : h('span.chat-menu-key', { text: String(i + 1) })));
    const flyout = h('div.chat-flyout', { role: 'menu', 'aria-label': 'Effort' },
      h('div.chat-flyout-note', { text: 'Higher effort means more thorough responses, but takes longer and uses your limits faster.' }),
      EFFORTS.map(([v, l]) => h('button.chat-menu-row', { type: 'button', onclick: () => this.pickEffort(v) },
        h('span.chat-menu-name', null, l, v === 'medium' ? badge('Recommended') : null, v === 'max' ? badge('3.5× or more usage', '.warn', 'warn') : null),
        now.effort === v ? icon('check', 16, 2) : null)),
      // Ultracode (Claude Code's /effort ultracode on|off): dynamic workflows on every task, this
      // conversation only. Claude Code turns it off when another effort level is picked.
      h('div.chat-pop-sep'),
      h('button.chat-menu-row', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(now.ultracode), title: 'Dynamic workflows on every task, this conversation only', onclick: () => this.pickUltracode(!now.ultracode) },
        h('span.chat-menu-name', { text: 'Ultracode' }), h('span.chat-set-switch' + (now.ultracode ? '.on' : ''), { 'aria-hidden': 'true' })));
    const effortRow = h('button.chat-menu-row.chat-menu-sub', { type: 'button', 'aria-haspopup': 'menu' },
      h('span.chat-menu-name', { text: 'Effort' }), h('span.chat-menu-value', null, effortLabel(now.effort) || 'Default', icon('chevron-right', 15, 1.8)));
    // More models: the others Claude Code 2.1.334 takes, by their IDs (as the app lists them).
    const more = h('div.chat-flyout.chat-more-models', { role: 'menu', 'aria-label': 'More models' },
      MORE_MODELS.map((id) => h('button.chat-menu-row', { type: 'button', onclick: () => this.pickModel(id) },
        h('span.chat-menu-name', { text: modelName(id) }), now.id === id ? icon('check', 16, 2) : null)));
    const moreRow = h('button.chat-menu-row.chat-menu-sub', { type: 'button', 'aria-haspopup': 'menu' },
      h('span.chat-menu-name', { text: 'More models' }), h('span.chat-menu-value', null, icon('chevron-right', 15, 1.8)));
    // Fast mode: Claude Code's /fast, for Opus 5.5 in a running conversation.
    const live = S && this.isLive(S);
    const fastRow = live && !ds && now.model?.alias === 'opus' ? h('button.chat-menu-row', { type: 'button', title: 'Claude Code’s /fast: faster Opus 5.5 output, billed to usage credits', onclick: () => { this.closePop(); this.toggleFast(S).catch((e) => this.report(e)); } },
      h('span.chat-menu-name', null, 'Fast mode', badge('Requires usage credits', '', 'info')), S.t.meta.fast ? icon('check', 16, 2) : null) : null;
    const menu = h('div.chat-models', { role: 'menu', 'aria-label': 'Model and effort' }, rows, ds ? null : moreRow, h('div.chat-pop-sep'), effortRow, fastRow, flyout, ds ? null : more);
    const sides = ds ? [[effortRow, flyout]] : [[effortRow, flyout], [moreRow, more]];
    const openSide = (row) => {
      for (const [r, f] of sides) { f.classList.toggle('open', r === row); r.classList.toggle('open', r === row); }
      const fly = sides.find(([r]) => r === row)?.[1];
      if (!fly) return;
      const box = menu.getBoundingClientRect();
      fly.style.bottom = `${Math.max(0, box.bottom - row.getBoundingClientRect().bottom - 14)}px`;
      fly.classList.toggle('left', box.right + 6 + fly.offsetWidth > this.roomRight() - 8);
    };
    // On the way from a row to its side menu the pointer may cross other rows: they close the side
    // menu only if it stays on them a moment, as menus do.
    let closing = 0;
    const keep = () => clearTimeout(closing);
    this.phoneFlyouts(sides);
    for (const [r, f] of sides) {
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { keep(); openSide(r); } });
      r.addEventListener('click', () => { keep(); openSide(f.classList.contains('open') ? null : r); });
      f.addEventListener('pointerenter', keep);
    }
    for (const r of [...rows, fastRow].filter(Boolean)) {
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { keep(); closing = setTimeout(() => openSide(null), 400); } });
      r.addEventListener('pointerleave', keep);
    }
    this.showPop(anchor, menu);
    this.popKeys = (e) => {
      const i = Number(e.key) - 1;
      if (e.ctrlKey || e.altKey || e.metaKey || !(i >= 0 && i < order.length)) return;
      e.preventDefault(); e.stopPropagation();
      this.pickModel(order[i].alias);
    };
    document.addEventListener('keydown', this.popKeys, true);
  }

  // /fast, and why it stayed off when Claude Code says so on its screen only (screens.js fastBlocked):
  // its terminal shows, as Chat couldn't load it back. A line already on screen before isn't this one's.
  async toggleFast(S) {
    if (this.workingBlock(S)) return;
    const before = S.term ? fastBlocked(screenLines(S.term)) : null;
    // On or off by name: a bare /fast may open Claude Code's picker, unseen behind Chat.
    if (await this.command(S, S.t.meta.fast ? '/fast off' : '/fast on')) await this.watchFast(S, before);
  }
  // before: the line on screen before /fast was sent (send() does this for a typed /fast).
  async watchFast(S, before) {
    const t = S.term;
    for (const end = Date.now() + 4000; Date.now() < end && t && S.term === t; ) {
      await sleep(200);
      const why = fastBlocked(screenLines(t));
      // Claude Code writes it nowhere Chat could load it back from: its terminal shows it instead.
      if (why && why !== before) {
        if (this.isShown(S)) this.showTerminal(S);
        return;
      }
      if (S.t.meta.fast) return; // it went on
    }
  }

  async pickModel(alias) { await this.pick('model', alias, `/model ${alias}`); }
  async pickEffort(level) { await this.pick('effort', level, `/effort ${level}`); }
  async pickUltracode(on) { await this.pick('ultracode', on, `/effort ultracode ${on ? 'on' : 'off'}`); }

  // Her ask (2026-12-05): while Claude works, the model, effort and context buttons don't act
  // (a /model or /effort sent then went into its working terminal); a click says why instead.
  // Plan usage still opens: it's read in a Claude Code started for it (probeUsage), not this one.
  // ownPop: the class of the button's own pop-up, which a click still closes (the hover tip isn't it).
  busyBlock(ownPop = '') {
    const S = this.current;
    if (!S || S.sample || !this.isLive(S) || !S.working) return false;
    const c = this.pop?.classList;
    if (ownPop && c?.contains(ownPop) && !c.contains('hover')) return false;
    return this.workingBlock(S);
  }

  // Every command Chat types into Claude Code itself (/rename, /color, /fast, /exit, and the pickers'
  // /model and /effort) would interrupt Claude's turn (her ask, 2026-12-07: "rename is not usable
  // while claude is working. Add it for every slash command that would interrupt claude"): while
  // Claude works in that conversation it isn't used, and says why. What she types and sends waits
  // above the box instead (send), as before.
  workingBlock(S) {
    if (!S || S.sample || !this.isLive(S) || !S.working) return false;
    this.closePop();
    this.app.toast('Can’t be used while Claude is working.');
    return true;
  }

  async pick(what, value, slash) {
    this.closePop();
    const S = this.current?.sample ? null : this.current;
    if (this.busyBlock()) return; // the menu was open when Claude started
    if (S && (S.writers > 0 || S.rewinding)) return this.app.toast('A moment: a command is still on its way to Claude Code.');
    try {
      if (S && this.isLive(S)) { await this.command(S, slash); this.app.toast(`Sent ${slash}`); }
      else if (S) S.pending[what] = value;
      else if (this.current?.sample) this.current.pending[what] = value; // shown, never sent
      else this.choice[what] = value;
    } catch (e) { this.report(e); }
    this.renderStatus();
  }

  // What fills the context: the last /context report in this conversation; Refresh asks again.
  // /context's report drawn as the app draws it: one bar of what's in the context, a row per part,
  // what isn't loaded and the long lists (tools, skills) folded below.
  // The last breakdown at once. Chat runs /context only when she asks (her 2026-12-06 ask, as the
  // app has it: nothing typed into Claude Code behind her back): her /context in the box (asked), or
  // Refresh here. The meter's click opens it as it is.
  contextPop(anchor, asked = false, keep = false) {
    if (this.pop?.classList.contains('chat-context')) { if (!asked && !keep) return this.closePop(); }
    const S = this.current;
    const el = h('div.chat-context', { role: 'dialog', 'aria-label': 'Context' });
    const draw = (note) => el.replaceChildren(...this.contextParts(S, note, refresh).filter(Boolean)); // a missing part is null, not the text "null"
    const refresh = () => {
      const asking = this.refreshContext(S, () => { if (this.pop === el) draw(); });
      draw(asking ? 'Refreshing…' : this.contextNote(S) || 'Claude Code isn’t running.');
    };
    if (asked) refresh(); else draw('');
    this.showPop(anchor, el);
  }

  // Why it can't refresh now, if it can't ('' when it can, or there's nothing to run).
  contextNote(S) {
    if (!S || S.sample || !this.isLive(S)) return '';
    if (S.working) return 'Refreshes once Claude is done.';
    if (S.prompt || S.screen) return 'Refreshes after Claude Code’s question.';
    if (this.typing(S)) return 'Refreshes once the message is in.';
    return '';
  }

  // Types /context into the conversation's Claude Code if it's free, and calls done() when a new
  // report is in the transcript (asked while one is under way, when that one's in). Returns whether it asked.
  refreshContext(S, done) {
    if (S?.ctxAsking) { S.ctxWaiting.push(done); return true; }
    if (!S || S.sample || !this.isLive(S) || S.working || S.delivering || S.prompt || S.screen || S.quietRun || S.outbox?.length || this.typing(S)) return false;
    const before = S.t?.meta.context?.ts || '';
    S.ctxAsking = S.quietRun = true;
    S.ctxWaiting = [done];
    (async () => {
      try {
        const t = await this.waitForPrompt(S, { idle: true });
        if (this.typing(S)) return; // the phone began meanwhile (its message comes first; no /context into its turn)
        await this.typeLocked(S, t, { text: '/context' });
        const until0 = Date.now() + 30e3;
        // Read the transcript here rather than wait for the tick's (0.8 s).
        while (Date.now() < until0 && (S.t?.meta.context?.ts || '') === before) { await sleep(150); await this.pull(S); }
      } catch (e) { this.report(e); }
      finally {
        S.ctxAsking = S.quietRun = false;
        const waiting = S.ctxWaiting; S.ctxWaiting = [];
        for (const f of waiting) { try { f(); } catch (e) { console.warn('[chat] context', e); } }
        if (S === this.current) this.renderStatus();
        this.flush?.(S);
      }
    })();
    return true;
  }

  contextParts(S, note = '', refresh = null) {
    const t = S?.t;
    const used = t ? t.contextTokens() : 0;
    // A report of another model (before a /model switch) is left out: its window isn't this one's.
    const r = t ? contextReport(t.meta) : null;
    const report = r ? t.meta.context : null;
    // Right of the title: why it can't refresh, or how old the breakdown is; then Refresh.
    const said = note || (report?.ts ? `From /context, ${ago(report.ts)}` : '');
    const canAsk = refresh && note !== 'Refreshing…' && S && !S.sample && this.isLive(S);
    const head = h('div.chat-pop-head', null, h('span.chat-ctx-title', null, 'Context', r?.model ? h('span.chat-ctx-model', { text: modelName(r.model) }) : null),
      h('span.chat-ctx-side', null, said ? h('span.chat-ctx-note', { text: said }) : null,
        canAsk ? h('button.chat-ctx-refresh', { type: 'button', text: 'Refresh', title: 'Run /context in Claude Code for the breakdown', onclick: refresh }) : null));
    if (!r?.cats.length) {
      return [head, h('div.chat-ctx-total', null, h('b', { text: kTokens(used) }), ` of ${kTokens(t ? contextWindow(t.meta, this.windows(t)) : CONTEXT)} tokens`),
        report ? h('div.chat-md.chat-context-md', { html: DOMPurify.sanitize(renderMarkdown(report.text.replace(/^\s*## Context Usage\s*/, ''))) })
          : h('div.chat-pop-foot', { text: note === 'Refreshing…' ? 'Asking Claude Code for the breakdown…' : 'No breakdown yet. Refresh runs Claude Code’s /context for it.' })];
    }
    const total = r.total || CONTEXT;
    const loaded = r.cats.filter((c) => !c.deferred && !c.free && !c.buffer);
    const buffer = r.cats.find((c) => c.buffer), free = r.cats.find((c) => c.free);
    const deferred = r.cats.filter((c) => c.deferred);
    const pct = (n) => `${Math.max(0, Math.min(100, (n / total) * 100))}%`;
    const bar = h('div.chat-ctx-bar', { role: 'img', 'aria-label': `${r.usedText || kTokens(used)} of ${r.totalText || kTokens(total)} used` },
      loaded.map((c, i) => h('i', { style: { width: pct(c.tokens), background: `var(--ctx-${i % 8})` }, title: `${c.name}: ${c.text}` })),
      buffer ? h('i.buffer', { style: { width: pct(buffer.tokens) }, title: `${buffer.name}: ${buffer.text}` }) : null);
    const row = (c, dot) => h('div.chat-ctx-row' + (c.deferred ? '.muted' : ''), null, dot,
      h('span.chat-ctx-name', { text: c.name.replace(/\s*\(deferred\)$/, '') }), h('span.chat-ctx-num', { text: c.text }),
      h('span.chat-ctx-pct', { text: c.deferred ? '' : c.pct }));
    const fold = (sec) => h('details.chat-ctx-more', null,
      h('summary', null, h('span', { text: sec.title }), h('span.chat-ctx-count', { text: String(sec.rows.filter((x) => !/^and \d+ more$/i.test(x[0])).length) })),
      sec.rows.map((cells) => h('div.chat-ctx-item', null, h('span.chat-ctx-name', { text: cells[0], title: cells[0] }),
        cells.length > 2 ? h('span.chat-ctx-sub', { text: cells.slice(1, -1).filter(Boolean).join(' · ') }) : null,
        h('span.chat-ctx-num', { text: cells[cells.length - 1] }))));
    return [head,
      h('div.chat-ctx-total', null, h('span', { text: `${r.pctText || `${Math.round((r.used / total) * 100)}%`} used` }),
        h('span.chat-ctx-of', { text: `${r.usedText || kTokens(used)} / ${kTokens(total)}` })),
      bar,
      h('div.chat-ctx-rows', null, loaded.map((c, i) => row(c, h('i.chat-ctx-dot', { style: { background: `var(--ctx-${i % 8})` } }))),
        buffer ? row(buffer, h('i.chat-ctx-dot.buffer')) : null,
        free ? row(free, h('i.chat-ctx-dot.free')) : null),
      ...(deferred.length ? [h('div.chat-ctx-label', { text: 'Not loaded until Claude uses them' }),
        h('div.chat-ctx-rows', null, deferred.map((c) => row(c, h('i.chat-ctx-dot.free'))))] : []),
      r.sections.length ? h('div.chat-ctx-folds', null, r.sections.map(fold)) : null,
      // The breakdown's age is beside the title; here only that the conversation has moved on since.
      Math.abs(used - r.used) > 5000 && used ? h('div.chat-pop-foot', { text: `Now about ${kTokens(used)}.` }) : null];
  }

  // ---------- the message box ----------
  makeInput(placeholder) {
    const ta = h('textarea.chat-input', { rows: '1', placeholder, 'aria-label': 'Message', spellcheck: 'true' });
    ta.attach = []; // what goes with the message: quotes, images, files, folders (renderChips)
    // Its text's height, up to 40% of the window; a scrollbar only past that (a zoom left a pixel over, and a bar showed).
    ta.grow = () => {
      if (!ta.offsetParent) return; // not on screen (the start page's or a hidden side chat's): it measures nothing; fitted when shown
      // Measuring collapses the box for a moment, the conversation above grows, and the browser cuts
      // its scroll position to fit: put back after (the view flashed up each time a line wrapped).
      const views = [this.scroller, this.aside?.scroller, ta].filter(Boolean).map((s) => [s, s.scrollTop]);
      ta.style.height = 'auto';
      const max = innerHeight * 0.4;
      ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
      ta.style.overflowY = ta.scrollHeight > max + 1 ? 'auto' : 'hidden';
      for (const [s, top] of views) if (s.scrollTop !== top) s.scrollTop = top;
      ta.paintSlash();
    };
    // Slash commands she types (ones the "/" list knows, anywhere in it) in blue, as the Claude app
    // shows them. A textarea can't color a word: while one is there its own text goes transparent
    // (the caret and selection stay its own) and the text is drawn over it, wrapped the same.
    const mark = h('div.chat-input-mark', { 'aria-hidden': 'true' });
    mark.hidden = true;
    ta.paintSlash = () => {
      // Only what this conversation's Claude Code knows: the "/" list's (its mode's skills, not all).
      const known = () => new Set(this.slashItems(ta).flatMap((c) => [c.name, ...(c.aliases || [])]).map((n) => String(n).toLowerCase()));
      const pieces = ta.value.includes('/') && ta.offsetParent ? slashPieces(ta.value, known()) : [];
      const on = pieces.some(([cmd]) => cmd);
      ta.classList.toggle('marked', on);
      if (!on) { mark.hidden = true; return; }
      if (mark.previousSibling !== ta) ta.after(mark);
      const cs = getComputedStyle(ta);
      Object.assign(mark.style, { left: `${ta.offsetLeft}px`, top: `${ta.offsetTop}px`, width: `${ta.clientWidth}px`, height: `${ta.clientHeight}px`,
        fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, fontStyle: cs.fontStyle, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, wordSpacing: cs.wordSpacing,
        paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft, tabSize: cs.tabSize });
      const inner = h('div', { style: { transform: `translateY(${-ta.scrollTop}px)` } },
        pieces.map(([cmd, text]) => (cmd ? h('span.on', { text }) : text)), '​'); // a last empty line keeps its height
      mark.replaceChildren(inner);
      mark.hidden = false;
    };
    ta.addEventListener('scroll', () => ta.paintSlash());
    (this.boxes ||= new Set()).add(ta);
    // On the phone the keyboard's Enter mostly comes with no Enter key (Android keyboards send
    // "Unidentified", or are mid-word): the line break it puts in sends instead, as Enter does here.
    if (this.phone) {
      const breaks = (e) => e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph';
      ta.addEventListener('beforeinput', (e) => { if (breaks(e) && e.cancelable && !e.isComposing) { e.preventDefault(); this.send(ta); } });
      ta.addEventListener('input', (e) => {
        if (!breaks(e)) return;
        const at = ta.selectionStart;
        if (ta.value[at - 1] === '\n') { ta.value = ta.value.slice(0, at - 1) + ta.value.slice(at); ta.selectionStart = ta.selectionEnd = at - 1; }
        this.send(ta);
      });
    }
    ta.addEventListener('input', () => { ta.grow(); this.updateSend(ta); this.updateSlash(ta); });
    for (const ev of ['click', 'focus']) ta.addEventListener(ev, () => this.updateSlash(ta));
    ta.addEventListener('blur', () => this.closeSlash(ta));
    ta.addEventListener('keydown', (e) => {
      if (ta.slashOn && this.slashKey(ta, e)) return;
      const k = e.key.toLowerCase();
      const S = ta === this.homeInput ? null : this.sessionOfBox(ta);
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing) { e.preventDefault(); this.send(ta); }
      else if (e.key === 'Escape' && S?.prompt) { e.preventDefault(); this.cancelPrompt(S); }
      else if (e.key === 'Escape' && S?.working) { e.preventDefault(); this.stopPressed(S); } // as Stop: soon after sending, it takes the message back
      // Esc Esc on an empty box, Claude not working: Claude Code's rewind (as there), its list in the
      // terminal, as /rewind typed. Not the presses just after a stop (interrupt's escAt).
      else if (e.key === 'Escape' && S && !ta.value.trim() && !ta.attach?.length && this.isLive(S) && Date.now() - (S.escAt || 0) > 1500) {
        if (Date.now() - (ta.escAt || 0) < 800) { ta.escAt = 0; e.preventDefault(); ta.value = '/rewind'; this.send(ta); }
        else ta.escAt = Date.now();
      }
      else if (k === 'u' && e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); this.pickFiles(ta); }
      // Backspace in an empty box takes the last attachment off.
      else if (e.key === 'Backspace' && !ta.value && ta.attach.length && !e.ctrlKey) { e.preventDefault(); ta.attach.pop(); this.renderChips(ta); }
    });
    ta.addEventListener('paste', (e) => this.pasteInto(ta, e));
    return ta;
  }

  // The box: what goes with the message above the text; +, the text, Send (Stop while Claude works), the microphone.
  composer(ta) {
    ta.chips = h('div.chat-chips', { hidden: true });
    ta.sendBtn = this.sendButton(ta);
    const row = h('div.chat-compose-row', null, this.plusButton(ta), ta, ta.sendBtn,
      iconButton('mic', 'Dictate (Windows voice typing, Win+H)', () => this.dictate(ta), { cls: 'chat-btn', size: 17 }));
    ta.slashEl = h('div.chat-slash', { role: 'listbox', 'aria-label': 'Commands', hidden: true });
    const box = h('div.chat-composer', null, ta.slashEl, ta.chips, row);
    box.addEventListener('mousedown', (e) => { if (e.target === box || e.target === row) { e.preventDefault(); ta.focus(); } });
    this.dropTarget(box, ta);
    return box;
  }

  // ---------- the "/" list (commands.js): while a "/name" is being typed at the caret ----------
  // At the start of the box: every command. Mid-sentence ("I don't know yet. /call-agents ask…"):
  // skills only, which Claude Code picks up there (a skill_mention); its commands run only at the start.
  updateSlash(ta) {
    const at = ta.selectionStart, before = ta.value.slice(0, at);
    const m = document.activeElement === ta && at === ta.selectionEnd && /^\s?$/.test(ta.value.slice(at, at + 1))
      && /(^|\s)\/([\w:.-]*)$/.exec(before);
    if (!m || ta.value === ta.slashDone) return this.closeSlash(ta);
    if (!this.diskCommands || Date.now() - this.diskCommands.at > 60e3) this.loadCommands();
    const start = at - m[2].length - 1, first = !ta.value.slice(0, start).trim();
    ta.slashSpan = { start, end: at, first };
    const all = this.slashItems(ta);
    const items = matchCommands(first ? all : all.filter((c) => c.kind === 'skill'), m[2]);
    m[1] = m[2]; // the name typed so far, as below
    if (!items.length) return this.closeSlash(ta);
    if (ta.slashQuery !== m[1] || !ta.slashOn) ta.slashAt = 0;
    ta.slashQuery = m[1];
    ta.slashItems = items;
    ta.slashOn = true;
    this.renderSlash(ta);
  }

  closeSlash(ta) {
    if (!ta.slashOn) return;
    ta.slashOn = false;
    ta.slashEl.hidden = true;
    ta.slashEl.replaceChildren();
  }

  async loadCommands() {
    const at = Date.now(), account = this.settings.account, away = this.away;
    this.diskCommands = { at, list: this.diskCommands?.list || [] };
    // The modes with them: a mode changed since, in this window or another.
    try {
      const modes = await window.cw.claudeManager.load();
      if (away === this.away) { this.modes = modes; this.forgetOff(); }
    } catch { /* those loaded before stay */ }
    try {
      const list = await window.cw.chat.commands?.(account);
      if (Array.isArray(list) && account === this.settings.account) this.diskCommands = { at, list };
    } catch { /* the built-in list still shows */ }
    for (const ta of [this.input, this.homeInput]) if (ta?.slashOn) this.updateSlash(ta);
    // Skills and plugins' commands known now: drawn in blue where they were already written.
    const before = this.knownNames?.names.size;
    if (before !== undefined && this.commandNames().size !== before) {
      for (const ta of this.boxes || []) ta.paintSlash?.();
      if (this.current) this.redraw(this.current);
    }
  }

  // Chat's own (what applies here), Claude Code's, hers (this folder's, then ~/.claude's), plugins'.
  slashItems(ta) {
    const S = ta === this.input && !this.current?.sample ? this.current : null;
    const when = { rename: !!S && this.isLive(S), fork: !!S?.started, context: !!S?.started, btw: !!S?.started, clear: !!S };
    // A side chat's box: Chat's own that work there (chatUi), then Claude Code's.
    const own = ta.session ? CHAT_COMMANDS.filter((c) => ['usage', 'btw', 'clear'].includes(c.name)) : CHAT_COMMANDS.filter((c) => when[c.name] ?? true);
    const disk = (this.diskCommands?.list || []).map((c) => ({ aliases: [], term: '', ...c }));
    const off = this.offIn(ta.session || S); // a side chat's box: the side chat (its parent's mode)
    const seen = new Set();
    return [...own, ...CLAUDE_COMMANDS, ...disk.filter((c) => c.source !== 'plugin'), ...disk.filter((c) => c.source === 'plugin')]
      .filter((c) => !seen.has(c.name) && seen.add(c.name) && (c.source === 'chat' || !off.has(c.name.toLowerCase(), c.source)));
  }

  // The manager saved, replaced, renamed or deleted a mode: the "/" list and the next launch take it as it is now.
  modesChanged(modes) {
    this.modes = modes;
    this.forgetOff();
    for (const ta of this.boxes || []) ta.paintSlash?.();
    this.renderStatus();
  }

  // A running Claude Code keeps what it started with (launch); the others follow their mode.
  forgetOff() { for (const S of this.sessions.values()) if (!this.isLive(S)) S.cmdOff = null; }

  offOf(config) { return commandsOff(config, this.modes.catalog, this.modes.presets.find((p) => p.id === config.preset)); }

  // What the conversation's mode turns off (commandsOff), or the next new one's on the start page.
  // Its launch config when it has one, else its mode's; read once the modes are loaded (then the
  // "/" list and the blue in the box follow).
  offIn(S) {
    const none = { has: () => false };
    if (S?.cmdOff) return S.cmdOff;
    if (!this.modes) {
      if (!this.modesAsked) { this.modesAsked = true; this.loadModes().then(() => { for (const ta of this.boxes || []) { ta.paintSlash?.(); if (ta.slashOn) this.updateSlash(ta); } this.renderStatus(); }, () => {}); }
      return none;
    }
    const { catalog, presets } = this.modes;
    const config = (S ? S.config : this.choice.config) || (() => {
      const id = S ? S.mode || (S.started ? this.keptMode(S.id) || 'full' : '') : this.choice.mode; // as launch() picks it
      const p = presets.find((x) => x.id === id) || presets.find((x) => x.id === this.settings.mode) || presets.find((x) => x.id === 'full') || presets[0];
      return p ? presetConfig(p, catalog) : null;
    })();
    if (!config) return none;
    const off = this.offOf(config);
    if (S) S.cmdOff = off;
    return off;
  }

  renderSlash(ta) {
    const items = ta.slashItems;
    ta.slashAt = Math.max(0, Math.min(ta.slashAt || 0, items.length - 1));
    const groups = { chat: 'Work Chat', claude: 'Claude Code', project: 'This folder', user: 'Yours', plugin: 'Plugins' };
    const rows = [];
    let last = null;
    ta.slashRows = items.map((c, i) => {
      if (!ta.slashQuery && c.source !== last) { rows.push(h('div.chat-slash-group', { text: groups[c.source] || '' })); last = c.source; }
      const row = h('div.chat-slash-row', { role: 'option', title: c.desc || '' },
        h('span.chat-slash-name', { text: '/' + c.name }),
        c.hint ? h('span.chat-slash-hint', { text: c.hint }) : null,
        h('span.chat-slash-desc', { text: shortDesc(c.desc) }),
        c.term === 'always' && c.source !== 'chat' ? h('span.chat-slash-tag', { title: 'Claude Code shows this in its terminal' }, icon('terminal', 13, 1.8)) : null);
      row.addEventListener('mousedown', (e) => e.preventDefault()); // the focus stays in the box
      row.addEventListener('mousemove', () => this.setSlashAt(ta, i, false));
      row.addEventListener('click', () => this.chooseSlash(ta, c));
      rows.push(row);
      return row;
    });
    ta.slashEl.replaceChildren(...rows);
    ta.slashEl.hidden = false;
    this.setSlashAt(ta, ta.slashAt);
  }

  setSlashAt(ta, i, scroll = true) {
    ta.slashAt = i;
    ta.slashRows.forEach((r, j) => { r.classList.toggle('on', j === i); r.setAttribute('aria-selected', String(j === i)); });
    if (scroll) ta.slashRows[i]?.scrollIntoView({ block: 'nearest' });
  }

  // ↑/↓ move, Enter or Tab choose, Esc closes (and doesn't stop Claude).
  slashKey(ta, e) {
    if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return false;
    const n = ta.slashItems.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.setSlashAt(ta, (ta.slashAt + (e.key === 'ArrowDown' ? 1 : -1) + n) % n); return true; }
    if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); this.chooseSlash(ta, ta.slashItems[ta.slashAt], e.key === 'Enter'); return true; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ta.slashDone = ta.value; this.closeSlash(ta); return true; }
    return false;
  }

  // Chat's own: Chat does it. Another goes into the box ("/name ", for its arguments); Enter on one
  // that's already all there sends it.
  chooseSlash(ta, c, viaEnter = false) {
    if (!c) return;
    this.closeSlash(ta);
    const span = ta.slashSpan || { start: 0, end: ta.value.length, first: true };
    if (c.source === 'chat') {
      // Its own UI instead of text: the "/name" typed goes, the rest of what she wrote stays.
      ta.value = (ta.value.slice(0, span.start) + ta.value.slice(span.end)).trim(); ta.grow(); this.updateSend(ta);
      const ui = ta.session ? this.chatUi(c.name, ta) : null; // a side chat's: its own (chatUi)
      return ui ? ui() : this.runChatCommand(c.name, ta);
    }
    // In place of the "/name" being typed (at the start, or a skill mid-sentence), a space after it.
    const name = '/' + c.name, rest = ta.value.slice(span.end);
    const ins = name + (rest.startsWith(' ') ? '' : ' ');
    const text = ta.value.slice(0, span.start) + ins + rest;
    if (viaEnter && span.first && !rest.trim() && ta.value.trimEnd() === name) { this.send(ta); return; }
    ta.value = text; ta.slashDone = text;
    const caret = span.start + ins.length + (rest.startsWith(' ') ? 1 : 0);
    ta.grow(); ta.focus(); ta.setSelectionRange(caret, caret);
    this.updateSend(ta);
  }

  // A command typed bare (no arguments) that Chat has its own UI for: the action, else null (then it
  // goes to Claude Code, and its screen shows if it opens one: watchScreen).
  //   /model /effort /context /usage (/cost /stats) /rename (/name) /fork: as from the "/" list
  //   /fast: Fast mode (Opus 5.5)   /plugin (/plugins /marketplace): Manage plugins
  //   /mcp: + › Connectors   /add-dir: Add folder   /color: its own color menu (colorMenu)
  chatUi(name, ta) {
    const S = ta === this.input && !this.current?.sample ? this.current : null;
    const live = !!S && this.isLive(S);
    const alias = { cost: 'usage', stats: 'usage', name: 'rename', plugins: 'plugin', marketplace: 'plugin', branch: 'fork', continue: 'resume', quit: 'exit' }[name] || name;
    // Claude's last reply to the clipboard (Claude Code's /copy), in this box's conversation.
    const copyLast = (X) => { const r = X?.t?.entries.findLast((e) => e.kind === 'agent' && e.text); return r ? () => { navigator.clipboard.writeText(r.text); this.app.toast('Copied'); } : null; };
    // A side chat's box: only what's the same there (plan usage, plugins, a folder, its own fast mode);
    // /clear is another side chat. /model, /effort, /context… go to its Claude Code (its screen shows).
    const F = ta.session;
    if (F) {
      const P = this.sessions.get(F.parent);
      if (alias === 'usage') return () => this.runChatCommand('usage', ta);
      if (alias === 'plugin') return () => this.openPlugins(0);
      if (alias === 'add-dir') return () => this.pickFolder(ta);
      if (alias === 'fast' && this.isLive(F) && this.shownModel(F).model?.alias === 'opus') return () => this.toggleFast(F).catch((e) => this.report(e));
      if ((alias === 'clear' || alias === 'btw') && P) return () => this.askAside(P);
      if (alias === 'color' && this.isLive(F)) return () => this.colorMenu(F, ta);
      if (alias === 'copy') return copyLast(F);
      if (alias === 'exit') return () => this.closeAside(F); // its Claude Code ends; Search finds it later
      return null;
    }
    if (['model', 'effort', 'context', 'usage'].includes(alias)) return () => this.runChatCommand(alias, ta);
    if (alias === 'rename' && live) return () => this.runChatCommand('rename', ta);
    if (alias === 'fork' && S?.started) return () => this.runChatCommand('fork', ta);
    if (alias === 'fast' && live && this.shownModel(S).model?.alias === 'opus') return () => this.toggleFast(S).catch((e) => this.report(e));
    if (alias === 'plugin') return () => this.openPlugins(0);
    if (alias === 'add-dir') return () => this.pickFolder(ta);
    if (alias === 'color' && live) return () => this.colorMenu(S, ta);
    if (alias === 'copy') return copyLast(S);
    if (alias === 'exit' && S) return () => this.exitClaude(S).catch((e) => this.report(e));
    if (alias === 'resume') return () => this.openSearch(); // conversations are picked up from Chat's list
    if (alias === 'mcp') {
      const plus = ta.closest('.chat-home-box, .chat-composer')?.querySelector('.chat-btn.chat-pop-anchor');
      if (!plus) return null;
      return () => { this.plusMenu(plus, ta); [...(this.pop?.querySelectorAll('.chat-menu-sub') || [])].find((r) => r.textContent.includes('Connectors'))?.click(); };
    }
    return null;
  }

  runChatCommand(name, ta) {
    const S = ta === this.input && !this.current?.sample ? this.current : null;
    const near = (sel) => ta.closest('.chat-home, .chat-foot')?.querySelector(sel) || document.querySelector(`#chat ${sel}`);
    const model = () => near('.chat-model:not(.chat-perm)');
    if (S && ['model', 'effort', 'context'].includes(name) && this.busyBlock()) return;
    if (name === 'model') return model() && this.modelPop(model());
    if (name === 'effort') {
      if (!model()) return;
      this.modelPop(model());
      return [...(this.pop?.querySelectorAll('.chat-menu-sub') || [])].find((r) => r.textContent.startsWith('Effort'))?.click();
    }
    if (name === 'context') return near('.chat-ctx') ? this.contextPop(near('.chat-ctx'), true) : this.app.toast('Nothing in the context yet.');
    if (name === 'usage') return near('.chat-ring-btn') ? this.usagePop(near('.chat-ring-btn'), true) : this.app.toast('No usage reading yet.');
    if (name === 'rename' && S) return this.renameConversation(S);
    if (name === 'fork' && S) return this.forkAll(S);
    if (name === 'btw' && S) return this.askAside(S);
    if (name === 'clear') { this.choice.mode = ''; this.choice.config = null; this.newConversation(); }
  }

  plusButton(ta) {
    return iconButton('plus', 'Add files, a folder, connectors or plugins', (e, b) => this.plusMenu(b, ta), { cls: 'chat-btn.chat-pop-anchor', size: 18 });
  }

  sendButton(ta) {
    // As the app's: ↵ with no fill, before the microphone; gone while there's nothing to send; a square while Claude works.
    const b = h('button.icon-btn.chat-btn.chat-send', { type: 'button', disabled: true, hidden: true, title: 'Send (Enter)', 'aria-label': 'Send' }, icon('corner-down-left', 17, 1.9), h('span.chat-stop-mark'));
    b.addEventListener('mousedown', (e) => e.preventDefault()); // the focus stays in the box
    b.addEventListener('click', () => (b.classList.contains('stop') ? this.stopPressed(this.sessionOfBox(ta)) : this.send(ta)));
    return b;
  }

  // Stop. Pressed soon after she sent, before Claude has written anything, it takes the message
  // back, as Esc or Ctrl+C does then in Claude Code: Claude Code drops the turn and puts the
  // message back in its own box; Chat moves it to its box and off the conversation. Later, or if
  // Claude Code kept the turn, it only stops.
  stopPressed(S) {
    if (!S || S.sample) return;
    // A ring turns around the square until Claude Code has stopped (updateSend): pressed, not stuck.
    S.stopAt = Date.now(); this.updateSend(this.boxOf(S));
    const TAKE_BACK = 10e3;
    const soon = Date.now() - (S.turnAt || 0) < TAKE_BACK;
    const replied = () => {
      const i = S.t.entries.findLastIndex((e) => e.kind === 'user' && !e.mid);
      return i >= 0 && S.t.entries.slice(i + 1).some((e) => ['agent', 'thinking', 'tool'].includes(e.kind) && this.localTime(e.ts) >= (S.turnAt || 0) - 2000);
    };
    if (!soon || replied() || S.queue?.length || S.rewinding || !this.defaults.connected) return this.interrupt(S);
    this.takeBack(S).catch((e) => this.report(e));
  }

  async takeBack(S) {
    // What she sent, with its images and files: the outbox copy, or (Claude Code had written it, so
    // settle dropped that) the last one sent this turn. Rebuilt from the transcript instead, an
    // image came back as the text "[Image #30]" and was sent so (her 2.6.10 test).
    const sent = S.outbox.at(-1) || (S.lastSent && S.lastSent.at >= (S.turnAt || 0) - 1000 ? S.lastSent : null);
    const t = S.term;
    const term = this.app.terminal;
    S.rewinding = true;
    try {
      this.interrupt(S);
      // Claude Code's box again, holding her message if it took it back.
      const box = await until(() => { const b = this.isLive(S) && term.findInput(t); return b && !b.empty ? b : null; }, 3000);
      const typed = box ? this.boxText(t).trim() : '';
      if (!typed) return; // Claude Code kept the turn: a plain stop
      await term.clearAll(t);
      // Off the conversation: her message and the turn's Working… Read first, so a message Claude
      // Code wrote but Chat hadn't read yet goes too; one written later still goes (dropTaken).
      await this.pull(S).catch(() => {});
      const last = blocks(S.t.entries).filter(isPrompt).at(-1);
      const mine = last && this.localTime(last.ts) >= (S.turnAt || 0) - 2000 ? last : null;
      if (mine) { S.hold = mine.uuid; S.t.rewindTo(mine.uuid); }
      else S.takenAt = S.turnAt || Date.now();
      this.unsend(S, sent);
      S.working = S.delivering = false;
      S.awaiting = false;
      // To Chat's box: what she sent (with its images and files), else her message as the transcript
      // has it, else the text in Claude Code's box (less its prompt mark and indent).
      const into = this.boxOf(S);
      if (sent === S.lastSent) S.lastSent = null; // once
      // Without her copy: the text only; Claude Code's "[Image #n]" labels aren't images, so they don't go back as words.
      const text = () => (mine ? promptText(mine) : typed.replace(/^[❯>]\s?/, '').replace(/\n {2}/g, '\n')).replace(/\[Image #\d+\]\s?/g, '');
      if (sent) this.putBackTo(S, sent);
      else if (S !== this.current && !S.aside) S.draft = { value: text(), attach: [] };
      else { into.value = text(); into.grow?.(); }
      if (S === this.current || S.aside) into.focus();
      // The turn is gone: the view isn't held on it any more, it goes to the end (her ask).
      if (this.pinned === S) this.pinned = null;
      if (S === this.current) { this.stick = true; requestAnimationFrame(() => this.toBottom()); }
    } finally { S.rewinding = false; this.redraw(S); this.updateSend(this.boxOf(S)); }
  }

  // The conversation a box writes to: the conversation shown, or its side chat (each has its own box).
  sessionOfBox(ta) { return ta.session || (ta === this.input ? this.current : null); }
  boxOf(S) { return S?.aside ? S.box : this.input; }

  // Send when there's something to send; while Claude works it queues, and with nothing to send it stops.
  updateSend(ta) {
    const b = ta.sendBtn;
    if (!b) return;
    const S = this.sessionOfBox(ta);
    const has = !!ta.value.trim() || ta.attach.some((a) => a.kind !== 'folder');
    const working = !!S && !S.sample && !!(S.working || S.delivering);
    const stop = working && !has;
    b.classList.toggle('stop', stop);
    b.classList.toggle('stopping', stop && Date.now() - (S.stopAt || 0) < 15e3); // stopPressed
    b.disabled = b.hidden = !stop && !has;
    b.title = stop ? 'Stop (Esc)' : working ? 'Queue: it goes when Claude is done (Enter)' : 'Send (Enter)';
    b.setAttribute('aria-label', stop ? 'Stop' : working ? 'Queue' : 'Send');
  }

  // ---------- what goes with a message: quotes, images, files, folders ----------
  addAttach(ta, item) {
    if (item.kind !== 'quote' && ta.attach.some((a) => a.kind === item.kind && a.path && a.path === item.path)) return;
    ta.attach.push(item);
    this.renderChips(ta);
  }

  renderChips(ta) {
    requestAnimationFrame(() => ta.paintSlash?.()); // the chips above move the text: its blue command follows
    const chip = (a) => {
      const remove = iconButton('x', 'Remove', () => { ta.attach = ta.attach.filter((x) => x !== a); if (a.src?.startsWith('blob:')) URL.revokeObjectURL(a.src); this.renderChips(ta); ta.focus(); }, { cls: 'chat-chip-x', size: 13 });
      // A quote: its start in quotes, "With reply" when her reply goes with it (the whole of both on hover).
      if (a.kind === 'quote') return h('span.chat-chip.quote', { title: a.reply ? `${a.text}\n\n${a.reply}` : a.text }, icon('reply', 15, 1.8),
        h('span.chat-chip-text', { text: `“${shorten(a.text, 120)}”` }), a.reply ? h('button.chat-chip-badge', { type: 'button', text: 'With reply', title: 'Show the quote and your reply, to change it', onclick: (e) => { e.stopPropagation(); this.showQuote(a, ta); } }) : null, remove);
      if (a.kind === 'image') return h('span.chat-chip.image', { title: a.path || a.name }, a.src ? h('img', { src: a.src, alt: '' }) : icon('image', 14, 1.8), h('span.chat-chip-text', { text: a.name }), remove);
      return h('span.chat-chip', { title: a.path }, icon(a.kind === 'folder' ? 'folder' : 'file', 14, 1.8), h('span.chat-chip-text', { text: a.name }), remove);
    };
    ta.chips.replaceChildren(...ta.attach.map(chip));
    ta.chips.hidden = !ta.attach.length;
    this.updateSend(ta);
  }

  // A pasted image (a screenshot, an image copied from a page) attaches; text pastes as text.
  pasteInto(ta, e) {
    const d = e.clipboardData;
    if (!d || d.getData('text/plain')) return;
    const files = [...d.files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) this.addAttach(ta, { kind: 'image', name: f.name && f.name !== 'image.png' ? f.name : 'Pasted image', blob: f, src: URL.createObjectURL(f) });
  }

  // Files and folders dropped on the box (from Explorer or Work's Files).
  dropTarget(box, ta) {
    const has = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    box.addEventListener('dragover', (e) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; box.classList.add('drop'); });
    box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('drop'); });
    box.addEventListener('drop', async (e) => {
      box.classList.remove('drop');
      if (!has(e)) return;
      e.preventDefault(); e.stopPropagation();
      await this.addFiles(ta, [...e.dataTransfer.files]);
      ta.focus();
    });
  }

  // Images attach as images; other files as @mentions Claude Code reads; folders are added to the session.
  async addFiles(ta, files) {
    // Through Work Remote, Claude Code runs on the host: images go to it as pasted ones do; this PC's
    // other files are uploaded into the host's workspace folder first, and attached from there.
    if (this.away) {
      const images = files.filter((f) => f.type?.startsWith('image/') || IMAGE_FILE.test(f.name || ''));
      for (const f of images) this.addAttach(ta, { kind: 'image', name: f.name || 'Image', blob: f, src: URL.createObjectURL(f) });
      const folder = this.app.workspace;
      for (const f of files.filter((f) => !images.includes(f))) {
        let local = '';
        try { local = window.cw.fs.pathForFile(f); } catch {}
        if (!local || !folder) { this.app.toast('This file can’t be uploaded to the host.'); continue; }
        try {
          const path = await this.app.remote.uploadTo(local, folder);
          this.addAttach(ta, { kind: 'file', name: folderName(path), path });
        } catch (error) { this.app.toast(error.message); }
      }
      return;
    }
    // On the phone: pictures go to the PC as pasted ones do (chat:image when sent); other files are
    // uploaded into the folder on the PC first, and attached from there (as through Work Remote).
    if (this.phone) {
      for (const f of files) {
        if (f.type?.startsWith('image/') || IMAGE_FILE.test(f.name || '')) { this.addAttach(ta, { kind: 'image', name: f.name || 'Image', blob: f, src: URL.createObjectURL(f) }); continue; }
        if (!this.app.workspace || !this.app.phoneUI) { this.app.toast('This file can’t go to the PC.'); continue; }
        try {
          const path = await this.app.phoneUI.upload(f, this.app.workspace);
          this.addAttach(ta, { kind: 'file', name: folderName(path), path });
        } catch (error) { this.app.toast(error.message); }
      }
      return;
    }
    const paths = files.map((f) => { try { return window.cw.fs.pathForFile(f); } catch { return ''; } });
    const kinds = await window.cw.fs.kinds(paths.filter(Boolean)).catch(() => []);
    let k = 0;
    files.forEach((f, i) => {
      const path = paths[i];
      if (!path) return;
      const kind = kinds[k++];
      if (!kind) return;
      const name = folderName(path);
      if (kind === 'dir') this.addAttach(ta, { kind: 'folder', name, path });
      else if (IMAGE_FILE.test(path)) this.addAttach(ta, { kind: 'image', name, path, src: URL.createObjectURL(f) });
      else this.addAttach(ta, { kind: 'file', name, path });
    });
  }

  pickFiles(ta) {
    const pick = h('input', { type: 'file', multiple: true, style: { display: 'none' } });
    pick.addEventListener('change', async () => { await this.addFiles(ta, [...pick.files]); pick.remove(); ta.focus(); });
    document.body.append(pick);
    pick.click();
  }

  async pickFolder(ta) {
    if (this.away) return this.app.toast('Through Work Remote, Claude Code works in the host’s shared folder.');
    const path = await window.cw.fs.pickFolder().catch(() => null);
    if (path) this.addAttach(ta, { kind: 'folder', name: folderName(path), path });
    ta.focus();
  }

  // The + menu: files and photos, a folder, the commands, and Claude Code's plugins and MCP servers.
  plusMenu(anchor, ta) {
    if (this.pop?.classList.contains('chat-plus-menu')) return this.closePop();
    const S = ta === this.input ? this.current : null;
    const row = (ico, label, key, action) => h('button.chat-menu-row', { type: 'button', role: 'menuitem', onclick: () => { this.closePop(); action(); } },
      h('span.chat-menu-name', null, icon(ico, 16, 1.7), label), key ? h('span.chat-menu-key', { text: key }) : null);
    const subRow = (ico, label) => h('button.chat-menu-row.chat-menu-sub', { type: 'button', 'aria-haspopup': 'menu' },
      h('span.chat-menu-name', null, icon(ico, 16, 1.7), label), h('span.chat-menu-value', null, icon('chevron-right', 15, 1.8)));
    // Connectors and Plugins: cards of their own, as the app's (never Claude Code's screens).
    const connRow = subRow('plug', 'Connectors'), plugRow = subRow('puzzle', 'Plugins');
    const connFly = h('div.chat-flyout.chat-conn-fly', { role: 'menu', 'aria-label': 'Connectors' });
    const plugFly = h('div.chat-flyout.chat-plug-fly', { role: 'menu', 'aria-label': 'Plugins' });
    const plain = [
      row('paperclip', 'Add files or photos', 'Ctrl+U', () => this.pickFiles(ta)),
      row('folder-plus', 'Add folder', '', () => this.pickFolder(ta)),
      row('slash', 'Slash commands', '/', () => { if (!ta.value.startsWith('/')) { ta.value = '/' + ta.value; ta.grow(); } ta.focus(); ta.setSelectionRange(1, 1); ta.dispatchEvent(new Event('input')); }),
    ];
    const menu = h('div.chat-plus-menu', { role: 'menu', 'aria-label': 'Add' },
      plain[0], plain[1], h('div.chat-pop-sep'), plain[2], connRow, plugRow, connFly, plugFly);
    this.sideMenus(menu, [[connRow, connFly, () => this.fillConnectors(connFly)], [plugRow, plugFly, () => this.fillPlugins(plugFly, ta)]], plain);
    this.showPop(anchor, menu, { left: true });
  }

  // Side menus in a pop-up: a row opens its flyout on hover or click (fill draws it then); on the
  // way there the pointer may cross other rows, which close it only if it stays a moment.
  sideMenus(menu, sides, others) {
    // Level with its row, moved down if it would run past the window's top (it grows as it fills).
    const place = (row, fly) => {
      if (!fly.classList.contains('open')) return;
      const box = menu.getBoundingClientRect();
      let bottom = Math.max(0, box.bottom - row.getBoundingClientRect().bottom - 14);
      fly.style.bottom = `${bottom}px`;
      const over = 8 - fly.getBoundingClientRect().top;
      if (over > 0) fly.style.bottom = `${Math.max(box.height - innerHeight + 16, bottom - over)}px`;
      fly.classList.toggle('left', box.right + 6 + fly.offsetWidth > this.roomRight() - 8);
    };
    const open = (row) => {
      for (const [r, f, fill] of sides) {
        const on = r === row;
        const filling = on && !f.classList.contains('open') ? fill?.() : null;
        f.classList.toggle('open', on); r.classList.toggle('open', on);
        if (filling) Promise.resolve(filling).then(() => place(r, f));
      }
      const side = sides.find(([r]) => r === row);
      if (side) place(side[0], side[1]);
    };
    let closing = 0;
    const keep = () => clearTimeout(closing);
    this.phoneFlyouts(sides);
    for (const [r, f] of sides) {
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { keep(); open(r); } });
      r.addEventListener('click', () => { keep(); open(f.classList.contains('open') ? null : r); });
      f.addEventListener('pointerenter', keep);
    }
    for (const r of others) {
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { keep(); closing = setTimeout(() => open(null), 400); } });
      r.addEventListener('pointerleave', keep);
    }
    return open;
  }

  // On the phone a side menu opens under its row, inside its menu (phone.css): there's no room
  // beside it (her report, 2026-12-06: the model menu's second panel opened off the screen's edge).
  // A tap there is no hover, so only a tap opens or closes it.
  phoneFlyouts(sides) {
    if (this.phone) for (const [row, fly] of sides) row.after(fly);
  }

  // ---------- Connectors and Plugins: Claude Code's MCP servers and plugins, as cards ----------
  // Their switches change Claude Code's own settings (chat-plugins.cjs), so they apply wherever
  // Claude Code runs, from its next session.
  async fillConnectors(fly) {
    const note = h('div.chat-flyout-note', { text: 'On or off in this folder. New conversations use it.' });
    fly.replaceChildren(h('div.chat-flyout-note', { text: 'Loading…' }));
    let list;
    try { list = await window.cw.chat.servers(this.settings.account); } catch (e) { fly.replaceChildren(h('div.chat-flyout-note', { text: String(e.message || e) })); return; }
    if (!list.length) return fly.replaceChildren(h('div.chat-flyout-note', { text: 'No MCP servers are set up for this folder or for you.' }));
    fly.replaceChildren(...list.map((s) => {
      const sw = h('input.chat-set-switch', { type: 'checkbox', role: 'switch', 'aria-label': s.name });
      sw.checked = s.enabled;
      sw.onchange = async () => {
        try { await window.cw.chat.server(this.settings.account, s.name, sw.checked); }
        catch (e) { sw.checked = !sw.checked; this.report(e); }
      };
      return h('label.chat-menu-row.chat-conn-row', null,
        h('span.chat-perm-text', null, h('span', { text: s.name }), h('span.chat-perm-note', { text: [SCOPES[s.scope] || s.scope, s.detail].filter(Boolean).join(' · ') })), sw);
    }), h('div.chat-pop-sep'), note);
  }

  // Her installed plugins, cached a minute (Claude Code's list takes about a second).
  async installedPlugins(fresh = false) {
    const account = this.settings.account, c = this.pluginCache;
    if (!fresh && c?.account === account && Date.now() - c.at < 60e3) return c.list;
    const list = await window.cw.chat.plugins(account);
    this.pluginCache = { account, at: Date.now(), list };
    return list;
  }

  async fillPlugins(fly, ta) {
    const search = h('input.chat-plug-search', { placeholder: 'Search plugins', spellcheck: 'false' });
    const rows = h('div.chat-plug-rows');
    const skillsFly = h('div.chat-flyout.chat-skills-fly', { role: 'menu', 'aria-label': 'Skills' });
    const manage = h('button.chat-menu-row', { type: 'button', onclick: () => { this.closePop(); this.openPlugins(0); } }, h('span.chat-menu-name', null, icon('puzzle', 16, 1.7), 'Manage plugins'));
    const browse = h('button.chat-menu-row', { type: 'button', onclick: () => { this.closePop(); this.openPlugins(1); } }, h('span.chat-menu-name', null, icon('plus', 16, 1.7), 'Browse plugins'));
    fly.replaceChildren(search, rows, h('div.chat-pop-sep'), manage, browse, skillsFly);
    rows.replaceChildren(h('div.chat-flyout-note', { text: 'Loading…' }));
    if (!this.diskCommands) this.loadCommands();
    let installed;
    try { installed = (await this.installedPlugins()).filter((p) => p.enabled); }
    catch (e) { rows.replaceChildren(h('div.chat-flyout-note', { text: String(e.message || e) })); return; }
    const skillsOf = (p) => (this.diskCommands?.list || []).filter((c) => c.source === 'plugin' && c.plugin === p.name);
    const insert = (c) => {
      this.closePop();
      ta.value = `/${c.name} ` + ta.value.replace(/^\/\S*\s?/, ''); ta.grow();
      ta.focus(); ta.setSelectionRange(c.name.length + 2, c.name.length + 2);
      this.updateSend(ta);
    };
    const showSkills = (row, p, list) => {
      for (const r of rows.children) r.classList.toggle('open', r === row);
      skillsFly.replaceChildren(...(list.length ? list.map((c) => h('button.chat-skill', { type: 'button', onclick: () => insert(c) },
        h('span.chat-skill-name', { text: c.name.split(':').pop() }), c.desc ? h('span.chat-skill-desc', { text: c.desc }) : null))
        : [h('div.chat-flyout-note', { text: `${p.name} has no skills or commands to call; it works on its own (hooks, agents or tools).` })]));
      if (this.phone) row.after(skillsFly);
      skillsFly.classList.add('open');
      // Its bottom level with the Plugins card's, as the app's: never reaching up to the window's top
      // when the menu opens mid-window (the start page).
      const box = fly.getBoundingClientRect();
      const bottom = 0;
      skillsFly.style.bottom = `${bottom}px`;
      const over = 8 - skillsFly.getBoundingClientRect().top; // kept inside the window
      if (over > 0) skillsFly.style.bottom = `${bottom - over}px`;
      skillsFly.classList.toggle('left', box.right + 6 + 340 > this.roomRight() - 8);
    };
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      // Those with skills or commands to call, as the app lists them; the rest are in Manage plugins.
      const all = installed.map((p) => ({ p, list: skillsOf(p) })).filter(({ list }) => list.length);
      const shown = all.filter(({ p, list }) => !q || p.name.toLowerCase().includes(q) || list.some((c) => c.name.toLowerCase().includes(q)));
      skillsFly.classList.remove('open');
      if (!shown.length) return rows.replaceChildren(h('div.chat-flyout-note', { text: all.length ? 'No plugin matches.' : 'No plugin with skills is on. Browse plugins to add some.' }));
      rows.replaceChildren(...shown.map(({ p, list }) => {
        const r = h('button.chat-menu-row.chat-plug-row', { type: 'button' },
          h('span.chat-menu-name', null, icon('puzzle', 16, 1.7), h('span.chat-perm-text', null, h('span', { text: p.name }),
            h('span.chat-perm-note', { text: list.length === 1 ? '1 skill' : `${list.length} skills` }))),
          icon('chevron-right', 15, 1.8));
        r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') showSkills(r, p, list); });
        r.addEventListener('click', () => showSkills(r, p, list));
        return r;
      }));
    };
    search.addEventListener('input', draw);
    search.addEventListener('keydown', (e) => e.stopPropagation());
    for (const r of [manage, browse]) r.addEventListener('pointerenter', () => { skillsFly.classList.remove('open'); for (const x of rows.children) x.classList.remove('open'); });
    draw();
    if (!this.phone) requestAnimationFrame(() => search.focus()); // on the phone it would bring up the keyboard
  }

  // Manage (0) and Browse (1): a dialog as Settings is, over the conversation.
  async openPlugins(tab = 0) {
    this.closePop();
    const account = this.settings.account;
    const changed = () => { this.pluginCache = null; this.diskCommands = null; this.loadCommands(); };
    const busy = (btn, text) => { btn.disabled = true; btn.textContent = text; };
    const pane = h('div.chat-set-pane');
    const nav = h('nav.chat-set-nav');
    const note = (text) => h('div.chat-set-empty', { text });
    const installedPane = async () => {
      pane.replaceChildren(h('div.chat-set-title', { text: 'Installed plugins' }), note('Loading…'));
      let list;
      try { list = await this.installedPlugins(true); } catch (e) { pane.replaceChildren(h('div.chat-set-title', { text: 'Installed plugins' }), note(String(e.message || e))); return; }
      if (this.plugTab !== 0) return;
      pane.replaceChildren(h('div.chat-set-title', { text: 'Installed plugins' }),
        h('div.chat-set-lead', { text: 'Switching one on or off applies wherever Claude Code runs, from its next conversation.' }),
        ...(list.length ? list.map((p) => {
          const sw = h('input.chat-set-switch', { type: 'checkbox', role: 'switch', 'aria-label': p.name });
          sw.checked = p.enabled;
          sw.onchange = async () => {
            sw.disabled = true;
            try { await window.cw.chat.plugin(account, sw.checked ? 'enable' : 'disable', p.id); p.enabled = sw.checked; changed(); }
            catch (e) { sw.checked = !sw.checked; this.report(e); } finally { sw.disabled = false; }
          };
          const remove = h('button.btn.chat-set-btn', { type: 'button', text: 'Uninstall', onclick: async () => {
            const ok = await this.app.choose({ title: `Uninstall ${p.name}?`, text: 'Claude Code removes it for every conversation. You can install it again from Browse.', buttons: ['Cancel', 'Uninstall'] });
            if (ok !== 1) return;
            busy(remove, 'Uninstalling…'); sw.disabled = true;
            try { await window.cw.chat.plugin(account, 'uninstall', p.id); changed(); installedPane(); }
            catch (e) { this.report(e); remove.disabled = false; remove.textContent = 'Uninstall'; sw.disabled = false; }
          } });
          // Claude Code's built-in ones can be switched off, not uninstalled.
          const builtin = p.marketplace === 'builtin';
          const version = p.version && p.version !== 'unknown' ? `v${p.version}` : '';
          return h('div.chat-set-row.chat-plug-item', null,
            h('span.chat-set-text', null, h('span.chat-set-label', { text: p.name }),
              h('span.chat-set-note', { text: [builtin ? 'Built into Claude Code' : p.marketplace, version].filter(Boolean).join(' · ') }),
              p.description ? h('span.chat-set-note.chat-plug-desc', { text: p.description }) : null),
            h('span.chat-plug-actions', null, builtin ? null : remove, sw));
        }) : [note('No plugins yet. Browse to add one.')]));
    };
    const browsePane = async () => {
      const search = h('input.chat-set-input.chat-plug-find', { placeholder: 'Search plugins', spellcheck: 'false' });
      const list = h('div.chat-plug-list');
      pane.replaceChildren(h('div.chat-set-title', { text: 'Browse plugins' }), search, list);
      list.replaceChildren(note('Loading…'));
      let all;
      try { all = await window.cw.chat.pluginsAvailable(account); } catch (e) { list.replaceChildren(note(String(e.message || e))); return; }
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        const hits = all.filter((p) => !q || `${p.name} ${p.title} ${p.description} ${p.category}`.toLowerCase().includes(q));
        const shown = hits.slice(0, 120);
        list.replaceChildren(...(shown.length ? shown.map((p) => {
          const btn = h('button.btn.chat-set-btn', { type: 'button', text: p.installed ? 'Installed' : 'Install', disabled: p.installed, onclick: async () => {
            busy(btn, 'Installing…');
            try { await window.cw.chat.plugin(account, 'install', p.id); p.installed = true; btn.textContent = 'Installed'; changed(); this.app.toast(`${p.title || p.name} is installed. New conversations have it.`); }
            catch (e) { this.report(e); btn.disabled = false; btn.textContent = 'Install'; }
          } });
          return h('div.chat-set-row.chat-plug-item', null,
            h('span.chat-set-text', null, h('span.chat-set-label', { text: p.title || p.name }),
              h('span.chat-set-note', { text: [p.marketplace, p.category].filter(Boolean).join(' · ') }),
              p.description ? h('span.chat-set-note.chat-plug-desc', { text: p.description }) : null),
            btn);
        }) : [note(all.length ? 'No plugin matches.' : 'No marketplaces yet. Add one in Claude Code with /plugin.')]),
        hits.length > shown.length ? note(`${hits.length - shown.length} more: search to narrow the list.`) : null);
      };
      search.addEventListener('input', draw);
      draw();
      search.focus();
    };
    const sections = [['Installed', installedPane], ['Browse', browsePane]];
    const show = (i) => {
      this.plugTab = i;
      nav.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j));
      pane.scrollTop = 0;
      sections[i][1]();
    };
    sections.forEach(([title], i) => nav.append(h('button.chat-set-tab', { type: 'button', text: title, onclick: () => show(i) })));
    const box = h('div.prompt-box.chat-set', { role: 'dialog', 'aria-label': 'Plugins' },
      h('div.chat-set-side', null, h('div.chat-set-heading', { text: 'Plugins' }), nav), pane,
      iconButton('x', 'Close', () => done(), { cls: 'chat-set-close', size: 16 }));
    const overlay = h('div.prompt-overlay.chat-set-overlay', null, box);
    const watch = this.placeDialog(box);
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } };
    const done = () => { if (this.dialog?.box === box) this.dialog = null; watch.disconnect(); leave(overlay); document.removeEventListener('keydown', key, true); this.plugTab = null; };
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(); });
    document.addEventListener('keydown', key, true);
    document.body.append(overlay);
    show(tab);
    box.tabIndex = -1; if (tab === 0) box.focus();
    this.dialog = { kind: 'plugins', box, close: done, show, section: () => this.plugTab || 0 };
  }

  // A dialog in the very middle of the whole window (title bar, sidebar and right side included: they're
  // its background), kept there as the window is resized. It never covers the title bar, which stays
  // free to drag the window. Returns the watcher to disconnect.
  placeDialog(box) {
    const place = () => {
      const w = box.offsetWidth, ht = box.offsetHeight, m = 16;
      const bar = document.body.classList.contains('bars-hidden') ? 0 : document.getElementById('titlebar')?.offsetHeight || 0;
      box.style.left = `${Math.round(Math.max(m, (innerWidth - w) / 2))}px`;
      box.style.top = `${Math.round(Math.max(bar + m, (innerHeight - ht) / 2))}px`;
    };
    const watch = new ResizeObserver(place);
    watch.observe(document.body); watch.observe(box);
    return watch;
  }

  // A conversation started without a message (for Claude Code's own screens, before she writes).
  startEmpty() {
    const S = this.session(crypto.randomUUID());
    S.mode = this.choice.mode || this.settings.mode;
    S.config = this.choice.config || null;
    S.pending = { model: this.choice.model || undefined, effort: this.choice.effort || undefined, permission: this.choice.permission || undefined, ultracode: this.choice.ultracode || undefined };
    this.choice = { mode: '', model: '', effort: '', permission: '' };
    S.loaded = true;
    this.keepView();
    this.app.browser.began(S.id);
    this.current = S;
    this.showDraft(S);
    this.el.classList.remove('is-empty');
    this.render(); this.renderSide();
    return S;
  }

  makeHome() {
    this.greet = h('h1');
    this.homeModel = h('span.chat-home-model');
    this.homeMode = h('span');
    const ta = this.homeInput;
    ta.chips = h('div.chat-chips', { hidden: true });
    ta.sendBtn = this.sendButton(ta);
    ta.slashEl = h('div.chat-slash', { role: 'listbox', 'aria-label': 'Commands', hidden: true });
    const box = h('div.chat-home-box', null, ta.slashEl, ta.chips, ta,
      h('div.chat-home-row', null,
        this.plusButton(ta),
        h('span.grow'),
        ta.sendBtn,
        iconButton('mic', 'Dictate (Windows voice typing, Win+H)', () => this.dictate(ta), { cls: 'chat-btn', size: 17 })));
    box.addEventListener('mousedown', (e) => { if (e.target === box) { e.preventDefault(); ta.focus(); } });
    this.dropTarget(box, ta);
    const folder = h('button', { type: 'button', title: 'The folder Claude Code starts in: another one opens its own Work window', onclick: (e) => this.folderMenu(e.currentTarget) },
      icon('folder', 15, 1.6), h('span', { text: folderName(this.app.workspace) || 'Project or folder' }), icon('chevron-down', 13, 1.8));
    const mode = h('button', { type: 'button', title: 'The Claude Code manager mode it starts in', onclick: (e) => this.modeMenu(e.currentTarget, (id) => { this.choice.mode = id; this.choice.config = null; this.renderStatus(); }) },
      icon('sliders', 15, 1.6), this.homeMode, icon('chevron-down', 13, 1.8));
    // The Claude Code profile new conversations start in (her ask: claude and claudee were easy to mix
    // up); the same choice as Settings › Claude Code profile.
    this.homeProfile = h('span');
    const profile = h('button', { type: 'button', title: 'The Claude Code profile it starts in (the same as in Settings)', onclick: (e) => this.profileMenu(e.currentTarget) },
      icon('circle-user', 15, 1.6), this.homeProfile, icon('chevron-down', 13, 1.8));
    this.homeFolder = folder.querySelector('span');
    // No Claude Code on this PC (a new user's first run): how to get it, instead of an error at the first message.
    this.homeMissing = h('div.chat-home-missing', { hidden: true },
      h('span', { text: 'Work Chat runs Claude Code, which isn’t on this PC yet. Install it, sign in once in a terminal, then check again.' }),
      h('span.chat-home-missing-do', null,
        h('button.btn.chat-set-btn', { type: 'button', onclick: () => window.cw.openExternal?.('https://claude.com/claude-code') }, 'How to install'),
        h('button.btn.chat-set-btn', { type: 'button', onclick: () => this.loadDefaults().then(() => this.refreshHome()) }, 'Check again')));
    return h('div.chat-home', null, h('div.chat-greet', null, spark(35), this.greet), box,
      h('div.chat-home-meta', null, h('span.chat-home-left', null, folder, mode, profile), this.homeModel), this.homeMissing);
  }

  // claude (~/.claude) or claudee (~/.claudee, when it's there or in use), named as their commands are.
  profileChoices() {
    return [['', 'claude'], ...(this.defaults.profiles?.includes('claudee') || this.settings.account === 'claudee' ? [['claudee', 'claudee']] : [])];
  }

  // Through Work Remote too (her ask, 2026-12-11): the host's profiles, as Settings › Claude Code profile already allowed.
  profileMenu(anchor) {
    const cur = this.settings.account || '';
    popupMenu(anchor, this.profileChoices().map(([id, label]) => ({ label, hint: id ? '~/.claudee' : '~/.claude', icon: id === cur ? 'check' : null,
      action: () => { if (id !== cur) this.saveSettings({ account: id }); } })));
  }

  // The folder picker under the message box: the folder picked opens in its own window (openInWindow),
  // in Chat; a window with no folder yet takes it.
  folderMenu(anchor) {
    if (this.away || this.app.info?.argRemote) return this.app.toast('Through Work Remote, Work Chat uses the host’s shared folder.');
    const here = this.app.workspace;
    const same = (a, b) => !!a && !!b && a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
    const go = (p) => { if (p && !same(p, here)) this.openInWindow(p); };
    const recent = this.recentFolders().filter((p) => !same(p, here));
    const menu = popupMenu(anchor, [
      ...(here ? [{ label: folderName(here), icon: 'check', action: () => {} }] : []),
      ...recent.map((p) => ({ label: folderName(p), hint: p.length > 46 ? '…' + p.slice(-45) : p, icon: 'folder', action: () => go(p) })),
      ...(here || recent.length ? ['-'] : []),
      { label: 'Open folder…', icon: 'folder-open', action: async () => go(await window.cw.fs.pickFolder()) },
    ]);
    // An X on each folder she opened before (her ask, 2026-12-07: "close the folders I never use"):
    // off this list only; the folder, its conversations and the sidebar stay as they are.
    if (!menu) return;
    const rows = [...menu.querySelectorAll('.popup-item')].slice(here ? 1 : 0, (here ? 1 : 0) + recent.length);
    rows.forEach((row, i) => row.append(iconButton('x', 'Remove from this list', (e) => {
      e.stopPropagation();
      this.forgetFolder(recent[i]);
      row.remove();
    }, { cls: 'chat-folder-forget', size: 13 })));
  }

  forgetFolder(p) {
    const key = (x) => x.replace(/[\/]+$/, '').toLowerCase();
    localStorage.setItem('cw.chat.folders', JSON.stringify(this.recentFolders().filter((x) => key(x) !== key(p))));
  }

  recentFolders() {
    try { const a = JSON.parse(localStorage.getItem('cw.chat.folders') || '[]'); return Array.isArray(a) ? a.filter((p) => typeof p === 'string') : []; } catch { return []; }
  }

  // From main.js when a window's folder is set: the most recent first, up to eight.
  rememberFolder(p) {
    if (!p) return;
    const key = (x) => x.replace(/[\\/]+$/, '').toLowerCase();
    const list = [p, ...this.recentFolders().filter((x) => key(x) !== key(p))].slice(0, 8);
    localStorage.setItem('cw.chat.folders', JSON.stringify(list));
    // The sidebar keeps it too, at the top, once opened (until she removes it there): only a Chat
    // window's folder (her ask, 2026-12-17: the sidebar took every folder a temporary Work window
    // opened, Files' Open folder or Open with; "only open by the Chat selector would open it").
    if (!this.app.noChat?.()) this.saveSideFolders(this.sideFolders()); // sideFolders puts the window's folder first when it's new
    if (this.homeFolder) this.refreshHome();
    if (this.on) this.refreshList();
  }

  refreshHome() {
    this.greet.textContent = greeting(this.settings.name, this.greetSeed);
    this.homeFolder.textContent = folderName(this.app.workspace) || 'Project or folder';
    if (this.homeMissing) this.homeMissing.hidden = !(this.defaults.connected && this.defaults.claude === false && !this.away && !this.phone);
    this.renderSide();
  }

  async dictate(ta) {
    ta.focus();
    if (!(await window.cw.app.dictate())) this.app.toast('Voice typing could not start. Try Win+H.');
  }

  // Her message: into the running Claude Code; a new conversation starts it, a past one resumes.
  // While Claude works it waits above the box and goes when the turn ends (flush()).
  async send(ta) {
    let S = ta === this.homeInput ? null : this.sessionOfBox(ta);
    if (S?.sample) { const text = ta.value.trim(); if (text) this.sampleSend(ta, text); return; }
    if (!ta.value.trim() && !ta.attach.some((a) => a.kind !== 'folder')) return;
    if (!this.defaults.connected) return this.app.toast('This preview has no Claude Code: start it with WORK_PREVIEW_CLAUDE_MANAGER=1.');
    if (this.paused()) return this.app.toast('Work Remote is still connecting. Try again in a moment.');
    const cmd = slashOf(ta.value);
    // /clear would start a new session inside the same terminal, out of Chat's sight: a new conversation is the same.
    if (cmd?.name === 'clear' && !ta.attach.length && !S?.aside) { ta.value = ''; ta.grow(); this.updateSend(ta); return this.runChatCommand('clear', ta); }
    // A bare command Chat has a UI for opens it, typed or picked (chatUi); the rest go to Claude Code.
    const ui = cmd && !cmd.args && !ta.attach.length ? this.chatUi(cmd.name, ta) : null;
    if (ui) { ta.value = ''; ta.grow(); this.updateSend(ta); this.closeSlash(ta); return ui(); }
    // /btw <question>: a side chat. Claude Code's own /btw answers only on its terminal's screen.
    if (cmd?.name === 'btw') {
      const main = S?.aside ? this.sessions.get(S.parent) : S;
      if (!main?.started) return this.app.toast('Nothing to ask aside about yet: send a message first.');
      const attach = ta.attach;
      ta.value = ''; ta.attach = []; ta.grow(); this.renderChips(ta); this.closeSlash(ta);
      const F = this.askAside(main, { attach });
      if (F && cmd.args) { F.box.value = cmd.args; F.box.grow(); this.send(F.box); }
      return;
    }
    // Claude Code shows something in its terminal Chat can't (watchCovered): her text stays in the box.
    if (S?.covered) { if (this.on && this.isShown(S)) this.showTerminal(S); return this.app.toast('Claude Code is waiting for an answer in its terminal. Answer it there first.'); }
    const msg = this.takeDraft(ta, S?.t.meta.cwd || this.app.workspace);
    if (!msg) return;
    if (S && (S.working || S.delivering || S.rewinding || S.prompt || S.answering || S.quietRun)) { // quietRun: /usage or /context being read (a moment)
      (S.queue ||= []).push(msg);
      this.renderQueue(S);
      this.updateSend(ta);
      return;
    }
    if (!S) {
      S = this.session(crypto.randomUUID());
      S.mode = this.choice.mode || this.settings.mode;
      S.config = this.choice.config || null; // tools picked in the manager, for this one
      S.pending = { model: this.choice.model || undefined, effort: this.choice.effort || undefined, permission: this.choice.permission || undefined, ultracode: this.choice.ultracode || undefined };
      this.choice = { mode: '', model: '', effort: '', permission: '' };
      S.loaded = true;
      this.app.browser.began(S.id);
      this.current = S;
      this.el.classList.remove('is-empty');
    }
    await this.post(S, msg);
  }

  // The box's message: quotes first ("> " lines), then her words, then files as @mentions. Images
  // and folders go along (deliver()). The box empties. Null if there's nothing to send.
  takeDraft(ta, cwd) {
    const of = (kind) => ta.attach.filter((a) => a.kind === kind);
    const images = of('image');
    const text = composeText({ words: ta.value, quotes: of('quote').map((a) => (a.reply ? { text: a.text, reply: a.reply } : a.text)), files: of('file').map((a) => a.path), cwd });
    if (!text && !images.length) return null;
    const msg = { text, images, dirs: ta.attach.filter((a) => a.kind === 'folder').map((a) => a.path), at: Date.now(), draft: { value: ta.value, attach: ta.attach } };
    ta.value = ''; ta.attach = []; ta.grow(); this.renderChips(ta);
    return msg;
  }

  // A message back in the box, before what's there (not sent, taken off the queue to edit, or
  // waiting when she stopped Claude).
  putBack(ta, msg) {
    const now = ta.value.trim();
    ta.value = msg.draft.value.trim() + (now ? '\n\n' + now : '');
    ta.attach = [...msg.draft.attach, ...ta.attach];
    ta.grow(); this.renderChips(ta); ta.focus();
  }

  // Her message off its way (taken back, not sent): its "Sending…" bubble fades out (renderTail).
  unsend(S, msg) {
    if (!msg) return;
    S.outbox = S.outbox.filter((o) => o !== msg);
    (S.fxDrop ||= new Set()).add('o:' + msg.at);
  }

  // The same into S's own box: shown, its box; else its kept draft, for when she comes back
  // (never into the box of the conversation she's looking at now).
  putBackTo(S, msg) {
    if (S.aside || S === this.current) return this.putBack(this.boxOf(S), msg);
    const d = S.draft || { value: '', attach: [] };
    S.draft = { value: msg.draft.value.trim() + (d.value.trim() ? '\n\n' + d.value.trim() : ''), attach: [...msg.draft.attach, ...d.attach] };
  }

  // Sends it, starting or resuming Claude Code if needed. A failure puts it back in the box.
  async post(S, msg) {
    // A side chat's first message: it shows from here on, it has a title, and Search can find it later.
    if (S.aside && !S.since) { S.since = msg.at - 1000; S.forkTitle = shorten(typedText(msg.text) || msg.images?.[0]?.name || 'Side chat', 48); this.rememberAside(S); }
    msg.mark = S.t?.entries?.length ?? 0; // the transcript's lines before it (settle)
    S.takenAt = 0; // a taken-back message not read by now stays (dropTaken)
    S.lastSent = msg; // whole, images too: the outbox copy goes once the transcript has it, a take-back still needs it
    S.outbox.push(msg);
    S.turnAt = Date.now();
    S.stopAt = 0;
    msg.atBox = !S.working && !!S.started && this.isLive(S); // Claude Code waits at its box: no start-up to wait out (waitForPrompt)
    S.working = true;
    S.delivering = true;
    // As the Claude app: her message goes to the top, the reply comes in below it.
    if (S.aside) this.aside.stick = true;
    else if (this.isShown(S)) { this.pinned = S; this.stick = false; }
    else this.stick = true;
    this.redraw(S);
    if (this.pinned === S) requestAnimationFrame(() => this.placePin(true));
    if (this.isShown(S) && !msg.byAgent) this.boxOf(S).focus();
    this.renderSide();
    const back = () => { this.putBackTo(S, msg); this.redraw(S); };
    try {
      if (!this.isLive(S)) {
        if (msg.dirs.length) { S.pending.addDirs = msg.dirs; msg.dirs = []; } // --add-dir
        const ok = S.started ? await this.resume(S) : !!(await this.launch(S, { resume: false }));
        if (!ok) { this.unsend(S, msg); S.working = false; back(); return; }
      }
      if (S.ultracodeDue) { S.ultracodeDue = false; await this.typeLocked(S, await this.waitForPrompt(S), { text: '/effort ultracode on' }); }
      const fast = slashOf(msg.text)?.name === 'fast' ? fastBlocked(screenLines(S.term)) ?? '' : null; // a typed /fast: why it stayed off (watchFast)
      S.cmd = slashOf(msg.text) ? { at: Date.now(), mark: S.t.entries.length } : null; // commandQuiet
      await this.deliver(S, msg);
      if (fast !== null) this.watchFast(S, fast || null).catch((e) => this.report(e));
      // A Claude Code screen (/config, /login…) is no turn: nothing to wait for. It shows over Chat,
      // and closing it leaves the screen (hideTerminal), so the next message reaches Claude Code's input.
      if (opensScreen(msg.text)) this.toScreen(S, msg);
      else if (slashOf(msg.text)) this.watchScreen(S, msg).catch((e) => this.report(e));
    } catch (e) {
      S.working = false;
      this.unsend(S, msg);
      (S.notes ||= []).push(e.covered ? 'Not sent: it’s back in the box.' : `Not sent: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '')}`);
      back();
    } finally { S.delivering = false; }
    this.renderSide();
  }

  // A Claude Code screen came up for her command: shown over Chat, as for /config.
  toScreen(S, msg) {
    S.working = false; S.sentAt = 0; S.outbox = S.outbox.filter((o) => o !== msg); S.screen = true;
    this.redraw(S);
    this.updateSend(this.boxOf(S));
    if (this.isShown(S)) this.showTerminal(S);
  }

  // Any other command (Claude Code 2.1.336 has screens Chat doesn't list, and some open one only
  // with or without arguments): if Claude Code's box gives way to something else for a moment, not
  // a question Chat shows as a card, that's a screen, and it shows.
  async watchScreen(S, msg) {
    const t = S.term;
    let gone = 0;
    for (const end = Date.now() + 3000; Date.now() < end; ) {
      await sleep(150);
      if (!this.isLive(S) || S.term !== t || S.screen || this.termShown === S) return;
      if (questionOn(t) || S.prompt) return;
      gone = this.app.terminal.findInput(t) ? 0 : gone + 1;
      if (gone >= 3) return this.toScreen(S, msg);
    }
  }

  // ---------- the queue: messages written while Claude works ----------
  // Above the box of the conversation shown, or of a side chat (each has its own strip).
  // Background tasks, as the Claude app lists them: what Claude Code still runs for this conversation
  // (a shell started in the background, an async agent: transcript.js meta.tasks), each with its
  // time and a stop button. They go when they end (their end shows in the conversation as a note).
  // Only while this Claude Code runs: a task from an earlier one ended with it.
  runningTasks(S) {
    if (!S || S.sample || !S.t || !this.isLive(S)) return [];
    // Through Work Remote the task times are the host's clock, which can be off from this PC's: more slack.
    const since = (S.startedAt || 0) - (this.away ? 120e3 : 5e3);
    return Object.values(S.t.meta.tasks || {}).filter((x) => x.status === 'running' && this.localTime(x.ts) >= since && !S.closedTasks?.has(x.id));
  }

  renderTasks(S = this.current) {
    const el = this.tasksEl;
    const tasks = S?.aside ? [] : this.runningTasks(S);
    const stopping = (x) => x.stopping && Date.now() - x.stopping < 15e3; // its end not in yet (stopTask)
    const key = tasks.map((x) => x.id + (stopping(x) ? '…' : '')).join(' ');
    if (key !== el.dataset.key) {
      el.dataset.key = key;
      el.replaceChildren(...(tasks.length ? [h('div.chat-tasks-head', { text: 'Background tasks' })] : []), ...tasks.map((x) => {
        const row = h('div.chat-task', { title: x.command || x.title },
          icon(x.kind === 'agent' ? 'brain' : 'terminal', 15, 1.7),
          h('button.chat-task-name', { type: 'button', text: x.title, title: x.output ? 'Open its output' : x.command || x.title,
            onclick: () => { if (x.output) Promise.resolve(this.app.files.openFile(x.output)).catch(() => this.app.toast('Could not open its output.')); } }),
          h('span.chat-task-time'),
          // An MCP tool's call moved to the background: not in Claude Code's task list, so Chat can't
          // stop it. Closing the row only takes it off the list, as closing a notification does.
          x.mcp ? iconButton('x', 'Close (the call keeps running until it finishes)', () => { (S.closedTasks ||= new Set()).add(x.id); this.renderTasks(S); }, { size: 14 })
            : stopping(x) ? h('span.chat-task-stopping', { title: 'Stopping…', role: 'status', 'aria-label': 'Stopping' }, icon('loader-circle', 14, 2)) : iconButton('square', 'Stop', () => this.stopTask(S, x).catch((e) => this.report(e)), { size: 13 }));
        row.task = x;
        return row;
      }));
    }
    for (const row of el.querySelectorAll('.chat-task')) {
      const s = Math.max(0, Math.floor((Date.now() - this.localTime(row.task.ts)) / 1000));
      row.querySelector('.chat-task-time').textContent = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
    }
    el.hidden = !tasks.length;
  }

  // Stops one, as Claude Code's task list does, out of sight: /tasks typed straight into its box (not
  // as her message: no turn, no Working…), ↑/↓ to its row, x (Claude Code 2.1.336: "x to stop", offered
  // for a running task it can stop, MCP ones too), Esc until its box is back. Its end comes in the
  // transcript (a task-notification), and the row goes. While Claude works, its terminal shows; if a
  // step fails, the toast says which and the list stays open there, for x.
  async stopTask(S, x) {
    if (!this.isLive(S)) return;
    // Chat's own unseen command (a start's /context, a /usage read) holds the box for a moment: wait
    // for it, don't hand her the terminal. (Live check, 2026-12-04: the square pressed during a
    // start's /context only opened the terminal, every time.)
    if (!this.isFree(S) && S.quietRun) {
      x.stopping = Date.now(); this.renderTasks(S);
      await until(() => this.isFree(S) || !this.isLive(S) || !S.quietRun, 20e3);
      x.stopping = 0;
    }
    // While Claude works its box is busy, but Claude Code's footer opens the same list: ↓ to the
    // footer ("2 shells · enter to view tasks"), Enter (live check, 2026-12-04). Nothing is typed.
    const working = !this.isFree(S) && !!S.working && !S.prompt && !S.screen && S.alert !== 'permission' && !S.quietRun;
    if (!this.isFree(S) && !working) return this.showTerminal(S);
    const t = S.term, term = this.app.terminal;
    const pty = (d) => this.ptyWrite(t.ptyId, d);
    // How the list may name it: its description, or (her 3-task try) its command. The start of each, as a long one is cut.
    const names = [x.title, x.command].map((s) => String(s || '').split('\n')[0].trim().slice(0, 30)).filter((s) => s.length >= 4);
    const SEL = /^\s*[❯›>]\s/;
    const hint = (L) => L.some((l) => /\bx\b(?: to)? stop\b/i.test(l));
    const footer = (l) => l.some((s) => /\benter to view tasks\b/i.test(s));
    const openList = async () => {
      if (!working) { pty('/tasks'); await sleep(300); pty('\r'); return; }
      pty('\x1b[B');
      if (!(await until(() => footer(screenLines(t)), 2000))) throw new Error('Claude Code’s footer didn’t offer its tasks');
      pty('\r');
    };
    // Only the list, below its top edge: the scrollback above it has her own ❯ lines (her 2.6.12 try:
    // "❯ /context" taken for the picked row). Its top edge is ▔ in Claude Code 2.1.336's list (─ on a
    // task's own page); its header line ("Background") marks it too.
    const below = (l) => {
      const r = Math.max(l.findLastIndex((s) => /[─━▔═]{12,}/.test(s)), l.findLastIndex((s) => /^\s*Background\s*$/.test(s)) - 1);
      return r >= 0 ? l.slice(r + 1) : l;
    };
    const listShown = (l) => below(l).some((s) => /\bto navigate\b|\bto go back\b/i.test(s));
    // Back to Claude Code's box. Esc only while the list shows: while Claude works, an Esc anywhere
    // else would interrupt it. Then off the footer (↑), where ↓ left the focus.
    const closeList = async () => {
      for (let i = 0; i < 3 && listShown(screenLines(t)); i++) { pty('\x1b'); await until(() => !listShown(screenLines(t)), 800); }
      if (footer(screenLines(t))) { pty('\x1b[A'); await until(() => !footer(screenLines(t)), 800); }
    };
    x.stopping = Date.now(); this.renderTasks(S); // its ring at once: the list takes a moment
    S.quietRun = S.driving = true; // nothing else typed meanwhile, and its list isn't a question for her (readPrompt)
    let why = '', opened = false;
    try {
      const box = await until(() => term.findInput(t), 3000);
      if (!box) throw new Error('Claude Code’s box isn’t showing');
      if (!box.empty && !working) await term.clearAll(t);
      await openList();
      // The list is up: it offers x, or its keys line shows (x is offered only on a task's row, and
      // the ❯ may start on "Earlier in this session").
      let L = await until(() => { const l = screenLines(t); return hint(l) || l.some((s) => /\bto navigate\b|\bto go back\b/i.test(s)) ? l : null; }, 6000);
      if (!L) throw new Error('its task list didn’t open');
      opened = true;
      // One task opens straight to its own page ("← to go back · x to stop"): x stops it, nothing to pick.
      const own = (l) => below(l).some((s) => /\bto go back\b/i.test(s));
      // To her task's row, from the one picked (❯). Several, and hers not found or none picked: Chat
      // can't tell which x would stop.
      const row = (l) => below(l).findIndex((s) => names.some((n) => s.includes(n)));
      const picked = (l) => below(l).findIndex((s) => SEL.test(s));
      const at = row(L), sel = picked(L);
      if (own(L) && (at >= 0 || this.runningTasks(S).length === 1)) { /* its own page */ }
      else if (at >= 0 && at !== sel) {
        // One row at a time, looking where the ❯ went after each: the list's lines aren't its rows
        // (her 3-task try: a blank line before "Earlier in this session", so counting lines overshot).
        for (let i = 0; i < 16; i++) {
          const s = picked(L), r = row(L);
          if (r < 0) throw new Error('couldn’t find the task in the list');
          if (s === r) break;
          const before = below(L).join('\n');
          pty(s < 0 || r < s ? '\x1b[A' : '\x1b[B');
          L = (await until(() => { const l = screenLines(t); return below(l).join('\n') !== before ? l : null; }, 1500)) || screenLines(t);
        }
        if (picked(L) < 0 || picked(L) !== row(L)) throw new Error('couldn’t pick the task in the list');
      } else if (at < 0 && this.runningTasks(S).length > 1) throw new Error('couldn’t tell which task is picked');
      pty('x');
      // Stopped: the list no longer offers x for it, or names it stopped. Claude Code writes no end
      // for a stopped task (no <task-notification>), so Chat ends its row itself (S.closedTasks).
      // On its own page: its Status no longer running. In the list (others still offer x): its row
      // gone, or no longer running.
      const took = await until(() => {
        const l = below(screenLines(t));
        if (own(l)) return !hint(l) || !l.some((s) => /Status:\s*running/i.test(s));
        const r = l.find((s) => names.some((n) => s.includes(n)));
        return !r || !/\brunning\b/i.test(r);
      }, 3000);
      if (!took) throw new Error('its task list still offers to stop it');
      (S.closedTasks ||= new Set()).add(x.id);
    } catch (e) { why = e?.message || String(e); }
    if (!why) {
      if (working) await closeList();
      else for (let i = 0; i < 3 && !term.findInput(t); i++) { pty('\x1b'); await until(() => term.findInput(t), 800); }
      S.quietRun = S.driving = false;
      x.stopping = Date.now(); this.renderTasks(S);
      return;
    }
    S.quietRun = S.driving = false;
    x.stopping = 0; this.renderTasks(S);
    this.app.toast(`Couldn’t stop it from here: ${why}. Stop it in Claude Code’s task list (x).`);
    if (working) { // the list closed, and no Esc left to reach Claude (it would interrupt it)
      await closeList();
      if (this.isShown(S)) this.showTerminal(S);
      return;
    }
    if (!opened && term.findInput(t)) await openList();
    S.screen = true; // closing the terminal leaves the list (hideTerminal)
    if (this.isShown(S)) this.showTerminal(S);
  }

  renderQueue(S = this.current) {
    const el = S?.aside ? S.queueEl : S === this.current ? this.queueEl : null;
    if (!el) return;
    const q = S && !S.sample ? S.queue || [] : [];
    el.replaceChildren(...q.map((m) => h('div.chat-queued', null,
      h('span.chat-queued-label', { text: 'Queued' }),
      h('span.chat-queued-text', { text: shorten(typedText(m.text) || m.images.map((i) => i.name).join(', '), 240) }),
      iconButton('corner-down-left', 'Send now: Claude reads it with its next step', () => this.sendNow(S, m), { size: 15 }),
      iconButton('pencil', 'Edit: back to the box', () => this.editQueued(S, m), { size: 14 }),
      iconButton('x', 'Remove', () => { S.queue = S.queue.filter((x) => x !== m); this.renderQueue(S); }, { size: 15 }))));
    el.hidden = !q.length;
  }

  // The turn is over: the next queued message goes (the one after waits for its turn).
  flush(S) {
    if (this.paused()) return;
    if (!S.queue?.length || S.working || S.delivering || S.rewinding || S.quietRun || S.alert || S.prompt || S.answering || S.covered || !this.isLive(S)) return;
    const m = S.queue.shift();
    this.renderQueue(S);
    this.post(S, m);
  }

  editQueued(S, m) {
    S.queue = S.queue.filter((x) => x !== m);
    this.renderQueue(S);
    this.putBack(this.boxOf(S), m);
  }

  // Send now: into Claude Code while it works. Claude Code gives it to Claude with the next step.
  async sendNow(S, m) {
    if (!S.working && !S.delivering) { S.queue = S.queue.filter((x) => x !== m); this.renderQueue(S); return this.post(S, m); }
    if (S.delivering || !this.isLive(S)) return this.app.toast('Claude Code is still starting; it goes when the turn ends.');
    if (m.dirs.length) return this.app.toast('A message with a folder goes when the turn ends.');
    const t = S.term;
    if (!this.app.terminal.findInput(t)) return this.app.toast('Claude Code is asking something in its terminal; it goes when the turn ends.');
    S.queue = S.queue.filter((x) => x !== m);
    this.renderQueue(S);
    m.mark = S.t?.entries?.length ?? 0;
    S.outbox.push(m);
    this.redraw(S);
    try { await this.typeLocked(S, t, m); }
    catch (e) { this.unsend(S, m); S.queue.unshift(m); this.renderQueue(S); this.redraw(S); this.report(e); }
  }

  // The sample isn't connected: her message shows, Chat works for a moment, then says so.
  sampleSend(ta, text) {
    ta.value = ''; ta.grow();
    const S = this.current;
    S.t.entries.push({ kind: text.startsWith('/') ? 'command' : 'user', text, ts: new Date().toISOString(), uuid: 'local-' + Date.now() });
    S.working = true;
    this.stick = true;
    this.render();
    clearTimeout(this.workTimer);
    this.workTimer = setTimeout(() => {
      S.working = false;
      S.t.entries.push({ kind: 'note', text: 'Not sent: the sample isn’t connected to Claude.', ts: new Date().toISOString() });
      if (this.current === S) this.render();
    }, 2600);
  }

  // The menu under the title, as the app's: Open in, Rename (R), Fork (F), Transcript view, Archive (A).
  // The app's Share, Send feedback, Output style, Continue in cloud and Delete have nothing to do
  // here, so they're left out.
  titleMenu() {
    if (this.pop?.classList.contains('chat-title-menu')) return this.closePop();
    this.closePop();
    const S = this.current;
    if (!S) return;
    const real = !S.sample, live = real && this.isLive(S);
    const menu = h('div.chat-pop.chat-title-menu', { role: 'menu', 'aria-label': 'Conversation' });
    const flyouts = [];
    let closing = 0;
    const openSide = (row, fly) => {
      clearTimeout(closing);
      for (const f of flyouts) { f.fly.classList.toggle('open', f.fly === fly); f.row.classList.toggle('open', f.fly === fly); }
      if (fly) fly.style.top = `${row.offsetTop - 5}px`;
    };
    const item = (label, action, key = '') => {
      const r = h('button.chat-menu-row', { type: 'button', role: 'menuitem', onclick: () => { this.closePop(); action(); } },
        h('span.chat-menu-name', { text: label }), key ? h('span.chat-menu-key', { text: key }) : null);
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { clearTimeout(closing); closing = setTimeout(() => openSide(null, null), 400); } });
      return r;
    };
    const sub = (label, entries) => {
      const fly = h('div.chat-flyout.chat-title-fly', { role: 'menu', 'aria-label': label }, entries);
      const r = h('button.chat-menu-row.chat-menu-sub', { type: 'button', 'aria-haspopup': 'menu', onclick: () => openSide(r, fly.classList.contains('open') ? null : fly) },
        h('span.chat-menu-name', { text: label }), icon('chevron-right', 15, 1.8));
      r.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') openSide(r, fly); });
      fly.addEventListener('pointerenter', () => clearTimeout(closing));
      flyouts.push({ row: r, fly });
      return [r, fly];
    };
    const choice = (label, on, action) => h('button.chat-menu-row', { type: 'button', role: 'menuitemradio', 'aria-checked': String(on), onclick: () => { this.closePop(); action(); } },
      h('span.chat-menu-name', { text: label }), on ? icon('check', 16, 2) : null);
    const sep = () => h('div.chat-pop-sep');
    const rename = () => this.renameConversation(S);
    const archive = () => this.archive(S.id);
    const fork = () => this.forkAll(S);
    const canFork = real && S.started;
    menu.append(...[
      real ? sub('Open in', [item('Terminal', () => (live ? this.showTerminal(S) : this.resumeShown(S)))]) : null,
      real ? sep() : null,
      real && live ? item('Rename', rename, 'R') : null,
      canFork ? item('Fork', fork, 'F') : null,
      (real && live) || canFork ? sep() : null,
      sub('Transcript view', [['normal', 'Normal'], ['thinking', 'Thinking'], ['verbose', 'Verbose']].map(([v, l]) => choice(l, this.settings.view === v, () => this.setView(v)))),
      real ? sep() : null,
      real ? item('Archive', archive, 'A') : null,
    ].flat().filter(Boolean));
    // Below the title, inside Chat (its styles), left-aligned with the button.
    this.pop = menu;
    this.el.append(menu);
    const box = this.el.getBoundingClientRect(), a = this.titleBtn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, a.left - box.left)}px`;
    menu.style.top = `${Math.max(4, a.bottom - box.top + 4)}px`;
    this.popKeys = (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closePop(); }
      else if (k === 'r' && real && live) { e.preventDefault(); e.stopPropagation(); this.closePop(); rename(); }
      else if (k === 'f' && canFork) { e.preventDefault(); e.stopPropagation(); this.closePop(); fork(); }
      else if (k === 'a' && real) { e.preventDefault(); e.stopPropagation(); this.closePop(); archive(); }
    };
    document.addEventListener('keydown', this.popKeys, true);
  }

  // Rename: Claude Code's /rename, so the name is its own (an agent-name line Chat reads back).
  async renameConversation(S) {
    if (this.workingBlock(S)) return;
    const name = await this.app.prompt('Rename conversation', this.titleOf(S));
    if (!name || name === this.titleOf(S)) return;
    try { await this.command(S, `/rename ${name.replace(/\s+/g, ' ')}`); S.forkTitle = ''; } catch (e) { this.report(e); }
  }

  // ---------- keys, as the app's (only while Chat shows; Work's own keys stay) ----------
  onKey(e) {
    if (!this.on || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const a = document.activeElement;
    if (a && a !== document.body && !this.el.contains(a)) return; // the terminal, an editor: their keys
    const take = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    const k = e.key.toLowerCase();
    if (!e.shiftKey && k === 'n') return take(() => { this.choice.mode = ''; this.choice.config = null; this.newConversation(); });
    if (!e.shiftKey && k === 'b') return take(() => this.setSide(!this.sideOpen)); // Work's Ctrl+B (Files) is Ctrl+Shift+F here
    if (e.shiftKey && e.code === 'KeyF') return take(() => this.app.togglePanel('files'));
    if (e.shiftKey && e.code === 'KeyB') return take(() => this.app.togglePanel('browser'));
    if (e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) return take(() => this.stepConversation(e.code === 'BracketRight' ? 1 : -1));
    if (k === 'k') return take(() => this.openSearch());
    if (!e.shiftKey && e.key === ',') return take(() => this.openSettings());
    if (!e.shiftKey && e.key === '/') return take(() => this.showKeys());
  }

  // The conversation above or below this one in the list.
  stepConversation(dir) {
    const rows = this.shownRows || [];
    if (!rows.length) return;
    const at = rows.findIndex((r) => (r.sample ? this.current?.sample : r.id === this.current?.id));
    const r = rows[at < 0 ? (dir > 0 ? 0 : rows.length - 1) : (at + dir + rows.length) % rows.length];
    if (r.sample) this.loadSample(); else if (r.aside) this.reopenAside(r.aside); else this.openSession(r.id);
  }

  openSearch() {
    if (!this.sideOpen) this.setSide(true);
    this.side.classList.add('searching');
    this.search.focus();
    this.search.select();
  }

  showKeys() {
    const keys = [['New conversation', 'Ctrl+N'], ['Search conversations', 'Ctrl+K'], ['Previous or next conversation', 'Ctrl+Shift+[ or ]'],
      ['Add files or photos', 'Ctrl+U'], ['New line', 'Shift+Enter'], ['Stop Claude, or cancel its question', 'Esc'], ['Work Chat settings', 'Ctrl+,'],
      ['Sidebar', 'Ctrl+B'], ['Terminal', 'Ctrl+`'], ['Files', 'Ctrl+Shift+F'], ['Browser', 'Ctrl+Shift+B'], ['Work Chat or Work', 'Ctrl+Shift+L'],
      ['Text size', 'Ctrl+= or Ctrl+−'], ['These keys', 'Ctrl+/']];
    const view = h('div.prompt-overlay.chat-keys-view', null, h('div.chat-keys', { role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
      h('div.chat-keys-title', { text: 'Keyboard shortcuts' }), keys.map(([l, k]) => h('div.chat-keys-row', null, h('span', { text: l }), h('kbd', { text: k })))));
    const close = () => { if (this.dialog?.box === view) this.dialog = null; leave(view); document.removeEventListener('keydown', key, true); };
    this.dialog = { kind: 'keys', box: view, close, show: () => {}, section: () => 0 };
    const key = (e) => { if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key === '/')) { e.preventDefault(); e.stopPropagation(); close(); } };
    view.addEventListener('click', (e) => { if (e.target === view) close(); });
    document.addEventListener('keydown', key, true);
    document.body.append(view);
  }

  // ---------- selecting text: Quote, Ask aside, Copy ----------
  // In a side chat, Quote goes to its own box, and there's no Ask aside.
  onSelection() {
    if (this.replyOpen) return; // writing her reply: the quote stays as it was, whatever she selects meanwhile
    clearTimeout(this.selTimer);
    this.selTimer = setTimeout(() => {
      if (this.selecting) return; // a new drag began meanwhile: half of it is no selection, its end comes here again
      const sel = document.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().replace(/\n{3,}/g, '\n\n').trim() : '';
      const range = text && sel.rangeCount ? sel.getRangeAt(0) : null;
      const node = range?.commonAncestorContainer;
      const F = node && this.aside.turns.contains(node) ? this.shownAside() : null;
      if (!range || !this.on || !this.current || !(F || this.turns.contains(node))) { this.hideSelBar(); return; }
      this.selText = text;
      this.selIn = F;
      this.selRange = range.cloneRange();
      this.askBtn.hidden = !!F || !!this.current.sample || !this.current.started;
      this.selTools.hidden = false;
      this.selReply.hidden = true;
      this.selBar.classList.remove('replying');
      this.selBar.hidden = false;
      this.placeSelBar();
    }, 80);
  }

  // Over the selection (under it when there's no room above), inside Chat. keepSide: as the reply
  // grows, it stays on the side it opened on (above: its bottom stays put and it grows upward).
  // The reply box follows its quote as the conversation scrolls or narrows, and stays in sight at the
  // top or bottom edge when the quote has gone past it; a quote redrawn away (its range empty) leaves it where it is.
  placeSelBar(keepSide = false) {
    const r = this.selRange.getBoundingClientRect(), box = this.el.getBoundingClientRect();
    if (!r.width && !r.height && !r.top && !r.left) return;
    const w = this.selBar.offsetWidth, hgt = this.selBar.offsetHeight;
    let y = r.top - box.top - hgt - 8;
    const below = keepSide ? this.selBelow : y < 4;
    this.selBelow = below;
    if (below) y = r.bottom - box.top + 8;
    y = Math.max(4, Math.min(y, box.height - hgt - 4));
    this.selBar.style.left = `${Math.max(8, Math.min(box.width - w - 8, r.left + r.width / 2 - box.left - w / 2))}px`;
    this.selBar.style.top = `${y}px`;
  }

  get replyOpen() { return !!this.selBar && !this.selBar.hidden && !this.selReply.hidden; }

  // A click on empty space in Chat closes the reply box: in the conversation, a side chat or the sidebar, on
  // nothing (no text, link, button, picture or row), not the end of a drag that selected text.
  emptyClick(e) {
    if (!this.replyOpen || e.button !== 0) return;
    const t = e.target;
    if (!(t instanceof Element) || this.selBar.contains(t) || this.foot.contains(t) || (this.pop && this.pop.contains(t))) return;
    if (![this.scroller, this.aside.scroller, this.side, this.main].some((z) => z?.contains(t))) return;
    if (t.closest('a, button, input, textarea, select, summary, label, img, video, canvas, svg, [role=button], [role=tab], [role=listitem], [tabindex], [contenteditable]')) return;
    if (!document.getSelection()?.isCollapsed) return;
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY), n = at?.startContainer;
    if (n?.nodeType === 3 && n.textContent.trim()) {
      const r = document.createRange();
      r.selectNodeContents(n);
      if ([...r.getClientRects()].some((b) => e.clientX >= b.left - 1 && e.clientX <= b.right + 1 && e.clientY >= b.top - 1 && e.clientY <= b.bottom + 1)) return;
    }
    this.hideSelBar(true);
  }

  // Quote: the bar becomes the reply box, the quote's start above "Reply to Claude", the focus in it.
  openReplyBox() {
    if (!this.selText || !this.selRange) return;
    clearTimeout(this.selTimer); // a bar still to come for an earlier selection
    this.selFor = this.current;
    this.selQuote.textContent = this.selText;
    this.selInput.value = '';
    this.selInput.grow();
    // The quoted text stays marked while the focus is in the reply box (the page's own selection goes with the focus).
    if (globalThis.Highlight && CSS.highlights) CSS.highlights.set('chat-quote', new Highlight(this.selRange));
    this.selTools.hidden = true;
    this.selReply.hidden = false;
    this.selBar.classList.add('replying');
    this.placeSelBar();
    this.selInput.focus({ preventScroll: true });
  }

  // Scrolling leaves the bar over a selection behind; the reply box goes along with its quote.
  hideSelBarOnScroll() {
    if (this.replyOpen) this.placeSelBar(true);
    else this.hideSelBar();
  }

  // clear: the selection goes too (Esc, or after Enter).
  hideSelBar(clear = false) {
    if (this.selBar.hidden && !clear) return;
    this.selBar.hidden = true;
    this.selReply.hidden = true;
    this.selText = '';
    this.selFor = undefined;
    CSS.highlights?.delete('chat-quote');
    if (clear) document.getSelection()?.removeAllRanges();
  }

  // Enter in the reply box: the quote as a chip in the message box, with her reply if she wrote one;
  // it goes as "> " lines, then the reply, before her words.
  quoteSelection() {
    if (!this.selText) return;
    const ta = this.selIn?.box || this.input;
    const reply = this.selInput.value.trim();
    this.addAttach(ta, { kind: 'quote', text: this.selText, ...(reply ? { reply } : {}) });
    this.hideSelBar(true);
    ta.focus();
  }

  // Ask aside: a new side chat with the quote in its box, and her reply as its question.
  askAsideSelection() {
    if (!this.selText || !this.current) return;
    // Her reply only from the reply box open now (the toolbar's Ask aside would take one she left earlier).
    const text = this.selText, reply = this.selReply.hidden ? '' : this.selInput.value.trim();
    this.hideSelBar(true);
    const F = this.askAside(this.current, { attach: [{ kind: 'quote', text }] });
    if (F && reply) { F.box.value = reply; F.box.grow(); this.updateSend(F.box); }
  }

  copySelection() {
    if (this.selText) navigator.clipboard.writeText(this.selText).catch(() => {});
    this.hideSelBar(true);
  }

  // ---------- links, images, scrolling ----------
  // Links open beside Chat: web pages in the browser, file paths in Files.
  // ---------- file paths in replies (paths.js) ----------
  // A reply's paths, whole: from its conversation's folder (or the window's), or home.
  pathOf(a, S = this.current) {
    return resolvePath(a.dataset.path, S?.t?.meta.cwd || S?.cwd || this.app.workspace, this.app.info?.home);
  }

  // Which of a block's path links are real: kept as links (and what they are, file or folder), the
  // rest back to plain text. Asked of the PC in one go, remembered for the window's life.
  checkPaths(el, S) {
    const links = [...el.querySelectorAll('a.chat-path:not([data-kind])')];
    if (!links.length) return;
    const known = (this.pathKinds ||= new Map());
    const ask = [];
    // On the phone and through Work Remote only the window's folder is reachable (phone-link.cjs FILES,
    // confine.cjs): a path outside it isn't asked about (one would fail the whole batch, her phone,
    // 2026-12-10) and isn't a link there.
    const root = (this.phone || this.away) ? String(this.app.workspace || '').replace(/[\\/]+$/, '').toLowerCase() : '';
    const reachable = (p) => !root || p.toLowerCase() === root || p.toLowerCase().startsWith(root + (p.includes('\\') ? '\\' : '/'));
    for (const a of links) {
      const p = this.pathOf(a, S)?.path;
      if (!p || !reachable(p)) { this.unlinkPath(a); continue; }
      a.dataset.whole = p;
      if (known.has(p)) this.markPath(a, known.get(p));
      else ask.push(p);
    }
    if (!ask.length || !window.cw?.fs?.kinds) return;
    const paths = [...new Set(ask)];
    for (const p of paths) known.set(p, undefined); // asked: not again while the answer comes
    window.cw.fs.kinds(paths).then((kinds) => {
      paths.forEach((p, i) => known.set(p, kinds?.[i] || null));
      for (const a of el.querySelectorAll('a.chat-path:not([data-kind])')) if (known.get(a.dataset.whole) !== undefined) this.markPath(a, known.get(a.dataset.whole));
    }, () => { for (const p of paths) known.delete(p); });
  }
  markPath(a, kind) {
    if (kind === undefined) return; // still being asked
    if (!kind) return this.unlinkPath(a);
    a.dataset.kind = kind;
    a.title = `${a.dataset.whole}\nClick to open · right-click for more`;
  }
  unlinkPath(a) { if (a.isConnected || a.parentNode) a.replaceWith(...a.childNodes); }

  // Click: a folder in Files (in this window's folder; else File Explorer), a page, PDF or picture in
  // the browser panel, any other file in Files, at its line.
  async openPath(a, S, how = '') {
    const r = this.pathOf(a, S);
    if (!r) return;
    let kind = a.dataset.kind;
    if (!kind) kind = (await window.cw.fs.kinds([r.path]).catch(() => [null]))?.[0];
    if (!kind) return this.app.toast('Couldn’t find ' + r.path);
    const root = this.app.files?.root;
    const inRoot = root && (r.path.toLowerCase() === root.toLowerCase() || r.path.toLowerCase().startsWith(root.toLowerCase().replace(/[\\/]$/, '') + (root.includes('\\') ? '\\' : '/')));
    if (kind === 'dir' && !how) {
      if (!inRoot) return this.app.phoneUI ? this.app.toast('That folder isn’t in this window’s folder.') : window.cw.fs.openExternal(r.path);
      this.app.showPanel('files');
      const F = this.app.files, p = root + r.path.slice(root.length); // the tree's own spelling
      F.showSidebar?.(true);
      if (F.filter?.value) { F.filter.value = ''; await F.refreshTree(); }
      if (p.length > root.length) { F.expanded?.add(p); await F.revealInTree(p); }
      return;
    }
    if (how === 'browser' || (!how && BROWSER_FILE.test(r.path))) {
      const url = this.app.phoneUI ? null : 'file:///' + r.path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
      if (url) return this.app.openInBrowser(url);
    }
    this.app.showPanel('files');
    Promise.resolve(this.app.files.openFile(r.path, r.line)).catch(() => this.app.toast('Could not open ' + r.path));
  }

  // Right-click: Open, Open in browser panel, Show in folder (File Explorer), Copy path.
  pathMenu(a, at, S) {
    const r = this.pathOf(a, S);
    if (!r) return;
    const dir = a.dataset.kind === 'dir', pc = !this.app.phoneUI;
    popupMenu(at, [
      { label: dir ? 'Open in Files' : 'Open', icon: dir ? 'folder' : 'file', action: () => this.openPath(a, S) },
      ...(!dir && pc ? [{ label: 'Open in browser panel', icon: 'globe', action: () => this.openPath(a, S, 'browser') }] : []),
      ...(!dir ? [{ label: 'Open in Files', icon: 'file-text', action: () => this.openPath(a, S, 'files') }] : []),
      ...(pc ? [{ label: 'Show in folder', icon: 'folder-open', action: () => window.cw.fs.reveal(r.path) }] : []),
      '-',
      { label: 'Copy path', icon: 'copy', action: () => { navigator.clipboard.writeText(r.path).catch(() => {}); this.app.toast('Copied'); } },
    ]);
  }

  onClick(e, S = this.current) {
    const link = e.target.closest('a.chat-path');
    if (link) { e.preventDefault(); this.openPath(link, S); return; }
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (/^https?:/i.test(href)) { this.app.openInBrowser(href); return; }
    if (href.startsWith('#') || /^[a-z][\w+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return;
    const root = this.current?.t.meta.cwd || this.app.workspace;
    const sep = (root || href).includes('\\') ? '\\' : '/';
    const path = /^[a-z]:[\\/]|^\//i.test(href) ? decodeURI(href) : root ? root + sep + decodeURI(href).replace(/[\\/]/g, sep) : null;
    if (!path) return;
    this.app.showPanel('files');
    Promise.resolve(this.app.files.openFile(path)).catch(() => this.app.toast('Could not open ' + href));
  }

  // A quote chip's "With reply": the quote and what she replied, whole, as the app's Reply window, with her
  // reply hers to change there (her ask, 2026-12-11). Closing it keeps what she wrote, whichever way: X, Esc,
  // a click outside, or Enter (Shift+Enter is a new line). Emptied, the chip is a plain quote.
  showQuote(a, ta) {
    const reply = h('textarea.chat-quote-view-reply', { rows: 1, placeholder: 'Your reply', 'aria-label': 'Your reply', spellcheck: 'true' });
    reply.value = a.reply || '';
    const grow = () => { reply.style.height = 'auto'; reply.style.height = `${reply.scrollHeight}px`; };
    reply.addEventListener('input', grow);
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      leave(view);
      document.removeEventListener('keydown', key, true);
      const text = reply.value.trim();
      if (text) a.reply = text; else delete a.reply;
      if (ta) { this.renderChips(ta); ta.focus(); }
    };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === reply) { e.preventDefault(); e.stopPropagation(); close(); }
    };
    const card = h('div.chat-quote-view', { role: 'dialog', 'aria-label': 'Reply' },
      h('div.chat-quote-view-head', null, h('span', { text: 'Reply' }), iconButton('x', 'Close', close, { cls: 'chat-reply-btn', size: 16 })),
      h('div.chat-quote-view-body', null, h('div.chat-quote-view-quote', { text: a.text }), reply));
    const view = h('div.prompt-overlay', null, card);
    // On mousedown: a drag selecting her text that ends outside the window doesn't close it.
    view.addEventListener('mousedown', (e) => { if (e.target === view) close(); });
    document.addEventListener('keydown', key, true);
    document.body.append(view);
    grow();
    reply.focus({ preventScroll: true });
    reply.setSelectionRange(reply.value.length, reply.value.length);
  }

  viewImage(src) {
    const view = h('div.prompt-overlay.chat-image-view', null, h('img', { src, alt: '' }));
    const close = () => { leave(view); document.removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    view.addEventListener('click', close);
    document.addEventListener('keydown', key, true);
    document.body.append(view);
  }

  updateJump() {
    const s = this.scroller;
    // Hidden (Work shown): no size, which read as "at the end" and took the view there on coming back.
    if (!s.clientHeight) return;
    const gap = s.scrollHeight - s.scrollTop - s.clientHeight;
    if (this.pinned?.working && this.pinMoved && gap < 4) this.pinMoved = false; // back at the end while Claude works: following again
    // At the end, it follows the end (not while her message is held at the top). Away from it, it
    // stops following only when she scrolled: a redraw or an image growing in moves the end, not her
    // (that flipped it off and left her mid-conversation, her 2.6.7 test), and the view goes back there.
    const hers = this.scrollDrag || Date.now() - (this.userScrollAt || 0) < 800;
    if (gap < 40) this.stick = !this.pinned;
    else if (hers || this.pinned) this.stick = false;
    else if (this.stick && !this.gliding) this.toBottom(); // back to the end (a glide on its way there is left to it)
    this.el.classList.toggle('can-jump', gap > 240);
  }

  // Her last message at the top of the view (scroll), with room below it for the reply; the room
  // shrinks as the reply fills it. Without a pinned message, just the small floor.
  placePin(scroll = false) {
    const s = this.scroller, space = this.pinSpace;
    const FLOOR = 48;
    const mine = this.pinned && this.pinned === this.current ? [...s.querySelectorAll('.chat-turns > .chat-user, .chat-tail .chat-user')].at(-1) : null;
    if (!mine || !s.clientHeight) { space.style.height = `${FLOOR}px`; return; }
    // As far below the top as a reply is below her message (the conversation's own spacing, zoom and all),
    // but never so far that the end of the turn before (its grey row, a note) shows above it: inside the empty room over her message.
    const above = this.shownBefore(mine);
    const room = above ? mine.getBoundingClientRect().top - above.getBoundingClientRect().bottom : Infinity;
    const lead = Math.max(0, Math.min(this.turnGap(), room - 4));
    const top = mine.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - lead;
    const below = s.scrollHeight - space.offsetHeight - top;
    space.style.height = `${Math.max(FLOOR, s.clientHeight - below)}px`;
    if (scroll) {
      this.pinMoved = false;
      this.glide(top);
    } else if (!this.pinMoved) {
      // While Claude works, the view follows what comes in (steps, thinking, Working…). With its
      // reply there, the reply's start at the top, or the end when all of it fits. Until she
      // scrolls herself; her message stays the top limit.
      const end = s.scrollHeight - s.clientHeight;
      let want = top;
      if (this.pinned.working) want = Math.max(top, end);
      else {
        const reply = [...s.querySelectorAll('.chat-turns > .chat-agent')].at(-1);
        const at = reply && mine.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING
          ? reply.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - this.turnGap() : null;
        want = at != null ? Math.max(top, Math.min(at, end)) : Math.max(top, end); // no reply written: where it ended
      }
      if (Math.abs(s.scrollTop - want) > 1) this.glide(want);
    }
  }

  // The phone's list of her messages (chaptersBtn): the one in view checked, a tap glides there.
  // A sheet from the bottom of the screen, over a dimmed conversation: numbered, the one in view
  // marked with a bar; a tap goes there.
  chaptersMenu() {
    if (this.pop?.classList.contains('chat-chapters')) return this.closePop();
    const list = this.chapters || [];
    if (!list.length) return;
    const rows = list.map((c, i) => h('button.chat-chapter' + (c.on() ? '.on' : ''), { type: 'button', role: 'menuitem', onclick: () => { this.closePop(); c.jump(); } },
      h('span.chat-chapter-n', { text: String(i + 1) }), h('span.chat-chapter-text', { text: c.title })));
    const el = h('div.chat-chapters', { role: 'menu', 'aria-label': 'Your messages' },
      h('div.chat-chapters-head', null, h('span', { text: 'Your messages' }), h('span.chat-chapters-count', { text: String(list.length) })),
      h('div.chat-chapters-list', null, rows));
    this.showPop(this.chaptersBtn, el);
    el.style.left = el.style.bottom = el.style.top = el.style.maxHeight = ''; // placed and sized by phone.css (a sheet), not beside the button
    document.body.append(el);
    el.querySelector('.chat-chapter.on')?.scrollIntoView({ block: 'center' });
  }

  // Her messages as chapters, as Work's Markdown outline (files.js buildOutline): a dash each at
  // the left, the one in view blue; hovering opens the list of their first lines; a click glides
  // there and lets go of following the end. Two or more of hers, or none.
  renderChapters() {
    const mine = [...this.turns.querySelectorAll(':scope > .chat-user')].filter((el) => el.querySelector('.chat-bubble, .chat-thumbs'));
    this.chapterSpy = this.chapterFit = null;
    this.chapters = [];
    this.chaptersBtn.hidden = !this.phone || mine.length < 2;
    if (mine.length < 2) { this.rail.replaceChildren(); return; }
    const title = (el) => shorten((el.querySelector('.chat-bubble')?.textContent || 'Image').replace(/\s+/g, ' ').trim() || 'Image', 70);
    const jump = (el) => () => {
      this.stick = false; this.pinned = null; this.userScrollAt = Date.now();
      const s = this.scroller;
      this.glide(el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - 16);
    };
    const dashes = mine.map((el) => { const d = h('div.md-dash.l2'); d.addEventListener('click', jump(el)); return d; });
    const items = mine.map((el) => { const it = h('div.md-outline-item.l2', null, h('span.md-outline-dash'), h('span.md-outline-text', { text: title(el) })); it.addEventListener('click', jump(el)); return it; });
    this.chapters = mine.map((el, i) => ({ title: title(el), jump: jump(el), on: () => items[i].classList.contains('on') }));
    const inner = h('div.md-rail-inner', null, ...dashes);
    // Many messages: the dashes closer together, in a column that keeps the one in view on screen.
    inner.style.gap = `${Math.max(3, Math.min(9, Math.floor((this.scroller.clientHeight * 0.6) / mine.length) - 2))}px`;
    this.rail.replaceChildren(inner, h('div.md-outline', null, ...items));
    this.chapterSpy = () => {
      const top = this.scroller.getBoundingClientRect().top + 80;
      let i = 0;
      mine.forEach((el, k) => { if (el.getBoundingClientRect().top <= top) i = k; });
      dashes.forEach((d, k) => d.classList.toggle('on', k === i));
      items.forEach((it, k) => it.classList.toggle('on', k === i));
      const d = dashes[i];
      if (d.offsetTop < inner.scrollTop || d.offsetTop > inner.scrollTop + inner.clientHeight - 8) inner.scrollTop = d.offsetTop - inner.clientHeight / 2;
    };
    // Hidden when the column has no room left of it, so it never covers words (as in Work).
    this.chapterFit = () => {
      const col = this.scroller.querySelector('.chat-col');
      if (col) this.rail.classList.toggle('no-room', col.getBoundingClientRect().left - this.scroller.getBoundingClientRect().left < 52);
    };
    this.chapterFit(); this.chapterSpy();
  }

  // Chat's own scrolling (her message to the top, following Claude's steps, the reply's start): an
  // eased glide, not a jump (her ask). A new target while it moves changes its course; her own
  // scrolling stops it (moved).
  glide(target) {
    if (Date.now() < (this.snapUntil || 0)) { this.glideTo = null; this.scroller.scrollTop = target; return; } // just opened
    this.glideTo = target;
    if (this.gliding) return;
    this.gliding = true;
    const step = () => {
      const s = this.scroller, to = this.glideTo;
      if (to == null || !s.clientHeight) { this.gliding = false; return; }
      const goal = Math.max(0, Math.min(to, s.scrollHeight - s.clientHeight));
      const d = goal - s.scrollTop;
      if (Math.abs(d) <= 1) { s.scrollTop = goal; this.gliding = false; this.glideTo = null; return; }
      s.scrollTop += Math.abs(d) < 6 ? Math.sign(d) * Math.min(Math.abs(d), 2) : d * 0.2;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // What shows just above a turn of the conversation (her message in the turns or still on its way in the tail).
  shownBefore(el) {
    let p = el.previousElementSibling;
    if (!p && el.parentElement === this.tail) p = this.turns.lastElementChild;
    while (p && (p.classList.contains('chat-ghost') || !p.getBoundingClientRect().height)) p = p.previousElementSibling;
    return p;
  }

  // The space between her message's bubble and what follows it, from the conversation on screen.
  turnGap() {
    const zoom = parseFloat(getComputedStyle(this.el).getPropertyValue('--chat-zoom')) || 1;
    for (const u of [...this.turns.querySelectorAll(':scope > .chat-user')].reverse()) {
      const next = u.nextElementSibling, bubble = u.querySelector('.chat-bubble');
      if (!next || !bubble || next.classList.contains('chat-user')) continue;
      const gap = next.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom;
      if (gap > 0 && gap < 200) return (this.gapSeen = gap);
    }
    return this.gapSeen || 40 * zoom;
  }

  // To the end: a glide (every view change while a conversation is shown is natural, her ask), at
  // once just after one is opened (snapUntil, render), so it doesn't travel through the history.
  // instant: the layout changed (a resize, zoom, the box growing as she types): the end stays put.
  toBottom(smooth = false, instant = false) {
    const s = this.scroller;
    if ((instant || Date.now() < (this.snapUntil || 0)) && !smooth) { this.glideTo = null; s.scrollTop = s.scrollHeight; this.updateJump(); return; }
    this.glide(s.scrollHeight);
  }
}
