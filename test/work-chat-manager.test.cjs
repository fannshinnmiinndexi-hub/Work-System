'use strict';

// Her asks of 2026-12-12: the "/" list offers only what the conversation's mode has ticked, new skills and
// commands too; the Claude Code manager's Replace… puts the ticks in place of a mode, where Cancel was.
// Work from source on throwaway data, no Claude Code. An isolated Work never writes modes, so the manager's
// backend here is one of its own on the fixture's home folder, put behind the same calls.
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

test('Work Chat: the "/" list follows the mode\'s ticks, and Replace… changes them', { timeout: 120000 }, async () => {
  const fixture = newRuntimeFixture('suite-chat-manager-');
  const folder = path.join(fixture, 'workspace'), home = path.join(fixture, 'home'), data = path.join(fixture, 'data');
  const modes = path.join(home, '.claude', 'modes');
  const put = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text)); };
  for (const dir of [folder, data]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['diary', 'summarize']) put(`.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: The ${name} skill\n---\n`);
  put('.claude/settings.json', {});
  const saved = (id, more) => {
    put(`.claude/modes/${id}/settings.json`, { skillOverrides: {} });
    put(`.claude/modes/${id}/claude-${id}.ps1`, '# launcher');
    return { id, label: id, tools: ['Read'], mcp: [], plugins: [], skills: { diary: 'off', summarize: 'on' }, model: 'Default', prompt: 'full', deepseek: false, ...more };
  };
  put('.claude/modes/manager-modes.json', { version: 2, lean: [], saved: [saved('lite'), saved('heavy', { tools: ['Read', 'Edit', 'Bash'] })], commands: [] });

  const env = { ...process.env, MINI_BROWSER_TEST: '1', MINI_BROWSER_TEST_PROFILE: randomUUID(), WORK_USER_DATA: data,
    CW_DEV_SERVER_URL: '', CW_DEVTOOLS: '', CLAUDE_WORKSPACE_SHELL: 'cmd.exe', USERPROFILE: home, WORK_PREVIEW_CLAUDE_MANAGER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const logs = [];
  const app = await _electron.launch({ executablePath: require('electron'), cwd: folder, args: [root, '--mode=work', '--workspace=' + folder], env });
  app.process().stderr.on('data', (chunk) => logs.push(chunk.toString().trim()));
  const shots = process.env.WORK_TEST_SHOTS;
  try {
    const page = await until(async () => app.windows().find((p) => p.url().includes('work/dist-renderer/')), 'No Work window.');
    await until(() => page.evaluate(() => !!window.__app?.chat), 'Chat did not load.');
    await app.evaluate(({ ipcMain }, { file, home, data, folder }) => {
      const { createManager } = process.mainModule.require(file);
      const fs = process.mainModule.require('node:fs');
      const manager = createManager({ home, workData: data, trashItem: async (f) => fs.renameSync(f, f.replace(/[\\/]modes[\\/]/, '-recycled-')) });
      for (const [name, fn] of [['load', () => manager.load(folder)], ['replace', (_e, p) => manager.replaceMode(p, folder)]]) {
        ipcMain.removeHandler('claude-manager:' + name);
        ipcMain.handle('claude-manager:' + name, fn);
      }
    }, { file: path.join(root, 'work/electron/claude-manager.cjs'), home, data, folder });
    // Saved, as Settings does: Chat reads its settings again once its profile is in, moments after it opens.
    await page.evaluate(() => { localStorage.setItem('cw.chat', JSON.stringify({ mode: 'lite' })); window.__app.setChat(true); window.__app.chat.loadSettings(); });

    // The "/" list on the start page, in lite: its one ticked skill; a skill and a command added now aren't ticked.
    const listed = () => page.evaluate(() => {
      const chat = window.__app.chat;
      return chat.slashItems(chat.homeInput).filter((c) => c.source === 'user').map((c) => c.name);
    });
    const fresh = () => page.evaluate(() => window.__app.chat.loadCommands());
    await fresh();
    assert.deepEqual(await listed(), ['summarize']);
    put('.claude/skills/claude-duet/SKILL.md', '---\nname: claude-duet\ndescription: New\n---\n');
    put('.claude/commands/note.md', 'Take a note');
    await fresh();
    assert.deepEqual(await listed(), ['summarize'], 'A new skill or command is offered in a mode that has not ticked it.');
    await page.evaluate(() => { window.__app.chat.choice.mode = 'full'; });
    assert.deepEqual((await listed()).sort(), ['claude-duet', 'diary', 'note', 'summarize'], 'A full session has everything.');
    await page.evaluate(() => { window.__app.chat.choice.mode = ''; });

    // Replace…, where Cancel was.
    await page.evaluate(() => window.__app.chat.openManager());
    const manager = page.getByRole('dialog', { name: 'Claude Code manager' });
    await manager.waitFor({ state: 'visible' });
    const replace = manager.getByRole('button', { name: 'Replace…', exact: true });
    assert.deepEqual(await manager.locator('.prompt-actions button').allTextContents(), ['Save as mode…', 'Create command…', 'Replace…', 'Launch in UI']);
    await manager.getByRole('button', { name: 'lite', exact: true }).click();
    assert.equal(await replace.isDisabled(), true, 'Nothing changed yet.');
    await manager.getByText('Built-in tools', { exact: true }).click();
    await manager.locator('label.ccm-item', { has: page.locator('.ccm-name', { hasText: /^Grep$/ }) }).click();
    await manager.getByText('Built-in tools', { exact: true }).click();
    await manager.getByText('Skills', { exact: true }).click();
    await manager.locator('div.ccm-item', { has: page.locator('.ccm-name', { hasText: /^claude-duet$/ }) }).locator('select').selectOption('on');
    await until(() => manager.getByRole('button', { name: 'lite (changed)', exact: true }).count(), 'The change does not show.');
    if (shots) await page.screenshot({ path: path.join(shots, 'manager.png') });
    await replace.click();
    const ask = page.getByRole('dialog', { name: 'Replace the mode "lite" with these ticks?' });
    await ask.waitFor({ state: 'visible' });
    const detail = await ask.locator('.choose-detail').textContent();
    assert.match(detail, /Built-in tools: \+ Grep/);
    assert.match(detail, /Skills: \+ claude-duet/);
    if (shots) await page.screenshot({ path: path.join(shots, 'confirm.png') });
    await ask.getByRole('button', { name: 'Replace', exact: true }).click();
    await until(() => manager.getByRole('button', { name: 'lite', exact: true }).count(), 'lite still shows as changed.');
    const mode = () => JSON.parse(fs.readFileSync(path.join(modes, 'manager-modes.json'), 'utf8')).saved.find((m) => m.id === 'lite');
    assert.deepEqual(mode().tools.slice().sort(), ['Grep', 'Read']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(modes, 'lite', 'settings.json'), 'utf8')).skillOverrides['claude-duet'], 'on');
    assert.deepEqual((await listed()).sort(), ['claude-duet', 'summarize'], 'The "/" list does not follow the replaced mode.');
    // From a full session: pick which mode.
    await manager.getByRole('button', { name: 'full session', exact: true }).click();
    await replace.click();
    const menu = page.locator('.popup-menu');
    await menu.waitFor({ state: 'visible' });
    assert.deepEqual(await menu.locator('.popup-item').allTextContents(), ['lite', 'heavy']);
    const box = await menu.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= await page.evaluate(() => window.innerHeight), 'The menu runs out of the window.');
    if (shots) await page.screenshot({ path: path.join(shots, 'menu.png') });
    await page.evaluate(() => document.querySelectorAll('.popup-menu').forEach((m) => m.remove()));
    // Esc, or a click beside it, closes the manager.
    await page.mouse.click(5, 300);
    await manager.waitFor({ state: 'detached' });
  } catch (error) {
    console.log(logs.join('\n'));
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
});
