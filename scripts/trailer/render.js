'use strict';

// Render the trailer's shots (trailer.json) to 4K clips, offline, frame by frame
// (clip.mjs says how). cut.js then stitches them into the master.
//
//   node scripts/trailer/render.js                      # every shot in trailer.json
//   node scripts/trailer/render.js --shot <id>          # one shot (repeatable)
//   node scripts/trailer/render.js --shot <id> --warmup 12.5   # try another take
//   node scripts/trailer/render.js --preview            # 1080p, for pacing
//   node scripts/trailer/render.js --soundonly          # re-render the SOUND only
//   node scripts/trailer/render.js --headed             # in a window
//
// --seed/--warmup/--seconds override the named shot's fields for this run only. The
// render is deterministic, so a take found that way is the take trailer.json gets.
//
// Output: artwork/trailer/clips/<id>.mp4, with its sound beside it as <id>.wav.

const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'artwork', 'trailer', 'clips');

async function main() {
  const { args: parseArgs, serveApp, launchBrowser } = await import('../lib/capture.mjs');
  const { LAYOUT, renderClip } = await import('./clip.mjs');
  const args = parseArgs();
  const SHOTS = require('./trailer.json').shots;
  const ids = process.argv.flatMap((a, i, all) => (a === '--shot' ? [all[i + 1]] : []));
  const override = {};
  for (const k of ['seed', 'warmup', 'seconds']) if (args[k] != null) override[k] = parseFloat(args[k]);
  const shots = ids.length
    ? ids.map((id) => {
      const s = SHOTS.find((x) => x.id === id);
      if (!s) throw new Error(`no shot '${id}' in trailer.json (have: ${SHOTS.map((x) => x.id).join(', ')})`);
      return { ...s, ...override };
    })
    : SHOTS;
  // LAYOUT at deviceScaleFactor 2 is a true 4K, and 2 is also the renderer's own
  // pixel-ratio cap. A preview keeps the layout and halves the scale.
  const dsf = args.preview ? 1 : 2;
  const crf = args.crf || (args.preview ? 23 : 16);

  const app = await serveApp();
  const browser = await launchBrowser({ headed: !!args.headed, fixedFrames: true });
  try {
    const page = await browser.page({ viewport: LAYOUT, deviceScaleFactor: dsf });
    page.on('console', (m) => { if (m.type() === 'error') console.error('[console]', m.text()); });
    console.log(`Rendering ${shots.length} shot(s) at ${LAYOUT.width * dsf}x${LAYOUT.height * dsf}`);
    for (const shot of shots) {
      const t0 = Date.now();
      const { surface } = await renderClip(page, app.port, shot, {
        dir: OUT, dsf, crf, soundOnly: !!args.soundonly, keepFrames: !!args.keepframes,
        onFrame: (k, n) => { if (k % 60 === 0) process.stdout.write(`    ${k}/${n} frames\r`); }
      });
      const secs = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`  ${shot.id}: ${args.soundonly ? 'sound only' : `${surface.w}x${surface.h}`} in ${secs}s`);
    }
    console.log(`\nClips in ${path.relative(ROOT, OUT)}/: run scripts/trailer/cut.js to stitch.`);
  } finally {
    await browser.close();
    app.close();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
