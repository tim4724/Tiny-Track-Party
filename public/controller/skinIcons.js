// A sign for every skin, on a disc of the player's colour (paintPicker.js): what
// it is called rather than where it sits, since the car above shows that. One row
// a car, in CAR_SKINS order, drawn in a 40 x 40 box the disc rounds off.
const INK = '#1b2030', WHITE = '#fff', GOLD = '#ffc23d';

// Gold needs it: two of the players' colours are near it.
const OUTLINE = `stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"`;

const path = (d, fill, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`;
const line = (d, stroke, width, more = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" ${more}/>`;
const dot = (x, y, r, fill, more = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${more}/>`;
const number = (n, x, y, size, fill = INK) => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="middle">${n}</text>`;
const turned = (n, shape, x = 20, y = 20) => Array.from({ length: n }, (_, i) => `<g transform="rotate(${i * 360 / n} ${x} ${y})">${shape}</g>`).join('');
const star = (x, y, r, fill, points = 5, waist = .45, more = '') => path('M' + Array.from({ length: points * 2 }, (_, i) => {
  const a = i * Math.PI / points, d = i % 2 ? r * waist : r;
  return (x + d * Math.sin(a)).toFixed(1) + ' ' + (y - d * Math.cos(a)).toFixed(1);
}).join('L') + 'z', fill, more);
const roundel = (n) => dot(20, 20, 12.5, WHITE) + number(n, 20, 27.4, 21);

const FLAME = 'M20 5c1 6 9 9 9 18a9 9 0 0 1-18 0c0-4 2-6 3-9 1 2 2 3 3 3 1-4 1-8 3-12z';

const ICONS = {
  'vehicle-gt': [
    roundel(7),
    path('M12.5 0h5.5v40h-5.5zM22 0h5.5v40H22z', WHITE) + path('M9 0h1.8v40H9zM29.2 0H31v40h-1.8z', GOLD),
    path('M5 33C9 21 19 10 36 7c-3 4-6 6-10 8 3 .5 5 .4 8-.4-4 5-8 7-13 8 2 1 4 1.3 7 1-6 6-14 8-23 9.4z', WHITE, OUTLINE) + line('M8 30.5c5-5 9-8 15-11', GOLD, 2.6, 'stroke-linecap="round"'),
    path([0, 1, 2, 3, 4].flatMap((r) => [0, 1, 2, 3, 4].filter((c) => (r + c) % 2 === 0).map((c) => `M${c * 8} ${r * 8}h8v8h-8z`)).join(''), WHITE)
  ],
  'vehicle-lemans': [
    path('M24 4 9 23h9l-3 13 16-20h-9z', GOLD, OUTLINE),
    path('M0 13h40v14H0z', INK) + path('M1 13l4.5 8 4.5-8 5 8 5-8 5 8 5-8 4.5 8 4.5-8zM5.5 27l4.5-7 5 7zM15 27l5-7 5 7zM25 27l5-7 4.5 7z', WHITE),
    path('M0 22l8-8 6 9 7-12 7 13 5-8 7 6v18H0z', INK) + line('M-1 23l9-9 6 9 7-12 7 13 5-8 8 7', GOLD, 2.6, 'stroke-linejoin="round"'),
    line('M19 14 6 24M22 20 7 34M28 23 19 35', WHITE, 3.2, 'stroke-linecap="round"') + star(27, 13.5, 10.5, GOLD, 5, .5, OUTLINE)
  ],
  'vehicle-stock': [
    path('M5 9h30v22H5z', WHITE) + number(33, 20, 27.4, 21),
    path('M0 6c9 0 14 2 18 6-5 0-11-1-18 1zM40 4c-9 1-14 4-17 9 5-2 11-3 17-2zM0 19c7-1 13 0 17 4-5 0-11 0-17 3zM40 17c-8 1-13 4-16 9 5-2 10-3 16-3zM2 33c6-3 12-3 17 1-6 0-10 1-14 4zM40 30c-7 0-12 3-15 7h9z', INK),
    [[8, 9, 0], [20, 9, 1], [32, 9, 0], [2, 17.5, 1], [14, 17.5, 0], [26, 17.5, 0], [38, 17.5, 1], [8, 26, 0], [20, 26, 0], [32, 26, 1], [14, 34.5, 1], [26, 34.5, 0]].map(([x, y, gold]) => dot(x, y, 5, gold ? GOLD : WHITE)).join(''),
    path('M0 25 40 4 14 24z', WHITE) + path('M0 31 40 13v7z', INK) + path('M8 38 40 23v8z', GOLD)
  ],
  'vehicle-rally': [
    path('M0 12h40v7H0z', WHITE) + path('M0 22h40v5H0z', GOLD),
    turned(6, line('M20 20V5M20 11l-4-4M20 11l4-4', WHITE, 2.8, 'stroke-linecap="round"')),
    dot(20, 20, 13, INK) + dot(20, 20, 13, 'none', `stroke="${GOLD}" stroke-width="2"`) + star(20, 20, 16.5, WHITE, 4, .22),
    line('M-2 21 20 6l22 15', WHITE, 6) + line('M-2 35 20 20l22 15', GOLD, 6)
  ],
  'vehicle-vintage': [
    roundel(2),
    path('M15 16H2c1 7 6 11 13 10zM25 16h13c-1 7-6 11-13 10z', WHITE) + line('M5 20h9M8 23h6M35 20h-9M32 23h-6', INK, 1.2) + dot(20, 20.5, 6, GOLD, OUTLINE),
    path('M3 0h8v40H3zM16 0h8v40h-8zM29 0h8v40h-8z', INK) + path('M11 0h1.8v40H11zM24 0h1.8v40H24zM14.2 0H16v40h-1.8zM27.2 0H29v40h-1.8z', GOLD),
    path('M20 6c5 6.5 12 9.5 12 16a6 6 0 0 1-10 4.2c.2 3 1.2 5.3 3 7.3H15c1.8-2 2.8-4.3 3-7.3A6 6 0 0 1 8 22C8 15.5 15 12.5 20 6z', INK, `stroke="${WHITE}" stroke-width="2.2" stroke-linejoin="round"`)
  ],
  'vehicle-buggy': [
    path('M8 9h6l3 22h-6zM18 9h6l3 22h-6zM28 9h6l3 22h-6z', WHITE, 'transform="translate(-2.5)"'),
    path('M0 40V25c5-13 17-19 28-13-6-1-10 2-9 7 1 6 9 8 21 4v17z', WHITE) + line('M2 33c8-6 12 4 20 0s10-2 18-3', '#7fc4ea', 2.6, 'stroke-linecap="round"'),
    turned(5, '<ellipse cx="20" cy="10.5" rx="5.5" ry="7" fill="' + WHITE + '"/>') + dot(20, 20, 4.8, GOLD),
    path('M8 23a12 12 0 0 1 24 0z', GOLD, OUTLINE) + line('M9 28h22M13 33h14', WHITE, 2.8, 'stroke-linecap="round"')
  ],
  'vehicle-hotrod': [
    path(FLAME, INK, `stroke="${INK}" stroke-width="5" stroke-linejoin="round" transform="translate(0 1)"`) + path(FLAME, WHITE, 'transform="translate(0 1)"') + path(FLAME, GOLD, 'transform="translate(9 13.5) scale(.55)"'),
    path('M0 4c14 0 22 2 38 9-9-1-14-1-19 1 7 0 12 2 19 7-9-2-14-2-20 0 6 1 10 3 16 9-10-4-20-5-34 6z', GOLD, OUTLINE) + path('M0 11c8-1 12 0 17 2-5 1-7 2-9 3 5 1 7 2 9 4-6 0-10 2-17 7z', WHITE),
    path('M0 0h40v40H0z', INK) + line('M-1 13 10 16l5-8-2-9M15 8l11 4 4-13M26 12l2 10 13 3M28 22l-9 6-9-3 0-9M10 25-1 31M19 28l3 13M28 22l4 19', GOLD, 2.8, 'stroke-linejoin="round"'),
    dot(20, 20, 15.5, INK) + dot(20, 18, 8.6, WHITE) + number(8, 20, 23.4, 15)
  ],
  'vehicle-jeep': [
    star(20, 21, 15, GOLD, 5, .45, OUTLINE),
    path('M-1 5c8-7 13 5 21 1s8-9 15-8H-1zM41 11c-9 0-9 9-16 10s-6 10 2 11 8-4 15-2zM-1 21c7-3 13 2 13 9S7 41-1 41z', INK, 'opacity=".78"') + path('M7 12c6-3 12 1 11 6s-10 6-13 2 0-7 2-8zM16 41c-1-6 5-9 10-7s7 7 6 8z', WHITE, 'opacity=".5"'),
    path('M1 0h8L7.5 27zM15 0h9l-4 34zM30 0h8l-5.5 26zM8 41l4-15 4 15zM23.5 41l4-16 4.5 16z', WHITE),
    path('M0 28l5-9 5 9 5-9 5 9 5-9 5 9 5-9 5 9v12H0z', WHITE) + dot(10, 9, 4.2, INK, 'opacity=".5"') + dot(22, 13, 3, INK, 'opacity=".5"') + dot(31, 7, 4.2, INK, 'opacity=".5"')
  ]
};

export const skinIcon = (model, skin) => `<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">${ICONS[model]?.[skin] ?? ''}</svg>`;
