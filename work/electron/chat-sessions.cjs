'use strict';
// Chat (work/src/chat): Claude Code's conversations, read-only. Nothing here writes to ~/.claude.
//   list(cwd)            the folder's conversations, newest first: [{ id, name, first: [texts], mtime, size }]
//   read(cwd, id, from)  a transcript from byte `from`, whole lines only: { text, next, size } or { missing }
//                        (through Work Remote, `limit` bytes at most: see fitLine)
//   usage()              plan usage, from the usage-meter mod's record: { fiveHour, weekly, at } or null
//   settings()           Claude Code's default model, each model's effort and the default permission mode (settings.json)
//   folderOf(id)         the folder a conversation runs in (its cwd), in either profile, or null
//   find(id)             a conversation by its ID, in either profile: { id, folder, account, entry (as list gives it) } or null
// Transcripts are <home>/.claude/projects/<cwd, each non-alphanumeric character a dash>/<id>.jsonl.
// Each takes the profile last: '' for ~/.claude, 'claudee' for ~/.claudee (the CLAUDE_CONFIG_DIR of
// claudee commands, laid out the same).
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 4 * 1024 * 1024;
const LINE_MAX = 64 * 1024 * 1024; // one line (a pasted image) can be large; past this, give up on it
const HEAD = 256 * 1024, TAIL = 1024 * 1024;
// Work Remote: a read travels to the PC in control in one call, which has 15 s for the round trip.
// 192 KB, as a download's piece (remote-download.cjs): through a slow tunnel, escaped and sealed, it
// still makes it.
const REMOTE_READ = 192 * 1024;
// The list through Work Remote: her first words, enough for a title, not whole prompts.
const REMOTE_FIRST = 300;

// A line too big to travel: its images go (a note shows where they were) and any other long text is
// cut. Still too big: '' (the line is skipped).
function fitLine(line, limit) {
  let entry;
  try { entry = JSON.parse(line); } catch { return ''; }
  const most = Math.floor(limit / 4);
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return typeof v === 'string' && v.length > most ? v.slice(0, most) + '…' : v;
    if (v.type === 'image' && v.source) return { type: 'text', text: '[Image not shown through Work Remote]' };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  const text = JSON.stringify(walk(entry)) + '\n';
  return Buffer.byteLength(text) <= limit ? text : '';
}

// For the phone (her report, 2026-12-20: a 119 MB conversation stayed blank after the app was closed and
// opened again; 135 pieces, 70 MB). Nearly all of it was screenshots from tool steps, each written twice,
// and Claude Code's own request records. A long line goes without what Chat doesn't draw; a tool step's
// images stay only in the file's last PHONE_IMAGES bytes (so while she follows it, too), a note in place
// of older ones. Her own images stay.
const PHONE_LINE = 16 * 1024; // shorter lines go as they are
const PHONE_IMAGES = 2 * 1024 * 1024;
const PHONE_SCAN = 32 * 1024 * 1024; // the most of the file gone through for one answer
const PHONE_NOTE = '[Older image: open this conversation on the PC to see it]';
// What transcript.js take() reads. Any other long line goes as {}: still a line, since an /effort is
// placed by the number of lines before it (chat.js keepEffort).
const DRAWN = new Set(['user', 'assistant', 'system', 'attachment', 'summary', 'agent-name', 'agent-color', 'permission-mode']);

function phoneLine(line, limit, images) {
  if (line.length <= PHONE_LINE) return line;
  let entry;
  try { entry = JSON.parse(line); } catch { return fitLine(line, limit); }
  if (!entry || typeof entry !== 'object') return '{}\n';
  if (!DRAWN.has(entry.type) && typeof entry.uuid !== 'string') return '{}\n';
  // Claude Code's second copy of a tool's result: Chat takes only its patch, IDs and answers.
  const extra = entry.toolUseResult;
  if (Array.isArray(extra) || typeof extra === 'string') delete entry.toolUseResult;
  else if (extra && typeof extra === 'object') {
    const cut = (v) => {
      if (Array.isArray(v)) return v.map(cut);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'structuredPatch' ? x : cut(x)]));
      return typeof v === 'string' && v.length > 8192 ? '' : v;
    };
    entry.toolUseResult = cut(extra);
  }
  if (!images && Array.isArray(entry.message?.content)) {
    for (const b of entry.message.content) {
      if (b?.type === 'tool_result' && Array.isArray(b.content)) b.content = b.content.map((x) => (x?.type === 'image' ? { type: 'text', text: PHONE_NOTE } : x));
    }
  }
  const text = JSON.stringify(entry) + '\n';
  return Buffer.byteLength(text) <= limit ? text : fitLine(text, limit);
}

