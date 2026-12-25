// THE GAME'S OWN SOUND for any stretch of any race, as a wav. No music, nothing added.
//   node scratch/studio/gamesound.mjs --track riptide --seed 2521 --at 7.45 --seconds 5 --seats 3 --out x.wav
//   node scratch/studio/gamesound.mjs --track tidepool --seed 819 --at -3 --seconds 6 --seats 0,1,2,3 --out go.wav     at < 0: the countdown, GO rings on race second 0
//   node scratch/studio/gamesound.mjs --seconds 4 --cues "join@0.5,join@1.2" --out lobby.wav                           no race: lobby, results, menus (the game is silent there but for the join)
// --seats  whose picture is on screen: 3 = Leo's chase view alone, 0,1,2,3 = the split. These seats are the players on the couch:
//          the game voices their engines, tyres and boosts and hears the world from their karts; every other kart then sounds as a CPU kart does.
// --cues   name@second,... one-shots on top, at the level the game plays them for a player's own kart (OWN below)
// --engine dB on the engines alone, 0 = the game's own balance (engines sit about 20 dB under a slip, a hit or a rocket there)
// --only   name,... keeps only these cues and voices of the race (for measuring: --only engine_putt)
// The race is film.mjs's: same field, same cast, same 1/240 s steps. Wav second 0 is the picture of race second --at; the sound is decided once per
// 60 fps frame by the game's C++ (NativeAudio.js) and played by the game's own Audio.js on an offline context, as scripts/trailer/clip.mjs does it.
// Nothing is drawn. The level is the game's at its default volume.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { serveApp, launchBrowser, args } from '../../scripts/lib/capture.mjs';
import { interleave, quantize, toFloats, wav } from '../../scripts/lib/wav.mjs';

const PRE = 3;   // seconds of race rendered ahead of the clip and thrown away: voices settled, earlier cues ringing out
// The gains audio.cc gives a player's own kart (1, or AUD_PEAK); the countdown and the join as the game plays them. A pickup brings its roulette.
const OWN = { join: 1, countdown_tick: 1, countdown_go: 1, pickup: 1, lap: 1, rocket_hit: 1, banana_drop: .7, banana_slip: .7, monster_inflate: .7, monster_deflate: .7, land: .7 };

