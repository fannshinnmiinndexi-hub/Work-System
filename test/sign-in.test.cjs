'use strict';

// Start at sign-in (work/electron/sign-in.cjs) against login items that behave as Electron 44's do on Windows:
// openAtLogin looks under the app ID, never under `name`, so it stays false for Work's value. Her report
// (2026-12-12): the switch in Settings would not stay on while the start at sign-in worked.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createSignIn, NAME, ARGS } = require('../work/electron/sign-in.cjs');

const EXE = 'C:\\Programs\\Work\\Work.exe';
function fakeApp(run = {}) {
  const off = new Set(); // turned off in Task Manager
  return { run, off,
    setLoginItemSettings({ name, path, args, openAtLogin, enabled }) {
      if (!openAtLogin) { delete run[name]; off.delete(name); return; }
      run[name] = `"${path}" ${args.join(' ')}`;
      if (enabled) off.delete(name); else off.add(name);
    },
    getLoginItemSettings({ path }) {
      const launchItems = Object.entries(run).filter(([, v]) => v.toLowerCase().startsWith(`"${path.toLowerCase()}"`))
        .map(([name]) => ({ name, path, args: [], scope: 'user', enabled: !off.has(name) }));
      return { openAtLogin: false, executableWillLaunchAtLogin: launchItems.some((i) => i.enabled), launchItems };
    } };
}
const make = (app) => createSignIn({ app, state: null, workExecutable: EXE, real: true });

test('the switch reads the value setup or Settings wrote, though openAtLogin says false', () => {
  const app = fakeApp({ [NAME]: `"${EXE}" ${ARGS[0]}` }); // as the installer's tick writes it
  const signIn = make(app);
  assert.equal(signIn.get(), true);
  assert.equal(signIn.set(false), false);
  assert.deepEqual(app.run, {});
  assert.equal(signIn.set(true), true);
  assert.equal(app.run[NAME], `"${EXE}" --sign-in`, 'Not the value the installer and the uninstall look for.');
});

test('off in Task Manager, another app\'s value or another Work reads as off; turning it on again brings it back', () => {
  const app = fakeApp({ [NAME]: `"${EXE}" --sign-in` });
  app.off.add(NAME);
  const signIn = make(app);
  assert.equal(signIn.get(), false);
  assert.equal(signIn.set(true), true);
  assert.equal(make(fakeApp({ Other: `"${EXE}" --sign-in` })).get(), false);
  assert.equal(make(fakeApp({ [NAME]: '"D:\\Other\\Work.exe" --sign-in' })).get(), false);
});
