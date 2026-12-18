// Mode picker UI — ONE grid of tiles, one per race the host can start: the five
// cups (each runs its four tracks back-to-back as a Grand Prix) and then the
// three random runs — the World Tour, a fixed card, or endless. Tap a tile, tap
// Start; there is nothing to open and nothing to drill into.
//
// It used to be a two-column browser: a list of cups on the left and a detail
// panel on the right offering the four tracks inside the open cup as EXACT
// single-race picks. The exact pick is gone and the panel went with it. The
// phone is a controller — it is held at arm's length, in a room where the
// interesting screen is the television — and a browse-then-choose page is more
// page than that hand has any use for. What a cup runs is the cup's business,
// and the TV shows it.
//
// Rendered from the schematic catalog in the display's retained LOBBY_UPDATE snapshot (each entry carries
// its cup + a top-down SVG path; see native/libttp-track/ttp/schematic.h). Only the HOST
// picks, so `canPick` gates the taps — read-only rendering is for the gallery.

import { cupImage } from './pitPass.js';

const SVGNS = 'http://www.w3.org/2000/svg';

// Each cup owns a COLOUR, worn on its tile's band (BAND_TINT below). The pick is
// marked the way the car page marks it, by washing the whole tile, here in the
// cup's own colour (.mode-opt--mine), so the two pages speak one language.
//
// These are authored, not derived. They started life pulled from each biome's first
// horizon-hill colour — the same source the 3D world themes from — on the theory that
// the two surfaces then couldn't drift. That theory broke on two of five cups: those
// colours are chosen for their job on a 3D horizon, not for legibility as pale paper.
// Snow's is #EEF4F9, white in all but name, invisible on paper at any strength.
// Playroom's is #E66A5A, hot enough that any pale wash of it lands on chrome pink,
// which the theme vetoes. Clamping the pair into range took a saturation floor and a
// lightness cap, and *still* left playroom pink and nearly on top of canyon — two
// hacks to launder colours that were never meant for this job. So we author five
// instead, one per cup, each the paper-legible relative of what that biome looks like:
//
// EXPORTED, AND CODEGEN'D. This file is the AUTHORED source and stays so: the
// PHONE imports it and a phone has no wasm, so these cannot come from the ABI at
// runtime. But a native shell has no way to reach a JS module either, so
// `scripts/gen-track-defs-header.mjs` carries this table into `track_defs.h` and
// `ttp_ui_catalogue_json` hands each cup its colour — the same relationship
// `protocol.h` has with `protocol.js`. `tests/ui-model.test.js` is the drift
// gate, being the one place that can see the table and the wasm at once.
//
// Before that, the first TV shell simply retyped all five, under a comment
// saying nothing in the tree watched the two lists. It was right.
export const CUP_COLOR = {
  beach:    '#E0C070',  // wet sand
  snow:     '#7FB2DC',  // ice blue — the biome's own white can't survive a paper mix
  backyard: '#7FBF63',  // lawn green
  canyon:   '#C4713F',  // terracotta: dark and dull, where playroom's orange is bright
  // The biome's orange plastic deck. It lands near canyon's hue, which would matter if
  // the two were ever side by side — but only the picked cup is coloured at all, so no
  // two cup colours are ever on screen together. Brightness still separates them for
  // the one surface that does show them in sequence (the display's cup slot).
  rooftop:  '#F5842B'
};
// The cups that stay free for good. During launch no cup costs anything, and
// each open one NOT in this list wears a "Free now" tab, so the later one-time
// unlock is no surprise. The tab goes when the unlock ships.
const FREE_CUPS = ['beach'];

