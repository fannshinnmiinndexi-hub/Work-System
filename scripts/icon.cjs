'use strict';

// MiniBrowser's icons, generated in code; no image tooling is needed to build.
// The application icon is black and white, in Work's style: a white rounded tile with a light
// grey edge and a black browser window (outline, title bar and two dots). Writes
// assets/icon.png (256 px) and assets/icon.ico (256, 48, 32, 24 and 16 px).
// The tray icon for a dark taskbar is the same window, larger and bolder, in near-white on no
// tile, as Windows' own tray icons are: assets/tray-dark.ico (256 to 16 px, with 20 for 125 %).
// Work's developer tools window has the `</>` of its title bar: assets/devtools-light.ico and
// devtools-dark.ico, for a light and a dark window frame; its tray (Chat) on a dark theme, the same
// `</>` heavier in near-white: assets/work-tray-dark.ico. MiniBrowser's has its own window, drawn
// alone in the same way (no tile): assets/mini-devtools-light.ico and mini-devtools-dark.ico.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

// Signed distances on a 1024-unit canvas.
const box = (x, y, cx, cy, hw, hh, r) => {
  const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const segment = (x, y, ax, ay, bx, by) => {
  const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - dx * t, py - dy * t);
};
const INK = [28, 28, 28], PAPER = [255, 255, 255], EDGE = [226, 226, 226];
const glyph = (x, y) => Math.min(
  Math.abs(box(x, y, 512, 512, 282, 232, 64)), // window outline
  segment(x, y, 230, 400, 794, 400), // title bar
  Math.hypot(x - 310, y - 340) + 4, Math.hypot(x - 380, y - 340) + 4); // two dots
function sample(x, y) {
  const outer = box(x, y, 512, 512, 504, 504, 200);
  if (outer > 0) return [0, 0, 0, 0];
  if (glyph(x, y) <= 25) return [...INK, 255];
  return [...(outer > -16 ? EDGE : PAPER), 255];
}
// The tray icon: the window drawn 1.55 times larger, its lines 40 units wide each side (25 above).
const TRAY = [245, 245, 245], TRAY_SCALE = 1.55;
function sampleTray(x, y) {
  return glyph(512 + (x - 512) / TRAY_SCALE, 512 + (y - 512) / TRAY_SCALE) <= 40 ? [...TRAY, 255] : [0, 0, 0, 0];
}

// Work's developer tools window: the `</>` of Work's title bar (Lucide's code-xml, on its 24-unit
// grid), in the title bar's text colour, so it suits the window's light or dark frame.
const CODE = [[18, 16, 22, 12], [22, 12, 18, 8], [6, 8, 2, 12], [2, 12, 6, 16], [14.5, 4, 9.5, 20]];
const codeGlyph = ink => (x, y) => {
  const u = x / (1024 / 24), v = y / (1024 / 24);
  return Math.min(...CODE.map(([ax, ay, bx, by]) => segment(u, v, ax, ay, bx, by))) <= 1 ? [...ink, 255] : [0, 0, 0, 0];
};

// Work's tray icon for a dark theme (its Chat window in the tray): the `</>` in the tray's near-white,
// with heavier lines, as MiniBrowser's tray-dark.ico.
const workTray = (x, y) => {
  const u = x / (1024 / 24), v = y / (1024 / 24);
  return Math.min(...CODE.map(([ax, ay, bx, by]) => segment(u, v, ax, ay, bx, by))) <= 1.5 ? [...TRAY, 255] : [0, 0, 0, 0];
};

