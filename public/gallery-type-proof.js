// The type the display's screens are set in, one line per size, weight and
// tracking, at the pixels of a 1920x1080 picture. The TV shells draw the same
// table (their `type-proof` scenario), so a font, a weight or a tracking that
// differs shows as a box of another width before any screen is built on it.
//
// Every baked weight of the TVs is here, and the weights between them that the
// TVs snap to the nearest (shells/tvos/scripts/gen-fonts.py).
//
// [text, size, weight, tracking, left, top]: pixels, line height 1, tabular figures.
const LINES = [
  ['AVA WINS!', 102.1, 1000, -5.1, 96, 60],
  ['PAUSED', 86, 1000, -4.3, 96, 200],
  ['5th', 50, 1000, -2.5, 96, 330],
  ['TEST', 47.6, 1000, 3.81, 96, 430],
  ['Maximiliane-Rose', 37.8, 960, -1.13, 96, 530],
  ['1234567890s', 36.7, 960, 0, 96, 620],
  ['Scan with your phone', 30.7, 960, -1.23, 96, 710],
  ['BEACH CUP · RACE 2 OF 4', 26.3, 950, 2.37, 96, 800],
  ['Backyard', 27.5, 930, -0.69, 1000, 80],
  ['Players', 28, 900, 0, 1000, 180],
  ['Attempt 3 of 5', 36.1, 830, 0, 1000, 280],
  ['tinytrack.paperballoon.games/', 23.8, 820, -0.83, 1000, 390],
  ['28.4s', 22.4, 800, 0, 1000, 490],
  ['Beach Cup', 28, 750, 0, 1000, 590],
  ['FINISHED', 20, 700, 3.2, 1000, 700]
];

for (const [text, size, weight, tracking, left, top] of LINES) {
  const line = document.createElement('span');
  line.textContent = text;
  line.style.cssText = `font-size:${size}px;font-weight:${weight};letter-spacing:${tracking}px;left:${left}px;top:${top}px`;
  document.body.append(line);
}
