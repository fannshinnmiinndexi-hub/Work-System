'use strict';
// A patched CPython 3.12 keeps the ABI of the memory system's Windows tokenizer.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dir = path.join(root, '.cache', 'python-bundle');
const file = 'cpython-3.12.16+20261026-x86_64-pc-windows-msvc-install_only.tar.gz';
const url = 'https://github.com/astral-sh/python-build-standalone/releases/download/20261026/' + encodeURIComponent(file);
const sha = '590dfcbe3a34c07301e6332e13e2188b98655cd072b08afa45a7998dc4c22bc5';
const lock = path.join(__dirname, 'python-packages.lock');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = '3.12.16-work2-' + digest(fs.readFileSync(lock)).slice(0, 12);
const target = path.join(dir, key);
const python = path.join(target, 'python');

function ensurePython() {
  if (fs.existsSync(path.join(python, 'work-system-bundle.json'))) return python;
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, file);
  if (!fs.existsSync(archive) || digest(fs.readFileSync(archive)) !== sha) {
    execFileSync('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--output', archive, url], { stdio: 'inherit' });
    if (digest(fs.readFileSync(archive)) !== sha) throw new Error('Bundled Python archive checksum mismatch.');
  }
  const stage = fs.mkdtempSync(path.join(dir, 'build-'));
  try {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['--exclude=python/Lib/site-packages/*', '--exclude=python/Scripts/*', '-xf', archive, '-C', stage], { stdio: 'inherit' });
    const runtime = path.join(stage, 'python');
    const packages = path.join(runtime, 'Lib', 'site-packages');
    const host = process.env.PYTHON || 'python';
    execFileSync(host, ['-I', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check',
      '--cache-dir', path.join(dir, 'pip'), '--target', packages, '--require-hashes', '--no-deps',
      '--platform', 'win_amd64', '--python-version', '3.12', '--implementation', 'cp',
      '--no-compile', '--requirement', lock], { stdio: 'inherit' });
    // Omitting import site makes the portable runtime independent of user packages.
    fs.writeFileSync(path.join(runtime, 'python312._pth'), '.\nDLLs\nLib\nLib\\site-packages\n');
    const exe = path.join(runtime, 'python.exe');
    execFileSync(exe, ['-B', '-c', 'import site, numpy, onnxruntime, tokenizers, jieba, wordfreq, regex, cryptography, janome; assert not site.ENABLE_USER_SITE'], { stdio: 'inherit' });
    fs.writeFileSync(path.join(runtime, 'work-system-bundle.json'), JSON.stringify({ runtime: file, sha256: sha, packages: key }));
    fs.renameSync(stage, target);
  } finally {
    if (fs.existsSync(stage) && fs.realpathSync(stage) === stage && path.dirname(stage) === dir) fs.rmSync(stage, { recursive: true });
  }
  return python;
}

module.exports = { ensurePython, python };
if (require.main === module) console.log('Python for the memory system: ' + ensurePython());
