'use strict';
// Measures the staged app with synthetic history only. Run after --stage-only.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { _electron: electron } = require('playwright-core');
const { copyTestRuntime } = require('./test-runtime.cjs');

const root = path.resolve(__dirname, '..');
const cache = path.join(root, '.cache');
const fixture = fs.mkdtempSync(path.join(cache, 'bench-dreaming-'));
const resources = path.join(cache, 'installer-app', 'resources');
const python = path.join(resources, 'python', 'python.exe');
const memory = path.join(fixture, 'memory');
const exe = path.join(copyTestRuntime(path.join(fixture, 'app')), 'Dreaming.exe');
const runs = Number(process.argv[2] || 5);
const dreams = Number(process.argv[3] || 300);
if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(dreams) || dreams < 1) throw new Error('Usage: node scripts/bench-dreaming.cjs [runs] [synthetic-dreams]');

async function run() {
  const home = path.join(fixture, 'home');
  fs.mkdirSync(home);
  const system = path.join(resources, 'memory-system');
  // Copy just the pipe code. The staged vendor libraries are read-only for this benchmark.
  for (const dir of ['bin', 'memsys']) fs.cpSync(path.join(system, dir), path.join(memory, dir), { recursive: true });
  fs.symlinkSync(path.join(system, 'vendor'), path.join(memory, 'vendor'), 'junction');
  const env = { ...process.env, MINI_BROWSER_TEST: '1', WORK_USER_DATA: path.join(fixture, 'work-data'),
    PYTHONDONTWRITEBYTECODE: '1', TEMP: fixture, TMP: fixture,
    USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), GROK_HOME: path.join(home, '.grok') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CW_DEVTOOLS;
  execFileSync(python, ['-X', 'utf8', path.join(__dirname, 'bench-dreaming-fixture.py'), memory, String(dreams)], { cwd: memory, env, stdio: 'inherit' });
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const app = await electron.launch({ executablePath: exe, cwd: fixture,
      args: [`--memory=${memory}`, `--python=${python}`, '--disable-background-networking'],
      env: { ...env, MINI_BROWSER_TEST_PROFILE: randomUUID() } });
    try {
      const isDreaming = p => p.url().includes('dreaming/dist-renderer/index.html');
      const page = app.windows().find(isDreaming) || await app.waitForEvent('window', { predicate: isDreaming, timeout: 30000 });
      const at = () => Math.round(performance.now() - start);
      const seen = async selector => { await page.locator(selector).first().waitFor({ timeout: 30000 }); return at(); };
      const [shell, cards, detail, status] = await Promise.all([
        seen('.tree-row[data-view="tonight"]'), seen('.dg-tonight [data-kind="dream"]'),
        seen('.dg-detail .dg-night-text'), seen('.dg-tonight section:has-text("The memory")'),
      ]);
      const sample = { shell, cards, detail, status };
      samples.push(sample);
      console.log(sample);
    } finally { await app.close(); }
  }
  const median = key => { const a = samples.map(s => s[key]).sort((a, b) => a - b); return a[Math.floor(a.length / 2)]; };
  console.log('Median milliseconds:', Object.fromEntries(Object.keys(samples[0]).map(key => [key, median(key)])));
}

run().catch(error => { console.error(error); process.exitCode = 1; });
