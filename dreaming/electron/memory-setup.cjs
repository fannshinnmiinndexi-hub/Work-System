'use strict';
// Memory setup: Work System's setup brings the memory system (resources/memory-system) and a Python
// to run it (resources/python). This finds the memory folders already set up, by the start hooks and
// rules they left for the agents (each names its folder's bin/mem.py), updates their code, makes a
// new one if asked, and runs each folder's own install.py: first --dry-run, to show what would
// change, then --yes once the user agrees.
//
// A memory folder's code and docs are replaced; files that change are kept in backup/ first, and
// nothing is deleted. The memory itself (store, dreams, profile, milestones, diary, wake-up.md) is never touched.
// Nesting is the memory system's own rule: a session belongs to the nearest .dreaming above it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
// Windows refuses a rename for a moment while something (an antivirus, the indexer) holds a file just
// written: a new memory's folder failed that way once in a test run (3.0). Each rename tries again briefly.
const { renameRetry } = require('../../src/rename-retry.cjs');

// A memory's own: never in a copy of the system, never replaced by setup (the task list, tasks/, too).
const PRIVATE = new Set(['store', 'dreams', 'profile', 'milestones', 'diary', 'wake-up.md', 'backup', 'tasks']);
const HOOK_MEM = /"([^"]+\/bin\/mem\.py)"/g;

// Where setup's parts are: beside the app when installed; overridable for tests and copies.
function parts() {
  const resources = process.resourcesPath || '';
  return {
    system: process.env.DREAMING_SETUP_SYSTEM || path.join(resources, 'memory-system'),
    python: process.env.DREAMING_SETUP_PYTHON || path.join(resources, 'python', 'python.exe'),
  };
}
const available = () => { const p = parts(); return fs.existsSync(path.join(p.system, 'install.py')) && fs.existsSync(p.python); };

