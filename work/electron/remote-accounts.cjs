
'use strict';

const fs = require('node:fs');
const { renameRetry } = require('../../src/rename-retry.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { parseCode } = require('./remote-wire.cjs');
const { relayUrl } = require('./remote-transport.cjs');
const { DEFAULT_NODES, validNode } = require('./remote-network.cjs');

// Connection settings, from the settings screen. stun: host[:port] servers a PC asks for its public
// address when trying a direct link; the defaults answered from China in testing (2026-12-01).
// nodes: the EasyTier shared nodes a Work network uses to introduce its PCs (remote-network.cjs).
// downloads: where a host's files go on this PC; '' is this PC's Downloads folder.
const DEFAULT_SETTINGS = Object.freeze({
  connection: 'direct', relay: '', stun: Object.freeze(['stun.chat.bilibili.com:3478', 'stun.hitv.com:3478']), nodes: DEFAULT_NODES,
  downloads: '',
});
const stunPattern = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::\d{1,5})?$/;
function checkSettings(patch, current) {
  const next = { ...current };
  if ('connection' in patch) {
    if (!['direct', 'relay'].includes(patch.connection)) throw new Error('Choose direct or relay.');
    next.connection = patch.connection;
  }
  if ('relay' in patch) {
    const value = typeof patch.relay === 'string' ? patch.relay.trim() : '';
    if (value) {
      try { next.relay = relayUrl(value); }
      catch { throw new Error('The relay address must start with https:// (http:// only for 127.0.0.1 or localhost).'); }
    } else next.relay = '';
  }
  if ('stun' in patch) {
    const list = (Array.isArray(patch.stun) ? patch.stun : String(patch.stun || '').split(/[\s,]+/)).map(s => String(s).trim()).filter(Boolean);
    if (list.length > 4 || list.some(s => !stunPattern.test(s) || Number(s.split(':')[1] ?? 3478) > 65535)) {
      throw new Error('List up to four STUN servers as host or host:port, separated by commas.');
    }
    next.stun = list;
  }
  if ('nodes' in patch) {
    const list = (Array.isArray(patch.nodes) ? patch.nodes : String(patch.nodes || '').split(/[\s,]+/)).map(s => String(s).trim()).filter(Boolean);
    if (list.length > 8 || list.some(node => !validNode(node))) {
      throw new Error('List up to eight shared nodes as tcp://host:port (or udp, ws, wss, quic), separated by commas.');
    }
    next.nodes = list;
  }
  if ('downloads' in patch) {
    const value = typeof patch.downloads === 'string' ? patch.downloads.trim() : '';
    if (value && (!path.isAbsolute(value) || value.length > 1024)) throw new Error('Choose a folder on this PC for downloads.');
    next.downloads = value;
  }
  return next;
}

const derive = promisify(crypto.scrypt);
const validPassword = p => typeof p === 'string' && p.length >= 8 && Buffer.byteLength(p) <= 1024;
const validName = name => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 128;

