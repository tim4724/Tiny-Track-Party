// BLIND BENDS, IN PIXELS: at which bends a racer cannot see, from the chase
// camera, which way the road goes on. window.__landmarks.bends drives the
// autopiloted player round a live lap with the deck painted in colours that
// encode its own arclength (TTP_DEBUG_DECK_S) behind the terrain, the dressing
// and the cars as they really stand, so every frame says how much of each
// metre of road ahead is in sight.
//
// A BEND is a run of the centreline turning tighter than BEND_R, turning at
// least BEND_TURN in all (not in a loop). Its WAY ON is the road from where it has turned
// WAY_TURN (or 60 % of the bend, if less) for WAY_LEN: seeing that, a racer
// knows which way and how hard. It is in SIGHT when the race picture holds at
// least SIGHT_PX of it (of a 960x540 cell; calibrated by eye on the probe's
// own stills: ~1000 px is a stretch of road and kerb plainly going one way,
// ~300 a sliver on the horizon you might read, ~120 a fleck). A 4P cell is
// held to the same share of its area.
//
// LEAD: how long before turn-in (where the bend starts) the way on has been in
// sight without a break, in seconds; negative when it first shows after
// turn-in (-9 if never before the car is on it). `lost` is the longest stretch
// it vanished for in the last 2 s before turn-in after it had been in sight (a
// crest, a tree, a set piece passing in front). A bend is BLIND unless the way
// on was in sight for LEAD_MIN without a break, that sight lasting until at
// most LOST_MAX before turn-in: seen 2 s out and lost to a crest for the last
// half second is read; seen 2 s out and then gone for a second and a half is
// not.
//
// MARKS: a bend may have standing turn marks on its outside (a set piece
// named for a chevron or an arrow, standing by the bend: MARK), which say
// which way it goes where the road itself cannot be seen. `mlead` is their
// lead: how long before turn-in the bend's marks came into sight, at least
// MARK_PX of them (a board a couple of dozen pixels across, its mark plain
// on it, calibrated by eye on the stills), and stayed in sight without a
// break to within LOST_MAX of turn-in (the first boards stand at turn-in,
// so they leave the picture before it). `blind` stays the way on's; the
// marks are what answers it.
//
// Where it was not in sight, `cause` says why (causeOf), from the same frames
// drawn with nothing but the deck and without the terrain, the dressing or the
// cars: `crest`, `camera`, `thin`, or what covers it in the race picture (a set
// piece by name, `terrain`, `scatter`: trees, rocks and props, `cars`).
//
// --out <dir> writes bends.json, bends.md (every blind bend, worst first) and
// stills of each blind bend's approach (the race picture and its map: the way
// on green where it shows, magenta where only the bare deck has it).
// --four and --lite add a 4P pass (cell 0 of four) and a Lite pass for the
// tracks with a blind bend, the bends' leads compared.
//
// Usage: npm run see:bends [-- --track a,b] [--out dir] [--four] [--lite]
import fs from 'node:fs';
import path from 'node:path';
import { serveApp, launchBrowser, displayURL, waitForScene, args, ROOT } from './lib/capture.mjs';
import { init as initTrack, trackSweep } from './native-track.mjs';

const BEND_R = 35, BEND_TURN = 30, WAY_TURN = 40, WAY_LEN = 8;
const SIGHT_PX = 400, LEAD_MIN = 0.8, LOST_MAX = 0.6, EVERY = 0.1, BEFORE_S = 4;
const MARK = /chevron|arrow/, MARK_PX = 200;
const CELL = { w: 960, h: 540 };

const a = args();
const { TRACK_LIST } = await import(path.join(ROOT, 'public/shared/tracks.js'));
const all = TRACK_LIST.map((t) => t.id);
const ids = a.track ? String(a.track).split(',') : all;
for (const id of ids) if (!all.includes(id)) throw new Error(`unknown track ${id}`);
const OUT = typeof a.out === 'string' ? path.resolve(a.out) : null;
await initTrack();

