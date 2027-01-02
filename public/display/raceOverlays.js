import { t, locale, around, points, seconds } from '../shared/i18n.js';
import { carImage } from '../shared/carArt.js';
import { cupImage, trackImage } from '../shared/pitPass.js';
import { cupAward } from '../shared/trackPicker.js';

// The two full-screen overlays the race screen floats over the live 3D: the
// countdown banner and the results board. Both PAINT A MODEL ANSWER and decide
// nothing — the beat semantics are the race walk's, the board's dressing is
// uiModel.resultsView's — so what lives here is markup plus the tables that turn
// the model's KEYS into words (shared/i18n.js).
//
// Split out of main.js so the gallery can drive the real thing: TestHarness used
// to carry a second implementation of both in template literals, which is how the
// lobby previews once drifted to a screen that no longer existed. A preview that
// renders through these functions cannot drift from live play by construction.
const el = (id) => document.getElementById(id);

export function showPauseTrack(track, inSeries) {
  el('pause-track').textContent = [t(track?.cupName || ''), track?.name].filter(Boolean).join(' · ');
  const exit = el('pause-newgame');
  exit.textContent = t(inSeries ? 'end_cup' : 'new_game');
  exit.classList.toggle('btn--danger', inSeries);
  exit.classList.toggle('btn--ghost', !inSeries);
  if (inSeries) exit.setAttribute('aria-haspopup', 'dialog');
  else exit.removeAttribute('aria-haspopup');
}

// The countdown banner: START LIGHTS, a strip of every beat with the current
// one lit, along the top of every player's view. n > 0: "3/2/1" lit. n === 0:
// GO lit (the race starts this beat; the banner fades over the next via
// .is-go). n < 0: banner gone. The beat's SOUND is the wasm's — it taps the
// same tick — so there is no cue call.
//
// ONE STRIP PER CELL, at the TOP, in every player count. A count in the middle
// of the picture always lands on a car: each player's car sits low in the
// middle of their own view. `cells` is Stage.cellBoxes(); none is the whole
// screen.
// The beat's `cupRace` keys (race_flow.h countdownTick). Endless has no "of N".
const CUP_RACE_COPY = {
  race_of: (c) => t('race_n_of', { n: c.race, of: c.of }),
  final_race: () => t('final_race'),
  race: (c) => t('race_n', { n: c.race })
};
export function showCountdownBanner(e, cells) {
  const cd = el('countdown');
  // `go` IS the beat semantics (the effect carries it); no third spelling of
  // "n === 0 means GO" here.
  const on = e.go || e.n > 0;
  // The strip is laid out on the way in, from the launch's own count (the same
  // number main.js launchArgs hands the session), so a resumed count still
  // shows the beats it already passed.
  if (on && cd.classList.contains('hidden')) paintSteps(cd, window.__countdownSeconds || window.COUNTDOWN_SECONDS);
  cd.classList.toggle('hidden', !on);
  if (on) placeViews(cd, cells);
  cd.classList.toggle('is-go', e.go);
  // The cup line under the lights, absent outside a cup.
  const race = e.cupRace;
  for (const r of cd.getElementsByClassName('cd-race')) {
    r.classList.toggle('hidden', !race);
    if (!race) continue;
    r.textContent = CUP_RACE_COPY[race.key](race);
    r.classList.toggle('is-final', race.key === 'final_race');
  }
  // slap each lit beat in (re-add .slap around a reflow so the animation
  // restarts on the same element); GO keeps its own is-go fade-out.
  for (const s of cd.getElementsByClassName('cd-step')) {
    const now = s.dataset.n === String(e.go ? 0 : e.n);
    s.classList.toggle('is-now', now);
    s.classList.remove('slap');
    if (now && e.slap) { void s.offsetWidth; s.classList.add('slap'); }
  }
}

