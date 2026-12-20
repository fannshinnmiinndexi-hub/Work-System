'use strict';

// Work Chat Android, version 2: Chat on the phone, in step with the PC (phone.cjs, phone-link.cjs,
// phone-bridge.js). Work from source on throwaway data, Claude Code a fake (fixtures/fake-claude.cjs).
// The phone is a phone-sized window of the same Electron loading the page the PC serves on its
// network, over https from its LAN address, trusting the PC's certificate by its fingerprint (as the
// app does), with nothing of Work's own preload: only what the app's WebView has.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const https = require('node:https');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');
const { fakeClaude } = require('./fixtures/fake-claude.cjs');

const root = path.resolve(__dirname, '..');
// The PC's https, trusting its certificate by its fingerprint only. status 0: no answer.
const hello = (url, fp) => new Promise((resolve) => {
  const req = https.get(url, { rejectUnauthorized: false, agent: false }, (res) => {
    const ok = createHash('sha256').update(res.socket.getPeerCertificate().raw).digest('base64url') === fp;
    let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: ok ? res.statusCode : -1, body }));
  });
  req.on('error', () => resolve({ status: 0 }));
  req.setTimeout(5000, () => { req.destroy(); resolve({ status: 0 }); });
});
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(why);
}

test('Chat on the phone: the PC’s Chat, in step, both used at once', { timeout: 240000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-phone-');
  const dir = (name) => { const d = path.join(fixture, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const folder = dir('project'), home = dir('home'), data = dir('data'), bin = dir('bin');
  const fakeLog = path.join(fixture, 'fake-claude.log');
  fs.writeFileSync(fakeLog, '');
  fakeClaude(bin);
  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home,
    WORK_PREVIEW_CLAUDE_MANAGER: '1', FAKE_CLAUDE_LOG: fakeLog };
  delete env.CLAUDE_CONFIG_DIR;
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = bin + path.delimiter + process.env[pathKey];
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--chat', '--workspace=' + folder], env });
  app.process().stderr.on('data', (c) => logs.push(c.toString().trim()));
  const shots = process.env.WORK_PHONE_SHOTS; // a folder: screenshots of the phone, to look at
  try {
    const pc = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => pc.evaluate(() => !!window.__app?.chat && window.__app.chatOn), 'Work Chat did not load.');
    await until(() => pc.evaluate(() => window.__app.chat.defaults.connected === true), 'Chat did not read Claude Code’s settings.');

    // Work Chat Android on: its address, with a code; the phone loads Work Chat from it.
    const st = await pc.evaluate(() => window.cw.chat.phone.set(true));
    assert.equal(st.on, true);
    assert.match(st.code, /^[0-9a-f]{32}$/);
    assert.equal(st.tls, undefined, 'The certificate’s private key stays in the PC’s main process.');
    // The phone's way in: the PC's address on the network (phone.cjs addresses: a home network first,
    // never a proxy's fake-IP adapter), over https with the key, which the QR code carries after #.
    const lan = st.links?.[0]?.address;
    if (lan) assert.equal(new URLSearchParams(st.links[0].url.split('#')[1]).get('k'), st.key);
    const base = `https://${lan || '127.0.0.1'}:${st.port}/chat-android/${st.key}/`;
    const hi = await hello(base + 'hello', st.fp);
    assert.equal(hi.status, 200, 'The PC’s certificate is not the one it gave.');
    assert.equal(JSON.parse(hi.body).chat, true, 'The PC said it has no Chat for the phone.');
    assert.equal((await hello(`https://127.0.0.1:${st.port}/chat-android/wrong/app/`, st.fp)).status, 404, 'Work Chat without the key.');
    assert.equal((await fetch(`http://127.0.0.1:${st.port}/chat-android/${st.code}/app/`)).status, 404, 'Work Chat over plain http.');
    assert.equal((await hello(base + 'app/assets/../../../../package.json', st.fp)).status, 404);
    // The app's update over the same encrypted line (2.6.43), with the key only.
    assert.equal((await hello(base + `Work-Chat-${st.version}.apk`, st.fp)).status, st.apk ? 200 : 404, 'The app’s update over https.');
    assert.equal((await hello(`https://127.0.0.1:${st.port}/chat-android/${st.code}/Work-Chat-${st.version}.apk`, st.fp)).status, 404, 'The update over https without the key.');
    // The phone's window trusts the PC's certificate by its fingerprint, as the app does (Line.java).
    await app.evaluate(({ BrowserWindow, session }, { url, fp }) => {
      const ses = session.fromPartition('chat-phone-test');
      ses.setCertificateVerifyProc((req, done) => done(req.certificate.fingerprint === 'sha256/' + Buffer.from(fp, 'base64url').toString('base64') ? 0 : -2));
      const w = new BrowserWindow({ width: 390, height: 780, show: true, title: 'phone', webPreferences: { session: ses } });
      w.loadURL(url);
    }, { url: base + 'app/', fp: st.fp });
    const phone = await until(async () => app.windows().find((p) => p.url().startsWith(base + 'app/')), 'No phone page.');
    phone.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push('phone: ' + m.text()); });
    // 2.6.44: the phone signs in with an account made in Settings › Remote's manager (full access here).
    await until(() => phone.evaluate(() => !!document.querySelector('.phone-sign-in input[type=password]')), 'The phone did not ask to sign in.', 30000);
    const accounts = await pc.evaluate(() => window.cw.chat.phone.saveAccount({ name: 'Phone test', password: 'phone-pass-1', access: 'full' }));
    assert.equal(accounts.length, 1);
    await phone.fill('.phone-sign-in input[type=text]', 'Phone test');
    await phone.fill('.phone-sign-in input[type=password]', 'wrong-pass');
    await phone.click('.phone-sign-in button >> text=Sign in');
    await until(() => phone.evaluate(() => /Wrong account or password/.test(document.querySelector('.phone-sign-in')?.textContent || '')), 'A wrong password got in.');
    await phone.fill('.phone-sign-in input[type=password]', 'phone-pass-1');
    await phone.click('.phone-sign-in button >> text=Sign in');
    await until(() => phone.evaluate(() => !!window.__app?.chat?.phone && window.__app.chatOn), 'Chat did not start on the phone.', 30000);
    assert.equal(await phone.evaluate(() => window.__app.info.phone.account), 'Phone test');
    const listed = await pc.evaluate(() => window.cw.chat.phone.accounts());
    assert.equal(listed[0].phones.length, 1, 'The PC lists the phone signed in.');
    assert.equal(listed[0].phones[0].online, true);
    // Open folder… on the phone (it did nothing before 2.6.44): the PC's folders in a sheet; the
    // folder's own parent first, then into it, and Open gives its path.
    const picked = phone.evaluate(() => window.cw.fs.pickFolder());
    await until(() => phone.evaluate(() => document.querySelectorAll('.phone-pick-row').length > 1), 'The folder picker showed no folders.');
    const projectRow = await phone.evaluateHandle(() => [...document.querySelectorAll('.phone-pick-row')].find((r) => r.textContent.trim() === 'project'));
    await projectRow.asElement().click();
    await until(() => phone.evaluate(() => /project$/.test(document.querySelector('.phone-pick-path')?.textContent || '')), 'The picker did not go into the folder.');
    await phone.click('.phone-pick-open');
    assert.equal(String(await picked).toLowerCase(), folder.toLowerCase());
    assert.equal(await phone.evaluate(() => document.body.classList.contains('phone')), true);
    assert.equal(await phone.evaluate(() => window.isSecureContext), true, 'Over https the phone’s page is a secure one.');
    // Work Remote's direct link (her ask, 2026-12-10): the line moves onto a WebRTC data channel once it
    // opens, and what goes after (this whole test) goes there.
    await until(() => phone.evaluate(() => window.__phoneLink?.() === 'direct'), 'The phone did not move onto the direct link.', 20000);
    assert.equal((await phone.evaluate(() => window.__app.workspace)).toLowerCase(), folder.toLowerCase(), 'The phone is not on the PC window’s folder.');
    if (shots) await phone.screenshot({ path: path.join(shots, '1-home.png') });

    // A message from the phone: Claude Code starts on the PC, once, in the folder; the reply shows on
    // the phone, and the PC's Chat has the conversation too, with its terminal.
    // Its Claude Code at the PC's size from its first output (her 2026-12-10 report: a resume from the phone
    // drew 119 wide in 80 columns, and Chat never found its box): the launch's answer carries the size.
    await phone.evaluate(() => {
      const real = window.cw.claudeManager.launch;
      window.cw.claudeManager.launch = async (...a) => { const r = await real(...a); window.__launched = r; return r; };
    });
    await phone.locator('.chat-home .chat-input').fill('Hello from the phone');
    await phone.locator('.chat-home .chat-input').press('Enter');
    const id = await until(() => phone.evaluate(() => window.__app.chat.current?.id), 'No conversation started on the phone.');
    await until(() => phone.evaluate(() => window.__app.chat.current?.t.entries.some((e) => e.kind === 'agent' && /Fake reply to: Hello from the phone/.test(e.text))),
      'The reply did not reach the phone.', 40000);
    const launched = await phone.evaluate(() => window.__launched);
    assert.ok(Array.isArray(launched?.size) && launched.size.length === 2, 'The launch did not answer with the PC’s size: ' + JSON.stringify(launched));
    assert.deepEqual(await phone.evaluate((pty) => { const t = window.__app.terminal.byPty(pty); return [t.term.cols, t.term.rows]; }, launched.id), launched.size,
      'The phone’s terminal is not at the PC’s size.');
    const pcSize = await pc.evaluate((id) => { const t = window.__app.chat.sessions.get(id)?.term; return t && [t.term.cols, t.term.rows]; }, id);
    assert.deepEqual(launched.size, pcSize, 'The launch answered another size than the PC’s Chat gave it.');
    const runs = fs.readFileSync(fakeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.args.includes(id));
    assert.equal(runs.length, 1, 'Claude Code started once, on the PC');
    assert.equal(runs[0].cwd.toLowerCase(), folder.toLowerCase());
    await until(() => pc.evaluate((id) => !!window.__app.chat.sessions.get(id)?.term?.ptyId, id), 'The PC’s Chat did not take in the phone’s conversation.');
    // The phone's copy of Claude Code's screen has the PC's size.
    const size = (page) => page.evaluate((id) => { const t = window.__app.chat.sessions.get(id)?.term?.term; return t ? [t.cols, t.rows] : null; }, id);
    await until(async () => JSON.stringify(await size(phone)) === JSON.stringify(await size(pc)), 'The phone’s screen is not at the PC’s size.');

    // On the PC, the same conversation: she writes there; the phone sees it.
    await pc.evaluate((id) => window.__app.chat.openSession(id), id);
    await pc.getByPlaceholder('Type / for commands').fill('And from the PC');
    await pc.getByPlaceholder('Type / for commands').press('Enter');
    await until(() => phone.evaluate(() => window.__app.chat.current?.t.entries.some((e) => e.kind === 'agent' && /Fake reply to: And from the PC/.test(e.text))),
      'What was sent on the PC did not show on the phone.', 40000);
    assert.equal(fs.readFileSync(fakeLog, 'utf8').trim().split('\n').filter((l) => l.includes(id)).length, 1, 'A second Claude Code started for the conversation.');
    // The PC's clock behind the phone's (her report, 2026-12-10: the PC 25 s behind, and a reply done
    // there stayed "working" on the phone): the phone puts the transcript's times on its own clock.
    {
      // Each read brings the PC's time (main.cjs chat:read): same clock here, no gap.
      await until(() => phone.evaluate(() => !!window.__app.chat.clock), 'The phone never had the PC’s time.');
      assert(Math.abs(await phone.evaluate(() => window.__app.chat.skew)) < 3000, 'Same clock, no gap.');
      // The PC 30 s behind: a turn that ended a second after now, by the PC, ended a second after now here.
      const seen = await phone.evaluate(() => {
        const c = window.__app.chat, kept = c.clock, now = Date.now();
        try {
          c.clock = null;
          c.hostClock(now - 30000, now - 40, now);
          return [Math.round(c.skew / 1000), Math.round((c.localTime(new Date(now - 30000 + 1000).toISOString()) - now) / 1000)];
        } finally { c.clock = kept; }
      });
      assert.deepEqual(seen, [-30, 1]);
    }
    if (shots) await phone.screenshot({ path: path.join(shots, '2-conversation.png') });
    // Her messages (her ask: the outline the PC has at the left; then "the outline is ugly"): a round
    // button at the conversation's right edge, above the box; the list a sheet from the bottom.
    {
      const btn = phone.locator('.chat-chapters-btn');
      await until(() => btn.isVisible(), 'No button for her messages on the phone.');
      assert.equal(await phone.evaluate(() => {
        const b = document.querySelector('.chat-chapters-btn').getBoundingClientRect(), box = document.querySelector('.chat-foot .chat-composer').getBoundingClientRect();
        return b.bottom <= box.top && b.right <= innerWidth && b.right > innerWidth - 60;
      }), true, 'The button is not at the right edge above the box.');
      assert.equal(await pc.evaluate(() => !!document.querySelector('.chat-chapters-btn')?.checkVisibility()), false, 'The PC shows the phone’s button.');
      await btn.click();
      await delay(300); // its slide up
      const sheet = await phone.evaluate(() => {
        const s = document.querySelector('.chat-chapters'), r = s.getBoundingClientRect();
        return { listed: [...s.querySelectorAll('.chat-chapter-text')].map((e) => e.textContent), on: s.querySelectorAll('.chat-chapter.on').length, edge: Math.round(r.bottom) === innerHeight && r.left === 0 && Math.round(r.right) === document.documentElement.clientWidth, r: [r.left, r.right, r.bottom, document.documentElement.clientWidth, innerHeight].map(Math.round) };
      });
      if (shots) await phone.screenshot({ path: path.join(shots, '2a-chapters.png') });
      assert.deepEqual({ ...sheet, r: undefined }, { listed: ['Hello from the phone', 'And from the PC'], on: 1, edge: true, r: undefined }, 'The list is not a sheet at the bottom with the one in view marked: ' + sheet.r);
      await phone.mouse.click(180, 120); // a tap on the dimmed conversation closes it
      await until(() => phone.evaluate(() => !document.querySelector('.chat-chapters')), 'A tap above the sheet did not close it.');
      await btn.click();
      await phone.locator('.chat-chapters .chat-chapter').first().click();
      await until(() => phone.evaluate(() => !document.querySelector('.chat-chapters')), 'The list stayed open after a tap.');
    }
    // Claude Code covers its box with something Chat has no card for (her 2026-12-07 report: auto
    // mode's set-up screen; Chat showed nothing and the next message stayed at "Sending…"): the
    // terminal shows with a note, the message is back in the box, and nothing is typed there.
    const pcBox = pc.getByPlaceholder('Type / for commands');
    await pcBox.fill('Cover me');
    await pcBox.press('Enter');
    await until(() => pc.evaluate((id) => { const c = window.__app.chat, S = c.sessions.get(id); return S.covered && c.termShown === S; }, id),
      'Chat did not show the screen it can’t read.', 20000);
    assert.equal(await pcBox.inputValue(), 'Cover me', 'The message did not come back to the box.');
    assert.deepEqual(await pc.evaluate((id) => { const S = window.__app.chat.sessions.get(id); return [S.outbox.length, S.working, S.notes.some((n) => /can’t show here/.test(n))]; }, id), [0, false, true]);
    // Sent again while it's there: it stays in the box, and Claude Code gets nothing.
    await pc.evaluate(() => { const c = window.__app.chat; return c.send(c.boxOf(c.current)); });
    await delay(800);
    assert.equal(await pcBox.inputValue(), 'Cover me');
    assert.deepEqual(await pc.evaluate((id) => { const S = window.__app.chat.sessions.get(id); return [S.outbox.length, !!S.delivering, S.writers || 0]; }, id), [0, false, 0]);
    // Answered in the terminal: the box is back, and Chat goes on.
    await pc.evaluate((id) => window.cw.pty.write(window.__app.chat.sessions.get(id).term.ptyId, '\x1b'), id);
    await until(() => pc.evaluate((id) => !window.__app.chat.sessions.get(id).covered, id), 'Chat did not see the box come back.');
    // The terminal Chat showed for it goes with it, on the PC and on the phone.
    for (const page of [pc, phone]) await until(() => page.evaluate(() => !window.__app.chat.termShown), 'The terminal shown for the screen stayed.');
    await pcBox.fill('After the screen');
    await pcBox.press('Enter');
    await until(() => pc.evaluate((id) => window.__app.chat.sessions.get(id).t.entries.some((e) => e.kind === 'agent' && /Fake reply to: After the screen/.test(e.text)), id),
      'A message after the screen did not reach Claude Code.', 40000);
    // A finger swipe up the conversation stays up (her report: "I cannot scroll up").
    await phone.evaluate(() => { const c = window.__app.chat; for (let i = 0; i < 40; i++) c.current.t.entries.push({ kind: 'agent', text: 'Line ' + i, ts: new Date().toISOString(), uuid: 'probe-' + i }); c.redraw(c.current); });
    await delay(600);
    const swiped = await phone.evaluate(async () => {
      const sc = window.__app.chat.scroller;
      const touch = (y) => new Touch({ identifier: 1, target: sc, clientX: 100, clientY: y });
      sc.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(200)], bubbles: true }));
      sc.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(500)], bubbles: true }));
      sc.scrollTop = 0;
      sc.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true }));
      await new Promise((r) => setTimeout(r, 3500)); // a sync or two
      return { top: sc.scrollTop, room: sc.scrollHeight - sc.clientHeight };
    });
    assert.ok(swiped.room > 100 && swiped.top < 50, 'The conversation went back down after a swipe up: ' + JSON.stringify(swiped));
    await phone.evaluate(() => { const c = window.__app.chat; c.current.t.entries = c.current.t.entries.filter((e) => !String(e.uuid).startsWith('probe-')); c.redraw(c.current); });
    // The page stays put: a long status line (the context meter) scrolls within itself, and the page
    // can't be moved either way (her report: "the UIs are drifting").
    const moved = await phone.evaluate(() => {
      const st = document.querySelector('.chat-foot .chat-status');
      st.append(Object.assign(document.createElement('span'), { textContent: '□□□□□ 12% · 49k / 400k · '.repeat(4), className: 'probe' }));
      window.scrollTo(200, 200); document.scrollingElement.scrollLeft = 200; document.scrollingElement.scrollTop = 200;
      const r = { x: window.scrollX + document.scrollingElement.scrollLeft, y: window.scrollY + document.scrollingElement.scrollTop, wide: document.documentElement.scrollWidth - innerWidth, st: st.getBoundingClientRect().right <= innerWidth };
      st.querySelector('.probe').remove();
      return r;
    });
    assert.deepEqual(moved, { x: 0, y: 0, wide: 0, st: true }, 'The phone page moved, or the status line went past the screen.');

    // Her reports from the phone (2026-12-06): a long tool line stops at the screen's edge, its chevron
    // beside it; a reply's code block has Copy; the status line starts at its beginning and fits;
    // the model menu's side menus open within the screen, by a tap.
    {
      const file = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
      const at = (ms) => new Date(Date.now() + ms).toISOString();
      const use = 'toolu_phone_' + Date.now();
      fs.appendFileSync(file, [
        { type: 'assistant', uuid: randomUUID(), timestamp: at(0), message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: use, name: 'Bash', input: { command: 'cd /e/MDFX03/.infrastructure/Work && node --test test/work-chat-phone.test.cjs 2>&1 | grep -E "pass|fail|not ok" | head -40' } }] } },
        { type: 'user', uuid: randomUUID(), timestamp: at(10), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: '# pass 1' }] } },
        { type: 'assistant', uuid: randomUUID(), timestamp: at(20), message: { model: 'claude-opus-5-5', usage: { input_tokens: 2000, cache_read_input_tokens: 375000, output_tokens: 500 },
          content: [{ type: 'text', text: 'Run this:\n\n```bash\nnode --test --test-concurrency=1 test/work-chat-settings.test.cjs test/work-chat-phone.test.cjs\n```' }] } },
      ].map((o) => JSON.stringify(o)).join('\n') + '\n');
      await until(() => phone.evaluate(() => !!document.querySelector('#chat .chat-pre > .chat-copy') && !!document.querySelector('#chat .chat-ctx')), 'The code block or the context meter did not show on the phone.');
      const fit = await phone.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const fold = [...document.querySelectorAll('#chat .chat-fold')].find((f) => f.textContent.includes('node --test'));
        const st = document.querySelector('.chat-foot .chat-status');
        return { fold: r(fold).right <= innerWidth - 8, chevron: Math.abs(r(fold.querySelector('.ico-chevron-right')).top - r(fold.firstElementChild).top) < 12,
          status: st.scrollLeft === 0 && st.scrollWidth <= st.clientWidth + 1 };
      });
      assert.deepEqual(fit, { fold: true, chevron: true, status: true }, 'A tool line or the status line does not fit the phone.');
      await phone.locator('.chat-foot .chat-model:not(.chat-perm)').evaluate((b) => b.click());
      for (const [i, name] of [[0, 'More models'], [1, 'Effort']]) {
        await phone.locator('.chat-models .chat-menu-sub').nth(i).evaluate((b) => b.click()); // a tap: no hover first
        const fly = await phone.evaluate(() => { const f = document.querySelector('.chat-models .chat-flyout.open'); const r = f?.getBoundingClientRect(); return r && r.height > 40 && r.left >= 0 && r.right <= innerWidth; });
        assert.equal(fly, true, `${name} did not open within the phone's screen.`);
      }
      if (shots) await phone.screenshot({ path: path.join(shots, '2b-effort.png') });
      await phone.evaluate(() => window.__app.chat.closePop());
      // The mode and profile: one button; a tap lists both (her ask: "merge them into one button").
      await phone.locator('.chat-foot .chat-phone-more').evaluate((b) => b.click());
      const info = await phone.evaluate(() => { const m = document.querySelector('.chat-phone-menu'); const r = m?.getBoundingClientRect(); return m && r.left >= 0 && r.right <= innerWidth ? m.textContent : ''; });
      assert.match(info, /Mode.*full.*Profile.*claude/s, 'The mode and profile button did not list both.');
      if (shots) await phone.screenshot({ path: path.join(shots, '2c-mode.png') });
      await phone.evaluate(() => window.__app.chat.closePop());
    }

    // Chat's saved state, both ways: a pin on the phone is the PC's; a name set on the PC is the phone's.
    await phone.evaluate((id) => window.__app.chat.pin(id, true), id);
    await until(() => pc.evaluate((id) => window.__app.chat.pins.includes(id) && JSON.parse(localStorage.getItem('cw.chat.pinned') || '[]').includes(id), id),
      'The pin made on the phone did not reach the PC.');
    await pc.evaluate(() => window.__app.chat.saveSettings({ name: 'Fangxin' }));
    await until(() => phone.evaluate(() => window.__app.chat.settings.name === 'Fangxin'), 'The name set on the PC did not reach the phone.');
    // Another folder in the sidebar: the phone lists its conversations, as the PC does (her report:
    // "the folders wouldn't show available chats").
    {
      const other = dir('other folder');
      const otherId = randomUUID();
      const odir = path.join(home, '.claude', 'projects', other.replace(/[^A-Za-z0-9]/g, '-'));
      fs.mkdirSync(odir, { recursive: true });
      const at = new Date().toISOString();
      fs.writeFileSync(path.join(odir, otherId + '.jsonl'), [
        { type: 'user', uuid: randomUUID(), timestamp: at, cwd: other, sessionId: otherId, message: { role: 'user', content: 'In the other folder' } },
        { type: 'assistant', uuid: randomUUID(), timestamp: at, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Fake reply' }] } },
      ].map((o) => JSON.stringify(o)).join('\n') + '\n');
      await phone.evaluate(async (other) => { const c = window.__app.chat; c.saveSideFolders([...c.sideFolders(), other]); await c.refreshList(); }, other);
      await until(() => phone.evaluate((otherId) => [...window.__app.chat.folderLists.values()].some((l) => l.some((x) => x.id === otherId)), otherId),
        'The phone did not list the other folder’s conversation.');
    }

    // The phone's own sidebar choice stays its own.
    const pcSide = await pc.evaluate(() => localStorage.getItem('cw.chat.side'));
    await phone.evaluate(() => window.__app.chat.setSide(true));
    await phone.evaluate(() => window.__app.chat.setSide(false));
    await delay(400);
    assert.equal(await pc.evaluate(() => localStorage.getItem('cw.chat.side')), pcSide);

    // A conversation started on the PC: the phone has it, running, within a sync.
    await pc.evaluate(() => window.__app.chat.newConversation());
    await pc.locator('.chat-home .chat-input').fill('Started on the PC');
    await pc.locator('.chat-home .chat-input').press('Enter');
    const id2 = await until(() => pc.evaluate((first) => { const c = window.__app.chat.current?.id; return c && c !== first ? c : null; }, id), 'No second conversation on the PC.');
    await until(() => pc.evaluate((id2) => !!window.__app.chat.sessions.get(id2)?.term?.ptyId, id2), 'The PC’s conversation has no Claude Code.');
    await until(() => phone.evaluate((id2) => !!window.__app.chat.sessions.get(id2)?.term?.ptyId, id2), 'The phone did not get the PC’s running conversation.', 10000);
    await phone.evaluate((id2) => window.__app.chat.openSession(id2), id2);
    await until(() => phone.evaluate(() => window.__app.chat.current?.t.entries.some((e) => e.kind === 'agent' && /Fake reply to: Started on the PC/.test(e.text))),
      'The PC’s conversation did not show on the phone.', 40000);
    // One typist at a time across both: while the phone types into it, the PC's Chat types nothing
    // there (its quiet /context had gone between the phone's text and its Enter: "/contextPhone joins in").
    {
      const pty2 = await pc.evaluate((id2) => window.__app.chat.sessions.get(id2).term.ptyId, id2);
      const token = await phone.evaluate((p) => window.cw.phone.turn(p), pty2);
      assert.ok(token, 'The phone got no turn at the PC’s Claude Code.');
      assert.deepEqual(await pc.evaluate((id2) => { const c = window.__app.chat, S = c.sessions.get(id2); return [S.writers, c.isFree(S), c.refreshContext(S, () => {})]; }, id2), [1, false, false],
        'The PC would type into Claude Code while the phone does.');
      await phone.evaluate((t) => window.cw.phone.release(t), token);
      await until(() => pc.evaluate((id2) => !window.__app.chat.sessions.get(id2).writers, id2), 'The phone’s turn was not let go.');
      // A rewind driven from the phone: the PC doesn't take its list for a stray one and close it
      // (her report: rewinds failed on both while the phone was connected).
      const t2 = await phone.evaluate((p) => window.cw.phone.turn(p), pty2);
      await phone.evaluate((p) => { window.cw.pty.write(p, '/rewind'); setTimeout(() => window.cw.pty.write(p, String.fromCharCode(13)), 300); }, pty2);
      const listed = (page) => page.evaluate((id2) => { const t = window.__app.chat.sessions.get(id2).term.term, b = t.buffer.active; let s = ''; for (let i = 0; i < t.rows; i++) s += (b.getLine(b.viewportY + i)?.translateToString(true) || '') + ' '; return /Restore the code and\/or conversation/.test(s); }, id2);
      await until(() => listed(pc), 'The rewind list did not open.');
      await delay(2500); // the PCs and the phone's ticks
      assert.equal(await listed(pc), true, 'The PC closed the rewind list the phone opened.');
      await phone.evaluate((p) => window.cw.pty.write(p, String.fromCharCode(27)), pty2);
      await phone.evaluate((t) => window.cw.phone.release(t), t2);
      await until(async () => !(await listed(pc)), 'The rewind list did not close.');
    }
    // Sent from the phone into it: no second Claude Code.
    // As an Android keyboard sends Enter: no Enter key, a line break put in (one cancelable, one not).
    await phone.getByPlaceholder('Type / for commands').fill('Phone joins in');
    await phone.evaluate(() => {
      const ta = window.__app.chat.input;
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 229, bubbles: true }));
      ta.value += String.fromCharCode(10);
      ta.dispatchEvent(new InputEvent('input', { inputType: 'insertLineBreak', bubbles: true }));
    });
    assert.equal(await phone.evaluate(() => window.__app.chat.input.value), '', 'The keyboard’s Enter did not send on the phone.');
    await until(() => pc.evaluate((id2) => window.__app.chat.sessions.get(id2)?.t?.entries.some((e) => e.kind === 'agent' && /Fake reply to: Phone joins in/.test(e.text)), id2),
      'What the phone sent did not reach the PC’s conversation.', 40000);
    assert.equal(fs.readFileSync(fakeLog, 'utf8').trim().split('\n').filter((l) => l.includes(id2)).length, 1, 'The phone started its own Claude Code for the PC’s conversation.');

    // A picture from the phone: it goes to the PC (chat:image) and Claude Code gets its path there.
    const png = path.join(fixture, 'from the phone.png');
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    const chooser = phone.waitForEvent('filechooser');
    await phone.evaluate(() => window.__app.chat.pickFiles(window.__app.chat.input));
    await (await chooser).setFiles(png);
    await until(() => phone.evaluate(() => window.__app.chat.input.attach?.some((a) => a.kind === 'image')), 'The picture was not attached on the phone.');
    await phone.getByPlaceholder('Type / for commands').fill('With a picture');
    await phone.getByPlaceholder('Type / for commands').press('Enter');
    const transcript = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'), id2 + '.jsonl');
    const said = await until(() => (fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8').split('\n').find((l) => l.includes('With a picture')) : null),
      'The message with a picture did not reach Claude Code.', 40000);
    assert.match(said, /\.png/, 'No picture path went with the message.');

    // On the PC (her report, 2026-12-06): two things typed into Claude Code's box at once went as one
    // message ("/rewind/effort high"). Now one waits for the other: two messages, each on its own.
    await until(() => pc.evaluate((id2) => { const S = window.__app.chat.sessions.get(id2); return S && !S.working && !S.writers; }, id2), 'The PC’s conversation did not settle.', 40000);
    await pc.evaluate((id2) => { const c = window.__app.chat, S = c.sessions.get(id2); c.deliver(S, 'Typed first'); c.deliver(S, 'Typed second'); }, id2);
    const both = await until(() => { const l = fs.readFileSync(transcript, 'utf8'); return /Fake reply to: Typed second/.test(l) ? l : null; }, 'The second of two messages did not reach Claude Code.', 40000);
    assert.match(both, /"content":"Typed first"/);
    assert.doesNotMatch(both, /Typed firstTyped second|Typed secondTyped first/, 'Two messages ran together in Claude Code’s box.');
    // Resumed, it keeps its effort (her report: "the effort always switch back to medium": Claude Code
    // took its profile's effort for the default model).
    await pc.evaluate((id2) => { const c = window.__app.chat, S = c.sessions.get(id2); S.t.meta.effort = 'high'; c.ptyWrite(S.term.ptyId, '\x03'); }, id2);
    await until(() => pc.evaluate((id2) => !window.__app.chat.isLive(window.__app.chat.sessions.get(id2)), id2), 'Claude Code did not end.');
    // And its mode (her report: lite picked on the phone for new conversations, and her running one,
    // started again after Work restarted, came back in lite): Work forgets what it ran in, as after a restart.
    // A "lite" of her own here (only Read), the mode for new conversations.
    await pc.evaluate((id2) => {
      const c = window.__app.chat, S = c.sessions.get(id2), own = c.modeFor.bind(c);
      c.modeFor = async (id) => {
        if ((id || c.settings.mode) !== 'lite') return own(id);
        const full = await own('full');
        return { preset: { id: 'lite', label: 'lite' }, config: { ...full.config, tools: ['Read'], inheritTools: false } };
      };
      S.mode = ''; S.cmdOff = null; c.settings.mode = 'lite';
    }, id2);
    await pc.evaluate((id2) => { const c = window.__app.chat; c.launch(c.sessions.get(id2), { resume: true }).catch(() => {}); }, id2); // resume() would ask "Resume here?"
    const resumed = await until(() => fs.readFileSync(fakeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.args.includes(id2) && r.args.includes('--resume')).at(-1), 'The conversation was not resumed.');
    assert.equal(resumed.args[resumed.args.indexOf('--effort') + 1], 'high', 'Resumed without its effort: ' + resumed.args.join(' '));
    const first = fs.readFileSync(fakeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.args.includes(id2));
    const tools = (r) => (r.args.includes('--tools') ? r.args[r.args.indexOf('--tools') + 1] : 'all');
    assert.equal(tools(resumed), tools(first), 'Resumed in another mode (the one for new conversations).');
    await pc.evaluate(() => { const c = window.__app.chat; c.settings.mode = ''; delete c.modeFor; });

    // Picked up again from the phone, as after Work restarted: the PC draws the whole turn, the text
    // after its shell step too (her 2026-12-06 report: the PC showed the step, the reply only the phone).
    {
      await until(() => pc.evaluate((id2) => !!window.__app.chat.sessions.get(id2)?.term?.ptyId, id2), 'Resumed, the conversation has no Claude Code.');
      await pc.evaluate((id2) => { const c = window.__app.chat; c.ptyWrite(c.sessions.get(id2).term.ptyId, '\x03'); }, id2);
      await until(() => Promise.all([pc, phone].map((p) => p.evaluate((id2) => !window.__app.chat.isLive(window.__app.chat.sessions.get(id2)), id2))).then((r) => r.every(Boolean)), 'Claude Code did not end on both.');
      // The PC as after a restart: the conversation read again from its transcript, never running here.
      await pc.evaluate(async (id2) => { const c = window.__app.chat; c.newConversation(); c.sessions.delete(id2); await c.openSession(id2); }, id2);
      await phone.evaluate((id2) => window.__app.chat.openSession(id2), id2);
      await phone.getByPlaceholder(/Reply to pick|Type \/ for commands/).fill('Slow from the phone');
      await phone.getByPlaceholder(/Reply to pick|Type \/ for commands/).press('Enter');
      // It changed a moment ago, so the phone asks "Resume here?" first.
      const again = phone.getByRole('button', { name: 'Resume', exact: true });
      await until(() => again.isVisible(), 'The phone did not ask to resume.');
      await again.click();
      const drawn = (p) => p.evaluate(() => window.__app.chat.turns.textContent.includes('Slow reply to: Slow from the phone'));
      await until(() => drawn(phone), 'The slow reply did not show on the phone.', 40000);
      await delay(3000); // the PC's ticks
      assert.equal(await drawn(pc), true, 'The PC drew the turn without its text: ' + JSON.stringify(await pc.evaluate((id2) => {
        const c = window.__app.chat, S = c.sessions.get(id2);
        return { current: c.current?.id === id2, parsed: S.t.entries.slice(-3).map((e) => e.kind + ':' + String(e.text || e.name || '').slice(0, 30)), working: S.working, live: c.isLive(S), on: c.on, paused: c.paused(), shown: c.turns.textContent.slice(-200) };
      }, id2)));
      // Nothing typed into Claude Code behind her back (her 2026-12-06 ask): no /context of Chat's own,
      // on the PC or the phone, all through this test.
      const typed = fs.existsSync(fakeLog + '.typed') ? fs.readFileSync(fakeLog + '.typed', 'utf8') : '';
      assert.doesNotMatch(typed, /\/context/, 'Chat typed /context by itself.');
    }

    // The sidebar on the phone: over the conversation, and gone once a conversation is picked.
    await phone.evaluate(() => window.__app.chat.setSide(true));
    if (shots) { await delay(400); await phone.screenshot({ path: path.join(shots, '3-sidebar.png') }); }
    await phone.locator('.chat-row', { hasText: 'Hello from the phone' }).first().click();
    await until(() => phone.evaluate((id) => window.__app.chat.current?.id === id && !window.__app.chat.sideOpen, id), 'The sidebar stayed over the conversation.');

    if (shots) {
      await phone.evaluate(() => window.__app.chat.openSettings());
      await delay(400);
      await phone.screenshot({ path: path.join(shots, '4-settings.png') });
      await phone.evaluate(() => window.__app.chat.dialog.close());
      await phone.evaluate(() => window.__app.chat.showTerminal(window.__app.chat.current));
      await delay(400);
      await phone.screenshot({ path: path.join(shots, '5-terminal.png') });
      await phone.evaluate(() => window.__app.chat.hideTerminal());
    }

    // The panels at the phone's size, one at a time over the conversation (src/phone.js).
    {
      // A terminal opened on the phone: a tab of the PC window's own, its shell at the phone's width.
      await phone.evaluate(() => window.__app.phoneUI.show('terminal'));
      const pty = await until(() => phone.evaluate(() => window.__app.terminal.active?.ptyId), 'No terminal on the phone.');
      await until(() => pc.evaluate((p) => window.__app.terminal.terms.some((t) => t.ptyId === p), pty), 'The phone’s terminal is not in the PC’s panel.');
      await until(() => phone.evaluate(() => window.__app.terminal.active.term.cols < 60), 'The phone’s terminal is not at the phone’s width.').catch(async (e) => {
        throw new Error(e.message + ' ' + await phone.evaluate(() => { const T = window.__app.terminal, t = T.active, r = (el) => el && JSON.stringify(el.getBoundingClientRect()); return JSON.stringify({ shown: window.__app.phoneUI.shown, cols: t.term.cols, bg: t.bg, mirror: !!t.mirror, dock: r(document.getElementById('dock')), host: r(t.el || t.host), stack: r(document.querySelector('.term-stack')) }); }));
      });
      await until(() => phone.evaluate((p) => window.cw.phone.sync([], []).then((r) => r.sizes.find(([id]) => id === p)?.[1] < 60), pty), 'The shell on the PC is not at the phone’s width.');
      await phone.evaluate((p) => window.cw.pty.write(p, 'echo phone-%COMPUTERNAME%-ok' + String.fromCharCode(13)), pty);
      await until(() => phone.evaluate(() => { const b = window.__app.terminal.active.term.buffer.active; for (let i = 0; i < b.length; i++) if (/^phone-[^%]+-ok$/.test(b.getLine(i)?.translateToString(true) || '')) return true; return false; }),
        'The phone’s terminal did not run its command on the PC.');
      if (shots) await phone.screenshot({ path: path.join(shots, '6-panel-terminal.png') });
      // A finger scrolls it back (terminal.js touchScroll; her 2026-12-07 report: it couldn't).
      await phone.evaluate((p) => window.cw.pty.write(p, 'for /L %i in (1,1,150) do @echo row%i' + String.fromCharCode(13)), pty);
      await until(() => phone.evaluate(() => { const b = window.__app.terminal.active.term.buffer.active; return b.baseY > 100; }), 'The terminal did not fill up.');
      const swiped = await phone.evaluate(async () => {
        const t = window.__app.terminal.active, el = t.el.querySelector('.xterm-screen'), r = el.getBoundingClientRect();
        const at = (y) => { const touch = new Touch({ identifier: 1, target: el, clientX: r.left + 40, clientY: y }); return { touches: [touch], targetTouches: [touch], changedTouches: [touch], bubbles: true, cancelable: true }; };
        const from = r.top + 40;
        el.dispatchEvent(new TouchEvent('touchstart', at(from)));
        for (let i = 1; i <= 10; i++) { el.dispatchEvent(new TouchEvent('touchmove', at(from + i * 25))); await new Promise((f) => setTimeout(f, 16)); }
        el.dispatchEvent(new TouchEvent('touchend', { ...at(from + 250), touches: [], targetTouches: [] }));
        const b = t.term.buffer.active;
        return { top: b.viewportY, base: b.baseY };
      });
      assert.ok(swiped.top < swiped.base, 'A swipe down did not scroll the terminal back: ' + JSON.stringify(swiped));
      await phone.evaluate(() => window.__app.terminal.remove(window.__app.terminal.active));
      await until(() => pc.evaluate((p) => !window.__app.terminal.terms.some((t) => t.ptyId === p), pty), 'Closed on the phone, the terminal stayed on the PC.');
      // Files: the folder's tree; a file from the phone into it, and one of its files to the phone.
      await phone.evaluate(() => window.__app.phoneUI.show('files'));
      await until(() => phone.evaluate(() => document.querySelectorAll('#dock .tree-row').length > 0), 'No files on the phone.');
      if (shots) await phone.screenshot({ path: path.join(shots, '7-panel-files.png') });
      const up = await phone.evaluate((dir) => window.__app.phoneUI.upload(new File(['made on the phone'], 'from-phone.txt', { type: 'text/plain' }), dir), folder);
      assert.equal(up.toLowerCase(), path.join(folder, 'from-phone.txt').toLowerCase());
      assert.equal(fs.readFileSync(path.join(folder, 'from-phone.txt'), 'utf8'), 'made on the phone');
      assert.equal(await phone.evaluate(async (f) => (await fetch(window.__app.phoneUI.fileUrl(f, true))).text(), path.join(folder, 'from-phone.txt')), 'made on the phone');
      assert.equal(await phone.evaluate(async (f) => (await fetch(window.__app.phoneUI.fileUrl(f))).status, path.join(home, 'x.txt')), 404, 'A file outside the folder reached the phone.');
      await phone.evaluate(() => window.__app.phoneUI.close());
    }

    // Alerts: on the phone, the app's own notification (MainActivity.Bridge.notify), unless she looks
    // at that conversation there or on the PC; neither side alerts for what she looks at on the other.
    {
      await phone.evaluate(() => { window.__notified = []; window.WorkChat = { notify: (...a) => window.__notified.push(a), seen() {} }; document.hasFocus = () => true; });
      await pc.evaluate(() => { document.hasFocus = () => false; });
      await phone.evaluate((id2) => window.__app.chat.openSession(id2), id2);
      await until(() => pc.evaluate((id2) => window.__app.phoneHost.looking(id2), id2), 'The PC did not hear the phone shows the conversation.');
      await phone.evaluate((id) => window.__app.chat.openSession(id), id);
      await until(() => pc.evaluate((id2) => !window.__app.phoneHost.looking(id2), id2), 'The PC still thinks the phone shows it.');
      await phone.evaluate((id2) => window.__app.chat.notify(window.__app.chat.sessions.get(id2), 'reply'), id2);
      const [n] = await phone.evaluate(() => window.__notified);
      assert.equal(n?.[1], 'Claude replied.');
      assert.equal(JSON.parse(n[2]).session, id2);
      // Looking at it on the PC: the phone keeps quiet.
      await pc.evaluate((id2) => { document.hasFocus = () => true; return window.__app.chat.openSession(id2); }, id2);
      await until(() => phone.evaluate((id2) => window.__app.chat.pcLooking?.includes(id2), id2), 'The phone did not hear the PC shows the conversation.');
      await phone.evaluate((id2) => window.__app.chat.notify(window.__app.chat.sessions.get(id2), 'permission'), id2);
      assert.equal(await phone.evaluate(() => window.__notified.length), 1, 'The phone alerted for what she looks at on the PC.');
      await pc.evaluate(() => { delete document.hasFocus; });
      await phone.evaluate(() => { delete document.hasFocus; delete window.WorkChat; });
    }

    // 2.6.41: the app's own clipboard, alert and Settings › Phone (MainActivity.Bridge), here a stand-in.
    {
      await phone.evaluate(() => {
        window.__calls = [];
        const kept = { stream: 'media', vibrate: 'silent' };
        window.WorkChat = { alert: (...a) => window.__calls.push(['alert', ...a]), notify: () => window.__calls.push(['notify']), seen() {},
          alertSettings: () => JSON.stringify(kept), setAlertSettings: (j) => { Object.assign(kept, JSON.parse(j)); window.__calls.push(['set', j]); },
          tryAlert: (...a) => window.__calls.push(['try', ...a]), copy: (t) => { window.__calls.push(['copy', t]); return true; } };
      });
      // Copy goes to the phone's clipboard (a WebView's own refuses to write).
      await phone.evaluate(() => navigator.clipboard.writeText('copied on the phone'));
      // An alert: the app's, with Chat's Sound; it plays the chime and vibrates itself.
      await phone.evaluate((id) => window.__app.phoneUI.alert(window.__app.chat.sessions.get(id), 'reply', 'A title'), id);
      // Settings › Phone: the chime's volume and when to vibrate, kept in the app.
      await phone.evaluate(() => window.__app.chat.openSettings());
      await phone.locator('.chat-set-tab', { hasText: 'Phone' }).click();
      await phone.locator('.chat-set-row', { hasText: 'Sound plays at' }).locator('select').selectOption('alarm');
      await phone.locator('.chat-set-row', { hasText: 'Vibrate' }).locator('select').selectOption('always');
      await phone.locator('.chat-set-row', { hasText: 'Try it' }).locator('button').click();
      if (shots) await phone.screenshot({ path: path.join(shots, '8-settings-phone.png') });
      await phone.evaluate(() => window.__app.chat.dialog.close());
      const calls = await phone.evaluate(() => window.__calls);
      assert.deepEqual(calls[0], ['copy', 'copied on the phone']);
      assert.deepEqual(calls[1].slice(0, 3), ['alert', 'A title', 'Claude replied.']);
      assert.deepEqual(calls[1].slice(4), [false, true]);
      assert.deepEqual(calls.slice(2).map((c) => c.slice(0, 2)), [['set', '{"stream":"alarm"}'], ['set', '{"vibrate":"always"}'], ['try', false]]);
      await phone.evaluate(() => { delete window.WorkChat; });
      // The effort a conversation started at is kept, and the PC shows the same (chat.js ranAt).
      await phone.evaluate((id) => { const c = window.__app.chat; c.keepEffort(id, 'xhigh', c.sessions.get(id).t.meta.lines); }, id);
      await until(() => pc.evaluate((id) => { const c = window.__app.chat, S = c.sessions.get(id); return S && c.ranAt(S) === 'xhigh'; }, id), 'The PC did not get the effort the phone kept.');
      // The line to the PC is compressed (phone.cjs, permessage-deflate).
      assert.equal(await phone.evaluate(() => window.cw.phone.compressed()), true, 'The phone’s line is not compressed.');
      // A click on the phone's plan usage reads it anew, by the PC (her ask, 2026-12-10: on the phone it did nothing).
      const fresh = await phone.evaluate(() => new Promise((r) => { if (!window.__app.chat.refreshUsageLive((ok) => r(ok), null, true)) r('not asked'); }));
      assert.equal(fresh, true, 'The phone’s click got no reading from the PC.');
      assert.deepEqual(await phone.evaluate(() => [window.__app.chat.usage?.fiveHour?.used, window.__app.chat.usage?.weekly?.used]), [23, 41]);
    }

    // 3.1.2 (her report, 2026-12-10): a Claude Code drawing in place had drawn its box long before the
    // last 64 KB of output the PC keeps, so the phone, opening it again, found no box ("Not sent: it's
    // back in the box") and had nothing to scroll back to. Now it draws the PC's screen of it.
    {
      const transcript1 = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
      await until(() => phone.evaluate((id) => { const c = window.__app.chat, S = c.sessions.get(id); return c.current?.id === id && c.isLive(S) && !S.working; }, id),
        'The phone’s conversation is not running and at rest.', 40000);
      await phone.getByPlaceholder('Type / for commands').fill('Paint in place');
      await phone.getByPlaceholder('Type / for commands').press('Enter');
      await until(() => /Fake reply to: Paint in place/.test(fs.readFileSync(transcript1, 'utf8')), 'Claude Code did not paint.', 40000);
      const pcPty = await pc.evaluate((id) => window.__app.chat.sessions.get(id).term.ptyId, id);
      const screenOf = (page, p) => page.evaluate((p) => { const t = window.__app.terminal.byPty(p)?.term, b = t?.buffer.active; let s = t ? `${t.cols}x${t.rows} base ${b.baseY} view ${b.viewportY} cursor ${b.cursorY}: ` : 'no terminal'; for (let i = 0; b && i < t.rows; i++) s += (b.getLine(b.viewportY + i)?.translateToString(true) || '').slice(0, 24) + '|'; return s; }, p).catch((x) => String(x));
      await until(() => pc.evaluate((p) => !!window.__app.terminal.findInput(window.__app.terminal.byPty(p)), pcPty), 'The PC lost the box.')
        .catch(async (e) => { throw new Error(e.message + ' ' + await screenOf(pc, pcPty)); });
      await delay(2500); // the place is kept every 2 s
      await phone.reload();
      await until(() => phone.evaluate((id) => window.__app?.chat?.phone && window.__app.chat.current?.id === id && !!window.__app.chat.sessions.get(id)?.term?.ptyId, id).catch(() => false),
        'Reloaded, the phone did not take the running conversation back.', 30000);
      await until(() => phone.evaluate((id) => { const t = window.__app.chat.sessions.get(id).term; return !t.hydrating && !!window.__app.terminal.findInput(t); }, id),
        'Reloaded, the phone found no box in Claude Code’s screen.').catch(async (e) => { throw new Error(e.message + ' ' + await screenOf(phone, pcPty)); });
      const back = await phone.evaluate((id) => { const b = window.__app.chat.sessions.get(id).term.term.buffer.active; let first = -1; for (let i = 0; i < b.length; i++) if ((b.getLine(i)?.translateToString(true) || '') === 'Scrolled line 1') { first = i; break; } return { first, base: b.baseY }; }, id);
      assert.ok(back.first >= 0 && back.base > 250, 'Reloaded, the phone has nothing to scroll back to: ' + JSON.stringify(back));
      await phone.getByPlaceholder('Type / for commands').fill('After the paint');
      await phone.getByPlaceholder('Type / for commands').press('Enter');
      await until(() => /Fake reply to: After the paint/.test(fs.readFileSync(transcript1, 'utf8')), 'Reloaded, the phone could not send.', 40000);
      assert.equal(await phone.evaluate(() => window.__app.chat.input.value), '', 'The message went back in the phone’s box.');
      // A finger scrolls Claude Code's own terminal back too, not only the panel's (her report: it couldn't).
      await phone.evaluate((id) => window.__app.chat.showTerminal(window.__app.chat.sessions.get(id)), id);
      await delay(400);
      const swiped = await phone.evaluate(async (id) => {
        const t = window.__app.chat.sessions.get(id).term, el = t.el.querySelector('.xterm-screen'), r = el.getBoundingClientRect();
        const at = (y) => { const touch = new Touch({ identifier: 1, target: el, clientX: r.left + 40, clientY: y }); return { touches: [touch], targetTouches: [touch], changedTouches: [touch], bubbles: true, cancelable: true }; };
        const from = r.top + 30;
        el.dispatchEvent(new TouchEvent('touchstart', at(from)));
        for (let i = 1; i <= 10; i++) { el.dispatchEvent(new TouchEvent('touchmove', at(from + i * 25))); await new Promise((f) => setTimeout(f, 16)); }
        el.dispatchEvent(new TouchEvent('touchend', { ...at(from + 250), touches: [], targetTouches: [] }));
        const b = t.term.buffer.active;
        return { top: b.viewportY, base: b.baseY };
      }, id);
      assert.ok(swiped.top < swiped.base, 'A swipe down did not scroll Claude Code’s terminal back: ' + JSON.stringify(swiped));
      await phone.evaluate(() => window.__app.chat.hideTerminal());
    }

    // Android closed the app in the background; opened again (start.html: the app's page, no place),
    // Chat comes back on the conversation she had open, not a new one.
    await delay(2500); // the place is kept every 2 s
    await phone.goto(base + 'app/');
    await until(() => phone.evaluate((id) => window.__app?.chat?.phone && window.__app.chat.current?.id === id && !window.__app.chat.el.classList.contains('is-empty'), id).catch(() => false),
      'Opened again, the phone did not come back to the conversation it showed.', 30000);

    // Her report, 2026-12-20: opened again, a long conversation was a blank page. A sync that redraws while
    // it's still being read leaves Loading… there, and then the conversation shows.
    await until(() => phone.evaluate((id) => { const S = window.__app.chat.sessions.get(id); return S?.loaded && !S.pulling && !S.prompt && !S.outbox.length; }, id), 'Opened again, the phone did not read the conversation.', 30000);
    const opening = await phone.evaluate(async (id) => {
      const c = window.__app.chat, S = c.sessions.get(id), real = window.cw.chat.read;
      let go; const gate = new Promise((r) => { go = r; });
      window.cw.chat.read = async (...a) => { await gate; return real(...a); };
      try {
        await S.pulling;
        S.loaded = false; S.offset = 0; S.t = new S.t.constructor();
        const opened = c.openSession(id);
        await new Promise((r) => setTimeout(r, 100));
        c.redraw(S);
        const during = c.turns.textContent;
        go(); await opened;
        return { during, after: c.turns.textContent };
      } finally { go(); window.cw.chat.read = real; }
    }, id);
    assert.match(opening.during, /Loading…/, 'A redraw wiped Loading… while the conversation was being read.');
    assert.match(opening.after, /Fake reply to/, 'Read, the conversation did not show.');
    assert.doesNotMatch(opening.after, /Loading…/);

    // Off: the phone is cut off, and the PC's address answers nothing.
    await pc.evaluate(() => window.cw.chat.phone.set(false));
    await until(() => phone.evaluate(() => !!document.querySelector('.phone-banner')), 'The phone did not say it lost the PC.');
    assert.match(await phone.evaluate(() => document.querySelector('.phone-note')?.textContent || ''), /line to the PC closed/, 'The phone did not say why.');
    assert.equal((await hello(base + 'hello', st.fp)).status, 0);
  } catch (error) {
    try { const pdir = path.join(home, '.claude', 'projects'); for (const d of fs.readdirSync(pdir)) for (const f of fs.readdirSync(path.join(pdir, d))) logs.push('transcript ' + f.slice(0, 8) + ': ' + (fs.readFileSync(path.join(pdir, d, f), 'utf8').match(/"role":"user","content":"[^"]*"/g) || []).join(' ')); logs.push('fake: ' + fs.readFileSync(fakeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l).args.slice(2).join(' ')).join(' | ')); } catch (e) { logs.push(String(e)); }
    for (const p of app.windows()) logs.push('state ' + p.url().slice(0, 40) + ' ' + await Promise.race([delay(3000).then(() => 'no answer'), p.evaluate(() => JSON.stringify([...window.__app?.chat?.sessions?.values() || []].map((S) => ({ id: S.id.slice(0, 8), live: window.__app.chat.isLive(S), w: S.writers, working: S.working, delivering: S.delivering, rewinding: S.rewinding, queue: S.queue?.length, outbox: S.outbox?.length, box: S.term ? window.__app.terminal.findInput(S.term) : null }))))]).catch((e) => String(e)));
    throw new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
  } finally {
    const pid = app.process().pid;
    const closed = await Promise.race([app.close().then(() => true, () => true), delay(15000).then(() => false)]);
    if (!closed) require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    try { fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
});
