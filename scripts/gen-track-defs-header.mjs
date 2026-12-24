// Codegen: emits native/libttp-track/generated/track_defs.h from the shipped
// track catalogue (public/shared/tracks.js — TRACKS, TRACK_LIST's source) plus
// the dev-only surfaces (public/shared/devTracks.js). This is the transport layer
// for the C++ TrackBuilder: the descriptor data is carried into C++ as PODs, and
// the native builder is the ONLY builder — nothing in the browser integrates a
// track any more.
//
// TWO COUNTS, and the difference matters. TTP_TRACK_COUNT is the SHIPPED
// catalogue, and every sweep is defined over it: catalogue_sweep races exactly
// those, probe_cli reports a row per those, trackbuilder_check diffs those
// against the 20-row frozen corpus. TTP_TRACK_TOTAL adds the dev tracks on the
// end — only id LOOKUP (find_track_def) scans that far, so `?solo&track=gym`
// resolves without a dev range ever leaking into a conformance sweep or a
// player-visible list.
//
// Design:
//   - Doubles are emitted as C++ hex-float literals, which name a binary64 value
//     exactly, so no decimal formatting/parsing sits on either side of the port
//     and the header is byte-stable across re-runs. They are also constant
//     expressions, which is what lets the tables be `constexpr`.
//   - Field PRESENCE is preserved wherever the JS distinguishes absent from 0:
//       * furniture `radius`  — `radius != null ? radius : roadWidth*FRAC`  → hasRadius flag
//       * segment  `width`    — `w == null ? default : (array ? taper : w)`  → widthKind {0,1,2}
//       * segment  `over`     — `over === false ? -1 : 1`                     → over bool (default true)
//       * waypoint `w`        — `w || trackWidth`                            → 0 sentinel means absent
//     Everything else the builder reads with `x || default` (rise/bank/roll/drift/
//     angle/lat/y) is absent-equals-0, so a plain 0 is faithful.
//   - FAILS LOUDLY on any descriptor/segment/waypoint/furniture key it does not
//     recognise: shape drift must break codegen, never silently drop data.
//
// Deterministic: iterates Object.keys(TRACKS) then Object.keys(DEV_TRACKS)
// (insertion order — the catalogue half in the exact order
// scripts/gen-trackbuilder-corpus.mjs walks), emits nothing machine-varying.
// Check the output in.
//
// Usage: node scripts/gen-track-defs-header.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRACKS, CUPS, SET_GROUND } from '../public/shared/tracks.js';
// The cup PAPER COLOURS. Authored in the picker because the PHONE imports that
// file and a phone has no wasm to ask; carried across here so a native shell
// does not retype five hex literals (the first one did). trackPicker.js has no
// imports of its own, so reading it from Node costs nothing.
import { CUP_COLOR, CUP_COLOR_FALLBACK, NEUTRAL_COLOR, FIELD_TINT } from '../public/shared/trackPicker.js';
import { DEV_TRACKS } from '../public/shared/devTracks.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'native/libttp-track/generated/track_defs.h');

const ROAD_WIDTH = 2.5; // TrackBuilder ROAD_WIDTH — the descriptor-width fallback.

// Track id -> cup id. Not builder input: it is the tag the BIOME resolves from
// (native/libttp-runtime/ttp/theme.h), and cup membership is authored in CUPS,
// so carrying it across here keeps one source for it. A dev-only track belongs
// to no cup and emits nullptr, which resolves to the grass fallback.
// "#E0C070" -> 0xE0C070. Refuses anything else rather than emitting a 0 that
// would render as black and read as a deliberate choice.
const hexColor = (css) => {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(css).trim());
  if (!m) fail(`cup colour ${JSON.stringify(css)} is not a #RRGGBB literal`);
  return `0x${m[1].toUpperCase()}`;
};

const CUP_OF = {};
for (const c of CUPS) for (const id of c.tracks) CUP_OF[id] = c.id;

