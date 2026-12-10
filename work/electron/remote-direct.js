'use strict';

// Work Remote's direct link, in a hidden window because WebRTC lives in the renderer. One
// RTCPeerConnection per session that tries to go direct (see remote-direct.cjs). Main sends
// create / signal / send / close; this page reports signal / open / message / closed. Frames are
// already sealed end to end by main; this is only a pipe. Large frames go in chunks, each
// marked 'm' (more follows) or 'e' (end of frame), on one ordered, reliable data channel.
const CHUNK = 60000;
const HIGH_WATER = 1 << 20;
const MAX_QUEUED = 32 * 1024 * 1024;
const MAX_FRAME = 12 * 1024 * 1024;
const links = new Map();

const emit = (id, type, data) => window.direct.emit({ id, type, data });

function close(id) {
  const link = links.get(id);
  if (!link) return;
  links.delete(id);
  try { link.pc.close(); } catch {}
  emit(id, 'closed');
}

function pump(link) {
  const channel = link.channel;
  while (link.out.length && channel?.readyState === 'open' && channel.bufferedAmount < HIGH_WATER) {
    const chunk = link.out.shift();
    link.queued -= chunk.length;
    channel.send(chunk);
  }
}

function attach(id, link, channel) {
  link.channel = channel;
  channel.bufferedAmountLowThreshold = HIGH_WATER / 4;
  channel.onopen = () => emit(id, 'open');
  channel.onclose = () => close(id);
  channel.onerror = () => close(id);
  channel.onbufferedamountlow = () => pump(link);
  channel.onmessage = event => {
    const data = event.data;
    if (typeof data !== 'string' || !data.length || (data[0] !== 'm' && data[0] !== 'e')) return close(id);
    link.incoming += data.slice(1);
    if (link.incoming.length > link.maxFrame) return close(id);
    if (data[0] === 'e') {
      const frame = link.incoming;
      link.incoming = '';
      emit(id, 'message', frame);
    }
  };
}

// maxFrame: a larger frame for a link that needs one (Work Chat Android's: a picture attached on the
// phone travels in one message, phone.cjs MAX_MESSAGE), and room in the queue for two of them.
function create({ id, role, iceServers, maxFrame }) {
  if (links.has(id)) return;
  let pc;
  try { pc = new RTCPeerConnection({ iceServers }); } catch { emit(id, 'closed'); return; }
  const max = Number.isSafeInteger(maxFrame) && maxFrame > MAX_FRAME ? Math.min(maxFrame, 64 * 1024 * 1024) : MAX_FRAME;
  const link = { pc, channel: null, out: [], queued: 0, incoming: '', pending: [], maxFrame: max, maxQueued: Math.max(MAX_QUEUED, 2 * max) };
  links.set(id, link);
  pc.onicecandidate = event => { if (event.candidate) emit(id, 'signal', { candidate: event.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close(id); };
  if (role === 'offer') {
    attach(id, link, pc.createDataChannel('work-remote', { ordered: true }));
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => emit(id, 'signal', { description: pc.localDescription.toJSON() }))
      .catch(() => close(id));
  } else {
    pc.ondatachannel = event => attach(id, link, event.channel);
  }
}

async function signal({ id, data }) {
  const link = links.get(id);
  if (!link) return;
  const { pc } = link;
  try {
    if (data?.description) {
      await pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') {
        await pc.setLocalDescription(await pc.createAnswer());
        emit(id, 'signal', { description: pc.localDescription.toJSON() });
      }
      // Candidates that came before the description.
      for (const candidate of link.pending.splice(0)) await pc.addIceCandidate(candidate);
    } else if (data?.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
      else if (link.pending.length < 64) link.pending.push(data.candidate);
    }
  } catch {
    close(id);
  }
}

function send({ id, frame }) {
  const link = links.get(id);
  if (!link?.channel || typeof frame !== 'string' || !frame.length) return;
  for (let i = 0; i < frame.length; i += CHUNK) {
    const chunk = (i + CHUNK >= frame.length ? 'e' : 'm') + frame.slice(i, i + CHUNK);
    link.out.push(chunk);
    link.queued += chunk.length;
  }
  if (link.queued > link.maxQueued) return close(id);
  pump(link);
}

window.direct.onCommand(command => {
  if (command?.type === 'create') create(command);
  else if (command?.type === 'signal') signal(command);
  else if (command?.type === 'send') send(command);
  else if (command?.type === 'close') close(command.id);
});
