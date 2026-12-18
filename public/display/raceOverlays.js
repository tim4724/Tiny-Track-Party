import { carImage, cupImage, trackImage } from '../shared/pitPass.js';

// The two full-screen overlays the race screen floats over the live 3D: the
// countdown banner and the results board. Both PAINT A MODEL ANSWER and decide
// nothing — the beat semantics are the race walk's, the board's dressing is
// uiModel.resultsView's — so what lives here is markup plus the tables that turn
// the model's KEYS into English.
//
// Split out of main.js so the gallery can drive the real thing: TestHarness used
// to carry a second implementation of both in template literals, which is how the
// lobby previews once drifted to a screen that no longer existed. A preview that
// renders through these functions cannot drift from live play by construction.
const el = (id) => document.getElementById(id);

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
const GO_STEP = 'GO';  // the GO beat's copy; numerals ride the effect
// The beat's `cupRace` keys (race_flow.h countdownTick). Endless has no "of N".
const CUP_RACE_COPY = {
  race_of: (c) => `Race ${c.race} of ${c.of}`,
  final_race: () => 'Final race',
  race: (c) => `Race ${c.race}`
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
      s.textContent = n ? String(n) : GO_STEP;
      box.appendChild(s);
    }
  }
}

// ---- the results board ------------------------------------------------------
// Three dressings, and on a cup, TWO PHASES of one board. Phase 1 is the race
// that just ended: finishing order, lap time, what each place scored, and the
// cup total each row held COMING IN. Phase 2 counts those scores into those
// totals while every row glides, once, to its place in the new standings.
// Painting the end state alone states the delta and never shows the change,
// which is what this board used to do.
//
// NOTHING APPEARS, DISAPPEARS OR RESIZES ACROSS THE TWO. Both phases lay out
// the same filled cells at the same widths; the numbers change and the rows
// re-order, and that is the entire animation. Two earlier cuts each broke a
// piece of that, and the notes are kept because each is easy to reinvent:
//   - swapping the trailing cell (lap time OUT, "+N" IN) changed every row's
//     width and height at the exact moment the FLIP began translating it, so
//     the board jumped 48px sideways and grew 130px mid-slide;
//   - leaving the total blank until phase 2 gave the climb no visible starting
//     point — it appeared and began counting in the same frame.
//
// WHICH dressing, which rows are in each phase, and what each row's trailing
// cell says are all uiModel.resultsView's — it answers in KEYS, and the tables
// below are where those keys become English. Everything from here down is
// markup and motion. `colors` is the livery palette (CAR_COLORS), indexed by
// row.colorIndex.
const TITLE_COPY = {
  cup_champs: (v) => `${v.cupName} CHAMPS!`,
  standings: () => 'Standings',
  results: () => 'Results'
};
const SUB_COPY = {
  cup_race: (v) => `${v.cupName} · Race ${v.race}`,          // endless: no "of N"
  cup_race_of: (v) => `${v.cupName} · Race ${v.race} of ${v.of}`
};
const NEWGAME_COPY = { next_race: 'Next race ▸', new_game: 'New Game' };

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
let settledCb = null;

// `onSettled` fires when the last point has landed and the board has stopped
// moving. The phones need it: they are handed the standings the instant the race
// ends, which is the instant this board STARTS its reveal, so anything they say
// about the cup before this would be said ahead of the TV.
// Capture models at the flag. By the time the standings are revealed the
// renderer may already be preparing the following circuit.
export function renderResults(view, colors, onSettled, { cars, track, nextTrackId } = {}) {
  const models = new Map();
  if (cars) for (const [id, car] of cars) models.set(String(id), car.carIndex);
  // Start loading during the finishing order so the miniature is ready
  // when the standings replace it. A final has no next track.
  const nextArt = view.intermission ? trackImage(nextTrackId) : null;
  const v = { ...view, models, track, nextArt };
  cancelPhases();
  settledCb = onSettled || null;
  const root = el('results');
  root.classList.remove('is-podium', 'is-crowded');
  root.classList.toggle('is-plain', !v.sub);
  root.classList.toggle('is-champs', !!v.podium);
  paintPhase(v, colors, v.twoPhase ? v.raceRows : v.listRows, {
    titleKey: v.twoPhase ? v.raceTitleKey : v.titleKey,
    showSub: v.twoPhase ? !!v.sub : v.intermission,
    showNext: false
  });
  el('results-newgame').textContent = NEWGAME_COPY[v.newGameKey];
  root.classList.remove('hidden');
  if (v.twoPhase) phaseTimer = setTimeout(() => toStandings(v, colors), v.racePhaseMs);
}