const IN_PAGE = async ({ track, seed, at, frames, seats, cues, only, engine, PRE, OWN }) => {
  const FPS = 60, SUB = 4, HZ = FPS * SUB, pre = PRE * FPS;
  let r = (seed * 7919 + Math.round((at || 0) * HZ) + 1) >>> 0;   // the cues' own jitter, the same at every render
  Math.random = () => { r = (r + 0x6D2B79F5) | 0; let t = Math.imul(r ^ (r >>> 15), 1 | r); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const w = window, { bootEngine } = await import('/display/boot.js'), { RaceAudio } = await import('/display/Audio.js');
  const { sim, audio: na, flow } = await bootEngine({ maxPlayers: w.MAX_PLAYERS, fieldSize: w.FIELD_SIZE, carModels: w.CAR_MODELS, carColors: w.CAR_COLORS,
    carNames: w.CAR_NAMES || [], carStatsRows: w.CAR_MODELS.map((_, i) => w.carStats(i)), totalLaps: w.TOTAL_LAPS });
  const dev = new RaceAudio((pre + frames + 1) / FPS), decide = new na.NativeAudioDecider(), events = [], sounds = [];
  dev.resume(); await dev.samplesReady;
  if (engine) {
    const own = dev._variant.bind(dev), g = dev.ctx.createGain(); g.gain.value = 10 ** (engine / 20); g.connect(dev.master);
    dev._variant = (id) => (id === 'engine_putt' ? { start: (c) => own(id).start(c, g) } : own(id));
  }
  const first = Math.round((at || 0) * HZ);
  const grid = at < PRE;   // the start line is within earshot: count down, else race from step 0 (the same race)
  let step = first, s = null, begin = 0;
  if (track) {
    const f = flow.benchField(track, 4, seed), CAST = [1, 3, 0, 2], st = {};   // film.mjs's cast
    f.field.forEach((e) => { st[e.carIndex] = e.stats; });
    f.field.forEach((e) => { if (!e.ai) { e.carIndex = CAST[e.peerIndex]; e.stats = st[e.carIndex] || e.stats; } });
    // who sits on the couch: an autopiloted seat that is not a player drives the same race (same controller, same grid), it is only not listened from
    f.bots.forEach((b) => { if (b.player) b.player = seats.includes(b.peerIndex); });
    s = new sim.NativeRaceSession(f.field, { trackId: track }, { bots: f.bots, seed, onRaceEvent: (e) => events.push({ t: step / HZ, ...e }), onRaceStart: () => events.push({ t: step / HZ, type: 'go' }) });
    begin = grid ? -w.COUNTDOWN_SECONDS * HZ - 1 : 0;   // the session's clock reaches GO one step past the full seconds
    step = begin;
  }
  let started = false;
  const frame = (n) => {   // the race up to step n, then one frame of the mix
    if (!s || n < begin) return [];
    if (!started) { started = true; decide.bind(s.h); if (grid) s.startCountdown(w.COUNTDOWN_SECONDS); else s.startBare(); }
    while (step < n) { step++; s.update(1000 / HZ); }
    return decide.frame(n / HZ * 1000).filter((c) => !c.music && (!only || only.includes(c.cue || c.voice)));
  };
  for (let k = Math.floor((first - begin) / SUB) - pre; k > 0; k--) frame(first - (pre + k) * SUB);   // unheard, up to the pre-roll
  const ctx = dev.ctx; let done;
  for (let i = 0; i < pre + frames; i++) {
    const t = (i - pre) / FPS, cmds = frame(first + (i - pre) * SUB);
    for (const c of cues) if (Math.round(c.t * FPS) === i - pre) {
      if (c.name.startsWith('countdown_')) cmds.push({ cue: 'countdown', part: c.name.slice(10) });
      else cmds.push({ cue: c.name, gain: OWN[c.name] }, ...(c.name === 'pickup' ? [{ cue: 'roulette', gain: 1 }] : []));
    }
    dev.apply(cmds);
    for (const c of cmds) if (c.cue) sounds.push({ t: +t.toFixed(3), cue: c.cue + (c.part ? '_' + c.part : ''), gain: +(c.gain ?? 1).toFixed(3) });
    const halt = ctx.suspend((i + 1) / FPS);
    if (i) await ctx.resume(); else done = ctx.startRendering();
    await halt;
  }
  await ctx.resume();
  const buf = await done, a = pre * ctx.sampleRate / FPS, n = frames * ctx.sampleRate / FPS, ch = [];
  for (let c = 0; c < 2; c++) {
    const u = new Uint8Array(buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)).slice(a, a + n).buffer); let b = '';
    for (let k = 0; k < u.length; k += 32768) b += String.fromCharCode.apply(null, u.subarray(k, k + 32768));
    ch.push(btoa(b));
  }
  return { ch, rate: ctx.sampleRate, events, sounds: sounds.filter((x) => x.t >= 0) };
};

// Answers { sounds: the one-shots heard, seconds from the clip's start; events: every race event up to the clip's end, race seconds }.
export async function gameSound({ track = null, seed = 1, at = 0, seconds, seats = [0], cues = [], only = null, engine = 0, out }) {
  const frames = Math.round(seconds * 60);
  if (!(frames > 0) || !out) throw new Error('gameSound needs seconds and out');
  for (const c of cues) if (!(c.name in OWN) || !(c.t >= 0 && c.t < seconds)) throw new Error(`no cue ${c.name}@${c.t}; have ${Object.keys(OWN).join(', ')}, inside the clip`);
  const app = await serveApp(), b = await launchBrowser();
  try {
    const p = await b.page();
    // an empty page of the game's origin: its modules, its engine and its sound, no screen
    await p.route('**/gamesound', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><script src="/shared/protocol.js"></script><script src="/partyplug/PartyFastlane.js"></script>' }));
    await p.goto(`http://127.0.0.1:${app.port}/gamesound`);
    const r = await p.evaluate(IN_PAGE, { track, seed, at, frames, seats, cues, only, engine, PRE, OWN });
    const q = quantize(interleave(r.ch.map(toFloats)));
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, wav(q.pcm, 2, r.rate).file);
    return { sounds: r.sounds, events: r.events, clipped: q.clipped };
  } finally { await b.close(); app.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // args() takes "-3" as a value: only a leading "--" opens a new option
  const A = args(), num = (x, d) => (x === undefined ? d : Number(x));
  const r = await gameSound({ track: A.track || null, seed: num(A.seed, 1), at: num(A.at, 0), seconds: num(A.seconds), out: A.out,
    seats: String(A.seats ?? '0').split(',').map(Number), engine: num(A.engine, 0), only: A.only ? A.only.split(',') : null,
    cues: A.cues ? A.cues.split(',').map((c) => ({ name: c.split('@')[0], t: Number(c.split('@')[1]) })) : [] });
  console.log(r.sounds.map((x) => `${x.t.toFixed(2)} ${x.cue} ${x.gain}`).join('\n'));
  console.log(A.out, r.clipped ? `CLIPPED ${r.clipped} samples` : 'ok');
}
