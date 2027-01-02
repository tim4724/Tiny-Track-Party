// One trailer SHOT to one clip, offline and frame by frame: <dir>/<id>.mp4, with the
// game's own sound beside it as <id>.wav and muxed into the mp4. render.js makes the
// 4K master's clips with it and studio.mjs the previews, so a shot picked in the
// studio renders into the master as the same race.
//
// A SHOT is one entry of trailer.json's `shots`:
//
//   id        file stem; unique
//   track     a catalogue id (shared/tracks.js). The track picks the biome.
//   scenario  'racing', or 'chain': the only scenario that COUNTS DOWN. It holds
//             the field until GO (3.02 s in), so a launch can be filmed. The
//             countdown's banner is never in the picture.
//   camera    a key of CAMERAS below: the picture.
//   players   optional: the race's player seats, autopiloted at the back of the
//             grid. Every camera films the same race on them. Without it the race
//             has as many as the camera has cells, so changing the camera races a
//             different race (shots from before it).
//   hud       optional true: the game's HUD over the picture (place, lap, items,
//             name tags, steer bars). The picture only: the race is the same.
//   intro     optional true, with 'chain': it opens on the title and the lobby, where
//             the players join one by one, instead of on the grid. `room` is the code there.
//   seed      the race's deal
//   warmup    seconds stepped before the first captured frame: the take. Stepped
//             undrawn, so it is cheap, and the first drawn frame is the one drawing
//             every frame would have reached (Stage.setUndrawn).
//   seconds   captured length
//   xfade     optional seconds of dissolve from the shot before (cut.js's XFADE
//             unless it says; 0 is a hard cut). The edit only: the clip is the same.
//
// WHY FRAME BY FRAME, and not a screen recording: the display steps a FIXED 1/60 s per
// frame drawn (Stage.setFixedStep), however long the frame takes to draw or to read
// back. The output is a clean 60 fps, being slow costs only wall clock, and a shot
// renders identically next week. Headless on macOS is ANGLE-Metal (lib/capture.mjs),
// so the scene is drawn on the GPU without a window.
//
// THE SOUND IS RENDERED THE SAME WAY. `?offlineaudio` puts the game's Web Audio graph
// on an OfflineAudioContext, and after every frame stepped here that context is
// rendered up to the next frame boundary and halted. The commands the frame applied
// were scheduled on the context's own clock, so what comes out is the mix the game
// would have played over exactly these frames. The music is not in it: it is a
// streamed element outside the graph, and cut.js lays the bed itself.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { displayURL, hideChrome } from '../lib/capture.mjs';
import { interleave, quantize, wav } from '../lib/wav.mjs';

export const FPS = 60;
// The page every shot is laid out on, at any scale: the master is this at
// deviceScaleFactor 2, a preview at 1, and the studio's live player scales a page
// of this size into its card, so the HUD sits in all of them as it does here.
export const LAYOUT = { width: 1920, height: 1080 };

// The picture: the game's own chase cells, one, two or four of them, or one camera
// on the lead battle from outside the circuit (CAM.FOLLOW, the overview the lobby
// also cuts to). A cell follows each of the race's first player seats.
export const CAMERAS = {
  '1p': { label: '1P chase', cells: 1 },
  '2p': { label: '2P split', cells: 2 },
  '4p': { label: '4P split', cells: 4 },
  follow: { label: 'Overview', cells: 1, cam: 'follow' }
};

// The HD colour, SAID SO. The frames are sRGB and the clip is HD video, and they meet
// in the RGB to YUV conversion: left to itself ffmpeg converts with the BT.601 matrix
// and tags nothing, every HD player assumes BT.709, and QuickTime, given no tags, adds
// a gamma guess on top that reads as a washed-out picture. cut.js and web.js stamp the
// same tags on what they make from these clips.
export const COLOR_TAGS = ['-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv'];

// The display page's parameters for a shot's race: everything that makes it the
// race it is, stepped 1/FPS s a frame from the first. The capture below, the
// studio's scout and the studio's live player all load a shot through this, so a
// frame counted by one is the same frame of the same race in the others.
export function shotParams(shot) {
  const view = CAMERAS[shot.camera];
  if (!view) throw new Error(`${shot.id}: no camera '${shot.camera}' (have ${Object.keys(CAMERAS).join(', ')})`);
  return {
    scenario: shot.scenario, players: shot.players ?? view.cells, cells: view.cells, track: shot.track, seed: shot.seed, hud: shot.hud ? null : 0, countdown: shot.intro ? null : 0, room: shot.room,
    cam: view.cam, fixedstep: FPS
  };
}

// Load the shot's race on the capture clock, nothing stepped yet.
export async function openShot(page, origin, shot, { dsf, audioSeconds = 0 }) {
  const params = shotParams(shot);
  // An explicit render scale latches the shell's own resolution choice off, so
  // dsf is what reaches the canvas and a capture cannot change size halfway.
  await page.goto(displayURL(origin, { ...params, dpr: dsf, offlineaudio: audioSeconds || null }));
  // The whole field, not a timeout: a lost GL context shows up here as cars that
  // never arrive rather than as a clip of an empty track.
  // An intro has no race yet, only the lobby's drive.
  await page.waitForFunction(({ n, intro }) => window.__scene?.sceneBuilt() && (intro || window.__engine) &&
    window.__pump && window.__preview && window.__scene.cars.size >= n,
  { n: params.players, intro: !!shot.intro }, { timeout: 90000, polling: 150 });
  await page.evaluate(() => document.fonts.ready);
  await hideChrome(page);
}