const deg = (r) => (r * 180) / Math.PI;
const wrapTo = (v, len) => ((v % len) + len) % len;

// The bends of a track, off its centreline: signed curvature (+ right) along
// the lateral, smoothed over 6 u, in runs.
function bendsOf(id) {
  const step = 0.5;
  const sw = trackSweep(id, step);
  const n = sw.length - 1;
  const len = sw[n].s;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = sw[i], q = sw[(i + 1) % n];
    raw[i] = ((q.tangent.x - p.tangent.x) * p.lateral.x + (q.tangent.y - p.tangent.y) * p.lateral.y
              + (q.tangent.z - p.tangent.z) * p.lateral.z) / step;
  }
  const W = 6, k = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let d = -W; d <= W; d++) acc += raw[(i + d + n) % n];
    k[i] = acc / (2 * W + 1);
  }
  const sign = (i) => (Math.abs(k[i]) >= 1 / BEND_R ? Math.sign(k[i]) : 0);
  // Start the walk on a straight so no run straddles index 0.
  let i0 = 0;
  while (i0 < n && sign(i0) !== 0) i0++;
  const runs = [];
  for (let m = 0; m < n; m++) {
    const i = (i0 + m) % n, sg = sign(i);
    if (!sg) continue;
    const last = runs[runs.length - 1];
    // A same-handed run resumed within 4 u is the same bend.
    if (last && last.sg === sg && m - last.m1 <= 4 / step) last.m1 = m;
    else runs.push({ sg, m0: m, m1: m });
  }
  const out = [];
  for (const r of runs) {
    let turn = 0, peak = 0, apex = r.m0, climb = 0;
    for (let m = r.m0; m <= r.m1; m++) {
      const v = k[(i0 + m) % n];
      turn += v * step;
      if (Math.abs(v) > peak) { peak = Math.abs(v); apex = m; }
      climb = Math.max(climb, Math.abs(sw[(i0 + m) % n].tangent.y));
    }
    // A loop's sideways offset is no bend: the road there goes up and over.
    if (deg(Math.abs(turn)) < BEND_TURN || climb > 0.6) continue;
    const want = Math.min((WAY_TURN * Math.PI) / 180, 0.6 * Math.abs(turn));
    let acc = 0, mw = r.m1;
    for (let m = r.m0; m <= r.m1; m++) {
      acc += Math.abs(k[(i0 + m) % n]) * step;
      if (acc >= want) { mw = m; break; }
    }
    const sAt = (m) => wrapTo((i0 + m) * step, len);
    const sIn = sAt(r.m0);
    out.push({
      dir: r.sg > 0 ? 'right' : 'left', turn: Math.round(deg(Math.abs(turn))), r: Math.round(1 / peak),
      sIn: +sIn.toFixed(1), sApex: +sAt(apex).toFixed(1), sWay: +sAt(mw).toFixed(1), sOut: +sAt(r.m1).toFixed(1),
      // Unwrapped offsets from turn-in, for the timeline.
      way: (mw - r.m0) * step, out: (r.m1 - r.m0) * step,
      y: +sw[(i0 + r.m0) % n].pos.y.toFixed(1)
    });
  }
  return { len, bends: out.sort((p, q) => p.sIn - q.sIn) };
}

// Samples of a lap, dense per sample, with time and a lap either side so a
// bend near the line has its approach.
function unpack(r) {
  const NB = Math.round((r.behind + 200) / r.bin);
  const lapT = r.frames.length * r.every;
  const base = r.frames.map((f, i) => {
    const d = new Int32Array(NB);
    for (let j = 0; j < f.deck.length; j += 2) d[f.deck[j]] = f.deck[j + 1];
    return { ...f, t: i * r.every, d };
  });
  const tail = base.filter((f) => f.t > lapT - 8).map((f) => ({ ...f, t: f.t - lapT, s: f.s - r.length }));
  const head = base.filter((f) => f.t < 8).map((f) => ({ ...f, t: f.t + lapT, s: f.s + r.length }));
  return { NB, lapT, list: [...tail, ...base, ...head] };
}

