'use strict';

// Chat's spelling (underlines, the right-click menu's fixes) and the initial's colour in Settings.
// Work from source on throwaway data: a fixture folder and home, a test profile; no real Claude Code.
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

test('Chat checks spelling with fixes on right-click, and the initial takes the colour picked', { timeout: 90000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-settings-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  for (const dir of [folder, home, data, path.join(home, '.claudee')]) fs.mkdirSync(dir, { recursive: true });
  const profile = randomUUID();
  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: profile, WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--workspace=' + folder], env });
  app.process().stderr.on('data', chunk => logs.push(chunk.toString().trim()));
  try {
    const page = await until(async () => app.windows().find(p => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat), 'Chat did not load.');

    // Menus are caught, not shown: what the spelling menu would list.
    await app.evaluate(({ Menu }) => {
      globalThis.__menus = [];
      Menu.prototype.popup = function () { globalThis.__menus.push(this.items.map(i => ({ label: i.label, enabled: i.enabled, type: i.type }))); };
    });
    await page.evaluate(() => window.__app.setChat(true));
    const box = page.locator('.chat-home .chat-input');
    await box.waitFor();
    assert.equal(await box.getAttribute('spellcheck'), 'true');
    await box.fill('Helo wrold');
    await box.click(); await page.keyboard.press('End'); await page.keyboard.type(' '); // the checker runs on typing
    const misspelled = await until(async () => {
      // The checker runs on typing: if it wasn't ready the first time (Windows' spell checker can take a
      // while to answer at first), an edit asks it again.
      await box.click(); await page.keyboard.press('End'); await page.keyboard.press('Backspace'); await page.keyboard.type(' ');
      await box.click({ button: 'right', position: { x: 30, y: 12 } });
      await delay(300);
      const menus = await app.evaluate(() => globalThis.__menus.splice(0));
      return menus.find(m => m.some(i => i.label === 'Add to dictionary'));
    }, 'No spelling fixes on right-click.', 20000);
    assert.ok(misspelled.some(i => i.label === 'Hello'), 'Hello suggested: ' + JSON.stringify(misspelled));
    assert.ok(misspelled.some(i => i.label === 'Paste'));

    // A plain field (here Settings' name) gets the text menu too, as her template: no spelling rows.
    await page.evaluate(() => window.__app.chat.openSettings());
    const name = page.locator('.chat-set input.chat-set-input').first();
    await name.waitFor();
    await name.click({ button: 'right' });
    const plain = await until(async () => (await app.evaluate(() => globalThis.__menus.splice(0)))[0], 'No text menu on a plain field.', 5000);
    assert.deepEqual(plain.filter(i => i.type !== 'separator').map(i => i.label), ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All', 'Check spelling']);
    // The terminal and the code editor keep their own right-click.
    await page.evaluate(() => { const t = document.createElement('textarea'); t.id = 'fake-xterm'; const w = document.createElement('div'); w.className = 'xterm'; w.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; w.append(t); document.body.append(w); });
    await page.locator('#fake-xterm').click({ button: 'right' });
    await delay(400);
    assert.deepEqual(await app.evaluate(() => globalThis.__menus.splice(0)), [], 'A text menu in the terminal.');
    await page.evaluate(() => document.querySelector('#fake-xterm').parentElement.remove());

    // The initial's colour: a swatch, saved, on the sidebar's avatar with dark letters on a light one.
    const avatar = page.locator('.chat-side-foot .chat-avatar');
    assert.equal(await avatar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(214, 69, 61)');
    await page.locator('.chat-set-swatch[aria-label="#3b78d8"]').click();
    assert.equal(await avatar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(59, 120, 216)');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cw.chat')).initialColor), '#3b78d8');
    assert.ok(await page.locator('.chat-set-swatch[aria-label="#3b78d8"]').evaluate(el => el.classList.contains('on')));
    await page.locator('.chat-set-own-color').evaluate(el => { el.value = '#f0e68c'; el.dispatchEvent(new Event('input')); });
    assert.equal(await avatar.evaluate(el => getComputedStyle(el).color), 'rgb(26, 26, 26)');
    assert.ok(await page.locator('.chat-set-own').evaluate(el => el.classList.contains('on')));
    await page.locator('.chat-set-swatch[aria-label="#d6453d"]').click(); // the red again: saved as no choice
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cw.chat')).initialColor), '');
    assert.equal(await avatar.evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');

    // Usage: both profiles' saved readings together, with no conversation open to refresh them.
    const soon = new Date(Date.now() + 3 * 3600e3).toISOString();
    await page.evaluate((soon) => localStorage.setItem('cw.chat.usage', JSON.stringify({
      '': { at: Date.now() - 60e3, live: true, account: '', fiveHour: { used: 30, resetsAt: soon }, weekly: { used: 85, resetsAt: soon } },
      claudee: { at: Date.now() - 120e3, live: true, account: 'claudee', fiveHour: { used: 12, resetsAt: soon }, weekly: { used: 40, resetsAt: soon } },
    })), soon);
    // No real Claude Code here: a stand-in for the one Usage starts to read /usage, which counts its calls.
    await page.evaluate(() => { window.__probes = []; window.__app.chat.probeUsage = async (acc) => { window.__probes.push(acc); return false; }; });
    await page.locator('.chat-set-tab', { hasText: 'Usage' }).click();
    // It refreshes itself on showing: one reading for each profile (none open, so its own Claude Code each).
    await until(() => page.evaluate(() => window.__probes.join() === ',claudee'), 'Usage did not refresh itself on showing.');
    const cards = page.locator('.chat-set-use');
    await until(async () => (await cards.count()) === 2, 'Not one usage block per profile.');
    assert.deepEqual(await cards.locator('.chat-set-use-head .chat-set-label').allTextContents(), ['claude', 'claudee']);
    assert.equal(await cards.nth(0).locator('.chat-set-badge').textContent(), 'In use');
    const pcts = async (n) => cards.nth(n).locator('.chat-limit-pct').allTextContents();
    await until(async () => JSON.stringify(await pcts(0)) === '["30%","85%"]' && JSON.stringify(await pcts(1)) === '["12%","40%"]', 'The readings are not shown.');
    assert.ok(await cards.nth(0).locator('.chat-bar i.high').count() === 1, 'The weekly 85% is not red.');
    await cards.nth(1).locator('button', { hasText: 'Refresh' }).click();
    await until(async () => /Couldn’t read it/.test(await cards.nth(1).locator('.chat-set-use-note').textContent()), 'No word that nothing could be read.');
    assert.equal(await page.evaluate(() => window.__probes.join()), ',claudee,claudee');

    // A .dreaming over the folder: General is its own, in its chat-profile.json; Work's stays as it was.
    await page.keyboard.press('Escape');
    await until(async () => (await page.locator('.chat-set').count()) === 0, 'Settings did not close.');
    // The fixture sits under the owner's folders: a disposable Work must never reach a .dreaming above its own folder.
    assert.equal(await page.evaluate(() => window.__app.chat.profile), null, 'Found a .dreaming above the test folder.');
    fs.mkdirSync(path.join(folder, '.dreaming'));
    await page.evaluate(() => window.__app.chat.loadProfile());
    await page.evaluate(() => window.__app.chat.openSettings());
    await page.locator('.chat-set-tab', { hasText: 'General' }).click();
    // Remote: Work Chat Android's download code, made when it's turned on, gone when off.
    await page.locator('.chat-set-tab', { hasText: 'Remote' }).click();
    const phoneSwitch = page.locator('.chat-set-remote input[role=switch]');
    await phoneSwitch.waitFor();
    assert.equal(await phoneSwitch.isChecked(), false, 'Work Chat Android starts off.');
    await phoneSwitch.check();
    // 2.6.44: the pair code shows; the QR code on request.
    await until(() => page.evaluate(() => /^WC(-[0-9A-Z]{1,4})+$/.test(document.querySelector('.chat-set-code')?.textContent || '')), 'No pair code.');
    assert.equal(await page.locator('.chat-set-qr').count(), 0, 'The QR code is an option, hidden at first.');
    await page.locator('.chat-set-qr-row button').click();
    await page.locator('.chat-set-qr svg').waitFor();
    assert.equal(await page.evaluate(() => window.cw.chat.phone.status().then((s) => s.on)), true);
    // The phone accounts' manager: one restricted to a folder, listed, then deleted.
    await page.locator('.chat-set-accounts button', { hasText: 'Add account' }).click();
    await page.locator('.chat-set-acc-edit input').first().fill('Notes phone');
    await page.locator('.chat-set-acc-edit input[type=password]').fill('notes-pass');
    await page.locator('.chat-set-acc-edit input[value=folders]').check();
    await page.locator('.chat-set-acc-edit button', { hasText: 'Add' }).last().click();
    await until(() => page.evaluate(() => /at least one folder/.test(document.querySelector('.chat-set-acc-err')?.textContent || '')), 'A restricted account with no folder was taken.');
    await page.locator('.chat-set-acc-edit input[value=full]').check();
    await page.locator('.chat-set-acc-edit button', { hasText: 'Add' }).last().click();
    await until(() => page.evaluate(() => [...document.querySelectorAll('.chat-set-acc-name')].some((e) => e.textContent === 'Notes phone')), 'The account is not listed.');
    assert.match(await page.locator('.chat-set-acc').first().textContent(), /Full access/);
    const del = page.locator('.chat-set-acc button', { hasText: 'Delete' });
    await del.click();
    await page.locator('.chat-set-acc button', { hasText: 'Delete for good?' }).click();
    await until(() => page.evaluate(() => !!document.querySelector('.chat-set-acc-empty')), 'The account was not deleted.');
    await phoneSwitch.uncheck();
    await until(() => page.evaluate(() => !document.querySelector('.chat-set-qr') && !document.querySelector('.chat-set-code')), 'The code stayed after turning it off.');
    await page.locator('.chat-set-tab', { hasText: 'General' }).click();
    assert.match(await page.locator('.chat-set-where').textContent(), /every folder in it, saved in its \.dreaming/);
    const nameBox = page.locator('.chat-set input.chat-set-input').first();
    await nameBox.fill('Fangxin in the tree');
    await nameBox.press('Enter');
    await page.locator('.chat-set-swatch[aria-label="#3b78d8"]').click();
    const file = path.join(folder, '.dreaming', 'chat-profile.json');
    const saved = await until(() => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j.initialColor === '#3b78d8' && j; } catch { return null; } }, 'Nothing in chat-profile.json.');
    assert.equal(saved.name, 'Fangxin in the tree');
    assert.equal(saved.notify, 'all'); // written whole from the first change
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cw.chat')).name ?? null), null, 'Work’s own name changed.');
    assert.equal(await avatar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(59, 120, 216)');
    // The file read back, after a change made outside (Dreaming, another PC).
    fs.writeFileSync(file, JSON.stringify({ ...saved, name: 'Xin' }));
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__app.chat.loadProfile());
    assert.equal(await page.locator('.chat-side-foot').textContent().then(t => /Xin/.test(t)), true);
  } catch (error) {
    throw new Error(error.message + '\nWork output:\n' + logs.join('\n'), { cause: error });
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(path.join(root, '.mini-browser', 'tests', profile), { recursive: true, force: true });
  }
});
