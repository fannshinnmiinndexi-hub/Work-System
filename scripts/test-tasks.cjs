'use strict';
// `npm run test:tasks`: the task list's Python tests (task-manager/tests), with the bundled Python
// Work System ships, each on a throwaway folder standing for a .dreaming.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensurePython } = require('./python-bundle.cjs');

const python = path.join(ensurePython(), 'python.exe');
const r = spawnSync(python, ['-X', 'utf8', path.join(__dirname, '..', 'task-manager', 'tests', 'test_tasks.py')], { stdio: 'inherit' });
process.exit(r.status ?? 1);