// Pixels of lap stretch [from, from + n) in one sample's bins.
function pxIn(f, from, n, r) {
  let px = 0;
  const a0 = from - f.s;   // ahead of the car, unwrapped
  for (let x = Math.floor(a0); x < a0 + n; x++) {
    const j = Math.floor((x + r.behind) / r.bin);
    if (j >= 0 && j < f.d.length) px += f.d[j];
  }
  return px;
}

// Whether sample i of a sight timeline is in sight (`on`), one dropped
// sample bridged.
const bridging = (seen, on) => (i) => on(seen[i]) || (i > 0 && i + 1 < seen.length && on(seen[i - 1]) && on(seen[i + 1]));

// The lead of a sight timeline: the unbroken run in sight that holds turn-in,
// else the first sight after it, -9 for none.
function leadOf(seen, on) {
  const at = seen.findIndex((x) => x.t >= 0);
  const bridged = bridging(seen, on);
  if (at >= 0 && bridged(at)) {
    let i = at;
    while (i > 0 && bridged(i - 1)) i--;
    return -seen[i].t;
  }
  const first = seen.findIndex((x, i) => i >= at && on(x));
  return first < 0 ? -9 : -seen[first].t;
}

// A marks' lead: the sight run that lasts to within LOST_MAX of turn-in,
// from where it began; else as leadOf.
function markLeadOf(seen, on) {
  const bridged = bridging(seen, on);
  let i = -1;
  seen.forEach((x, j) => { if (x.t >= -LOST_MAX && x.t <= 0 && bridged(j)) i = j; });
  if (i < 0) return leadOf(seen, on);
  while (i > 0 && bridged(i - 1)) i--;
  return -seen[i].t;
}

// The layout rows of a bend's turn marks: MARK pieces standing from just
// before its turn-in to its end.
function marksOf(b, r) {
  const out = [];
  r.pieces.forEach((p, row) => {
    if (MARK.test(p.model) && wrapTo(p.s - (b.sIn - 3), r.length) <= b.out + 5) out.push(row);
  });
  return out;
}

// One bend's sight timeline in one lap.
function sightOf(b, lap, r, sightPx, markPx = MARK_PX) {
  const { list } = lap;
  // Unwrapped turn-in near the lap's own samples: the copy of sIn the car
  // reaches inside the lap.
  const sIn = b.sIn, sWay = sIn + b.way;
  let iIn = list.findIndex((f) => f.s >= sIn);
  if (iIn < 0) return null;
  const tIn = list[iIn].t;
  const win = list.filter((f) => f.t >= tIn - BEFORE_S && f.s <= sWay);
  // The apex's own deck (6 u round it): a mark standing there would show
  // where this does, or rise over what hides the way on.
  const sApex = sIn + wrapTo(b.sApex - b.sIn, r.length) - 3;
  const marks = marksOf(b, r);
  const seen = win.map((f) => ({ t: +(f.t - tIn).toFixed(2), k: f.k, step: f.step, f, px: pxIn(f, sWay, WAY_LEN, r),
                                 apex: pxIn(f, sApex, 6, r), other: f.other,
                                 mk: marks.reduce((acc, row) => acc + ((f.sets || {})[row] || 0), 0) }));
  const on = (x) => x.px >= sightPx;
  const lead = leadOf(seen, on);
  const mlead = marks.length ? markLeadOf(seen, (x) => x.mk >= markPx) : null;
  const bridged = bridging(seen, on);
  // Lost: the longest gap within the last 2 s before turn-in that follows sight.
  let lost = 0, lostAt = null, gap = null, had = false;
  for (const x of seen) {
    if (x.t < -2 || x.t > 0) continue;
    if (on(x)) {
      if (had && gap && x.t - gap.t > lost) { lost = +(x.t - gap.t).toFixed(1); lostAt = gap; }
      had = true;
      gap = null;
    } else if (had && !gap) gap = x;
  }
  if (had && gap && 0 - gap.t > lost) { lost = +(0 - gap.t).toFixed(1); lostAt = gap; }
  // Read: a run in sight LEAD_MIN long that lasts to within LOST_MAX of turn-in.
  let read = false, from = null;
  seen.forEach((x, i) => {
    if (x.t > 0) return;
    if (!bridged(i)) { from = null; return; }
    if (from === null) from = x.t;
    if (x.t >= -LOST_MAX && x.t - from + r.every >= LEAD_MIN) read = true;
  });
  return { lead: +lead.toFixed(1), mlead: mlead === null ? null : +mlead.toFixed(1), marks: marks.length,
           lost, lostAt, read, seen, tIn, kIn: list[iIn].k, stepIn: list[iIn].step };
}