// ---- exact double -> C++ hex-float literal ----
// A hex float (0x1.<52-bit mantissa>p<exp>) names the binary64 value EXACTLY —
// no decimal formatting or parsing on either side, same guarantee the old uint64
// bit patterns gave. Unlike those, it is a constant expression, so the tables
// below are `constexpr` and land in the data segment. Fed through a memcpy-based
// bit_cast helper they could not be, and the wasm materialised all 6665 doubles
// at startup: __wasm_call_ctors was 92,534 instructions, a third of the module.
const view = new DataView(new ArrayBuffer(8));
const D = (x) => {
  if (Number.isNaN(x) || !Number.isFinite(x)) fail(`non-finite track constant ${x}`);
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const sign = (bits >> 63n) === 1n ? '-' : '';
  const exp = Number((bits >> 52n) & 0x7ffn);
  const mant = bits & 0xfffffffffffffn;
  if (exp === 0 && mant === 0n) return `${sign}0x0p+0`;             // ±0
  // Subnormals carry an implicit leading 0 and a fixed exponent; normals a 1.
  const lead = exp === 0 ? '0' : '1';
  const e = exp === 0 ? -1022 : exp - 1023;
  const frac = mant.toString(16).padStart(13, '0').replace(/0+$/, '');
  return `${sign}0x${lead}${frac ? '.' + frac : ''}p${e >= 0 ? '+' : ''}${e}`;
};
const B = (v) => (v ? 'true' : 'false');

const fail = (msg) => { throw new Error(`gen-track-defs-header: ${msg}`); };
const checkKeys = (obj, allowed, what) => {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(`unrecognised ${what} key "${k}" (allowed: ${allowed.join(', ')})`);
};

// ---- segments ----
const SEG_KEYS = ['kind', 'length', 'radius', 'angle', 'rise', 'bank', 'roll', 'width', 'pillars', 'over', 'drift', 'grade'];
function segInit(seg) {
  checkKeys(seg, SEG_KEYS, 'segment');
  let kindEnum;
  if (seg.kind === 'straight') kindEnum = 'SegKind::Straight';
  else if (seg.kind === 'arc') kindEnum = 'SegKind::Arc';
  else if (seg.kind === 'loop') kindEnum = 'SegKind::Loop';
  else fail(`unknown segment kind "${seg.kind}"`);
  // width: null -> default (0), number -> scalar (1), [a,b] -> taper (2)
  let widthKind = 0, w0 = 0, w1 = 0;
  if (seg.width != null) {
    if (Array.isArray(seg.width)) {
      if (seg.width.length !== 2) fail(`segment width array must have 2 entries, got ${seg.width.length}`);
      widthKind = 2; w0 = seg.width[0]; w1 = seg.width[1];
    } else if (typeof seg.width === 'number') { widthKind = 1; w0 = seg.width; }
    else fail(`segment width must be a number or [a,b], got ${typeof seg.width}`);
  }
  if (seg.grade && !((seg.kind === 'straight' || seg.kind === 'arc') && Array.isArray(seg.grade) && seg.grade.length === 2)) {
    fail('segment grade must be [in, out] on a straight or arc');
  }
  const over = !(seg.over === false); // over===false -> vert -1; default up
  // Field order MUST match SegDef in trackbuilder.h.
  return `{ ${kindEnum}, ${D(seg.length || 0)}, ${D(seg.radius || 0)}, ${D(seg.angle || 0)}, `
    + `${D(seg.rise || 0)}, ${D(seg.bank || 0)}, ${D(seg.roll || 0)}, ${D(seg.drift || 0)}, `
    + `${B(over)}, ${widthKind}, ${D(w0)}, ${D(w1)}, ${B(!!seg.pillars)}, `
    + `${B(!!seg.grade)}, ${D(seg.grade ? seg.grade[0] : 0)}, ${D(seg.grade ? seg.grade[1] : 0)} }`;
}