// Cup-less catalogue: the old default green. Exported for the same reason.
export const CUP_COLOR_FALLBACK = CUP_COLOR.backyard;
// Random belongs to no cup, so it has no colour to turn up — a warm grey stands in,
// which is honest: "any biome" isn't one of them.
// EXPORTED for the same reason CUP_COLOR is: a native TV shell draws this tile
// too, and it reads the wash back through `ttp_ui_neutral_tint_rgb` rather than
// re-typing the hex. Note it is NOT `CUP_COLOR_FALLBACK` — that one stands in for
// an UNKNOWN cup id and is a cup colour; this one is for a selection that belongs
// to no cup at all. Painting Random with the fallback dressed it in the Backyard
// cup's lawn green, which is the one thing "any biome" must not look like.
export const NEUTRAL_COLOR = '#8C8398';

// The run-length manifest (protocol.js RANDOM_RACES). Read at RENDER time, which
// makes it browser-only by construction — this module is imported by Node too
// (`gen-track-defs-header.mjs` and `tests/ui-model.test.js` read the cup colours
// out of it) and protocol.js is a classic script that publishes onto `window`,
// which those importers do not have. A missing manifest says so rather than
// yielding undefined.
const randomManifest = () => {
  const m = globalThis.RANDOM_RACES;
  if (!m) throw new Error('trackPicker: protocol.js must be loaded before the picker renders');
  return m;
};

// THE THREE RANDOM RUNS, which sit on the grid beside the cups as three tiles of
// their own. `randomRaces: 0` is endless (no last race; only a lobby return ends
// it); any other count is a fixed card drawn up front, which means points, a
// final race and a podium — a Grand Prix out of tracks nobody chose. The World
// Tour draws one track from EVERY unlocked cup, raced in the cups' own
// difficulty order, and carries no knobs at all: `{mode:'tour'}` is the pick.
//
// They were tiles in a PANEL until this pass, behind a single 🎲 Random row: the
// run length was a knob you had to open Random to find, and it sold the
// manifest's MAX as a fourth card beside these three. A length is not a mode,
// and a controller should not have a settings drawer in it — the three shapes
// worth telling apart are "a sampler", "a card" and "forever", and each is now
// one tap from the lobby. MAX went with the drawer; it stays the wire's ceiling
// (protocol.js RANDOM_RACES, clamped in selectModeWalk) and is no longer a
// choice the picker sells.
//
// A FUNCTION, not a const, for the reason `randomManifest` above is one.
//
// THE LENGTH IS THE MANIFEST'S and the label is built from the same number that
// sets it. The card was once a bare `4` here while the pick read
// RANDOM_RACES.DEFAULT — the two ends of one value in ONE file, disagreeing the
// moment the manifest moved.
// No 🎲 in any of it, though these three were one "🎲 Random" row before. The
// tile's trail is the row a cup fills with STARS, and an emoji glyph is taller
// than a star row on every platform that has one — so a dice here lifted the
// name above its neighbours' and the grid read as ragged
// (tests/e2e/lobby-tile-grid.spec.js measures exactly that). It is not needed:
// the grey the other two wear IS "belongs to no cup", single-sourced with the
// display's own unknown-cup chips (NEUTRAL_COLOR), and they sit together.
// The TOUR is the exception and takes no grey: it belongs to every cup rather
// than to none, and wears one band of each instead (tourBands).
const TOUR_LABEL = 'World Tour';
const randomRuns = () => {
  const m = randomManifest();
  return [
    { key: 'tour', label: TOUR_LABEL, sub: 'One per cup', icon: 'globe', pick: { mode: 'tour' } },
    { key: 'card', label: `${m.DEFAULT} Races`, sub: 'Random draw', icon: 'shuffle', pick: { mode: 'random', randomRaces: m.DEFAULT } },
    { key: 'endless', label: 'Endless Run', sub: 'Random draw', icon: 'loop', pick: { mode: 'random', randomRaces: 0 } }
  ];
};

