'use strict';
// Work Chat Android: Chat on the phone. The phone runs Work's own interface (served by phone.cjs) with a
// window.cw of its own (phone-bridge.js) that comes here over the WebSocket. Each phone is bound to
// one folder of Work Chat (a window of the tray window, main.cjs trayUnits) and acts as that window:
// its calls run as that window's (the same Claude Code, conversations, terminals, files, pages and
// settings), so the PC and the phone are in sync and both can be used at once (her ask, 2026-12-06:
// "Keep everything in Sync").
//
// What keeps them in sync:
// - Conversations: both read the same transcripts. The running ones (Claude Code in a terminal of
//   this PC) come to the phone with each sync, as mirrors of the PC's terminals (chat.js adoptChats);
//   one started on the phone is taken in by the PC's Chat at once (as Work Remote does).
// - Claude Code's screen: the terminal's output goes to both. Its size is the PC's: the phone's copy
//   follows it (pty:size), so Chat reads the same screen on both.
// - The panels (src/phone.js): Files works on this PC's folder, as the window's own Files does; the
//   terminals are the window's panel terminals (a new one on the phone opens in the PC's panel too);
//   the browser shows pictures of the window's pages (remote-browser.cjs, as Work Remote does).
// - Chat's own saved state (pins, read marks, archived, settings, the sidebar's folders): Chat keeps it
//   in localStorage (cw.chat…). The phone starts with the PC's, its changes go to the PC, and the
//   PC's come back with each sync (only what changed: src/phone.js phoneHost.state). Each sync also says
//   which conversations she looks at on either side, so neither alerts for those (chat.js notify).
//
// Who may (2.6.44; limits that hold, 3.0): each phone signs in with an account of this PC
// (phone-accounts.cjs). An account with full access opens any folder. One restricted to folders she
// picked opens only those and what's inside them, with links and junctions followed (confine.cjs):
// its window, the sidebar's folders and their conversations (read, resumed or forked: by the folder
// each runs in, chat-sessions.cjs folderOf), Files, the folder picker (phone:dirs), uploads and
// downloads. Chat's saved state comes to it without the other folders and their conversations (the
// sidebar's lists, pins, read marks, archived, modes, efforts, side chats), and what it saves of
// those keeps the PC's others where they are. It has no panel terminals and no shell lines (`!`) in
// Claude Code, starts Claude Code only in a mode that asks (Manual, Accept edits or Plan), and can't
// change what reaches every folder: Claude Code's modes, commands, plugins and MCP servers, Chat's
// profile, or the folder's dev servers. It isn't a sandbox: Claude Code still acts as this PC's user
// when she approves it, and a project's own files (its hooks) can run programs.
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { allows } = require('./phone-accounts.cjs');
const { within, filesWithin, FILE_ARGS, readFits } = require('./confine.cjs');
const { shownHistory } = require('./terminal-history.cjs');