// ---- waypoints ----
const WPT_KEYS = ['x', 'z', 'y', 'w', 'bank', 'bridge'];
function wptInit(w) {
  checkKeys(w, WPT_KEYS, 'waypoint');
  if (typeof w.x !== 'number' || typeof w.z !== 'number') fail('waypoint needs numeric x,z');
  // Field order MUST match WptDef: x, z, y, w, bank, bridge.
  return `{ ${D(w.x)}, ${D(w.z)}, ${D(w.y || 0)}, ${D(w.w || 0)}, ${D(w.bank || 0)}, ${B(!!w.bridge)} }`;
}

// ---- furniture (oils allow a renderer-only `cones`, others don't) ----
function furnInit(f, allowCones) {
  checkKeys(f, allowCones ? ['u', 'lat', 'radius', 'cones'] : ['u', 'lat', 'radius'], 'furniture');
  if (typeof f.u !== 'number') fail('furniture needs numeric u');
  if (f.cones !== undefined) fail('furniture carries `cones` — the C++ hazard port does not serialize cones yet; extend Hazard + hexJson before shipping a coned oil');
  const hasR = f.radius != null;
  if (hasR && typeof f.radius !== 'number') fail(`furniture radius must be a number, got ${typeof f.radius}`);
  // Field order MUST match FurnDef: u, lat, hasRadius, radius.
  return `{ ${D(f.u)}, ${D(f.lat || 0)}, ${B(hasR)}, ${D(hasR ? f.radius : 0)} }`;
}
// A kicker spans the road, so it is a position and nothing else.
function kickerInit(f) {
  checkKeys(f, ['u'], 'kicker');
  if (typeof f.u !== 'number') fail('kicker needs numeric u');
  return `{ ${D(f.u)}, ${D(0)}, false, ${D(0)} }`;
}
function bananaInit(f) {
  checkKeys(f, ['u', 'lat'], 'banana');
  if (typeof f.u !== 'number') fail('banana needs numeric u');
  return `{ ${D(f.u)}, ${D(f.lat || 0)} }`;
}

// ---- descriptor ----
const DESC_KEYS = ['name', 'waypoints', 'segments', 'startU', 'width', 'sand', 'sandOff', 'oils', 'pads', 'boxes', 'poles', 'bananas', 'kickers', 'set', 'land'];

// ---- set pieces (renderer-only: the builder never reads them) ----
// `model` names a GLB under public/assets/toycar that scripts/gen-set-prototypes.mjs
// built; the rest place it. Absent yaw/y read 0 and absent scale reads 1, so
// a plain 0 would not be faithful for scale — it is carried as authored.
// `lite: false` keeps a piece off the lite tier (Android TV) altogether; a
// piece that brings its own ground (SET_GROUND) cannot, since that ground is
// anchored on it.
// `look` keeps a piece to one REVIEW LOOK (ttp_display_review_look): an option
// shown to the user to compare, never in the shipped world until picked.
const SET_KEYS = ['model', 'u', 'lat', 'yaw', 'y', 'scale', 'lite', 'look'];
const lookOf = (v, where) => {
  if (v == null) return '';
  if (typeof v !== 'string' || !/^[a-z0-9-]+$/.test(v)) fail(`${where}: look ${JSON.stringify(v)} must be a review look's name`);
  return `, ${JSON.stringify(v)}`;
};
function setInit(p) {
  checkKeys(p, SET_KEYS, 'set piece');
  if (typeof p.model !== 'string' || !/^[a-z0-9-]+$/.test(p.model)) fail(`set piece model ${JSON.stringify(p.model)} is not a GLB base name`);
  if (!fs.existsSync(path.join(ROOT, 'public/assets/toycar', `${p.model}.glb`))) fail(`set piece model "${p.model}" has no public/assets/toycar/${p.model}.glb`);
  if (typeof p.u !== 'number' || p.u < 0 || p.u >= 1) fail(`set piece u ${JSON.stringify(p.u)} must be a number in [0, 1)`);
  if (p.scale != null && !(p.scale > 0)) fail(`set piece scale ${JSON.stringify(p.scale)} must be positive`);
  if (p.lite != null && p.lite !== false) fail(`set piece lite ${JSON.stringify(p.lite)}: only \`lite: false\` is meaningful`);
  if (p.lite === false && SET_GROUND[p.model]) fail(`set piece "${p.model}" brings its own ground, so it cannot leave the lite tier`);
  if (p.look != null && SET_GROUND[p.model]) fail(`set piece "${p.model}" brings its own ground, so it cannot be a review look's`);
  // Field order MUST match SetDef: model, u, lat, yaw, y, scale, lite, look.
  return `{ ${JSON.stringify(p.model)}, ${D(p.u)}, ${D(p.lat || 0)}, ${D(p.yaw || 0)}, ${D(p.y || 0)}, ${D(p.scale ?? 1)}, ${p.lite === false ? 0 : 1}${lookOf(p.look, 'set piece')} }`;
}