// One strip per cell, centred on it, sized off its height (--cell-h) and hung
// from its SAFE rect's top edge (--safe-top), since a television may be
// cropping the picture's. Store relative lengths so a resize between beats
// also fits, including when a gallery holds the countdown indefinitely.
function placeViews(cd, cells) {
  const boxes = cells.length ? cells : [{ x: 0, y: 0, w: innerWidth, h: innerHeight, safe: { y: 0 } }];
  const views = cd.getElementsByClassName('cd-view');
  while (views.length < boxes.length) cd.appendChild(views[0].cloneNode(true));
  while (views.length > boxes.length) views[views.length - 1].remove();
  boxes.forEach((r, i) => {
    const s = views[i].style;
    s.left = (100 * r.x / innerWidth) + '%';
    s.top = (100 * r.y / innerHeight) + '%';
    s.width = (100 * r.w / innerWidth) + '%';
    s.setProperty('--cell-h', (100 * r.h / innerHeight) + 'vh');
    s.setProperty('--safe-top', (100 * (r.safe.y - r.y) / innerHeight) + 'vh');
  });
}

function paintSteps(cd, count) {
  for (const box of cd.getElementsByClassName('cd-steps')) {
    box.textContent = '';
    for (let n = count; n >= 0; n--) {
      const s = document.createElement('span');
      s.className = n ? 'cd-step' : 'cd-step cd-step--go';
      s.dataset.n = String(n);
      s.textContent = String(n || t('go'));
      if (!n) s.dataset.go = t('go');
      box.appendChild(s);
    }
  }
}

// ---- the results board ------------------------------------------------------
// Every cup race starts with finishing times. Between races, tally the points
// into the current standings. The last race goes straight to the podium with
// the model's final totals. Phones reveal the cup result on the same turn.
const TITLE_COPY = {
  cup_champs: (v) => t('cup_champion', { cup: t(v.cupName) }),
  standings: () => t('standings'),
  results: (v) => v.sub ? t('race_times') : (v.track?.name || '')
};
const SUB_COPY = {
  cup_race: (v) => `${t(v.cupName)} · ${t('race_n', { n: v.race })}`,          // endless: no "of N"
  cup_race_of: (v) => `${t(v.cupName)} · ${t('race_n_of', { n: v.race, of: v.of })}`
};

// The phase-2 timings, as fractions of the model's phase-1 hold. Proportional
// rather than fixed because racePhaseMs is itself scaled off the intermission
// budget, which E2E shrinks to milliseconds: fixed durations would leave the
// animation still running after the next race had started.
//
// The tally is ONE LENGTH whatever the ladder pays. It used to take one beat
// per point the WINNER owed, which tied the length of the board to the top of
// POINTS_BY_RANK: widening that from 9 to 15 stretched it by two thirds without
// anyone touching this file. A bigger ladder now counts faster instead.
const TALLY_OF_PHASE = 0.28;  // the count, and the glide that rides it
const FADE_OF_PHASE = 0.055;  // the cut: the race table dips out before the cup's slaps in

let phaseTimer = null;
let countTimer = null;
let cancelFill = null;
let settledCb = null;
let presented = null;

// Capture the field at the flag. The settled callback prepares the next
// circuit mid-cup or tells the phones the winner has been revealed.
export function renderResults(view, colors, onSettled, { cars, track, cup, nextTrackId, remainingMs } = {}) {
  const models = new Map();
  if (cars) for (const [id, car] of cars) models.set(String(id), car);
  // Start loading during the finishing order so the miniature is ready
  // when the standings replace it. A final has no next track.
  const nextArt = view.intermission ? trackImage(nextTrackId) : null;
  // Standalone gallery cards have no advancing race or external clock.
  const end = performance.now() + (view.next?.secs || 0) * 1000;
  const v = { ...view, models, track, cup, nextArt, remainingMs: remainingMs ?? (() => end - performance.now()) };
  cancelPhases();
  presented = v;
  settledCb = onSettled || null;
  const root = el('results');
  root.classList.remove('is-podium', 'is-crowded');
  paintNext(v);
  paintPhase(v, colors, v.twoPhase ? v.raceRows : v.listRows,
             v.twoPhase ? v.raceTitleKey : v.titleKey);
  root.classList.remove('hidden');
  if (v.twoPhase) phaseTimer = setTimeout(() => showCup(v, colors), v.racePhaseMs);
}