// ONE FIXED STEP, with its sound. start() re-arms the loop, pauseAfterFrame() halts it
// after one iteration, the capture clock pumps that iteration, and onAfterFrame fires
// with the drawing buffer still holding the picture (or after an undrawn step).
//
// Then the sound: render the context up to the next frame boundary and halt there.
// Boundaries are absolute (i / fps), not accumulated, since suspend() rounds to the
// 128-sample render quantum. The first frame starts the render; every later one resumes.
const STEP_ONE = async ({ i, fps, undrawn }) => {
  const scene = window.__scene;
  scene.setUndrawn(undrawn);
  await new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error('frame never presented')), 30000);
    scene.onAfterFrame = () => { scene.onAfterFrame = null; clearTimeout(t); done(); };
    scene.start();
    scene.pauseAfterFrame();
    window.__pump(1000 / fps);
  });
  const ctx = window.__audio.ctx;
  const halt = ctx.suspend((i + 1) / fps);
  if (i === 0) window.__audioRendered = ctx.startRendering();
  else await ctx.resume();
  await halt;
};

// Run the context out and hand back the captured span, one Float32Array per channel.
const AUDIO_FINISH = async ({ warm, total, fps }) => {
  const ctx = window.__audio.ctx;
  await ctx.resume();
  const buf = await window.__audioRendered;
  const from = Math.round(warm * ctx.sampleRate / fps);
  const n = Math.max(0, Math.min(Math.round(total * ctx.sampleRate / fps), buf.length - from));
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice(from, from + n));
  return { sampleRate: ctx.sampleRate, channels };
};

// `page` is LAYOUT at deviceScaleFactor `dsf`: the layout is the same at every
// scale, so a preview at 1 frames the HUD as the 4K master at 2 does.
// `jpeg` reads frames back as JPEG, three times faster than PNG at 1080p, for
// previews; the master reads lossless PNG. `soundOnly` re-runs the race for the
// wav and leaves the picture alone: the sound comes from the sim, and a readback
// costs far more than a step. `dress` is given the loaded page before its first step, to
// lay something over the picture.
export async function renderClip(page, origin, shot, { dir, dsf, crf, preset = 'slow', jpeg = false, soundOnly = false, keepFrames = false, dress, onFrame }) {
  const warm = Math.round((shot.warmup || 0) * FPS);
  const total = Math.round(shot.seconds * FPS);
  const frameDir = path.join(dir, 'frames', shot.id);
  if (!soundOnly) {
    fs.rmSync(frameDir, { recursive: true, force: true });
    fs.mkdirSync(frameDir, { recursive: true });
  }
  // Long enough for the warmup, the shot and the boundary after the last frame
  // (suspend() cannot land on the very end).
  await openShot(page, origin, shot, { dsf, audioSeconds: (warm + total + 1) / FPS });
  await dress?.(page);
  // Open the sound: the context, and the recorded cues decoded into it. Live, a
  // gesture does this and the decode lands during the lobby.
  await page.evaluate(() => { window.__audio.resume(); return window.__audio.samplesReady; });

  const ext = jpeg ? 'jpg' : 'png';
  for (let i = 0; i < warm + total; i++) {
    // The frame before the first captured one is drawn too, so a camera or
    // effect that settles on its first drawn frame has done so by the clip.
    const undrawn = soundOnly || i < warm - 1;
    await page.evaluate(STEP_ONE, { i, fps: FPS, undrawn });
    if (i < warm || soundOnly) continue;
    const k = i - warm;
    await page.screenshot({ path: path.join(frameDir, `${String(k).padStart(5, '0')}.${ext}`), ...(jpeg && { quality: 90 }) });
    onFrame?.(k + 1, total);
  }

  // A clamped render surface is silent: it still writes valid frames, just soft
  // ones. So assert the buffer rather than trusting it.
  const surface = await page.evaluate(() => {
    const c = document.getElementById('scene-canvas');
    return c && { w: c.width, h: c.height };
  });
  const want = Math.round(page.viewportSize().width * dsf);
  if (!surface) throw new Error('no #scene-canvas: the display never booted its renderer');
  if (surface.w < want) throw new Error(`render surface is ${surface.w}x${surface.h}, wanted ${want} wide: the display clamped its resolution`);

  const sound = await page.evaluate(AUDIO_FINISH, { warm, total, fps: FPS });
  const wavFile = path.join(dir, `${shot.id}.wav`);
  fs.writeFileSync(wavFile, wav(quantize(interleave(sound.channels)).pcm, sound.channels.length, sound.sampleRate).file);
  if (soundOnly) return { surface };

  const ff = spawnSync('ffmpeg', [
    '-y', '-v', 'error', '-framerate', String(FPS), '-i', path.join(frameDir, `%05d.${ext}`), '-i', wavFile,
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...COLOR_TAGS,
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf),
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', path.join(dir, `${shot.id}.mp4`)
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (ff.status !== 0) throw new Error(`ffmpeg failed for ${shot.id}:\n${ff.stderr}`);
  if (!keepFrames) fs.rmSync(frameDir, { recursive: true, force: true });
  return { surface };
}
