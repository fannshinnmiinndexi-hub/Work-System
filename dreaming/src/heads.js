// Head images, drawn in SVG; no photos. The figure shows gender (hair and outline), a halo in the
// orientation flag's colours goes around it, and a small trans-flag badge marks trans people.
// This is style 2 of the design demo, the one Fangxin chose on 2026-11-27.

export const FLAGS = {
  trans: ['#5BCEFA', '#F5A9B8', '#FFFFFF', '#F5A9B8', '#5BCEFA'],
  lesbian: ['#D52D00', '#FF9A56', '#FFFFFF', '#D362A4', '#A30262'],
  gay: ['#078D70', '#98E8C1', '#FFFFFF', '#7BADE2', '#3D1A78'],
  bi: ['#D60270', '#D60270', '#9B4F96', '#0038A8', '#0038A8'],
  pan: ['#FF218C', '#FFD800', '#21B1FF'],
  ace: ['#000000', '#A3A3A3', '#FFFFFF', '#800080'],
  queer: ['#E40303', '#FF8C00', '#FFED00', '#008026', '#24408E', '#732982'],
};

let uid = 0;

export function shade(hex, f) { // f < 0 darker, f > 0 lighter
  const n = parseInt(String(hex).slice(1), 16) || 0xc9d2e3;
  let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const t = f < 0 ? 0 : 255, p = Math.abs(f);
  r = Math.round(r + (t - r) * p); g = Math.round(g + (t - g) * p); b = Math.round(b + (t - b) * p);
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}

function figure(gender, skin, hair) {
  const body = `<path d="M17 104 C17 76 32 66 50 66 C68 66 83 76 83 104 Z" fill="${skin}"/><rect x="44" y="52" width="12" height="16" rx="5" fill="${skin}"/><circle cx="50" cy="40" r="16" fill="${skin}"/>`;
  if (gender === 'woman') {
    return `<path d="M31 44 C28 17 72 17 69 44 L72 70 Q63 75 57 67 L43 67 Q37 75 28 70 Z" fill="${hair}"/>${body}<path d="M34 39 C35 25 65 23 66 39 C60 31 46 30 34 39 Z" fill="${hair}"/>`;
  }
  if (gender === 'man') return body + `<path d="M33.6 38 C32 21 68 21 66.4 38 C61 30 42 29 33.6 38 Z" fill="${hair}"/>`;
  if (gender === 'nonbinary') {
    return `<path d="M31 44 C29 18 71 18 69 44 L69 57 Q61 60 60 50 L40 50 Q39 60 31 57 Z" fill="${hair}"/>${body}<path d="M33.5 41 C34 23 66 22 66.5 36 C57 29 45 33 33.5 41 Z" fill="${hair}"/>`;
  }
  return body;
}

function arcs(colours, r, width) {
  const n = colours.length, out = [];
  for (let i = 0; i < n; i++) {
    const a0 = -Math.PI / 2 + (i / n) * 2 * Math.PI, a1 = -Math.PI / 2 + ((i + 1) / n) * 2 * Math.PI;
    const p = a => `${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`;
    out.push(`<path d="M${p(a0)} A${r} ${r} 0 0 1 ${p(a1)}" fill="none" stroke="${colours[i]}" stroke-width="${width}"/>`);
  }
  return out.join('');
}

function badge(colours, page) {
  const id = 'hb' + (++uid), cx = 81, cy = 81, r = 14, sh = 2 * r / colours.length;
  return `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath><circle cx="${cx}" cy="${cy}" r="${r + 3}" fill="${page}"/>
    <g clip-path="url(#${id})">${colours.map((c, i) => `<rect x="${cx - r}" y="${cy - r + i * sh}" width="${2 * r}" height="${sh + 0.3}" fill="${c}"/>`).join('')}</g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#00000022" stroke-width="1"/>`;
}

// p: {gender, trans, orientation, colour, name}; page: the colour behind the head (for the badge's rim).
export function head(p, size = 56, page = '#ffffff') {
  const id = 'h' + (++uid);
  const bg = p.colour || '#c9d2e3';
  const skin = shade(bg, -0.5), hair = shade(bg, -0.72);
  const flag = FLAGS[p.orientation];
  const known = p.gender && p.gender !== 'unknown';
  const initial = !known && p.name
    ? `<text x="50" y="45" text-anchor="middle" font-size="20" font-weight="600" fill="${shade(bg, 0.85)}" font-family="Segoe UI, sans-serif">${String(p.name).trim().charAt(0).toUpperCase().replace(/[<&>"]/g, '')}</text>` : '';
  const halo = flag ? arcs(flag, 46.5, 7)
    : `<circle cx="50" cy="50" r="46.5" fill="none" stroke="${shade(bg, -0.15)}" stroke-width="${p.orientation === 'straight' ? 3 : 1.5}" ${p.orientation === 'straight' ? '' : 'stroke-dasharray="3 4"'}/>`;
  return `<svg class="head" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">
    <clipPath id="${id}"><circle cx="50" cy="50" r="42"/></clipPath>
    <circle cx="50" cy="50" r="42" fill="${bg}"/><g clip-path="url(#${id})">${figure(p.gender, skin, hair)}${initial}</g>
    ${halo}${p.trans === 'yes' ? badge(FLAGS.trans, page) : ''}</svg>`;
}