function storeRemoteAccounts(workData, safeStorage, sameDir) {
  const file = path.join(workData, 'remote.json');
  let db = { accounts: [], history: [], identity: null };
  try {
    db = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(db.accounts) || !Array.isArray(db.history)) throw new Error('Invalid Work Remote data.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const commit = next => {
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      renameRetry(temp, file);
    } finally {
      try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    db = next;
  };

  const secretStorage = () => {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('Encrypted credential storage is not available on this PC.');
    }
  };
  const encrypt = text => { secretStorage(); return safeStorage.encryptString(text).toString('base64'); };
  const decrypt = cipher => { secretStorage(); return safeStorage.decryptString(Buffer.from(cipher, 'base64')); };

  const forFolder = folder => db.accounts.find(a => sameDir(a.folder, folder));
  const get = id => db.accounts.find(a => a.id === id);
  const publicAccount = ({ id, folder, name, created }) => ({ id, folder, name, created });
  const publicHistory = ({ id, host, folder, account, lastUsed }) => ({ id, host, folder, account, lastUsed });
  const hash = async password => {
    if (!validPassword(password)) throw new Error('Use 8 to 1024 bytes for the password (at least 8 characters).');
    const salt = crypto.randomBytes(16);
    const digest = await derive(password, salt, 32);
    return { salt: salt.toString('hex'), digest: digest.toString('hex') };
  };
  const dummySalt = crypto.randomBytes(16);
  const settings = () => ({ ...DEFAULT_SETTINGS, ...db.settings, stun: [...(db.settings?.stun ?? DEFAULT_SETTINGS.stun)],
    nodes: [...(db.settings?.nodes ?? DEFAULT_SETTINGS.nodes)] });
  return {
    get, forFolder, publicAccount,
    accounts: () => db.accounts.map(publicAccount),
    async create(folder, name, password) {
      if (!validName(name)) throw new Error('Give the account a name of at most 128 characters.');
      const secret = await hash(password);
      if (forFolder(folder)) throw new Error('This folder already has an account. Share it from Manage accounts.');
      const account = { id: crypto.randomBytes(12).toString('base64url'), folder, name: name.trim(), created: Date.now(), ...secret };
      commit({ ...db, accounts: [...db.accounts, account] });
      return account;
    },
    async matches(account, name, password) {
      const digest = await derive(validPassword(password) ? password : '', account ? Buffer.from(account.salt, 'hex') : dummySalt, 32);
      const equal = crypto.timingSafeEqual(digest, account ? Buffer.from(account.digest, 'hex') : Buffer.alloc(32));
      return !!(account && get(account.id) === account && validPassword(password) && name === account.name && equal);
    },
    async changePassword(id, password) {
      const old = get(id);
      if (!old) throw new Error('That account no longer exists.');
      const secret = await hash(password);
      if (get(id) !== old) throw new Error('That account changed. Please try again.');
      commit({ ...db, accounts: db.accounts.map(a => a === old ? { ...a, ...secret } : a) });
    },
    // Shared again when Work starts at sign-in (Settings › Remote; her ask, 2026-12-12). Off unless she turns it on.
    signIn: id => get(id)?.signIn === true,
    setSignIn(id, on) {
      const old = get(id);
      if (!old) throw new Error('That account no longer exists.');
      const { signIn, ...rest } = old;
      commit({ ...db, accounts: db.accounts.map(a => a === old ? (on === true ? { ...rest, signIn: true } : rest) : a) });
    },
    deleteAccount(id) {
      commit({ ...db, accounts: db.accounts.filter(a => a.id !== id) });
    },
    history: () => db.history.map(publicHistory).sort((a, b) => b.lastUsed - a.lastUsed),
    forget(id) { commit({ ...db, history: db.history.filter(e => e.id !== id) }); },
    remember({ code, host, folder, account, password, proof }) {
      const target = parseCode(code);
      const old = db.history.find(e => {
        if (e.code === code) return true;
        const saved = parseCode(e.code);
        return !!(target && saved?.route === target.route && saved.account === target.account);
      });
      const entry = {
        id: old?.id || crypto.randomUUID(), code, host, folder, account, lastUsed: Date.now(), proof, secret: encrypt(password),
      };
      commit({ ...db, history: [...db.history.filter(e => e !== old), entry] });
    },
    settings,
    saveSettings(patch) {
      commit({ ...db, settings: checkSettings(patch && typeof patch === 'object' ? patch : {}, settings()) });
      return settings();
    },
    // The Work network this PC belongs to, with its secret kept like the saved passwords.
    network() {
      const n = db.network;
      return n ? { ...n, secret: decrypt(n.secret) } : null;
    },
    setNetwork(network) {
      commit({ ...db, network: network ? { ...network, secret: encrypt(network.secret) } : null });
    },
    credentials(id) {
      const entry = db.history.find(e => e.id === id);
      return entry && { code: entry.code, account: entry.account, proof: entry.proof, password: decrypt(entry.secret) };
    },
    identity() {
      if (!db.identity) {
        const { privateKey } = crypto.generateKeyPairSync('ed25519');
        commit({ ...db, identity: encrypt(privateKey.export({ format: 'pem', type: 'pkcs8' })) });
      }
      return crypto.createPrivateKey(decrypt(db.identity));
    },
  };
}

module.exports = { storeRemoteAccounts };
