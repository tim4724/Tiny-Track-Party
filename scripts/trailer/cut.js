'use strict';

// Stitch rendered clips into the trailer: join the shots, lay the music bed under
// them, and put the game's own sounds back on top.
//
//   node scripts/trailer/cut.js                      # → artwork/trailer/trailer.mp4
//   node scripts/trailer/cut.js --music hyperfun     # another song than trailer.json's
//   node scripts/trailer/cut.js --xfade 0            # hard cuts instead of dissolves
//   node scripts/trailer/cut.js --nosfx 1            # music only
//   node scripts/trailer/cut.js --out /tmp/cut.mp4
//
// Also: --musicfrom (seconds into the song), --sfxvol / --musicvol (levels),
// --fade (tail length), --crf (quality).
//
// trailer.json is the edit: its shots in order, its song and where in the song the
// trailer starts. The trailer studio (/gallery-trailer.html) writes it, and reads
// timing() and the mix below so its preview plays what this cuts.
//
// THE SOUND IS THE GAME'S OWN MIX, rendered offline in lockstep with the frames
// (clip.mjs) and written beside each clip as <id>.wav: everything but the music,
// which is laid here as a bed.
//
// Music and the picture both fade at the tail, so the trailer ends rather than stopping.

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'artwork', 'trailer');
const MUSIC_DIR = path.join(ROOT, 'public', 'assets', 'audio', 'music');

function ff(cliArgs, label) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-v', 'error', ...cliArgs], { stdio: ['ignore', 'inherit', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${label} failed:\n${stderr}`))));
  });
}

// The dissolve at a join, unless a shot asks for its own (`xfade`, 0 for a hard
// cut). Short on purpose: long enough to take the edge off a cut, short enough
// that it still reads as one.
const XFADE = 0.25;
const FADE = 1.5;      // seconds of picture and sound fading out at the tail
const CLICK = 0.02;    // the sound's fade either side of a hard cut, against a click
const SFXVOL = 0.85;   // the game's sound over the bed: see cut()
const MUSICVOL = 0.55; // the bed under the game's sound

// Where each shot starts in the trailer, and how long the trailer runs. A dissolve
// OVERLAPS its two shots by its length; a hard cut does not.
function timing(shots, xfade = XFADE) {
  const joins = shots.map((s, i) => (i ? s.xfade ?? xfade : 0));
  let at = 0;
  const starts = shots.map((s, i) => {
    const start = i ? at - joins[i] : 0;
    at = start + s.seconds;
    return start;
  });
  return { starts, joins, total: at };
}

