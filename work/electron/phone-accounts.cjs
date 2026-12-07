'use strict';
// Work Chat Android's accounts (her ask, 2026-12-07: "apply the same connection as Work Remote: pair code,
// account, and password"; "a manager in remote section: I can manage the folder permissions for each
// phone"; "two modes: full access and restricted to certain selected folder"). An account is a name,
// a password and what it may open: every folder (full) or only the folders she picked, with what's
// inside them. A phone signs in once with an account's name and password (over the pinned TLS line,
// phone.cjs) and gets a token of its own; the PC keeps only its hash. Settings › Remote lists each
// account's phones; signing one out, changing the password or deleting the account ends its token.
// Kept in Work's own data (not in any folder), passwords as scrypt hashes, as Work Remote's are.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { createAttemptThrottle } = require('./remote-throttle.cjs');
const { renameRetry } = require('../../src/rename-retry.cjs');

const derive = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_ACCOUNTS = 32, MAX_PHONES = 16, MAX_FOLDERS = 64;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('base64url');
const cleanName = (n) => (typeof n === 'string' ? n.trim().replace(/\s+/g, ' ') : '');
const validName = (n) => n.length > 0 && n.length <= 64;
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && Buffer.byteLength(p) <= 1024;
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const key = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();

// Is file inside root (or root itself)? Case-insensitive, as Windows' paths are.
function within(root, file) {
  if (typeof root !== 'string' || typeof file !== 'string' || !path.isAbsolute(root) || !path.isAbsolute(file)) return false;
  const rel = path.relative(key(root), key(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// What an account may open: { full: true } or { full: false, folders: [...] }.
function accessOf(a) { return a.access === 'full' ? { full: true, folders: [] } : { full: false, folders: [...a.folders] }; }
function allows(access, folder) {
  if (!access) return false;
  if (access.full) return typeof folder === 'string' && path.isAbsolute(folder);
  return access.folders.some((f) => within(f, folder));
}

function cleanFolders(list) {
  if (!Array.isArray(list)) return [];
  const out = [], seen = new Set();
  for (const f of list) {
    if (typeof f !== 'string' || !path.isAbsolute(f) || f.length > 1024) continue;
    const r = path.resolve(f);
    if (seen.has(key(r))) continue;
    seen.add(key(r));
    out.push(r);
  }
  return out.slice(0, MAX_FOLDERS);
}

// file: where they're kept (Work's data folder). onChange(accountId|null): an account changed or went
// (its phones' lines end, phone-link.cjs).
function createPhoneAccounts({ file, onChange = () => {}, throttle = createAttemptThrottle() } = {}) {
  let accounts = load();

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(raw?.accounts) ? raw.accounts.filter((a) => a && typeof a.id === 'string' && validName(cleanName(a.name))
        && typeof a.salt === 'string' && typeof a.hash === 'string').map((a) => ({
        id: a.id, name: cleanName(a.name), salt: a.salt, hash: a.hash, access: a.access === 'full' ? 'full' : 'folders',
        folders: cleanFolders(a.folders), created: Number(a.created) || 0,
        phones: Array.isArray(a.phones) ? a.phones.filter((p) => p && typeof p.id === 'string' && typeof p.token === 'string').map((p) => ({
          id: p.id, token: p.token, name: String(p.name || 'Phone').slice(0, 80), since: Number(p.since) || 0, seen: Number(p.seen) || 0 })) : [],
      })) : [];
    } catch { return []; }
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ version: 1, accounts }, null, 1), { mode: 0o600 });
    renameRetry(temp, file);
  }
  const find = (id) => accounts.find((a) => a.id === id);
  const hashOf = async (password, salt) => (await derive(String(password).normalize('NFC'), Buffer.from(salt, 'base64'), 32, SCRYPT)).toString('base64');

  // What Settings › Remote shows: never a hash or a token. online: the phones with a line open now.
  function list(online = new Set()) {
    return accounts.map((a) => ({ id: a.id, name: a.name, access: a.access, folders: [...a.folders], created: a.created,
      phones: a.phones.map((p) => ({ id: p.id, name: p.name, since: p.since, seen: p.seen, online: online.has(p.id) })) }));
  }

  // Add (no id) or change an account. A new account needs a password; a changed one only if she
  // gives one, which signs its phones out. Folders: those picked, for 'folders'.
  async function saveAccount({ id, name, password, access, folders } = {}) {
    const a = id ? find(id) : null;
    if (id && !a) throw new Error('That account isn’t here any more.');
    const n = name === undefined && a ? a.name : cleanName(name);
    if (!validName(n)) throw new Error('Give the account a name (up to 64 characters).');
    if (accounts.some((x) => x !== a && sameName(x.name, n))) throw new Error(`There is an account called “${n}” already.`);
    const mode = access === undefined && a ? a.access : access === 'full' ? 'full' : 'folders';
    const dirs = folders === undefined && a ? a.folders : cleanFolders(folders);
    if (mode === 'folders' && !dirs.length) throw new Error('Pick at least one folder, or give it full access.');
    if (!a && !validPassword(password)) throw new Error('The password needs at least 8 characters.');
    if (a && password !== undefined && password !== '' && !validPassword(password)) throw new Error('The password needs at least 8 characters.');
    if (!a && accounts.length >= MAX_ACCOUNTS) throw new Error('That’s as many accounts as Work Chat Android keeps.');
    const next = a ? { ...a } : { id: crypto.randomBytes(9).toString('base64url'), phones: [], created: Date.now() };
    next.name = n; next.access = mode; next.folders = mode === 'folders' ? dirs : [];
    if (password) {
      next.salt = crypto.randomBytes(16).toString('base64');
      next.hash = await hashOf(password, next.salt);
      next.phones = []; // a new password: its phones sign in again
    }
    accounts = a ? accounts.map((x) => (x === a ? next : x)) : [...accounts, next];
    save();
    if (a) onChange(a.id);
    return list();
  }

  function remove(id) {
    if (!find(id)) return list();
    accounts = accounts.filter((a) => a.id !== id);
    save();
    onChange(id);
    return list();
  }

  function signOut(id, phoneId) {
    const a = find(id);
    if (!a || !a.phones.some((p) => p.id === phoneId)) return list();
    a.phones = a.phones.filter((p) => p.id !== phoneId);
    save();
    onChange(id, phoneId);
    return list();
  }

  // A phone signs in: { token, account: { name, access } }, or an error with code 'wrong' or 'wait'
  // (seconds in .wait). Wrong passwords slow down per account name, as Work Remote's do.
  async function signIn(name, password, phoneName) {
    const n = cleanName(name);
    const fail = (code, message, wait) => Object.assign(new Error(message), { code, wait });
    if (!validName(n) || typeof password !== 'string' || Buffer.byteLength(password) > 1024) throw fail('wrong', 'Wrong account or password.');
    const tkey = n.toLowerCase();
    if (!throttle.begin(tkey)) {
      const wait = Math.ceil(throttle.wait(tkey) / 1000) || 1;
      throw fail('wait', `Too many tries. Wait ${wait} s, then try again.`, wait);
    }
    let ok = false;
    try {
      const a = accounts.find((x) => sameName(x.name, n));
      // An unknown name costs the same time as a known one.
      const hash = await hashOf(password, a ? a.salt : crypto.randomBytes(16).toString('base64'));
      ok = !!a && crypto.timingSafeEqual(Buffer.from(hash, 'base64'), Buffer.from(a.hash, 'base64'));
      if (!ok) throw fail('wrong', 'Wrong account or password.');
      const token = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      a.phones = [...a.phones, { id: crypto.randomBytes(9).toString('base64url'), token: hashToken(token),
        name: String(phoneName || 'Phone').replace(/[\x00-\x1f]/g, '').trim().slice(0, 80) || 'Phone', since: now, seen: now }].slice(-MAX_PHONES);
      save();
      return { token, account: { name: a.name, access: accessOf(a) } };
    } finally { throttle.end(tkey, ok); }
  }

  // A token from a phone: its account and phone, or null (signed out, or never signed in).
  function check(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const h = hashToken(token);
    for (const a of accounts) {
      const p = a.phones.find((x) => x.token === h);
      if (p) {
        if (Date.now() - p.seen > 60e3) { p.seen = Date.now(); try { save(); } catch {} }
        return { accountId: a.id, phoneId: p.id, name: a.name, phone: p.name, access: accessOf(a) };
      }
    }
    return null;
  }

  return { list, save: saveAccount, remove, signOut, signIn, check, count: () => accounts.length };
}

module.exports = { createPhoneAccounts, allows, within, cleanFolders };
