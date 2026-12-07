
'use strict';

// Password attempts on the host, per account. The service asks begin(key) before it runs scrypt:
// a key that is in backoff, or already has a check running, is refused without hashing.
// After `free` failures in a row, each further failure doubles the wait, up to `max`.
// A key with no failure for `forget` ms starts over; a correct password clears it.
function createAttemptThrottle({ free = 5, base = 1000, max = 5 * 60 * 1000, forget = 15 * 60 * 1000, now = Date.now } = {}) {
  const keys = new Map(); // key -> { failures, until, last }
  const busy = new Set();
  const entry = key => {
    const e = keys.get(key);
    if (e && now() - e.last >= forget && now() >= e.until) { keys.delete(key); return undefined; }
    return e;
  };
  return {
    // Milliseconds left before `key` may try again; 0 when it may.
    wait: key => Math.max(0, (entry(key)?.until ?? 0) - now()),
    begin(key) {
      if (busy.has(key) || this.wait(key) > 0) return false;
      busy.add(key);
      return true;
    },
    end(key, ok) {
      busy.delete(key);
      if (ok) { keys.delete(key); return; }
      const e = entry(key) || { failures: 0, until: 0 };
      e.failures++;
      e.last = now();
      if (e.failures >= free) e.until = e.last + Math.min(max, base * 2 ** Math.min(30, e.failures - free));
      keys.set(key, e);
    },
    get size() { return keys.size; },
  };
}

module.exports = { createAttemptThrottle };
