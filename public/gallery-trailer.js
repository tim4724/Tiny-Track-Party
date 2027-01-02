import { assetUrl } from './shared/assetUrl.js';
import { CUPS } from './shared/tracks.js';

// The trailer, and on localhost the studio that makes the next one (server/trailer.js).
//
// MOMENTS. Each card shows its take's still and plays the take LIVE in that same
// place: the real display page in a frame, loaded with the take's race stepped
// 1/fps s a frame from its first (?fixedstep), wound on undrawn to a little before
// its moment (Stage.fastForward), then run at the wall's speed (Stage.setFixedStep's
// paced mode) for the take's length. That is the race the server scouted and the
// one `npm run trailer` films, so what plays here is the clip. One take plays at a
// time.
//
// THE TRAILER. A take added to it becomes a CLIP with its own cut: HUD, start,
// length and how it joins the clip before. Each clip's footage is filmed with room
// past both ends (the server's pad), so cutting it again within that room is
// instant. One STAGE shows it all: the trailer PLAYED here, not a video (each
// clip's source from its in point, the next one loaded and waiting, a dissolve as
// one fading in over the other, over the song from its chosen point), so it
// follows every edit at once. A clip not filmed yet plays LIVE there instead, the
// way its card plays it, until its footage is in; and while an end of the selected
// clip is dragged, the stage shows that end's frame.
// `npm run trailer` makes the video.
const $ = (id) => document.getElementById(id);
$('current').src = assetUrl('/assets/trailer/trailer-v7.mp4');   // trailer-web.test.js keeps it current
$('app-preview').src = assetUrl('/assets/trailer/app-preview.mp4');

