'use strict';
// After a Claude Code update: does Chat still read Claude Code's screens? Chat drives Claude Code in
// a hidden terminal and reads four of its screens: /usage, /context, the /rewind list, and its box
// when Esc takes a message back. A reworded screen breaks one quietly; this finds out in about two
// minutes, live, with Haiku at low effort (a few cents of quota).
//   node scripts/check-claude-code.cjs [--account=claudee|claude] [--folder=<a trusted folder>]
// Work's data is throwaway (a temp folder, removed after). Claude Code keeps its transcript of the
// check like any other conversation. The folder defaults to .cache/claude-check, inside this repo,
// so it shares the repo's trust; a folder Claude Code hasn't trusted stops at its trust question.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const preview = require('./preview.cjs');

const root = preview.root;
const arg = (name, fallback) => (process.argv.find(a => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || fallback;
const account = arg('account', 'claudee') === 'claude' ? '' : 'claudee';
const folder = path.resolve(arg('folder', path.join(root, '.cache', 'claude-check')));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };

(async () => {
  const { _electron } = require(path.join(root, 'node_modules', 'playwright-core'));
  fs.mkdirSync(folder, { recursive: true });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'work-claude-check-'));
  const profile = crypto.randomUUID(); // a bare UUID: Work takes no other name for a test profile (src/app/main.cjs), and would share "default"
  const vite = await preview.server('work', 'ignore');
  let app, page;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE_/i.test(k)));
    app = await _electron.launch({
      executablePath: require(path.join(root, 'node_modules', 'electron')),
      args: [root, '--mode=work', `--workspace=${folder}`], cwd: root, timeout: 60000,
      env: { ...env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
        CW_DEV_SERVER_URL: `http://127.0.0.1:${preview.SERVERS.work}/`, WORK_PREVIEW_CLAUDE_MANAGER: '1' },
    });
    for (let i = 0; i < 400 && !page; i++) {
      for (const w of app.windows()) { try { if (await w.evaluate(() => !!window.__app?.chat)) { page = w; break; } } catch {} }
      if (!page) await new Promise(r => setTimeout(r, 300));
    }
    if (!page) throw new Error('Work didn’t open.');
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1500, 900); w.setIgnoreMouseEvents(true); w.webContents.setBackgroundThrottling(false); w.show(); });
    await page.waitForTimeout(3000);
    const screen = () => page.evaluate(() => {
      const t = window.__app.chat.current?.term; if (!t) return '';
      const b = t.term.buffer.active, o = [];
      for (let i = Math.max(0, b.length - 20); i < b.length; i++) o.push(b.getLine(i)?.translateToString(true).trimEnd());
      return o.filter(Boolean).join('\n');
    });
    const idle = async (what) => {
      try {
        await page.waitForFunction(() => { const S = window.__app.chat.current; return S && !S.working && !S.delivering && !S.outbox.length && S.t.entries.at(-1)?.kind === 'agent'; }, null, { timeout: 120000, polling: 300 });
      } catch {
        const s = await screen();
        throw new Error(`No reply to ${what}.${/trust/i.test(s) ? ' Claude Code is asking whether to trust the folder: use a trusted one (--folder).' : ''}\n${s.slice(-600)}`);
      }
      await page.waitForTimeout(600);
    };
    const say = async (sel, text) => { await page.fill(sel, text); await page.press(sel, 'Enter'); };
    const entries = () => page.evaluate(() => window.__app.chat.current.t.entries.map(e => `${e.kind}:${e.text || ''}`));
    const box = () => page.evaluate(() => document.querySelector('.chat-foot .chat-input').value);

    await page.evaluate((account) => { window.__app.setChat(true); window.__app.chat.saveSettings({ account }); }, account);
    await page.waitForTimeout(1200);
    // Usage with no conversation open: a Claude Code of its own reads /usage, then closes, leaving no conversation.
    const projects = path.join(os.homedir(), account ? '.claudee' : '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
    const filesNow = () => (fs.existsSync(projects) ? fs.readdirSync(projects).filter(f => f.endsWith('.jsonl')).sort().join() : '');
    const before = filesNow();
    const probe = await page.evaluate(async (account) => {
      const c = window.__app.chat;
      const ok = await c.probeUsage(account);
      return { ok, reading: c.liveReadings?.[account] || null, left: [...c.sessions.values()].some(S => S.probe), bg: window.__app.terminal.background.length };
    }, account);
    await page.waitForTimeout(1500);
    check('Usage from a Claude Code of its own', probe.ok && Number.isFinite(probe.reading?.weekly?.used) && !probe.left && probe.bg === 0 && filesNow() === before,
      !probe.ok ? 'no reading' : probe.left || probe.bg ? 'its Claude Code stayed' : filesNow() !== before ? 'it left a conversation file' : `${probe.reading.weekly.used}% this week`);
    await page.evaluate(() => { const c = window.__app.chat; c.choice.model = 'haiku'; c.choice.effort = 'low'; });
    await say('.chat-home .chat-input', 'Compatibility check. Keep every reply to one word. Reply with: one');
    await idle('the first message');
    check('Chat starts Claude Code and reads the reply', (await entries()).some(e => /^agent:.*one/i.test(e)));

    // /usage: the screen's two meters.
    const usage = await page.evaluate(() => new Promise((resolve) => {
      const c = window.__app.chat;
      const started = c.refreshUsageLive(() => resolve(c.usage));
      if (!started) resolve(null);
    }));
    const meters = usage?.live && Number.isFinite(usage.fiveHour?.used) && Number.isFinite(usage.weekly?.used);
    check('/usage screen', !!meters, meters ? `${usage.fiveHour.used}% this session, ${usage.weekly.used}% this week` : 'the meters weren’t found');

    // /context: the report, and its category table read into the panel's bar.
    await page.waitForTimeout(800);
    const ctx = await page.evaluate(() => new Promise((resolve) => {
      const c = window.__app.chat, S = c.current;
      const before = S.t.meta.context?.ts || '';
      const started = c.refreshContext(S, () => {
        const fresh = (S.t.meta.context?.ts || '') !== before;
        const panel = document.createElement('div');
        panel.append(...c.contextParts(S).flat().filter(Boolean));
        resolve({ fresh, bars: panel.querySelectorAll('.chat-ctx-bar i').length });
      });
      if (!started) resolve({ fresh: false, bars: 0 });
    }));
    check('/context report', ctx.fresh && ctx.bars > 0, !ctx.fresh ? 'no new report' : ctx.bars ? `${ctx.bars} categories` : 'no category table');

    // /rewind: her last message found in the list, the conversation back to before it.
    await page.waitForTimeout(800);
    await say('.chat-foot .chat-input', 'Reply with: two');
    await idle('the second message');
    await page.evaluate(() => { window.__app.choose = async () => 2; }); // "Conversation only"
    await page.evaluate(() => [...document.querySelectorAll('.chat [title="Rewind to here"]')].at(-1)?.click());
    await page.waitForFunction(() => !window.__app.chat.current.rewinding, null, { timeout: 60000, polling: 300 }).catch(() => {});
    await page.waitForTimeout(800);
    const afterRewind = await entries();
    check('/rewind list', (await box()) === 'Reply with: two' && !afterRewind.some(e => /^user:Reply with: two/.test(e)),
      `box "${await box()}"`);
    await page.fill('.chat-foot .chat-input', '');

    // Take back: Stop right after sending; Claude Code returns the message to its box.
    await say('.chat-foot .chat-input', 'Write a 300-word story about a lighthouse.');
    await page.waitForTimeout(1800);
    await page.click('.chat-foot .chat-send');
    await page.waitForFunction(() => !window.__app.chat.current.rewinding, null, { timeout: 60000, polling: 300 }).catch(() => {});
    await page.waitForTimeout(1500);
    const back = await box();
    check('Stop takes the message back', back === 'Write a 300-word story about a lighthouse.' && !(await entries()).some(e => /lighthouse/.test(e)), `box "${back}"`);

    // Still a working conversation afterwards.
    await page.fill('.chat-foot .chat-input', 'Reply with: three');
    await page.press('.chat-foot .chat-input', 'Enter');
    await idle('the last message');
    check('The conversation goes on', (await entries()).some(e => /^agent:.*three/i.test(e)));
  } catch (error) {
    check('The check ran to the end', false, error.message);
  } finally {
    try { await app?.close(); } catch {}
    vite?.kill();
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true });
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(failed ? `\n${failed} of ${results.length} failed: Chat needs updating for this Claude Code.` : `\nAll ${results.length} passed.`);
  process.exitCode = failed ? 1 : 0;
})();