// How much colour a tile's BAND wears; `pct` is how much survives a mix with
// white. One strength for every tile, picked or not: the pick is the tile's
// own wash in your livery (controller.css .mode-opt--mine), so the cup's colour only has
// to name the cup, and a cup is the same colour wherever it appears.
const BAND_TINT = 60;
// The PICKED tile is washed whole in the same colour, a step paler than its
// band so the band still reads on it: the pick is the cup's own colour turned
// up, and the other tiles stay white. A finger on a tile washes it paler
// still in that colour, so the press shows what the pick will be; the pick's
// ring is the colour itself (controller.css, the shared tile rule).
const PICK_TINT = 34;
const PRESS_TINT = 16;
// The schematic's field. Exported, and the one tint here that leaves JS: the
// display's cup slot paints the same minis, and the C++ ui model serves it as
// cupFieldTintPct() — tests/ui-model.test.js pins the two equal.
export const FIELD_TINT = 26;

const towardWhite = (color, pct) => `color-mix(in srgb, ${color} ${pct}%, #fff)`;

// Exported alongside schematicSvg: the display's cup slot tints its minis the same
// way, so the two surfaces can't drift.
export function cupTint(cupId, pct) {
  return towardWhite(CUP_COLOR[cupId] || CUP_COLOR_FALLBACK, pct);
}

// The neutral "no cup" grey as a wash — exported for the display's cup slot,
// whose unknown-cup "?" chips wear it (same single source as the random tiles'
// own fill above, so "belongs to no cup" is one colour everywhere).
export function neutralTint(pct) {
  return towardWhite(NEUTRAL_COLOR, pct);
}

// The World Tour's fill: one BAND PER CUP, in the ladder's own order, raked a
// few degrees off vertical and blended into each other so it reads as one run
// through the ladder rather than as a progress bar. It is the one random run that is not "any biome" — it races one
// draw from every cup — and wearing all five colours is the shortest way to say
// so, next to four tiles each wearing one of them.
//
// Not a new idea: the DISPLAY already renders a tour pick as one "?" chip per
// cup tinted with that cup's colour (native ui_model.cc, PickMode::TOUR), so
// this is the phone saying what the TV says, out of the same CUP_COLOR table.
//
// UNLOCKED cups only, which is what the tour actually races: the authority's cup
// list for it skips a locked cup outright (ttp_net.cc chooserCups — "the tour's
// cup count, and so its race count, falls straight out of this list"), and the
// TV's card filters the same way before drawing its chips (ttp_ui.cc). So the
// band count IS the race count, and opening a cup visibly adds a band. Counting
// the locked one would have the tile promise a race that never runs.
//
// Below two cups there is nothing to band and it falls back to the neutral grey,
// which is also what a phone with a one-cup catalogue should show.
const RAKE = '96deg';
// How much of a band is spent BLENDING into its neighbour rather than holding
// its own colour. Hard stops read as a chart — five cups filed side by side —
// where the tour is one continuous run through all of them, and a soft edge
// says that. It is deliberately small: this is a seam between two colours, not
// a wash over them. Most of every band stays flat, which is what keeps the tile
// countable at arm's length and keeps each cup's colour the one on its own tile
// in the row above; at half a band and up it stops reading as bands at all.
// The one place the theme's flat colour is deliberately not flat.
const BLEND = 0.28;
function tourBands(cupIds, pct) {
  if (cupIds.length < 2) return towardWhite(NEUTRAL_COLOR, pct);
  const step = 100 / cupIds.length;
  const half = (step * BLEND) / 2;   // each boundary blends `half` into both sides
  const stops = cupIds.map((id, i) => {
    // The outer edges do NOT blend — there is nothing beyond them to blend into,
    // and a band that fades at the tile's own border reads as a print error.
    const from = i === 0 ? 0 : i * step + half;
    const to = i === cupIds.length - 1 ? 100 : (i + 1) * step - half;
    return `${cupTint(id, pct)} ${from.toFixed(2)}% ${to.toFixed(2)}%`;
  });
  return `linear-gradient(${RAKE}, ${stops.join(', ')})`;
}