const versionOf = folder => {
  try { return /__version__\s*=\s*"([^"]+)"/.exec(fs.readFileSync(path.join(folder, 'memsys', '__init__.py'), 'utf8'))[1]; } catch { return null; }
};
const isMemory = folder => !!folder && fs.existsSync(path.join(folder, 'bin', 'memtool.py')) && fs.existsSync(path.join(folder, 'memsys'));
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (child, parent) => { const r = path.relative(parent, child); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// A folder the user names: a .dreaming folder, or the folder holding one.
function asMemory(folder) {
  if (isMemory(folder)) return path.resolve(folder);
  const nested = path.join(folder, '.dreaming');
  return isMemory(nested) ? path.resolve(nested) : null;
}

// The memory folders set up on this account: every mem.py named by a start hook or rule.
function hookFiles(home = os.homedir()) {
  const codex = process.env.CODEX_HOME || path.join(home, '.codex');
  const grok = process.env.GROK_HOME || path.join(home, '.grok');
  const files = [path.join(home, '.claude', 'settings.json'), path.join(codex, 'hooks.json')];
  try { for (const f of fs.readdirSync(path.join(grok, 'rules'))) if (/^dreaming-.*\.md$/.test(f)) files.push(path.join(grok, 'rules', f)); } catch {}
  return files;
}
// The commands of a settings file's SessionStart hooks, or a Grok rule's text.
function commandsIn(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  if (!file.endsWith('.json')) return [text];
  try {
    const entries = JSON.parse(text.replace(/^﻿/, ''))?.hooks?.SessionStart || [];
    return entries.flatMap(e => (e?.hooks || []).map(h => String(h?.command || '')));
  } catch { return []; }
}
function findMemories(extra = []) {
  const found = [];
  const add = folder => { if (folder && isMemory(folder) && !found.some(f => same(f, folder))) found.push(path.resolve(folder)); };
  for (const file of hookFiles()) {
    for (const command of commandsIn(file)) for (const m of command.matchAll(HOOK_MEM)) add(path.dirname(path.dirname(m[1])));
  }
  for (const f of extra) add(f);
  return found;
}

// What the list shows for each folder: its version, the bundle's, and the nesting.
function describe(folders) {
  const next = versionOf(parts().system);
  return folders.map(folder => {
    const project = path.dirname(folder);
    const nested = folders.filter(o => o !== folder && inside(path.dirname(o), project)).map(o => path.dirname(o));
    const within = folders.filter(o => o !== folder && inside(project, path.dirname(o))).map(o => path.dirname(o));
    return { folder, project, version: versionOf(folder), next, store: fs.existsSync(path.join(folder, 'store', 'log', 'log.jsonl')),
      except: nested, within: within.sort((a, b) => b.length - a.length)[0] || null };
  });
}

function bundleFiles(dir = parts().system) {
  const out = [];
  const walk = rel => {
    const abs = path.join(dir, rel);
    for (const name of fs.readdirSync(abs).sort()) {
      if (name === '__pycache__' || name.endsWith('.pyc')) continue;
      const r = rel ? rel + '/' + name : name;
      if (!rel && PRIVATE.has(name.toLowerCase())) continue;
      fs.statSync(path.join(abs, name)).isDirectory() ? walk(r) : out.push(r);
    }
  };
  walk('');
  return out;
}

const safeCodePath = rel => typeof rel === 'string' && !!rel && !rel.startsWith('/') && !/[\\:]/.test(rel)
  && rel.split('/').every(part => part && part !== '.' && part !== '..') && !PRIVATE.has(rel.split('/')[0].toLowerCase());

function writeCopy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

// Finish a committed backup or undo an incomplete update. A missing staged replacement means
// its rename already happened. Keep the old copy available until all restores have succeeded.
function recoverUpdate(folder, stage) {
  if (!fs.existsSync(stage)) return;
  if (!same(fs.realpathSync(stage), stage)) throw new Error('The memory update staging folder has moved.');
  const committed = path.join(stage, 'committed.json');
  const pending = path.join(stage, 'pending.json');
  const done = fs.existsSync(committed);
  if (done || fs.existsSync(pending)) {
    const { changes, backupName } = JSON.parse(fs.readFileSync(done ? committed : pending, 'utf8'));
    if (!/^code-[\w.-]+$/.test(backupName) || !Array.isArray(changes) || changes.some(entry => !safeCodePath(entry.rel) || typeof entry.existed !== 'boolean')) {
      throw new Error('The memory update journal is invalid.');
    }
    const old = path.join(stage, 'old');
    if (done) {
      if (fs.existsSync(old)) renameRetry(old, path.join(path.dirname(stage), backupName));
    } else {
      for (const { rel, existed } of changes.toReversed()) {
        if (fs.existsSync(path.join(stage, 'new', rel))) continue;
        const target = path.join(folder, rel);
        if (existed) {
          const restore = path.join(stage, 'restore');
          fs.copyFileSync(path.join(old, rel), restore);
          renameRetry(restore, target);
        } else fs.rmSync(target, { force: true });
      }
      // There is nothing left to roll back. Remove the marker before removing its backups.
      fs.unlinkSync(pending);
    }
  }
  fs.rmSync(stage, { recursive: true });
}

// Stage every file and its backup before replacing anything. Keep the journal in the memory's
// backup folder so a restart can recover a stopped update before trying the next one.
function updateCode(folder) {
  const absolute = fs.realpathSync(folder);
  const backupRoot = path.join(absolute, 'backup');
  fs.mkdirSync(backupRoot, { recursive: true });
  if (!same(fs.realpathSync(backupRoot), backupRoot)) throw new Error('The memory backup folder must be inside the memory.');
  const stage = path.join(backupRoot, '.code-update');
  recoverUpdate(absolute, stage);
  const src = parts().system;
  const version = (versionOf(absolute) || 'unknown').replace(/[^\w.-]/g, '_');
  const backupName = `code-${version}-${new Date().toISOString().replace(/[^\d]/g, '')}-${randomUUID().slice(0, 8)}`;
  const changes = [];
  fs.mkdirSync(stage);
  try {
    for (const rel of bundleFiles(src)) {
      if (!safeCodePath(rel)) throw new Error(`Invalid memory code path: ${rel}`);
      const from = path.join(src, rel), to = path.join(absolute, rel);
      const existed = fs.existsSync(to);
      if (existed) {
        if (fs.readFileSync(to).equals(fs.readFileSync(from))) continue;
        writeCopy(to, path.join(stage, 'old', rel));
      }
      writeCopy(from, path.join(stage, 'new', rel));
      changes.push({ rel, existed });
    }
    const pending = path.join(stage, 'pending.json');
    const journal = path.join(stage, 'journal.tmp');
    fs.writeFileSync(journal, JSON.stringify({ changes, backupName }));
    renameRetry(journal, pending);
    for (const { rel } of changes) {
      const target = path.join(absolute, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      renameRetry(path.join(stage, 'new', rel), target);
    }
    renameRetry(pending, path.join(stage, 'committed.json'));
  } catch (error) {
    try { recoverUpdate(absolute, stage); }
    catch (restoreError) { throw new Error(`${error.message}\nCould not recover the previous code: ${restoreError.message}\nRetry the update after freeing the affected files.`); }
    throw error;
  }
  recoverUpdate(absolute, stage);
  return { folder, changed: changes.length, backup: changes.some(entry => entry.existed) ? path.join(backupRoot, backupName) : null };
}

// A new memory: <project>/.dreaming with the bundle's code; its install.py makes the store.
function makeMemory(project) {
  const folder = path.join(project, '.dreaming');
  if (fs.existsSync(folder)) throw new Error(`${folder} is there already: add it instead.`);
  const parent = fs.realpathSync(project);
  const stage = fs.mkdtempSync(path.join(parent, '.dreaming-new-'));
  try {
    updateCode(stage);
    renameRetry(stage, folder);
  } catch (error) {
    if (fs.existsSync(stage) && same(fs.realpathSync(stage), stage)) fs.rmSync(stage, { recursive: true });
    throw error;
  }
  return folder;
}

function runInstall(folder, args) {
  return new Promise(resolve => {
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(parts().python, ['-X', 'utf8', '-W', 'ignore', path.join(folder, 'install.py'), '--work-system', ...args], { cwd: folder, env, windowsHide: true });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', e => resolve({ folder, ok: false, out: out + e.message }));
    child.on('close', code => resolve({ folder, ok: code === 0, out: out.trim() }));
  });
}

module.exports = { parts, available, findMemories, describe, asMemory, updateCode, makeMemory, runInstall, versionOf, bundleFiles };
