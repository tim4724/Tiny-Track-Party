// The one place that turns "which clips, which song, how long" into a film. Pure: the page, the server and the tests all use it.
// Everything about the picture is in whole frames, everything about the sound in seconds of film.
export const FPS = 60;
export const REF_BEAT = 60 / 140;          // slot lengths are written in beats of 140 bpm
const EASE = 0.4;                          // a level move between two slots takes this long; between two calm ones a whole bar
const RISE = 1, HOLD = 1.5, FULL = 1.5;    // the lift: the calm part climbs RISE dB over its last bar, the band comes in HOLD dB under its level and has it after FULL s
const SEAM = 0.012;                        // cross-fade where the song jumps
const RING = 2.2;                          // the final chord gets at least this long before the film ends, if it rings that long
const STRAY = 0.12, HUSH = 0.7;            // what a beat more or less than wished costs, and a second of film after the chord has died away
const EPS = 1e-6;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// So that the song can reach its ending through good jumps, the parts from the lift on give or take a beat each, the end card first and up to a bar.
// `fixed` are the parts whose length somebody set by hand: they stay. rows: [{slot, range, beats}], changed in place.
function fitToSong(song, beat, rows, lifted, fixed) {
  const bar = beat * (song.beatsPerBar || 4), after = rows.slice(rows.findIndex((r) => r.slot === lifted));
  const free = after.filter((r) => !fixed.includes(r.slot.id)).reverse(), sum = after.reduce((n, r) => n + r.beats, 0);
  let best = null;
  for (let d = -8; d <= 8; d++) {
    let left = d;
    const beats = free.map((r) => { const most = r.slot.end ? 4 : 1, v = clamp(r.beats + clamp(left, -most, most), r.range.lo, r.range.hi); left -= v - r.beats; return v; });
    if (left) continue;
    const cost = (bestJumps(song, bar, (sum + d) * beat)?.cost ?? 9) + Math.abs(d) * STRAY;
    if (!best || cost < best.cost) best = { cost, beats };
  }
  best?.beats.forEach((v, i) => { free[i].beats = v; });
}

// One jump or two between the lift and the end make the song as long as the film. Which are heard least? song.seams (server) knows how well the
// bars around two lines match; a jump that breaks the song's groups of four or two bars costs extra. Returns [{at: s after the lift, from: song s}].
const ringOf = (end) => end.ring ?? end.end - end.final;       // seconds the final chord is really heard; a dry stab ends long before its file does
const found = new WeakMap();
function bestJumps(song, bar, room) {
  const { lift, beat0, ending: end, seams } = song, body = end.final - lift, ring = ringOf(end), need = Math.min(RING, ring);
  if (!found.has(seams)) found.set(seams, new Map());
  const memo = found.get(seams), key = room.toFixed(4);
  if (memo.has(key)) return memo.get(key);
  const lines = seams.length, zero = Math.round((lift - beat0) / bar), first = zero + 2, last = Math.floor((end.final - beat0) / bar + EPS) - 1;
  const price = (i, j) => 1.1 - (seams[i]?.[j] ?? 0) + ((j - i) % 2 ? 0.25 : (j - i) % 4 ? 0.1 : 0);
  const good = [];
  for (let i = first; i <= lines; i++) for (let j = first; j <= last; j++) if (i !== j && price(i, j) < 0.7) good.push([i, j, price(i, j)]);
  const cut = Math.ceil((body - (room - need) - 0.5 / FPS) / bar);                 // bars to lose (or, below zero, to play twice); a film ends on a whole frame, not on the beat itself
  let best = null;
  const offer = (cost, jumps) => { if (!best || cost < best.cost) best = { cost, jumps }; };
  for (const n of [cut, cut + 1]) {
    const silence = Math.max(0, room - (body - n * bar) - ring), dull = silence * HUSH;
    if (n > cut && silence > 0.7) continue;
    if (n === 0) { offer(dull, []); continue; }
    for (let i = first; i <= lines; i++) if (i + n >= first && i + n <= last && (n > 0 || i <= last)) offer(dull + price(i, i + n), [[i, i + n]]);
    for (const [i, j, cost] of good) {
      const m = n - (j - i);
      if (m) for (let k = Math.max(j + 4, first - m); k <= lines && k + m <= last; k++) offer(dull + cost + price(k, k + m), [[i, j], [k, k + m]]);
    }
  }
  if (best) {
    let shift = 0;
    best.jumps = best.jumps.map(([i, j]) => { const at = (i - zero - shift) * bar; shift += j - i; return { at, from: beat0 + j * bar }; });
  }
  memo.set(key, best);
  return best;
}

