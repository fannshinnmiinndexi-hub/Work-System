'use strict';

// What another device draws a terminal from when it first shows it (Work Remote's PC in control,
// Work Chat Android): the output this PC kept of it (terminals.cjs remoteHistory, [[id, output, cut]]),
// whole unless cut. A cut one had lost its start: a Claude Code drawing in place (2.1.341) had drawn
// its box's rules long before its last 64 KB, so the other side found no box, sent nothing and had
// nothing to scroll back to (her report, 2026-12-10). That one comes from the screen as this PC's page
// shows it (screens(ids): terminal.js screens, { [id]: [text, cols, rows] }), at the size it was drawn
// at (drawn); failing that, from its output.
async function shownHistory(entries, ids, screens) {
  const list = (Array.isArray(entries) ? entries : []).filter(([id]) => ids.includes(id));
  const cut = list.filter((e) => e[2]).map(([id]) => id);
  const shown = cut.length ? await Promise.resolve().then(() => screens(cut)).catch(() => null) : null;
  const output = new Map(), drawn = new Map();
  for (const [id, text] of list) {
    const s = shown?.[id];
    if (Array.isArray(s) && typeof s[0] === 'string' && [s[1], s[2]].every((n) => Number.isInteger(n) && n > 1)) {
      output.set(id, s[0]);
      drawn.set(id, [s[1], s[2]]);
    } else output.set(id, typeof text === 'string' ? text : '');
  }
  return { output, drawn };
}

module.exports = { shownHistory };
