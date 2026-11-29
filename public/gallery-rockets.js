const play = document.querySelector('#play');
const replay = document.querySelector('#replay');
const slow = document.querySelector('#slow');
const step = document.querySelector('#step');
const styles = [...document.querySelectorAll('[data-style]')];
const cameras = [...document.querySelectorAll('[data-camera]')];
const comparisons = new Map();
const active = new Set();
let style = styles.find((button) => button.getAttribute('aria-pressed') === 'true').dataset.style;
let camera = cameras.find((button) => button.getAttribute('aria-pressed') === 'true').dataset.camera;
let playing = true;
let speed = 1;

for (const row of document.querySelectorAll('[data-scenario]')) {
  const cards = [];
  for (const classic of [true, false]) {
    const figure = document.createElement('figure');
    figure.innerHTML = '<figcaption><span></span><span class="phase"></span></figcaption>'
      + '<div class="viewport"><span class="loading" role="status">Loading race…</span></div>';
    const [label, phase] = figure.querySelector('figcaption').children;
    const viewport = figure.querySelector('.viewport');
    row.append(figure);
    cards.push({ classic, figure, label, phase, viewport,
      loading: viewport.querySelector('.loading'), frame: null, control: null, ready: null });
  }
  comparisons.set(row, { row, cards, revision: 0, pending: false });
}

function syncControls() {
  play.disabled = replay.disabled = step.disabled = ![...active].some(({ cards, pending }) =>
    !pending && cards.some(({ control }) => control));
  play.textContent = playing ? 'Pause' : 'Play';
}

function setPlayback({ cards, pending }) {
  if (pending) return;
  for (const { control } of cards) {
    if (playing) control?.play();
    else control?.pause();
  }
}

function setCamera(scene) {
  scene.soloCam = scene.coverage = camera === 'lobby';
}

function loadCard(card, row) {
  const frame = document.createElement('iframe');
  const styleName = styles.find((button) => button.dataset.style === style).textContent.trim();
  card.label.textContent = card.classic ? 'Original' : `Revised · ${styleName}`;
  const scenarioName = card.figure.closest('section').querySelector('h2').textContent;
  frame.title = `${scenarioName} — ${card.label.textContent}`;
  frame.tabIndex = -1;
  const { scenario, track = 'strip', biome = 'grass' } = row.dataset;
  const query = new URLSearchParams({ test: '1', scenario: 'racing', track, biome,
    players: '1', bots: '1', seed: '1', showcase: scenario, hud: '0', detail: 'lite',
    rocketStyle: card.classic ? '5' : style });
  frame.src = `/?${query}`;
  card.loading.hidden = false;
  card.loading.textContent = 'Loading race…';
  card.phase.textContent = '';
  card.control = null;
  card.frame?.remove();
  card.frame = frame;
  card.viewport.append(frame);

  return new Promise((resolve) => {
    const deadline = performance.now() + 30000;
    const ready = () => {
      if (card.frame !== frame) { resolve(); return; }
      const win = frame.contentWindow;
      if (win?.__preview) {
        win.__scene.setTimeScale(speed);
        setCamera(win.__scene);
        card.control = win.__preview;
        card.loading.hidden = true;
        resolve();
      } else if (performance.now() < deadline) {
        setTimeout(ready, 60);
      } else {
        card.loading.textContent = 'Race preview could not load.';
        resolve();
      }
    };
    ready();
  });
}

function restart(comparison) {
  if (comparison.pending) return;
  for (const { control } of comparison.cards) {
    if (!control) continue;
    control.restart();
    if (!playing) control.play();  // paint the new opening frame before pausing
  }
  setPlayback(comparison);
}

async function loadComparison(comparison) {
  const { row, cards } = comparison;
  const load = ++comparison.revision;
  comparison.pending = true;
  syncControls();
  for (const { control } of cards) control?.pause();
  await Promise.all(cards.map((card) => {
    if (!card.classic || !card.ready) card.ready = loadCard(card, row);
    return card.ready;
  }));
  if (load !== comparison.revision) return;
  comparison.pending = false;
  restart(comparison);
  syncControls();
}

play.addEventListener('click', () => {
  playing = !playing;
  for (const comparison of active) setPlayback(comparison);
  syncControls();
});
step.addEventListener('click', () => {
  playing = false;
  for (const { cards, pending } of active) {
    if (pending) continue;
    for (const { control } of cards) control?.step();
  }
  syncControls();
});
replay.addEventListener('click', () => {
  playing = true;
  for (const comparison of active) restart(comparison);
  syncControls();
});
slow.addEventListener('click', () => {
  speed = speed === 1 ? 0.5 : 1;
  slow.setAttribute('aria-pressed', String(speed !== 1));
  for (const { cards } of active) {
    for (const { frame, control } of cards) if (control) frame.contentWindow.__scene.setTimeScale(speed);
  }
});
for (const button of styles) button.addEventListener('click', () => {
  if (button.dataset.style === style) return;
  style = button.dataset.style;
  for (const option of styles) option.setAttribute('aria-pressed', String(option === button));
  for (const comparison of active) void loadComparison(comparison);
});
for (const button of cameras) button.addEventListener('click', () => {
  if (button.dataset.camera === camera) return;
  camera = button.dataset.camera;
  for (const option of cameras) option.setAttribute('aria-pressed', String(option === button));
  for (const comparison of active) {
    for (const { frame, control } of comparison.cards) if (control) setCamera(frame.contentWindow.__scene);
    restart(comparison);
  }
});

setInterval(() => {
  for (const { cards, pending } of active) {
    if (pending) continue;
    for (const { control, figure, phase } of cards) {
      if (!control) continue;
      const deal = control.deal();
      const events = control.events().filter((event) => event.deal === deal);
      const launch = events.find((event) => event.type === 'item_use' && event.item === 'rocket');
      const hit = events.find((event) => event.type === 'spin' && event.cause === 'rocket');
      const current = hit ? 'impact' : launch ? 'flight' : 'ready';
      if (figure.dataset.phase === current && phase.textContent) continue;
      figure.dataset.phase = current;
      phase.textContent = hit && launch ? `Impact · ${(hit.t - launch.t).toFixed(2)} s`
        : launch ? 'In flight' : 'Approach';
    }
  }
}, 100);

// Each comparison owns two renderers. Mount nearby rows so the rest of the page
// doesn't compete for the frame budget or exhaust the browser's WebGL contexts.
const nearby = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    const comparison = comparisons.get(target);
    if (isIntersecting) {
      active.add(comparison);
      void loadComparison(comparison);
    } else if (active.delete(comparison)) {
      comparison.revision++;
      for (const card of comparison.cards) {
        card.frame?.remove();
        card.frame = card.control = card.ready = null;
        card.phase.textContent = '';
        card.loading.hidden = false;
      }
    }
  }
  syncControls();
}, { rootMargin: '200px 0px' });
for (const row of comparisons.keys()) nearby.observe(row);