// Hiding the board has to stop the phase timers too, or a board dismissed
// during phase 1 repaints itself over whatever replaced it.
export function hideResults() {
  cancelPhases();
  el('results').classList.add('hidden');
}

function cancelPhases() {
  clearTimeout(phaseTimer); phaseTimer = null;
  clearInterval(countTimer); countTimer = null;
  settledCb = null;          // a board torn down mid-reveal never settled
}

// ---- phase 1 (and single-race boards) ---------------------------------------

function paintPhase(v, colors, rows, dressing) {
  el('results-title').textContent = TITLE_COPY[dressing.titleKey](v);
  const sub = el('results-sub');
  sub.classList.toggle('hidden', !dressing.showSub);
  sub.classList.remove('is-held');
  if (v.sub) sub.textContent = SUB_COPY[v.sub.key](v.sub);

  const list = el('results-list');
  list.innerHTML = '';
  list.style.setProperty('--result-rows', Math.max(1, rows.length));
  rows.forEach((row, i) => list.appendChild(buildRow(row, colors, i, v)));
  feature(v, rows, dressing.titleKey);

  paintNext(v, dressing.showNext);
}

// The entrance stagger is set here rather than by :nth-child in the CSS — see
// the note beside the rule. Phase 2 re-orders these nodes, and a delay that
// changes under a moving row restarts its slap-in from opacity 0.
const SLAP_FIRST_MS = 100, SLAP_STEP_MS = 40, SLAP_LAST_MS = 260;

function modelFor(v, row) {
  return v.models.get(String(row.playerId)) ?? row.colorIndex;
}

// Keep the result readable even when the name needs an ellipsis.
function showWinner(target, name) {
  const driver = document.createElement('span');
  driver.className = 'winner-name';
  driver.textContent = name;
  target.replaceChildren(driver, ' wins!');
}

function feature(v, rows, title) {
  const box = el('results-feature');
  const first = rows.find(row => !row.joining);
  box.replaceChildren();
  el('results-title').dataset.track = v.sub ? '' : (v.track?.name || '');
  if (!first) return;
  const standings = title === 'standings';
  const picture = standings ? v.nextArt || cupImage(v.track?.cup) : null;
  box.append(picture || carImage(modelFor(v, first)));
  if (!standings && first.finished) {
    const winner = document.createElement('strong');
    showWinner(winner, first.name);
    box.append(winner);
  }
}

function buildRow(row, colors, i, v) {
  const li = document.createElement('li');
  li.dataset.pid = String(row.playerId);
  li.style.animationDelay = `${Math.min(SLAP_FIRST_MS + i * SLAP_STEP_MS, SLAP_LAST_MS)}ms`;
  if (row.joining) li.classList.add('is-joining');
  // The name is player-supplied — set as TEXT, never markup (same rule as the
  // controller's results list and renderJoinUrl). It carries the player's
  // livery colour itself — no swatch dot.
  const nm = document.createElement('span');
  nm.className = 'res-name';
  nm.style.setProperty('--c', colors[row.colorIndex] || 'inherit');
  nm.textContent = row.name;
  if (!row.joining && !row.ai) li.appendChild(carImage(modelFor(v, row)));
  li.append(nm);
  // A bot says so in a small grey tag after its name rather than in the name.
  if (row.ai) {
    const cpu = document.createElement('span');
    cpu.className = 'res-cpu';
    cpu.textContent = 'CPU';
    li.append(cpu);
  }
  const trail = document.createElement('span');
  trail.className = 'res-trail';
  li.append(trail);
  fillTrail(trail, row);
  return li;
}

