'use strict';
// Work Chat Android's certificate: this PC's own, made here (Node has no maker of certificates, so it is
// written out in DER by hand), self-signed, EC P-256. No authority vouches for it: the phone trusts it
// by its fingerprint, which comes in the QR code (android/src/.../Line.java).
const crypto = require('node:crypto');

function len(n) {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  for (; n > 0; n >>= 8) bytes.unshift(n & 255);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 127];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 127));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
const int = (buf) => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const time = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z')); // UTCTime, to 2049
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

// { key, cert } in PEM, and fp: the SHA-256 of the certificate, base64url (as the app writes it).
function makeCert(name = 'Work Chat Android') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const subject = seq(set(seq(oid('2.5.4.3'), utf8(name))));
  const now = Date.now();
  // Positive and never starting with a zero byte: DER writes an integer in its fewest bytes, so 00 then
  // a byte under 80 is "illegal padding" and the certificate won't load (1 in 256 of them did, 2026-12-11).
  const serial = crypto.randomBytes(16); serial[0] = (serial[0] & 0x7f) | 0x40;
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // v3
    int(serial), ECDSA_SHA256, subject,
    seq(time(new Date(now - 86400000)), time(new Date(now + 10 * 365 * 86400000))),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(
      seq(oid('2.5.29.19'), tlv(0x01, Buffer.from([0xff])), tlv(0x04, seq())), // basicConstraints: not an authority (critical)
      seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from('work-chat'))))), // subjectAltName: DNS work-chat
    )),
  );
  const signature = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature));
  const pem = (label, body) => `-----BEGIN ${label}-----\n${body.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: pem('CERTIFICATE', der), fp: fingerprint(der) };
}

const fingerprint = (der) => crypto.createHash('sha256').update(der).digest('base64url');
const fingerprintOf = (pem) => fingerprint(Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64'));

module.exports = { makeCert, fingerprintOf };