let studio = null;           // the server's view: batch, reel, cameras, songs
const shown = new Map();     // recipe id -> the camera its card has picked
const hudOn = new Set();     // recipe ids whose card shows the HUD
const asked = new Set();     // takes asked of the server from this page
let cups = null;             // cup ids the next batch comes from; none is every cup
let moments = null;          // moment kinds the next batch draws; none is every kind
let polling = null;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, click, className = 'ctrl') {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

async function call(url, payload) {
  const response = await fetch(url, payload === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

// Answer a request with the studio it leaves, and keep watching while anything runs.
// An answer to a request older than the last one painted is stale, and dropped.
let sent = 0, painted = 0;
async function act(url, payload, statusId = 'studio-status') {
  const seq = ++sent;
  try {
    const view = await call(url, payload);
    status(statusId, '');
    if (seq < painted) return true;
    painted = seq;
    use(view);
    return true;
  } catch (error) {
    status(statusId, error.message, true);
    return false;
  }
}

const findRecipe = (id) => studio.batch.find((r) => r.id === id);
// The camera a card shows: picked here, else the one the clip opened on (unless
// the studio has since dropped that camera).
const cameraOf = (recipe) => {
  const camera = shown.get(recipe.id) ?? recipe.camera;
  return studio.cameras[camera] ? camera : Object.keys(studio.cameras)[0];
};
const seconds = (s) => `${s.toFixed(2)} s`;
const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

// A take the server has not been asked for yet is asked for once; one that failed,
// again whenever it is picked.
function ask(recipe, camera) {
  const id = `${recipe.id}-${camera}`;
  if (asked.has(id) && recipe.takes[camera]?.status !== 'failed') return;
  asked.add(id);
  act('/api/trailer-take', { recipe: recipe.id, camera });
}

// ---- sound: one switch for the live takes and the stage ----

let muted = false;
const song = $('song');
const slots = [0, 1].map((i) => {
  const node = $(`slot-${i}`);
  return { node, still: node.querySelector('img'), video: node.querySelector('video') };
});

function setMuted(on) {
  muted = on;
  for (const media of [song, ...slots.map((slot) => slot.video)]) media.muted = on;
  sound();
  liveSound();
  $('sound').textContent = on ? 'Sound off' : 'Sound on';
  $('sound').setAttribute('aria-pressed', !on);
  for (const recipe of studio.batch) paint(recipe);
}

// One thing plays at a time: a live take or the stage.
function quiet(except) {
  if (except !== 'take' && player.state === 'loading') stop();
  if (except !== 'take' && player.state === 'playing') pause();
  if (except !== 'preview' && show.playing) pauseShow();
}

// ---- the player: one live take at a time, in its own card ----

// state: 'loading' | 'playing' | 'paused' | 'ended'
const player = { gen: 0, recipe: null, camera: null, frame: null, w: null, state: null };

// The frame's sound plays only while its take plays, unmuted. A context that is
// not running holds every voice still and drops every command (Audio.js
// `ready`), so suspending it is a pause of the sound and resuming it a play.
// Not the device's own mute: that is the game's stored preference.
const sound = () => hold(player.w, player.state === 'playing');

const fit = (frame, media) => { frame.style.transform = `scale(${media.clientWidth / studio.layout.width})`; };

// The context's sound plays while `on` and is held still otherwise (see sound).
function hold(w, on) {
  const a = w?.__audio;
  if (!a) return;
  if (on && !muted) a.resume();
  else if (a.ctx?.state === 'running') a.ctx.suspend();
}

// A take's race in a frame, laid out at the capture's size and scaled into `media`,
// so the HUD sits as it does in the still and the clip; drawn at the pixels `media`
// gives it.
function takeFrame(take, hud, media, title) {
  const src = new URL(take.src, location.href);
  if (hud) src.searchParams.delete('hud');
  src.searchParams.set('sfx', '1');
  src.searchParams.set('dpr', (media.clientWidth / studio.layout.width * devicePixelRatio).toFixed(3));
  const frame = element('iframe');
  frame.title = title;
  Object.assign(frame.style, { width: `${studio.layout.width}px`, height: `${studio.layout.height}px` });
  fit(frame, media);
  frame.src = src.href;
  return frame;
}

// The frame's race once it is up and holding its first frame (a framed preview
// idles there), or null if `alive()` turns false or it never comes up. Only the
// frame's CURRENT page: until the new document commits, it holds the last.
async function raceIn(frame, alive) {
  for (let waited = 0; waited < 60000; waited += 100) {
    await new Promise((r) => setTimeout(r, 100));
    if (!alive()) return null;
    try {
      const w = frame.contentWindow;
      if (w.location.href === frame.src && w.__preview && w.__scene?.sceneBuilt() && !w.__scene.isRunning()) {
        w.document.getElementById('corner-btns')?.style.setProperty('display', 'none');
        return w;
      }
    } catch { /* not loaded */ }
  }
  return null;
}
const fitting = new ResizeObserver(([entry]) => { if (player.frame) fit(player.frame, entry.target); });

function stop() {
  player.gen++;
  fitting.disconnect();
  player.frame?.remove();   // and its sound with it
  const was = player.recipe;
  Object.assign(player, { recipe: null, camera: null, frame: null, w: null, state: null });
  if (was) paint(findRecipe(was));
}

async function play(recipe, camera) {
  stop();
  quiet('take');
  const take = recipe.takes[camera];
  const gen = player.gen;
  const { media } = cards.get(recipe.id);
  const frame = takeFrame(take, hudOn.has(recipe.id), media, `${recipe.title}, live`);
  media.insertBefore(frame, media.querySelector('.clip-wait'));
  fitting.observe(media);
  Object.assign(player, { recipe: recipe.id, camera, frame, state: 'loading' });
  paint(recipe);

  const w = await raceIn(frame, () => gen === player.gen);
  if (!w) {
    if (gen === player.gen) stop();   // it never came: the card goes back to its still
    return;
  }
  const { __scene: scene, __preview: race } = w;
  const fps = studio.fps;
  const warm = Math.round(take.warmup * fps);
  const end = warm + Math.round(take.seconds * fps);
  // Wound on before the sound opens, so the winding is silent.
  scene.fastForward(warm - race.steps());
  scene.setFixedStep(1 / fps, true);
  Object.assign(player, { w, state: 'playing' });
  sound();
  race.play();
  paint(recipe);
  const watch = () => {
    if (gen !== player.gen) return;
    if (player.state === 'playing' && race.steps() >= end) {
      race.pause();
      player.state = 'ended';
      sound();
      paint(recipe);
      return;
    }
    requestAnimationFrame(watch);
  };
  watch();
}

function pause() {
  if (player.state !== 'playing') return;
  player.w.__preview.pause();
  player.state = 'paused';
  sound();
  paint(findRecipe(player.recipe));
}

function resume() {
  if (player.state !== 'paused') return;
  quiet('take');
  player.state = 'playing';
  sound();
  player.w.__preview.play();
  paint(findRecipe(player.recipe));
}

// The frame takes no clicks of its own; a browser lets it start sound once this
// page has been clicked.
document.addEventListener('pointerdown', () => { sound(); liveSound(); }, true);

// ---- the cards ----

// A card is made once per moment and kept, so a frame playing in it is never moved
// (a moved frame reloads). Its picture is painted on every view; its caption is
// rebuilt only when what it shows changes, so a poll never swaps a button out
// from under a click.
const cards = new Map();   // recipe id -> the card's parts

function makeCard(id) {
  const node = element('figure', null, 'clip');
  const media = element('div', null, 'clip-media');
  const still = element('img');
  still.alt = '';
  const wait = element('p', null, 'clip-wait');
  const start = button('▶ Play', () => {
    const recipe = findRecipe(id);
    play(recipe, cameraOf(recipe));
  }, 'ctrl clip-start');
  const controls = element('div', null, 'clip-controls');
  const toggle = button('Pause', () => (player.state === 'playing' ? pause() : resume()));
  const replay = button('Replay', () => play(findRecipe(id), player.camera));
  const mute = button('Mute', () => setMuted(!muted));
  controls.append(toggle, replay, mute);
  media.append(still, wait, start, controls);
  const caption = element('figcaption');
  node.append(media, caption);
  return { node, media, still, wait, start, controls, toggle, replay, mute, caption, key: null };
}

function caption(recipe) {
  const camera = cameraOf(recipe);
  const take = recipe.takes[camera];
  const parts = [element('strong', recipe.title)];
  const cameras = element('div', null, 'clip-cameras');
  for (const [key, label] of Object.entries(studio.cameras)) {
    const state = recipe.takes[key]?.status;
    const choose = button(label, () => {
      shown.set(recipe.id, key);
      const playing = player.recipe === recipe.id;
      if (recipe.takes[key]?.status === 'ready' && playing) play(recipe, key);
      else {
        if (playing) stop();
        if (recipe.takes[key]?.status !== 'ready') ask(recipe, key);
        render();
      }
    });
    choose.setAttribute('aria-pressed', key === camera);
    if (state) choose.dataset.state = state;
    choose.title = state === 'failed' ? `Failed: ${recipe.takes[key].error}. Pick it to try again.` : `The ${label} take`;
    cameras.append(choose);
  }
  parts.push(cameras);
  if (take?.status === 'ready') {
    const uses = studio.reel.filter((clip) => clip.take === take.id).length;
    const add = button(uses ? `Add again (${uses} in trailer)` : 'Add to trailer', () => addClip(take, hudOn.has(recipe.id)),
      `ctrl${uses ? '' : ' primary'}`);
    // The HUD is the picture only, so a take playing switches at once.
    const hud = button('HUD', () => {
      if (hudOn.has(recipe.id)) hudOn.delete(recipe.id);
      else hudOn.add(recipe.id);
      if (player.recipe === recipe.id && player.w) player.w.__scene.showHud = hudOn.has(recipe.id);
      paint(recipe);
    });
    hud.setAttribute('aria-pressed', hudOn.has(recipe.id));
    hud.title = hudOn.has(recipe.id) ? 'Hide the game HUD' : 'Show the game HUD';
    const actions = element('div', null, 'clip-actions');
    actions.append(add, hud);
    parts.push(actions);
  }
  return parts;
}

function paint(recipe) {
  const card = recipe && cards.get(recipe.id);
  if (!card) return;
  const camera = cameraOf(recipe);
  const take = recipe.takes[camera];
  if (!take) ask(recipe, camera);
  const ready = take?.status === 'ready';
  const hud = hudOn.has(recipe.id);
  const still = ready && (hud ? take.stills.hud : take.stills.plain);
  if (ready && card.still.getAttribute('src') !== still) card.still.src = still;
  card.still.hidden = !ready;
  card.wait.hidden = ready;
  card.wait.textContent = take?.status === 'failed' ? `Failed: ${take.error}` : 'Finding the moment…';
  card.wait.classList.toggle('error', take?.status === 'failed');
  const active = player.recipe === recipe.id;
  card.node.classList.toggle('is-playing', active);
  card.start.hidden = active || !ready;
  card.controls.hidden = !active;
  card.toggle.textContent = player.state === 'paused' ? 'Play' : 'Pause';
  card.toggle.disabled = player.state !== 'playing' && player.state !== 'paused';
  card.mute.textContent = muted ? 'Unmute' : 'Mute';
  card.mute.setAttribute('aria-pressed', muted);
  const key = JSON.stringify([camera, Object.entries(recipe.takes).map(([k, t]) => [k, t.status]), hud,
    studio.reel.filter((clip) => clip.take === take?.id).length]);
  if (card.key !== key) {
    card.key = key;
    card.caption.replaceChildren(...caption(recipe));
  }
}

function renderCards() {
  for (const recipe of studio.batch) if (!cards.has(recipe.id)) cards.set(recipe.id, makeCard(recipe.id));
  for (const id of cards.keys()) {
    if (findRecipe(id)) continue;
    if (player.recipe === id) stop();
    cards.delete(id);
  }
  const nodes = studio.batch.map((recipe) => {
    paint(recipe);
    return cards.get(recipe.id).node;
  });
  const grid = $('clips');
  if (nodes.length !== grid.children.length || nodes.some((node, i) => grid.children[i] !== node)) grid.replaceChildren(...nodes);
  if (!nodes.length) grid.replaceChildren(element('p', 'Press “10 random clips” for a batch.', 'trailer-note'));
}

// ---- the trailer: its clips, as the page cuts them ----

let selected = null;   // the clip the inspector shows
let dragging = null;   // the clip being dragged along the timeline
const undone = [];     // edits to go back to, the last on top
const redone = [];     // edits gone back from

// An edit: the trailer as the server keeps it. The server answers with each clip's
// source and place in the cut as well, so the page paints from its answer.
const edit = () => ({
  reel: studio.reel.map(({ id, take, hud, cut, start, seconds: length }) => ({ id, take, hud, cut, start, seconds: length })),
  music: studio.music,
  musicFrom: studio.musicFrom
});

const paintHistory = () => {
  $('undo').disabled = !undone.length;
  $('redo').disabled = !redone.length;
};

// Edits go to the server one at a time, each made from the answer to the one
// before: two made from the same answer would lose the first.
let edits = Promise.resolve();
const inTurn = (job) => (edits = edits.then(job));

// `change` turns the trailer as it stands into the edit.
const commit = (change) => inTurn(async () => {
  const before = edit();
  if (await act('/api/trailer-edit', change(edit()), 'save-status')) {
    undone.push(before);
    redone.length = 0;
    paintHistory();
  }
});

const step = (from, to) => inTurn(async () => {
  if (!from.length) return;
  const here = edit();
  if (await act('/api/trailer-edit', from.at(-1), 'save-status')) {
    from.pop();
    to.push(here);
    paintHistory();
  }
});

const editClip = (id, change) => commit((next) => {
  next.reel = next.reel.map((clip) => (clip.id === id ? { ...clip, ...change } : clip));
  return next;
});

function addClip(take, hud) {
  const id = `${take.id}-${Math.random().toString(36).slice(2, 7)}`;
  selected = id;
  commit((next) => {
    next.reel.push({ id, take: take.id, hud, cut: false, start: take.warmup, seconds: take.seconds });
    return next;
  });
  $('timeline').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

const move = (id, by) => commit((next) => {
  const from = next.reel.findIndex((clip) => clip.id === id);
  const to = Math.max(0, Math.min(next.reel.length - 1, from + by));
  next.reel.splice(to, 0, ...next.reel.splice(from, 1));
  return next;
});

const takeOf = (clip) => Object.values(clip.takes).find((take) => take.id === clip.take);
const stillOf = (clip) => {
  const take = takeOf(clip);
  return take && (clip.hud ? take.stills.hud : take.stills.plain);
};

// The timeline's seconds: the trailer's length, and room to grow.
const span = () => Math.max(studio.total, 15);
const pct = (s) => `${(100 * s / span()).toFixed(3)}%`;

function renderTimeline() {
  const { reel, total } = studio;
  $('reel-title').textContent = reel.length ? `Trailer · ${reel.length} clips · ${seconds(total)}` : 'Trailer';

  const ticks = [];
  for (let s = 0; s <= span(); s++) {
    const tick = element('span', s % 5 ? '' : `${s}s`, `tick${s % 5 ? '' : ' major'}`);
    tick.style.left = pct(s);
    ticks.push(tick);
  }
  $('ruler').replaceChildren(...ticks);

  const blocks = reel.map((clip, i) => {
    const block = element('li', null, 'timeline-clip');
    block.style.left = pct(clip.at);
    block.style.width = pct(clip.seconds);
    const still = stillOf(clip);
    if (still) block.style.backgroundImage = `url("${still}")`;
    block.classList.toggle('is-selected', clip.id === selected);
    block.classList.toggle('is-filming', clip.source.status !== 'ready');
    block.classList.toggle('is-cut', i > 0 && clip.cut);
    block.append(element('span', clip.title.replace(/^[^:]+: /, ''), 'timeline-label'),
      element('span', `${studio.cameras[clip.camera] ?? ''} · ${seconds(clip.seconds)}`, 'timeline-meta'));
    block.tabIndex = 0;
    block.setAttribute('aria-label', `${i + 1}. ${clip.title}, ${studio.cameras[clip.camera]}, ${seconds(clip.seconds)}`);
    block.addEventListener('click', () => select(clip));
    block.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && e.altKey) move(clip.id, -1);
      else if (e.key === 'ArrowRight' && e.altKey) move(clip.id, 1);
      else if (e.key === 'Enter' || e.key === ' ') select(clip);
      else return;
      e.preventDefault();
    });
    block.draggable = true;
    block.addEventListener('dragstart', (e) => { dragging = clip.id; e.dataTransfer.effectAllowed = 'move'; });
    block.addEventListener('dragend', () => { dragging = null; });
    return block;
  });
  if (!reel.length) blocks.push(element('li', 'Add a moment to start the trailer.', 'timeline-empty'));
  $('reel').replaceChildren(...blocks);
  $('music-label').textContent = reel.length ? `♪ ${studio.music.replaceAll('_', ' ')} from ${clock(studio.musicFrom)}` : '';
  drawWaveform();
}

// Selecting a clip shows it in the inspector and puts the preview on its first
// whole frame: past its dissolve, which opens on the clip before.
function select(clip) {
  selected = clip.id;
  render();
  seekShow(clip.at + clip.join);
}

// Dropped on the timeline: the clip goes where the pointer is, between the clips
// either side of it.
$('reel').addEventListener('dragover', (e) => { if (dragging) e.preventDefault(); });
$('reel').addEventListener('drop', (e) => {
  e.preventDefault();
  if (!dragging) return;
  const box = $('reel').getBoundingClientRect();
  const at = ((e.clientX - box.left) / box.width) * span();
  const id = dragging;
  dragging = null;
  commit((next) => {
    const moved = next.reel.find((clip) => clip.id === id);
    const rest = studio.reel.filter((clip) => clip.id !== id);
    const index = rest.filter((clip) => clip.at + clip.seconds / 2 < at).length;
    next.reel = next.reel.filter((clip) => clip.id !== id);
    next.reel.splice(index, 0, moved);
    return next;
  });
});

// ---- the music: a waveform to time the cuts against, and where the song starts ----

const songs = new Map();   // song -> { duration, peaks } (PEAKS_PER_SECOND loudest samples)
const PEAKS_PER_SECOND = 50;

async function loadSong(name) {
  if (songs.has(name)) return songs.get(name);
  const entry = { duration: 0, peaks: null };
  songs.set(name, entry);
  const bytes = await (await fetch(assetUrl(`/assets/audio/music/${name}.mp3`))).arrayBuffer();
  // Decoding needs no sound device, so it needs no gesture either.
  const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
  const data = audio.getChannelData(0);
  const per = Math.floor(audio.sampleRate / PEAKS_PER_SECOND);
  const peaks = new Float32Array(Math.ceil(data.length / per));
  for (let i = 0; i < peaks.length; i++) {
    let peak = 0;
    for (let j = i * per, end = Math.min(data.length, j + per); j < end; j++) peak = Math.max(peak, Math.abs(data[j]));
    peaks[i] = peak;
  }
  Object.assign(entry, { duration: audio.duration, peaks });
  if (studio.music === name) render();
  return entry;
}

// The stretch of the song under the trailer, the fade at its tail shaded off.
function drawWaveform() {
  const canvas = $('waveform');
  const width = canvas.clientWidth * devicePixelRatio;
  const height = canvas.clientHeight * devicePixelRatio;
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, width, height);
  const song = songs.get(studio.music);
  if (!studio.reel.length || !song?.peaks) return;
  const { total, fade, musicFrom } = studio;
  const across = (s) => (s / span()) * width;
  for (let x = 0; x < across(total); x++) {
    const t = (x / width) * span();
    const peak = song.peaks[Math.floor((musicFrom + t) * PEAKS_PER_SECOND)] ?? 0;
    const level = Math.min(1, (total - t) / fade);
    g.fillStyle = `rgba(144, 152, 255, ${0.35 + 0.5 * level})`;
    const h = Math.max(1, peak * height * 0.9 * level);
    g.fillRect(x, (height - h) / 2, 1, h);
  }
}

