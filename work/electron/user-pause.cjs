'use strict';
// Her own hand on what an agent is using (the mouse and keyboard, or a page in the browser panel) only
// pauses the agent (her ask, 2026-12-20: "It just pauses, then pick it up after 15 seconds"): its next
// action waits until she has been away from it for 15 seconds, then it goes on. No Electron here.
const PAUSE_MS = 15000;
// How long one tool call may wait for that. Claude Code lets a call run on; Codex ends one at 60 s by default.
const HOLD_MS = { 'claude.exe': 10 * 60 * 1000 }, HOLD_OTHERS = 45000;
const holdFor = agent => HOLD_MS[String(agent || '').toLowerCase()] || HOLD_OTHERS;

const pausedAt = (at, now = Date.now()) => !!at && now - at < PAUSE_MS;

// Waits until `at()`, the time of her last input there, is 15 s ago. True: free. False: she's still
// there after `limit` ms. `check` runs at every look and throws when there is nothing to wait for any more.
async function untilAway(at, { limit = HOLD_OTHERS, check = () => {}, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const end = now() + limit;
  for (;;) {
    check();
    if (!pausedAt(at(), now())) return true;
    if (now() >= end) return false;
    await sleep(Math.max(20, Math.min(250, end - now(), at() + PAUSE_MS - now())));
  }
}

module.exports = { PAUSE_MS, holdFor, pausedAt, untilAway };