// ---- landforms (renderer-only, like the set) ----
// A track's `land` entries are anchored by u/lat/yaw like a set piece; a set
// piece whose model has a SET_GROUND entry brings that ground with it,
// anchored on the piece itself (its index), since the model was built standing
// on it. Absent numbers read their kind's neutral: r1 = r, h1 = h, the rest 0
// but shape (1), a plain's or paint's fade (8) and tint (0, none).
const LAND_KINDS = { ridge: 0, ring: 1, plain: 2, mound: 3, fan: 4, paint: 5, shore: 6, pond: 7, clear: 8, street: 9, snake: 10, ladder: 11, shed: 12, terrace: 13 };
const LAND_KEYS = ['kind', 'u', 'lat', 'yaw', 'x', 'z', 'len', 'r', 'r1', 'w', 'rz', 'h', 'h1', 'top', 'shape', 'tint', 'near', 'lite', 'look'];
function landInit(l, piece, where) {
  checkKeys(l, LAND_KEYS, where);
  if (!(l.kind in LAND_KINDS)) fail(`${where}: kind ${JSON.stringify(l.kind)} is not one of ${Object.keys(LAND_KINDS).join(', ')}`);
  if (piece < 0 && (typeof l.u !== 'number' || l.u < 0 || l.u >= 1)) fail(`${where}: u ${JSON.stringify(l.u)} must be a number in [0, 1)`);
  if (piece >= 0 && (l.u != null || l.lat != null)) fail(`${where}: a set piece's ground is anchored on the piece; it takes no u/lat (yaw turns it in the piece's frame)`);
  if (piece < 0 && (l.kind === 'mound' || l.kind === 'fan')) fail(`${where}: a ${l.kind} is the ground a set piece was modelled on: it belongs in SET_GROUND`);
  if (l.kind === 'street' && (piece >= 0 || l.lat != null || l.r != null || l.h != null || l.tint != null || !(l.len > 0))) fail(`${where}: a street is the stretch of road through a village, its kerb a low kerbstone: len of road centred on u, nothing else`);
  if ((l.kind === 'snake' || l.kind === 'ladder') && (piece >= 0 || l.lat != null || l.r != null || l.h != null || l.tint != null || !(l.len > 0))) fail(`${where}: a ${l.kind} is the stretch of road that is one of the board's: len of road centred on u, nothing else`);
  if (l.kind === 'clear' && (piece >= 0 || l.h != null || l.tint != null)) fail(`${where}: a clear only keeps the seeded scatter off (r round its spine, len along it): no height or tint, never on a piece`);
  if (l.kind === 'shed' && (piece >= 0 || l.lat != null || l.r != null || l.h != null || l.tint != null || !(l.len > 0))) fail(`${where}: a shed is the stretch of road under a gallery's roof: len of road centred on u, nothing else`);
  if (!['street', 'snake', 'ladder', 'shed'].includes(l.kind) && !(l.r > 0)) fail(`${where}: r must be positive`);
  if (l.r1 != null && !(l.r1 > 0)) fail(`${where}: r1 must be positive (the form's reach at its far end)`);
  if (l.h1 != null && !(l.h1 >= 0)) fail(`${where}: h1 must not be negative (ground never goes below the plain)`);
  if (l.kind === 'pond' && (piece >= 0 || l.h != null)) fail(`${where}: a pond is open water on the plain: len and r (its water), w (the land's fade back), no height, never on a piece`);
  if (!['plain', 'paint', 'shore', 'pond', 'clear', 'street', 'snake', 'ladder', 'shed', 'terrace'].includes(l.kind) && !(l.h > 0)) fail(`${where}: h must be positive (ground never goes below the plain)`);
  if (l.kind === 'terrace' && (piece < 0 || l.tint != null || !(l.h >= 0) || !(l.w > 0))) fail(`${where}: a terrace levels the land under a set piece: h (its level over the piece's base, 0 or more) and w (its fade back to the land round it), no tint, in SET_GROUND`);
  if (l.kind === 'shore' && (piece >= 0 || l.h != null || l.tint != null || !(l.len > 0) || (l.w != null && !(l.w > 0)))) fail(`${where}: a shore brings the sea in to its anchor: len (the shore it holds), r (its fade) and, to let the water in past the road, w (how far inside the road's reach it may come); no height or tint, never on a piece`);
  if (l.kind === 'paint' && (l.h != null || l.tint == null)) fail(`${where}: a paint only colours the ground: a tint and no height`);
  if (l.kind === 'mound' && !(l.r1 > 0 && l.rz > 0)) fail(`${where}: a mound needs r (toward +X), r1 (toward -X) and rz`);
  if (l.kind === 'mound' && l.tint != null) fail(`${where}: a mound takes no tint`);
  if (l.kind === 'ring' && !(l.w > 0)) fail(`${where}: a ring needs its bank's half-width w`);
  if (l.top != null && !(l.top >= 0 && l.top < 1)) fail(`${where}: top must be in [0, 1)`);
  if (l.tint != null && !(Number.isInteger(l.tint) && l.tint > 0 && l.tint <= 0xffffff)) fail(`${where}: tint must be a 0xRRGGBB colour`);
  if (l.near != null && (!['ridge', 'ring'].includes(l.kind) || !(l.near > 0))) fail(`${where}: near (how close past the kerb a flank stands at full height) is a ridge's or ring's, and positive`);
  if (l.lite != null && l.lite !== false) fail(`${where}: lite ${JSON.stringify(l.lite)}: only \`lite: false\` is meaningful`);
  if (l.lite === false && piece >= 0) fail(`${where}: a set piece's ground follows its piece, so it cannot leave the lite tier alone`);
  const n = (v, d = 0) => D(v ?? d);
  const fades = l.kind === 'plain' || l.kind === 'paint' || l.kind === 'pond';
  if (l.look != null && piece >= 0) fail(`${where}: a set piece's ground follows its piece's look`);
  // Field order MUST match LandDef: kind, piece, u, lat, yaw, x, z, len, r, r1, w, rz, h, h1, top, shape, tint, near, lite, look.
  return `{ ${LAND_KINDS[l.kind]}, ${piece}, ${n(l.u)}, ${n(l.lat)}, ${n(l.yaw)}, ${n(l.x)}, ${n(l.z)}, `
    + `${n(l.len)}, ${n(l.r)}, ${n(l.r1, l.r)}, ${n(l.w, fades ? 8 : 0)}, ${n(l.rz)}, `
    + `${n(l.h)}, ${n(l.h1, l.h)}, ${n(l.top)}, ${n(l.shape, 1)}, 0x${(l.tint || 0).toString(16)}u, ${n(l.near)}, ${l.lite === false ? 0 : 1}${lookOf(l.look, where)} }`;
}
for (const [model, list] of Object.entries(SET_GROUND)) {
  if (!fs.existsSync(path.join(ROOT, 'public/assets/toycar', `${model}.glb`))) fail(`SET_GROUND "${model}" has no GLB`);
  if (!Array.isArray(list) || !list.length) fail(`SET_GROUND "${model}" must list its landforms`);
}

