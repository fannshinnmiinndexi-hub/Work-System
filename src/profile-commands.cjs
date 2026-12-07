'use strict';
// The profile panel's actions: switch, create, rename, picture, reorder and delete.
// `busy.profiles` is set while one runs, so windows and tab moves wait for it.

function profileCommands({ windows, profiles, busy, createWindow, bringToFront, publishAll, stores, browsingSessionFor, access }) {
  return async function profileCommand(source, command, id, name) {
    if (source.busy()) throw new Error('Please wait for the current change to finish.');
    busy.profiles = true;
    try {
      if (command === 'switch') {
        profiles.get(id);
        const target = [...windows.values()].find((item) => item.profileId === id) || await createWindow(id, source);
        await target.ready;
        source.panel(false);
        bringToFront(target);
      } else if (command === 'create') {
        const target = await createWindow(profiles.create(name).id, source);
        await target.ready;
        source.panel(false);
        bringToFront(target);
      } else if (command === 'rename') profiles.rename(id, name);
      else if (command === 'picture') profiles.picture(id, name);
      else if (command === 'reorder') profiles.reorder(id);
      else if (command === 'delete') {
        profiles.get(id);
        try { stores.data.get(id)?.flush(); } catch (error) { throw new Error(`Could not save history before deleting the profile: ${error.message}`); }
        if (profiles.list().length === 1) throw new Error('Keep at least one profile.');
        const replacement = profiles.list().find((item) => item.id !== id).id;
        if (![...windows.values()].some((item) => item.profileId !== id)) {
          await (await createWindow(replacement, source)).ready;
        }
        const closing = [...windows.values()].filter((item) => item.profileId === id);
        await Promise.all(closing.map((item) => item.close()));
        if (profiles.active().id === id) profiles.select(replacement);
        const removed = browsingSessionFor(id);
        await removed.closeAllConnections();
        await removed.clearData();
        await removed.clearAuthCache();
        removed.clearHostResolverCache();
        removed.flushStorageData();
        await removed.cookies.flushStore();
        profiles.remove(id);
        if (stores.bookmarks.has(id)) stores.bookmarks.get(id).removed = true;
        profiles.deleteBookmarks(id);
        stores.bookmarks.delete(id);
        access.removeProfile(id);
        stores.data.delete(id); stores.passwords.delete(id); stores.forms?.delete(id);
      } else throw new Error('Unknown profile action.');
      return { ok: true };
    } finally { busy.profiles = false; publishAll(); }
  };
}

module.exports = { profileCommands };