function renderSong() {
  const from = $('music-from');
  const song = songs.get(studio.music);
  from.max = String(Math.max(0, (song?.duration || 180) - studio.total));
  if (document.activeElement !== from) from.value = String(studio.musicFrom);
  $('music-from-out').textContent = clock(Number(from.value));
  loadSong(studio.music).catch(() => {});
}

$('music').addEventListener('change', () => commit((next) => ({ ...next, music: $('music').value, musicFrom: 0 })));
$('music-from').addEventListener('input', () => { $('music-from-out').textContent = clock(Number($('music-from').value)); });
$('music-from').addEventListener('change', () => commit((next) => ({ ...next, musicFrom: Number($('music-from').value) })));

// ---- the stage: the trailer played here, or the frame being trimmed ----

// The trailer's clock: where in it the stage is, read at `clock` (page time), and
// where to stop (the end of a clip played alone).
// `sought`: the stage has just been put somewhere new, and its videos still show
// where they were until the next frame moves them there.
const show = { at: 0, clock: 0, playing: false, until: null, sought: false };
const showTime = () => (show.playing ? show.at + (performance.now() - show.clock) / 1000 : show.at);
const rebase = (at) => Object.assign(show, { at, clock: performance.now() });
const seek = (at) => Object.assign(rebase(at), { sought: true });
// While an end of the selected clip is dragged: that clip as drafted, and the race
// time on show.
let scrub = null;

