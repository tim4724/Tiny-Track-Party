// Plays a plan on a canvas like a finished film. One AudioContext is the clock; WebCodecs gives the exact frame that belongs to each moment,
// and the clip after the next cut is already decoded while the one before it still runs.
import { segAt } from './timeline.js';
import { mix, makeOutput, setLevels } from './mix.js';
import { loadVideo, loadImage, loadBuffers } from './media.js';

const AHEAD = 10;            // frames kept decoded in front of the picture
const PRIME = 1.5;           // seconds before a cut at which the next clip is decoded
const WRAP = 0.25;           // seconds before a loop's end at which its next round is scheduled

// Decodes one clip from one frame on. get(n) gives frame n as soon as it is there.
class Reader {
  constructor(clip, start) {
    this.clip = clip; this.start = start; this.want = start; this.ready = new Map(); this.next = 0; this.closed = false; this.sent = 0; this.got = 0;
    loadVideo(clip).then((v) => {
      if (this.closed) return;
      this.v = v;
      const i = v.samples.findIndex((s) => s.frame === Math.min(start, v.frames - 1));
      this.next = i; while (this.next > 0 && !v.samples[this.next].key) this.next--;
      this.dec = new VideoDecoder({ output: (f) => this.take(f), error: (e) => { console.error(clip.id, e.message); this.closed = true; } });
      this.dec.configure(v.config);
      this.feed();
    }).catch((e) => console.error(e));
  }
  take(f) {
    this.got++;
    const n = Math.round(f.timestamp * 60 / 1e6);
    if (this.closed || n < this.want) f.close(); else this.ready.set(n, f);
    this.feed();
  }
  feed() {
    const { v, dec } = this;
    if (!v || this.closed) return;
    // Enough input that the wanted frames come out, never so many pictures that the decoder runs out of them.
    while (this.next < v.samples.length && this.ready.size < AHEAD && this.sent - this.got < AHEAD) {
      const s = v.samples[this.next++];
      dec.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: Math.round(s.frame * 1e6 / 60), data: new Uint8Array(v.buf, s.at, s.size) }));
      this.sent++;
    }
    if (this.next >= v.samples.length && !this.flushed) { this.flushed = true; dec.flush().catch(() => {}); }
  }
  get(n) {
    this.want = n;
    for (const [k, f] of this.ready) if (k < n) { f.close(); this.ready.delete(k); }
    this.feed();
    return this.ready.get(n) || null;
  }
  has(n) { return n >= this.want && n <= this.want + AHEAD * 2; }
  close() { this.closed = true; for (const f of this.ready.values()) f.close(); this.ready.clear(); if (this.dec && this.dec.state !== 'closed') this.dec.close(); }
}

export class Player {
  constructor(canvas, data, on) {
    Object.assign(this, { canvas, data, on, plan: null, pos: 0, loop: null, playing: false, run: null, readers: [], images: new Map(), stats: null, asleep: false });
    this.g = canvas.getContext('2d', { alpha: false });
    requestAnimationFrame((t) => this.tick(t));
  }
  clip(id) { return this.data.clips.find((c) => c.id === id); }
  time() { return this.playing ? Math.min(Math.max(this.est ?? this.pos, this.run?.from ?? 0), this.plan.seconds) : this.pos; }

  setPlan(plan) {
    this.plan = plan; this.drawn = this.still = null;
    this.pos = Math.min(this.pos, Math.max(0, plan.seconds - 1 / 60));
    for (const t of plan.titles) if (!this.images.has(t.png)) { this.images.set(t.png, null); loadImage(t.png).then((i) => { this.images.set(t.png, i); this.drawn = null; }).catch((e) => console.error(e)); }
  }
  // Every clip of this plan in the page's memory, so that no cut waits for the network.
  load(plan) {
    this.on.loading?.(0, 1);
    let a = 0, b = 0; const n = plan.segs.length, tell = () => this.plan === plan && this.on.loading?.(a + b, 2 * n + 1);
    return Promise.all([loadBuffers(this.data, plan, (d) => { a = d; tell(); }), ...plan.segs.map((s) => loadVideo(this.clip(s.clip)).then(() => { b++; tell(); }))])
      .then(([buffers]) => { if (this.plan === plan) this.on.loading?.(1, 1); return buffers; });
  }