// As much of the file from `from` as fits `limit` once each line is made for the phone, so a long
// conversation is a few answers, not one for each long line. null: no whole line there (read's own way).
function phonePiece(file, from, size, limit) {
  const out = [];
  let next = from, bytes = 0, full = false;
  while (!full && next < size && next - from < PHONE_SCAN) {
    let length = Math.min(CHUNK, size - next), buf = readRange(file, next, length);
    while (buf.indexOf(0x0a) < 0 && length < Math.min(LINE_MAX, size - next)) {
      length = Math.min(length * 2, LINE_MAX, size - next);
      buf = readRange(file, next, length);
    }
    const start = next;
    let at = 0;
    for (let nl = buf.indexOf(0x0a); nl >= 0; nl = buf.indexOf(0x0a, at)) {
      const text = phoneLine(buf.subarray(at, nl + 1).toString('utf8'), limit, size - (start + at) <= PHONE_IMAGES);
      const n = Buffer.byteLength(text);
      if (out.length && bytes + n > limit) { full = true; break; }
      out.push(text); bytes += n;
      at = nl + 1; next = start + at;
    }
    if (!at) break;
  }
  return next > from ? { text: out.join(''), next, size } : null;
}

const folderKey = (cwd) => String(cwd || '').replace(/[^A-Za-z0-9]/g, '-');

function readRange(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n);
  } finally { fs.closeSync(fd); }
}

// The text of her first message, as typed (tags and all; the renderer splits it), and the
// session's name (Claude Code's agent-name lines; the last one wins).
function describe(file, size) {
  const head = readRange(file, 0, Math.min(size, HEAD)).toString('utf8');
  const tail = size > HEAD ? readRange(file, Math.max(HEAD, size - TAIL), Math.min(TAIL, size - HEAD)).toString('utf8') : '';
  let name = '', summary = '';
  const first = []; // her first few messages: the renderer takes the first with typed text
  const scan = (text, head) => {
    for (const line of text.split('\n')) {
      if (!line.startsWith('{')) continue;
      if (line.includes('"type":"agent-name"')) {
        try { const o = JSON.parse(line); if (typeof o.agentName === 'string') name = o.agentName.trim() || name; } catch {}
      } else if (line.includes('"type":"summary"')) {
        try { const o = JSON.parse(line); if (typeof o.summary === 'string') summary = o.summary; } catch {}
      } else if (head && first.length < 4 && line.includes('"type":"user"') && !line.includes('"isMeta":true') && !line.includes('"isSidechain":true')
        && !/"origin":\{"kind":"(?:peer|coordinator)"/.test(line)) { // another agent's message isn't hers
        try {
          const c = JSON.parse(line).message?.content;
          if (Array.isArray(c) && c.some((b) => b?.type === 'tool_result')) continue;
          const text = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b) => b?.type === 'text')?.text : '';
          if (text) first.push(String(text).slice(0, 2000));
        } catch {
          // Cut off at the head's end (a message with big images runs past it): its text from what's
          // there, which comes before the images when she typed some.
          const m = /"type":"text","text":"((?:[^"\\]|\\.)*)"/.exec(line);
          try { if (m) first.push(JSON.parse(`"${m[1]}"`).slice(0, 2000)); } catch {}
        }
      }
    }
  };
  scan(head, true);
  if (tail) scan(tail, false);
  return { name: name || summary, first };
}

