// What Chat reads from Claude Code (its /usage, /context and /rewind screens, its footer) and the
// plain helpers that turn a transcript into what's on screen. No DOM here, so tests can load it
// (work/test/chat-screens.test.mjs); chat.js gives these the terminal's lines.
import { splitUserText, quoteParts, typedText } from './transcript.js';
import { quoted } from './compose.js';

export const CONTEXT = 1_000_000; // the window counted against until a /context report names the model's own

// Claude Code's /usage screen: "Current session" and "Current week (all models)", each with "N% used"
// and "Resets 6:40am (Asia/Tokyo)" or "Resets Dec 4, 11pm (…)". Null until both are there (it says
// "Refreshing usage…" first).
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function resetDate(text, now = new Date()) {
  const m = /^(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[3]) % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const d = new Date(now);
  d.setSeconds(0, 0); d.setHours(hour, Number(m[4] || 0));
  if (m[1]) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month < 0) return null;
    d.setMonth(month, Number(m[2]));
    if (d < now - 864e5) d.setFullYear(d.getFullYear() + 1);
  } else if (d < now) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export function parseUsageScreen(lines, now = new Date()) {
  if (lines.some((l) => /Refreshing usage/i.test(l))) return null;
  const read = (title) => {
    const i = lines.findIndex((l) => title.test(l));
    if (i < 0) return null;
    const near = lines.slice(i + 1, i + 4);
    const used = near.map((l) => /(\d+(?:\.\d+)?)%\s*used/i.exec(l)).find(Boolean);
    if (!used) return null;
    const reset = near.map((l) => /Resets\s+(.+?)(?:\s*\([^)]*\))?\s*$/i.exec(l.trim())).find(Boolean);
    return { used: Number(used[1]), resetsAt: reset ? resetDate(reset[1], now) : null };
  };
  const fiveHour = read(/^\s*Current session\b/i), weekly = read(/^\s*Current week \(all models\)/i);
  return fiveHour && weekly ? { fiveHour, weekly } : null;
}

// Claude Code's /context report (Markdown): its totals, the category table, and the other tables
// (MCP tools, agents, skills…) as { title, rows: [[cell…]] }.
export const ctxNumber = (s) => {
  const m = /([\d.]+)\s*([km])?/i.exec(String(s).replace(/,/g, ''));
  return m ? Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2]?.toLowerCase()] || 1) : 0;
};
export function parseContext(text) {
  const out = { model: '', used: 0, total: 0, usedText: '', totalText: '', pctText: '', cats: [], sections: [] };
  const model = /\*\*Model:\*\*\s*([^\n]+)/.exec(text);
  if (model) out.model = model[1].trim();
  const tok = /\*\*Tokens:\*\*\s*([\d.,]+\s*[km]?)\s*\/\s*([\d.,]+\s*[km]?)\s*(?:\(([^)]+)\))?/i.exec(text);
  if (tok) Object.assign(out, { usedText: tok[1].trim(), totalText: tok[2].trim(), pctText: tok[3] || '', used: ctxNumber(tok[1]), total: ctxNumber(tok[2]) });
  for (const part of text.split(/\n(?=###\s)/)) {
    const title = /^###\s+(.+)/.exec(part)?.[1].trim();
    if (!title) continue;
    const rows = part.split('\n').filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s|:-]+\|\s*$/.test(l))
      .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    if (rows.length < 2) continue;
    const body = rows.slice(1);
    if (/usage by category/i.test(title)) {
      out.cats = body.filter((c) => c[0]).map(([name, n, p]) => ({ name, text: n || '', tokens: ctxNumber(n), pct: p || '',
        deferred: /\(deferred\)/i.test(name), free: /^free space$/i.test(name), buffer: /buffer/i.test(name) }));
    } else out.sections.push({ title, rows: body.filter((c) => c[0]) });
  }
  return out;
}
// The context window of the model the conversation runs on: the total of its last /context report
// when that report is of this model (Haiku's is 400k, Opus's 1M), else CONTEXT.
const bareModel = (id) => String(id || '').trim().replace(/-\d{8}$/, '').replace(/\[1m\]$/i, '').toLowerCase();
const parsedReports = new WeakMap(); // the status line asks at every render; a report is read once
// The last /context report, parsed, when it is of the model the conversation now runs on; else null.
// The status line and the Context popup both go by it, so they never show different windows.
export function contextReport(meta) {
  const report = meta?.context;
  if (!report) return null;
  if (!parsedReports.has(report)) parsedReports.set(report, parseContext(report.text));
  const r = parsedReports.get(report);
  if (r.model && meta.model && bareModel(r.model) !== bareModel(meta.model)) return null;
  return r;
}
// known: the windows earlier reports named, by model (chat.js windows(); Chat runs no /context of its
// own, her 2026-12-06 ask), for a conversation without a report of its own.
export function contextWindow(meta, known = null) {
  return contextReport(meta)?.total || (meta?.model && known?.[bareModel(meta.model)]) || CONTEXT;
}
// A report's window, to keep for its model: [model, total], or null.
export function reportWindow(meta) {
  const r = contextReport(meta);
  const model = bareModel(r?.model || meta?.model);
  return r?.total && model ? [model, r.total] : null;
}

