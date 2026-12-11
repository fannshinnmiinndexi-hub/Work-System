'use strict';
// The preview's task list: a throwaway .dreaming in %TEMP%\work-preview-tasks (outside E:\MDFX03, so
// runs there never become sessions in her memory), holding only the task list's code, fresh from
// source at every launch, and a scratch folder for runs. Never her own list. preview.cjs points Work at
// it (WORK_TASKS_DREAMING); the preview console starts it over with sample items (fresh).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensurePython } = require('./python-bundle.cjs');

const root = path.resolve(__dirname, '..');
const base = path.join(os.tmpdir(), 'work-preview-tasks');
const dreaming = path.join(base, '.dreaming');
const scratch = path.join(base, 'scratch');

function code() {
  fs.rmSync(path.join(dreaming, 'taskman'), { recursive: true, force: true });
  fs.cpSync(path.join(root, 'task-manager', 'taskman'), path.join(dreaming, 'taskman'), { recursive: true, filter: (p) => !p.includes('__pycache__') });
  fs.mkdirSync(path.join(dreaming, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(root, 'task-manager', 'bin', 'tasktool.py'), path.join(dreaming, 'bin', 'tasktool.py'));
  fs.copyFileSync(path.join(root, 'memory-system', 'bin', 'mem.py'), path.join(dreaming, 'bin', 'mem.py'));
}

const pad = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Sample items, timed from now: her pop-ups in 2 minutes, a run in 4, one reminder missed while
// Work was closed, a run that missed its time, an agent's overdue check-by and its suggestion.
function seed(python, workData) {
  const now = new Date(), at = (min) => local(new Date(now.getTime() + min * 60000));
  // A sound file to hear: Windows' own alarm, else Work's chime.
  const alarm = path.join(process.env.SystemRoot || 'C:\\Windows', 'Media', 'Alarm01.wav');
  fs.rmSync(path.join(dreaming, 'tasks'), { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(path.join(scratch, 'notes.txt'), 'A scratch folder for the task list preview.\n');
  const items = [
    { what: 'Stand up and drink some water', when: at(2), sound: fs.existsSync(alarm) ? alarm : true },
    { what: 'Water the plants', when: at(-5) },
    { what: 'Stretch your shoulders', when: at(3), sound: true },
    { what: 'Look away from the screen', repeat: 'interval', every: 20, between: ['09:00', '23:30'] },
    { what: 'One internship application', repeat: 'weekdays', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], when: '21:00', group: 'Evening', block: '20261210-4241.11' },
    { what: 'Morning stretch', repeat: 'weekdays', days: ['mon', 'tue', 'wed', 'thu', 'fri'], when: '08:30', group: 'Morning' },
    { what: 'Reply to the club about Saturday' },
    { what: 'Say hello', owner: 'claude', when: at(4), folder: scratch, permissions: 'ask', message: 'Reply with one short line: hello from the task list.' },
    { what: 'Look at the scratch folder', owner: 'claude', when: at(-40), folder: scratch, permissions: 'ask', message: 'Name the files in this folder, in one line.' },
    { what: 'Tidy the notes', owner: 'codex', when: at(10), folder: scratch, message: 'Not started: Work starts Claude Code only.' },
  ];
  const input = items.map((item, id) => JSON.stringify({ id, call: 'add', args: { item } })).join('\n') + '\n';
  const piped = spawnSync(python, ['-X', 'utf8', path.join(dreaming, 'bin', 'tasktool.py'), '--pipe', '--dreaming', dreaming], { input, encoding: 'utf8' });
  for (const line of piped.stdout.trim().split('\n')) { const r = JSON.parse(line); if (r.error) throw new Error(`Seeding ${items[r.id].what}: ${r.error}`); }
  // An agent's, as Claude Code would add them: a check-by passed (its guess), and a suggestion.
  const mem = (...args) => {
    const r = spawnSync(python, ['-X', 'utf8', path.join(dreaming, 'bin', 'mem.py'), 'task', ...args], { encoding: 'utf8', env: { ...process.env, CLAUDECODE: '1' } });
    if (r.status) throw new Error(r.stderr);
  };
  mem('add', 'Hear back about the internship application', '--check-by', at(-60 * 24).slice(0, 10), '--session', '20261211-prev');
  mem('add', 'Ask the career office about spring internships', '--check-by', at(60 * 24 * 3).slice(0, 10), '--suggest', '--why', 'You mentioned it in passing', '--session', '20261211-prev');
  // The missed run was made yesterday, so its time today passed while Work wasn't running.
  const log = path.join(dreaming, 'tasks', 'log.jsonl');
  const yesterday = new Date(now.getTime() - 86400000).toISOString().replace(/\.\d+Z$/, '+00:00');
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').map((l) => (l.includes('"Look at the scratch folder"') ? l.replace(/"at": "[^"]+"/, `"at": "${yesterday}"`) : l)).join('\n'));
  // Work's clock last ran 15 minutes ago: the reminder missed since then shows in one note.
  const file = path.join(workData, 'state.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  saved.tasksClock = local(new Date(now.getTime() - 15 * 60000)) + ':00';
  fs.mkdirSync(workData, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(saved, null, 2));
}

// The env vars Work reads (tasks.cjs findList). fresh: the sample list again, from now.
function previewTasks({ fresh = false, workData } = {}) {
  const python = path.join(ensurePython(), 'python.exe');
  code();
  if (fresh || !fs.existsSync(path.join(dreaming, 'tasks', 'log.jsonl'))) seed(python, workData);
  return { WORK_TASKS_DREAMING: dreaming, WORK_TASKS_PYTHON: python };
}

module.exports = { previewTasks, dreaming, scratch };