// Hiding the board has to stop the phase timers too, or a board dismissed
// during phase 1 repaints itself over whatever replaced it.
export function hideResults() {
  cancelPhases();
  presented = null;
  el('results').classList.add('hidden');
}

// Keep the already-painted labels and the pending second phase in step with
// the engine. Replaying renderResults here would restart the tally and fill.
export function updateResultDriver(id, nextId, name) {
  if (!presented) return;
  const key = String(id);
  if (nextId !== id) {
    if (presented.models.has(key)) {
      presented.models.set(String(nextId), presented.models.get(key));
      presented.models.delete(key);
    }
    // The claimant's former waiting seat is gone. Retire its placeholder
    // before assigning the same ID to the row that earned the points.
    for (const phase of ['raceRows', 'listRows']) {
      if (presented[phase]) presented[phase] = presented[phase].filter(row => row.playerId !== nextId);
    }
    const list = el('results-list');
    for (const li of [...list.children]) if (li.dataset.pid === String(nextId)) li.remove();
    list.style.setProperty('--result-rows', Math.max(1, list.childElementCount));
  }
  for (const rows of [presented.raceRows, presented.listRows]) {
    for (const row of rows || []) {
      if (row.playerId !== id) continue;
      row.playerId = nextId;
      if (name != null) row.name = name;
    }
  }
  for (const node of el('results').querySelectorAll('[data-pid]')) {
    if (node.dataset.pid !== key) continue;
    node.dataset.pid = String(nextId);
    if (name != null) (node.querySelector('.res-name') || node).textContent = name;
  }
}

function cancelPhases() {
  clearTimeout(phaseTimer); phaseTimer = null;
  clearInterval(countTimer); countTimer = null;
  cancelFill?.();
  cancelFill = null;
  settledCb = null;
  // A fast advance can cancel the dip between the two boards.
  const list = el('results-list');
  list.style.transition = '';
  list.style.opacity = '';
}

// ---- phase 1 (and single-race boards) ---------------------------------------

function paintPhase(v, colors, rows, titleKey) {
  const title = el('results-title');
  title.textContent = TITLE_COPY[titleKey](v);
  // A track's name is English, and Turkish capitals would write TİDEPOOL.
  title.lang = titleKey === 'results' && !v.sub ? 'en' : locale;
  const sub = el('results-sub');
  sub.classList.toggle('hidden', !v.sub || titleKey === 'cup_champs');
  if (v.sub) sub.textContent = SUB_COPY[v.sub.key](v.sub);

  const list = el('results-list');
  list.innerHTML = '';
  list.style.setProperty('--result-rows', Math.max(1, rows.length));
  rows.forEach((row, i) => list.appendChild(buildRow(row, colors, i, v)));
  feature(v, rows, titleKey);
  el('results-next').classList.toggle('is-held', v.intermission && titleKey !== 'standings');
  // New game waits for the podium, or an early press skips the cup's winner.
  el('results-newgame').classList.toggle('is-held', v.podium && titleKey !== 'cup_champs');
}

// The entrance stagger is set here rather than by :nth-child in the CSS — see
// the note beside the rule. Phase 2 re-orders these nodes, and a delay that
// changes under a moving row restarts its slap-in from opacity 0.
const SLAP_FIRST_MS = 100, SLAP_STEP_MS = 40, SLAP_LAST_MS = 260;

function appendCar(target, v, row) {
  const car = v.models.get(String(row.playerId));
  if (car) target.appendChild(carImage(car.carIndex, car, row.medal === 2));
}

// Keep the result readable even when the name needs an ellipsis.
function showWinner(target, row) {
  const driver = document.createElement('span');
  driver.className = 'winner-name';
  driver.dataset.pid = String(row.playerId);
  driver.textContent = row.name;
  target.replaceChildren(...around('wins', 'name', driver));
}

