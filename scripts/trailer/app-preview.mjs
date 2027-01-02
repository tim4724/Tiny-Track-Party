// The App Store's app preview for Apple TV: what a player sees, in under 30 seconds.
//
//   node scripts/trailer/app-preview.mjs                  # film and cut
//   node scripts/trailer/app-preview.mjs --shot phone     # film one shot again, and cut
//   node scripts/trailer/app-preview.mjs --cut            # cut what is filmed
//   ... --draft                                           # quicker frames, for pacing: app-preview-draft.mp4 alone
//
//   → artwork/trailer/app-preview.mp4               the file App Store Connect takes
//   → public/assets/trailer/app-preview.mp4         the same cut, light, for /gallery-trailer.html
//
// NOT A CUT OF THE TRAILER. Apple takes 15 to 30 seconds at 1920x1080 and 30 fps, and
// only "video screen captures of the app itself" (App Review 2.3.4): no rooms, no hands,
// no free camera, no other platform. So every shot is a player's own screen with its HUD.
// Captions and overlays are allowed, which is how the phone gets into the picture: it is
// the store screenshots' phone (lib/store-board.mjs), steered by the car it stands beside.
// The store plays it muted, so the captions carry it.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, args as parseArgs, launchBrowser, serveApp } from '../lib/capture.mjs';
import { OVERLAY_CSS, phoneMarkup, phoneReady, steerArgs, steerPhone } from '../lib/store-board.mjs';
import { LAYOUT, renderClip } from './clip.mjs';

const { attribution, cut } = createRequire(import.meta.url)('./cut.js');

// The lobby prints the address it is served from, so the page is loaded from the live one
// and answered by this tree's server.
const LIVE = 'https://tinytrack.paperballoon.games';
const MUSIC = 'vivacity';
const MAX_SECONDS = 30;

// clip.mjs's shots, plus what lies over each: a `title` in one of the places below, the
// `phone`, the `logo`.
// In the order a party goes: join, steer, race together. The store's default still is the
// frame at 5 s, which is the phone.
const PLACES = {
  top: 'inset: 120px 0 auto',
  foot: 'inset: auto 0 22px',              // between the lower cells' steer bars
  lobby: 'inset: 70px 130px auto 460px'    // over the road, clear of the QR column
};
const race = { scenario: 'racing', hud: true, xfade: 0, players: 4 };
const tracks = { ...race, camera: '1p', seconds: 1.5, title: '20 tracks', place: 'top' };
const SHOTS = [
  { id: 'lobby', track: 'tidepool', scenario: 'chain', intro: true, room: 'PLAY', hud: true, camera: '4p', seed: 1, warmup: 3.2, seconds: 3.6, xfade: 0,
    title: 'Scan the code to join', place: 'lobby' },
  // Steered by tilt alone: a drift would need the phone to tap BRAKE.
  { ...race, id: 'phone', track: 'gulch', camera: '1p', players: 1, seed: 2, warmup: 5, seconds: 5.5,
    title: 'Your phone is the controller', place: 'top', phone: true },
  { ...race, id: 'party', track: 'tidepool', camera: '4p', seed: 1, warmup: 19.5, seconds: 3.2, title: '1 to 4 players', place: 'foot' },
  { ...race, id: 'rocket', track: 'tangle', camera: '4p', seed: 7926, warmup: 76.85, seconds: 3.6 },
  { ...tracks, id: 'cove', track: 'cove', seed: 10170, warmup: 15 },
  { ...tracks, id: 'avalanche', track: 'avalanche', seed: 3, warmup: 13.95 },
  { ...tracks, id: 'pretzel', track: 'pretzel', seed: 3, warmup: 42.3 },
  { ...tracks, id: 'skysnake', track: 'skysnake', seed: 3, warmup: 33.9, seconds: 1.7 },
  { ...race, id: 'logo', track: 'powder', camera: '1p', seed: 1, warmup: 6, seconds: 3, xfade: 0.25, logo: true }
];