const plain = (id) => String(id).replaceAll('_', '-');
export function songById(data, id) { return data.songs.find((s) => plain(s.id) === plain(id)) || data.songs[0] || null; }
export function clipsOf(data, slotId) { return data.clips.filter((c) => c.slot === slotId); }

export function pickOf(data, state, slot) {
  const own = clipsOf(data, slot.id);
  return own.find((c) => c.id === state.picks?.[slot.id]) || own.find((c) => c.id === slot.pick) || own[0] || null;
}

// A ready-made cut as an editable state. Notes are not part of a cut.
export function startState(data, cut) {
  const all = data.slots.map((s) => s.id);
  const order = (cut?.order || all).filter((id) => all.includes(id));
  return {
    cut: cut?.id || null,
    song: songById(data, cut?.song)?.id || null,
    order: [...order, ...all.filter((id) => !order.includes(id))],
    picks: { ...cut?.picks },
    off: [...new Set([...(cut?.off || []), ...(cut?.order ? all.filter((id) => !order.includes(id)) : [])])],
    lengths: { ...cut?.lengths },
    noText: [...(cut?.noText || [])],
    fixed: [],                             // parts whose length was set by hand: the music may not move them
    mix: { music: 0, game: 0, ...cut?.mix }
  };
}

// How many whole beats of `beat` seconds this clip can fill.
export function beatRange(clip, beat) {
  const all = clip.seconds, min = clip.min ?? beat, max = Math.min(clip.max ?? all, all);
  const lo = Math.max(1, Math.ceil(min / beat - EPS)), hi = Math.floor(max / beat + EPS);
  if (hi >= lo) return { lo, hi, fits: true };
  // No whole number of beats lies between min and max: take the nearest one the file can fill.
  const cap = Math.max(1, Math.floor(all / beat + EPS));
  const off = (n) => Math.max(0, min - n * beat, n * beat - max);
  const n = [hi, lo].map((v) => clamp(v, 1, cap)).sort((a, b) => off(a) - off(b))[0];
  return { lo: n, hi: n, fits: false };
}

// Where in the clip the segment starts, and on which of its beats the hit lands.
function place(clip, beats, beat) {
  const latest = Math.max(0, clip.seconds - beats * beat);
  const start = clamp(clip.in ?? 0, 0, latest);
  if (clip.hit == null) return { start, hitBeat: null };
  const k = (clip.hit - start) / beat;
  const best = [Math.floor(k), Math.ceil(k), beats - 1, 0]
    .filter((n) => n >= 0 && n < beats && clip.hit - n * beat >= -EPS && clip.hit - n * beat <= latest + EPS)
    .sort((a, b) => Math.abs(a - k) - Math.abs(b - k))[0];
  return best === undefined ? { start, hitBeat: null } : { start: clip.hit - best * beat, hitBeat: best };
}