function playShow(at = showTime(), until = null) {
  if (!studio?.reel.length) return;
  quiet('preview');
  scrub = null;
  seek(at >= (until ?? studio.total) - 0.05 ? 0 : at);
  Object.assign(show, { playing: true, until });
}

function pauseShow() {
  rebase(showTime());
  show.playing = false;
}

function seekShow(at) {
  scrub = null;
  seek(Math.max(0, Math.min(at, studio.total)));
}

for (const id of ['ruler', 'music-lane']) {
  $(id).addEventListener('click', (e) => {
    const box = $(id).getBoundingClientRect();
    playShow(Math.max(0, ((e.clientX - box.left) / box.width) * span()));
  });
}
const toggleShow = () => (show.playing ? pauseShow() : playShow(showTime(), null));
$('show-play').addEventListener('click', toggleShow);

// Bring a media element to `to` seconds when it has drifted past `slack` from it.
function align(media, to, slack) {
  if (media.readyState >= 1 && Math.abs(media.currentTime - to) > slack) media.currentTime = to;
}

// Does the clip's footage hold race time `race`?
const filmed = (clip, race) => clip.source.status === 'ready' &&
  race >= clip.source.from - 1e-3 && race <= clip.source.to + 1e-3;

// ---- the live stand-in: a clip with no footage yet, played as its card plays it ----

