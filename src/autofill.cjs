'use strict';
// Saved emails, cards and addresses, beside saved passwords: one file per profile, each value
// encrypted with the Windows account (as passwords are). A card keeps its number, name and expiry,
// never its security code. In the clear on disk: a card's last four and expiry;
// an address is all encrypted, its label made when listed.
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { read, write } = require('./profile-data.cjs');

const KINDS = ['email', 'card', 'address'];
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const digits = value => String(value || '').replace(/[\s-]/g, '');
function luhn(number) {
  let sum = 0;
  for (let i = 0; i < number.length; i++) {
    let n = +number[number.length - 1 - i];
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
const validEmail = value => typeof value === 'string' && value.length <= 254 && EMAIL.test(value.trim());
function validCard(card) {
  if (!card || typeof card !== 'object') return null;
  const number = digits(card.number);
  if (!/^\d{12,19}$/.test(number) || !luhn(number)) return null;
  const name = typeof card.name === 'string' ? card.name.trim().slice(0, 200) : '';
  const m = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(String(card.exp || '').trim());
  const month = m ? +m[1] : 0;
  const exp = m && month >= 1 && month <= 12 ? `${String(month).padStart(2, '0')}/${m[2].slice(-2)}` : '';
  return { number, name, exp };
}
// An address: a first line, and a city or a postal code at least.
const ADDRESS = ['name', 'line1', 'line2', 'city', 'region', 'postal', 'country', 'phone'];
function validAddress(a) {
  if (!a || typeof a !== 'object') return null;
  const out = {};
  for (const k of ADDRESS) out[k] = typeof a[k] === 'string' ? a[k].replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return out.line1 && (out.city || out.postal) ? out : null;
}
// The label is kept in the clear, to list without decrypting: so only the last four and the expiry.
const cardLabel = card => `•••• ${card.number.slice(-4)}${card.exp ? ' · ' + card.exp : ''}`;
const addressLabel = a => [a.line1, a.city || a.postal, a.country].filter(Boolean).join(', ');
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

class FormStore {
  constructor(directory, cipher) {
    this.file = path.join(directory, 'autofill.json'); this.cipher = cipher; this.readOnly = false; this.notice = '';
    const broken = () => { this.entries = []; this.readOnly = true; this.notice = 'Saved emails, cards and addresses could not be read. The original file is unchanged.'; };
    try { this.entries = read(this.file, []); } catch { broken(); return; }
    if (!Array.isArray(this.entries) || this.entries.some(e => !e || typeof e.id !== 'string' || !KINDS.includes(e.kind)
      || typeof e.label !== 'string' || typeof e.key !== 'string' || typeof e.encrypted !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(e.encrypted))) broken();
    // Legacy email records already have the full value encrypted. Strip redundant plaintext
    // atomically without decrypting, changing ids or touching the other records.
    if (!this.readOnly && this.entries.some(e => e.kind === 'email' && (e.key || e.label))) {
      const migrated = this.entries.map(e => e.kind === 'email' ? { ...e, key: '', label: '' } : e);
      try { write(this.file, migrated); this.entries = migrated; }
      catch { this.readOnly = true; this.notice = 'Could not remove plaintext email labels. Check write access and reopen MiniBrowser.'; }
    }
  }
  list(kind) {
    const entries = this.entries.filter(e => !kind || e.kind === kind);
    const cardCounts = new Map(), cardPositions = new Map();
    for (const { kind, label } of entries) {
      if (kind === 'card') cardCounts.set(label, (cardCounts.get(label) || 0) + 1);
    }
    return entries.map(({ id, kind, label }) => {
      if (kind === 'card' && cardCounts.get(label) > 1) {
        const position = (cardPositions.get(label) || 0) + 1;
        cardPositions.set(label, position);
        return { id, kind, label: `${label} · Card ${position}` };
      }
      if (kind === 'email') {
        try { return { id, kind, label: this.get(id).value }; } catch { return { id, kind, label: 'An email' }; }
      }
      if (kind !== 'address') return { id, kind, label };
      try { return { id, kind, label: addressLabel(this.get(id).value) }; } catch { return { id, kind, label: 'An address' }; }
    });
  }
  // What a submitted form would add: null when it is invalid or already saved.
  candidate(kind, value) {
    if (kind === 'email') { if (!validEmail(value)) return null; value = value.trim(); }
    else if (kind === 'card') { value = validCard(value); if (!value) return null; }
    else if (kind === 'address') { value = validAddress(value); if (!value) return null; }
    else return null;
    const key = this.keyOf(kind, value);
    const card = kind === 'card' ? this.findCard(key, value.number) : null;
    const saved = kind === 'card' ? card && card.value.name === value.name && card.value.exp === value.exp
      : kind === 'email' ? this.entries.some(e => e.kind === 'email' && this.get(e.id).value.toLowerCase() === value.toLowerCase())
      : this.entries.some(e => e.key === key);
    return saved ? null : { kind, value, label: kind === 'email' ? value : kind === 'card' ? cardLabel(value) : addressLabel(value) };
  }
  // A short key to find the same entry again: a card's last four or a hash of an address. Emails have no on-disk key.
  keyOf(kind, value) {
    if (kind === 'email') return ''; // Match only after decryption.
    if (kind === 'card') return 'card:' + value.number.slice(-4);
    return 'address:' + hash(JSON.stringify(ADDRESS.map(k => value[k].toLowerCase())));
  }
  // The last four narrow the lookup in both old and new profiles. Only compare full numbers in memory.
  findCard(key, number) {
    for (const entry of this.entries) {
      if (entry.kind !== 'card' || entry.key !== key) continue;
      const card = this.get(entry.id);
      if (card.value.number === number) return card;
    }
    return null;
  }
  save(kind, value) {
    if (this.readOnly) throw new Error(this.notice);
    const next = this.candidate(kind, value);
    if (!next) throw new Error({ card: 'Not a card number, or saved already.', email: 'Not an email address, or saved already.',
      address: 'An address needs its first line and a city or postal code, or it is saved already.' }[kind] || 'Nothing to save.');
    if (!this.cipher.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable. Nothing was saved.');
    const key = this.keyOf(kind, next.value);
    const previous = kind === 'card' && this.findCard(key, next.value.number);
    const entry = { id: previous?.id || randomUUID(), kind, key, label: kind === 'card' ? next.label : '',
      encrypted: this.cipher.encryptString(JSON.stringify(next.value)).toString('base64') };
    const entries = previous ? this.entries.map(e => e.id === entry.id ? entry : e) : [...this.entries, entry];
    write(this.file, entries); this.entries = entries;
    return entry.id;
  }
  get(id) {
    const entry = this.entries.find(e => e.id === id); if (!entry) throw new Error('Saved entry not found.');
    if (!this.cipher.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable.');
    const value = JSON.parse(this.cipher.decryptString(Buffer.from(entry.encrypted, 'base64')));
    return { id, kind: entry.kind, label: entry.kind === 'address' ? addressLabel(value) : entry.kind === 'email' ? value : entry.label, value };
  }
  delete(id) { if (this.readOnly) throw new Error(this.notice); const entries = this.entries.filter(e => e.id !== id); write(this.file, entries); this.entries = entries; }
  clear() { if (this.readOnly) throw new Error(this.notice); write(this.file, []); this.entries = []; }
}
module.exports = { FormStore, validEmail, validCard, validAddress, cardLabel, addressLabel };