function createChatSessions({ home }) {
  const config = (account) => path.join(home, account === 'claudee' ? '.claudee' : '.claude');
  const described = new Map(); // file -> { mtime, size, name, first }

  function list(cwd, account) {
    if (!cwd) return [];
    const dir = path.join(config(account), 'projects', folderKey(cwd));
    let names;
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      const id = n.endsWith('.jsonl') ? n.slice(0, -6) : '';
      if (!ID.test(id)) continue;
      const file = path.join(dir, n);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile() || !st.size) continue;
      let d = described.get(file);
      if (!d || d.mtime !== st.mtimeMs || d.size !== st.size) {
        try { d = { mtime: st.mtimeMs, size: st.size, ...describe(file, st.size) }; } catch { continue; }
        described.set(file, d);
      }
      if (!d.name && !d.first.length) continue; // nothing she said yet: a session that never started
      out.push({ id, name: d.name, first: d.first, mtime: d.mtime, size: d.size });
    }
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, 300);
  }

  // The session's file: in the folder's own directory, else wherever Claude Code put it (a
  // session started elsewhere). Only an ID, never a path, comes from the page.
  function fileOf(cwd, id, account) {
    if (!ID.test(String(id))) throw new Error('Not a conversation ID.');
    const projects = path.join(config(account), 'projects');
    if (cwd) {
      const own = path.join(projects, folderKey(cwd), id + '.jsonl');
      if (fs.existsSync(own)) return own;
    }
    let dirs = [];
    try { dirs = fs.readdirSync(projects); } catch {}
    for (const d of dirs) {
      const f = path.join(projects, d, id + '.jsonl');
      if (fs.existsSync(f)) return f;
    }
    return null;
  }

  // limit: through Work Remote, the most it answers at once (REMOTE_READ).
  // phone: for Work Chat Android, without what would hold it up (phoneLine).
  function read(cwd, id, from = 0, account, limit, phone = false) {
    const file = fileOf(cwd, id, account);
    if (!file) return { missing: true };
    const size = fs.statSync(file).size;
    // A negative `from`: only its last -from bytes, from the first whole line in them (Work Chat Android:
    // a conversation running on the PC that she isn't looking at; chat.js pull).
    if (Number.isSafeInteger(from) && from < 0) {
      let start = Math.max(0, size + from);
      if (start > 0) {
        const nl = readRange(file, start - 1, Math.min(CHUNK, size - start + 1)).indexOf(0x0a);
        start = nl < 0 ? size : start + nl;
      }
      from = start;
    }
    from = Number.isSafeInteger(from) && from >= 0 ? from : 0;
    if (from > size) from = 0; // the file was replaced
    if (from === size) return { text: '', next: from, size };
    if (phone && limit) {
      const piece = phonePiece(file, from, size, limit);
      if (piece) return piece;
    }
    let length = Math.min(limit || CHUNK, size - from);
    for (;;) {
      const buf = readRange(file, from, length);
      const end = buf.lastIndexOf(0x0a);
      if (end >= 0 && limit && end + 1 > limit) {
        // A long line came in: the whole lines that fit, or that line alone, made to fit.
        let cut = 0;
        for (let i = buf.indexOf(0x0a); i >= 0 && i < limit; i = buf.indexOf(0x0a, i + 1)) cut = i + 1;
        if (cut) return { text: buf.subarray(0, cut).toString('utf8'), next: from + cut, size };
        const first = buf.indexOf(0x0a) + 1;
        return { text: fitLine(buf.subarray(0, first).toString('utf8'), limit), next: from + first, size };
      }
      if (end >= 0) return { text: buf.subarray(0, end + 1).toString('utf8'), next: from + end + 1, size };
      if (from + buf.length >= size) return { text: '', next: from, size }; // a line still being written
      if (length >= LINE_MAX) { // a line too long to show: skip it
        const skip = readRange(file, from + length, Math.min(CHUNK, size - from - length)).indexOf(0x0a);
        return { text: '', next: skip >= 0 ? from + length + skip + 1 : size, size };
      }
      length = Math.min(length * 2, LINE_MAX, size - from);
    }
  }

  // usage-meter saves a reading after each reply in any chat: { t, h, w, hr, wr } (time, 5-hour
  // and weekly percent, their reset times). The newest one across its records.
  function usage(account) {
    const store = path.join(config(account), 'plugins', 'store');
    let files = [];
    try { files = fs.readdirSync(store).filter((f) => /^usage-meter_.*\.json$/.test(f)); } catch { return null; }
    // Only readings taken in this profile's own conversations (s: the session): another profile's
    // usage-meter can write into this store, and its account has other limits (her 2026-12-04
    // report: claudee's 3% / 26% shown for main's 25% / 63%). A reading without a session is skipped.
    const projects = path.join(config(account), 'projects');
    let folders = [];
    try { folders = fs.readdirSync(projects); } catch {}
    // A session that wrote no transcript is this profile's too when Claude Code kept its environment
    // here (session-env/<id>): Chat's /usage reading (no message sent), one just started. Her report
    // (2026-12-10, "the usage meter isn't refreshing"): the newest readings came from such sessions and
    // were skipped, so the meter stayed on an older one.
    const envs = path.join(config(account), 'session-env');
    const mine = new Map();
    const ours = (s) => {
      if (typeof s !== 'string' || !/^[\w-]{8,}$/.test(s)) return false;
      if (!mine.has(s)) mine.set(s, fs.existsSync(path.join(envs, s)) || folders.some((d) => fs.existsSync(path.join(projects, d, s + '.jsonl'))));
      return mine.get(s);
    };
    let best = null;
    for (const f of files) {
      let data;
      try { data = JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')); } catch { continue; }
      for (const [key, v] of Object.entries(data || {})) {
        if (!key.startsWith('history') || !Array.isArray(v)) continue;
        for (let i = v.length - 1; i >= 0; i--) {
          const r = v[i];
          if (!r || !Number.isFinite(r.t) || (best && r.t <= best.t)) break;
          if (ours(r.s)) { best = r; break; }
        }
      }
    }
    if (!best) return null;
    const pct = (n) => (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null);
    return { at: best.t, fiveHour: { used: pct(best.h), resetsAt: best.hr || null }, weekly: { used: pct(best.w), resetsAt: best.wr || null } };
  }

  // Claude Code's defaults, and the files Chat's settings open in Files (settings.json, her personal instructions).
  // profiles: the ones there are ('' always; 'claudee' when ~/.claudee is there).
  function settings(account) {
    const files = { settings: path.join(config(account), 'settings.json'), instructions: path.join(config(account), 'CLAUDE.md') };
    const profiles = ['', ...(fs.existsSync(config('claudee')) ? ['claudee'] : [])];
    try {
      const s = JSON.parse(fs.readFileSync(files.settings, 'utf8').replace(/^﻿/, ''));
      const efforts = {};
      for (const [model, v] of Object.entries(s.modelSettings || {})) if (typeof v?.effortLevel === 'string') efforts[model] = v.effortLevel;
      const mode = s.permissions?.defaultMode;
      return { model: typeof s.model === 'string' ? s.model : '', efforts, permissionMode: typeof mode === 'string' ? mode : '', files, profiles };
    } catch { return { model: '', efforts: {}, permissionMode: '', files, profiles }; }
  }

  // The "/" list's own part: her skills and commands (the folder's .claude, then ~/.claude), then her
  // enabled plugins' (as /plugin:name). [{ name, hint, desc, source: 'project'|'user'|'plugin', plugin }]
  function commands(cwd, account) {
    const out = [];
    const seen = new Set();
    const add = (c) => { if (out.length < 400 && NAME.test(c.name) && !seen.has(c.name)) { seen.add(c.name); out.push(c); } };
    const fromDir = (dir, source, plugin = '') => {
      const prefix = plugin ? plugin + ':' : '';
      for (const skill of listDir(path.join(dir, 'skills'))) {
        const md = head(path.join(dir, 'skills', skill, 'SKILL.md'));
        if (md === null) continue;
        const { meta } = frontmatter(md);
        if (meta['user-invocable'] === 'false') continue;
        // Claude Code calls a skill by its folder's name, whatever its front matter says.
        add({ name: prefix + (plugin && meta.name || skill), hint: meta['argument-hint'] || '', desc: meta.description || '', source, plugin, kind: 'skill' });
      }
      // Commands: .md files, those in subfolders named "folder:name".
      const walk = (sub, depth) => {
        for (const n of listDir(path.join(dir, 'commands', sub))) {
          const rel = sub ? sub + '/' + n : n;
          if (n.endsWith('.md')) {
            const md = head(path.join(dir, 'commands', rel));
            if (md === null) continue;
            const { meta, body } = frontmatter(md);
            const first = body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
            add({ name: prefix + rel.slice(0, -3).replace(/\//g, ':'), hint: meta['argument-hint'] || '', desc: meta.description || first, source, plugin, kind: 'command' });
          } else if (depth < 2 && !n.startsWith('.')) walk(rel, depth + 1);
        }
      };
      walk('', 0);
    };
    const base = config(account);
    if (cwd && path.resolve(cwd) !== path.resolve(home)) fromDir(path.join(cwd, '.claude'), 'project');
    fromDir(base, 'user');
    // Plugins: installed_plugins.json (v2: { plugins: { "name@marketplace": [{ installPath }] } }),
    // unless settings.json's enabledPlugins turns one off.
    let installed = {}, enabled = {};
    try { installed = JSON.parse(fs.readFileSync(path.join(base, 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {}; } catch {}
    try { enabled = JSON.parse(fs.readFileSync(path.join(base, 'settings.json'), 'utf8').replace(/^﻿/, '')).enabledPlugins || {}; } catch {}
    for (const [key, entries] of Object.entries(installed)) {
      if (enabled[key] === false) continue;
      const at = Array.isArray(entries) ? entries.at(-1)?.installPath : null;
      if (typeof at === 'string' && path.isAbsolute(at)) fromDir(at, 'plugin', key.split('@')[0]);
    }
    return out;
  }

  // The folder a conversation runs in (its transcript's cwd), in either profile, or null when no
  // transcript of it is here yet. For folder limits (3.0): Work Chat Android's accounts and Work Remote's
  // shared folder read, resume and fork only conversations of their folders. A folder never changes,
  // so each is read once; the index of IDs is read again only for an ID it lacks, at most every 5 s.
  const folders = new Map(); // id -> cwd
  let index = new Map(), indexed = 0; // id -> file
  let owners = new Map(); // id -> its profile ('' or 'claudee')
  function reindex() {
    const next = new Map(), whose = new Map();
    for (const account of ['', 'claudee']) {
      const projects = path.join(config(account), 'projects');
      let dirs = [];
      try { dirs = fs.readdirSync(projects); } catch { continue; }
      for (const d of dirs) {
        let names = [];
        try { names = fs.readdirSync(path.join(projects, d)); } catch { continue; }
        for (const n of names) {
          const k = n.slice(0, -6).toLowerCase();
          if (n.endsWith('.jsonl') && ID.test(k) && !next.has(k)) { next.set(k, path.join(projects, d, n)); whose.set(k, account); }
        }
      }
    }
    index = next;
    owners = whose;
    indexed = Date.now();
  }
  // The first whole line with a cwd, however far in. Her report (2026-12-11, a conversation that
  // never showed through Work Remote, its message stuck at "Sending…"): the first line with a cwd was
  // her first message, 456 KB with a pasted picture, and only the first 256 KB were read, so no folder
  // was found and the host answered "missing". A transcript with no cwd yet is read on from where the
  // last look stopped (scanned), not from the start each time Chat asks.
  const scanned = new Map(); // file -> { at: bytes looked through, skipping: inside a line past LINE_MAX }
  const CWD = Buffer.from('"cwd"');
  function cwdOf(file) {
    let size;
    try { size = fs.statSync(file).size; } catch { return null; }
    let { at = 0, skipping = false } = scanned.get(file) || {};
    if (at > size) { at = 0; skipping = false; } // the file was replaced
    let carry = Buffer.alloc(0);
    try {
      while (at + carry.length < size) {
        const piece = readRange(file, at + carry.length, Math.min(CHUNK, size - at - carry.length));
        if (!piece.length) break;
        const buf = carry.length ? Buffer.concat([carry, piece]) : piece;
        let start = 0;
        for (let nl = buf.indexOf(0x0a); nl >= 0; nl = buf.indexOf(0x0a, start)) {
          if (skipping) skipping = false; // the end of a line too long to read
          else {
            const line = buf.subarray(start, nl);
            if (line.indexOf(CWD) >= 0) {
              try {
                const cwd = JSON.parse(line.toString('utf8')).cwd;
                if (typeof cwd === 'string' && path.isAbsolute(cwd)) { scanned.delete(file); return cwd; }
              } catch {}
            }
          }
          start = nl + 1;
        }
        at += start;
        carry = buf.subarray(start);
        if (carry.length > LINE_MAX) { at += carry.length; carry = Buffer.alloc(0); skipping = true; }
        else if (skipping) { at += carry.length; carry = Buffer.alloc(0); }
      }
    } catch { return null; }
    scanned.set(file, { at, skipping }); // a line still being written is read again next time
    return null;
  }
  function folderOf(id) {
    if (!ID.test(String(id))) return null;
    const k = String(id).toLowerCase();
    if (folders.has(k)) return folders.get(k);
    if (!index.has(k) && Date.now() - indexed > 5000) reindex();
    const file = index.get(k);
    const cwd = file ? cwdOf(file) : null;
    if (cwd) folders.set(k, cwd);
    return cwd;
  }

  // Opened by its ID (the sidebar's search, her ask 2026-12-11): where it runs, in which profile, and its
  // entry as the folder's list gives it (for its title). Looked for again when not indexed (a conversation just begun).
  function find(id) {
    if (!ID.test(String(id))) return null;
    const k = String(id).toLowerCase();
    if (!index.has(k)) reindex();
    const folder = folderOf(k);
    if (!folder || !index.has(k)) return null;
    const account = owners.get(k) || '';
    const listed = list(folder, account).find(c => c.id.toLowerCase() === k);
    return { id: listed?.id || k, folder, account, entry: listed || null };
  }
  return { list, read, usage, settings, commands, folderOf, find };
}

// Chat's launch request (claude-manager:launch's session), checked before any of it reaches Claude
// Code's command line. Returns the clean session, undefined for none; throws on anything else.
// The picker's four (aliases), and its More models (Claude Code 2.1.334's other IDs, as the app lists them).
const CHAT_MODELS = ['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-5', 'claude-sonnet-5',
  'claude-sonnet-4-6', 'claude-fable-5-1', 'claude-fable-5', 'claude-haiku-4-5'];
// DeepSeek's (its Anthropic API, api-docs.deepseek.com, 2026-12-04): a conversation on DeepSeek launches
// through claude-deepseek-env.cmd (claude-manager.cjs), which takes DEEPSEEK_API_KEY.
const DEEPSEEK_MODELS = ['deepseek-flash[1m]', 'deepseek-v4-pro'];
const CHAT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Chat's picker, plus dontAsk: a past conversation resumes in its last mode, which may be that one.
const CHAT_MODES = ['auto', 'manual', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'];
const isFolder = (p) => !!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory();
function chatSession(s) {
  if (s == null) return undefined;
  if (typeof s !== 'object' || !ID.test(String(s.id))) throw new Error('Not a conversation ID.');
  if (s.provider != null && s.provider !== 'deepseek') throw new Error('Unknown model provider.');
  if (s.model != null && !CHAT_MODELS.includes(s.model) && !(s.provider === 'deepseek' && DEEPSEEK_MODELS.includes(s.model))) throw new Error('Unknown model.');
  if (s.effort != null && !CHAT_EFFORTS.includes(s.effort)) throw new Error('Unknown effort level.');
  if (s.permissionMode != null && !CHAT_MODES.includes(s.permissionMode)) throw new Error('Unknown permission mode.');
  if (s.account != null && s.account !== 'claudee') throw new Error('Unknown profile.');
  // Bypass only starts a new conversation, as in the app; a resumed one can't take it.
  if (s.permissionMode === 'bypassPermissions' && (s.resume === true || s.forkFrom != null)) throw new Error('Bypass permissions is only for a new conversation.');
  // A fork: a copy of another conversation under this new ID.
  if (s.forkFrom != null && (!ID.test(String(s.forkFrom)) || s.resume === true)) throw new Error('Not a conversation to fork.');
  // The conversation's own folder (Chat's picker can move the window on to another): absolute, there.
  const cwd = s.cwd == null ? undefined : s.cwd;
  if (cwd !== undefined && (typeof cwd !== 'string' || !path.isAbsolute(cwd) || /[\x00-\x1f]/.test(cwd) || !isFolder(cwd))) throw new Error('Not a folder for the conversation.');
  // Folders she added in Chat's box before the conversation started (--add-dir).
  const addDirs = s.addDirs == null ? [] : Array.isArray(s.addDirs) ? s.addDirs.slice(0, 8) : null;
  if (!addDirs || addDirs.some((d) => typeof d !== 'string' || !path.isAbsolute(d) || /[\x00-\x1f"]/.test(d) || !isFolder(d))) throw new Error('Not a folder to add.');
  return { id: s.id, resume: s.resume === true, forkFrom: s.forkFrom || undefined, model: s.model || undefined, effort: s.effort || undefined, permissionMode: s.permissionMode || undefined,
    addDirs: addDirs.length ? addDirs : undefined, account: s.account || undefined, cwd, provider: s.provider || undefined };
}

const NAME = /^[\w][\w:.-]{0,80}$/;
const listDir = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
// The start of a file (its front matter and first lines), or null.
function head(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { fs.closeSync(fd); }
}

// "---" front matter: simple "key: value" lines (quotes taken off; a folded value's lines joined).
function frontmatter(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1].toLowerCase();
      const v = kv[2].trim();
      meta[key] = /^[|>][+-]?$/.test(v) ? '' : v.replace(/^(["'])([\s\S]*)\1$/, '$2');
    } else if (key && /^\s+\S/.test(line)) meta[key] = (meta[key] ? meta[key] + ' ' : '') + line.trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

module.exports = { REMOTE_READ, REMOTE_FIRST, createChatSessions, chatSession, folderKey, SESSION_ID: ID, frontmatter };