const out = [];
out.push('// GENERATED by scripts/gen-track-defs-header.mjs — DO NOT EDIT BY HAND.');
out.push('// Track DEFS for the C++ TrackBuilder, carried as exact hex-float literals so the');
out.push('// tables are constexpr and land in the data segment.');
out.push('// Each is `inline`: a binary links one copy, and a track has one address,');
out.push('// which build_catalogue_track (ttp/race_track.h) keys its memo on.');
out.push('// Regenerate: node scripts/gen-track-defs-header.mjs');
out.push('//');
out.push('// TTP_TRACKS holds the shipped catalogue FIRST, then the dev-only ranges.');
out.push('// Iterate TTP_TRACK_COUNT for anything catalogue-shaped (sweeps, probes, the');
out.push('// frozen conformance corpus); scan TTP_TRACK_TOTAL only to resolve an id.');
out.push('#pragma once');
out.push('');
out.push('#include <cstdint>');
out.push('#include "ttp/trackbuilder.h"');
out.push('');
out.push('namespace ttp {');
out.push('');

const trackIds = Object.keys(TRACKS);
const devIds = Object.keys(DEV_TRACKS);
for (const id of devIds) {
  if (id in TRACKS) fail(`dev track "${id}" shadows a catalogue track id`);
}
const perTrack = [];

