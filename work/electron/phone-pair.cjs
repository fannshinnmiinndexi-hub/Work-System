'use strict';
// Work Chat Android's pair code (2.6.44, her ask: "apply the same connection as Work Remote: pair code,
// account, and password. So the QR code becomes a option"). Typed into the app, it gives the phone
// what the QR code gives: the way to this PC (its key and its own EasyTier network, both made from
// one secret, the seed) and which certificate to trust (the first 12 bytes of its SHA-256). An
// account's name and password are still needed to get in (phone-accounts.cjs).
//
//   WC-XXXX-XXXX-…: Crockford base32 of seed (10 bytes) + fingerprint (12) + port - 8871 (1 byte).
//
// The phone (android/.../Pair.java) makes the same key and network from the seed, the same way.
const crypto = require('node:crypto');

const SEED = 10, FP = 12, BASE_PORT = 8871;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const mac = (seed, what) => crypto.createHmac('sha256', seed).update('work-chat ' + what).digest();

const newSeed = () => crypto.randomBytes(SEED).toString('hex');
const validSeed = (s) => typeof s === 'string' && /^[0-9a-f]{20}$/.test(s);

// The key in Chat's https addresses and the phone's EasyTier network, from the seed.
function derive(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  return {
    key: mac(seed, 'key').toString('hex').slice(0, 32),
    network: { name: 'wchat-' + mac(seed, 'network').toString('hex').slice(0, 10), secret: mac(seed, 'secret').toString('base64url').slice(0, 24) },
  };
}

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(text) {
  const clean = String(text).toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  let bits = 0, value = 0;
  const out = [];
  for (const c of clean) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// fp: the certificate's SHA-256, base64url (phone-cert.cjs). port: Work Chat Android's (8871–8880).
function pairCode(seedHex, fp, port) {
  const off = port - BASE_PORT;
  if (!validSeed(seedHex) || typeof fp !== 'string' || !(off >= 0 && off < 256)) return '';
  const body = base32(Buffer.concat([Buffer.from(seedHex, 'hex'), Buffer.from(fp, 'base64url').subarray(0, FP), Buffer.from([off])]));
  return 'WC-' + body.match(/.{1,4}/g).join('-');
}

// { seed, fp (base64url of the fingerprint's first 12 bytes: 16 characters), port }, or null.
function parsePairCode(code) {
  const m = /^\s*WC[\s-]*(.+?)\s*$/i.exec(String(code ?? ''));
  const buf = m && unbase32(m[1]);
  if (!buf || buf.length !== SEED + FP + 1) return null;
  return { seed: buf.subarray(0, SEED).toString('hex'), fp: buf.subarray(SEED, SEED + FP).toString('base64url'), port: BASE_PORT + buf[SEED + FP] };
}

module.exports = { newSeed, validSeed, derive, pairCode, parsePairCode, base32, unbase32 };