function feature(v, rows, title) {
  const box = el('results-feature');
  const first = rows.find(row => !row.joining);
  box.replaceChildren();
  if (!first) return;
  if (title === 'cup_champs') {
    const champion = rows.find(row => row.medal === 1);
    if (champion) showWinner(box, champion);
    return;
  }
  const standings = title === 'standings';
  const picture = standings ? v.nextArt || cupImage(v.track?.cup) : null;
  if (picture) box.append(picture);
  else appendCar(box, v, first);
  if (!standings && first.finished) {
    const winner = document.createElement('strong');
    showWinner(winner, first);
    box.append(winner);
  }
}

function buildRow(row, colors, i, v) {
  const li = document.createElement('li');
  li.dataset.pid = String(row.playerId);
  li.style.animationDelay = `${Math.min(SLAP_FIRST_MS + i * SLAP_STEP_MS, SLAP_LAST_MS)}ms`;
  if (row.joining) li.classList.add('is-joining');
  // The player colour travels with the row through the tally and onto
  // the podium. CPUs and late arrivals keep neutral labels.
  const nm = document.createElement('span');
  nm.className = 'res-name';
  if (!row.ai && !row.joining && colors[row.colorIndex]) {
    li.style.setProperty('--c', colors[row.colorIndex]);
  }
  nm.textContent = row.name;
  if (row.medal) li.classList.add(`is-medal-${row.medal}`);
  if (row.medal || (!row.joining && !row.ai)) appendCar(li, v, row);
  if (row.medal === 1 && !row.ai && v.cup) li.append(cupAward(v.cup.id));
  li.append(nm);
  // A bot says so in a small grey tag after its name rather than in the name.
  if (row.ai) {
    const cpu = document.createElement('span');
    cpu.className = 'res-cpu';
    cpu.textContent = t('cpu');
    li.append(cpu);
  }
  const trail = document.createElement('span');
  trail.className = 'res-trail';
  if (row.ai) trail.dataset.cpu = t('cpu');
  li.append(trail);
  fillTrail(trail, row, v.podium);
  return li;
}