for (const id of [...trackIds, ...devIds]) {
  const desc = TRACKS[id] || DEV_TRACKS[id];
  checkKeys(desc, DESC_KEYS, `descriptor "${id}"`);
  const isSpline = Array.isArray(desc.waypoints);
  if (isSpline && Array.isArray(desc.segments)) fail(`track "${id}" has both waypoints and segments`);
  if (!isSpline && !Array.isArray(desc.segments)) fail(`track "${id}" has neither waypoints nor segments`);
  const trackWidth = (desc.width) || ROAD_WIDTH; // (desc && desc.width) || ROAD_WIDTH
  const startU = desc.startU ?? 0;                // opts.startU is never passed by the oracle

  const sym = id.replace(/[^A-Za-z0-9_]/g, '_');
  let segsRef = 'nullptr', nSegs = 0, wptsRef = 'nullptr', nWpts = 0;
  if (isSpline) {
    const arr = desc.waypoints.map(wptInit);
    out.push(`inline constexpr WptDef kW_${sym}[] = {`);
    for (const s of arr) out.push(`  ${s},`);
    out.push('};');
    wptsRef = `kW_${sym}`; nWpts = arr.length;
  } else {
    const arr = desc.segments.map(segInit);
    out.push(`inline constexpr SegDef kS_${sym}[] = {`);
    for (const s of arr) out.push(`  ${s},`);
    out.push('};');
    segsRef = `kS_${sym}`; nSegs = arr.length;
  }

  const emitFurn = (name, list, initFn) => {
    const arr = (list || []).map(initFn);
    if (arr.length === 0) return { ref: 'nullptr', n: 0 };
    out.push(`inline constexpr ${initFn === bananaInit ? 'BananaDef' : 'FurnDef'} k${name}_${sym}[] = {`);
    for (const s of arr) out.push(`  ${s},`);
    out.push('};');
    return { ref: `k${name}_${sym}`, n: arr.length };
  };
  const oils = emitFurn('Oils', desc.oils, (f) => furnInit(f, true));
  const pads = emitFurn('Pads', desc.pads, (f) => furnInit(f, false));
  const boxes = emitFurn('Boxes', desc.boxes, (f) => furnInit(f, false));
  const poles = emitFurn('Poles', desc.poles, (f) => furnInit(f, false));
  const bananas = emitFurn('Bananas', desc.bananas, bananaInit);
  const kickers = emitFurn('Kickers', desc.kickers, kickerInit);
  let offRef = 'nullptr';
  const offs = desc.sandOff || [];
  if (offs.length) {
    for (const o of offs) {
      if (!Array.isArray(o) || o.length !== 2 || !(o[1] > o[0])) fail(`track "${id}" sandOff wants [from, to] pairs`);
    }
    out.push(`inline constexpr SpanDef kSandOff_${sym}[] = {`);
    for (const o of offs) out.push(`  { ${D(o[0])}, ${D(o[1])} },`);
    out.push('};');
    offRef = `kSandOff_${sym}`;
  }
  let setRef = 'nullptr', nSet = 0;
  if (desc.set && desc.set.length) {
    out.push(`inline constexpr SetDef kSet_${sym}[] = {`);
    for (const p of desc.set) out.push(`  ${setInit(p)},`);
    out.push('};');
    setRef = `kSet_${sym}`; nSet = desc.set.length;
  }
  const lands = [];
  (desc.set || []).forEach((p, i) => (SET_GROUND[p.model] || []).forEach((l, k) =>
    lands.push(landInit(l, i, `SET_GROUND "${p.model}"[${k}]`))));
  (desc.land || []).forEach((l, k) => lands.push(landInit(l, -1, `track "${id}" land[${k}]`)));
  let landRef = 'nullptr';
  if (lands.length) {
    out.push(`inline constexpr LandDef kLand_${sym}[] = {`);
    for (const s of lands) out.push(`  ${s},`);
    out.push('};');
    landRef = `kLand_${sym}`;
  }
  out.push('');

  // Field order MUST match TrackDef in trackbuilder.h.
  const cup = CUP_OF[id] ? JSON.stringify(CUP_OF[id]) : 'nullptr';
  perTrack.push(`  { ${JSON.stringify(id)}, ${JSON.stringify(desc.name || id)}, ${cup}, `
    + `${B(isSpline)}, ${segsRef}, ${nSegs}, ${wptsRef}, ${nWpts}, `
    + `${D(trackWidth)}, ${D(desc.sand ?? 0)}, ${offRef}, ${offs.length}, ${D(startU)}, `
    + `${oils.ref}, ${oils.n}, ${pads.ref}, ${pads.n}, ${boxes.ref}, ${boxes.n}, `
    + `${poles.ref}, ${poles.n}, ${bananas.ref}, ${bananas.n}, ${kickers.ref}, ${kickers.n}, ${setRef}, ${nSet}, `
    + `${landRef}, ${lands.length} }`);
}