// One frame at a time, for the clip on the stage that has no footage where the
// stage is (or the next such clip coming, loaded and waiting), its race wound to
// that point. Holding still, it draws exactly the frame the stage is on; playing,
// its race is the trailer's clock, as a video's is. A frame cannot wind back, so
// the stage going back past it loads the race again.
// state: 'loading' | 'ready' | 'playing' | 'failed'
const live = { gen: 0, key: null, frame: null, w: null, state: null, drawn: null, first: 0 };
const liveKey = (clip) => `${clip.id} ${clip.take} ${clip.hud}`;
const liveSound = () => hold(live.w, live.state === 'playing');
// The frame drawn is the one wanted, give or take the step a pause lets through.
const near = (drawn, step) => drawn != null && Math.abs(drawn - step) <= 2;

function pauseLive() {
  if (live.state !== 'playing') return;
  live.w.__preview.pause();
  live.state = 'ready';
  liveSound();
}

function dropLive() {
  live.gen++;
  live.frame?.remove();
  Object.assign(live, { key: null, frame: null, w: null, state: null, drawn: null });
}

function loadLive(clip) {
  dropLive();
  const gen = live.gen;
  const frame = takeFrame(takeOf(clip), clip.hud, $('stage'), `${clip.title}, live`);
  frame.style.opacity = '0';
  $('stage').prepend(frame);
  Object.assign(live, { key: liveKey(clip), frame, state: 'loading' });
  raceIn(frame, () => gen === live.gen).then((w) => {
    if (gen === live.gen) Object.assign(live, w ? { w, state: 'ready', first: w.__preview.steps() } : { state: 'failed' });
  });
}
new ResizeObserver(() => { if (live.frame) fit(live.frame, $('stage')); }).observe($('stage'));

// The step of a clip's race the stage is on at trailer time t.
const stepAt = (clip, t) => Math.round((clip.start + Math.max(0, t - clip.at)) * studio.fps);

// Keep the stand-in on `want` (a held { clip }, or none) at trailer time t, and
// answer whether its race is playing there.
function driveLive(want, t) {
  if (!want) {
    if (live.key) dropLive();
    return false;
  }
  const { clip } = want;
  if (live.key !== liveKey(clip)) loadLive(clip);
  if (live.state !== 'ready' && live.state !== 'playing') return false;
  const { __scene: scene, __preview: race } = live.w;
  const fps = studio.fps;
  const target = stepAt(clip, t);
  if (live.state === 'playing' && race.running()) live.drawn = race.steps();
  if (show.playing && t >= clip.at) {
    // Within a quarter second it is in step; a video read the clock otherwise.
    const slack = Math.round(fps / 4);
    if (race.steps() > target + slack) {
      loadLive(clip);
      return false;
    }
    if (live.state !== 'playing') {
      scene.setFixedStep(1 / fps, true);
      live.state = 'playing';
      race.play();
      liveSound();
    }
    if (race.steps() < target - slack) scene.fastForward(target - race.steps());
    return true;
  }
  pauseLive();
  // Holding: the frame the stage is on, drawn once, one unpaced step after the
  // undrawn winding (a paced step a refresh owed none would draw nothing).
  // A frame before the one the race arrived on is drawn as that one: nothing
  // earlier can be.
  if (!near(live.drawn, target) && !race.running()) {
    const before = Math.max(target - 1, live.first);
    if (race.steps() > before) {
      loadLive(clip);
      return false;
    }
    scene.setFixedStep(1 / fps);
    scene.fastForward(before - race.steps());
    race.play();
    race.pause();
    live.drawn = target;
  }
  return false;
}