// Work Remote's tray icon: the radio tower of its screen (Lucide's radio-tower, on its 24-unit grid),
// its curves and arcs cut into short segments. On a light theme on Work's white tile (assets/
// remote-tray-light.ico), on a dark one alone in the tray's near-white, larger (remote-tray-dark.ico).
const bezier = (p0, p1, p2, p3, n = 32) => Array.from({ length: n + 1 }, (_, i) => {
  const t = i / n, u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
});
// An SVG arc (rx = ry = r, no rotation) from a to b, as points.
function arc(a, b, r, large, sweep, n = 32) {
  const x1p = (a[0] - b[0]) / 2, y1p = (a[1] - b[1]) / 2, d2 = x1p * x1p + y1p * y1p;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (r * r - d2) / d2));
  const cxp = coef * y1p, cyp = -coef * x1p;
  const cx = cxp + (a[0] + b[0]) / 2, cy = cyp + (a[1] + b[1]) / 2;
  const t1 = Math.atan2((y1p - cyp) / r, (x1p - cxp) / r);
  let dt = Math.atan2((-y1p - cyp) / r, (-x1p - cxp) / r) - t1;
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(t1 + (dt * i) / n), cy + r * Math.sin(t1 + (dt * i) / n)]);
}
const TOWER = [
  bezier([4.9, 16.1], [1, 12.2], [1, 5.8], [4.9, 1.9]),
  arc([7.8, 4.7], [7.0, 12.2], 6.14, 0, 0),
  bezier([16.2, 4.8], [18.2, 6.8], [18.46, 9.91], [17.0, 12.27]),
  arc([19.1, 1.9], [19.1, 16.0], 9.96, 0, 1),
  [[9.5, 18], [14.5, 18]],
  [[8, 22], [12, 11], [16, 22]],
].flatMap((line) => line.slice(1).map((p, i) => [...line[i], ...p]));
// Distance in grid units from (u, v) to the tower's lines and its circle at (12, 9).
const towerDistance = (u, v) => Math.min(Math.abs(Math.hypot(u - 12, v - 9) - 2), ...TOWER.map(([ax, ay, bx, by]) => segment(u, v, ax, ay, bx, by)));
// unit: canvas units per grid unit, the tower centred on the canvas (its grid's middle is (12, 12)).
const towerAt = (x, y, unit) => towerDistance(12 + (x - 512) / unit, 11.95 + (y - 512) / unit);
function remoteLight(x, y) {
  const outer = box(x, y, 512, 512, 504, 504, 200);
  if (outer > 0) return [0, 0, 0, 0];
  if (towerAt(x, y, 27) <= 0.95) return [...INK, 255];
  return [...(outer > -16 ? EDGE : PAPER), 255];
}
const remoteDark = (x, y) => (towerAt(x, y, 44) <= 1.1 ? [...TRAY, 255] : [0, 0, 0, 0]);

// MiniBrowser's developer tools window: its window glyph alone, as large as the tray's, in the
// title bar's text colour (lines as heavy as the `</>`'s).
const miniGlyph = ink => (x, y) => glyph(512 + (x - 512) / TRAY_SCALE, 512 + (y - 512) / TRAY_SCALE) <= 26 ? [...ink, 255] : [0, 0, 0, 0];

function png(size, draw) {
  const scale = 1024 / size, n = size >= 128 ? 3 : 5;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const c = draw((x + (i + 0.5) / n) * scale, (y + (j + 0.5) / n) * scale);
        for (let k = 0; k < 3; k++) sum[k] += c[k] * c[3];
        sum[3] += c[3];
      }
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      for (let k = 0; k < 3; k++) raw[offset + k] = sum[3] ? Math.round(sum[k] / sum[3]) : 0;
      raw[offset + 3] = Math.round(sum[3] / (n * n));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// An .ico of PNG images, largest first.
function ico(sizes, draw) {
  const images = sizes.map(size => png(size, draw));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const entry = 6 + 16 * i;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[i].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[i].length;
  });
  return { images, file: Buffer.concat([header, ...images]) };
}

if (require.main === module) {
  const directory = path.join(__dirname, '..', 'assets');
  fs.mkdirSync(directory, { recursive: true });
  const application = ico([256, 48, 32, 24, 16], sample);
  fs.writeFileSync(path.join(directory, 'icon.png'), application.images[0]);
  fs.writeFileSync(path.join(directory, 'icon.ico'), application.file);
  fs.writeFileSync(path.join(directory, 'tray-dark.ico'), ico([256, 48, 32, 24, 20, 16], sampleTray).file);
  fs.writeFileSync(path.join(directory, 'work-tray-dark.ico'), ico([256, 48, 32, 24, 20, 16], workTray).file);
  const remote = { light: ico([256, 48, 32, 24, 20, 16], remoteLight), dark: ico([256, 48, 32, 24, 20, 16], remoteDark) };
  for (const name of ['light', 'dark']) {
    fs.writeFileSync(path.join(directory, `remote-tray-${name}.ico`), remote[name].file);
    fs.writeFileSync(path.join(directory, `remote-tray-${name}.png`), remote[name].images[0]); // to look at
  }
  // Inks are Work's --fg colours (light, dark).
  for (const [name, ink] of [['light', [31, 31, 30]], ['dark', [233, 233, 231]]]) {
    const code = ico([256, 48, 32, 24, 20, 16], codeGlyph(ink));
    fs.writeFileSync(path.join(directory, 'devtools-' + name + '.ico'), code.file);
    fs.writeFileSync(path.join(directory, 'devtools-' + name + '.png'), code.images[0]);
    const mini = ico([256, 48, 32, 24, 20, 16], miniGlyph(ink));
    fs.writeFileSync(path.join(directory, 'mini-devtools-' + name + '.ico'), mini.file);
    fs.writeFileSync(path.join(directory, 'mini-devtools-' + name + '.png'), mini.images[0]);
  }
}

module.exports = { png, sample, sampleTray };