out.push('inline constexpr TrackDef TTP_TRACKS[] = {');
for (const line of perTrack) out.push(`${line},`);
out.push('};');
out.push('// The shipped catalogue: TTP_TRACKS[0 .. TTP_TRACK_COUNT).');
out.push(`inline constexpr int TTP_TRACK_COUNT = ${trackIds.length};`);
out.push('// Catalogue + the dev-only ranges. Id lookup only — never a sweep bound.');
out.push(`inline constexpr int TTP_TRACK_TOTAL = ${trackIds.length + devIds.length};`);
out.push('');

// ---- the lite tier's own models -------------------------------------------
// A model <m> with a <m>-lite.glb beside it is drawn from that file in the lite
// tier (Android TV): a simpler build of the same thing (scripts/bake-lite.mjs,
// or authored). The full tier is uncapped; this is where the box's cost is cut.
const LITE = fs.readdirSync(path.join(ROOT, 'public/assets/toycar'))
  .filter((f) => f.endsWith('-lite.glb')).map((f) => f.slice(0, -'-lite.glb'.length)).sort();
for (const m of LITE) {
  if (!fs.existsSync(path.join(ROOT, 'public/assets/toycar', `${m}.glb`))) fail(`${m}-lite.glb has no ${m}.glb to stand in for`);
}
out.push('// The models with a lite-tier build (<model>-lite.glb), sorted.');
out.push(`inline constexpr const char* TTP_LITE_MODELS[] = { ${LITE.length ? LITE.map((m) => JSON.stringify(m)).join(', ') : 'nullptr'} };`);
out.push(`inline constexpr int TTP_LITE_MODEL_COUNT = ${LITE.length};`);
out.push('');

