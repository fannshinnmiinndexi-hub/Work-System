'use strict';
// The task list folded to a round icon (tasks.cjs collapse): a click opens the window again, a drag
// moves the icon. The count is what is due today; red when something is overdue.
const bubble = document.getElementById('bubble'), count = document.getElementById('count');

function applyColours(c) {
  for (const [k, v] of Object.entries(c.vars || {})) document.documentElement.style.setProperty(k, v);
}
function show(board) {
  if (!board || board.error) { count.hidden = true; return; }
  const open = board.items.filter((i) => i.state === 'open');
  const today = open.filter((i) => (i.repeat === 'weekdays' ? i.flags.today && !i.flags.ticked : i.repeat !== 'interval' && i.when && (i.flags.today || i.flags.late))).length;
  const overdue = open.filter((i) => i.flags.overdue).length;
  const waiting = board.missed_runs.length + board.suggestions.length;
  const n = today + overdue + waiting;
  count.hidden = !n;
  count.textContent = n > 99 ? '99+' : String(n);
  count.classList.toggle('late', overdue > 0);
  bubble.title = `Tasks: ${today} today${overdue ? `, ${overdue} overdue` : ''}${waiting ? `, ${waiting} waiting for you` : ''}. Click to open, drag to move.`;
}

// A press that moves less than a few pixels is a click; more, and the icon follows the pointer.
let press = null;
bubble.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  press = { x: e.screenX, y: e.screenY, moved: false };
  bubble.setPointerCapture(e.pointerId);
});
bubble.addEventListener('pointermove', (e) => {
  if (!press) return;
  const dx = e.screenX - press.x, dy = e.screenY - press.y;
  if (!press.moved && Math.hypot(dx, dy) < 4) return;
  press.moved = true;
  press.x = e.screenX; press.y = e.screenY;
  window.tasks.window({ move: [dx, dy] });
});
bubble.addEventListener('pointerup', () => {
  const p = press;
  press = null;
  if (p && !p.moved) window.tasks.window('expand');
  else if (p) window.tasks.window('moved');
});
bubble.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); window.tasks.window('expand'); } });

window.tasks.onBoard(show);
window.tasks.onColours(applyColours);
window.tasks.colours().then(applyColours);
window.tasks.board().then(show);
