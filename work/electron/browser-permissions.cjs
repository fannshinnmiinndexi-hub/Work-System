'use strict';

const { dialog } = require('electron');
const { PermissionManager, LABELS } = require('../../src/permissions.cjs');

// remoteAsk(record, question): the PC in control's answer while another PC controls the window
// (remote-browser.cjs), or null when no one does.
function createBrowserPermissions(windows, { remoteAsk = () => null, controlled = () => false } = {}) {
  const profileId = 'work';
  const controllers = new WeakMap();
  const access = new PermissionManager({
    testing: true,
    profiles: { bookmarkDirectory: () => '' },
    ownerOf(content) {
      for (const record of windows.values()) if (record.browserPages.has(content?.id)) return controller(record);
      return null;
    },
    publishAll() {},
  });

  function controller(record) {
    if (controllers.has(record)) return controllers.get(record);
    const owner = {
      profileId,
      tabs: {
        get active() {
          const page = record.browserPages.get(record.activeBrowserId);
          return page?.visible ? page : undefined;
        },
      },
      // A controlled host's window may be minimized: the PC in control answers.
      busy: () => record.win.isDestroyed() || (!controlled(record) && (!record.win.isVisible() || record.win.isMinimized())),
      allowsFullscreen: content => !owner.busy() && owner.tabs.active?.content === content,
      showAccess: () => void prompt(record, owner),
    };
    controllers.set(record, owner);
    return owner;
  }

  async function prompt(record, owner) {
    const { win } = record;
    if (owner.prompting) return;
    owner.prompting = true;
    try {
      for (const request of access.pending.values()) {
        if (request.controller !== owner) continue;
        const screen = request.kind === 'screen';
        const choices = screen ? request.sources.map(source => source.name) : ['Allow for this session', 'Block'];
        const message = screen ? 'Choose a screen or window to share' : request.keys.map(key => LABELS[key]).join(' and ');
        const detail = request.topOrigin === request.origin ? request.origin : request.origin + ' on ' + request.topOrigin;
        // Asked on the PC in control while it controls this window; Claude's own input never asks.
        const remote = request.valid() && !request.content.workAgentInput
          ? remoteAsk(record, { kind: 'permission', title: 'Site permissions on the host', message, detail, buttons: ['Cancel', ...choices] }) : null;
        if (remote) {
          const response = Number(await remote) || 0;
          if (!request.valid()) continue;
          if (screen) access.finish(request, response > 0 && response <= choices.length ? 'share' : 'dismiss', request.sources[response - 1]?.id);
          else access.finish(request, ['dismiss', 'allow', 'block'][response] || 'dismiss');
          continue;
        }
        if (!request.valid() || !win.isFocused() || request.content.workAgentInput) {
          access.finish(request, 'dismiss');
          continue;
        }
        const abort = new AbortController();
        const cleanup = request.cleanup;
        request.cleanup = () => { cleanup(); abort.abort(); };
        let response = 0;
        try {
          ({ response } = await dialog.showMessageBox(win, {
            title: 'Site permissions', message, detail,
            buttons: ['Cancel', ...choices], defaultId: 0, cancelId: 0, noLink: true, signal: abort.signal,
          }));
        } catch { /* The requesting tab or window may have closed. */ }
        if (screen) access.finish(request, response > 0 ? 'share' : 'dismiss', request.sources[response - 1]?.id);
        else access.finish(request, ['dismiss', 'allow', 'block'][response]);
      }
    } finally { owner.prompting = false; }
  }

  return {
    bind(session) {
      session.setPermissionCheckHandler((...args) => access.check(profileId, ...args));
      session.setPermissionRequestHandler((...args) => access.request(profileId, ...args));
      session.setDisplayMediaRequestHandler((request, callback) => access.share(profileId, request, result => callback(result || {})));
    },
    cancel(record) { if (controllers.has(record)) access.cancelWindow(controllers.get(record)); },
    clear() { access.removeProfile(profileId); },
  };
}

module.exports = { createBrowserPermissions };