// Show `plan` in a slot: a clip at race time `race`, its footage if filmed there,
// else the live stand-in if that is on its frame, else its still.
function put(slot, plan) {
  slot.node.hidden = !plan;
  if (!plan) {
    slot.video.pause();
    return;
  }
  const { clip, race } = plan;
  const src = clip.source;
  const still = stillOf(clip);
  if (still && slot.still.getAttribute('src') !== still) slot.still.src = still;
  if (src.status === 'ready' && slot.video.getAttribute('src') !== src.url) slot.video.src = src.url;
  const footage = filmed(clip, race);
  slot.still.hidden = footage || plan.live;
  slot.video.hidden = !footage;
  slot.node.style.zIndex = String(plan.z);
  slot.node.style.opacity = String(plan.opacity);
  if (plan.live) Object.assign(live.frame.style, { zIndex: String(plan.z), opacity: String(plan.opacity) });
  slot.video.volume = Math.max(0, Math.min(1, plan.volume));
  if (!footage) {
    slot.video.pause();
    return;
  }
  if (plan.play) {
    if (slot.video.paused) slot.video.play().catch(() => {});
    align(slot.video, race - src.from, show.sought ? 0 : 0.25);
  } else {
    slot.video.pause();
    align(slot.video, race - src.from, 1 / studio.fps);
  }
}

// Every frame. Each slot holds the next clip of its turn (clips alternate slots,
// so two that meet in a dissolve are never in one). While a filmed clip plays, the
// trailer's time is read off its video (the latest clip in, during a dissolve): a
// clock of its own would drift from the video and keep seeking it, and each seek
// stalls it. A clip still loading holds the time, and so does a video not where
// the stage is (a slot just given another clip). A seek moves every video once,
// exactly, and holds the time until they are there.
function tick() {
  requestAnimationFrame(tick);
  if (!studio) return;
  const { reel, total, fade, mix } = studio;
  let t = showTime();
  let loading = false;
  let plans;
  const index = scrub ? reel.findIndex((clip) => clip.id === scrub.clip.id) : -1;
  if (live.frame) live.frame.style.opacity = '0';
  if (index >= 0) {
    pauseLive();
    plans = slots.map((_, turn) => (index % 2 === turn
      ? { clip: scrub.clip, race: scrub.race, z: 0, opacity: 1, volume: 0, play: false } : null));
  } else {
    const held = slots.map((_, turn) => {
      const i = reel.findIndex((clip, k) => k % 2 === turn && clip.at + clip.seconds > t);
      return i < 0 ? null : { i, clip: reel[i] };
    });
    // The stand-in goes to the latest clip on with no footage here, else to the
    // next one coming.
    const bare = held.filter((h) => h && takeOf(h.clip) && !filmed(h.clip, stepAt(h.clip, t) / studio.fps))
      .sort((a, b) => (t >= b.clip.at) - (t >= a.clip.at) || (t >= a.clip.at ? b.i - a.i : a.i - b.i));
    const want = bare[0];
    const liveOn = driveLive(want, t);
    if (show.playing) {
      const on = held.filter((h) => h && t >= h.clip.at && (h === want ? live.state !== 'failed' : filmed(h.clip, stepAt(h.clip, t) / studio.fps)));
      const lead = on.flatMap((h) => {
        const { clip, i } = h;
        if (h === want) return liveOn ? [{ i, t: clip.at + live.w.__preview.steps() / studio.fps - clip.start }] : [];
        const v = slots[i % 2].video;
        return !v.paused && !v.seeking && v.readyState >= 3 ? [{ i, t: clip.at + clip.source.from + v.currentTime - clip.start }] : [];
      }).filter((c) => !show.sought && Math.abs(c.t - t) < 0.5).sort((a, b) => b.i - a.i)[0];
      if (lead) {
        t = Math.max(reel[lead.i].at, lead.t);
      } else if (on.length) {
        // Loading: wait here, and no earlier than the clip waited on starts (at a
        // hard cut nothing else is on to have moved the time onto it).
        t = Math.max(show.at, ...on.map((h) => h.clip.at));
        loading = true;
      }
      const end = show.until ?? total;
      if (t >= end) {
        show.playing = false;
        t = end;
      }
      rebase(t);
    }
    const tail = Math.max(0, Math.min(1, (total - t) / fade));
    plans = held.map((h) => {
      if (!h) return null;
      const { clip, i } = h;
      const into = t - clip.at;
      const next = reel[i + 1];
      // In over its own join, out under the next clip's (the sound only: the next
      // picture covers this one), with a breath either side of a hard cut against
      // a click, as cut.js mixes it.
      const fadeIn = into < 0 ? 0 : Math.min(1, clip.join ? into / clip.join : 1);
      const soundIn = into < 0 ? 0 : Math.min(1, i ? into / (clip.join || mix.click) : 1);
      const fadeOut = next ? Math.min(1, (clip.at + clip.seconds - t) / (next.join || mix.click)) : 1;
      const standIn = h === want && (live.state === 'playing' || near(live.drawn, stepAt(clip, t)));
      return { clip, race: clip.start + Math.max(0, into), z: i, opacity: fadeIn * tail, live: standIn,
        volume: mix.sfx * soundIn * fadeOut * tail, play: into >= 0 && show.playing };
    });
  }
  slots.forEach((slot, turn) => put(slot, plans[turn]));
  show.sought = false;

  const want = assetUrl(`/assets/audio/music/${studio.music}.mp3`);
  if (song.getAttribute('src') !== want) song.src = want;
  song.volume = Math.max(0, Math.min(1, mix.music * Math.min(1, (total - t) / fade)));
  if (show.playing && !loading && index < 0) {
    if (song.paused) song.play().catch(() => {});
    align(song, studio.musicFrom + t, 0.25);
  } else {
    song.pause();
    align(song, studio.musicFrom + t, 0.05);
  }

  const head = $('playhead');
  head.hidden = !reel.length || index >= 0;
  if (!head.hidden) head.style.left = pct(t);
  $('show-time').textContent = reel.length ? `${clock(t)} / ${clock(total)}` : '';
  $('show-play').textContent = show.playing && show.until == null ? 'Pause' : '▶ Play trailer';
  $('clip-play').textContent = show.playing && show.until != null ? 'Pause' : '▶ Play clip';
  const clip = index >= 0 ? scrub.clip : selectedClip();
  if (clip) paintBar(clip, index >= 0 ? scrub.race : clip.start + (t - clip.at));
}
requestAnimationFrame(tick);

