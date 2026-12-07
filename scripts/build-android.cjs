'use strict';
// Work Chat Android's .apk, built with the Android SDK's own tools (aapt2, javac, d8, zipalign, apksigner),
// no Gradle. Writes dist/Work-Chat-<version>.apk, Work's version, so each Work gives the matching app.
//   node scripts/build-android.cjs
// The SDK and JDK live in E:\MDFX03\.source (her choice, 2026-12-06); WORK_ANDROID_SDK and
// WORK_ANDROID_JDK point elsewhere. The signing key is kept beside them, never in the repository:
// the same key must sign every update, or Android refuses it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const source = 'E:\\MDFX03\\.source';
const sdk = process.env.WORK_ANDROID_SDK || path.join(source, 'android-sdk');
const jdk = process.env.WORK_ANDROID_JDK || fs.readdirSync(source).filter((d) => /^jdk-17/.test(d)).map((d) => path.join(source, d))[0];
const BT = path.join(sdk, 'build-tools', '35.0.0');
const androidJar = path.join(sdk, 'platforms', 'android-35', 'android.jar');
const version = require(path.join(root, 'package.json')).version;
const [maj, min, pat] = version.split('.').map(Number);
const versionCode = maj * 1000000 + min * 1000 + pat; // 2.6.26 → 2006026

const work = path.join(root, '.cache', 'android');
const keys = path.join(source, 'keys');
const ks = path.join(keys, 'work-chat.jks'), passFile = path.join(keys, 'work-chat.pass');
const out = path.join(root, 'dist', `Work-Chat-${version}.apk`);

// EasyTier for other networks (android/src/.../Line.java): the same release as the PC's
// (scripts/easytier-bundle.cjs), its Linux arm64 easytier-core, unmodified, run by the app as a
// separate program; shipped as lib/arm64-v8a/libeasytier.so, where Android lets an app run it.
// Every download is checked against a pinned SHA-256.
const easytier = require('./easytier-bundle.cjs');
const ET_ZIP = { name: `easytier-linux-aarch64-v${easytier.VERSION}.zip`, sha: 'f533ec25a7ea714e09f645615012200278058525795cc3bb690ff011aec1a70f' };
const ET_CORE = '7bd504e87cad52edacb9ea84ece7397d0afb911101de623a3dfc4a4dbd9e6bb6';
function easytierCore() {
  const dir = path.join(root, '.cache', 'easytier', 'android-' + easytier.VERSION);
  const core = path.join(dir, 'easytier-core');
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  if (fs.existsSync(core) && sha(core) === ET_CORE) return core;
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, ET_ZIP.name);
  if (!fs.existsSync(zip) || sha(zip) !== ET_ZIP.sha) {
    run('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--output', zip, `https://github.com/EasyTier/EasyTier/releases/download/v${easytier.VERSION}/${ET_ZIP.name}`]);
    if (sha(zip) !== ET_ZIP.sha) throw new Error(`Checksum mismatch for ${ET_ZIP.name}.`);
  }
  run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir, 'easytier-linux-aarch64/easytier-core']);
  fs.renameSync(path.join(dir, 'easytier-linux-aarch64', 'easytier-core'), core);
  fs.rmdirSync(path.join(dir, 'easytier-linux-aarch64'));
  if (sha(core) !== ET_CORE) throw new Error('Checksum mismatch for easytier-core.');
  return core;
}

