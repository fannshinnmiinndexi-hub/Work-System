// Chromium starts autoscroll on middle press in a scrollable tab strip. Prevent it
// and close only if the release is on the same tab, without also running its click.
export function middleClose(tab, close) {
  let pressed = false;
  tab.addEventListener('mousedown', e => {
    if (e.button === 1) { e.preventDefault(); pressed = true; }
  }, true);
  tab.addEventListener('mouseleave', () => { pressed = false; });
  tab.addEventListener('mouseup', e => {
    if (e.button !== 1 || !pressed) return;
    pressed = false;
    e.preventDefault();
    close();
  }, true);
  tab.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
}
