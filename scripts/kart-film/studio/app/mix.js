// The film's sound. The same function feeds the speakers and the OfflineAudioContext the mp4's sound comes from.
import { levelAt, levelPoints } from './timeline.js';
const gain = (db) => (db <= -60 ? 0 : 10 ** (db / 20));
const LOUDER = 2.5;                        // dB on the finished mix, after the limiter: as loud as other trailers
const PRE = 0.08, TAIL = 0.3;              // a clip's sound starts this early under the cut and rings this long after it

// Two buses (the sliders move them live) into one soft limiter.
export function makeOutput(ctx, mix) {
  const out = { music: ctx.createGain(), game: ctx.createGain() };
  const limit = ctx.createDynamicsCompressor();
  const T = -5, RATIO = 20;
  limit.threshold.value = T; limit.knee.value = 0; limit.ratio.value = RATIO; limit.attack.value = 0.002; limit.release.value = 0.12;
  const undo = ctx.createGain();           // the node adds make-up gain by itself: (its reduction at 0 dB) ^ 0.6. Take it back out.
  undo.gain.value = gain((T - T / RATIO) * 0.6 + LOUDER);
  const guard = ctx.createWaveShaper();    // what is too quick for the limiter is rounded off, never clipped
  guard.curve = Float32Array.from({ length: 8193 }, (_, i) => {
    const x = i / 4096 - 1, a = Math.abs(x), k = 0.72, room = 0.12;       // never above .84: with what mp4 sound adds, the peaks stay under -1 dB
    return a < k ? x : Math.sign(x) * (k + room * Math.tanh((a - k) / room));
  });
  out.music.connect(limit); out.game.connect(limit);
  limit.connect(undo).connect(guard).connect(ctx.destination);
  setLevels(out, mix, ctx, true);
  return out;
}
export function setLevels(out, mix, ctx, now) {
  for (const bus of ['music', 'game']) {
    if (now) out[bus].gain.value = gain(mix[bus]);
    else out[bus].gain.setTargetAtTime(gain(mix[bus]), ctx.currentTime, 0.03);
  }
}

// Schedules film seconds `from`..`to` so that `from` sounds at ctx time `at`.
// buffers.song and buffers.clips[id] are { buffer, lead }: lead = seconds before the real start of the file.
export function mix(ctx, plan, buffers, out, { at = 0, from = 0, to = plan.seconds } = {}) {
  const sources = [], fade = {};
  for (const bus of ['music', 'game']) { fade[bus] = ctx.createGain(); fade[bus].connect(out[bus]); }
  const when = (t) => at + (t - from);

  // One stretch of a file: film second t0, file second s0, length, own gain and fades (linear, in film time).
  function stretch(src, dest, t0, s0, len, level, fadeIn, fadeOut) {
    if (!src || t0 + len <= from || t0 >= to || len <= 0) return;
    const skip = Math.max(0, from - t0), node = ctx.createBufferSource(), g = ctx.createGain();
    node.buffer = src.buffer;
    const shape = (t) => level * Math.min(1, fadeIn ? (t - t0) / fadeIn : 1, fadeOut ? (t0 + len - t) / fadeOut : 1);
    const p = g.gain, first = t0 + skip;
    p.setValueAtTime(Math.max(0, shape(first)), when(first));
    for (const t of [t0 + fadeIn, t0 + len - fadeOut, t0 + len].sort((a, b) => a - b)) if (t > first) p.linearRampToValueAtTime(Math.max(0, shape(t)), when(t));
    node.connect(g).connect(dest);
    node.start(when(first), src.lead + s0 + skip, len - skip);
    sources.push(node);
  }

  if (plan.song) {
    const lv = ctx.createGain(), v = (t) => gain(levelAt(plan, t) + plan.song.gain);
    lv.gain.setValueAtTime(v(from), at);
    for (const t of levelPoints(plan)) if (t > from) lv.gain.linearRampToValueAtTime(v(t), when(t));
    lv.connect(fade.music);
    for (const p of plan.song.parts) {
      // Seams meet just before the beat, so the new part's first note is whole.
      const early = Math.min(p.fadeIn, 0.012, p.at, p.from);
      stretch(buffers.song, lv, p.at - early, p.from - early, p.len + early, gain(p.gain), p.fadeIn, p.fadeOut);
    }
  }
  plan.segs.forEach((s, i) => {
    const t0 = s.f0 / plan.fps, s0 = s.src / plan.fps, len = s.n / plan.fps, last = i === plan.segs.length - 1;
    const pre = i ? Math.min(PRE, s0) : 0;
    const tail = last ? 0 : Math.min(TAIL, Math.max(0, (s.clipFrames - s.src - s.n) / plan.fps));
    stretch(buffers.clips[s.clip], fade.game, t0 - pre, s0 - pre, pre + len + tail, gain(s.sound), pre || 0.008, last ? Math.min(0.5, len / 2) : tail || 0.03);
  });

  return {
    stop(t = ctx.currentTime, over = 0.03) {
      for (const g of Object.values(fade)) { g.gain.setValueAtTime(1, t); g.gain.linearRampToValueAtTime(0, t + over); }
      for (const s of sources) s.stop(t + over);
    }
  };
}

const LIMITER_DELAY = 0.006;               // the compressor node looks ahead this long
// The whole film's sound as a 16 bit WAV, exactly as long as its picture.
export async function mixToWav(plan, buffers, rate = 48000) {
  const length = Math.round(plan.seconds * rate), late = Math.round(LIMITER_DELAY * rate);
  const ctx = new OfflineAudioContext(2, length + late, rate);
  mix(ctx, plan, buffers, makeOutput(ctx, plan.mix));
  const sound = await ctx.startRendering();
  const bytes = new DataView(new ArrayBuffer(44 + length * 4));
  const text = (p, s) => [...s].forEach((c, i) => bytes.setUint8(p + i, c.charCodeAt(0)));
  text(0, 'RIFF'); bytes.setUint32(4, 36 + length * 4, true); text(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 2, true);
  bytes.setUint32(24, rate, true); bytes.setUint32(28, rate * 4, true); bytes.setUint16(32, 4, true); bytes.setUint16(34, 16, true);
  text(36, 'data'); bytes.setUint32(40, length * 4, true);
  for (let c = 0; c < 2; c++) {
    const d = sound.getChannelData(c);
    for (let i = 0; i < length; i++) bytes.setInt16(44 + i * 4 + c * 2, Math.max(-1, Math.min(1, d[i + late])) * 32767, true);
  }
  return bytes.buffer;
}
