'use strict';
// Files: the files panel's reading, writing, moving and searching, its menus, folder watching,
// and opening files in other apps. Answered only for a Work window's own page (handleWork).
const { ipcMain, dialog, shell, Menu, clipboard } = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile } = require('node:child_process');
const { isUploadTemp } = require('./remote-upload.cjs');

const isWin = process.platform === 'win32';

function startFiles({ handleWork, isAppWindow, senderWindow, sameDir, scripts, canOperate = () => true, canWatch = () => true, monitor, recordOf }) {
  async function pickWorkspaceFolder(parent) {
    const r = await dialog.showOpenDialog(parent, { properties: ['openDirectory', 'createDirectory'], title: 'Open workspace folder' });
    if (r.canceled || !r.filePaths[0]) return null;
    return r.filePaths[0];
  }
  handleWork('fs:pick-folder', e => pickWorkspaceFolder(senderWindow(e)));

  const IGNORE = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'dist-renderer', 'release', '__pycache__', '.venv', '.next', '.cache']);

  handleWork('fs:readdir', async (_e, dir) => {
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    return ents
      .filter((d) => d.name !== '.DS_Store' && !isUploadTemp(d.name))
      .map((d) => ({ name: d.name, path: path.join(dir, d.name), dir: d.isDirectory() }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.dir ? -1 : 1));
  });

  async function walk(root, out, limit, rel = '') {
    if (out.length >= limit) return;
    let ents;
    try { ents = await fsp.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const d of ents) {
      if (out.length >= limit) return;
      if (IGNORE.has(d.name) || isUploadTemp(d.name)) continue;
      const r = rel ? path.join(rel, d.name) : d.name;
      if (d.isDirectory()) await walk(root, out, limit, r);
      else out.push(r);
    }
  }

  handleWork('fs:list-all', async (_e, root) => { const out = []; await walk(root, out, 20000); return out; });

  handleWork('fs:search', async (_e, root, query) => {
    const files = []; await walk(root, files, 20000);
    const q = query.toLowerCase();
    const results = [];
    for (const rel of files) {
      if (results.length >= 300) break;
      const full = path.join(root, rel);
      try {
        const st = await fsp.stat(full);
        if (st.size > 2 * 1024 * 1024) continue;
        const buf = await fsp.readFile(full);
        if (buf.includes(0)) continue; // binary
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length && results.length < 300; i++) {
          if (lines[i].toLowerCase().includes(q)) results.push({ rel, path: full, line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
      } catch {}
    }
    return results;
  });

  const revision = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  async function readText(file) {
    const st = await fsp.stat(file);
    if (st.size > 20 * 1024 * 1024) throw new Error('File too large (>20MB)');
    const buf = await fsp.readFile(file);
    const binary = buf.subarray(0, 8000).includes(0);
    return { content: binary ? '' : buf.toString('utf8'), binary, size: st.size, revision: revision(buf) };
  }
  handleWork('fs:read', (_e, file) => readText(file));
  // For each path: 'file', 'dir' or null if it does not exist.
  handleWork('fs:kinds', async (_e, paths) => Promise.all((Array.isArray(paths) ? paths : []).slice(0, 500).map(async (p) => {
    try { return (await fsp.stat(p)).isDirectory() ? 'dir' : 'file'; } catch { return null; }
  })));
  // Check at save time: a watcher notification may be late, or the path may have been removed.
  const writing = new Map();
  async function diskVersion(file) {
    try { return await readText(file); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { revision: null, content: '', missing: true };
    }
  }
  async function checkedWrite(file, content, expected) {
    const original = await diskVersion(file);
    if (original.revision !== expected) return { conflict: original };
    const target = original.missing ? file : await fsp.realpath(file);
    const temporary = path.join(path.dirname(target), '.work-save-' + require('node:crypto').randomUUID());
    const output = await fsp.open(temporary, 'wx', original.missing ? 0o666 : (await fsp.stat(target)).mode);
    try {
      try { await output.writeFile(content, 'utf8'); await output.sync(); }
      finally { await output.close(); }
      const current = await diskVersion(file);
      if (current.revision !== expected || (!current.missing && await fsp.realpath(file) !== target)) return { conflict: current };
      if (current.missing) {
        try { await fsp.copyFile(temporary, target, fs.constants.COPYFILE_EXCL); }
        catch (error) { if (error.code === 'EEXIST') return { conflict: await diskVersion(file) }; throw error; }
      } else await fsp.rename(temporary, target);
      return { revision: revision(content) };
    } finally { await fsp.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  handleWork('fs:write', async (_e, file, content, expected) => {
    // Serialize saves to the same path from different Work windows.
    const key = (await fsp.realpath(file).catch(() => path.resolve(file))).toLowerCase();
    const job = (writing.get(key) || Promise.resolve()).catch(() => {}).then(() => checkedWrite(file, content, expected));
    writing.set(key, job);
    try { return await job; } finally { if (writing.get(key) === job) writing.delete(key); }
  });
  handleWork('fs:save-copy', async (event, original, content) => {
    const p = path.parse(original);
    const choice = await dialog.showSaveDialog(senderWindow(event), { title: 'Save draft as a new file',
      defaultPath: path.join(p.dir, p.name + ' - Copy' + p.ext) });
    if (choice.canceled || !choice.filePath) return null;
    await fsp.writeFile(choice.filePath, content, { encoding: 'utf8', flag: 'wx' });
    return choice.filePath;
  });
  handleWork('fs:create', async (_e, file, isDir) => {
    if (isDir) await fsp.mkdir(file, { recursive: true });
    else { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, '', { flag: 'wx' }); }
    return true;
  });
  handleWork('fs:rename', async (_e, from, name) => {
    if (typeof from !== 'string' || typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) throw new Error('Not a valid name');
    const to = path.join(path.dirname(from), name);
    // A change of case only is the same entry on Windows; anything else must not overwrite.
    if (to.toLowerCase() !== from.toLowerCase() && fs.existsSync(to)) throw new Error(`${name} already exists`);
    if (to !== from) await fsp.rename(from, to);
    return to;
  });

  // Deleting moves to the Recycle Bin, so it can be undone there.
  handleWork('fs:trash', async (_e, file) => { if (typeof file === 'string') await shell.trashItem(file); });

  // Undo of Delete: puts entries back from the Recycle Bin; returns the paths that came back.
  handleWork('fs:restore', (_e, paths) => new Promise((resolve) => {
    if (!isWin || !Array.isArray(paths) || !paths.length) return resolve([]);
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(scripts, 'restore-trash.ps1'), '-Paths', paths.join('|')],
      { windowsHide: true }, () => resolve(paths.filter((p) => fs.existsSync(p))));
  }));

  const inside = (child, parent) => path.resolve(child).toLowerCase().startsWith(path.resolve(parent).toLowerCase() + path.sep);
  // A copy never overwrites: it takes the next free name, like Explorer's "name - Copy".
  function freeCopyName(dir, base) {
    const ext = path.extname(base), stem = ext ? base.slice(0, -ext.length) : base;
    for (let i = 1; ; i++) {
      const to = path.join(dir, `${stem} - Copy${i > 1 ? ` (${i})` : ''}${ext}`);
      if (!fs.existsSync(to)) return to;
    }
  }
  async function moveEntry(from, to) {
    try { await fsp.rename(from, to); }
    catch (e) {
      if (e.code !== 'EXDEV') throw e;
      // Another drive: copy, then remove the original.
      await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false });
      await fsp.rm(from, { recursive: true });
    }
  }
  // Move an entry of the workspace into a folder, or copy one there (paste, duplicate, a drop from Explorer).
  handleWork('fs:place', async (_e, from, dir, copy) => {
    if (typeof from !== 'string' || typeof dir !== 'string') throw new Error('Nothing to move');
    if (sameDir(path.dirname(from), dir) && !copy) return from;
    if (sameDir(from, dir) || inside(dir, from)) throw new Error("A folder can't go inside itself");
    let to = path.join(dir, path.basename(from));
    if (copy) {
      if (fs.existsSync(to)) to = freeCopyName(dir, path.basename(from));
      await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false });
      return to;
    }
    if (fs.existsSync(to)) throw new Error(`${path.basename(from)} already exists there`);
    await moveEntry(from, to);
    return to;
  });
  // Undo of a move or rename: back to the exact old path, never over another entry.
  handleWork('fs:move-to', async (_e, from, to) => {
    if (typeof from !== 'string' || typeof to !== 'string') throw new Error('Nothing to move');
    if (to.toLowerCase() !== from.toLowerCase() && fs.existsSync(to)) throw new Error(`${path.basename(to)} already exists`);
    await moveEntry(from, to);
    return to;
  });

  // One recursive watcher per window, so files an agent changes show up in Work at once.
  const watchers = new Map(); // webContents id -> fs.FSWatcher
  ipcMain.on('fs:watch', (event, root) => {
    if (!isAppWindow(event) || typeof root !== 'string' || !canWatch(event, root)) return;
    const wc = event.sender, id = wc.id;
    if (!watchers.has(id)) wc.once('destroyed', () => { watchers.get(id)?.close(); watchers.delete(id); });
    watchers.get(id)?.close();
    let watcher = null;
    try {
      watcher = fs.watch(root, { recursive: true }, (type, name) => {
        if (!name || (path.basename(String(name)).startsWith('.work-save-') || isUploadTemp(path.basename(String(name)))) || String(name).split(/[\\/]/).some((part) => IGNORE.has(part)) || wc.isDestroyed()) return;
        const file = path.join(root, String(name));
        if (monitor) monitor(recordOf(wc), 'fs:changed', type, file);
        else wc.send('fs:changed', type, file);
      });
      watcher.on('error', () => {});
    } catch {}
    watchers.set(id, watcher);
  });
  handleWork('shell:open-external', (_e, url) => { if (/^https?:\/\//i.test(url)) return shell.openExternal(url); });
  handleWork('fs:reveal', (_e, p) => shell.showItemInFolder(p));
  // Dictation: presses Win+H, which opens Windows voice typing; it types into the focused field (the terminal).
  const WIN_H = "Add-Type -Namespace W -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte v, byte s, int f, int e);';"
    + ' [W.K]::keybd_event(0x5B,0,0,0); [W.K]::keybd_event(0x48,0,0,0); [W.K]::keybd_event(0x48,0,2,0); [W.K]::keybd_event(0x5B,0,2,0)';
  handleWork('dictation:start', () => new Promise((resolve) => {
    if (!isWin) return resolve(false);
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_H], { windowsHide: true }, (err) => resolve(!err));
  }));
  // info: { count: selected entries, canPaste, undo: label of the last undoable action or '' }
  ipcMain.on('fs:context-menu', (event, file, root, info = {}) => {
    if (!isAppWindow(event) || !canOperate(event) || typeof file !== 'string' || typeof root !== 'string') return;
    const guard = run => () => { if (canOperate(event)) run(); };
    const action = name => guard(() => event.sender.send('fs:tree-action', name, file));
    const isRoot = sameDir(file, root);
    const many = info.count > 1 ? ` ${info.count} items` : '';
    Menu.buildFromTemplate([
      { label: 'Open with default app', visible: !isRoot && !many, click: guard(() => shell.openPath(file)) },
      { type: 'separator', visible: !isRoot && !many },
      { label: 'New file…', click: action('new-file') },
      { label: 'New folder…', click: action('new-folder') },
      { type: 'separator' },
      { label: `Cut${many}`, accelerator: 'Ctrl+X', visible: !isRoot, click: action('cut') },
      { label: `Copy${many}`, accelerator: 'Ctrl+C', visible: !isRoot, click: action('copy') },
      { label: 'Paste', accelerator: 'Ctrl+V', enabled: !!info.canPaste, click: action('paste') },
      { label: `Duplicate${many}`, visible: !isRoot, click: action('duplicate') },
      { type: 'separator' },
      { label: 'Rename…', accelerator: 'F2', visible: !isRoot && !many, click: action('rename') },
      { label: `Delete${many}`, accelerator: 'Delete', visible: !isRoot, click: action('delete') },
      { label: info.undo ? `Undo ${info.undo}` : 'Undo', accelerator: 'Ctrl+Z', enabled: !!info.undo, click: action('undo') },
      { type: 'separator' },
      { label: 'Copy path', submenu: [
        { label: 'Absolute path', click: guard(() => clipboard.writeText(file)) },
        { label: 'Relative path', click: guard(() => clipboard.writeText(path.relative(root, file) || '.')) },
        { label: 'Filename', click: guard(() => clipboard.writeText(path.basename(file))) },
      ] },
      { label: 'Show in Explorer', click: guard(() => shell.showItemInFolder(file)) },
    ]).popup({ window: senderWindow(event) });
  });
  ipcMain.on('fs:tab-menu', (event, file, root, hasText, kept, tabCount, hasRight) => {
    if (!isAppWindow(event) || !canOperate(event) || typeof file !== 'string' || typeof root !== 'string') return;
    const guard = run => () => { if (canOperate(event)) run(); };
    const action = name => guard(() => event.sender.send('fs:tab-action', name, file));
    Menu.buildFromTemplate([
      { label: 'Copy', submenu: [
        { label: 'Absolute path', click: guard(() => clipboard.writeText(file)) },
        { label: 'Relative path', click: guard(() => clipboard.writeText(path.relative(root, file) || '.')) },
        { label: 'Filename', click: guard(() => clipboard.writeText(path.basename(file))) },
      ] },
      { label: 'Show in Explorer', click: guard(() => shell.showItemInFolder(file)) },
      { type: 'separator' },
      { label: 'Find in file', enabled: !!hasText, click: action('find') },
      { label: 'Copy file contents', enabled: !!hasText, click: action('copy-content') },
      { label: 'Reload file', enabled: !!hasText, click: action('reload') },
      { type: 'separator' },
      { label: 'Keep open', visible: !kept, click: action('keep') },
      { label: 'Let the next file replace it', visible: !!kept, click: action('release') },
      { label: 'Close file', click: action('close') },
      { label: 'Close other files', visible: tabCount > 1, click: action('close-others') },
      { label: 'Close files to the right', visible: tabCount > 1, enabled: !!hasRight, click: action('close-right') },
      { label: 'Close all files', visible: tabCount > 1, click: action('close-all') },
    ]).popup({ window: senderWindow(event) });
  });
  handleWork('fs:open-external', (_e, p) => shell.openPath(p));

  return { pickWorkspaceFolder };
}

module.exports = { startFiles };
