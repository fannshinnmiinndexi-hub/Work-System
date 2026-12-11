'use strict';
// Only reviewed paths enter the release. Pin the separately supplied vendor binaries by digest.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { code, vendor, tasks } = require('./memory-payload.json');
// tasks: the task list's code (task-manager/ in the repository), installed beside memsys/ in each .dreaming.
const names = [...code, ...Object.keys(vendor), ...Object.keys(tasks)].sort();
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function copyPayload(from, to, vendorOnly = false) {
  from = fs.realpathSync(from);
  const files = vendorOnly ? Object.keys(vendor) : names;
  // A task file comes from the repository folder beside memory-system/.
  const source = name => (tasks[name] ? path.join(path.dirname(from), tasks[name]) : path.join(from, name));
  for (const name of files) {
    const file = source(name);
    if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw new Error('Unexpected payload path: ' + name);
    if (vendor[name] && digest(file) !== vendor[name]) throw new Error('Vendor checksum mismatch: ' + name);
  }
  fs.mkdirSync(to, { recursive: true });
  to = fs.realpathSync(to);
  for (const name of files) {
    const target = path.join(to, name), dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.realpathSync(dir) !== dir) throw new Error('Unexpected output path: ' + name);
    const tmp = target + '.' + randomUUID() + '.tmp';
    try {
      fs.copyFileSync(source(name), tmp, fs.constants.COPYFILE_EXCL);
      fs.renameSync(tmp, target);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
}
module.exports = { names, copyPayload };