const app = await serveApp();
const browser = await launchBrowser();
const page = await browser.page({ viewport: { width: CELL.w, height: CELL.h } });
await page.goto(displayURL(app.port, { scenario: 'landmarks', track: ids[0], players: 1, dpr: 1 }));
await waitForScene(page, { timeout: 180000 });
await page.waitForFunction(() => window.__landmarks && window.__landmarks.ready(), null, { timeout: 180000, polling: 250 });
await page.evaluate(() => window.__landmarks.ready());
const onTrack = (id, players, tier) => page.evaluate(async ([t, n, d]) => {
  const l = window.__landmarks;
  if (l.seats() !== n) await l.players(n);
  if (l.trackId() !== t) await l.track(t);
  await l.detail(d);
}, [id, players, tier]);
const lapOf = (opts) => page.evaluate((o) => window.__landmarks.bends(o), { every: EVERY, ...opts });

// Why a sample does not show the way on. Where the bare deck has it, what
// covers it in the race picture; where the bare deck has only a sliver of it,
// whether that runs off the frame's side (`camera`) or is merely seen edge on
// from the low eye (`thin`); where it has none, whether the road short of it
// ends on one side of the frame (`camera`) or across it (`crest`: the road's
// own surface, a hump or a deck over it, hides what follows).
function causeOf(f, b, r, labels) {
  const a0 = (b.sIn + b.way) - f.s, W = r.cell.w;
  const ahead = (e) => e[0] * r.bin - r.behind;
  const bare = f.bare || [];
  const way = bare.filter((e) => ahead(e) >= a0 && ahead(e) < a0 + WAY_LEN);
  const barePx = way.reduce((acc, e) => acc + e[1], 0);
  if (barePx >= SIGHT_PX) {
    const tally = { terrain: 0, scatter: 0, cars: 0, several: 0 };
    for (const e of f.hid || []) {
      if (ahead(e) < a0 || ahead(e) >= a0 + WAY_LEN) continue;
      tally.terrain += e[2]; tally.scatter += e[3]; tally.cars += e[4]; tally.several += e[5];
    }
    const pieces = Object.entries(f.pieces || {}).map(([row, px]) => [labels[row] || `row ${row}`, px]);
    const top = [...Object.entries(tally), ...pieces].sort((p, q) => q[1] - p[1])[0];
    return top && top[1] > 0 ? top[0] : 'hidden';
  }
  const side = (list) => [list.some((e) => e[2] <= 1), list.some((e) => e[3] >= W - 2)];
  if (barePx > 0) {
    const [l, rt] = side(way);
    return l || rt ? 'camera' : 'thin';
  }
  const before = bare.filter((e) => ahead(e) < a0 && e[1] >= 20);
  if (!before.length) return 'crest';
  const far = Math.max(...before.map(ahead));
  const [l, rt] = side(before.filter((e) => ahead(e) >= far - 3));
  return l !== rt ? 'camera' : 'crest';
}