// Permission modes. Claude Code's transcript may say "default" for Manual.
export const BYPASS = 'bypassPermissions';
export const permissionKey = (m) => (m === 'default' ? 'manual' : m || '');
// Claude Code's footer, under its message box, names the mode (2.1.334: "⏵⏵ accept edits on",
// "⏸ plan mode on", "⏵⏵ auto mode on", "⏸ manual mode on"; nothing in Manual until Shift+Tab).
// lines: the terminal's rows on screen, top to bottom. Only the rows under the box count.
const FOOTER_MODE = /(accept edits|plan mode|auto mode|manual mode|bypass permissions) on\b/i;
const FOOTER_KEY = { 'accept edits': 'acceptEdits', 'plan mode': 'plan', 'auto mode': 'auto', 'manual mode': 'manual', 'bypass permissions': BYPASS };
export function footerMode(lines) {
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) {
    const text = lines[i] || '';
    if (/^\s*─{3,}/.test(text)) return null; // the box's bottom edge: the footer is below it
    const m = text.match(FOOTER_MODE);
    if (m) return FOOTER_KEY[m[1].toLowerCase()];
  }
  return null;
}

// Why /fast didn't turn fast mode on, as Claude Code 2.1.336 shows it on its screen only (the
// transcript gets just "Fast mode OFF"): "Fast mode requires usage credits · … to turn them on",
// "Fast mode unavailable due to network…", "Fast mode is currently unavailable", "Fast mode disabled…",
// "Usage credits aren't available for your plan". The last such line on screen, or null.
const FAST_BLOCKED = /(Fast mode (?:requires usage credits|unavailable|is currently unavailable|disabled)\b.*|Usage credits aren't available for your plan.*)$/;
// Claude Code's working line, as its screen shows it while a turn runs: a turning glyph, its word
// (hers too, if she set spinnerVerbs), then "(12s · ↓ 1.2k tokens · esc to interrupt)". Returns the
// word with its "…" ("Pondering…"), the lowest one on the screen, or null. Chat keeps its own timer.
const SPINNER = /^\s*[·✢✳✶✻✽*]\s+(\S[^…()]{0,60}…)/;
export function spinnerWord(lines) { return spinnerLine(lines)?.word ?? null; }
// The same line in full: { row, word, tokens } (tokens as shown, "1.2k", or '' before any).
export function spinnerLine(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = String(lines[i] || ''), m = SPINNER.exec(line);
    if (m) return { row: i, word: m[1].trim(), tokens: /([\d.,]+[kKmM]?) tokens\b/.exec(line)?.[1] || '' };
  }
  return null;
}

export function fastBlocked(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = FAST_BLOCKED.exec(String(lines[i] || '').trimEnd());
    if (m) return m[1].trim();
  }
  return null;
}

export const kTokens = (n) => {
  if (n >= 999_500) return `${+(n / 1e6).toFixed(1)}M`; // 999.6k would round to "1000k"
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
};
export const shorten = (s, n = 60) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

