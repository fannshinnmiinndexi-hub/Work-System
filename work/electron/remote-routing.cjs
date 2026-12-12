
'use strict';

// A launcher selects a specific live window; account existence never enables sharing.
// No route is stored on disk. Reopening Work or changing folders always needs a new share: from the folder's
// window, or, for an account she turned on in Settings › Remote, by Work itself when it starts at sign-in
// (remote-workspace.cjs shareAtSignIn).
function createRemoteRoutes(sameDir) {
  const shares = new Map();
  return {
    enable(record) { record.remoteEnabled = true; },
    get: accountId => shares.get(accountId),
    owns(record, folder) {
      return !!(record.remoteEnabled && !record.closing && sameDir(record.workspace, folder));
    },
    share(record, account, end) {
      if (!this.owns(record, account.folder)) throw new Error('Open that folder with work-remote to share it.');
      if (shares.has(account.id) && shares.get(account.id).record !== record) throw new Error('That folder is already shared in another window.');
      const share = { record, accountId: account.id, folder: account.folder, end };
      shares.set(account.id, share);
      return share;
    },
    stop(accountId, reason) {
      const share = shares.get(accountId);
      if (!share) return;
      shares.delete(accountId);
      share.end(reason);
    },
    stopWindow(record, reason) {
      for (const share of shares.values()) if (share.record === record) this.stop(share.accountId, reason);
    },
    setWorkspace(record, workspace) {
      if (!sameDir(record.workspace, workspace)) this.stopWindow(record, 'not-shared');
      record.workspace = workspace;
    },
  };
}
module.exports = { createRemoteRoutes };