// The race shows lap times. Only intermissions start from the previous
// points and count up. A podium already has its final order and scores.
function fillTrail(trail, row, podium) {
  trail.innerHTML = '';
  const cell = (cls, text) => {
    const n = document.createElement('span');
    n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  if (row.kind === 'joining') {
    trail.appendChild(cell('res-time', t('joining')));
    return;
  }
  if (podium && row.kind === 'points') {
    trail.appendChild(cell('res-pts', points(row.points ?? 0)));
    return;
  }
  const lap = row.finished ? seconds(row.time) : t('dnf');
  const cup = row.kind === 'points';
  const time = cell('res-time', cup ? '' : lap);
  // The final skips the separate tally. Show what the last race earned
  // next to its time, leaving the full cup totals for the podium.
  const finalGain = podium && row.gained ? `+${points(row.gained)}` : '';
  const gain = cell('res-gain', cup ? `+${row.gained || 0}` : finalGain);
  // The total is on screen from the standings phase's FIRST frame, holding the
  // value the row came in with, because a number that appears in the same beat
  // that changes it has no before state to read. tally() writes this cell and
  // the gain in place from there.
  const pts = cell('res-pts', cup ? points(row.pointsBefore || 0) : '');
  // THE ROW'S LAST NUMBER SITS AT THE RIGHT EDGE in both beats. The standings
  // end on the total, so the race ends on the lap time and keeps its two
  // reserved cells to the LEFT of it — a row whose one figure floated in the
  // middle read as a column that had lost its heading. Only the order differs;
  // the three cells and their widths do not, so the row is the same size either
  // way, and a cut is not a move, so there is no translate for the reordering to
  // show up in.
  trail.append(...(cup ? [time, gain, pts] : [gain, pts, time]));
}

// Keep the full button and track caption in the layout for both beats.
// The caption appears with the miniature. Only the timer waits for the tally.
function paintNext(v) {
  const button = el('results-newgame');
  button.textContent = t(v.newGameKey);
  button.classList.toggle('is-next', !!v.next);
  const next = el('results-next');
  next.classList.toggle('hidden', !v.intermission);
  next.replaceChildren();
  if (!v.next) return;
  const name = document.createElement('b');
  name.textContent = v.next.trackName;
  next.append(...around('next_up', 'track', name));
}

// The fill shares the deadline with auto-advance. The chain uses simulation
// time, so pausing or stepping a recording also pauses or steps the fill.
function startNextRaceFill(remainingMs) {
  const button = el('results-newgame');
  const fill = document.createElement('span');
  fill.className = 'next-race-fill';
  fill.setAttribute('aria-hidden', 'true');
  button.append(fill);
  const duration = Math.max(1, remainingMs());
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame, previous = -1;
  function paint() {
    if (!fill.isConnected) return;
    const progress = Math.max(0, Math.min(1, 1 - remainingMs() / duration));
    const fraction = reduced ? Math.floor(progress * 6) / 6 : progress;
    if (fraction !== previous) {
      fill.style.transform = `scaleX(${fraction})`;
      previous = fraction;
    }
    if (progress < 1) frame = requestAnimationFrame(paint);
  }
  cancelFill = () => {
    cancelAnimationFrame(frame);
    fill.remove();
  };
  paint();
}

// The second board replaces the race order in a short fade. Only the
// intermission has a points tally, from the old standings to the new ones.
function showCup(v, colors) {
  const list = el('results-list');
  const fadeMs = v.racePhaseMs * FADE_OF_PHASE;
  list.style.transition = `opacity ${fadeMs}ms ease-in`;
  list.style.opacity = '0';
  phaseTimer = setTimeout(() => {
    list.style.transition = '';
    list.style.opacity = '';
    phaseTimer = null;
    if (v.podium) {
      const root = el('results');
      root.classList.add('is-podium');
      root.classList.toggle('is-crowded', v.listRows.filter(row => !row.medal).length > 6);
      paintPhase(v, colors, v.listRows, v.titleKey);
      celebrate();
      notifySettled();
      return;
    }
    paintPhase(v, colors, standingsBefore(v), v.titleKey);
    // LET THE TABLE FINISH ARRIVING. The entrance is staggered, so the last row
    // lands about half a second after the first; starting the tally on the fade's
    // own clock had the top of the board already counting while the bottom of it
    // was still slapping in. Read off the last row rather than retyping the CSS:
    // the stagger is inline (buildRow) and the duration is a rule in display.css,
    // and a reduced-motion viewer has no entrance to wait for at all.
    phaseTimer = setTimeout(() => tally(v), entranceMs(el('results-list').lastElementChild));
  }, fadeMs);
}

// When a freshly painted row has finished its entrance, in ms.
function entranceMs(li) {
  if (!li) return 0;
  const cs = getComputedStyle(li);
  const dur = parseFloat(cs.animationDuration) || 0;
  if (!dur) return 0;                       // prefers-reduced-motion: nothing to wait for
  return (dur + (parseFloat(cs.animationDelay) || 0)) * 1000;
}

// The cup as it stood COMING IN: the model's rows on the totals they already
// show. Joining rows raced nothing and stay under the field, exactly as they do
// in every other order on this board.
function standingsBefore(v) {
  return v.listRows.map((row, seat) => ({ row, seat }))
    .sort((a, b) => {
      const aj = a.row.kind === 'joining', bj = b.row.kind === 'joining';
      if (aj !== bj) return aj ? 1 : -1;
      const ap = a.row.pointsBefore || 0, bp = b.row.pointsBefore || 0;
      return aj ? a.seat - b.seat : (bp - ap) || (a.seat - b.seat);
    })
    .map((x) => x.row);
}

// BEAT 3 — the points land, and the rows glide to where they put them.
function tally(v) {
  phaseTimer = null;
  const nodes = new Map();
  for (const li of el('results-list').children) nodes.set(li.dataset.pid, li);
  // In the model's FINAL order, which is what the glide lands the list on.
  const live = v.listRows.map((row) => ({
    row, li: nodes.get(String(row.playerId)), counted: 0,
    owed: row.kind === 'points' ? Math.max(0, Math.round(row.points - row.pointsBefore)) : 0
  })).filter((r) => r.li);

  const runMs = v.racePhaseMs * TALLY_OF_PHASE;
  glide(live, runMs);
  if (!live.some((r) => r.owed)) return settle(live, v.remainingMs);   // nothing owed: B is already C

  // Driven by ELAPSED TIME, not by counting firings: the scenario page blocks the
  // main thread for seconds during boot, and a starved page then skips ahead and
  // still lands inside its budget. Each total steps WHOLE points — integers are
  // what make a total followable — at its own rate, and floor() holds every row's
  // last point for the end, so the totals land as the glide does.
  const t0 = performance.now();
  countTimer = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / runMs);
    for (const r of live) {
      if (!r.owed) continue;
      const done = Math.floor(k * r.owed);
      // The timer ticks much faster than the whole points change.
      if (done === r.counted) continue;
      r.counted = done;
      r.li.querySelector('.res-gain').textContent = `+${r.owed - done}`;
      r.li.querySelector('.res-pts').textContent = points(r.row.pointsBefore + done);
    }
    if (k >= 1) { clearInterval(countTimer); countTimer = null; settle(live, v.remainingMs); }
  }, 16);
}