function renderPreview() {
  const { reel } = studio;
  if (showTime() > studio.total) seekShow(studio.total);
  $('preview-wait').hidden = reel.length > 0;
  $('show-play').disabled = !reel.length;
  const filming = reel.filter((clip) => clip.source.status === 'queued' || clip.source.status === 'running').length;
  const failed = reel.filter((clip) => clip.source.status === 'failed').length;
  status('preview-status', failed ? `${failed} clip${failed > 1 ? 's' : ''} failed to film: change ${failed > 1 ? 'them' : 'it'} to try again.`
    : filming ? `Filming ${filming} clip${filming > 1 ? 's' : ''}: ${filming > 1 ? 'they play' : 'it plays'} live until then. Music: ${studio.credit}`
    : reel.length ? `Music: ${studio.credit}` : '', failed > 0);
  $('save').disabled = !reel.length || studio.saved;
  $('save').textContent = studio.saved ? 'Saved' : 'Save trailer';
  paintHistory();
}

// ---- the inspector: the selected clip, cut against the footage filmed for it ----

// The clip's cut as the range inputs hold it, while they move and before it is saved.
function draft() {
  const clip = selectedClip();
  if (!clip) return null;
  const take = takeOf(clip);
  return { ...clip, start: take.warmup + Number($('clip-start').value), seconds: Number($('clip-length').value) };
}

// The bar: the footage filmed for the clip, the cut in it, and where the stage is.
function paintBar(clip, race) {
  const src = clip.source;
  const from = src.status === 'ready' ? src.from : Math.max(0, clip.start - studio.pad);
  const to = src.status === 'ready' ? src.to : clip.start + clip.seconds + studio.pad;
  const at = (t) => `${(100 * (t - from) / (to - from)).toFixed(3)}%`;
  $('source-cut').style.left = at(Math.max(from, clip.start));
  $('source-cut').style.width = `${(100 * (Math.min(to, clip.start + clip.seconds) - Math.max(from, clip.start)) / (to - from)).toFixed(3)}%`;
  $('source-cut').classList.toggle('is-outside', clip.start < from - 1e-3 || clip.start + clip.seconds > to + 1e-3);
  $('source-head').hidden = race < from || race > to;
  $('source-head').style.left = at(Math.max(from, Math.min(to, race)));
}

function renderInspector() {
  const clip = selectedClip();
  const take = clip && takeOf(clip);
  $('inspector').hidden = !clip;
  if (!clip) return;
  const index = studio.reel.indexOf(clip);
  $('clip-title').textContent = `${index + 1}. ${clip.title}`;

  $('clip-cameras').replaceChildren(...Object.entries(studio.cameras).map(([key, label]) => {
    const target = clip.takes[key];
    const choose = button(label, () => {
      // Same moment, other camera: the cut keeps its place against the moment.
      editClip(clip.id, { take: target.id, start: Math.max(0, target.warmup + (clip.start - take.warmup)) });
    });
    choose.setAttribute('aria-pressed', key === clip.camera);
    choose.disabled = !take || target?.status !== 'ready';
    if (target?.status) choose.dataset.state = target.status;
    return choose;
  }));

  // Start is against the moment the studio found (0); length is the clip's own.
  const start = $('clip-start');
  const length = $('clip-length');
  start.disabled = length.disabled = !take;
  if (take) {
    Object.assign(start, { min: String(-Math.min(take.warmup, 6)), max: '6', step: '0.05' });
    Object.assign(length, { min: String(studio.length.min), max: String(studio.length.max), step: '0.05' });
    if (document.activeElement !== start) start.value = String(clip.start - take.warmup);
    if (document.activeElement !== length) length.value = String(clip.seconds);
    paintCut(clip);
  } else {
    status('clip-status', 'This clip’s moment is no longer on disk. It plays as it was filmed.', true);
  }
  const join = $('clip-join');
  join.hidden = index === 0;
  join.textContent = clip.cut ? 'Cut in' : 'Dissolve in';
  join.setAttribute('aria-pressed', clip.cut);
  $('clip-hud').setAttribute('aria-pressed', clip.hud);
  $('clip-earlier').disabled = index === 0;
  $('clip-later').disabled = index === studio.reel.length - 1;
}

function paintCut(clip) {
  const offset = clip.start - takeOf(clip).warmup;
  $('clip-start-out').textContent = `${offset >= 0 ? '+' : '−'}${seconds(Math.abs(offset))}`;
  $('clip-length-out').textContent = seconds(clip.seconds);
  const src = clip.source;
  const outside = src.status === 'ready' && (clip.start < src.from - 1e-3 || clip.start + clip.seconds > src.to + 1e-3);
  status('clip-status', outside ? 'Past the filmed footage: it films again when you let go.'
    : src.status === 'failed' ? `Filming failed: ${src.error}`
    : src.status === 'running' ? `Filming${src.total ? ` ${src.frame}/${src.total}` : '…'}`
    : src.status === 'queued' ? 'Queued to film…' : '', src.status === 'failed');
}

