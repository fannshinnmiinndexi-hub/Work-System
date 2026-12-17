'use strict';

// Chat's sidebar folders (chat.js sideFolders, folderHead, sideFolderMenu, openRow): the window's folder
// and another, each with its conversations; folding one shut; dragging to reorder; a conversation of the
// other folder opens in that folder's own window (openInWindow), panels apart; removing a folder from the
// sidebar. No pins on folders.
// Work from source on throwaway data, no Claude Code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { _electron } = require('playwright-core');
const { newRuntimeFixture } = require('../scripts/test-runtime.cjs');

const root = path.resolve(__dirname, '..');
async function until(check, why, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(60);
  }
  throw new Error(why);
}

test('Chat lists conversations by folder: fold, reorder, open across folders, remove', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-folders-');
  const home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  const alpha = path.join(fixture, 'alpha'), beta = path.join(fixture, 'beta');
  for (const dir of [alpha, beta, home, data]) fs.mkdirSync(dir, { recursive: true });
  // turns: exchanges after the first, long enough to scroll.
  const conversation = (folder, words, turns = 0) => {
    const projects = path.join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(projects, { recursive: true });
    const at = new Date(Date.now() - 3600e3).toISOString();
    const lines = [];
    for (let i = 0; i <= turns; i++) {
      const u = randomUUID();
      lines.push({ type: 'user', uuid: u, timestamp: at, cwd: folder, message: { role: 'user', content: i ? `And more, ${i}` : words } },
        { type: 'assistant', uuid: randomUUID(), parentUuid: u, timestamp: at, cwd: folder, message: { role: 'assistant', model: 'claude-haiku-5-5',
          content: [{ type: 'text', text: i ? Array.from({ length: 6 }, (_, k) => `Part ${i}.${k} of a long answer.`).join('\n\n') : `About ${words}.` }] } });
    }
    const id = randomUUID();
    fs.writeFileSync(path.join(projects, id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  };
  conversation(alpha, 'Tell me about rivers', 12);
  conversation(beta, 'Tell me about mountains');

  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  // `chat` on alpha: the tray window, whose folders are windows of their own shown in its place.
  const app = await _electron.launch({ executablePath: require('electron'), cwd: alpha, args: [root, '--mode=work', '--chat', '--workspace=' + alpha], env });
  app.process().stderr.on('data', chunk => logs.push(chunk.toString().trim()));
  try {
    let page = await until(async () => app.windows().find(p => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat && !!window.__app.workspace), 'Chat did not load.');
    await until(() => page.evaluate(() => window.__app.chatOn), 'The tray window did not start in Chat.');
    // Nothing open at the start: no panels, the sidebar shut (her ask, 2026-12-05).
    assert.deepEqual(await page.evaluate(() => [window.__app.chat.sideOpen, window.__app.chatPanels.length, window.__app.api.panels.length]), [false, 0, 0]);
    await page.evaluate(() => window.__app.chat.setSide(true));
    // Beta added to the sidebar, as Add a folder does (its folder picker can't be driven from here).
    await page.evaluate((beta) => { const c = window.__app.chat; c.saveSideFolders([...c.sideFolders(), beta]); return c.refreshList(); }, beta);
    const heads = () => page.locator('.chat-folder .chat-folder-name').allTextContents();
    await until(async () => (await heads()).length === 2, 'Two folders did not show.');
    assert.deepEqual(await heads(), ['alpha', 'beta']);
    await page.locator('.chat-row', { hasText: 'rivers' }).waitFor();
    await page.locator('.chat-row', { hasText: 'mountains' }).waitFor();

    // Folding beta shut hides its conversation; open again shows it; kept after a reload of the list.
    await page.locator('.chat-folder', { hasText: 'beta' }).click();
    assert.equal(await page.locator('.chat-row', { hasText: 'mountains' }).count(), 0, 'A folded folder still shows its conversations.');
    await page.evaluate(() => window.__app.chat.refreshList());
    assert.equal(await page.locator('.chat-row', { hasText: 'mountains' }).count(), 0, 'Folding did not last.');
    await page.locator('.chat-folder', { hasText: 'beta' }).click();
    await page.locator('.chat-row', { hasText: 'mountains' }).waitFor();

    // Dragging beta above alpha.
    // With the mouse, in steps (a drag in one go is missed now and then when the PC is busy).
    const from = await page.locator('.chat-folder', { hasText: 'beta' }).boundingBox();
    const to = await page.locator('.chat-folder', { hasText: 'alpha' }).boundingBox();
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 44, from.y + from.height / 2 - 6, { steps: 4 });
    await page.mouse.move(to.x + 40, to.y + 4, { steps: 12 });
    await delay(150);
    await page.mouse.move(to.x + 41, to.y + 4, { steps: 2 });
    await page.mouse.up();
    await until(async () => (await heads()).join() === 'beta,alpha', 'Dragging did not move the folder: ' + (await heads()).join());

    // No pin for folders: its menu has none.
    await page.locator('.chat-folder', { hasText: 'alpha' }).click({ button: 'right' });
    const items = await page.locator('.popup-menu .popup-item').allTextContents();
    assert.ok(items.some((t) => /Remove from the sidebar/.test(t)) && !items.some((t) => /\bPin\b/.test(t)), 'Folder menu: ' + items.join(' | '));
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);

    if (process.env.CHAT_FOLDERS_SHOT) await page.screenshot({ path: process.env.CHAT_FOLDERS_SHOT });

    // Beta's conversation opens in beta's own window, in Chat, with panels of its own; alpha's window stays.
    const windowOf = async (folder) => {
      for (const p of app.windows()) {
        if (!p.url().includes('work/dist-renderer/')) continue;
        const ws = await p.evaluate(() => window.__app?.workspace).catch(() => null);
        if (ws && ws.toLowerCase() === folder.toLowerCase()) return p;
      }
      return null;
    };
    const workWindows = () => app.windows().filter(p => p.url().includes('work/dist-renderer/')).length;
    const alphaPanels = await page.evaluate(() => window.__app.chatPanels.join());
    // Lit: this window's folder; beta, never opened yet, stays grey.
    const lit = (p) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.chat-folder')].map((el) => [el.querySelector('.chat-folder-name').textContent, el.classList.contains('live')])));
    assert.deepEqual(await lit(page), { alpha: true, beta: false });
    await page.locator('.chat-row', { hasText: 'mountains' }).click();
    const alphaPage = page;
    page = await until(() => windowOf(beta), 'Beta did not get a window of its own.');
    assert.notEqual(page, alphaPage);
    await until(() => page.evaluate(() => window.__app.chatOn), 'Beta’s window did not open in Chat.');
    await page.locator('.chat-agent', { hasText: 'About Tell me about mountains.' }).waitFor();
    assert.equal(await page.locator('.chat-folder.here .chat-folder-name').textContent(), 'beta');
    assert.equal(await alphaPage.evaluate(() => window.__app.workspace.toLowerCase()), alpha.toLowerCase(), 'Alpha’s window left its folder.');
    // One on screen, in the same place: beta shows where alpha was, alpha hides; beta keeps the sidebar, opens no panel.
    // (A hidden window's page still says "visible": Work turns background throttling off. Main knows.)
    const shown = () => app.evaluate(async ({ BrowserWindow }) => {
      const out = [];
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.webContents.getURL().includes('dist-renderer')) continue;
        out.push({ visible: w.isVisible(), bounds: w.getBounds(), folder: String(await w.webContents.executeJavaScript('window.__app?.workspace || ""')).toLowerCase() });
      }
      return out;
    });
    const onScreen = async () => (await shown()).filter(w => w.visible).map(w => w.folder);
    await until(async () => (await onScreen()).join() === beta.toLowerCase(), 'Not beta alone on screen: ' + JSON.stringify(await shown()));
    const [one] = (await shown()).filter(w => w.visible), [other] = (await shown()).filter(w => !w.visible);
    // Within 2 px: Windows' display scaling rounds a size a pixel either way.
    assert.ok(['x', 'y', 'width', 'height'].every(k => Math.abs(one.bounds[k] - other.bounds[k]) <= 2), 'Beta did not take alpha’s place: ' + JSON.stringify([one, other]));
    assert.deepEqual(await page.evaluate(() => [window.__app.info.argTray, window.__app.chat.sideOpen, window.__app.chatPanels.length]), [true, true, 0]);
    assert.equal(await alphaPage.locator('.chat-agent', { hasText: 'mountains' }).count(), 0, 'Alpha’s window showed beta’s conversation.');
    // Both lit now, in both windows: each has its window running.
    const allLit = async (p) => { const l = await lit(p); return l.alpha === true && l.beta === true; };
    await until(async () => (await allLit(page)) && (await allLit(alphaPage)),
      'Opened folders not lit: ' + JSON.stringify([await lit(page), await lit(alphaPage)]));
    // Folding is one for all windows, and only a click folds (her report, 2026-12-06: switching folders
    // opened and closed folders by itself). Beta folded in beta's window is folded in alpha's too.
    const folded = (p) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.chat-folder')].map((el) => [el.querySelector('.chat-folder-name').textContent, !el.classList.contains('open')])));
    await page.locator('.chat-folder', { hasText: 'beta' }).click();
    await until(async () => (await folded(alphaPage)).beta === true, 'Alpha’s window did not see beta folded: ' + JSON.stringify(await folded(alphaPage)));
    assert.equal(await alphaPage.locator('.chat-row', { hasText: 'mountains' }).count(), 0, 'Alpha’s window still listed folded beta’s conversation.');
    await page.locator('.chat-folder', { hasText: 'beta' }).click();
    await until(async () => (await folded(alphaPage)).beta === false, 'Alpha’s window did not see beta opened again.');
    assert.deepEqual(await folded(page), await folded(alphaPage), 'The two windows fold differently.');
    // Panels apart: a terminal opened in beta’s window is not in alpha’s.
    await page.evaluate(() => window.__app.showPanel('terminal'));
    await until(() => page.evaluate(() => window.__app.chatPanels.includes('terminal')), 'No terminal in beta’s window.');
    assert.equal(await alphaPage.evaluate(() => window.__app.chatPanels.join()), alphaPanels, 'Alpha’s panels changed with beta’s.');
    await page.locator('.chat-row', { hasText: 'rivers' }).waitFor(); // alpha's still listed under alpha
    // Alpha's conversation from beta's window: back in alpha's window, no third one.
    await page.locator('.chat-row', { hasText: 'rivers' }).click();
    await alphaPage.locator('.chat-agent', { hasText: 'About Tell me about rivers.' }).waitFor();
    assert.equal(workWindows(), 2, 'A third window opened.');
    assert.equal(await page.locator('.chat-agent', { hasText: 'rivers' }).count(), 0, 'Beta’s window showed alpha’s conversation.');
    await until(async () => (await onScreen()).join() === alpha.toLowerCase(), 'Alpha did not come back in beta’s place: ' + JSON.stringify(await shown()));
    // Each folder keeps its box and its place (her ask): rivers half typed and scrolled to its middle,
    // then beta, then rivers again from beta's sidebar: the same text, the same place.
    await delay(300);
    const before = await alphaPage.evaluate(() => {
      const c = window.__app.chat, sc = c.scroller;
      c.input.value = 'Half a thought'; c.input.dispatchEvent(new Event('input'));
      sc.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 })); // her own scrolling (a wheel), which lets go of the end
      sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) / 2);
      sc.dispatchEvent(new Event('scroll'));
      return sc.scrollTop;
    });
    assert.ok(before > 100, 'Rivers is too short to scroll: ' + before);
    await delay(300);
    // And beta again, from alpha's sidebar: its window comes forward on that conversation.
    await alphaPage.locator('.chat-row', { hasText: 'mountains' }).click();
    await until(async () => (await onScreen()).join() === beta.toLowerCase(), 'Beta did not come back: ' + JSON.stringify(await shown()));
    await delay(1200); // a few of Chat's ticks while hidden
    await page.locator('.chat-row', { hasText: 'rivers' }).click();
    await until(async () => (await onScreen()).join() === alpha.toLowerCase(), 'Alpha did not come back again.');
    await delay(500);
    const after = await alphaPage.evaluate(() => ({ text: window.__app.chat.input.value, top: window.__app.chat.scroller.scrollTop }));
    assert.equal(after.text, 'Half a thought', 'The box lost its text.');
    assert.ok(Math.abs(after.top - before) <= 2, `The view moved: ${before} → ${after.top}`);
    await alphaPage.locator('.chat-row', { hasText: 'mountains' }).click();
    await until(async () => (await onScreen()).join() === beta.toLowerCase(), 'Beta did not come back the last time.');

    // Under the box: its mode and its profile. Its plan usage is its profile's, whatever Settings picks.
    assert.match(await page.locator('.chat-status .chat-mode-tag').textContent(), /·\s*claude$/);
    assert.deepEqual(await page.evaluate(() => {
      const c = window.__app.chat;
      c.current.account = 'claudee';
      const inIt = c.usageAccount();
      c.renderStatus();
      const tag = document.querySelector('.chat-status .chat-mode-tag').textContent;
      c.current.account = '';
      return [inIt, c.settings.account || '', /claudee$/.test(tag)];
    }), ['claudee', '', true]);
    // A conversation keeps the mode it started in: a mode picked on the start page afterwards is for new
    // ones only (her report, 2026-12-06). launch() with its terminal stubbed: nothing really starts.
    assert.deepEqual(await page.evaluate(async () => {
      const c = window.__app.chat, T = c.app.terminal;
      const { presets } = await c.loadModes();
      if (presets.length < 2) presets.push({ ...presets[0], id: 'second', label: 'second' }); // only Full ships: a second, in memory
      const added = presets.at(-1).id === 'second';
      const [first, second] = presets.map((p) => p.id);
      const was = { connected: c.defaults.connected, add: T.add, mode: c.settings.mode };
      c.defaults.connected = true;
      T.add = async () => ({ fake: true });
      const S = c.session(crypto.randomUUID());
      try {
        c.settings.mode = first;
        await c.launch(S, { resume: false });
        c.settings.mode = second; // picked afterwards, on the start page
        const tag = c.modeTag(S).textContent;
        const resumed = (await c.modeFor(S.mode)).preset.id;
        return [S.mode, tag.startsWith(first), resumed];
      } finally {
        c.sessions.delete(S.id); S.term = null;
        if (added) presets.pop();
        Object.assign(c.defaults, { connected: was.connected }); T.add = was.add; c.settings.mode = was.mode;
      }
    }).then((r) => (Array.isArray(r) ? [r[0] === r[2], r[1]] : r)), [true, true], 'A running conversation took the mode picked after it started.');
    // The start page: the profile picker beside the mode's.
    await page.evaluate(() => window.__app.chat.newConversation());
    const meta = await page.locator('.chat-home-left button').allTextContents();
    assert.equal(meta.length, 3, 'Folder, mode and profile: ' + meta.join(' | '));
    assert.equal(meta[2].trim(), 'claude');
    // The folder menu stays in the window with eight folders listed (her report, 2026-12-17: under the
    // start page's box it ran past the window's bottom, Open folder… out of reach): from the start
    // page's button, and from a button at the window's very bottom (it opens over it).
    const inWindow = await page.evaluate(async () => {
      const c = window.__app.chat, was = localStorage.getItem('cw.chat.folders');
      localStorage.setItem('cw.chat.folders', JSON.stringify(Array.from({ length: 8 }, (_, i) => `C:\\menu-room\\folder-${i}`)));
      const fits = (btn) => {
        c.folderMenu(btn);
        const m = document.querySelector('.popup-menu:not(.leaving)'), r = m.getBoundingClientRect(), b = btn.getBoundingClientRect();
        const out = { top: r.top >= 0, bottom: r.bottom <= innerHeight, clear: r.bottom <= b.top || r.top >= b.bottom,
          openFolder: m.lastElementChild.textContent.includes('Open folder') };
        m.remove();
        return out;
      };
      const low = document.body.appendChild(Object.assign(document.createElement('button'), { textContent: 'low' }));
      low.style.cssText = 'position:fixed;bottom:2px;left:40px';
      try { return [fits(document.querySelector('.chat-home-left button')), fits(low)]; } finally {
        low.remove();
        if (was == null) localStorage.removeItem('cw.chat.folders'); else localStorage.setItem('cw.chat.folders', was);
      }
    });
    const ok = { top: true, bottom: true, clear: true, openFolder: true };
    assert.deepEqual(inWindow, [ok, ok], 'The folder menu left the window.');
    // Only a Chat window's folder joins the sidebar (her ask, 2026-12-17): one a temporary Work window
    // opens (Files' Open folder, Open with) stays off it. rememberFolder as main.js calls it, the
    // window's kind stubbed (noChat).
    assert.deepEqual(await page.evaluate(() => {
      const c = window.__app.chat, app = window.__app, was = { side: localStorage.getItem('cw.chat.sideFolders'), recent: localStorage.getItem('cw.chat.folders'), noChat: app.noChat, here: app.workspace };
      const has = (p) => c.sideFolders().some((x) => c.folderKey(x) === c.folderKey(p));
      try {
        app.noChat = () => 'Work Chat isn’t available in a temporary Work window.';
        app.workspace = 'C:\\temp-window\\opened'; // main.js sets it, then remembers it
        c.rememberFolder(app.workspace);
        app.workspace = was.here; // read as her other windows see it: a window's own folder is always listed
        const temp = has('C:\\temp-window\\opened');
        app.noChat = was.noChat;
        app.workspace = 'C:\\chat-window\\opened';
        c.rememberFolder(app.workspace);
        app.workspace = was.here;
        return [temp, has('C:\\chat-window\\opened')];
      } finally {
        app.noChat = was.noChat; app.workspace = was.here;
        for (const [k, v] of [['cw.chat.sideFolders', was.side], ['cw.chat.folders', was.recent]]) if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v);
        c.renderSide();
      }
    }), [false, true], 'A temporary Work window’s folder joined the sidebar, or a Chat window’s didn’t.');
    await page.locator('.chat-row', { hasText: 'mountains' }).click();

    // Alpha off the sidebar (no longer the window's folder); its conversation goes with it.
    await page.locator('.chat-folder', { hasText: 'alpha' }).click({ button: 'right' });
    await page.locator('.popup-menu .popup-item', { hasText: 'Remove from the sidebar' }).click();
    await until(async () => (await heads()).join() === 'beta', 'Alpha stayed.');
    assert.equal(await page.locator('.chat-row', { hasText: 'rivers' }).count(), 0);
  } catch (error) {
    if (logs.length) console.error(logs.join('\n'));
    throw error;
  } finally {
    const pid = app.process().pid;
    const closed = await Promise.race([app.close().then(() => true, () => true), delay(15000).then(() => false)]);
    if (!closed) require('node:child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    // Windows may hold the profile a moment after its window goes.
    try { fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
});
