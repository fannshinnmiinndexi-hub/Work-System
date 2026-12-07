// Before the page draws: the shared light/dark choice from the address, as in Work's index.html
// (a file, since Dreaming's page allows no inline script).
{
  const q = new URLSearchParams(location.search);
  const bg = /^#[0-9a-f]{6}$/i.test(q.get('bg') || '') ? q.get('bg') : null;
  if (q.get('theme') === 'dark') {
    document.documentElement.classList.add('boot-dark', 'dark');
    document.documentElement.style.background = bg || '#1e1e1e';
    document.addEventListener('DOMContentLoaded', () => document.body.classList.add('dark'));
  } else if (bg) document.documentElement.style.background = bg;
}