// Moving an end shows its frame on the stage; letting go saves the cut.
for (const [id, end] of [['clip-start', false], ['clip-length', true]]) {
  $(id).addEventListener('input', () => {
    const clip = draft();
    if (show.playing) pauseShow();
    paintCut(clip);
    scrub = { clip, race: end ? clip.start + clip.seconds - 1 / studio.fps : clip.start };
  });
  // The stage then goes from the draft to the clip as saved, on the same end.
  $(id).addEventListener('change', async () => {
    const clip = draft();
    await editClip(clip.id, { start: clip.start, seconds: clip.seconds });
    const saved = selectedClip();
    if (scrub?.clip.id === clip.id && saved) seekShow(end ? saved.at + saved.seconds - 1 / studio.fps : saved.at + saved.join);
  });
}

// The selected clip alone, in place: from where it starts in the trailer to where it ends.
$('clip-play').addEventListener('click', () => {
  const clip = selectedClip();
  if (show.playing && show.until != null) pauseShow();
  else if (clip) playShow(clip.at, clip.at + clip.seconds);
});

const selectedClip = () => studio.reel.find((clip) => clip.id === selected);
$('clip-join').addEventListener('click', () => editClip(selected, { cut: !selectedClip().cut }));
$('clip-hud').addEventListener('click', () => editClip(selected, { hud: !selectedClip().hud }));
$('clip-earlier').addEventListener('click', () => move(selected, -1));
$('clip-later').addEventListener('click', () => move(selected, 1));
$('clip-remove').addEventListener('click', () => commit((next) => {
  const index = next.reel.findIndex((clip) => clip.id === selected);
  next.reel.splice(index, 1);
  selected = next.reel[Math.min(index, next.reel.length - 1)]?.id ?? null;
  return next;
}));

$('undo').addEventListener('click', () => step(undone, redone));
$('redo').addEventListener('click', () => step(redone, undone));
$('sound').addEventListener('click', () => setMuted(!muted));
$('save').addEventListener('click', () => inTurn(() => act('/api/trailer-save', {}, 'save-status')));
document.addEventListener('keydown', (e) => {
  // The stage's keys, unless a control would take them. Space plays and pauses;
  // Home goes to the start; the arrows select the clip before or after; Delete
  // removes the selected clip.
  const reel = studio?.reel ?? [];
  const at = reel.findIndex((clip) => clip.id === selected);
  const keys = {
    ' ': () => toggleShow(),
    Home: () => seekShow(0),
    ArrowLeft: () => at > 0 && select(reel[at - 1]),
    ArrowRight: () => at >= 0 && at < reel.length - 1 && select(reel[at + 1]),
    Delete: () => at >= 0 && $('clip-remove').click(),
    Backspace: () => at >= 0 && $('clip-remove').click()
  };
  const own = e.key === ' ' ? 'button, input, select, textarea, [tabindex]' : 'input, select, textarea';
  if (keys[e.key] && !e.altKey && !e.metaKey && !e.ctrlKey && !e.target.matches(own)) {
    e.preventDefault();
    keys[e.key]();
    return;
  }
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.target.matches('input[type=text], textarea')) return;
  e.preventDefault();
  if (e.shiftKey) step(redone, undone);
  else step(undone, redone);
});

function render() {
  renderCards();
  const { reel } = studio;
  if (!reel.some((clip) => clip.id === selected)) selected = reel[0]?.id ?? null;
  if (!dragging) renderTimeline();
  renderSong();
  renderInspector();
  renderPreview();
}

// "All" and one toggle per option ([id, label]): the next batch draws from the
// options lit, and from all of them with none lit.
function renderPicker(host, all, options, picked) {
  const toggle = (label, pressed, onClick) => {
    const button = element('button', label, 'ctrl');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(pressed));
    button.addEventListener('click', () => { onClick(); renderPicker(host, all, options, picked); });
    return button;
  };
  host.replaceChildren(
    toggle(all, !picked.size, () => picked.clear()),
    ...options.map(([id, label]) => toggle(label, picked.has(id), () => {
      if (!picked.delete(id)) picked.add(id);
      if (picked.size === options.length) picked.clear();
    })));
}

function use(view) {
  studio = view;
  if (!cups) {
    cups = new Set(view.cups);
    moments = new Set(view.moments);
    renderPicker($('cups'), 'All cups', CUPS.map(({ id, name }) => [id, name.replace(/ Cup$/, '')]), cups);
    renderPicker($('moments'), 'All moments', Object.entries(view.momentNames), moments);
  }
  const music = $('music');
  if (music.options.length !== view.songs.length) {
    music.replaceChildren(...view.songs.map((song) => new Option(song.replaceAll('_', ' '), song)));
  }
  music.value = view.music;
  render();
  const takes = view.batch.flatMap(({ takes }) => Object.values(takes));
  const scouting = takes.filter(({ status }) => status === 'queued' || status === 'running').length;
  status('studio-status', scouting ? `Finding ${scouting} moment${scouting > 1 ? 's' : ''}…` : '');
  const filming = view.reel.some(({ source }) => source.status === 'queued' || source.status === 'running');
  clearTimeout(polling);
  if (scouting || filming) polling = setTimeout(() => act('/api/trailer-studio'), 1000);
}

async function main() {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
  // A static build served locally has no studio: the route answers 404.
  try {
    use(await call('/api/trailer-studio'));
  } catch {
    return;
  }
  $('studio').hidden = false;
  $('random').addEventListener('click', () => act('/api/trailer-random', { cups: [...cups], moments: [...moments] }));
  new ResizeObserver(() => drawWaveform()).observe($('waveform'));
}

main();
