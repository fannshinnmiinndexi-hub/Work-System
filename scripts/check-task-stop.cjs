'use strict';
// Chat's Stop on a real background task, live: a throwaway Work on the claudee profile (Haiku, low
// effort, full mode, a few cents of quota) starts two background sleeps, then Chat's square stops
// one, the terminal recorded to .cache/check-task-stop.log. Passes when the row goes, no error
// shows, and Claude Code's footer counts one shell fewer.
// --working: the same while Claude is still working (a foreground sleep after the two), through
// Claude Code's footer; it must not interrupt Claude, which still finishes its reply.
//   npm.cmd run check:task-stop [-- --working]
const WORKING = process.argv.includes('--working');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const { _electron } = require(path.join(root, 'node_modules', 'playwright-core'));
const folder = path.join(root, '.cache', 'claude-check');
const out = path.join(root, '.cache', WORKING ? 'check-task-stop-working.log' : 'check-task-stop.log');
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(out, s + '\n'); };
fs.writeFileSync(out, '');

(async () => {
  fs.mkdirSync(folder, { recursive: true });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'work-stop-check-'));
  const profile = crypto.randomUUID();
  let app, page;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE_/i.test(k)));
    app = await _electron.launch({
      executablePath: require(path.join(root, 'node_modules', 'electron')),
      args: [root, '--mode=work', `--workspace=${folder}`], cwd: root, timeout: 60000,
      env: { ...env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data, CW_DEV_SERVER_URL: '', WORK_PREVIEW_CLAUDE_MANAGER: '1' },
    });
    for (let i = 0; i < 400 && !page; i++) {
      for (const w of app.windows()) { try { if (await w.evaluate(() => !!window.__app?.chat)) { page = w; break; } } catch {} }
      if (!page) await new Promise(r => setTimeout(r, 300));
    }
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1500, 900); w.setIgnoreMouseEvents(true); w.webContents.setBackgroundThrottling(false); w.show(); });
    await page.waitForTimeout(2000);
    const screen = () => page.evaluate(() => {
      const t = window.__app.chat.current?.term; if (!t) return '';
      const b = t.term.buffer.active, o = [];
      for (let i = Math.max(0, b.length - 30); i < b.length; i++) o.push(b.getLine(i)?.translateToString(true).trimEnd());
      return o.join('\n');
    });
    // Record every toast.
    await page.evaluate(() => { const t = window.__app.toast.bind(window.__app); window.__toasts = []; window.__app.toast = (m, ...r) => { window.__toasts.push(String(m)); return t(m, ...r); }; });
    await page.evaluate(() => { window.__app.setChat(true); window.__app.chat.saveSettings({ account: 'claudee' }); });
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const c = window.__app.chat; c.choice.model = 'haiku'; c.choice.effort = 'low'; c.choice.mode = 'full'; });
    const start = 'Test. Use the Bash tool with run_in_background true to start these two commands, one call each: `sleep 300` and `sleep 360`. ';
    await page.fill('.chat-home .chat-input', start + (WORKING ? 'Then run `sleep 40` in the foreground (not in the background). Then reply with one word: done' : 'Then reply with one word: started'));
    await page.press('.chat-home .chat-input', 'Enter');
    await page.waitForFunction((working) => { const c = window.__app.chat, S = c.current; return S && !S.delivering && c.runningTasks(S).length >= 2 && (working ? S.working : !S.working); }, WORKING, { timeout: 90000, polling: 500 });
    await page.waitForTimeout(1500);
    const tasks = await page.evaluate(() => window.__app.chat.runningTasks(window.__app.chat.current).map(x => ({ id: x.id, title: x.title, command: x.command, mcp: !!x.mcp })));
    log('TASKS', JSON.stringify(tasks));
    log('FREE', await page.evaluate(() => window.__app.chat.isFree(window.__app.chat.current)));
    // Press the square on the second row, as she does.
    const target = tasks[1];
    log('STOP', target.command);
    const stop = page.evaluate((id) => { const c = window.__app.chat, S = c.current; const x = c.runningTasks(S).find(t => t.id === id); return c.stopTask(S, x).then(() => 'done', (e) => 'threw ' + e.message); }, target.id);
    let last = '';
    const end = Date.now() + 25000;
    let settled = false; stop.then(() => { settled = true; });
    while (Date.now() < end && !settled) {
      const s = await screen();
      if (s !== last) { log('--- screen at', new Date().toISOString().slice(17, 23)); log(s.split('\n').filter(Boolean).slice(-16).join('\n')); last = s; }
      await page.waitForTimeout(150);
    }
    log('RESULT', await stop);
    log('TOASTS', JSON.stringify(await page.evaluate(() => window.__toasts)));
    await page.waitForTimeout(2000);
    log('STILL LISTED', JSON.stringify(await page.evaluate(() => window.__app.chat.runningTasks(window.__app.chat.current).map(x => x.id))));
    const final = await screen();
    log('--- final screen'); log(final.split('\n').filter(Boolean).slice(-16).join('\n'));
    const toasts = await page.evaluate(() => window.__toasts);
    const listed = await page.evaluate(() => window.__app.chat.runningTasks(window.__app.chat.current).map(x => x.id));
    let ok = !toasts.length && !listed.includes(target.id) && listed.length === tasks.length - 1 && /\b1 shell\b/.test(final);
    if (WORKING) {
      // Claude was not interrupted: it still finishes its reply.
      const done = await page.waitForFunction(() => { const S = window.__app.chat.current; const es = S.t.entries;
        // Its reply came, whatever it says (Haiku may mention the stopped task instead of "done"), and no interruption.
        return !S.working && es.at(-1)?.kind === 'agent' && !es.some((e) => /Request interrupted/.test(e.text || '')); },
      null, { timeout: 90000, polling: 500 }).then(() => true, () => false);
      log('CLAUDE FINISHED UNINTERRUPTED', done);
      ok = ok && done;
    }
    console.log(ok ? 'PASS  Stop ends a real background task' : 'FAIL  Stop ends a real background task: see ' + out);
    process.exitCode = ok ? 0 : 1;
  } catch (e) { log('ERROR', e.message); console.log('FAIL  ' + e.message); process.exitCode = 1; }
  finally {
    try { await app?.close(); } catch {}
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true });
  }
})();