export function ago(ts, now = Date.now()) {
  const t = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!t) return '';
  const s = (now - t) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) { const m = Math.max(1, Math.round(s / 60)); return m === 1 ? 'a minute ago' : `${m} minutes ago`; }
  if (s < 86400) { const n = Math.round(s / 3600); return n === 1 ? 'an hour ago' : `${n} hours ago`; }
  if (s < 2 * 86400) return 'yesterday';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---------- Claude Code's /rewind, read from its terminal (2.1.334) ----------
// The list: "Restore the code and/or conversation to the point before…", her messages oldest first,
// then "(current)"; ❯ marks the one picked, Up moves. Enter on one offers what to restore:
// "1. Restore code and conversation", "2. Restore conversation", "Summarize…", "Never mind".
// Restored, her message is back in Claude Code's box. lines: the screen without its right panel.
export const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export function rewindList(lines) {
  const head = lines.findIndex((l) => /Restore the code and\/or conversation to the point before/.test(l));
  if (head < 0) return null;
  for (let i = head + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*❯\s?(.*\S)\s*$/);
    if (m) return { selected: m[1].trim(), sig: lines.slice(head).join('\n') };
  }
  return null;
}
export function rewindOptions(lines) {
  const opts = [];
  for (const l of lines) {
    const m = l.match(/^\s*(❯)?\s*(\d)\.\s+(.+?)\s*$/);
    if (m && /^(Restore|Summarize|Never mind)/.test(m[3])) opts.push({ text: m[3], on: !!m[1] });
  }
  return opts.length ? opts : null;
}
// Her message as Claude Code's list shows it: the start of its first line, or a paste's label.
export const isPrompt = (b) => b.type === 'user' && !b.mid && b.parts.some((p) => p.kind === 'user' || p.kind === 'paste');
export function promptKey(b) {
  const first = b.parts.find((p) => p.kind === 'user' || p.kind === 'paste');
  if (!first) return '';
  if (first.kind === 'paste') return '[Pasted text';
  const lines = first.text.split('\n');
  const line = lines.find((l) => noImages(l)) || lines.find((l) => l.trim());
  return (noImages(line) || norm(line)).slice(0, 80);
}
// Claude Code's "[Image #n]" labels, which its list and the transcript don't always place alike (her
// 2026-12-06 report: a message starting with a picture wasn't found in the rewind list).
const noImages = (s) => norm(String(s || '').replace(/\[Image #\d+\]/g, ' '));
// A row of the list is this message: one starts the other (the list cuts long lines with "…" and
// may run lines together). Image labels count on neither side.
export function sameKey(row, key) {
  const s = (noImages(row) || norm(row)).replace(/\s*…$/, '');
  return !!key && !!s && (s.startsWith(key) || (s.length >= 12 && key.startsWith(s)));
}
// Her text as Markdown, quotes as "> " lines, without the Claude app's markers.
export const cleanText = (text) => quoteParts(text).map((p) => (p.kind === 'quote' ? quoted(p.text) : p.text)).join('\n\n');
// Her message back as text for the box: what she typed, pastes in full.
export const promptText = (b) => b.parts.filter((p) => p.kind === 'user' || p.kind === 'paste' || p.kind === 'command').map((p) => (p.kind === 'user' ? cleanText(p.text) : p.text)).join('\n\n');

// The greeting, as the app's: mostly the time of day, sometimes the weekday, sometimes anything.
// {n} is her name; without one, it goes with the comma or space before it. Ours, in the app's manner.
export const GREETINGS = {
  night: ['Hello, night owl', 'Burning the midnight oil, {n}?', 'Still up, {n}?', 'Late one tonight, {n}?'],
  morning: ['Good morning, {n}', 'Morning, {n}', 'Coffee and Claude time?', 'A fresh start, {n}', 'Rise and shine, {n}'],
  afternoon: ['Good afternoon, {n}', 'Afternoon, {n}', 'How’s the day going, {n}?', 'Afternoon focus, {n}?'],
  evening: ['Good evening, {n}', 'Evening, {n}', 'How was your day, {n}?', 'Winding down, {n}?'],
  days: { 1: ['Happy Monday, {n}', 'New week, {n}'], 5: ['Happy Friday, {n}', 'Almost the weekend, {n}'],
    6: ['Happy Saturday, {n}', 'Weekend mode, {n}?'], 0: ['Happy Sunday, {n}', 'Sunday session, {n}?'] },
  any: ['Hi {n}, how are you?', 'What’s on your mind, {n}?', 'Back at it, {n}', 'Welcome back, {n}', 'What are we making today?', 'Ready when you are, {n}'],
};
export function greeting(name, seed = Math.random(), now = new Date()) {
  const hour = now.getHours();
  const part = hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : hour < 22 ? 'evening' : 'night';
  const day = GREETINGS.days[now.getDay()] || [];
  const pool = seed < 0.6 ? GREETINGS[part] : seed < 0.75 && day.length ? day : seed < 0.75 ? GREETINGS[part] : GREETINGS.any;
  const pick = pool[Math.floor(((seed * 7919) % 1) * pool.length)];
  return name ? pick.replace('{n}', () => name) : pick.replace(/,?\s*\{n\}/, ''); // a function: "$&" in a name stays as typed
}

// A listed conversation's title: Claude Code's name for it, else her first typed words.
export function listTitle(item) {
  if (item.name) return item.name;
  for (const raw of item.first || []) {
    const typed = splitUserText(raw).find(([k]) => k === 'user' || k === 'command');
    if (typed) return shorten(typed[0] === 'user' ? typedText(typed[1]) : typed[1]);
  }
  return 'Untitled';
}

// The entries as blocks on screen: her turn (one bubble per message), a run of tool calls, a reply.
export const INTERRUPTED = /^\[Request interrupted by user/;
// done: the last turn is over too (Chat isn't waiting on Claude), so it can be read as a whole (promote).
export function blocks(entries, { done = false } = {}) {
  const out = [];
  let cur = null;
  for (const e of entries) {
    if (e.kind === 'user' || e.kind === 'paste' || e.kind === 'command' || e.kind === 'image') {
      if (cur?.type === 'user' && cur.uuid === e.uuid) cur.parts.push(e);
      else out.push(cur = { type: 'user', uuid: e.uuid, ts: e.ts, parts: [e], mid: !!e.mid });
    } else if (e.kind === 'tool') {
      if (cur?.type === 'tools') cur.tools.push(e);
      else out.push(cur = { type: 'tools', tools: [e] });
    } else if (e.kind === 'agent') {
      if (cur?.type === 'agent') { cur.texts.push(e.text); cur.ts = e.ts; }
      else out.push(cur = { type: 'agent', texts: [e.text], ts: e.ts });
    } else if (e.kind === 'note' && cur?.type === 'tools' && cur.tools.some((t) => INTERRUPTED.test(t.result?.text || ''))) {
      continue; // the tool line already says "interrupted"
    } else out.push(cur = { type: e.kind, text: e.text, ts: e.ts, model: e.model, ...(e.label ? { label: e.label } : {}) });
  }
  // A Claude turn that ended on thinking, with no reply (stopped, or rewound to, mid-turn): Claude Code
  // writes Claude's own thinking empty and the words meant for her as a thinking block, so those last
  // words are the reply (her 2026-12-05 report: after a rewind, a reply showed as "Thought"). Other
  // models' thinking (DeepSeek's reasoning) stays thinking.
  const promote = (from, to) => {
    if (out.slice(from, to).some((b) => b.type === 'agent')) return;
    for (let k = to - 1; k >= from; k--) {
      const b = out[k];
      if (b.type === 'note' || b.type === 'error') continue;
      if (b.type === 'thinking' && /^claude-/.test(b.model || '')) out[k] = { type: 'agent', texts: [b.text], ts: b.ts, thought: true };
      return;
    }
  };
  let from = 0;
  for (let i = 0; i <= out.length; i++) {
    if (i < out.length && !(out[i].type === 'user' && !out[i].mid)) continue;
    if (i < out.length || done) promote(from, i);
    from = i + 1;
  }
  // A turn's reply ends where her next message starts; its copy and time show there.
  // One pass from the end (a long conversation is redrawn often): next is the first block after i that isn't a note.
  let next = null;
  for (let i = out.length - 1; i >= 0; i--) {
    const b = out[i];
    if (b.type === 'agent') b.end = !next || (next.type === 'user' && !next.mid); // a message sent while Claude worked doesn't end its turn
    if (b.type !== 'note' && b.type !== 'error') next = b;
  }
  return out;
}