const report = { every: EVERY, sightPx: SIGHT_PX, leadMin: LEAD_MIN, tracks: {} };
const blindAll = [];
for (const id of ids) {
  const { len, bends } = bendsOf(id);
  await onTrack(id, 1, 'full');
  // The approach of every bend gets the diagnostic frames.
  const diag = bends.map((b) => [wrapTo(b.sIn - 25, len), wrapTo(b.sIn + b.way, len)]);
  const r = await lapOf({ diag });
  const lap = unpack(r);
  const labels = r.pieces.map((p) => p.label);
  const rows = [];
  for (const b of bends) {
    const sg = sightOf(b, lap, r, SIGHT_PX);
    if (!sg) continue;
    const blind = !sg.read;
    // The causes over the blind stretch before sight returns.
    const causes = {};
    for (const x of sg.seen) {
      if (x.px >= SIGHT_PX || !x.f.bare) continue;
      x.cause = causeOf(x.f, b, r, labels);
      if (x.t < -1.5 || x.t > Math.max(0, -sg.lead)) continue;
      causes[x.cause] = (causes[x.cause] || 0) + 1;
    }
    const otherMax = Math.max(0, ...sg.seen.filter((x) => x.t >= -2 && x.t <= 0).map((x) => x.other || 0));
    const row = { track: id, ...b, lead: sg.lead, lost: sg.lost, blind, marks: sg.marks, mlead: sg.mlead,
                  kIn: sg.kIn, stepIn: sg.stepIn, lostStep: sg.lostAt ? sg.lostAt.step : null, causes, otherMax,
                  timeline: sg.seen.map((x) => [x.t, x.px, x.step, x.k, x.apex, x.cause || '', x.mk]) };
    rows.push(row);
    if (blind || sg.lost >= 0.3) blindAll.push(row);
  }
  report.tracks[id] = { length: len, lapS: +lap.lapT.toFixed(1), bends: rows };
  const n = (v, w) => String(v).padStart(w);
  console.log(`${id}  (lap ${lap.lapT.toFixed(1)} s, ${rows.length} bends)`);
  console.log('    sIn  dir    turn   r   lead  lost  step  marks  cause');
  for (const b of rows) {
    const flag = b.blind ? '*' : b.lost >= 0.3 ? '~' : ' ';
    const cause = Object.entries(b.causes).sort((p, q) => q[1] - p[1]).map(([c, m]) => `${c}:${m}`).join(' ');
    const marks = b.marks ? `${b.marks}:${b.mlead.toFixed(1)}` : '';
    console.log(`  ${flag}${n(b.sIn.toFixed(0), 4)}  ${b.dir.padEnd(5)} ${n(b.turn, 4)} ${n(b.r, 3)}  ${n(b.lead.toFixed(1), 5)} ${n(b.lost.toFixed(1), 5)} ${n(b.stepIn, 5)}  ${marks.padStart(5)}  ${cause}`);
  }
}

// The same bends from cell 0 of four, and in the Lite tier.
async function compare(players, tier, key) {
  for (const id of [...new Set(blindAll.map((b) => b.track))]) {
    await onTrack(id, players, tier);
    const r = await lapOf({});
    const lap = unpack(r);
    const share = (r.cell.w * r.cell.h) / (CELL.w * CELL.h);
    for (const b of blindAll.filter((x) => x.track === id)) {
      const sg = sightOf(b, lap, r, Math.max(20, Math.round(SIGHT_PX * share)), Math.max(10, Math.round(MARK_PX * share)));
      if (sg) b[key] = { lead: sg.lead, lost: sg.lost, mlead: sg.mlead };
    }
    console.log(`  ${key} ${id}`);
  }
  await onTrack(ids[ids.length - 1], 1, 'full');
}
if (a.four) await compare(4, 'full', 'four');
if (a.lite) await compare(1, 'lite', 'lite');

