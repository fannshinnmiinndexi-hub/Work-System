'use strict';

// Network probe host for a Work Remote relay, without Work. It registers a throwaway key the way
// a sharing host does, then echoes every frame back to its sender. Pair it with
// scripts/work-remote-probe.ps1 on the other PC, which times the round trips.
//   node scripts/work-remote-probe.cjs [relay URL]    (default: WORK_REMOTE_RELAY or the local relay)
// It sends no Work data and keeps nothing; stop it with Ctrl+C.
const { generateKeyPairSync } = require('node:crypto');
const { connectRelay, relayUrl } = require('../work/electron/remote-transport.cjs');
const { hostId, registrationProof } = require('../work/electron/remote-wire.cjs');

async function main() {
  const base = relayUrl(process.argv[2] || undefined);
  const identity = generateKeyPairSync('ed25519').privateKey;
  const route = hostId(identity);
  const link = await connectRelay(base, '/register', route, undefined, nonce => registrationProof(identity, route, nonce));
  process.stdout.write(`Probe host registered on ${base}\n\nOn the other PC run:\n` +
    `  powershell -ExecutionPolicy Bypass -File work-remote-probe.ps1 -Relay ${base} -Route ${route}\n\n`);
  const stop = () => link.close().finally(() => process.exit(0));
  process.once('SIGINT', stop);
  await link.poll(async message => {
    if (message.type === 'join') process.stdout.write(`${new Date().toISOString()} peer joined\n`);
    else if (message.type === 'leave') process.stdout.write(`${new Date().toISOString()} peer left\n`);
    else if (message.type === 'frame') await link.send(message.frame, message.peer);
  });
}

main().catch(error => {
  process.stderr.write(`Probe host stopped: ${error.message}${error.status ? ` (relay status ${error.status})` : ''}\n`);
  process.exit(1);
});
