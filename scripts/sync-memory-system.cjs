'use strict';
// Restore only the pinned vendor assets. Source updates are reviewed as normal Git changes.
const path = require('node:path');
const { copyPayload } = require('./memory-payload.cjs');
if (!process.argv[2]) throw new Error('Usage: node scripts/sync-memory-system.cjs <memory system folder>');
copyPayload(process.argv[2], path.resolve(__dirname, '../memory-system'), true);
console.log('Verified and copied vendor assets. Repository source was not changed.');
