
'use strict';

const {
  createHash, generateKeyPairSync, createPublicKey, randomBytes, sign, verify,
  diffieHellman, hkdfSync, createCipheriv, createDecipheriv,
} = require('node:crypto');

const publicBytes = key => (key.type === 'public' ? key : createPublicKey(key)).export({ type: 'spki', format: 'der' });
const encode = key => publicBytes(key).toString('base64url');
const digest = bytes => createHash('sha256').update(bytes).digest();
const hostId = key => digest(publicBytes(key)).subarray(0, 20).toString('base64url');
const routePattern = /^[A-Za-z0-9_-]{27}$/;
const accountPattern = /^[A-Za-z0-9_-]{16}$/;

// The only address supplied by a code is a single DNS label under trycloudflare.com.
const tunnelLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const validTunnelLabel = new RegExp('^' + tunnelLabel + '$');
const tunnelUrl = new RegExp('^https://(' + tunnelLabel + ')\\.trycloudflare\\.com$');

function codeFor(route, account, base) {
  const label = tunnelUrl.exec(base)?.[1];
  return label ? ['WR2', route, account, label].join('.') : ['WR1', route, account].join('.');
}
function parseCode(code) {
  if (typeof code !== 'string' || code.length > 112) return null;
  const parts = code.trim().split('.');
  const [version, route, account, label] = parts;
  if (!routePattern.test(route) || !accountPattern.test(account)) return null;
  if (parts.length === 3 && version === 'WR1') return { route, account };
  if (parts.length === 4 && version === 'WR2' && validTunnelLabel.test(label)) {
    return { route, account, endpoint: 'https://' + label + '.trycloudflare.com' };
  }
  return null;
}
function decodeKey(encoded, kind) {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]{59}$/.test(encoded)) throw new Error('Invalid public key.');
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64url'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== kind || encode(key) !== encoded) throw new Error('Invalid public key.');
  return key;
}
function transcript(route, greeting, ephemeral) {
  return Buffer.from(JSON.stringify(['Work Remote v1', route, greeting.nonce, greeting.key, ephemeral]));
}
function box(pair, theirKey, context, role) {
  const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: theirKey });
  const secret = label => Buffer.from(hkdfSync('sha256', shared, digest(context), 'Work Remote v1 ' + label, 32));
  const tx = secret(role === 'host' ? 'host' : 'client');
  const rx = secret(role === 'host' ? 'client' : 'host');
  shared.fill(0);
  let sent = 0n, received = 0n;
  const nonce = n => { const iv = Buffer.alloc(12); iv.writeBigUInt64BE(n, 4); return iv; };
  return {
    seal(message) {
      const cipher = createCipheriv('aes-256-gcm', tx, nonce(sent));
      const data = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final(), cipher.getAuthTag()]);
      sent++;
      return data.toString('base64url');
    },
    open(frame) {
      if (typeof frame !== 'string' || !/^[A-Za-z0-9_-]+$/.test(frame)) throw new Error('Invalid encrypted frame.');
      const data = Buffer.from(frame, 'base64url');
      if (data.length < 16) throw new Error('Invalid encrypted frame.');
      const cipher = createDecipheriv('aes-256-gcm', rx, nonce(received));
      cipher.setAuthTag(data.subarray(-16));
      const bytes = Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]);
      const message = JSON.parse(bytes.toString('utf8'));
      received++;
      return message;
    },
  };
}

function clientHello(route) {
  const pair = generateKeyPairSync('x25519');
  const greeting = { key: encode(pair.publicKey), nonce: randomBytes(24).toString('base64url') };
  return {
    greeting,
    accept(reply) {
      const identity = decodeKey(reply?.identity, 'ed25519');
      if (hostId(identity) !== route) throw new Error('Host identity did not match the connection code.');
      const key = decodeKey(reply.key, 'x25519');
      const context = transcript(route, greeting, reply.key);
      if (typeof reply.sig !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(reply.sig) ||
          !verify(null, context, identity, Buffer.from(reply.sig, 'base64url'))) throw new Error('Host signature did not verify.');
      return box(pair, key, context, 'client');
    },
  };
}
function hostHello(identity, greeting) {
  if (typeof greeting?.nonce !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(greeting.nonce)) throw new Error('Invalid greeting.');
  const key = decodeKey(greeting.key, 'x25519');
  const pair = generateKeyPairSync('x25519');
  const ephemeral = encode(pair.publicKey);
  const context = transcript(hostId(identity), greeting, ephemeral);
  return {
    reply: { identity: encode(identity), key: ephemeral, sig: sign(null, context, identity).toString('base64url') },
    channel: box(pair, key, context, 'host'),
  };
}

// Registration proof: the relay hands out a single-use nonce, and only the holder of the key
// the route is derived from can sign it. The relay checks it with verifyRegistration.
const noncePattern = /^[A-Za-z0-9_-]{32}$/;
const registration = (route, nonce) => Buffer.from(JSON.stringify(['Work Remote register v1', route, nonce]));
function registrationProof(identity, route, nonce) {
  if (!noncePattern.test(nonce)) throw new Error('Invalid relay challenge.');
  return { key: encode(identity), sig: sign(null, registration(route, nonce), identity).toString('base64url') };
}
function verifyRegistration({ route, nonce, key, sig } = {}) {
  try {
    if (!routePattern.test(route) || !noncePattern.test(nonce) || typeof sig !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
    const identity = decodeKey(key, 'ed25519');
    return hostId(identity) === route && verify(null, registration(route, nonce), identity, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}

module.exports = { hostId, routePattern, codeFor, parseCode, clientHello, hostHello, registrationProof, verifyRegistration };
