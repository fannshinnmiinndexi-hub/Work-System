'use strict';
// Dreaming's app icon: Lucide's brain (ISC), the sign Dreaming had in its sidebar, on the tile of
// Work's and MiniBrowser's icons (white, rounded, a light grey edge, near-black lines of the same
// weight). The brain is curves, so Electron draws it; run with Electron, not Node:
//   node_modules\electron\dist\electron.exe dreaming\build\icon.cjs
// Writes dreaming/build/dreaming.png (256 px) and dreaming.ico (256, 48, 32, 24, 20 and 16 px), and the
// title-bar glyphs dreaming-glyph-light and -dark (below).
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const BRAIN = ['M12 18V5', 'M15 13a4.17 4.17 0 01-3-4 4.17 4.17 0 01-3 4', 'M17.707 6.294A3 3 0 1012 5a3 3 0 10-5.707 1.294',
  'M17.996 5.125a4 4 0 012.526 5.77', 'M18 18a4 4 0 002-7.465', 'M19.967 17.482a4 4 0 11-7.967.517 4 4 0 11-7.967-.517',
  'M6 18a4 4 0 01-2-7.465', 'M6.004 5.125a4 4 0 00-2.526 5.77'];
// Work's tile: 1024 units, corner radius 200, a 16-unit edge (#e2e2e2), ink #1c1c1c with lines 50 units wide.
// The brain's 20-unit span becomes 560, as wide as Work's </>.
const SCALE = 28;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 1024 1024">
  <rect x="8" y="8" width="1008" height="1008" rx="196" fill="#ffffff" stroke="#e2e2e2" stroke-width="16"/>
  <g transform="translate(512 518) scale(${SCALE}) translate(-12 -12)" fill="none" stroke="#1c1c1c" stroke-width="${50 / SCALE}" stroke-linecap="round" stroke-linejoin="round">
    ${BRAIN.map(d => `<path d="${d}"/>`).join('')}
  </g></svg>`;

// For a window with the system's title bar (the memory setup): the brain alone, no tile, on Lucide's
// 24-unit grid with its 2-unit lines, as Work's `</>` and MiniBrowser's window are drawn, in the
// title bar's text colour (Work's --fg, light and dark). Writes dreaming-glyph-light/-dark.png/.ico.
const glyphSvg = ink => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 24 24">
  <g fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${BRAIN.map(d => `<path d="${d}"/>`).join('')}</g></svg>`;
const GLYPHS = { light: '#1f1f1e', dark: '#e9e9e7' };

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const entry = 6 + 16 * i;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(i => i.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true } });
  const out = __dirname;
  const sizes = [256, 48, 32, 24, 20, 16];
  const draw = async (picture, name) => {
    const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${picture}</body></html>`;
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(resolve => setTimeout(resolve, 800));
    win.webContents.invalidate();
    const full = await win.webContents.capturePage();
    if (full.isEmpty()) throw new Error('Nothing was drawn.');
    const images = sizes.map(size => ({ size, data: full.resize({ width: size, height: size, quality: 'best' }).toPNG() }));
    fs.writeFileSync(path.join(out, name + '.png'), images[0].data);
    fs.writeFileSync(path.join(out, name + '.ico'), ico(images));
    console.log('Wrote', path.join(out, name + '.ico'));
  };
  await draw(svg, 'dreaming');
  for (const [name, ink] of Object.entries(GLYPHS)) await draw(glyphSvg(ink), 'dreaming-glyph-' + name);
  app.quit();
});