// Build one schematic <svg>: a wide casing path under a narrower road path (the
// toy "track ribbon" look) plus a dot at the start/finish line. `fieldTint` (a CSS
// colour) paints the field behind the ribbon; omit to keep the CSS default.
// Exported: the display's lobby cup slot renders the same minis (renderCupSlot).
export function schematicSvg(svg, fieldTint) {
  const el = document.createElementNS(SVGNS, 'svg');
  el.setAttribute('viewBox', svg.viewBox || '0 0 256 256');
  el.setAttribute('class', 'track-map');
  el.setAttribute('aria-hidden', 'true');
  if (fieldTint) el.style.background = fieldTint;
  if (svg.d) {
    const casing = document.createElementNS(SVGNS, 'path');
    casing.setAttribute('d', svg.d);
    casing.setAttribute('class', 'track-map__casing');
    const road = document.createElementNS(SVGNS, 'path');
    road.setAttribute('d', svg.d);
    road.setAttribute('class', 'track-map__road');
    el.appendChild(casing);
    el.appendChild(road);
    if (svg.start) {
      const dot = document.createElementNS(SVGNS, 'circle');
      dot.setAttribute('cx', svg.start.x);
      dot.setAttribute('cy', svg.start.y);
      // No `r` here: `.track-map__start` sets it from --track-map-start-r, so
      // the radius comes from the same place the strokes do (theme.css).
      dot.setAttribute('class', 'track-map__start');
      el.appendChild(dot);
    }
  }
  return el;
}

// The couch's star badge — a row of `max` die-cut stars, `n` of them earned.
// Shared with the display's lobby (theme.css owns the look; stars are RED —
// amber is vetoed in chrome and celebration is red).
export function starRow(n, max = 3) {
  const row = document.createElement('span');
  row.className = 'starrow';
  row.setAttribute('aria-label', `${n} of ${max} stars`);
  for (let i = 0; i < max; i++) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'star' + (i < n ? '' : ' star--off'));
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', 'M12 2.6l2.8 5.9 6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3 1.2-6.3L2.9 9.3l6.3-.8z');
    s.appendChild(p);
    row.appendChild(s);
  }
  return row;
}

// "★ n/of": the couch's star total, or a locked cup's unlock progress (both
// counted in stars). One drawn star, not a row of them — the counts run past 3.
export function starCount(n, of) {
  const s = document.createElement('span');
  s.className = 'starcount';
  s.setAttribute('aria-label', `${n} of ${of} stars`);
  const star = starRow(1, 1);
  star.removeAttribute('aria-label');
  star.setAttribute('aria-hidden', 'true');
  s.append(star, `${n}/${of}`);
  return s;
}

// A drawn padlock (no emoji: platform lock glyphs are coloured and clash with
// the sticker ink). Shared with the display's shelf, like starRow.
export function lockGlyph() {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'lock-glyph');
  s.setAttribute('aria-hidden', 'true');
  const shackle = document.createElementNS(SVGNS, 'path');
  shackle.setAttribute('d', 'M7 11V8a5 5 0 0 1 10 0v3');
  const body = document.createElementNS(SVGNS, 'rect');
  body.setAttribute('x', '5'); body.setAttribute('y', '10.5');
  body.setAttribute('width', '14'); body.setAttribute('height', '10.5');
  body.setAttribute('rx', '2.6');
  s.appendChild(shackle);
  s.appendChild(body);
  return s;
}

