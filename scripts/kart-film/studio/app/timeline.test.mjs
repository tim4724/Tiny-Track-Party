import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePlan, startState, songParts, levelAt, levelPoints, beatRange, FPS } from './timeline.js';

const here = (p) => new URL(p, import.meta.url);
const read = (p) => (fs.existsSync(here(p)) ? JSON.parse(fs.readFileSync(here(p), 'utf8')) : null);
const { slots, cuts } = read('../test-clips/slots.json');
const list = (j) => (Array.isArray(j) ? j : j?.songs || []);
const songs = [...list(read('../test-clips/songs.json')), ...list(read('../songs.json'))];
const clips = slots.flatMap((s, i) => ['a', 'b', 'c'].map((l, k) => ({ id: `${s.id}-${l}`, slot: s.id, seconds: 5.2 + ((i * 7 + k * 3) % 5) * 0.5, in: 0.6, min: 2.4, max: 4.9, hit: k === 2 ? null : 1.37 + i * 0.21, gain: k - 1, titles: [{ png: 'title.png', in: 0.6, out: 9 }] })));
const data = { slots, cuts, clips, songs };
const ring = (song) => song.ending.ring ?? song.ending.end - song.ending.final;
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m}: ${a} vs ${b}`);

function sound(plan, song) {
  const beat = 60 / song.bpm, bar = beat * (song.beatsPerBar || 4), onBar = (x) => Math.abs(x / bar - Math.round(x / bar)) * bar;
  const parts = plan.song.parts;
  for (const p of parts) {
    assert.ok(p.at >= -1e-6 && p.from >= -1e-6 && p.len > 0, 'a part inside the song');
    assert.ok(p.at + p.len <= plan.seconds + 1e-3);
    near(onBar((p.at - plan.lift) - (p.from - song.lift)), 0, 0.02, 'every part sits on the bar grid of the film');
  }
  for (let i = 1; i < parts.length; i++) { near(parts[i - 1].at + parts[i - 1].len, parts[i].at, 1e-3, 'no hole'); near(onBar(parts[i].at - plan.lift), 0, 0.02, 'jumps on bar lines'); }
  return parts;
}

test('every song: beats, lift and final chord', () => {
  assert.ok(songs.length >= 3);
  for (const song of songs) for (const cut of cuts) {
    const plan = makePlan(data, { ...startState(data, cut), song: song.id });
    const beat = 60 / song.bpm;
    let at = 0;
    for (const s of plan.segs) {
      assert.equal(s.f0, at, 'segments touch'); at += s.n;
      near(s.f0 / FPS, s.beat0 * beat, 0.5 / FPS + 1e-9, `${song.id} cut on the beat`);
      const c = clips.find((x) => x.id === s.clip);
      assert.ok(s.src >= 0 && s.src + s.n <= s.clipFrames, 'inside the clip');
      assert.ok(s.beats * beat >= c.min - 1e-6 && s.beats * beat <= c.max + 1e-6, 'min and max');
      if (s.hitFrame !== null) {
        assert.equal(s.f0 + Math.round(c.hit * FPS) - s.src, s.hitFrame);
        near((s.hitFrame / FPS / beat) % 1 > 0.5 ? 1 : 0, (s.hitFrame / FPS / beat) % 1, 0.03, 'hit on a beat');
      }
    }
    assert.equal(plan.frames, at);
    const parts = sound(plan, song);
    assert.equal(parts[0].at, 0, `${song.id} plays from the first frame`);
    const lifted = parts.find((p) => plan.lift >= p.at - 1e-6 && plan.lift < p.at + p.len);
    near(lifted.from + plan.lift - lifted.at, song.lift, 0.02, `${song.id} lift on its slot`);
    const last = parts.at(-1), final = last.at + song.ending.final - last.from;
    assert.ok(final < plan.seconds - Math.min(1.5, ring(song) - 0.01), `${song.id}: the final chord rings (${final} of ${plan.seconds})`);
    assert.ok(final > plan.seconds - 4.5, `${song.id}: and it is the end`);
  }
});

test('levels: flat in a slot, eased across a cut, never a step but the one under the lift', () => {
  for (const cut of cuts) {
    const plan = makePlan(data, startState(data, cut)), seam = 0.012;
    for (const s of plan.segs) { const t = (s.f0 + s.n / 2) / FPS; if (t < plan.lift - plan.bar || t > plan.lift + 1.5) near(levelAt(plan, t), s.level, 1e-9, 'middle'); }
    for (let t = 0.01, was = levelAt(plan, 0); t < plan.seconds; t += 0.01) { const v = levelAt(plan, t); if (t < plan.lift - seam || t > plan.lift + 0.01) assert.ok(Math.abs(v - was) < 0.6, `step at ${t}`); was = v; }
    // The mixer draws straight lines between the points: they must follow the curve, the step at the lift included.
    const pts = levelPoints(plan), line = (t) => { const i = pts.findIndex((p) => p >= t), [a, b] = [pts[i - 1], pts[i]]; return levelAt(plan, a) + (levelAt(plan, b) - levelAt(plan, a)) * (b > a ? (t - a) / (b - a) : 1); };
    assert.deepEqual(pts, [...pts].sort((a, b) => a - b));
    for (let t = pts[0] + 0.003; t < pts.at(-1); t += 0.007) near(line(t), levelAt(plan, t), 0.06, `drawn at ${t}`);
  }
});

test('the lift: the calm part swells over its last bar, the band has its full level 1.5 s later', () => {
  for (const song of songs) for (const cut of cuts) {
    const st = { ...startState(data, cut), song: song.id }, plan = makePlan(data, st), { lift, bar } = plan, i = plan.segs.findIndex((s) => Math.abs(s.f0 / FPS - lift) < 0.02);
    if (!i) continue;
    const calm = plan.segs[i - 1], full = plan.segs[i], at = (t) => levelAt(plan, t), up = Math.min(bar, lift);
    const room = calm.n / FPS > 1.5 * bar;                                        // the ease into the last calm part is over before its last bar
    if (room) near(at(lift - up), calm.level, 1e-9, `${song.id}: calm until the last bar`);
    const rise = [], fill = [];
    for (let k = 0; k <= 20; k++) { rise.push(at(lift - up + (k / 20) * (up - 0.012))); fill.push(at(lift + (k / 20) * 1.5)); }
    if (room) for (let k = 1; k <= 20; k++) assert.ok(rise[k] >= rise[k - 1] - 1e-9, 'climbs');
    for (let k = 1; k <= 20; k++) if (full.n / FPS > 2) assert.ok(fill[k] >= fill[k - 1] - 1e-9, 'fills up');
    if (room) assert.ok(rise.at(-1) - calm.level > 0.5 && rise.at(-1) - calm.level < 3, 'a swell, not a jump');
    assert.ok(full.level - fill[0] > 0.5, 'not all at the cut');
    if (full.n / FPS > 2) near(fill.at(-1), full.level, 1e-9, 'full after 1.5 s');
  }
  const loud = makePlan(data, { ...startState(data, cuts[0]), off: slots.slice(0, slots.findIndex((s) => s.lift)).map((s) => s.id) });
  assert.equal(loud.lift, 0); near(levelAt(loud, 0), loud.segs[0].level, 1e-9, 'without a calm part there is nothing to swell');
});

test('a song whose calm part lies elsewhere, and jumps into the ending where the song allows it', () => {
  const far = songs.find((s) => s.calm > s.lift);
  if (far) {
    const parts = songParts(far, { lift: 5, seconds: 40 }), bar = 240 / far.bpm, before = parts.findLast((p) => p.at < 5 - 1e-6);
    near(before.from + before.len, far.calm + far.calmBars * bar, 1e-6, 'its calm part leads into the lift');
    assert.equal(before.gain, far.calmGain);
  }
});

test('with the seam table: any film length ends on the final chord through the best jump', () => {
  for (const song of songs) {
    const bar = 60 / song.bpm * (song.beatsPerBar || 4), bars = Math.ceil((song.ending.end - song.beat0) / bar);
    const seams = Array.from({ length: bars }, (_, i) => Array.from({ length: bars }, (_, j) => ((i * 7 + j * 13) % 10) / 10));
    for (let seconds = 16; seconds < 150; seconds += 1.7) {
      const parts = songParts({ ...song, seams }, { lift: 6, seconds }), last = parts.at(-1), final = last.at + song.ending.final - last.from;
      near(parts[0].at, 0, 1e-6, 'starts'); if (parts.length > 1 && last.at > 6 - 1e-6) near(((last.at - 6) / bar + 0.5) % 1, 0.5, 0.02, 'jumps on a bar line');
      for (let i = 1; i < parts.length; i++) near(parts[i - 1].at + parts[i - 1].len, parts[i].at, 1e-3, 'no hole');
      assert.ok(seconds - final >= Math.min(2.2, ring(song)) - 1 / FPS && seconds - final < 2 * bar + 2.3, `${song.id} ${seconds}: rings ${seconds - final}`);
    }
  }
});

test('a length set by hand stays, the other parts move by a beat at most to meet the song', () => {
  for (const song of songs.filter((s) => s.calmFrom !== undefined)) {
    const bar = 240 / song.bpm, bars = Math.ceil((song.ending.end - song.beat0) / bar), seams = Array.from({ length: bars }, (_, i) => Array.from({ length: bars }, (_, j) => ((i * 7 + j * 13) % 10) / 10));
    const st = { ...startState(data, cuts[0]), song: song.id }, rich = { ...data, songs: [{ ...song, seams }] }, plain = makePlan({ ...data, songs: [song] }, st), plan = makePlan(rich, st);
    plan.segs.forEach((s, i) => assert.ok(Math.abs(s.beats - plain.segs[i].beats) <= (i === plan.segs.length - 1 ? 4 : 1) && s.beats >= s.lo && s.beats <= s.hi, `${song.id} ${s.slot}`));
    const set = makePlan(rich, { ...st, fixed: st.order });
    set.segs.forEach((s, i) => assert.equal(s.beats, plain.segs[i].beats));
  }
});

test('odd: one slot, nothing, all optional off, no songs, unknown picks', () => {
  const base = startState(data, cuts[0]);
  for (const song of songs) {
    for (const only of slots) {
      const one = makePlan(data, { ...base, song: song.id, off: slots.map((s) => s.id).filter((id) => id !== only.id) });
      assert.equal(one.segs.length, 1); sound(one, song);
    }
    const min = makePlan(data, { ...base, song: song.id, off: slots.filter((s) => s.optional).map((s) => s.id) });
    assert.ok(min.segs.length > 3); sound(min, song);
    const long = { ...song, calmBars: undefined, calmFrom: undefined, calm: song.lift - 8 * 60 / song.bpm };
    const parts = songParts(long, { lift: 21 * 60 / song.bpm, seconds: 200 });      // opening longer than the calm part, film longer than the song
    near(parts[0].at, 0, 1e-6, 'the opening loops back to the start');
    assert.ok(songParts({ ...song, calmBars: undefined, calmFrom: undefined, calm: song.lift - 1 }, { lift: 5, seconds: 30 })[0].at > 3, 'no calm part to loop: it swells in late');
  }
  const none = makePlan(data, { ...base, off: slots.map((s) => s.id) });
  assert.equal(none.frames, 0); assert.equal(none.song, null);
  assert.ok(makePlan({ ...data, songs: [] }, base).frames > 0);
  assert.equal(makePlan(data, { ...base, picks: { scan: 'gone-z', go: 'scan-a' } }).segs[1].clip, 'scan-a');
});

test('odd: a clip that is too short, exact, or shorter than a beat', () => {
  assert.deepEqual(beatRange({ seconds: 1.5, min: 3, max: 5 }, 0.5), { lo: 3, hi: 3, fits: false });
  assert.deepEqual(beatRange({ seconds: 4, min: 3.1, max: 3.2 }, 0.5), { lo: 6, hi: 6, fits: false });
  for (const seconds of [0.2, 1.1, 2]) {
    const short = { ...data, clips: clips.map((c) => (c.slot === 'steer' ? { ...c, seconds, in: 0.6, hit: 0.1 } : c)) };
    const plan = makePlan(short, startState(data, cuts[0]));
    const s = plan.segs.find((x) => x.slot === 'steer');
    assert.ok(s.n > 0 && s.src >= 0 && (s.src + s.n <= s.clipFrames || s.beats === 1));
  }
});

test('moving: the end card stays last, a skipped lift hands over to the next slot', () => {
  const st = startState(data, cuts[0]);
  assert.equal(makePlan(data, { ...st, order: ['end', ...st.order.filter((x) => x !== 'end')] }).segs.at(-1).slot, 'end');
  const plan = makePlan(data, { ...st, off: ['go'] });
  near(plan.lift, plan.segs.find((s) => s.slot === 'steer').f0 / FPS, 0.02, 'lift');
});

test('the end card: name and address stay to the last frame, every other text still fades', () => {
  const plan = makePlan(data, startState(data, cuts[0])), end = plan.segs.at(-1);
  const early = makePlan({ ...data, clips: clips.map((c) => ({ ...c, titles: [{ png: 'title.png', in: 0.6, out: 1.5 }] })) }, startState(data, cuts[0]));
  for (const p of [plan, early]) for (const t of p.titles) {
    assert.equal(t.hold, t.clip === end.clip);
    if (t.hold) assert.equal(t.f0 + t.n, p.frames);
  }
  assert.equal(early.titles[0].n, 54);
});

test('the parts give or take beats rather than leave the end card in silence, and the fade never touches the last chord', () => {
  for (const song of songs.filter((s) => s.calmFrom !== undefined)) {
    const bar = 240 / song.bpm, bars = Math.ceil((song.ending.end - song.beat0) / bar), seams = Array.from({ length: bars }, () => Array(bars).fill(1));
    const rich = { ...data, songs: [{ ...song, seams }], clips: clips.map((c) => ({ ...c, seconds: 12, min: 2, max: 11 })) };
    for (const cut of cuts) for (const end of [6, 8, 10, 12]) {
      const plan = makePlan(rich, { ...startState(data, cut), song: song.id, lengths: { end } }), last = plan.song.parts.at(-1), chord = last.at + song.ending.final - last.from;
      assert.ok(plan.seconds - chord - ring(song) < 0.4, `${song.id}: ${plan.seconds - chord} s after the chord`);
      if (last.at + last.len > plan.seconds - 0.05) assert.ok(plan.seconds - last.fadeOut > chord, `${song.id}: the fade starts after the chord`);
    }
  }
});