// Put the list in C and FLIP every row that moved from where it stood in B, over
// the whole count. Joining rows sit under the field in both orders, so they never
// cross it.
function glide(live, ms) {
  const list = el('results-list');
  const before = new Map();
  for (const li of list.children) before.set(li.dataset.pid, li.getBoundingClientRect());
  for (const r of live) {
    // Re-inserting a node RESTARTS its CSS animations, and the row's entrance
    // slap begins at opacity 0 — so every row that moved went invisible for the
    // length of its own slide. The slap belongs to the cut, which is over by now.
    r.li.style.animation = 'none';
    list.appendChild(r.li);                 // appendChild MOVES an existing child
  }
  const moving = [];
  [...list.children].forEach((li, rank) => {
    const from = before.get(li.dataset.pid);
    if (!from) return;
    const to = li.getBoundingClientRect();
    const dx = from.left - to.left, dy = from.top - to.top;
    if (!dx && !dy) return;
    li.style.transition = 'none';
    li.style.transform = `translate(${dx}px, ${dy}px)`;
    // Two rows swapping occupy the same strip of screen halfway through. The row
    // CLIMBING passes in front, so an overtake reads as one thing going past
    // another rather than as two things dissolving through each other. Of any
    // two rows that cross, the climber is the one that ENDS higher, so stacking
    // by final rank puts it in front of every row it passes. (Not by screen
    // direction: across the two columns a row dropping 2nd to 5th travels UP.)
    li.style.position = 'relative';
    li.style.zIndex = String(live.length - rank);
    moving.push(li);
  });
  void list.offsetWidth;        // commit the inverted positions before easing them out
  for (const li of moving) {
    li.style.transition = `transform ${ms}ms ease-in-out`;
    li.style.transform = '';
  }
}

// Keep the width of spent gains as the countdown starts.
function settle(live, remainingMs) {
  for (const { li } of live) {
    li.style.position = '';
    li.style.zIndex = '';
    li.style.transition = '';
    li.querySelector('.res-gain')?.classList.add('is-spent');
  }
  startNextRaceFill(remainingMs);
  // Give the final totals and fill time to paint before any synchronous
  // renderer work. An early advance cancels this with the other phase timers.
  phaseTimer = setTimeout(notifySettled, 250);
}

// Stagger both sides of the podium. CSS owns motion and stops it when
// the results board is hidden, including when the player starts over.
function celebrate() {
  const confetti = el('results-confetti');
  if (confetti.childElementCount) return;
  for (let i = 0; i < 36; i++) {
    const piece = document.createElement('i');
    const inset = 2 + (i * 13 % 25);
    piece.style.left = (i % 2 ? inset : 100 - inset) + '%';
    piece.style.animationDuration = (5 + i * 7 % 13 / 4) + 's';
    piece.style.animationDelay = -(i * 2.37) + 's';
    confetti.appendChild(piece);
  }
}

function notifySettled() {
  const done = settledCb; settledCb = null;
  if (done) done();
}
