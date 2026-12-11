'use strict';
// Start Work when she signs in to Windows (her ask, 2026-12-11; Work-Optimization-Plan item 4), for the task
// manager's window and clock, which run inside Work. A value in HKCU's Run key starts `Work.exe --sign-in`,
// which opens Work hidden in the tray (main.cjs openFromLaunch). The installer's tick writes the same value
// (scripts/installer.nsh, SIGN_IN_VALUE), Settings › General turns it on or off, and the uninstall cleanup
// removes it (scripts/work-uninstall.ps1).
//
// Only the installed Work on its own data writes the registry. From source or on test data it is a field in
// Work's state, so a preview or a test never changes the account.
const NAME = 'MDFX03.Work';
const ARGS = ['--sign-in'];

function createSignIn({ app, state, workExecutable, real }) {
  const options = { path: workExecutable, args: ARGS, name: NAME };
  return {
    real,
    get() {
      if (!real) return state.read().signInStart === true;
      const s = app.getLoginItemSettings(options);
      // Turned off in Task Manager's Startup apps: the value stays, but it won't start.
      return !!s.openAtLogin && s.executableWillLaunchAtLogin !== false;
    },
    set(on) {
      if (!real) state.write({ signInStart: on === true });
      else app.setLoginItemSettings({ ...options, openAtLogin: on === true, enabled: on === true });
      return this.get();
    },
  };
}

module.exports = { createSignIn, NAME, ARGS };
