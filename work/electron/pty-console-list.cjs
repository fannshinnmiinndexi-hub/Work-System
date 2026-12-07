'use strict';

// Attach in a separate process, never in the GUI process.
const pid = Number(process.argv.at(-1));
const { requireBinary } = require('@lydell/node-pty/requireBinary');
try {
  const pids = requireBinary('conpty_console_list.node').getConsoleProcessList(pid);
  process.parentPort.postMessage(pids);
} catch {
  process.parentPort.postMessage([pid]);
}
