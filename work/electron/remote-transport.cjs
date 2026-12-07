
'use strict';

const DEFAULT_RELAY = 'http://127.0.0.1:8854';
const MAX_RESPONSE = 8 * 1024 * 1024 + 512;
function relayUrl(value = process.env.WORK_REMOTE_RELAY || DEFAULT_RELAY) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) throw new Error('Work Remote needs an HTTPS relay (HTTP is only for local development).');
  return url.href.replace(/\/+$/, '');
}

// Time limits that let a slow link carry a large frame, but not stall. The response must start
// within `wait` plus the time the upload needs at `minRate` bytes per second; after that, the body
// may take as long as it keeps arriving, with no gap longer than `idle`.
const LIMITS = { wait: 10000, idle: 10000, minRate: 16 * 1024 };

async function relayRequest(base, path, { token, data, signal, limits = LIMITS } = {}) {
  const body = data ? JSON.stringify(data) : undefined;
  const abort = new AbortController();
  const stall = new Error('Work Remote relay request timed out.');
  let timer;
  const arm = ms => { clearTimeout(timer); timer = setTimeout(() => abort.abort(stall), ms); };
  arm(limits.wait + (body ? Buffer.byteLength(body) : 0) / limits.minRate * 1000);
  const signals = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  try {
    const response = await fetch(base + path, {
      method: 'POST', redirect: 'error',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
      signal: signals,
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error('Work Remote relay request failed.');
      error.status = response.status;
      throw error;
    }
    const stream = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      arm(limits.idle);
      const { value, done } = await stream.read();
      if (done) break;
      total += value.length;
      if (total > MAX_RESPONSE) {
        await stream.cancel();
        throw new Error('Work Remote relay response is too large.');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  } catch (error) {
    throw abort.signal.aborted && abort.signal.reason === stall ? stall : error;
  } finally {
    clearTimeout(timer);
  }
}

// A host registers with prove(nonce) -> { key, sig } for a fresh relay challenge; a client joins without one.
async function connectRelay(base, path, route, signal, prove) {
  let data = { route };
  if (path === '/register') {
    if (typeof prove !== 'function') throw new Error('A host registration needs a key proof.');
    const { nonce } = await relayRequest(base, '/challenge', { signal });
    data = { route, nonce, ...prove(nonce) };
  }
  const { token } = await relayRequest(base, path, { data, signal });
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) throw new Error('Invalid relay registration.');
  const abort = new AbortController();
  let closed = false;
  const send = (frame, peer) => relayRequest(base, '/send', { token, data: { peer, frame }, signal: abort.signal });
  return {
    send,
    kick: peer => relayRequest(base, '/kick', { token, data: { peer }, signal: abort.signal }),
    async poll(onMessage) {
      while (!closed) {
        // Everything waiting, in one response (an older relay answers with a single message).
        const reply = await relayRequest(base, '/poll?batch=1', { token, signal: abort.signal });
        for (const message of Array.isArray(reply) ? reply : reply ? [reply] : []) {
          if (closed) return;
          await onMessage(message);
        }
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      abort.abort();
      await relayRequest(base, '/leave', { token }).catch(() => {});
    },
  };
}

module.exports = { connectRelay, relayUrl, relayRequest };
