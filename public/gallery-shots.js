// Web vs TVs: short recordings of the three displays, followed by one still
// comparison per screen, its states on buttons. The recordings keep playing when
// the stills' comparison settings change.
//
// ANY PLATFORMS CAN BE COMPARED, and that is not just symmetry for its own sake:
// the useful comparison is often TV against TV. Two shells reading one `ttp_ui.h`
// should agree with each other as closely as each agrees with the browser, and a
// difference that shows up on both at once is a model bug rather than a shell bug.
//
// The scenario table is IMPORTED, not restated — public/shared/galleryScenarios.js
// is the same module the capture scripts and the coverage test read. Two
// hand-maintained lists of "what screens exist" is how a gallery ends up silently
// missing a screen somebody added six months ago.
//
// THE STORE PICTURES ARE A SECTION OF THEIR OWN: the `store` cards of the table in
// every language, one set for both stores (scripts/store-cards.mjs), zipped in
// listing order. The comparison above them shows the same cards per platform.
//
// THE STALENESS CHIP IS NOT DECORATION. A gallery of silently out-of-date
// screenshots is worse than no gallery: it reads as evidence while being a
// photograph of a build nobody is running. Each card carries the short SHA it was
// captured at, and says so plainly when that is not the SHA being served.

import * as Gallery from '/gallery-common.js';
import {
  CAPTURED_SCENARIOS, GALLERY_SCREENS, SHOT_PLATFORMS, STORE_SCENARIOS, STORE_SHOT, entryAt, screenCards
} from '/shared/galleryScenarios.js';
import { zipStored } from '/gallery-zip.js';

const SHOTS_BASE = '/assets/shots';
const STORE_SECTION = 'Store pictures';

// Human names for the ids in SHOT_PLATFORMS. Every read falls back to the raw id,
// so a platform missing from here renders as "androidtv" rather than breaking —
// which is the failure mode you want, but it is still worth a name.
const PLATFORM_LABEL = {
  web: 'Web',
  tvos: 'Apple TV',
  androidtv: 'Android TV'
};

// The command that fills each column, said in full where a column is empty —
// spelled out rather than derived from the id, because these are hand-authored
// npm script names and string surgery over them would rot without failing.
const CAPTURE_COMMAND = {
  web: 'npm run shots:web',
  tvos: 'npm run shots:tvos (or shots:tvos-sim)',
  androidtv: 'npm run shots:androidtv (or shots:androidtv-emu)'
};
const captureHint = (p) => CAPTURE_COMMAND[p] || `a capture for ${p}`;

const state = Gallery.loadState();
// In SHOT_PLATFORMS' order. The compare modes stack the first two; a third is
// always a whole picture beside them.
state.shotPlatforms = SHOT_PLATFORMS.filter((p) => !state.shotPlatforms || state.shotPlatforms.includes(p));
state.shotMode ||= 'split';
const picks = state.shotPicks ||= {};
const screens = screenCards(GALLERY_SCREENS, CAPTURED_SCENARIOS);
// What a capture seats when the table pins no count (scenarioQuery).
const seatsOf = (scenario) => scenario.params?.players || 4;

let manifest = { shots: [] };
let servedSha = null;

function shotFor(scenario, platform) {
  return manifest.shots.find((s) => s.scenario === scenario && s.platform === platform) || null;
}

/** A gap the TABLE declares (`tvOnly`: the web has no such screen), as opposed
 *  to a capture nobody has run yet. Only the web's gaps are declared; a TV's
 *  are decided by its harness at capture time and look like any other absence. */
function declaredGap(scenario, platform) {
  return platform === 'web' && !!scenario.tvOnly;
}