// The BAND's picture: white line drawings on the cup's colour. A cup draws its
// own four circuits (their casings alone, so they read as icons rather than as
// maps); a random run draws its shape; a locked cup its padlock. A band with
// nothing on it read as a loading placeholder.
const ICONS = {
  globe: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z', 'M3.5 12h17', 'M12 3.5c3.5 3 3.5 14 0 17', 'M12 3.5c-3.5 3-3.5 14 0 17'],
  shuffle: ['M3 7h4l10 10h4', 'M3 17h4L17 7h4', 'M18.5 4.5L21 7l-2.5 2.5', 'M18.5 14.5L21 17l-2.5 2.5'],
  loop: ['M12 12c-3-4.5-9-4.5-9 0s6 4.5 9 0s9-4.5 9 0s-6 4.5-9 0z'],
  lock: ['M7 11V8a5 5 0 0 1 10 0v3', 'M5.5 11h13v9.5h-13z']
};
function bandIcon(name) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'mode-opt__icon');
  s.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  }
  return s;
}
// The art sits in a wrapper of its own because the band is a size container
// (controller.css): only a DESCENDANT can be laid out by the band's shape.
function buildBand({ maps, icon }) {
  const band = document.createElement('span');
  band.className = 'mode-opt__band';
  const art = document.createElement('span');
  art.className = 'mode-opt__art';
  if (maps) for (const svg of maps) art.appendChild(schematicSvg(svg));
  else art.appendChild(bandIcon(icon));
  band.appendChild(art);
  return band;
}

// One TILE of the grid: its band, the name under it, and its trail (stars for a cup, the run's
// shape for a random tile, unlock progress in stars for a locked cup).
//
// Split into BUILD and DRESS on purpose. The whole picker used to be rebuilt
// from scratch on every render, which meant the tile you were pressing was
// destroyed by its own tap — the :active press never got to play, so the cups
// were the one control on the page that did not answer a touch. Now the tiles
// are built once per catalogue and re-dressed in place, exactly as the car
// strip does it (shared/carPicker.js), so the element you press outlives the
// press.
function buildTile({ key, label, locked, maps, icon, freeNow }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mode-opt';
  btn.setAttribute('aria-label', label);
  btn.dataset.mode = key;
  btn.classList.toggle('mode-opt--run', !!icon);
  const model = maps && cupImage(key);
  const band = buildBand({ maps: model ? [] : maps, icon: locked ? 'lock' : icon });
  if (model) band.querySelector('.mode-opt__art').appendChild(model);
  btn.appendChild(band);
  if (locked) {
    btn.appendChild(lockGlyph());
    btn.setAttribute('aria-haspopup', 'dialog');   // it opens the stars popup
  }
  // ONE line, ellipsised: the band above is what gives every tile the same
  // shape, so the name no longer has to be set as two lines to keep the grid
  // straight (tests/e2e/lobby-tile-grid.spec.js measures it).
  const lab = document.createElement('span');
  lab.className = 'mode-opt__name';
  lab.textContent = label;
  btn.appendChild(lab);
  if (freeNow) {
    const tab = document.createElement('span');
    tab.className = 'pill mode-opt__tab';
    tab.id = `free-now-${key}`;
    tab.textContent = 'Free now';
    btn.appendChild(tab);
    // The aria-label names the cup alone, so the tab is read as its description.
    btn.setAttribute('aria-describedby', tab.id);
  }
  return btn;
}

// Everything that changes without changing the tile's SHAPE: which mark it
// wears, what its trail says, and what a tap does. `mine` marks the current pick
// with its own colour.
function dressTile(btn, { trail, locked, mine, tint, wash, press, color, canPick, onTap }) {
  btn.classList.toggle('mode-opt--mine', !!mine);
  btn.classList.toggle('mode-opt--locked', !!locked);
  // EVERY tile's band wears its cup's colour, so the grid reads as the ladder
  // it is. A locked cup takes no colour at all: it is not a choice.
  btn.querySelector('.mode-opt__band').style.background = locked ? '' : tint || '';
  // Carried on every tile: the press wears --tile-press, the pick the wash and
  // a ring of --tile-c (controller.css, the shared tile rule).
  btn.style.setProperty('--tile-wash', wash || '');
  btn.style.setProperty('--tile-press', press || '');
  btn.style.setProperty('--tile-c', color || '');
  if (mine) btn.setAttribute('aria-current', 'true');
  else btn.removeAttribute('aria-current');
  btn.disabled = !canPick;
  // The padlock rides INSIDE the trail, not beside it: the tile centres its
  // content, and a padlock in a column of its own centred the count without it.
  // It is built once (buildTile) and re-homed here, because the trail element
  // itself is replaced on every dress.
  const old = btn.querySelector('.starrow, .mode-opt__sub');
  const lock = btn.querySelector('.lock-glyph');   // may be inside `old`
  if (old) old.remove();
  if (trail) {
    if (lock) trail.insertBefore(lock, trail.firstChild);
    btn.appendChild(trail);
  } else if (lock) btn.appendChild(lock);
  btn.onclick = (canPick && onTap) ? onTap : null;
}

