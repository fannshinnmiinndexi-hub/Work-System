
'use strict';

// Work Remote relay. It routes opaque frames, and never sees Work account credentials or state.
// One outstanding poll per endpoint. No disk storage, no user accounts and no public listener by default.
// scripts/work-remote-relay.cjs runs it on its own; a Work network's home PC runs it inside Work (remote-network.cjs).
// Protections for a public relay: a host proves it owns its route's key before registering, and
// joins and endpoints are limited per route and per source so one source can't fill the caps.
const http = require('node:http');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { verifyRegistration } = require('./remote-wire.cjs');
const id = () => randomBytes(24).toString('base64url');
const MAX_BODY = 8 * 1024 * 1024;
const MAX_QUEUE = 24 * 1024 * 1024;
const MINUTE = 60 * 1000;
const LIMITS = {
  endpoints: 128, // in total
  peers: 8, // per host
  perSource: 16, // endpoints one source may hold at once
  joinsPerRoute: 30, // per minute, from all sources
  joinsPerSource: 20, // per minute
  challengesPerSource: 20, // per minute, including registrations
  challenges: 1024, // outstanding at once
  challengeTtl: 30 * 1000,
  window: MINUTE,
  counters: 4096, // tracked routes and sources per window
};

// trustProxy: 'cloudflare' takes the source from CF-Connecting-IP, which cloudflared sets.
// Use it only when the relay listens on loopback behind a tunnel; otherwise anyone could choose a source.
// log({ path, source, status }) hears each challenge, registration and join; nothing else is logged.
// A request body must keep up `minRate` bytes per second after a `grace` period, and the socket
// may not sit idle for more than `idle`, so slow links can carry large frames but can't stall.
function createRelay({ lease = 20000, poll = 4000, now = Date.now, trustProxy = false, limits = {}, log,
  idle = 15000, grace = 10000, minRate = 16 * 1024 } = {}) {
  const limit = { ...LIMITS, ...limits };
  const routes = new Map();
  const endpoints = new Map();
  const challenges = new Map(); // nonce -> expiry
  const held = new Map(); // source -> live endpoints
  const counters = new Map(); // 'kind:key' -> { count, reset }
  let queued = 0;
  function sourceOf(req) {
    const forwarded = req.headers['cf-connecting-ip'];
    if (trustProxy === 'cloudflare' && typeof forwarded === 'string' && net.isIP(forwarded.trim())) return forwarded.trim();
    return req.socket.remoteAddress || 'unknown';
  }
  // Fixed-window counter. Refuses when the window's count is spent, or when too many keys are tracked.
  function allow(kind, key, max) {
    const name = kind + ':' + key;
    let counter = counters.get(name);
    if (!counter || counter.reset <= now()) {
      if (!counter && counters.size >= limit.counters) return false;
      counter = { count: 0, reset: now() + limit.window };
      counters.set(name, counter);
    }
    if (counter.count >= max) return false;
    counter.count++;
    return true;
  }
  function finish(res, status, data = null) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
  // A poll gets the next message; /poll?batch=1 gets an array of as many as fit in one response,
  // so a PC polling through a slow tunnel keeps up with one sending fast from beside the relay.
  function drain(endpoint) {
    if (!endpoint.poll || !endpoint.queue.length) return;
    const res = endpoint.poll;
    endpoint.poll = null;
    const batch = [];
    let bytes = 0;
    while (endpoint.queue.length && (!batch.length || (endpoint.batch && bytes + endpoint.queue[0].size <= MAX_BODY))) {
      const { data, size } = endpoint.queue.shift();
      endpoint.bytes -= size;
      queued -= size;
      bytes += size;
      batch.push(data);
    }
    finish(res, 200, endpoint.batch ? batch : batch[0]);
  }
  function enqueue(endpoint, data, size = 128) {
    if (!endpoint || !endpoints.has(endpoint.token)) return false;
    if (endpoint.bytes + size > MAX_QUEUE || queued + size > 64 * 1024 * 1024 || endpoint.queue.length >= 256) {
      remove(endpoint);
      return false;
    }
    endpoint.queue.push({ data, size });
    endpoint.bytes += size;
    queued += size;
    drain(endpoint);
    return true;
  }
  function remove(endpoint) {
    if (!endpoint || !endpoints.delete(endpoint.token)) return;
    queued -= endpoint.bytes;
    const count = held.get(endpoint.source) - 1;
    if (count > 0) held.set(endpoint.source, count);
    else held.delete(endpoint.source);
    const res = endpoint.poll;
    endpoint.poll = null;
    if (res) finish(res, 410);
    if (endpoint.route) {
      if (routes.get(endpoint.route) === endpoint) routes.delete(endpoint.route);
      for (const peer of endpoint.peers.values()) remove(peer);
    } else if (endpoint.host.peers.delete(endpoint.peer)) {
      enqueue(endpoint.host, { type: 'leave', peer: endpoint.peer });
    }
  }
  function register(fields) {
    const endpoint = { ...fields, token: id(), queue: [], bytes: 0, expires: now() + lease, poll: null };
    endpoints.set(endpoint.token, endpoint);
    held.set(endpoint.source, (held.get(endpoint.source) || 0) + 1);
    return endpoint;
  }
  async function body(req, limit = MAX_BODY) {
    let n = 0;
    const chunks = [];
    const start = Date.now();
    for await (const chunk of req) {
      n += chunk.length;
      if (n > limit) throw new Error('Too large.');
      if (Date.now() - start > grace + n / minRate * 1000) throw new Error('Too slow.');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  async function request(req, res) {
    if (req.method !== 'POST') return finish(res, 405);
    const source = sourceOf(req);
    if (log && ['/challenge', '/register', '/join'].includes(req.url)) {
      res.once('finish', () => log({ path: req.url, source, status: res.statusCode }));
    }
    if (req.url === '/challenge') {
      if (challenges.size >= limit.challenges || !allow('challenge', source, limit.challengesPerSource)) return finish(res, 429);
      const nonce = id();
      challenges.set(nonce, now() + limit.challengeTtl);
      return finish(res, 200, { nonce });
    }
    if (req.url === '/register' || req.url === '/join') {
      const full = () => endpoints.size >= limit.endpoints || (held.get(source) || 0) >= limit.perSource;
      if (full() || Number(req.headers['content-length']) > 512) return finish(res, 429);
      const data = await body(req, 512);
      if (full()) return finish(res, 429);
      const route = data?.route;
      if (typeof route !== 'string' || !/^[A-Za-z0-9_-]{27}$/.test(route)) return finish(res, 400);
      if (req.url === '/register') {
        // A nonce is spent by any attempt, and must be fresh and signed by the route's key.
        const expiry = typeof data.nonce === 'string' && challenges.get(data.nonce);
        if (expiry) challenges.delete(data.nonce);
        if (!expiry || expiry <= now() || !verifyRegistration(data)) return finish(res, 403);
        // Only the key owner gets here, so a restarted host replaces its own stale endpoint.
        remove(routes.get(route));
        const endpoint = register({ route, source, peers: new Map() });
        routes.set(route, endpoint);
        return finish(res, 200, { token: endpoint.token });
      }
      if (!allow('source', source, limit.joinsPerSource)) return finish(res, 429); // counted before lookup, so scanning costs too
      const host = routes.get(route);
      if (!host) return finish(res, 404);
      if (host.peers.size >= limit.peers || !allow('route', route, limit.joinsPerRoute)) return finish(res, 429);
      const peer = register({ host, source, peer: id() });
      host.peers.set(peer.peer, peer);
      if (!enqueue(host, { type: 'join', peer: peer.peer })) return finish(res, 410);
      return finish(res, 200, { token: peer.token });
    }
    const endpoint = endpoints.get(req.headers.authorization?.replace(/^Bearer /, ''));
    if (!endpoint) return finish(res, 410);
    // An endpoint stays alive while any of its requests is still moving data, and for a lease after.
    endpoint.expires = now() + lease;
    endpoint.active = (endpoint.active || 0) + 1;
    res.once('close', () => { endpoint.active--; endpoint.expires = now() + lease; });
    if (req.url === '/poll' || req.url === '/poll?batch=1') {
      if (endpoint.poll) return finish(res, 409);
      endpoint.poll = res;
      endpoint.batch = req.url === '/poll?batch=1';
      const timer = setTimeout(() => {
        if (endpoint.poll !== res) return;
        endpoint.poll = null;
        finish(res, 200);
      }, poll);
      res.on('close', () => {
        clearTimeout(timer);
        if (endpoint.poll === res) endpoint.poll = null;
      });
      drain(endpoint);
      return;
    }
    if (req.url === '/leave') {
      remove(endpoint);
      return finish(res, 200);
    }
    if (req.url !== '/send' && req.url !== '/kick') return finish(res, 404);
    const data = await body(req, req.url === '/kick' ? 512 : MAX_BODY);
    if (!endpoints.has(endpoint.token)) return finish(res, 410);
    const target = endpoint.host ?? endpoint.peers.get(data.peer);
    if (req.url === '/kick') {
      if (endpoint.host) return finish(res, 403);
      remove(target);
      return finish(res, 200);
    }
    if (typeof data.frame !== 'string' || !data.frame.length) return finish(res, 400);
    if (!enqueue(target, { type: 'frame', peer: endpoint.peer, frame: data.frame }, Buffer.byteLength(data.frame) + 128)) return finish(res, 410);
    return finish(res, 200);
  }
  // requestTimeout is only an outer bound (an 8 MB frame at minRate); idle and minRate do the work.
  const server = http.createServer({ requestTimeout: grace + MAX_BODY / minRate * 1000 + idle, headersTimeout: 5000 }, (req, res) => {
    request(req, res).catch(() => finish(res, 400));
  });
  server.timeout = idle;
  server.maxConnections = 256;
  function sweep() {
    const t = now();
    for (const e of endpoints.values()) if (e.expires <= t && !e.active) remove(e);
    for (const [nonce, expiry] of challenges) if (expiry <= t) challenges.delete(nonce);
    for (const [name, counter] of counters) if (counter.reset <= t) counters.delete(name);
  }
  const sweeper = setInterval(sweep, Math.min(1000, lease));
  sweeper.unref();
  server.once('close', () => clearInterval(sweeper));
  return {
    server,
    sweep,
    dropClients() { for (const e of endpoints.values()) if (e.host) remove(e); },
    close() {
      for (const e of endpoints.values()) remove(e);
      return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

module.exports = { createRelay };