function run(cmd, args, opts = {}) {
  const env = { ...process.env, JAVA_HOME: jdk, PATH: path.join(jdk, 'bin') + path.delimiter + process.env.PATH }; // d8 and apksigner find Java by it
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: /\.bat$/i.test(cmd), env, ...opts });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} failed (${r.status ?? r.error?.message})`);
}

for (const [what, p] of [['JDK', jdk], ['Android SDK', androidJar], ['build-tools 35.0.0', BT]]) {
  if (!p || !fs.existsSync(p)) throw new Error(`${what} not found (${p}). See scripts/build-android.cjs.`);
}
const java = (t) => path.join(jdk, 'bin', t + '.exe');

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'gen', 'work', 'chat', 'android'), { recursive: true });
fs.mkdirSync(path.dirname(out), { recursive: true });

// The key, made once.
if (!fs.existsSync(ks)) {
  fs.mkdirSync(keys, { recursive: true });
  const pass = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(passFile, pass);
  run(java('keytool'), ['-genkeypair', '-keystore', ks, '-storepass', pass, '-keypass', pass, '-alias', 'work-chat',
    '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Work Chat']);
  console.log(`Made the signing key: ${ks}. Back it up: every update must be signed with it.`);
}

// 1. The manifest and assets into a base package; with EasyTier's notice and licences beside its program.
const assets = path.join(work, 'assets');
fs.cpSync(path.join(root, 'android', 'assets'), assets, { recursive: true });
const etTexts = easytier.ensureEasyTier();
// Flat (aapt2 on Windows names files in folders with a backslash): assets/easytier-*.txt.
for (const f of ['LICENSE.txt', 'GPL-3.0.txt']) fs.copyFileSync(path.join(etTexts, f), path.join(assets, 'easytier-' + f));
fs.writeFileSync(path.join(assets, 'easytier-NOTICE.txt'), fs.readFileSync(path.join(etTexts, 'NOTICE.txt'), 'utf8')
  .replace(/Work runs these files[\s\S]*?\n(?=The source)/, 'Work Chat runs easytier-core unmodified, as a separate program, for other networks: lib/arm64-v8a/libeasytier.so is\n'
    + `easytier-linux-aarch64/easytier-core from https://github.com/EasyTier/EasyTier/releases/download/v${easytier.VERSION}/${ET_ZIP.name}\n`));
// Its resources: Work's icon (android/res), each compiled on its own (no folder names in the output).
const flat = path.join(work, 'res');
fs.mkdirSync(flat, { recursive: true });
const resDir = path.join(root, 'android', 'res');
for (const d of fs.readdirSync(resDir)) for (const f of fs.readdirSync(path.join(resDir, d))) run(path.join(BT, 'aapt2.exe'), ['compile', '-o', flat, path.join(resDir, d, f)]);
const base = path.join(work, 'base.apk');
run(path.join(BT, 'aapt2.exe'), ['link', '-o', base, '--manifest', path.join(root, 'android', 'AndroidManifest.xml'),
  '-I', androidJar, '-A', assets, '--min-sdk-version', '26', '--target-sdk-version', '35',
  '--version-name', version, '--version-code', String(versionCode), '--java', path.join(work, 'gen'),
  ...fs.readdirSync(flat).flatMap((f) => ['-R', path.join(flat, f)])]);
fs.mkdirSync(path.join(work, 'lib', 'arm64-v8a'), { recursive: true });
fs.copyFileSync(easytierCore(), path.join(work, 'lib', 'arm64-v8a', 'libeasytier.so'));

// 2. The code: its version as a constant, compiled, then dexed.
fs.writeFileSync(path.join(work, 'gen', 'work', 'chat', 'android', 'BuildConfig.java'),
  `package work.chat.android;\npublic final class BuildConfig { public static final String VERSION = ${JSON.stringify(version)}; }\n`);
const srcs = [path.join(work, 'gen', 'work', 'chat', 'android', 'BuildConfig.java'), path.join(work, 'gen', 'work', 'chat', 'android', 'R.java'),
  ...fs.readdirSync(path.join(root, 'android', 'src', 'work', 'chat', 'android')).map((f) => path.join(root, 'android', 'src', 'work', 'chat', 'android', f))];
run(java('javac'), ['-source', '11', '-target', '11', '-nowarn', '-Xlint:-options', '-cp', androidJar, '-d', path.join(work, 'classes'), ...srcs]);
const classes = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : classes.push(p); } })(path.join(work, 'classes'));
run(path.join(BT, 'd8.bat'), ['--release', '--min-api', '26', '--lib', androidJar, '--output', work, ...classes]);
run(java('jar'), ['uf', base, '-C', work, 'classes.dex', '-C', work, 'lib/arm64-v8a/libeasytier.so']);

// 3. Aligned and signed.
const aligned = path.join(work, 'aligned.apk');
run(path.join(BT, 'zipalign.exe'), ['-f', '4', base, aligned]);
run(path.join(BT, 'apksigner.bat'), ['sign', '--ks', ks, '--ks-key-alias', 'work-chat', '--ks-pass', `pass:${fs.readFileSync(passFile, 'utf8').trim()}`,
  '--out', out, aligned]);
run(path.join(BT, 'apksigner.bat'), ['verify', out]);
console.log(`Work Chat Android: ${out} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