// ---- the cups ---------------------------------------------------------------
// CUPS is the catalogue's ORDERING as well as its grouping, and the shipped
// arrangement is what every shell's picker draws. It used to cross the ttp_ui.h
// boundary as ~2 KB of JSON that the browser assembled out of this same file —
// which meant a tvOS shell had to carry its own copy of the cup names and its
// own copy of each cup's difficulty. Carried here for exactly the
// reason `cup` above is: the catalogue is where this is authored, so one source.
out.push('// The shipped CUPS, in the catalogue\'s own order — which IS the difficulty');
out.push('// ladder and the order every picker draws. `difficulty` is authored, 1..5.');
out.push('// `color` is the cup\'s PAPER tint (public/shared/trackPicker.js CUP_COLOR),');
out.push('// packed 0xRRGGBB — the picker\'s surface colour, not the biome\'s.');
for (const c of CUPS) {
  const sym = c.id.replace(/[^A-Za-z0-9]/g, '_');
  out.push(`inline constexpr const char* kCupTracks_${sym}[] = { ${c.tracks.map((t) => JSON.stringify(t)).join(', ')} };`);
}
out.push('inline constexpr CupDef TTP_CUPS[] = {');
for (const c of CUPS) {
  const sym = c.id.replace(/[^A-Za-z0-9]/g, '_');
  // Required rather than defaulted: it picks the cup's bot skill, and a cup
  // that forgot one would race whatever the default happened to be.
  if (!(Number.isInteger(c.difficulty) && c.difficulty >= 1 && c.difficulty <= 5)) {
    fail(`cup "${c.id}" has difficulty ${JSON.stringify(c.difficulty)}; it must be an integer 1..5`);
  }
  // A cup with no authored colour is a build error rather than a silent
  // fallback: the fallback exists for a cup-LESS selection (Random), not for a
  // cup somebody forgot to paint.
  if (!CUP_COLOR[c.id]) fail(`cup "${c.id}" has no CUP_COLOR in public/shared/trackPicker.js`);
  if (!(c.stripSpeed > 0 && c.stripSpeed <= 1)) fail(`cup "${c.id}" needs a stripSpeed in (0, 1]`);
  if (!(c.padHold > 0)) fail(`cup "${c.id}" needs a padHold in seconds`);
  if (!(c.botMistakes >= 1)) fail(`cup "${c.id}" needs a botMistakes of 1 or more`);
  out.push(`  { ${JSON.stringify(c.id)}, ${JSON.stringify(c.name)}, kCupTracks_${sym}, `
    + `${c.tracks.length}, ${c.difficulty}, ${hexColor(CUP_COLOR[c.id])}, ${D(c.stripSpeed)}, ${D(c.padHold)}, ${D(c.botMistakes)} },`);
}
out.push('};');
out.push(`inline constexpr int TTP_CUP_COUNT = ${CUPS.length};`);
out.push('');
out.push('// TWO DIFFERENT ABSENCES, and they wear different colours.');
out.push('//   FALLBACK  an UNKNOWN cup id — a cup colour, standing in for a cup.');
out.push('//   NEUTRAL   a selection that belongs to NO cup (Random). A warm grey,');
out.push('//             because "any biome" must not look like one of them; dressed');
out.push('//             in the fallback it wore the Backyard cup\'s lawn green.');
out.push('// Plus how much of either survives the mix with white on a schematic');
out.push('// field. All three are public/shared/trackPicker.js\'s.');
out.push(`inline constexpr uint32_t TTP_CUP_COLOR_FALLBACK = ${hexColor(CUP_COLOR_FALLBACK)};`);
out.push(`inline constexpr uint32_t TTP_CUP_NEUTRAL_COLOR = ${hexColor(NEUTRAL_COLOR)};`);
out.push(`inline constexpr int TTP_CUP_FIELD_TINT_PCT = ${FIELD_TINT};`);
out.push('');
out.push('}  // namespace ttp');
out.push('');

// --stdout writes the header to stdout instead of the tree, so a test can
// re-derive it and byte-compare without touching the working copy.
const text = out.join('\n');
if (process.argv.includes('--stdout')) {
  process.stdout.write(text);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text);
  console.log(`${OUT}: ${trackIds.length} catalogue + ${devIds.length} dev tracks`);
}