/** Why a pane is empty. */
function absence(scenario, platform) {
  if (declaredGap(scenario, platform)) return 'no such screen on Web';
  return `no ${PLATFORM_LABEL[platform] || platform} shot`;
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function timestamp(seconds) {
  const ticks = Math.round(seconds * 100);
  return `${Math.floor(ticks / 6000)}:${((ticks % 6000) / 100).toFixed(2).padStart(5, '0')}`;
}

function fillTours() {
  const tours = manifest.tours || [];
  if (!tours.length) return;
  const host = document.getElementById('tour-videos');
  const play = document.getElementById('tour-play');
  const clocks = [];
  const videos = tours.map(tour => {
    const label = PLATFORM_LABEL[tour.platform];
    const figure = el('figure');
    const caption = el('figcaption');
    caption.title = `Recorded ${tour.capturedAt.slice(0, 10)} · ${tour.gitSha}`;
    const time = el('span', 'tour-time');
    const clock = el('b', null, timestamp(0));
    clocks.push(clock);
    time.append(clock, ` / ${timestamp(tour.duration)}`);
    caption.append(el('strong', null, label), el('span', null, tour.deviceName), time);
    const frame = el('div', 'tour-frame');
    const video = el('video');
    video.playsInline = video.muted = true;
    video.preload = 'none';
    video.setAttribute('aria-label', `${label} race tour`);
    video.poster = `${SHOTS_BASE}/${tour.poster}`;
    video.src = `${SHOTS_BASE}/${tour.file}`;
    // Keep an unloaded poster free of the browser's spinner and 0:00
    // timeline. Hand off to the native controls on first play.
    const trigger = el('button');
    trigger.setAttribute('aria-label', `Play ${label} race tour`);
    trigger.addEventListener('click', () => video.play().catch(update));
    video.addEventListener('play', () => {
      video.controls = true;
      if (document.activeElement === trigger) video.focus();
      trigger.remove();
    }, { once: true });
    video.addEventListener('error', () => {
      trigger.remove();
      const link = el('a', 'tour-download', 'Download MP4');
      link.href = video.src;
      link.download = `tinytrack-${tour.platform}.mp4`;
      caption.append(link);
      update();
    }, { once: true });
    for (const event of ['play', 'pause', 'ended', 'seeked']) video.addEventListener(event, update);
    frame.append(video, trigger);
    figure.append(caption, frame);
    host.append(figure);
    return video;
  });

  const speeds = document.querySelectorAll('#tour-speed button');
  for (const button of speeds) {
    button.addEventListener('click', () => {
      for (const option of speeds) option.setAttribute('aria-pressed', String(option === button));
      for (const video of videos) {
        // The default also covers a player whose media hasn't loaded yet.
        video.defaultPlaybackRate = video.playbackRate = Number(button.value);
      }
    });
  }

  const chapters = (manifest.tourChapters || []).map(({ at, label }) => {
    const button = el('button', 'ctrl', label);
    button.prepend(el('span', null, timestamp(at)));
    button.title = `Play from ${label} at ${timestamp(at)}`;
    button.addEventListener('click', () => start(() => at));
    document.getElementById('tour-chapters').append(button);
    return { at, button };
  });

  const playing = () => videos.some(v => !v.error && !v.paused);
  // Follow the media clocks, including individual seeks and slow motion.
  // A single animation loop runs only while a recording is playing.
  let frame, current;
  function paint(reference) {
    const active = videos.find(v => !v.error && !v.paused);
    videos.forEach((v, i) => {
      const time = timestamp(v.currentTime);
      if (clocks[i].textContent !== time) clocks[i].textContent = time;
    });
    const position = (active || reference).currentTime;
    const chapter = chapters.findLast(c => c.at <= position);
    if (chapter !== current) {
      current?.button.removeAttribute('aria-current');
      chapter?.button.setAttribute('aria-current', 'time');
      current = chapter;
    }
    if (active) frame = requestAnimationFrame(() => paint(active));
  }
  function update(event) {
    play.textContent = playing() ? 'Pause all' : 'Play all';
    cancelAnimationFrame(frame);
    paint(event?.target || videos[0]);
  }
  function start(seekTo) {
    // Keep comparisons aligned after someone has played or scrubbed just
    // one recording. Resume from the earliest pause, or replay after the end.
    const available = videos.filter(v => !v.error);
    if (!available.length) return;
    const resume = available.some(v => v.ended) ? 0 : Math.min(...available.map(v => v.currentTime));
    videos.forEach((v, i) => {
      if (v.error) return;
      const at = seekTo ? seekTo(tours[i]) : resume;
      if (v.currentTime !== at) v.currentTime = at;
      v.play().catch(update);
    });
  }
  play.addEventListener('click', () => {
    if (playing()) videos.forEach(v => v.pause());
    else start();
  });
  document.getElementById('tour-finish').addEventListener('click', () => start(tour => tour.finish));
  document.getElementById('tours').hidden = false;
}

/** Two git abbreviations of possibly different lengths, same commit? */
function sameCommit(a, b) {
  const n = Math.min(a.length, b.length);
  return n > 0 && a.slice(0, n) === b.slice(0, n);
}

function metaLine(shot) {
  const line = el('div', 'shot-meta');
  if (!shot) {
    line.appendChild(el('span', null, 'not captured'));
    return line;
  }
  line.appendChild(el('span', null, `${shot.w}x${shot.h}`));
  line.appendChild(el('span', null, `${Math.round(shot.bytes / 1024)} KB`));
  // One column per TV holds device and simulator shots alike, so say which.
  if (shot.deviceName) {
    line.appendChild(el('span', null,
      shot.deviceKind ? `${shot.deviceName} (${shot.deviceKind})` : shot.deviceName));
  }
  // COMPARED AS A PREFIX, not for equality. Both sides are abbreviations of the
  // same 40-char sha, and neither picked its own length: the server slices 7
  // (`getShortSha`, shared with the version badge) while the capture scripts take
  // whatever `git rev-parse --short` gives, which grew to 8 as this repo did. An
  // `!==` therefore called EVERY card stale, including one captured a second ago —
  // which is the exact failure the chip exists to prevent, wearing its own badge.
  const stale = servedSha && shot.gitSha && !sameCommit(shot.gitSha, servedSha);
  line.appendChild(el('span', stale ? 'stale' : 'fresh', stale ? `stale @ ${shot.gitSha}` : shot.gitSha || ''));
  return line;
}

/** One screen's card: the shots of the state its buttons are on. */
function shotCard(screen) {
  const pick = picks[screen.id] ??= {};
  const set = (key) => (value) => { pick[key] = value; Gallery.saveState(state); draw(); };
  const views = Gallery.variantRow(screen, set('variant'));
  const allCounts = [...new Set(screen.variants.flatMap((v) => v.entries.map(seatsOf)))].sort();
  const players = screen.variants.some((v) => v.entries.length > 1)
    && Gallery.pickRow('Players', allCounts.map((n) => [n, n]), set('players'));

  const card = el('article', 'card');
  const title = el('div', 'card-title');
  const controls = el('div', 'card-controls');
  controls.append(...[views, players].filter(Boolean));
  const shots = el('div');
  card.append(title, controls, shots);

  function draw() {
    const variant = screen.variants.find((v) => v.label === pick.variant) || screen.variants[0];
    const scenario = entryAt(variant, pick.players || 4);
    if (views) views.paint(variant.label);
    if (players) players.paint(seatsOf(scenario), variant.entries.map(seatsOf));
    const heading = el('h3', null, screen.title);
    if (scenario.store) heading.append(el('span', 'store-chip', `store #${scenario.store}`));
    title.replaceChildren(heading);
    shots.replaceChildren(...pictures(scenario, `${screen.title}, ${variant.label}`));
  }
  draw();
  return card;
}

/** The row of pictures, and what is known about each. */
function pictures(scenario, name) {
  const columns = state.shotPlatforms.map((platform) => [platform, shotFor(scenario.id, platform)]);
  const row = el('div', 'shot-row');
  if (state.shotMode === 'split' || columns.length < 2) {
    row.append(...columns.map(([platform, shot]) => pane(scenario, shot, platform, name)));
  } else {
    row.append(overlaid(scenario, columns[0], columns[1], name));
    if (columns[2]) row.append(pane(scenario, columns[2][1], columns[2][0], name));
  }
  row.style.setProperty('--panes', row.childElementCount);

  const foot = el('div', 'card-foot');
  for (const [platform, shot] of columns) {
    const line = metaLine(shot);
    line.prepend(el('strong', null, PLATFORM_LABEL[platform] || platform));
    foot.appendChild(line);
  }
  return [row, foot];
}

/** One image, whole, in its own frame — or a note saying which one is absent. */
function pane(scenario, shot, platform, name) {
  const box = el('div', 'shot-pane');
  box.appendChild(el('div', 'cap', PLATFORM_LABEL[platform] || platform));
  const frame = el('div', 'shot-frame');
  if (shot) {
    const img = el('img');
    img.src = `${SHOTS_BASE}/${shot.file}`;
    img.alt = `${name} (${PLATFORM_LABEL[shot.platform] || shot.platform})`;
    img.loading = 'lazy';
    frame.appendChild(img);
  } else {
    // Said per PANE rather than across the pair: "no Apple TV shot" written
    // over a composite left you guessing which half you were looking at.
    frame.appendChild(el('div', 'missing', absence(scenario, platform)));
  }
  box.appendChild(frame);
  return box;
}

/** Swipe / difference: the two images stacked in ONE frame, which is what those
 *  modes are for — they answer "has it drifted by a pixel",
 *  and that question needs the images superimposed rather than adjacent. A pane
 *  like the whole-picture ones, captioned with both platforms, so a third
 *  column beside it lines up. */
function overlaid(scenario, [left, a], [right, b], name) {
  const box = el('div', 'shot-pane');
  box.appendChild(el('div', 'cap',
    `${PLATFORM_LABEL[left] || left} / ${PLATFORM_LABEL[right] || right}`));
  const frame = el('div', `shot-frame mode-${state.shotMode}`);
  box.appendChild(frame);
  for (const [shot, cls] of [[a, 'shot-a'], [b, 'shot-b']]) {
    if (!shot) continue;
    const img = el('img', cls);
    img.src = `${SHOTS_BASE}/${shot.file}`;
    img.alt = `${name} (${PLATFORM_LABEL[shot.platform] || shot.platform})`;
    img.loading = 'lazy';
    frame.appendChild(img);
  }
  const missing = [[a, left], [b, right]].filter(([shot]) => !shot).map(([, p]) => p);
  const gaps = missing.map((p) => absence(scenario, p));
  // Nothing at all: say what fills the frame — for the sides a capture CAN
  // fill. A declared gap has no command that would fill it.
  const capturable = missing.filter((p) => !declaredGap(scenario, p));
  if (missing.length === 2 && capturable.length) {
    gaps.push(`run ${capturable.map(captureHint).join(' and ')}`);
  }
  if (gaps.length) frame.appendChild(el('div', 'missing', gaps.join(' · ')));

  // The swipe handle. Pointer-driven rather than a slider control, because the
  // useful gesture is "scrub across the seam and watch the chrome move".
  if (state.shotMode === 'swipe') {
    frame.style.setProperty('--x', '50%');
    frame.addEventListener('pointermove', (e) => {
      const r = frame.getBoundingClientRect();
      const pct = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
      frame.style.setProperty('--x', `${pct}%`);
    });
  }
  return box;
}

const grid = Gallery.cardGrid(document.getElementById('rails'));
const filter = () => grid.filter(state.shotSection);

function render() {
  grid.show([...Gallery.screenSections(screens, state.shotEvery, shotCard),
    { title: STORE_SECTION, cards: [storeCard()] }]);
  filter();

  // Counted for EVERY column, because any one can be a TV. Said only when
  // there is a gap: a complete row should not carry a sentence about absence.
  const captured = new Set(manifest.shots.map((s) => `${s.scenario}:${s.platform}`));
  const gaps = state.shotPlatforms
    .map((p) => [p, CAPTURED_SCENARIOS.filter((s) => !captured.has(`${s.id}:${p}`)).length])
    .filter(([, n]) => n > 0)
    .map(([p, n]) => `${n} missing on ${PLATFORM_LABEL[p] || p}`);
  document.getElementById('legend').textContent =
    `${screens.length} screens in ${CAPTURED_SCENARIOS.length} states · ${manifest.shots.length} shots on file` +
    (gaps.length ? ` · ${gaps.join(' · ')}` : '');
}

function fillToolbar() {
  const platforms = Gallery.pickRow('Platforms', SHOT_PLATFORMS.map((p) => [p, PLATFORM_LABEL[p] || p]), (p) => {
    const on = new Set(state.shotPlatforms);
    if (!on.delete(p)) on.add(p);
    if (!on.size) return;
    state.shotPlatforms = SHOT_PLATFORMS.filter((q) => on.has(q));
    Gallery.saveState(state);
    platforms.paint(state.shotPlatforms);
    render();
  });
  platforms.paint(state.shotPlatforms);
  document.getElementById('toolbar').append(
    Gallery.sectionRow(state, 'shotSection', [...new Set(screens.map((s) => s.section)), STORE_SECTION], filter),
    platforms,
    Gallery.bindRow(state, 'shotMode', 'Compare',
      [['split', 'Side by side'], ['swipe', 'Swipe'], ['diff', 'Difference']], render),
    Gallery.bindToggle(state, 'shotEvery', 'Every variation', render)
  );
}

/** The listing's pictures in the chosen language, in store order, and the set as a zip. */
function storeCard() {
  const card = el('article', 'card');
  const controls = el('div', 'group');
  const shots = el('div', 'store-set');
  const zip = el('button', 'ctrl', 'Download .zip');
  const files = () => STORE_SCENARIOS.map((s) => [s, `${SHOTS_BASE}/store/${state.lang}/${s.id}.${STORE_SHOT.ext}`]);
  const draw = () => shots.replaceChildren(...files().map(([scenario, src]) => {
    const link = el('a', 'shot-frame');
    link.href = src;
    const img = el('img');
    img.src = src;
    img.alt = `${scenario.store}. ${scenario.variant}`;
    img.loading = 'lazy';
    link.append(img);
    return link;
  }));
  zip.addEventListener('click', async () => {
    zip.disabled = true;
    try {
      const entries = [];
      for (const [scenario, src] of files()) {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
        entries.push({ name: `${scenario.store}-${scenario.id}.${STORE_SHOT.ext}`,
                       data: new Uint8Array(await res.arrayBuffer()) });
      }
      const a = el('a');
      a.href = URL.createObjectURL(zipStored(entries));
      a.download = `tinytrack-store-${state.lang}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } finally {
      zip.disabled = false;
    }
  });
  controls.append(Gallery.bindLanguage(state, draw), zip);
  card.append(controls, shots);
  draw();
  return card;
}

async function main() {
  fillToolbar();
  try {
    const res = await fetch(`${SHOTS_BASE}/manifest.json`);
    if (res.ok) manifest = await res.json();
  } catch {
    // An uncaptured tree is a legitimate state, and the page says so per card.
  }
  // Empty in a production image (no SHA to compare against), which just means no
  // staleness chip rather than a broken page.
  servedSha = document.querySelector('meta[name="ttp-git-sha"]')?.content || null;
  fillTours();
  render();
}

main();
