'use strict';
const { isWebUrl } = require('./navigation.cjs');
const { recentlyActivated } = require('./download-policy.cjs');

// This is for web-to-app handoffs, not a general way for a page to invoke
// arbitrary Windows handlers (settings, local files, installers, etc.).
const SCHEMES = new Set([
  'claude', 'claude-code', 'codex', 'chatgpt', 'com.openai.chat', 'vscode',
  'vscode-insiders', 'cursor', 'x-github-desktop-auth', 'github-desktop',
  'slack', 'msteams', 'zoommtg', 'notion',
]);
const DEFAULT_APPS = 'ms-settings:defaultapps?registeredAppUser=MiniBrowser';

function externalScheme(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f"\\]|%(?:0[0-9a-f]|1[0-9a-f]|22|5c|7f)/i.test(value)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
  if (!SCHEMES.has(scheme)) return null;
  try {
    const url = new URL(value);
    return (url.hostname || url.pathname.startsWith('/')) && !url.username && !url.password ? scheme : null;
  } catch { return null; }
}

function trustedSource(value) {
  if (!isWebUrl(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function externalApps({ app, dialog, shell }) {
  const pending = new WeakSet(), lastPrompt = new WeakMap();
  return async function request(tab, content, url, { requestingUrl, isMainFrame, needsGesture = false } = {}) {
    const scheme = externalScheme(url);
    if (!scheme || !isMainFrame || content.isDestroyed() || (needsGesture && !recentlyActivated(tab))) return;
    const source = content.getURL();
    if (!trustedSource(source)) return;
    const origin = new URL(source).origin;
    if (requestingUrl && (!trustedSource(requestingUrl) || new URL(requestingUrl).origin !== origin)) return;
    const owner = tab.owner;
    const parent = content === tab.content ? owner.window : content.miniBrowserPopup;
    const live = () => !tab.workDock && owner === tab.owner && !owner.closed && owner.active === tab &&
      !content.isDestroyed() && content.getURL() === source && parent && !parent.isDestroyed() &&
      parent.isVisible() && !parent.isMinimized();
    if (!live() || !parent.isFocused() || pending.has(parent) || Date.now() - (lastPrompt.get(parent) ?? 0) < 2500) return;
    const name = app.getApplicationNameForProtocol(scheme + ':');
    if (!name) return;
    pending.add(parent);
    lastPrompt.set(parent, Date.now());
    // Invalidate an approval if the document is replaced while the prompt is open.
    let navigated = false;
    const onNavigate = event => { if (event.isMainFrame && !event.isSameDocument && event.url !== url) navigated = true; };
    content.on('did-start-navigation', onNavigate);
    try {
      const { response } = await dialog.showMessageBox(parent, {
        type: 'question', title: 'Open desktop app?', message: 'Open ' + name + '?',
        detail: origin + ' wants to open this app (' + scheme + '). Continue only if you started this action.',
        buttons: ['Cancel', 'Open app'], cancelId: 0, defaultId: 0, noLink: true,
      });
      if (response === 1 && !navigated && live() && app.getApplicationNameForProtocol(scheme + ':') === name) {
        try { await shell.openExternal(url); }
        catch { if (live()) dialog.showErrorBox('Could not open app', 'Windows could not open the requested desktop app.'); }
      }
    } finally {
      content.removeListener('did-start-navigation', onNavigate);
      pending.delete(parent);
    }
  };
}

module.exports = { DEFAULT_APPS, externalApps, externalScheme };
