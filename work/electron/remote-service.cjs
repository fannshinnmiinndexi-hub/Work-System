
'use strict';

const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const os = require('node:os');
const { connectRelay, relayUrl } = require('./remote-transport.cjs');
const { hostId, codeFor, parseCode, clientHello, hostHello, registrationProof } = require('./remote-wire.cjs');
const { createAttemptThrottle } = require('./remote-throttle.cjs');
const { parseNetworkCode, newHome, newMember } = require('./remote-network.cjs');

const FAIL = error => ({ ok: false, error });
const ERRORS = new Set(['password', 'not-shared', 'in-use', 'unreachable', 'deleted', 'wait']);
const timeout = (ms, fn) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; };
const DIRECT_WAIT = 10000; // how long a direct link may take to open before the session stays on the relay
// An answer this late (her ask, 2026-12-11): the PC in control asks whether to stop or wait, rather than end the
// session, since a large file over a slow link can take that long. Waiting, it checks again every RECHECK_WAIT:
// anything heard from the host since, it waits on; nothing, it asks again.
const ANSWER_WAIT = 15000;
const RECHECK_WAIT = 3 * 60 * 1000;
const UNAVAILABLE = 'Work Remote connection is unavailable.';
// What this Work can do in a session beyond 3.1.2, told to the other PC at sign-in, so neither sends
// the other what it wouldn't take (an older host ended the session at an unknown message).
const FEATURES = ['pointer', 'talk-files'];
const features = list => (Array.isArray(list) ? list.filter(f => typeof f === 'string' && f.length <= 40).slice(0, 40) : []);
// waiting: messages not sent yet. batch: what one frame may carry (sealed, it grows by about a
// third; the relay takes 8 MB). queued: frames received and not yet handled, or held by the
// direct link until the switch. Past a limit the session ends rather than use more memory.
const LIMITS = { waiting: 4096, waitingBytes: 64 * 1024 * 1024, batchItems: 2048, batchBytes: 2 * 1024 * 1024,
  queued: 8192, queuedBytes: 64 * 1024 * 1024 };

// Only these shapes of WebRTC signal pass between the PCs (after login, inside the encrypted channel).
function cleanSignal(data) {
  if (data?.description && ['offer', 'answer'].includes(data.description.type) &&
      typeof data.description.sdp === 'string' && data.description.sdp.length <= 65536) {
    return { description: { type: data.description.type, sdp: data.description.sdp } };
  }
  const c = data?.candidate;
  if (c && typeof c.candidate === 'string' && c.candidate.length <= 1024 &&
      (c.sdpMid == null || (typeof c.sdpMid === 'string' && c.sdpMid.length <= 64)) &&
      (c.sdpMLineIndex == null || Number.isInteger(c.sdpMLineIndex))) {
    return { candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } };
  }
  return null;
}