const subSpan = (text) => {
  const s = document.createElement('span');
  s.className = 'mode-opt__sub';
  s.textContent = text;
  return s;
};
const lockTrail = (done, need) => {
  const s = subSpan('');
  s.appendChild(starCount(done, need));
  return s;
};

// What a star is worth, one row per tier. Shared by the stars popup's two
// renderers (the live page and the gallery).
const STAR_RULES = [[1, 'Finish the Grand Prix'], [2, 'Finish in the top 3'], [3, 'Win the cup']];

// Fill the stars popup from the snapshot's `progress` and the track catalogue:
// the couch's count, the three tiers, and while a cup is locked, what opens it.
// Every number is the engine's; the catalogue only lends the locked cup a name.
export function renderStarsCard({ countEl, rulesEl, unlockEl, progress, catalog }) {
  const total = (progress && progress.stars) || { earned: 0, total: 0 };
  countEl.textContent = `${total.earned} of ${total.total} collected`;
  rulesEl.textContent = '';
  for (const [n, text] of STAR_RULES) {
    const li = document.createElement('li');
    li.appendChild(starRow(n));
    const t = document.createElement('span');
    t.textContent = text;
    li.appendChild(t);
    rulesEl.appendChild(li);
  }
  const locked = ((progress && progress.cups) || []).find((c) => c.locked);
  unlockEl.classList.toggle('hidden', !locked);
  const art = document.getElementById('stars-art');
  if (art) art.replaceChildren(cupImage(locked?.id || progress?.cups?.[0]?.id || 'beach') || '');
  if (!locked) return;
  const entry = (catalog || []).find((t) => t.cup === locked.id);
  const name = (entry && entry.cupName) || locked.id;
  unlockEl.textContent = `Collect ${locked.unlockNeed || 0} stars to unlock the ${name}.`;
}