// The trailing cells. A CUP ROW ALWAYS BUILDS ALL THREE, whichever beat it is
// for, and a beat that has nothing to say in a cell leaves it EMPTY rather than
// leaving it out: each has a min-width in the CSS, so an empty one still holds
// its box and the row is the same width in every beat. That is what lets the
// board cut from the race table to the cup's without the list changing size
// under a title that is supposed to be the only thing that changed.
//
// Which cell each beat speaks in is the row KIND's, and the kinds are the
// model's (ui_model.h):
//   time_gain  the race: the lap clock. Cup cells reserved, empty.
//   points     the cup:  the score and the total. Lap clock reserved, empty.
//   time       a single race, no cup anywhere: the lap clock, with the same two
//              cells reserved beside it. There is no second beat for THIS board
//              to line up with — it lines up with the OTHER boards, so a race
//              result, a cup table and a podium are all one width.
function fillTrail(trail, row) {
  trail.innerHTML = '';
  const cell = (cls, text) => {
    const n = document.createElement('span');
    n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  if (row.kind === 'joining') {
    trail.appendChild(cell('res-time', 'Next race'));
    return;
  }
  const lap = row.finished ? `${row.time.toFixed(1)}s` : 'DNF';
  const cup = row.kind === 'points';
  const time = cell('res-time', cup ? '' : lap);
  const gain = cell('res-gain' + (cup && !row.gained ? ' is-zero' : ''),
                    cup ? `+${row.gained || 0}` : '');
  // The total is on screen from the standings phase's FIRST frame, holding the
  // value the row came in with, because a number that appears in the same beat
  // that changes it has no before state to read. tally() writes this cell and
  // the gain in place from there.
  const pts = cell('res-pts', cup ? `${row.pointsBefore || 0} pts` : '');
  // THE ROW'S LAST NUMBER SITS AT THE RIGHT EDGE in both beats. The standings
  // end on the total, so the race ends on the lap time and keeps its two
  // reserved cells to the LEFT of it — a row whose one figure floated in the
  // middle read as a column that had lost its heading. Only the order differs;
  // the three cells and their widths do not, so the row is the same size either
  // way, and a cut is not a move, so there is no translate for the reordering to
  // show up in.
  trail.append(...(cup ? [time, gain, pts] : [gain, pts, time]));
}

// Intermission footer: what's next + the auto-advance countdown (ticked by
// main.js's renderIntermissionCountdown against seriesDeadline). Built even
// while hidden, so the ticker always has its span to write into.
function paintNext(v, show) {
  const next = el('results-next');
  // A board that will NEVER have a footer takes no space for one. A board that
  // is merely not showing it yet HOLDS the space: `display:none` here would let
  // the footer's arrival in phase 2 shove the title, the list and the button up
  // by its own height — and those three are not what the FLIP animates, so they
  // would jump while the rows slid.
  next.classList.toggle('hidden', !v.intermission);
  next.classList.toggle('is-held', v.intermission && !show);
  if (!v.next) return;
  next.textContent = 'Next up: ';
  const b = document.createElement('b');
  b.textContent = v.next.trackName;
  const secs = document.createElement('span');
  secs.id = 'results-next-secs';
  secs.textContent = String(v.next.secs);
  next.append(b, ' · starting in ', secs, '…');
}

// ---- phase 2: the cup answers, in three beats -------------------------------
// A CUP BOARD CARRIES THREE ORDERS:
//   A  the race that just ended      (phase 1: finishing order, lap times)
//   B  the cup BEFORE these points   (what the totals on screen already say)
//   C  the cup AFTER them            (the model's listRows)
//
// A -> B is a CUT, not a move. Sliding from the race order into B would be a
// move uncorrelated with the race just watched, made before a single point has
// landed. So the race table dips out, the title turns over to "Standings", and
// the cup's own table slaps back in — the same entrance the board arrived with.
// Nothing travels, so nothing has to be justified: the heading says why the
// list is different.
//
// B -> C is ONE GLIDE. Every row travels once, straight from where it stood to
// where it ends, for exactly as long as its total takes to count up — and each
// total counts at its own speed, so they all land together with the rows. The
// board used to re-sort on the totals it was showing at every beat instead, and
// that cannot be smooth: rows climb at different rates, so a row that passes one
// car and is then passed by another goes up and comes back down, and on the
// two-column board a 4th/5th swap flew diagonally across the whole list. Four
// boards in ten had a row reversing in a simulation of random cups.
//
// (Race 1 of a cup is the degenerate case and it is free: everyone comes in on
// zero and the ladder is monotonic in finishing rank, so A = B = C. The cut
// re-enters the same order and the glide moves nothing.)
//
// The medals and the CHAMPS title wait for the LAST point — the cut turns the
// heading to "Standings", never to a champion.
//
// BEAT 2 — the cut. The race table dips out and the CUP's table, as it stood
// BEFORE this race, slaps back in under a new heading. paintPhase rebuilds the
// list, and rebuilding is what replays the entrance animation: the same slap the
// board arrived on, so the turn reads as the board answering a second question
// rather than as rows scurrying.
//
// B'S ORDER IS DERIVED HERE, and that is the one thing on this path that ought
// to be the model's (CLAUDE.md rule 2) — `pointsBefore` is on every row, but
// what breaks a TIE in the pre-race table is a policy question this side cannot
// answer. Ties fall back to the model's own C order until it emits a B.
function toStandings(v, colors) {
  phaseTimer = null;
  const list = el('results-list');
  const fadeMs = v.racePhaseMs * FADE_OF_PHASE;
  list.style.transition = `opacity ${fadeMs}ms ease-in`;
  list.style.opacity = '0';
  phaseTimer = setTimeout(() => {
    list.style.transition = '';
    list.style.opacity = '';
    // 'standings', not v.titleKey: a podium's key is cup_champs and the champion
    // is not known until the last point. settle() is where that lands.
    paintPhase(v, colors, standingsBefore(v), {
      titleKey: 'standings', showSub: !!v.sub, showNext: false
    });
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
  if (!live.some((r) => r.owed)) return settle(v, live);   // nothing owed: B is already C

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
      r.li.querySelector('.res-pts').textContent = `${r.row.pointsBefore + done} pts`;
    }
    if (k >= 1) { clearInterval(countTimer); countTimer = null; settle(v, live); }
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

// The last point has landed: the order is final, so the board can now say what
// it is. The spent "+0" empties rather than resting on a figure that reads as
// "scored nothing" for the rest of the intermission.
function settle(v, live) {
  const root = el('results');
  root.classList.toggle('is-podium', v.podium);
  if (v.podium) {
    const winner = live.find(r => r.row.medal === 1);
    const box = el('results-feature');
    if (winner) showWinner(box, winner.row.name);
    else box.replaceChildren();
    const count = live.filter(r => !r.row.medal).length;
    root.classList.toggle('is-crowded', count > 6);
  }
  el('results-title').textContent = TITLE_COPY[v.titleKey](v);
  el('results-sub').classList.toggle('is-held', !v.intermission);
  paintNext(v, true);
  for (const r of live) {
    // The glide temporarily positions a row relative to its old slot. The
    // podium establishes a new containing block for its three steps.
    r.li.style.position = '';
    r.li.style.zIndex = '';
    r.li.style.transition = '';
    r.li.classList.remove('is-medal-1', 'is-medal-2', 'is-medal-3');
    if (r.row.medal) {
      r.li.classList.add(`is-medal-${r.row.medal}`);
      r.li.querySelector('img')?.remove();
      r.li.prepend(carImage(modelFor(v, r.row), r.row.medal === 2));
    }
    if (r.row.kind === 'joining') continue;   // "Next race" is still true here
    // The gain retires: it would otherwise rest on "+0", which reads as "scored
    // nothing" on a board that stays up for the rest of the intermission. Only
    // the gain — the lap time went at the CUT, when the board stopped being
    // about the race, and its cell has been standing empty ever since.
    const gain = r.li.querySelector('.res-gain');
    if (gain) gain.classList.add('is-spent');
  }
  // The cup is now told. Anything waiting on it — the phones — can say so too.
  const done = settledCb; settledCb = null;
  if (done) done();
}
