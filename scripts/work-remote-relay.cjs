'use strict';

// Runs the Work Remote relay (work/electron/remote-relay.cjs) on its own, on 127.0.0.1.
// WORK_REMOTE_PORT sets the port (default 8854).
const { createRelay } = require('../work/electron/remote-relay.cjs');

if (require.main === module) {
  const trustProxy = process.env.WORK_REMOTE_TRUST_PROXY || false;
  if (trustProxy && trustProxy !== 'cloudflare') throw new Error('WORK_REMOTE_TRUST_PROXY can only be "cloudflare".');
  // WORK_REMOTE_LOG=1 prints each challenge, registration and join with its source and status.
  const log = process.env.WORK_REMOTE_LOG === '1'
    ? ({ path, source, status }) => process.stdout.write(`${new Date().toISOString()} ${path} ${source} ${status}\n`)
    : undefined;
  const { server } = createRelay({ trustProxy, log });
  server.listen(Number(process.env.WORK_REMOTE_PORT || 8854), '127.0.0.1', () => {
    process.stdout.write('Work Remote relay listening on http://127.0.0.1:' + server.address().port +
      (trustProxy ? ' (sources from CF-Connecting-IP)' : '') + '\n');
  });
}
module.exports = { createRelay };