  // Call from a tap or a key: browsers let sound start only there.
  unlock() {
    if (!this.ctx) {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';      // iPhone: sound also with the ring switch on silent
      this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      this.out = makeOutput(this.ctx, this.plan.mix);
      this.ctx.onstatechange = () => { if (this.ctx.state !== 'running' && this.playing) this.pause(); };
    }
    if (this.ctx.state !== 'running') this.ctx.resume();
  }
  setMix(m) { if (this.out) setLevels(this.out, m, this.ctx); }

  // With `until` it plays that far and pauses there, on the last picture before it.
  async play(from = this.pos, until = null) {
    if (!this.plan.frames) return;
    this.unlock(); this.until = until;
    const plan = this.plan, order = (this.order = (this.order || 0) + 1);
    if (from >= plan.seconds - 0.05) from = 0;
    if (this.loop && (from < this.loop.from || from >= this.loop.to - 0.05)) from = this.loop.from;
    this.halt(); this.pos = from; this.drawn = null; this.starting = true; this.asleep = false; this.on.state?.();   // a change made meanwhile must go on playing
    let buffers;
    try { buffers = await this.load(plan); } catch (e) { if (this.order === order) { this.starting = false; this.on.state?.(); this.on.failed?.(e); } return; }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    if (this.order !== order || this.plan !== plan) return;                      // something newer was asked for meanwhile
    // The picture for the first moment first, then sound and picture together.
    for (let i = 0; i < 90 && !this.first(from); i++) await new Promise((r) => setTimeout(r, 10));
    if (this.order !== order || this.plan !== plan) return;
    this.buffers = buffers;
    this.begin(from, this.ctx.currentTime + 0.05);
    this.playing = true; this.starting = false; this.est = null; this.on.state?.();
  }
  first(t) { const f = this.frameAt(t), s = segAt(this.plan, f), r = this.reader(s, this.src(s, f)); return r.ready.has(this.src(s, f)); }
  begin(from, at) {
    const to = this.loop ? this.loop.to : this.until ?? this.plan.seconds;
    this.run = { at, from, to, sound: mix(this.ctx, this.plan, this.buffers, this.out, { at, from, to }) };
    if (!this.loop && this.until != null) this.run.sound.stop(at + to - from, 0.12);
  }
  halt() { this.run?.sound.stop(); this.after?.sound.stop(); this.run = this.after = null; this.playing = false; }
  pause() {
    this.order = (this.order || 0) + 1;
    if (this.starting) { this.starting = false; this.on.state?.(); }
    if (!this.playing) return;
    this.pos = Math.max(0, Math.min((this.last ?? 0) / 60, this.plan.seconds - 1 / 60)); this.halt(); this.on.state?.();
  }
  seek(t) {
    this.pos = Math.max(0, Math.min(t, this.plan.seconds - 1 / 60)); this.drawn = null;
    if (this.playing) return this.play(this.pos);
  }

  frameAt(t) { return Math.max(0, Math.min(this.plan.frames - 1, Math.floor(t * 60 + 1e-4))); }
  src(s, f) { return Math.min(s.clipFrames - 1, s.src + f - s.f0); }
  reader(s, n) {
    let r = this.readers.find((x) => !x.closed && x.clip.id === s.clip && x.has(n));
    if (!r) { r = new Reader(this.clip(s.clip), n); this.readers.push(r);
      if (this.readers.length > 3) this.readers.splice(this.readers.indexOf(this.readers.reduce((a, b) => (b !== r && (a === r || b.used < a.used) ? b : a), r)), 1)[0].close(); }
    r.used = this.ticks;
    return r;
  }