export function makePlan(data, state) {
  const song = songById(data, state.song);
  const beat = song ? 60 / song.bpm : REF_BEAT;
  const frameOf = (b) => Math.round(b * beat * FPS);
  const slots = state.order.map((id) => data.slots.find((s) => s.id === id)).filter(Boolean);
  const live = slots.filter((s) => !state.off.includes(s.id) && pickOf(data, state, s));
  live.sort((a, b) => !!a.end - !!b.end);                       // the end card is always last

  // The music lifts on the first part that is not one of the calm ones: those that stand before the `lift` part in data.slots.
  const calmOnes = data.slots.slice(0, Math.max(0, data.slots.findIndex((s) => s.lift)));
  const lifted = live.find((s) => !calmOnes.includes(s)) || live[0];
  const rows = live.map((slot) => {
    const clip = pickOf(data, state, slot), range = beatRange(clip, beat), want = (state.lengths[slot.id] ?? slot.beats ?? 8) * REF_BEAT;
    return { slot, clip, range, beats: clamp(Math.round(want / beat), range.lo, range.hi) };
  });
  if (song?.seams && song.ending && rows.length) fitToSong(song, beat, rows, lifted, state.fixed || []);
  let b = 0, lift = 0;
  const segs = rows.map(({ slot, clip, range, beats }) => {
    if (slot === lifted) lift = b * beat;
    const { start, hitBeat } = place(clip, beats, beat);
    const f0 = frameOf(b), n = frameOf(b + beats) - f0, clipFrames = Math.round(clip.seconds * FPS);
    let src = Math.round(start * FPS), hitFrame = null;
    if (hitBeat !== null) { hitFrame = frameOf(b + hitBeat); src = Math.round(clip.hit * FPS) - (hitFrame - f0); }
    src = clamp(src, 0, Math.max(0, clipFrames - n));
    const seg = {
      slot: slot.id, clip: clip.id, beat0: b, beats, lo: range.lo, hi: range.hi, fits: range.fits,
      f0, n, src, clipFrames, hitFrame,
      level: slot.level ?? 0, sound: (slot.sound ?? 0) + (clip.gain ?? 0)
    };
    b += beats;
    return seg;
  });
  const frames = segs.length ? segs.at(-1).f0 + segs.at(-1).n : 0;
  const seconds = frames / FPS;

  const titles = [];
  for (const s of segs) {
    if (state.noText.includes(s.slot)) continue;
    const hold = !!data.slots.find((x) => x.id === s.slot).end;  // name and address stay, at full strength, to the film's very last frame
    const clip = data.clips.find((c) => c.id === s.clip);
    for (const t of clip.titles || []) {
      const at = (sec) => Math.round((sec + clip.in) * FPS) - s.src;   // a title belongs to its picture, also when the beat moves the clip's start
      const from = Math.max(0, at(t.in)), to = hold || t.out == null ? s.n : Math.min(s.n, at(t.out));
      if (to > from) titles.push({ clip: s.clip, png: t.png, f0: s.f0 + from, n: to - from, hold });
    }
  }

  return {
    fps: FPS, frames, seconds, beat, beats: b, lift, bar: beat * (song?.beatsPerBar || 4), segs, titles, mix: { music: 0, game: 0, ...state.mix },
    song: song && segs.length ? { id: song.id, gain: song.gain ?? 0, parts: songParts(song, { lift, seconds }) } : null
  };
}