// Render the picker into `gridEl` — ONE grid of tiles, nothing under it. Each
// tile is a race the host can start: the cups in ladder order (each runs its own
// 4-race Grand Prix, the locked one in place and unpickable), then the three
// random runs.
//   keyEl     : where the star count goes — the page's top ribbon
//   catalog   : [{ id, name, svg, cup, cupName, cupDifficulty }] (from the display)
//   progress  : the snapshot's progress key — {cups:[{id,stars,locked,
//               unlockDone?,unlockNeed?}], stars:{earned,total}} | null (absent = a
//               fresh couch drawn starless and nothing locked phone-side; the
//               display enforces the real lock either way)
//   selection : {mode:'cup'|'random'|'tour', cupId?, randomRaces?} | null
//   canPick   : whether taps are live (host only)
//   onStarsInfo: () => void — the star count was tapped (open the stars popup)
//   onPickMode: ({mode, cupId?, randomRaces?}) => void — every random-family tap
//               fires, same pick or not: each one deals fresh track(s) on the
//               display, so don't filter them.
export function buildModePicker({ gridEl, keyEl, catalog, progress, selection,
                                  canPick, onPickMode, onStarsInfo }) {
  if (!gridEl) return;
  // This runs on EVERY room snapshot push (any player's car pick or ready
  // toggle re-renders the host's lobby), so skip when nothing it renders
  // changed. By value: the snapshot re-sends the catalogue as a fresh object
  // each push. Same signature-guard idiom as buildCarPicker.
  const sig = JSON.stringify([catalog, progress, selection, !!canPick]);
  if (gridEl.dataset.sig === sig) return;
  gridEl.dataset.sig = sig;
  // NOTHING here is torn down and rebuilt. Keeping the pressed ELEMENT alive was
  // not enough: the tiles used to be carried across a `gridEl.innerHTML = ''`,
  // and that momentary DETACH cancels the running :active transition outright —
  // measurably, the tile emitted transitionstart then transitioncancel and never
  // restarted, so a tap on a cup was the one tap on this page that answered
  // nothing. The grid and the foot now stay attached across every render.
  //
  // The general rule this is an instance of: a re-render is driven by a room
  // snapshot arriving, which is to say by the network, at a moment the player's
  // finger is on the glass. So a render may only ever DRESS what is already
  // there. Rebuilding is a visible interruption of the player's own input.
  const list = catalog || [];
  const sel = selection || {};
  const pick = (m) => onPickMode && onPickMode(m);

  // Group by cup, preserving the catalog's (cup-ordered) sequence. A track with
  // no cup cannot be raced from here at all — the exact-track pick was this
  // picker's only way to name one, and every shipped track belongs to a cup.
  const groups = [];
  const byCup = new Map();
  for (const t of list) {
    if (!t.cup) continue;
    let g = byCup.get(t.cup);
    if (!g) { g = { id: t.cup, name: t.cupName || t.cup, items: [] }; byCup.set(t.cup, g); groups.push(g); }
    g.items.push(t);
  }

  // The couch's progression, absent-tolerant: a fresh couch draws starless.
  const progressCups = (progress && progress.cups) || [];
  const progressOf = (id) => progressCups.find((c) => c.id === id) || null;
  const lockedOf = (id) => { const p = progressOf(id); return !!(p && p.locked); };
  const starsOf = (id) => { const p = progressOf(id); return p ? p.stars : 0; };

  // The length a random pick is CURRENTLY at. A selection with no length at all
  // (a phone whose stored pick predates them) takes the default, so 0 has to be
  // tested for rather than falsy-checked — it's endless, not "unset".
  const randomRaces = Number.isInteger(sel.randomRaces) ? sel.randomRaces : randomManifest().DEFAULT;

  // ---- the tiles --------------------------------------------------------------
  // Descriptors first, DOM second: the tiles' shape (how many, what they are
  // called, which is locked) is what decides whether the grid can be reused, and
  // everything else is dressing applied to whatever is already there.
  const tiles = groups.map((g) => {
    const locked = lockedOf(g.id);
    const p = progressOf(g.id);
    return {
      key: g.id, label: g.name, locked,
      maps: g.items.map((t) => t.svg).filter(Boolean),
      // A locked tile trails its unlock progress; an open one its stars.
      trail: () => (locked ? lockTrail((p && p.unlockDone) || 0, (p && p.unlockNeed) || 0)
        : starRow(starsOf(g.id))),
      mine: !locked && sel.mode === 'cup' && sel.cupId === g.id,
      freeNow: !locked && !FREE_CUPS.includes(g.id),
      tint: cupTint(g.id, BAND_TINT),
      wash: cupTint(g.id, PICK_TINT),
      press: cupTint(g.id, PRESS_TINT),
      color: cupTint(g.id, 100),
      // A locked cup is not a choice, but it is the tile a curious player taps:
      // it opens the stars popup, which says what unlocks it. It never picks.
      onTap: locked ? onStarsInfo : () => pick({ mode: 'cup', cupId: g.id })
    };
  });
  // The random runs sit AFTER the cups: the cups are the game's own ladder and
  // read in difficulty order, so anything in front of them cut that order in
  // half. Last, they read as what they are — what you reach for once the named
  // cups aren't what you want.
  // The tour's own colour is every OPEN cup's, so it needs the ladder the cup
  // tiles above were just built from.
  const openCups = groups.filter((g) => !lockedOf(g.id)).map((g) => g.id);
  for (const r of randomRuns()) {
    const tour = r.key === 'tour';
    tiles.push({
      key: r.key, label: r.label, locked: false, icon: r.icon,
      trail: () => subSpan(r.sub),
      // The endless tile owns length 0 and the card tile owns every other
      // length, rather than the card matching its own number: the display
      // clamps to the manifest's ceiling and could echo a length no tile sells,
      // and an unmarked grid is worse than a tile whose label rounds.
      mine: r.key === 'tour' ? sel.mode === 'tour'
        : sel.mode === 'random' && (r.key === 'endless' ? randomRaces === 0 : randomRaces !== 0),
      // Belonging to no cup, they have no colour of their own: a neutral grey
      // stands in. The tour belongs to all of them instead, and wears one band
      // of each.
      tint: tour ? tourBands(openCups, BAND_TINT) : towardWhite(NEUTRAL_COLOR, 22),
      wash: tour ? tourBands(openCups, PICK_TINT) : towardWhite(NEUTRAL_COLOR, PICK_TINT),
      press: tour ? tourBands(openCups, PRESS_TINT) : towardWhite(NEUTRAL_COLOR, PRESS_TINT),
      color: NEUTRAL_COLOR,
      // Not filtered on the same pick: every random-family tap deals fresh
      // track(s) on the display, which is the whole gesture.
      onTap: () => pick({ ...r.pick })
    });
  }

  // Reuse the existing tiles whenever their shape is unchanged — which is every
  // render that is only a pick moving, i.e. every render a TAP causes. That is
  // what lets the pressed tile outlive its own press.
  const gridSig = JSON.stringify(tiles.map((t) => [t.key, t.label, t.locked]));
  let grid = gridEl.querySelector('.racelist');
  if (!grid || grid.dataset.sig !== gridSig) {
    const fresh = document.createElement('div');
    fresh.className = 'racelist';
    fresh.dataset.sig = gridSig;
    for (const t of tiles) fresh.appendChild(buildTile(t));
    if (grid) gridEl.replaceChild(fresh, grid); else gridEl.insertBefore(fresh, gridEl.firstChild);
    grid = fresh;
  }
  tiles.forEach((t, i) => dressTile(grid.children[i], { ...t, trail: t.trail(), canPick }));

  // ---- the star count ---------------------------------------------------------
  // The couch's "X/Y" in the page's top ribbon, and the ONLY star copy on the
  // page: tapping it opens the popup that explains the tiers and the unlock.
  // (A finish / top 3 / win key used to sit beside it, and the count read as
  // part of the key.) Built once and re-dressed, like the tiles, so a snapshot
  // landing under the finger never cancels its press.
  const summary = document.getElementById('pick-summary');
  if (summary) {
    const group = sel.mode === 'cup' && byCup.get(sel.cupId);
    summary.replaceChildren();
    if (group) {
      for (const track of group.items) {
        if (track.svg) summary.appendChild(schematicSvg(track.svg));
      }
      summary.append(group.items.length + ' races');
    } else if (sel.mode === 'tour') summary.textContent = 'One race per unlocked cup';
    else if (sel.mode === 'random') summary.textContent = randomRaces ? randomRaces + ' random races' : 'Race until you stop';
  }
  if (!keyEl) return;
  const total = progress && progress.stars;
  let chip = keyEl.querySelector('.race-key__total');
  if (!total) { if (chip) chip.remove(); return; }
  if (!chip) {
    chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'icon-btn race-key__total';
    chip.setAttribute('aria-haspopup', 'dialog');
    keyEl.appendChild(chip);
  }
  chip.textContent = '';
  chip.appendChild(starCount(total.earned, total.total));
  chip.onclick = onStarsInfo || null;
}