async function dress(page, shot) {
  await page.addStyleTag({ content: `${OVERLAY_CSS}
    #store { position: fixed; inset: 0; z-index: 99; pointer-events: none; }
    #store .store-title { ${PLACES[shot.place] ?? ''}; color: #fff; -webkit-text-stroke: 16px var(--ink); paint-order: stroke fill; }
    #store .store-phone { left: 92px; bottom: 120px; transform-origin: 50% 50%; margin: 0 0 -60px -128px; }
    #store .wordmark { position: absolute; left: 510px; top: 130px; width: 900px;
      filter: drop-shadow(6px 0 #fff) drop-shadow(-6px 0 #fff) drop-shadow(0 6px #fff) drop-shadow(0 -6px #fff); }` });
  await page.evaluate(({ title, phone, logo }) => {
    const store = document.createElement('div');
    store.id = 'store';
    store.innerHTML = `${phone ?? ''}${logo ? '<div class="wordmark"><span>TINY TRACK</span><span class="l2">PARTY!</span></div>' : ''}`;
    if (title) store.append(Object.assign(document.createElement('h1'), { className: 'store-title', textContent: title }));
    document.body.append(store);
  }, { title: shot.title, logo: shot.logo, phone: shot.phone && phoneMarkup(0) });
  await page.evaluate(() => document.fonts.ready);
  if (!shot.phone) return;
  await phoneReady(page);
  // After every step: the bar eases as the TV's does, the phone as a hand would.
  await page.evaluate(({ steer, still }) => {
    const turn = new Function(`return (${steer})`)();
    const pump = window.__pump;
    let bar = 0, lean = 0;
    window.__pump = (ms) => {
      pump(ms);
      const want = window.__engine.getSnapshot().cars.find((c) => c.id === window.__scene._order[0]).steerInput;
      bar += (want - bar) * (1 - Math.exp(-ms / 50));
      lean += (want - lean) * (1 - Math.exp(-ms / 130));
      turn({ ...still, bar, lean });
    };
  }, { steer: String(steerPhone), still: steerArgs(0, 0.74) });
}

const args = parseArgs();
const OUT = path.join(ROOT, 'artwork', 'trailer');
// A draft keeps its own clips and film: its clips are another size, and it is not for the store.
const NAME = args.draft ? 'app-preview-draft' : 'app-preview';
const CLIPS = path.join(OUT, NAME);

async function film(shots) {
  const app = await serveApp();
  const browser = await launchBrowser({ fixedFrames: true });
  const dsf = args.draft ? 1 : 2;
  const queue = [...shots];
  // Three pages share the readback at twice one page's rate (studio.mjs, LANES).
  const lane = async () => {
    for (let shot; (shot = queue.shift());) {
      const page = await browser.page({ viewport: LAYOUT, deviceScaleFactor: dsf, bypassCSP: true });
      await page.route(`${LIVE}/**`, async (route) => {
        const url = new URL(route.request().url());
        await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${app.port}${url.pathname}${url.search}` }) });
      });
      await renderClip(page, LIVE, shot, { dir: CLIPS, dsf, crf: 14, jpeg: !!args.draft, dress: (p) => dress(p, shot) });
      await page.context().close();
      console.log(`  ${shot.id}`);
    }
  };
  try {
    await Promise.all([lane(), lane(), lane()]);
  } finally {
    await browser.close();
    app.close();
  }
}

if (!args.cut) {
  const shots = args.shot ? SHOTS.filter((s) => s.id === args.shot) : SHOTS;
  if (!shots.length) throw new Error(`no shot '${args.shot}' (have: ${SHOTS.map((s) => s.id).join(', ')})`);
  await film(shots);
}
const joined = path.join(CLIPS, 'joined.mp4');
const { seconds } = await cut({ shots: SHOTS, clips: CLIPS, out: joined, music: MUSIC, fade: 0.8, crf: 10 });
if (seconds > MAX_SECONDS) throw new Error(`${seconds.toFixed(1)} s: the App Store takes ${MAX_SECONDS}`);

const encode = (out, video, audio) => {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', joined, '-vf', `fps=30,scale=${LAYOUT.width}:${LAYOUT.height}:flags=lanczos`,
    '-c:v', 'libx264', '-preset', 'veryslow', '-profile:v', 'high', '-level', '4.0', '-pix_fmt', 'yuv420p', ...video,
    '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv',
    '-c:a', 'aac', '-b:a', audio, '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out], { stdio: 'inherit' });
  console.log(`${seconds.toFixed(1)} s, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB → ${path.relative(ROOT, out)}`);
};
encode(path.join(OUT, `${NAME}.mp4`), ['-b:v', '11M', '-maxrate', '12M', '-bufsize', '24M'], '256k');
if (!args.draft) encode(path.join(ROOT, 'public', 'assets', 'trailer', 'app-preview.mp4'), ['-crf', '26'], '160k');
console.log(`\nATTRIBUTION REQUIRED wherever this is published (CC-BY 4.0):\n  ${attribution(MUSIC)}`);
