'use strict';
// One light/dark choice for Work and MiniBrowser: the sun/moon button in either app sets it, and
// every page in both apps follows. In dark, Chromium darkens pages without their own dark mode,
// and every page is told it prefers dark. Each app picks its own pages (Work: its browser panel;
// MiniBrowser: its tabs and their pop-ups); this sets one page.
function setPageTheme(content, dark) {
  if (!content || content.isDestroyed()) return;
  try { if (!content.debugger.isAttached()) content.debugger.attach('1.3'); } catch { return; }
  content.debugger.sendCommand('Emulation.setAutoDarkModeOverride', dark ? { enabled: true } : {}).catch(() => {});
  content.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] }).catch(() => {});
}

module.exports = { setPageTheme };