// A line closed because its account changed (closeAccount): phone-bridge.js says so.
const ACCOUNT_CHANGED = 4001;
// What the phone may ask of its window, as that window would.
const PASS = new Set([
  'chat:list', 'chat:read', 'chat:usage', 'chat:commands', 'chat:settings', 'chat:plugins', 'chat:plugins-available',
  'chat:plugin', 'chat:servers', 'chat:server', 'chat:profile', 'chat:set-profile',
  'claude-manager:load', 'claude-manager:save', 'claude-manager:replace', 'claude-manager:create-prompt', 'claude-manager:commands',
  'claude-manager:create-command', 'claude-manager:rename-mode', 'claude-manager:delete-mode',
  'claude-manager:rename-command', 'claude-manager:delete-command',
  'pty:attach', 'pty:alive', 'pty:write', 'pty:kill',
  'app:units', 'agents:status',
  'servers:list', 'servers:start', 'servers:stop', 'servers:ensure-file',
]);
// What a phone restricted to folders may not do: it reaches past them (every folder's Claude Code
// settings, the .dreaming above with Chat's profile, a dev server's own command).
const BEYOND = new Set([
  'chat:plugin', 'chat:server', 'chat:set-profile',
  'claude-manager:save', 'claude-manager:replace', 'claude-manager:create-prompt', 'claude-manager:create-command', 'claude-manager:rename-mode',
  'claude-manager:delete-mode', 'claude-manager:rename-command', 'claude-manager:delete-command',
  'servers:start', 'servers:ensure-file',
]);
// The modes a restricted phone starts Claude Code in: those that ask before acting.
const ASKING = new Set(['default', 'manual', 'acceptEdits', 'plan']);
// Files: the window's own actions, on paths inside its folder only. Which arguments are paths.
const FILES = FILE_ARGS;
// The phone's own (where the sidebar is shown), not the PC's.
const LOCAL_KEYS = new Set(['cw.chat.side']);
const storeKey = (k) => typeof k === 'string' && /^cw\.chat(\.|$)/.test(k) && !LOCAL_KEYS.has(k) && k.length <= 100;
const MAX_IMAGE = 32 * 1024 * 1024; // base64 characters of a picture attached on the phone
// Is file inside root, as text (the folder lists); `within` follows links for what the phone opens.
const inside = (root, file) => {
  if (typeof root !== 'string' || !root || typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Chat's saved lists, by what they name: folders (the sidebar's, the picker's, the sidebar's folded
// ones), conversations (lists and maps by ID), and side chats (by the conversation they're beside).
const FOLDER_LISTS = new Set(['cw.chat.sideFolders', 'cw.chat.folders', 'cw.chat.sideShut']);
const ID_LISTS = new Set(['cw.chat.pinned', 'cw.chat.archived']);
const ID_MAPS = new Set(['cw.chat.seen', 'cw.chat.modes', 'cw.chat.efforts']);
const ASIDES = 'cw.chat.asides';
const signInError = (message) => Object.assign(new Error(message), { code: 'sign-in' });
const parse = (v) => { try { return JSON.parse(v); } catch { return undefined; } };
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The phone's list put back into the PC's, in the phone's order: each of the PC's items it can't see
// stays after the item it followed on the PC (or first, if it led), and goes last if the phone took
// that item out. Items are strings, or side chats by their id.
function mergeList(pc, phone, hidden) {
  const keyOf = (x) => (typeof x === 'string' ? x : x?.id);
  const lead = [], after = new Map();
  let prev;
  for (const x of pc) {
    if (!hidden(x)) { prev = keyOf(x); if (!after.has(prev)) after.set(prev, []); }
    else if (prev === undefined) lead.push(x);
    else after.get(prev).push(x);
  }
  const out = [...lead];
  for (const x of phone) {
    out.push(x);
    const k = keyOf(x);
    if (after.has(k)) { out.push(...after.get(k)); after.delete(k); }
  }
  for (const rest of after.values()) out.push(...rest);
  return out;
}

// deps (main.cjs):
//   accounts: phone-accounts.cjs (check a phone's token, sign one in)
//   unit(folder, access): Promise<record>, the Work Chat window for that folder ('' the one on screen,
//   or, restricted, the first it may open), ready
//   units(): the folders with a Work Chat window open
//   run(record, channel, args): a Work action as that window's own
//   view(record, method, ...args): window.__app.phoneHost[method](...args) in that window
//   info(record): its app:info
//   chatFolder(id): the folder a conversation runs in, or null (chat-sessions.cjs folderOf)
//   sizes(record): [[ptyId, cols, rows]] of its terminals; history(record): [[ptyId, recent output, cut]]
//   toWindow(record, channel, ...args): an event to that window's own page
//   browser(record, args): its pages, for the phone (remote-browser.cjs action)
function createPhoneLink(deps) {
  const sessions = new Set();
  const of = (record) => [...sessions].filter((s) => s.record === record);
  let seq = 0;
  // What the phone draws a terminal it hasn't yet from: its output, or the PC's screen of it once that
  // output was cut (terminal-history.cjs).
  const history = (record, ids) => shownHistory(deps.history(record), ids, (cut) => deps.view(record, 'screens', cut));

  const limited = (s) => !s.auth.access.full;
  // A folder this phone may open (as text: the saved lists, a window's folder).
  const allowed = (s, p) => allows(s.auth.access, p);
  // A path this phone may open, where it really is.
  const reaches = (s, p) => typeof p === 'string' && path.isAbsolute(p) &&
    (s.auth.access.full || s.auth.access.folders.some((f) => within(f, p)));
  const refuse = () => { throw new Error('This phone’s account can’t open that folder.'); };
  const refuseHere = () => { throw new Error('This phone’s account can’t do that here. Use the PC, or an account with full access.'); };
  const folderOf = (id) => (typeof id === 'string' && deps.chatFolder ? deps.chatFolder(id) : null);
  // A conversation it may see in Chat's lists: one of its folders, or one with no transcript yet
  // (just started; nothing of it to show). One it reads, resumes or forks must be of its folders.
  const shownId = (s, id) => { const f = folderOf(id); return f === null || reaches(s, f); };
  const ownId = (s, id) => { const f = folderOf(id); return f !== null && reaches(s, f); };

  // Which items of a saved list or map a restricted phone sees.
  function visible(s, key) {
    if (FOLDER_LISTS.has(key)) return (x) => typeof x === 'string' && allowed(s, x);
    if (ID_LISTS.has(key) || ID_MAPS.has(key)) return (id) => typeof id === 'string' && shownId(s, id);
    if (key === ASIDES) return (r) => plain(r) && typeof r.parent === 'string' && ownId(s, r.parent);
    return null;
  }

  // Chat's saved state for a phone: without the folders, and their conversations, its account can't
  // open (their names stay on the PC).
  function storeOut(s, store) {
    if (!limited(s)) return store;
    const out = { ...store };
    for (const [k, v] of Object.entries(out)) {
      const shown = visible(s, k);
      if (!shown || typeof v !== 'string') continue;
      const value = parse(v);
      if (ID_MAPS.has(k)) out[k] = JSON.stringify(plain(value) ? Object.fromEntries(Object.entries(value).filter(([id]) => shown(id))) : {});
      else out[k] = JSON.stringify(Array.isArray(value) ? value.filter(shown) : []);
    }
    return out;
  }
  // What a restricted phone saves of those: into the PC's own as it is now, which keeps the rest.
  async function storeIn(s, key, value) {
    const shown = limited(s) && visible(s, key);
    if (!shown) return value;
    const pc = parse(await deps.view(s.record, 'getStore', key));
    const mine = value === null ? undefined : parse(value);
    if (ID_MAPS.has(key)) {
      const kept = plain(pc) ? Object.entries(pc).filter(([id]) => !shown(id)) : [];
      const own = plain(mine) ? Object.entries(mine).filter(([id]) => shown(id)) : [];
      return JSON.stringify(Object.fromEntries([...kept, ...own]));
    }
    const merged = mergeList(Array.isArray(pc) ? pc : [], (Array.isArray(mine) ? mine : []).filter(shown), (x) => !shown(x));
    return JSON.stringify(key === 'cw.chat.folders' ? merged.slice(0, 8) : merged);
  }

  // The folder picker on the phone (src/phone.js pickFolder): the folders in one, or (no path) where
  // to start: this PC's drives and home for full access, else the account's folders.
  function dirs(s, p) {
    const exists = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
    if (!p) {
      const roots = s.auth.access.full
        ? [os.homedir(), ...'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => l + ':\\')]
        : s.auth.access.folders;
      return { path: '', parent: null, dirs: roots.filter(exists).map((d) => ({ name: d, path: d })) };
    }
    if (typeof p !== 'string' || !path.isAbsolute(p) || !allowed(s, p) || !reaches(s, p)) refuse();
    const here = path.resolve(p);
    let list = [];
    try { list = fs.readdirSync(here, { withFileTypes: true }); } catch (e) { throw new Error('Can’t read that folder: ' + (e.code || e.message)); }
    const out = list.filter((d) => (d.isDirectory() || (d.isSymbolicLink() && exists(path.join(here, d.name))))
      && !/^\$|^System Volume Information$/i.test(d.name))
      .map((d) => ({ name: d.name, path: path.join(here, d.name) }))
      .filter((d) => reaches(s, d.path))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })).slice(0, 1000);
    const up = path.dirname(here);
    return { path: here, parent: up !== here && allowed(s, up) ? up : '', dirs: out };
  }

  // A restricted phone's terminals: only Chat's Claude Codes (no panel terminals), and no shell
  // lines into them (Claude Code runs a line typed after `!` as a command, without asking).
  function ptyAllowed(s, ch, args) {
    if (!limited(s)) return true;
    if (!s.chats.has(args[0])) return false;
    if (ch === 'pty:write') {
      const data = typeof args[1] === 'string' ? args[1].replace(/^\x1b\[200~/, '').replace(/^[\s\x00-\x1f]+/, '') : '';
      if (data.startsWith('!')) return false;
    }
    return true;
  }

  async function call(s, ch, args) {
    const record = s.record;
    if (record.win.isDestroyed()) throw new Error('This folder’s window closed on the PC.');
    if (!Array.isArray(args)) args = [];
    if (limited(s) && BEYOND.has(ch)) refuseHere();
    switch (ch) {
      case 'app:info': return s.info;
      // The folders with a window on the PC (lit in the sidebar), those it may open.
      case 'app:units': return deps.units().filter((p) => allowed(s, p));
      case 'phone:dirs': return dirs(s, typeof args[0] === 'string' ? args[0] : '');
      // Another of the sidebar's folders: its conversations, if this phone may open it.
      case 'chat:list': if (typeof args[1] === 'string' && args[1] && !(allowed(s, args[1]) && reaches(s, args[1]))) refuse(); break;
      // A conversation of another folder: not for a phone that can't open it. One with no folder known
      // yet (just started, its transcript not written or not indexed) answers as missing, unread.
      case 'chat:read':
        if (limited(s) && !ownId(s, args[0])) { if (folderOf(args[0]) !== null) refuse(); return { missing: true }; }
        break;
      // A Claude Code of Chat keeps the PC's size (phone-bridge.js follows pty:size); a panel terminal
      // takes the size of whoever looks at it last (src/phone.js).
      case 'pty:resize': return s.chats.has(args[0]) || !ptyAllowed(s, ch, args) ? null : deps.run(record, ch, args);
      case 'pty:attach': case 'pty:alive': case 'pty:write': case 'pty:kill':
        if (!ptyAllowed(s, ch, args)) {
          if (ch === 'pty:write' && s.chats.has(args[0])) throw new Error('Shell lines (!) aren’t open to this phone’s account.');
          refuseHere();
        }
        break;
      case 'phone:sync': return sync(s, Array.isArray(args[0]) ? args[0] : [], Array.isArray(args[1]) ? args[1].filter((x) => typeof x === 'string' && x.length < 100).slice(0, 8) : []);
      case 'phone:turn': return turn(s, args[0]);
      case 'phone:release': return release(s, args[0]);
      case 'phone:store': {
        const [key, value] = args;
        if (!storeKey(key) || (value !== null && (typeof value !== 'string' || value.length > 2e6))) return false;
        return deps.view(record, 'setStore', key, await storeIn(s, key, value), s.id);
      }
      // A panel terminal opened or closed on the phone: in the PC window's panel too.
      case 'phone:terminal': {
        if (limited(s)) refuseHere();
        const t = await deps.view(record, 'addTerm');
        if (!Number.isSafeInteger(t?.id)) throw new Error('No terminal opened on the PC.');
        // At the phone's size, which shows it now.
        const { cols, rows } = args[0] && typeof args[0] === 'object' ? args[0] : {};
        if (Number.isInteger(cols) && Number.isInteger(rows)) await deps.run(record, 'pty:resize', [t.id, cols, rows]);
        return { ...t, output: (await history(record, [t.id])).output.get(t.id) || '' };
      }
      // A click on the phone's plan usage: the PC reads /usage as a click there would (src/phone.js
      // phoneHost usage); the reading reaches the phone with its next sync (cw.chat.usage).
      case 'phone:usage': return deps.view(record, 'usage');
      case 'phone:close-terminal': return Number.isSafeInteger(args[0]) && !limited(s) ? deps.view(record, 'closeTerm', args[0]) : false;
      // Its conversation's own browser (a restricted phone's only of a conversation it may open).
      case 'phone:browser': {
        const [what, key] = args;
        return deps.browser(record, what, typeof key === 'string' && key && (!limited(s) || ownId(s, key)) ? key : undefined);
      }
      case 'chat:image': {
        const data = typeof args[0] === 'string' && args[0].length <= MAX_IMAGE ? Buffer.from(args[0], 'base64') : null;
        return data?.length ? deps.run(record, ch, [data]) : null;
      }
      case 'claude-manager:launch': return launch(s, args);
    }
    if (Object.hasOwn(FILES, ch)) {
      if (!filesWithin([record.workspace].filter(Boolean), ch, args) || (limited(s) && !filesWithin(s.auth.access.folders, ch, args))) {
        throw new Error('Only this folder’s files are on the phone.');
      }
      if (ch === 'fs:read') await readFits(args[0]);
      return deps.run(record, ch, args);
    }
    if (!PASS.has(ch)) throw new Error('Not on the phone yet.');
    const value = await deps.run(record, ch, args);
    // Ended from the phone (a side chat closed, a terminal tab): the PC lets go of it too.
    if (ch === 'pty:kill' && Number.isSafeInteger(args[0])) deps.toWindow(record, 'pty:exit', args[0], 0);
    return value;
  }

  // A conversation started (or picked up again) on the phone: Claude Code starts on the PC, as the
  // window's own, and the PC's Chat takes it in at once (chat.js adoptChats), at the PC's size.
  async function launch(s, args) {
    let session = args[2];
    if (limited(s)) {
      // Only Chat's own start (a conversation), in a folder of its own, from a conversation of its
      // own, with folders of its own added, in a mode that asks.
      if (!session || typeof session !== 'object') refuseHere();
      const cwd = typeof session.cwd === 'string' && session.cwd ? session.cwd : s.record.workspace;
      if (!reaches(s, cwd)) refuse();
      const again = session.resume === true ? session.id : session.forkFrom;
      if (again != null && !ownId(s, String(again))) refuse();
      if (Array.isArray(session.addDirs) && session.addDirs.some((d) => !reaches(s, d))) refuse();
      session = { ...session, permissionMode: ASKING.has(session.permissionMode) ? session.permissionMode : 'default' };
      args = [args[0], args[1], session];
    } else if (session && typeof session === 'object' && typeof session.cwd === 'string' && session.cwd && !allowed(s, session.cwd)) refuse();
    const result = await deps.run(s.record, 'claude-manager:launch', args);
    if (session && typeof session === 'object' && Number.isSafeInteger(result?.id) && !s.record.win.isDestroyed()) {
      s.chats.add(result.id);
      const chat = session.chat && typeof session.chat === 'object' ? session.chat : {};
      const sized = await deps.view(s.record, 'adopt', { ...chat, id: session.id, ptyId: result.id, account: session.account || '',
        cwd: session.cwd, permission: session.permissionMode || '', forkFrom: session.forkFrom || null, started: session.resume === true,
        config: args[0] && typeof args[0] === 'object' ? args[0] : null, phone: true }).catch(() => null);
      // Its size, the PC's once its Chat took it in: the phone draws it at that size from its first output
      // (terminal.js spawn); the pty:size sent meanwhile came before the phone knew the terminal. The size
      // the PC's Chat gave it, not the terminal's now: that resize is a message main handles a moment
      // later (her phone, 2026-12-10: the answer still said 80x24).
      const given = sized && Array.isArray(sized[result.id]) ? sized[result.id] : null;
      if (given?.length === 2 && given.every((n) => Number.isInteger(n) && n > 0)) return { ...result, size: given };
      const size = deps.sizes(s.record).find(([id]) => id === result.id);
      if (size) return { ...result, size: [size[1], size[2]] };
    }
    return result;
  }

  // The phone types into a Claude Code of the PC's (a message, a command): it waits for the window's
  // turn, as the PC's Chat does for its own (chat.js writeTurn), so the two never type at once.
  // Held until the phone lets go, it closes, or 2 minutes pass (src/phone.js phoneHost.turn).
  async function turn(s, ptyId) {
    if (!Number.isSafeInteger(ptyId)) return null;
    const token = await deps.view(s.record, 'turn', ptyId);
    if (token && !sessions.has(s)) { deps.view(s.record, 'release', token).catch(() => {}); return null; } // gone meanwhile
    if (token) s.turns.add(token);
    return token || null;
  }
  async function release(s, token) {
    if (typeof token !== 'string' || !s.turns.delete(token)) return false;
    return deps.view(s.record, 'release', token);
  }

  // What changed on the PC since the phone last asked: its running conversations (with the recent
  // output of those the phone doesn't have yet), its panel terminals (none for a restricted phone),
  // their sizes, and what changed of Chat's saved state.
  async function sync(s, known, looking) {
    const st = await deps.view(s.record, 'state', s.id, looking);
    const chats = Array.isArray(st?.chats) ? st.chats : [];
    const terms = limited(s) ? [] : Array.isArray(st?.terms) ? st.terms : [];
    s.chats = new Set(chats.map((c) => c.ptyId));
    const have = new Set(known.filter(Number.isSafeInteger));
    const ids = new Set([...s.chats, ...terms.map((t) => t.ptyId)]);
    const missing = [...ids].filter((id) => !have.has(id));
    const { output, drawn } = missing.length ? await history(s.record, missing) : { output: new Map(), drawn: new Map() };
    const reply = {
      chats, terms,
      output: [...ids].map((id) => [id, output.get(id) || '']),
      sizes: deps.sizes(s.record).filter(([id]) => ids.has(id)),
      drawn: [...drawn].map(([id, [cols, rows]]) => [id, cols, rows]), // the size each screen in output was drawn at
      looking: Array.isArray(st?.looking) ? st.looking : [],
      now: Date.now(), // this PC's clock (chat.js hostClock)
    };
    if (st?.store && Object.keys(st.store).length) reply.store = storeOut(s, st.store);
    return reply;
  }

  // A phone gone: what it held is let go.
  function drop(s) {
    if (!sessions.delete(s)) return;
    if (s.record.win.isDestroyed()) return;
    for (const token of s.turns) deps.view(s.record, 'release', token).catch(() => {});
    s.turns.clear();
    deps.view(s.record, 'forget', s.id).catch(() => {});
  }

  const unitsFor = (s, list) => (Array.isArray(list) ? list.filter((p) => typeof p === 'string' && allowed(s, p)) : []);

  return {
    // A phone's WebSocket is open (phone.cjs): bound to the folder's window, it gets that window's
    // app:info (as the phone's) and Chat's saved state, to start with; and a key of its own for the
    // files it downloads, uploads or shows (phone.cjs file, upload).
    // Signed in (token): an account's, with what it may open; else the phone is asked to sign in.
    async connect(peer, { folder, token }) {
      const auth = deps.accounts.check(token);
      if (!auth) throw signInError(token ? 'This phone was signed out. Sign in again with an account of this PC.' : 'Sign in with an account of this PC.');
      if (!auth.access.full && !auth.access.folders.length) throw signInError('This phone’s account has no folders to open.');
      const record = await deps.unit(folder, auth.access);
      if (!allows(auth.access, record.workspace)) throw new Error('This phone’s account can’t open that folder.');
      // Only what a page needs from the window's app:info: nothing saved on this PC goes to a phone.
      const all = await deps.info(record);
      const base = {};
      for (const k of ['platform', 'home', 'sep', 'appearance', 'shell', 'ptyAvailable']) if (k in all) base[k] = all[k];
      const id = 'phone-' + (++seq);
      const s = { id, record, peer, auth, key: crypto.randomBytes(18).toString('base64url'), turns: new Set(), chats: new Set() };
      if (!reaches(s, record.workspace)) throw new Error('This phone’s account can’t open that folder.');
      const st = await deps.view(record, 'state', id);
      const store = {};
      for (const [k, v] of Object.entries(storeOut(s, st?.store || {}))) if (storeKey(k) && typeof v === 'string') store[k] = v;
      s.info = { ...base, platform: 'phone', argChat: true, argTray: true, argRemote: false, argChatOpen: null, argOpen: undefined,
        argUrl: undefined, argWorkspace: record.workspace, phone: { pc: deps.pcName(), folder: record.workspace || null, key: s.key,
          account: auth.name, access: auth.access } };
      sessions.add(s);
      return { hello: { info: s.info, store }, call: (ch, args) => call(s, ch, args), close: () => drop(s) };
    },
    signIn: (name, password, phone) => deps.accounts.signIn(name, password, phone),
    // An account changed or went, or one phone was signed out: their lines end (each comes back
    // signed in again, with what the account now allows, or is asked to sign in).
    closeAccount(accountId, phoneId) {
      for (const s of [...sessions]) if (s.auth.accountId === accountId && (!phoneId || s.auth.phoneId === phoneId)) { drop(s); s.peer.close(ACCOUNT_CHANGED); }
    },
    online: () => new Set([...sessions].map((s) => s.auth.phoneId)),
    // A file of a phone's folder (phone.cjs): its full path, or null for another key or a path outside it.
    file(key, file) {
      const s = [...sessions].find((x) => x.key === key);
      return s && !s.record.win.isDestroyed() && inside(s.record.workspace, file) && within(s.record.workspace, file) && reaches(s, file) &&
        path.resolve(file) !== path.resolve(s.record.workspace) ? path.resolve(file) : null;
    },
    folder(key, dir) {
      const s = [...sessions].find((x) => x.key === key);
      return s && !s.record.win.isDestroyed() && inside(s.record.workspace, dir) && within(s.record.workspace, dir) && reaches(s, dir) ? path.resolve(dir) : null;
    },
    // An event to the phones on this window (pty:data, pty:exit, pty:size, fs:changed, app:units…);
    // a restricted phone hears only of Chat's Claude Codes, not the panel's terminals.
    event(record, ch, args) { for (const s of sessions) if (s.record === record) send(s, ch, args); },
    eventAll(ch, args) { for (const s of sessions) send(s, ch, args); },
    // The window closed: its phones go back to the start (they connect again to another).
    closeWindow(record) { for (const s of of(record)) { drop(s); s.peer.close(); } },
    closeAll() { for (const s of [...sessions]) { drop(s); s.peer.close(); } },
    count: () => sessions.size,
  };

  function send(s, ch, args) {
    if (ch === 'app:units') return s.peer.event(ch, [unitsFor(s, args[0])]);
    if (limited(s) && /^pty:/.test(ch) && Array.isArray(args) && Number.isSafeInteger(args[0]) && !s.chats.has(args[0])) return;
    s.peer.event(ch, args);
  }
}

module.exports = { createPhoneLink, PASS, FILES, storeKey, inside, mergeList };