if (OUT) {
  fs.mkdirSync(path.join(OUT, 'stills'), { recursive: true });
  for (const id of [...new Set(blindAll.map((b) => b.track))]) {
    await onTrack(id, 1, 'full');
    const mine = blindAll.filter((b) => b.track === id);
    // Each blind bend's approach: 1.5 s and 0.7 s before turn-in, and turn-in.
    const want = [];
    const L = report.tracks[id].length;
    for (const b of mine) {
      b.stills = [];
      for (const dt of [-1.5, -0.7, 0]) {
        const at = b.timeline.reduce((best, x) => (Math.abs(x[0] - dt) < Math.abs(best[0] - dt) ? x : best), b.timeline[0]);
        want.push({ k: at[3], from: wrapTo(b.sIn + b.way, L), to: wrapTo(b.sIn + b.way + WAY_LEN, L), bend: b, dt });
      }
    }
    const r = await lapOf({ stills: want.map(({ k, from, to }) => ({ k, from, to })) });
    for (const shot of r.shots) {
      for (const w of want.filter((x) => x.k === shot.k)) {
        const base = `${id}-s${Math.round(w.bend.sIn)}-${w.dt < 0 ? 'm' : 'p'}${Math.abs(w.dt).toFixed(1)}`;
        fs.writeFileSync(path.join(OUT, 'stills', `${base}.jpg`), Buffer.from(shot.jpeg.split(',')[1], 'base64'));
        if (shot.map) fs.writeFileSync(path.join(OUT, 'stills', `${base}-map.jpg`), Buffer.from(shot.map.split(',')[1], 'base64'));
        w.bend.stills.push({ dt: w.dt, step: shot.step, file: `stills/${base}.jpg` });
      }
    }
    console.log(`  stills ${id}`);
  }
  fs.writeFileSync(path.join(OUT, 'bends.json'), JSON.stringify(report, null, 1));
  const worst = [...blindAll].sort((p, q) => p.lead - q.lead);
  const md = [
    '# Blind bends from the driver\'s seat',
    '',
    `In sight = at least ${SIGHT_PX} px of the way on (the ${WAY_LEN} u of road past where the bend has turned ${WAY_TURN} deg) `
      + `in a ${CELL.w}x${CELL.h} race picture. Lead = seconds in sight before turn-in; blind = never in sight for ${LEAD_MIN} s `
      + `running to within ${LOST_MAX} s of turn-in. Marks lead = the same for the bend's turn marks (${MARK_PX} px of them). `
      + 'Worst first.',
    '',
    '| track | s in | dir | turn deg | min r | lead s | lost s | step at turn-in | cause | 4P lead | Lite lead | marks | marks lead s | 4P marks lead | Lite marks lead | apex px 1 s out | other deck px | stills |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  ];
  for (const b of worst) {
    const cause = Object.entries(b.causes).sort((p, q) => q[1] - p[1]).map(([c, m]) => `${c} ${m}`).join(', ');
    md.push(`| ${b.track} | ${b.sIn.toFixed(0)} | ${b.dir} | ${b.turn} | ${b.r} | ${b.lead} | ${b.lost} | ${b.stepIn} | ${cause} | `
      + `${b.four ? b.four.lead : ''} | ${b.lite ? b.lite.lead : ''} | `
      + `${b.marks || ''} | ${b.marks ? b.mlead : ''} | ${b.marks && b.four ? b.four.mlead : ''} | ${b.marks && b.lite ? b.lite.mlead : ''} | `
      + `${b.timeline.reduce((p, x) => (Math.abs(x[0] + 1) < Math.abs(p[0] + 1) ? x : p))[4]} | ${b.otherMax} | `
      + `${(b.stills || []).map((x) => `[${x.dt}](${x.file})`).join(' ')} |`);
  }
  fs.writeFileSync(path.join(OUT, 'bends.md'), md.join('\n') + '\n');
  console.log(`wrote ${OUT}`);
}
await browser.close();
await app.close();
