'use strict';
// EasyTier for the Work network (work/electron/remote-network.cjs): from the pinned release, only
// easytier-core.exe and the Packet.dll it loads at start (no TUN driver, WinDivert or web console),
// with EasyTier's licence (LGPL-3.0), the GPL-3.0 it builds on, and a note on where the source is.
// Every download is checked against a pinned SHA-256.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const VERSION = '2.6.4';
const root = path.resolve(__dirname, '..');
const dir = path.join(root, '.cache', 'easytier');
const target = path.join(dir, VERSION);
const core = path.join(target, 'easytier-core.exe');
const zip = `easytier-windows-x86_64-v${VERSION}.zip`;
const ARCHIVE = { url: `https://github.com/EasyTier/EasyTier/releases/download/v${VERSION}/${zip}`, sha: '27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84' };
const FILES = {
  'easytier-core.exe': 'da7eb2d24b5416f3d3407636949e964a0750e3f9dc53a828cb6799a57ead445d',
  'Packet.dll': 'c7c03a87eac7243ccbe331554624b18803010b740e311fc8cfddb573096eacac',
};
const TEXTS = {
  'LICENSE.txt': { url: `https://raw.githubusercontent.com/EasyTier/EasyTier/v${VERSION}/LICENSE`, sha: 'e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118' },
  'GPL-3.0.txt': { url: 'https://raw.githubusercontent.com/spdx/license-list-data/v3.27.0/text/GPL-3.0-only.txt', sha: 'fb981668c18a279e285fc4d83fba1e836cc84dd4daa73c9697d3cfd2d8aca6e0' },
};
const NOTICE = `EasyTier ${VERSION}, https://github.com/EasyTier/EasyTier
Copyright the EasyTier authors. Licensed under the GNU Lesser General Public License v3.0
(LICENSE.txt), which adds to the GNU General Public License v3.0 (GPL-3.0.txt).

Work runs these files unmodified, as a separate program, for its Work network:
easytier-core.exe and Packet.dll from ${ARCHIVE.url}
The source for this version is at https://github.com/EasyTier/EasyTier/tree/v${VERSION}
You may replace them with your own build of the same version.
`;
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const all = { ...FILES, ...Object.fromEntries(Object.entries(TEXTS).map(([name, t]) => [name, t.sha])) };
const complete = folder => Object.entries(all).every(([name, sha]) => fs.existsSync(path.join(folder, name)) && digest(path.join(folder, name)) === sha) &&
  fs.existsSync(path.join(folder, 'NOTICE.txt'));

function fetch(url, file, sha) {
  if (fs.existsSync(file) && digest(file) === sha) return;
  execFileSync('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--output', file, url], { stdio: 'inherit' });
  if (digest(file) !== sha) throw new Error(`Checksum mismatch for ${path.basename(file)} from ${url}.`);
}

// The cached copy if it is complete and unchanged; otherwise downloads, checks and unpacks it.
function ensureEasyTier() {
  if (complete(target)) return target;
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, zip);
  fetch(ARCHIVE.url, archive, ARCHIVE.sha);
  const stage = fs.mkdtempSync(path.join(dir, 'build-'));
  try {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const inside = Object.keys(FILES).map(name => `easytier-windows-x86_64/${name}`);
    execFileSync(tar, ['-xf', archive, '-C', stage, ...inside], { stdio: 'inherit' });
    for (const name of Object.keys(FILES)) {
      fs.renameSync(path.join(stage, 'easytier-windows-x86_64', name), path.join(stage, name));
      if (digest(path.join(stage, name)) !== FILES[name]) throw new Error(`Checksum mismatch for ${name} in ${zip}.`);
    }
    fs.rmdirSync(path.join(stage, 'easytier-windows-x86_64'));
    for (const [name, { url, sha }] of Object.entries(TEXTS)) fetch(url, path.join(stage, name), sha);
    fs.writeFileSync(path.join(stage, 'NOTICE.txt'), NOTICE);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true });
    fs.renameSync(stage, target);
  } finally {
    if (fs.existsSync(stage) && path.dirname(stage) === dir) fs.rmSync(stage, { recursive: true });
  }
  return target;
}

module.exports = { ensureEasyTier, target, core, VERSION, complete: () => complete(target) };
if (require.main === module) console.log('EasyTier for the Work network: ' + ensureEasyTier());