// device: this PC's name for the other side (WORK_REMOTE_DEVICE gives a source run another one, so a
// preview of both sides on one PC can tell them apart).
function createRemoteService({ store, routes, onState, snapshot, action, onEvent, endpoint, device = process.env.WORK_REMOTE_DEVICE?.trim().slice(0, 80) || os.hostname(), connect = connectRelay,
  attempts = createAttemptThrottle(), publicEndpoint = process.env.WORK_REMOTE_PUBLIC_RELAY, direct = null, directWait = DIRECT_WAIT,
  network = null, answerWait = ANSWER_WAIT, recheckWait = RECHECK_WAIT }) {
  // endpoint is where this PC reaches the relay (else WORK_REMOTE_RELAY, else the Work network's,
  // else the settings' relay); publicEndpoint, when set, is the address its codes give other PCs.
  // A host running the relay itself connects on loopback and advertises the tunnel.
  // direct (remote-direct.cjs) makes WebRTC links; without it every session stays on the relay.
  // network (remote-network.cjs) is the Work network, when this PC has joined or made one.
  const fixedRelay = () => endpoint || process.env.WORK_REMOTE_RELAY;
  const onNetwork = () => !fixedRelay() && !!network && !!store.network?.();
  const relayBase = async () => relayUrl(fixedRelay() || (onNetwork() && await network.endpoint()) || store.settings?.().relay || undefined);
  const directAllowed = () => !!direct && (store.settings?.().connection ?? 'direct') === 'direct';
  const iceServers = () => (store.settings?.().stun ?? []).map(server => ({ urls: 'stun:' + server }));
  // What the settings screen shows: the saved settings, the relay actually in use (an environment
  // variable, used by tests and source runs, overrides the rest) and the Work network.
  const settingsView = () => ({
    ...store.settings(), directAvailable: !!direct,
    relayInUse: onNetwork() ? 'the Work network' : (() => { try { return relayUrl(fixedRelay() || store.settings().relay || undefined); } catch { return null; } })(),
    relayFromEnvironment: !!fixedRelay(),
    networkAvailable: !!network?.available(),
    network: (store.network && network?.status()) || null,
  });
  // Starts this PC's end of the Work network in the background (at launch, or once paired), so the
  // home PC is reachable and the other PCs have found it before anyone signs in.
  const startNetwork = () => { if (onNetwork()) network.endpoint().catch(() => {}); };
  const peers = new Map();
  const hosts = new Map(); // Window -> live share
  const clients = new Map(); // Window -> attempting or connected peer
  let link;
  let registration;
  let identity;
  let route;
  let advertised;
  let stopped = false;
  const keyProof = id => createHmac('sha256', identity.export({ type: 'pkcs8', format: 'der' })).update('Work Remote saved login v1:' + id).digest();
  function savedProof(id, proof) {
    return typeof proof === 'string' && /^[a-f0-9]{64}$/.test(proof) && timingSafeEqual(Buffer.from(proof, 'hex'), keyProof(id));
  }
  function publicAccount(a) {
    return a ? { ...store.publicAccount(a), sharing: !!routes.get(a.id), code: routes.get(a.id) ? codeFor(route, a.id, advertised) : null } : null;
  }
  function state(record, reason) {
    const share = hosts.get(record);
    const peer = share?.peer;
    const client = clients.get(record);
    // Who has control in a session (3.1.2, her ask): the PC in control at first; it can hand control to
    // the host and watch (the host's mode 'viewed', its own 'viewing'), and either side asks the other
    // for it (control).
    return {
      mode: peer ? (peer.driver === 'host' ? 'viewed' : 'controlled') : share ? 'shared' : client?.session ? 'remote' : 'local',
      viewing: !!client?.session && client.driver === 'host',
      controller: peer?.device || null,
      device, // this PC's own name (the chat's label for this side)
      account: publicAccount(share && store.get(share.accountId)),
      session: client?.session || null,
      link: peer ? (peer.dc ? 'direct' : 'relay') : client?.session ? (client.dc ? 'direct' : 'relay') : null,
      reason: reason || null,
      // An answer from the host is late: asking (stop or wait?), or waiting until the next check.
      stalled: client?.session && client.stall
        ? { asking: client.stall.asking, after: answerWait / 1000, recheck: Math.round(recheckWait / 60000) } : null,
    };
  }
  const publish = (record, reason) => onState(record, state(record, reason));

  // Sealed messages go out in order on one path: the relay, then, after a 'switch' marker sent on
  // the relay, the direct link. The receiver holds direct frames until it has read that marker,
  // so the sealed sequence arrives in order even though the two paths race.
  // Messages that queue up while a frame is on its way leave together in the next frame, as a
  // batch: through a tunnel each relay request takes most of a second, and a busy terminal makes
  // dozens of messages a second.
  function queue(peer, message) {
    if (peer.ended) return Promise.reject(new Error(UNAVAILABLE));
    const size = Buffer.byteLength(JSON.stringify(message));
    if (peer.waiting.length >= LIMITS.waiting || peer.waitingBytes + size > LIMITS.waitingBytes) {
      return Promise.reject(new Error(UNAVAILABLE));
    }
    return new Promise((resolve, reject) => {
      peer.waiting.push({ message, size, resolve, reject });
      peer.waitingBytes += size;
      pump(peer);
    });
  }
  async function pump(peer) {
    if (peer.pumping) return;
    peer.pumping = true;
    while (peer.waiting.length) {
      const batch = [];
      let bytes = 0;
      while (peer.waiting.length && (!batch.length ||
          (batch.length < LIMITS.batchItems && bytes + peer.waiting[0].size <= LIMITS.batchBytes))) {
        const item = peer.waiting.shift();
        peer.waitingBytes -= item.size;
        bytes += item.size;
        batch.push(item);
        if (item.message.type === 'switch') break; // what follows goes on the direct link
      }
      try {
        if (peer.ended) throw new Error(UNAVAILABLE);
        const sealed = peer.secure.seal(batch.length === 1 ? batch[0].message : { type: 'batch', items: batch.map(item => item.message) });
        if (peer.dc) await peer.dc.send(sealed);
        else {
          const sent = peer.link.send(sealed, peer.peer);
          if (batch.at(-1).message.type === 'switch') peer.dc = peer.attempt;
          await sent;
        }
        for (const item of batch) item.resolve();
      } catch (error) {
        for (const item of batch) item.reject(error);
      }
    }
    peer.pumping = false;
  }
  // The messages in a frame: one, or a batch of them (never nested).
  function unpack(message) {
    if (message?.type !== 'batch') return [message];
    if (!Array.isArray(message.items) || !message.items.length || message.items.length > LIMITS.batchItems ||
        message.items.some(item => item?.type === 'batch')) throw new Error('Invalid Work Remote batch.');
    return message.items;
  }
  function newPeer(link, peer) {
    return { link, peer, waiting: [], waitingBytes: 0, pumping: false, chain: Promise.resolve(), queued: 0, queuedBytes: 0, held: [], heldBytes: 0 };
  }
  // Frames from either path are handled one at a time, in order, within memory limits.
  function deliverer(peer, handle) {
    return frame => {
      if (++peer.queued > LIMITS.queued || (peer.queuedBytes += frame.length) > LIMITS.queuedBytes) {
        peer.queued--; peer.queuedBytes -= frame.length;
        return peer.lost();
      }
      peer.chain = peer.chain.then(() => handle(frame))
        .finally(() => { peer.queued--; peer.queuedBytes -= frame.length; }).catch(peer.lost);
      return peer.chain;
    };
  }
  // A frame that came over the direct link: held until the relay's 'switch' marker has been read.
  function directFrame(peer, frame) {
    if (peer.switchedIn) return peer.deliver(frame);
    peer.held.push(frame);
    if (peer.held.length > LIMITS.queued || (peer.heldBytes += frame.length) > LIMITS.queuedBytes) peer.lost();
  }
  function switchIn(peer) {
    if (peer.switchedIn) return;
    peer.switchedIn = true;
    peer.heldBytes = 0;
    for (const frame of peer.held.splice(0)) peer.deliver(frame);
  }
  // After login: try a WebRTC link. Once it opens, send the 'switch' marker and move onto it. A
  // link that doesn't open in time is dropped and the session stays on the relay; one that closes
  // after the switch ends the session (reconnect fetches the host's current state).
  function tryDirect(peer, role, changed) {
    if (peer.attempt || peer.ended) return peer.attempt;
    let opened = false;
    const attempt = peer.attempt = direct.open({
      role, iceServers: iceServers(),
      onSignal: data => { const clean = cleanSignal(data); if (clean && !peer.dc) queue(peer, { type: 'rtc', data: clean }).catch(() => {}); },
      onOpen: () => {
        if (peer.attempt !== attempt || peer.ended || opened) return;
        opened = true;
        clearTimeout(wait);
        queue(peer, { type: 'switch' }).then(changed, () => {});
      },
      onMessage: frame => { if (peer.attempt === attempt) directFrame(peer, frame); },
      onClose: () => {
        clearTimeout(wait);
        if (peer.attempt !== attempt) return;
        peer.attempt = null;
        if (peer.dc === attempt || opened) peer.lost();
      },
    });
    const wait = timeout(directWait, () => {
      if (opened || peer.attempt !== attempt) return;
      peer.attempt = null;
      attempt.close();
      queue(peer, { type: 'rtc', data: { end: true } }).catch(() => {});
    });
    return attempt;
  }
  // An 'rtc' message from the other PC: a signal, or the end of its attempt.
  function rtcMessage(peer, data, role, changed) {
    if (peer.dc) return;
    if (data?.end || data?.refuse) {
      const attempt = peer.attempt;
      peer.attempt = null;
      attempt?.close();
      return;
    }
    const clean = cleanSignal(data);
    if (!clean) throw new Error('Invalid direct-link signal.');
    if (!peer.attempt) {
      if (role === 'offer') return; // the client only answers its own attempt
      if (!directAllowed()) { queue(peer, { type: 'rtc', data: { refuse: true } }).catch(() => {}); return; }
      tryDirect(peer, role, changed);
    }
    peer.attempt?.signal(clean);
  }
  function closeDirect(peer) {
    const attempt = peer.attempt;
    peer.attempt = null;
    attempt?.close();
  }
  function detach(peer, reason, notify) {
    if (peer.ended) return;
    if (notify && peer.secure) {
      // Revoke control immediately. The encrypted reason is best-effort, never a condition of revocation.
      queue(peer, { type: 'end', reason }).catch(() => {});
      timeout(2000, () => { peer.ended = true; closeDirect(peer); peer.link.kick(peer.peer).catch(() => {}); });
    } else {
      peer.ended = true;
      closeDirect(peer);
      if (notify) peer.link.kick(peer.peer).catch(() => {});
    }
    peers.delete(peer.peer);
    clearTimeout(peer.timer);
    if (peer.share?.peer === peer) {
      peer.share.peer = null;
      publish(peer.share.record, reason);
    }
  }

  async function answer(peer, frame) {
    if (peer.ended || !peers.has(peer.peer)) return;
    if (!peer.secure) {
      const { reply, channel } = hostHello(identity, JSON.parse(frame));
      peer.secure = channel;
      await peer.link.send(JSON.stringify(reply), peer.peer);
      return;
    }
    for (const data of unpack(peer.secure.open(frame))) {
      if (peer.ended || !peers.has(peer.peer)) return;
      await handle(peer, data);
    }
  }
  async function handle(peer, data) {
    // The PC in control's pointer over its window (2026-12-11), drawn on the host's: no answer, and
    // never an error (one arriving as the session changes is dropped).
    if (data?.type === 'pointer') { if (peer.ready && authorized(peer)) onEvent(peer.share.record, { type: 'pointer', value: data.value }); return; }
    if (peer.ready && authorized(peer) && (data?.type === 'switch' || data?.type === 'rtc')) {
      if (data.type === 'switch') switchIn(peer);
      else rtcMessage(peer, data.data, 'answer', () => publish(peer.share.record));
      return;
    }
    if (!peer.share) {
      if (data?.type !== 'login' || peer.attempted) throw new Error('Invalid login message.');
      peer.attempted = true;
      const id = data.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(id)) throw new Error('Invalid account reference.');
      const account = store.get(id);
      // Unknown ids share one key so guessing them can't grow the throttle's map.
      const key = account ? id : 'unknown';
      if (!attempts.begin(key)) {
        await queue(peer, { type: 'login', ...FAIL('wait') });
        return;
      }
      let matches = false;
      try { matches = await store.matches(account, data.account, data.password); }
      finally { attempts.end(key, matches); }
      if (peer.ended || !peers.has(peer.peer)) return;
      const share = routes.get(id);
      let error;
      if (!matches) error = !account && savedProof(id, data.proof) ? 'deleted' : 'password';
      else if (!share || !routes.owns(share.record, account.folder)) error = 'not-shared';
      else if (share.peer) error = 'in-use';
      if (error) {
        await queue(peer, { type: 'login', ...FAIL(error) });
        return;
      }
      peer.share = share;
      share.peer = peer;
      peer.driver = 'control'; // a session starts with the PC in control in charge (her choice)
      peer.device = typeof data.device === 'string' && data.device.trim() ? data.device.trim().slice(0, 80) : 'Remote PC';
      peer.features = features(data.features);
      publish(share.record);
      const current = await snapshot(share.record);
      if (!authorized(peer)) return;
      clearTimeout(peer.timer);
      peer.ready = true;
      await queue(peer, { type: 'login', ok: true, features: FEATURES, host: device, folder: account.folder, account: account.name,
        proof: keyProof(id).toString('hex'), snapshot: current });
      return;
    }
    if (!authorized(peer) || !peer.ready || data?.type !== 'action' ||
        typeof data.name !== 'string' || !Array.isArray(data.args) || typeof data.id !== 'string') throw new Error('Invalid session action.');
    let output;
    try {
      output = { ok: true, value: await action(peer.share.record, data.name, data.args, () => authorized(peer)) };
    } catch (error) {
      output = { ok: false, error: String(error.message || error).slice(0, 512) };
    }
    // Not awaited: results leave in order through the queue, and the next action needn't wait for a round trip.
    if (authorized(peer)) queue(peer, { type: 'result', id: data.id, ...output }).catch(peer.lost);
  }

  const authorized = peer => !peer.ended && peers.get(peer.peer) === peer && peer.share?.peer === peer &&
    routes.get(peer.share.accountId) === peer.share && !peer.share.record.closing;

  async function hostLink() {
    if (stopped) throw new Error('Work is closing.');
    if (link) return;
    registration ??= (async () => {
      identity = store.identity();
      route = hostId(identity);
      let active;
      try {
        const hostRelay = await relayBase();
        advertised = publicEndpoint ? relayUrl(publicEndpoint) : hostRelay;
        active = await connect(hostRelay, '/register', route, undefined, nonce => registrationProof(identity, route, nonce));
      }
      catch (cause) { throw new Error('Could not reach the Work Remote relay. Check that it is running and try sharing again.', { cause }); }
      if (stopped) { await active.close(); throw new Error('Work is closing.'); }
      link = active;
      active.poll(message => {
        if (message.type === 'join') {
          const peer = newPeer(active, message.peer);
          peer.lost = () => detach(peer, 'lost', true);
          peer.deliver = deliverer(peer, frame => answer(peer, frame));
          peer.timer = timeout(12000, peer.lost);
          peers.set(peer.peer, peer);
        } else if (message.type === 'leave') {
          const peer = peers.get(message.peer);
          if (peer) detach(peer, 'disconnected', false);
        } else if (message.type === 'frame') {
          peers.get(message.peer)?.deliver(message.frame);
        }
      }).catch(() => {
        if (link !== active) return;
        link = null;
        for (const share of hosts.values()) routes.stop(share.accountId, 'lost');
        for (const peer of peers.values()) detach(peer, 'lost', false);
        active.close();
      });
    })().finally(() => { registration = null; });
    await registration;
  }

  // A late answer (ANSWER_WAIT): ask once, until she answers or the late calls are done.
  function stalled(record, client) {
    if (clients.get(record) !== client || !client.session || client.stall) return;
    client.stall = { asking: true, timer: null, heard: 0 };
    publish(record);
  }
  const late = client => [...client.pending.values()].some(p => Date.now() - p.at >= answerWait);
  function settled(record, client) {
    if (clients.get(record) !== client || !client.stall || late(client)) return;
    clearTimeout(client.stall.timer);
    client.stall = null;
    publish(record);
  }
  function recheck(record, client) {
    const stall = client.stall;
    if (clients.get(record) !== client || !stall || stall.asking) return;
    if (!late(client)) { settled(record, client); return; }
    if (client.heard > stall.heard) { // the line is alive: wait on
      stall.heard = client.heard;
      stall.timer = timeout(recheckWait, () => recheck(record, client));
      return;
    }
    stall.asking = true;
    publish(record);
  }
  function dropClient(record, client, reason = 'disconnected') {
    if (clients.get(record) !== client) return;
    clients.delete(record);
    clearTimeout(client.stall?.timer);
    for (const pending of client.pending.values()) pending.reject(new Error('Work Remote disconnected.'));
    client.pending.clear();
    client.cancel.abort();
    client.ended = true;
    closeDirect(client);
    client.link?.close();
    client.finish(FAIL('unreachable'));
    if (client.session) publish(record, reason);
  }

  async function login(record, request) {
    if (!record.remoteEnabled || record.closing || clients.has(record) || hosts.has(record)) return FAIL('in-use');
    let credentials;
    try { credentials = request?.entryId ? store.credentials(request.entryId) : request; }
    catch { return FAIL('unreachable'); }
    const { code, account, password, proof } = credentials || {};
    const parsed = parseCode(code);
    if (!parsed) return FAIL(request?.entryId ? 'deleted' : 'unreachable');
    if (typeof account !== 'string' || account.length > 128 || typeof password !== 'string' || Buffer.byteLength(password) > 1024) return FAIL('password');
    let finish;
    const result = new Promise(resolve => { finish = resolve; });
    const client = { pending: new Map(), cancel: new AbortController(), finish };
    clients.set(record, client);
    // Through a Work network this can take a while (up to its READY_WAIT), so the deadline starts after.
    let base;
    try { base = parsed.endpoint || await relayBase(); }
    catch (error) {
      if (clients.get(record) === client) clients.delete(record);
      finish(FAIL(error?.network ? 'network' : 'unreachable'));
      return result;
    }
    if (clients.get(record) !== client) return result;
    const deadline = timeout(15000, () => dropClient(record, client, 'lost'));
    try {
      const local = await connect(base, '/join', parsed.route, client.cancel.signal);
      if (clients.get(record) !== client) { local.close(); return result; }
      Object.assign(client, newPeer(local));
      const hello = clientHello(parsed.route);
      await local.send(JSON.stringify(hello.greeting));
      const changed = () => publish(record);
      client.lost = () => dropClient(record, client, 'lost');
      const receive = async frame => {
        if (clients.get(record) !== client) return;
        client.heard = Date.now(); // the line is alive (a late answer's check)
        if (!client.secure) {
          client.secure = hello.accept(JSON.parse(frame));
          await queue(client, { type: 'login', id: parsed.account, account, password, proof, device, features: FEATURES });
          return;
        }
        for (const message of unpack(client.secure.open(frame))) {
          if (clients.get(record) !== client) return;
          await take(message);
        }
      };
      client.deliver = deliverer(client, receive);
      const take = async message => {
        if (message?.type === 'end') { dropClient(record, client, message.reason); return; }
        if (client.session && message.type === 'switch') { switchIn(client); return; }
        if (client.session && message.type === 'rtc') { rtcMessage(client, message.data, 'offer', changed); return; }
        if (message?.type === 'pointer') { if (client.session) onEvent(record, { type: 'pointer', value: message.value }); return; }
        // From the host: who has control now, or a question about it (asked, refused).
        if (client.session && message.type === 'control') {
          if (message.driver === 'host' || message.driver === 'control') { client.driver = message.driver; publish(record); }
          onEvent(record, { type: 'control', driver: client.driver, ask: message.ask === true, refused: message.refused === true });
          return;
        }
        if (message.type === 'login' && !client.session) {
          if (!message.ok) {
            finish(FAIL(ERRORS.has(message.error) ? message.error : 'unreachable'));
            dropClient(record, client);
            return;
          }
          const session = { host: message.host, folder: message.folder, account: message.account };
          // Do not claim history saved if OS-backed storage failed.
          store.remember({ code: code.trim(), ...session, password, proof: message.proof });
          client.session = session;
          client.features = features(message.features);
          client.driver = 'control';
          publish(record);
          onEvent(record, { type: 'snapshot', value: message.snapshot });
          finish({ ok: true, ...session });
          if (directAllowed()) tryDirect(client, 'offer', changed);
        } else if (message.type === 'result' && client.session) {
          const pending = client.pending.get(message.id);
          if (!pending) return;
          client.pending.delete(message.id);
          if (message.ok) pending.resolve(message.value);
          else pending.reject(new Error(message.error));
        } else if (message.type === 'event' && client.session) onEvent(record, message.value);
        else throw new Error('Invalid Work Remote message.');
      };
      local.poll(({ type, frame }) => (type === 'frame' && clients.get(record) === client ? client.deliver(frame) : undefined))
        .catch(client.lost);
      return await result;
    } catch (error) {
      if (error?.status === 429) finish(FAIL('wait')); // the relay's join limits
      dropClient(record, client, 'lost');
      return result;
    } finally {
      clearTimeout(deadline);
    }
  }

  return {
    state,
    accounts: () => store.accounts().map(publicAccount),
    // Settings › Remote: each account with its Share at sign-in (remote-workspace.cjs shareAtSignIn).
    signInAccounts: () => store.accounts().map(a => ({ ...publicAccount(a), signIn: store.signIn(a.id) })),
    setSignIn: (id, on) => store.setSignIn(id, on),
    history: store.history,
    settings: settingsView,
    saveSettings: patch => { store.saveSettings(patch); startNetwork(); return settingsView(); },
    startNetwork,
    // The PC that stays at home makes the network; each other PC joins once with its pair code.
    createNetwork() {
      if (!network?.available()) throw new Error('The Work network isn’t available in this copy of Work.');
      if (store.network()) throw new Error('This PC is already in a Work network. Leave it first.');
      store.setNetwork(newHome());
      startNetwork();
      return settingsView();
    },
    joinNetwork(code) {
      if (!network?.available()) throw new Error('The Work network isn’t available in this copy of Work.');
      if (store.network()) throw new Error('This PC is already in a Work network. Leave it first.');
      const parsed = parseNetworkCode(code);
      if (!parsed) throw new Error('That isn’t a Work network pair code. It starts with WN1.');
      store.setNetwork(newMember(parsed));
      startNetwork();
      return settingsView();
    },
    // Sessions through the network end with it.
    async leaveNetwork() {
      store.setNetwork(null);
      await network?.stop();
      return settingsView();
    },
    accountFor: folder => publicAccount(store.forFolder(folder)),
    async createAccount(record, { name, password } = {}) {
      if (!routes.owns(record, record.workspace) || clients.has(record) || hosts.get(record)?.peer) throw new Error('Open that folder with work-remote to create an account.');
      return publicAccount(await store.create(record.workspace, name, password));
    },
    async share(record, id) {
      const account = store.get(id);
      if (!account || !routes.owns(record, account.folder) || clients.has(record)) throw new Error('Open that folder with work-remote to share it.');
      await hostLink();
      if (!link || clients.has(record) || store.get(id) !== account) throw new Error('The folder or relay is no longer available.');
      if (hosts.get(record) === routes.get(id) && hosts.has(record)) return publicAccount(account);
      const share = routes.share(record, account, reason => {
        hosts.delete(record);
        if (share.peer) detach(share.peer, reason, true);
        else publish(record, reason);
      });
      hosts.set(record, share);
      publish(record);
      return publicAccount(account);
    },
    stopSharing(id) { routes.stop(id, 'not-shared'); return publicAccount(store.get(id)); },
    changePassword: store.changePassword,
    deleteAccount(id) { store.deleteAccount(id); routes.stop(id, 'deleted'); },
    forget: store.forget,
    login,
    async call(record, name, ...args) {
      const client = clients.get(record);
      // Downloads, previews and the dev-server tunnel each keep a few calls going.
      if (!client?.session) throw new Error('Work Remote is not connected.');
      if (client.pending.size >= 256) throw new Error('Work Remote is busy. Try again in a moment.');
      const id = randomUUID();
      let pending;
      const result = new Promise((resolve, reject) => { pending = { resolve, reject }; });
      pending.at = Date.now();
      const deadline = timeout(answerWait, () => stalled(record, client));
      client.pending.set(id, pending);
      queue(client, { type: 'action', id, name, args }).catch(() => dropClient(record, client, 'lost'));
      try { return await result; } finally { clearTimeout(deadline); client.pending.delete(id); settled(record, client); }
    },
    // Her answer to a late answer: wait on (checked again every recheckWait). Stop is disconnect.
    keepWaiting(record) {
      const client = clients.get(record);
      const stall = client?.stall;
      if (!stall?.asking) return state(record);
      stall.asking = false;
      stall.heard = client.heard || 0;
      clearTimeout(stall.timer);
      stall.timer = timeout(recheckWait, () => recheck(record, client));
      publish(record);
      return state(record);
    },
    event(record, value) {
      const peer = hosts.get(record)?.peer;
      if (peer?.ready && authorized(peer)) queue(peer, { type: 'event', value }).catch(() => detach(peer, 'lost', true));
    },
    // On the host: who has control of its session ('control': the PC in control; 'host': this PC, the
    // other watching), told to both; or a question to the PC in control (ask, refused).
    setDriver(record, driver) {
      const peer = hosts.get(record)?.peer;
      if (!peer?.ready || !authorized(peer)) throw new Error('No one is connected.');
      if (driver !== 'host' && driver !== 'control') throw new Error('Invalid control.');
      if (peer.driver === driver) return state(record);
      peer.driver = driver;
      queue(peer, { type: 'control', driver }).catch(() => detach(peer, 'lost', true));
      publish(record);
      return state(record);
    },
    // This side's pointer, to the other PC of the session (either side). Only the newest waits: a
    // position not sent yet is replaced, so a slow line carries no backlog of them. One lost is nothing.
    pointer(record, value) {
      const peer = hosts.get(record)?.peer, client = clients.get(record);
      const to = peer?.ready && authorized(peer) ? peer : client?.session && !client.ended ? client : null;
      if (!to?.features?.includes('pointer')) return false;
      const message = { type: 'pointer', value };
      const size = Buffer.byteLength(JSON.stringify(message));
      const waiting = to.waiting.findLast(item => item.message.type === 'pointer');
      if (waiting) { to.waitingBytes += size - waiting.size; waiting.message = message; waiting.size = size; return true; }
      queue(to, message).catch(() => {});
      return true;
    },
    // Whether the other PC of this window's session can take something (FEATURES).
    supports(record, feature) {
      const peer = hosts.get(record)?.peer, client = clients.get(record);
      return !!(peer?.ready ? peer.features : client?.session ? client.features : null)?.includes(feature);
    },
    tellControl(record, message) {
      const peer = hosts.get(record)?.peer;
      if (!peer?.ready || !authorized(peer)) throw new Error('No one is connected.');
      queue(peer, { type: 'control', ask: message?.ask === true, refused: message?.refused === true }).catch(() => detach(peer, 'lost', true));
      return true;
    },
    disconnect(record) {
      const client = clients.get(record);
      if (client) dropClient(record, client);
    },
    endControl(record) {
      const peer = hosts.get(record)?.peer;
      if (peer) detach(peer, 'disconnected', true);
    },
    closeWindow(record, reason = 'disconnected') {
      this.disconnect(record);
      routes.stopWindow(record, reason);
    },
    shutdown() {
      stopped = true;
      for (const [record, client] of clients) dropClient(record, client);
      for (const share of hosts.values()) routes.stop(share.accountId, 'disconnected');
      const active = link;
      link = null;
      return Promise.all([active?.close(), network?.stop()]);
    },
  };
}

module.exports = { createRemoteService, cleanSignal, DIRECT_WAIT }; // the last two: Work Chat Android's direct link too (phone.cjs)