// Which stretch of the song plays when: [{at (film s), from (song s), len, gain (dB), fadeIn, fadeOut}].
// The lift falls on `lift`; before it runs the calm part; the film ends on the song's own final chord. All jumps are whole bars.
export function songParts(song, { lift, seconds }) {
  const beat = 60 / song.bpm, bar = beat * (song.beatsPerBar || 4);
  const raw = [];                                              // [film s, song s, seconds, dB], in film order
  const end = song.ending;

  // The body: from the lift to the song's own final chord.
  const best = end && song.seams && bestJumps(song, bar, seconds - lift);
  if (best) {
    let at = lift, from = song.lift;
    for (const j of best.jumps) { raw.push([at, from, lift + j.at - at, 0]); at = lift + j.at; from = j.from; }
    raw.push([at, from, Math.min(seconds - at, end.end - from), 0]);
  } else {
    // No table: enter the ending phrase at the latest bar line from which the chord still rings out, and fill up to there.
    let jump = seconds, endFrom = null;
    if (end) {
      const phrase = end.final - end.from, need = Math.min(RING, ringOf(end));
      let at = lift + Math.floor((seconds - need - phrase - lift) / bar + EPS) * bar, from = end.from;
      while (at < lift - EPS) { at += bar; from += bar; }      // a short film enters the phrase later
      if (from <= end.final + EPS && at < seconds) { jump = at; endFrom = from; }
    }
    const bodyEnd = end ? end.from : song.seconds ?? Infinity;
    const bodyLen = Math.max(bar, Math.floor((bodyEnd - song.lift) / bar + EPS) * bar);
    for (let t = lift; t < jump - EPS; t += bodyLen) raw.push([t, song.lift, Math.min(bodyLen, jump - t), 0]);
    if (endFrom !== null) raw.push([jump, endFrom, Math.min(seconds - jump, end.end - endFrom), 0]);
  }

  // The opening, backwards from the lift. The calm part may sit elsewhere in the song; its last bar then leads into the lift by a jump.
  // calmFrom: how far back the song is already that calm. What is still missing is played twice, over the jump that is heard least.
  const calm0 = Math.max(0, song.calmFrom ?? song.calm ?? 0), calmEnd = song.calmBars ? song.calm + song.calmBars * bar : song.lift;
  const calm = Math.max(0, calmEnd - calm0), soft = song.calmGain || 0;
  if (lift > EPS && calm > EPS) {
    let t = lift, to = calmEnd;
    const bars = Math.floor(calm / bar + EPS), low = Math.round((calm0 - song.beat0) / bar), high = low + bars;
    while (t > EPS) {
      const rest = t - (to - calm0);                           // what is still open once the song has been followed back to calm0
      if (rest <= EPS || bars < 2) { const len = Math.min(t, to - calm0); raw.unshift([t - len, to - len, len, soft]); break; }
      let leave = high, enter = low, top = -1;
      const now = Math.round((to - song.beat0) / bar);
      for (let i = low + 1; i <= high; i++) for (let j = low; j < Math.min(i, now); j++) {
        const score = song.seams?.[i]?.[j] ?? 0;
        if ((now - j + i - low) * bar >= t - EPS && now - j >= 2 && score > top) { top = score; leave = i; enter = j; }
      }
      const len = to - (song.beat0 + enter * bar);
      raw.unshift([t - len, to - len, len, soft]);
      t -= len; to = song.beat0 + leave * bar;
    }
  }

  // Join what runs on, then give every real seam its short cross-fade.
  const parts = [];
  for (const [at, from, len, gain] of raw) {
    const last = parts.at(-1);
    if (last && last.gain === gain && Math.abs(last.at + last.len - at) < 1e-4 && Math.abs(last.from + last.len - from) < 1e-3) last.len += len;
    else parts.push({ at, from, len, gain, fadeIn: SEAM, fadeOut: SEAM });
  }
  if (parts.length) {
    const midway = Math.abs(((parts[0].from - song.lift) / bar) % 1) > 0.01;
    if (parts[0].at > EPS) parts[0].fadeIn = Math.min(1.5, parts[0].len / 2);       // the calm part starts late: let it swell in
    else if (lift > EPS) parts[0].fadeIn = midway ? 0.35 : 0.05;
    const last = parts.at(-1);
    if (last.at + last.len > seconds - 0.05) {                                     // the film ends before the song's file: fade, but never the chord's own hit
      const rest = end ? seconds - (last.at + end.final - last.from) : 0;
      last.fadeOut = Math.min(0.8, last.len / 2, rest > EPS ? rest * 0.6 : Infinity);
    }
  }
  return parts;
}

const smooth = (x) => { const v = clamp(x, 0, 1); return v * v * (3 - 2 * v); };
// Where the song's level moves: [{from, len, way}], way(0..1) in dB. The step at the lift itself hides in the seam under the band's first note.
function moves({ segs, fps, lift, bar }) {
  const out = [];
  segs.slice(1).forEach((b, i) => {
    const a = segs[i], cut = b.f0 / fps, by = b.level - a.level;
    if (Math.abs(cut - lift) < 0.5 / fps + EPS) {
      const up = Math.min(bar, lift);
      out.push({ from: lift - up, len: up - SEAM, way: (x) => RISE * smooth(x) }, { from: lift - SEAM, len: SEAM, way: (x) => (by - RISE - HOLD) * x }, { from: lift, len: FULL, way: (x) => HOLD * smooth(x) });
    } else {
      const len = Math.min(cut < lift ? bar : EASE, a.n / fps, b.n / fps);
      out.push({ from: cut - len / 2, len, way: (x) => by * smooth(x) });
    }
  });
  return out;
}
// The song's level in dB at film second t: flat inside a slot, eased across every cut, swelling around the lift.
export function levelAt(plan, t) {
  return moves(plan).reduce((v, m) => v + m.way(clamp((t - m.from) / m.len, 0, 1)), plan.segs[0].level);
}

// The seconds at which levelAt bends, for whoever has to draw it with straight lines.
export function levelPoints(plan) {
  const out = moves(plan).flatMap((m) => Array.from({ length: 21 }, (_, k) => m.from + (k / 20) * m.len));
  return out.filter((t) => t > 0 && t < plan.seconds).sort((a, b) => a - b);
}

export function segAt(plan, frame) {
  return plan.segs.find((s) => frame < s.f0 + s.n) || plan.segs.at(-1) || null;
}