// Game sound sits ON TOP of the bed, so the bed steps back to `musicvol` to make
// room for it; `sfx: false` drops it and returns the music to full. The game's mix
// already went through its own master level and limiter, so `sfxvol` is a trim
// over that, not a balance of its parts. `musicFrom` is where in the song the
// trailer starts.
async function cut({ shots, clips, out, music = 'vivacity', musicFrom = 0, xfade = XFADE, fade = FADE, sfx = true,
  sfxvol = SFXVOL, musicvol = MUSICVOL, crf = 14 }) {
  const missing = shots.filter((s) => !fs.existsSync(path.join(clips, `${s.id}.mp4`))
                                   || !fs.existsSync(path.join(clips, `${s.id}.wav`)));
  if (missing.length) {
    throw new Error(`no clip for: ${missing.map((s) => s.id).join(', ')}\n` +
      `run: node scripts/trailer/render.js${missing.map((s) => ` --shot ${s.id}`).join('')}`);
  }
  const song = path.join(MUSIC_DIR, `${music}.mp3`);
  if (!fs.existsSync(song)) throw new Error(`no music at ${path.relative(ROOT, song)}`);
  const { starts, joins, total } = timing(shots, xfade);
  fade = Math.min(fade, total);   // a trailer shorter than the tail fades all through

  // Join the shots, one link of a chain at a time: a dissolve is an xfade whose
  // `offset` is where it starts in the running output, a hard cut a concat. Every
  // input is set on one timebase, which the two need to meet.
  const span = (s) => ['-t', String(s.seconds)];
  const inputs = shots.flatMap((s) => [...span(s), '-i', path.join(clips, `${s.id}.mp4`)]);
  const steps = shots.map((_, i) => `[${i}:v]settb=AVTB[v${i}]`);
  let joined = '[v0]';
  shots.forEach((s, i) => {
    if (!i) return;
    const link = i === shots.length - 1 ? '[joined]' : `[x${i}]`;
    steps.push(joins[i] > 0
      ? `${joined}[v${i}]xfade=transition=fade:duration=${joins[i]}:offset=${starts[i].toFixed(3)}${link}`
      : `${joined}[v${i}]concat=n=2:v=1:a=0${link}`);
    joined = link;
  });

  // GAME SOUND. Each clip's wav is the display's own mix over exactly that clip's
  // frames, so it goes where its picture goes: delayed to the clip's start, and faded
  // across the dissolve at each join so two engines never sit on top of each other
  // where the pictures overlap.
  const musicIdx = shots.length;
  const sounds = sfx ? shots.map((s, i) => {
    const f = [];
    if (i > 0) f.push(`afade=t=in:d=${joins[i] || CLICK}`);
    if (i < shots.length - 1) {
      const d = joins[i + 1] || CLICK;
      f.push(`afade=t=out:st=${(s.seconds - d).toFixed(3)}:d=${d}`);
    }
    f.push(`adelay=${Math.round(starts[i] * 1000)}:all=1`, `volume=${sfxvol.toFixed(3)}`);
    return { file: path.join(clips, `${s.id}.wav`), span: span(s), filter: `[${musicIdx + 1 + i}:a]${f.join(',')}[c${i}]` };
  }) : [];
  // The tail fade is the whole mix's, game sound included: an explosion in the
  // last clip must go out with the picture, not ring on over black.
  const bed = `[${musicIdx}:a]volume=${sounds.length ? musicvol : 1}[bed]`;
  const tail = `atrim=0:${total.toFixed(2)},afade=t=out:st=${(total - fade).toFixed(2)}:d=${fade}[a]`;
  const mix = sounds.length
    ? `${bed};${sounds.map((c) => c.filter).join(';')};[bed]${sounds.map((_, k) => `[c${k}]`).join('')}amix=inputs=${sounds.length + 1}:normalize=0:dropout_transition=0,${tail}`
    : `${bed};[bed]${tail}`;

  fs.mkdirSync(path.dirname(out), { recursive: true });
  await ff([
    ...inputs,
    '-ss', String(musicFrom), '-i', song,
    ...sounds.flatMap((c) => [...c.span, '-i', c.file]),
    '-filter_complex',
    `${steps.join(';')};${joined}fade=t=out:st=${(total - fade).toFixed(2)}:d=${fade}[v];${mix}`,
    '-map', '[v]', '-map', '[a]',
    // The master's crf is a notch finer than its clips' (16): the tail fade means
    // the picture is re-encoded, a second generation over an already-lossy source,
    // and more bits keep that step from compounding. Flat-shaded art compresses
    // well, so the extra size is small.
    '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    // The clips' own colour (clip.mjs COLOR_TAGS), stamped on the cut too: the
    // re-encode keeps their YUV as it is, and a cut without the tags would hand
    // QuickTime the same guesswork the clips were tagged to avoid.
    '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', out,
  ], 'mux');
  return { seconds: total };
}

// The music bed is one of the shipped race songs, and every one of those is CC-BY:
// see public/assets/audio/music/CREDITS.txt, which says attribution is required
// before public release. A trailer is a public release, and it carries no licenses
// page the way the game does, so the credit is printed rather than forgotten.
function attribution(music) {
  const song = music.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return `"${song}" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/)`;
}

async function main() {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
  const trailer = require('./trailer.json');
  const music = args.music || trailer.music;
  const out = path.resolve(ROOT, args.out || path.join(DIR, 'trailer.mp4'));
  const num = (k) => (args[k] == null ? undefined : parseFloat(args[k]));
  const { seconds } = await cut({
    shots: trailer.shots, clips: path.join(DIR, 'clips'), out, music, musicFrom: num('musicfrom') ?? trailer.musicFrom,
    xfade: num('xfade'), fade: num('fade'), sfx: args.nosfx == null, sfxvol: num('sfxvol'), musicvol: num('musicvol'), crf: args.crf
  });
  const mb = (fs.statSync(out).size / 1e6).toFixed(1);
  console.log(`${trailer.shots.length} shots, ${seconds.toFixed(1)}s, ${mb} MB → ${path.relative(ROOT, out)}`);
  console.log(`\nATTRIBUTION REQUIRED wherever this is published (CC-BY 4.0):\n  ${attribution(music)}`);
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { cut, timing, attribution, XFADE, FADE, CLICK, SFXVOL, MUSICVOL };
