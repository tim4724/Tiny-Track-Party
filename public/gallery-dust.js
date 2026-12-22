// Compare the cups' strip visuals on a shared oval with the same slowdown.
const BIOMES = [
  ['beach', 'Beach'], ['snow', 'Snow'], ['grass', 'Backyard'],
  ['canyon', 'Canyon'], ['playroom', 'Playroom']
];

const saved = new URLSearchParams(location.hash.slice(1));
let cars = saved.get('cars') || '3';
let mode = saved.get('mode') || 'strip-on';
let monster = saved.get('monster') === '1';   // the field drives as monster trucks
// The showcase kind every display runs (ttp_item_showcase).
const kind = () => mode + (monster ? '+monster' : '');
let cam = saved.get('cam') || 'chase';
// The detail tier the displays draw (?detail=): the lite tier's dust is its
// own (TtpRenderer.h, kSandPuffs). Empty keeps the tier they draw unasked.
let detail = saved.get('detail') || '';
// Snow and Playroom start hidden because their strips throw no dust.
const hidden = new Set(saved.has('hide') ? saved.get('hide').split(',').filter(Boolean) : ['snow', 'playroom']);
const frames = [];   // [biome, iframe]

const save = () => {
  const h = new URLSearchParams({ cars, mode, cam, hide: [...hidden].join(',') });
  if (monster) h.set('monster', '1');
  if (detail) h.set('detail', detail);
  history.replaceState(null, '', '#' + h);
};

// One player (the camera's car) and the rest CPU fill, on the race scenario.
const src = (biome) => '/?' + new URLSearchParams({ scenario: 'racing', track: 'strip', biome,
  players: '1', bots: String(cars - 1), seed: '1', showcase: kind(), laps: '999', hud: '0' })
  + (detail ? '&detail=' + detail : '');

// The camera: the first car's chase cell, or the lobby's, which draws no cells
// and cuts between the race's battles and chases (Stage._syncCells, CAM.COVERAGE).
const aim = (win) => {
  const scene = win.__scene;
  if (!scene) return;
  scene.soloCam = scene.coverage = cam === 'lobby';
};
const cells = document.getElementById('cells');
const show = document.getElementById('show');
for (const [biome, label] of BIOMES) {
  const cell = document.createElement('div');
  cell.className = 'card cell';
  const title = document.createElement('h2');
  title.className = 'card-title';
  title.textContent = label;
  const frame = document.createElement('iframe');
  frame.addEventListener('load', () => {
    if (!frame.src) return;
    const win = frame.contentWindow;
    // A framed preview holds its first frame for the gallery's sake
    // (TestHarness holdFrame): set it running in the page's mode (a reset
    // reloads the one it was opened in), and drop the corner buttons, which
    // are sized for a television.
    const wait = setInterval(() => {
      if (!win.__preview) return;
      clearInterval(wait);
      win.__preview.play();
      win.__showcase(kind());
      aim(win);
      paintDetail(win.__scene.detail);
      win.document.getElementById('corner-btns').style.display = 'none';
    }, 200);
  });
  // A hidden cup takes no room and loads nothing until it is first shown.
  const toggle = document.createElement('button');
  toggle.className = 'ctrl';
  toggle.textContent = label;
  const lay = () => {
    const on = !hidden.has(biome);
    toggle.classList.toggle('is-on', on);
    cell.hidden = !on;
    if (on && !frame.src) frame.src = src(biome);
  };
  toggle.addEventListener('click', () => {
    if (!hidden.delete(biome)) hidden.add(biome);
    lay();
    frame.contentWindow.__showcase?.(kind());   // the mode may have changed while it was hidden
    save();
  });
  show.append(toggle);
  frames.push([biome, frame]);
  cell.append(title, frame);
  cells.append(cell);
  lay();
}

// A row of buttons that picks one value; `pick` hears the new one. Answers
// its painter, which lights the button of the value it is given.
function choice(attr, get, pick) {
  const buttons = [...document.querySelectorAll(`[data-${attr}]`)];
  const paint = (now = get()) => buttons.forEach((b) => b.classList.toggle('is-on', b.dataset[attr] === now));
  for (const b of buttons) b.addEventListener('click', () => { pick(b.dataset[attr]); paint(); save(); });
  paint();
  return paint;
}
// Where the cars drive: the strip showcase's three modes, switched live.
choice('mode', () => mode, (m) => {
  mode = m;
  for (const [, frame] of frames) frame.contentWindow.__showcase?.(kind());
});
const monsterBtn = document.getElementById('monster');
monsterBtn.classList.toggle('is-on', monster);
monsterBtn.addEventListener('click', () => {
  monster = !monster;
  monsterBtn.classList.toggle('is-on', monster);
  for (const [, frame] of frames) frame.contentWindow.__showcase?.(kind());
  save();
});
choice('cam', () => cam, (c) => {
  cam = c;
  for (const [, frame] of frames) if (frame.src) aim(frame.contentWindow);
});
// How many: a new field, so every display that has loaded races again.
choice('cars', () => cars, (n) => {
  if (n === cars) return;
  cars = n;
  for (const [biome, frame] of frames) if (frame.src) frame.src = src(biome);
});
// The tier: another world, so every display that has loaded builds again.
// With none asked for, the button lit is the tier a display says it draws.
const paintDetail = choice('detail', () => detail, (d) => {
  if (d === detail) return;
  detail = d;
  for (const [biome, frame] of frames) if (frame.src) frame.src = src(biome);
});
save();