  // What the ear hears right now, in film seconds, smoothed so that the picture steps evenly.
  clock(now) {
    const ctx = this.ctx, heard = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    const raw = this.run.from + heard - this.run.at;
    const dt = Math.min(0.1, (now - this.lastNow) / 1000);
    if (this.est == null || Math.abs(raw - this.est - dt) > 0.08) this.est = raw; else { this.est += dt; this.est += (raw - this.est) * (raw < 0.5 + this.run.from ? 0.3 : 0.06); }
    this.raw = raw;
    return Math.max(this.run.from, this.est);                  // the sound starts a moment later: until then the first picture, not the one before it
  }

  tick(now) {
    requestAnimationFrame((t) => this.tick(t));
    this.ticks = (this.ticks || 0) + 1;
    if (this.plan?.frames) this.step(now);
    this.lastNow = now;
    if (this.ticks % 20 === 0) this.readers = this.readers.filter((r) => r.closed ? false : r.used > this.ticks - 40 || (r.close(), false));
  }
  step(now) {
    if (!this.playing) {
      if (this.asleep) return;                                  // the page still fetches its small pictures
      // While the head is dragged, finish the picture that is on its way before asking for the next one.
      if (this.drawn === null && this.still == null) this.still = this.frameAt(this.pos);
      if (this.still != null) { this.still = Math.min(this.still, this.plan.frames - 1); if (this.draw(this.still)) { const at = this.frameAt(this.pos); this.still = at === this.still ? null : at; this.drawn = this.pos; } }
      else { const f = this.frameAt(this.pos), s = segAt(this.plan, f); this.reader(s, this.src(s, f)); }
      return;
    }
    let t = this.clock(now);
    const { run } = this;
    if (this.loop && !this.after && t > run.to - WRAP) { this.after = run; const at = run.at + run.to - run.from; this.begin(this.loop.from, at); [this.run, this.after] = [run, this.run]; run.sound.stop(at, 0.02); }
    if (t >= run.to) {
      if (this.after) { this.run = this.after; this.after = null; this.est = t = this.run.from + t - run.to; this.last = null; }
      else { this.playing = false; this.run = null; this.pos = run.to - 1 / 60; this.last = null; this.on.state?.(); return; }
    }
    // One new picture per frame of film, without doubling or dropping when the clock and the screen rub against each other.
    let f = this.frameAt(t);
    const step = t * 60 - (this.last ?? -9);
    if (this.last != null && step > 0 && step < 0.6) f = this.last;
    else if (this.last != null && step >= 0.6 && step < 1.6 && f !== this.last) f = this.last + 1;
    f = Math.min(f, this.plan.frames - 1);
    const ok = f === this.last || this.draw(f);
    this.stats?.push({ now, raw: this.raw, frame: f, ok, run: this.run.at });
    this.last = f;
    // The clip after the next cut (or the loop's start).
    const s = segAt(this.plan, f), cut = (s.f0 + s.n) / 60, i = this.plan.segs.indexOf(s);
    if (cut - t < PRIME) {
      const wrap = this.loop && cut > this.loop.to - 0.01, n = wrap ? segAt(this.plan, this.frameAt(this.loop.from)) : this.plan.segs[i + 1];
      if (n) this.reader(n, this.src(n, wrap ? this.frameAt(this.loop.from) : n.f0));
    }
    this.on.time?.();
  }

  draw(f) {
    const { g, canvas, plan } = this, s = segAt(plan, f), n = this.src(s, f), pic = this.reader(s, n).get(n);
    if (!pic) return false;                                   // the last picture stays until this one is there
    if (this.blank !== false) { this.blank = false; this.on.first?.(); }
    g.globalAlpha = 1;
    g.drawImage(pic, 0, 0, canvas.width, canvas.height);
    for (const t of plan.titles) {
      const k = f - t.f0, img = this.images.get(t.png), fade = Math.min(12, t.n / 2);
      if (k < 0 || k >= t.n || !img) continue;
      g.globalAlpha = Math.max(0, Math.min(1, k / fade, t.hold ? 1 : (t.n - k) / fade));
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    return true;
  }
}
