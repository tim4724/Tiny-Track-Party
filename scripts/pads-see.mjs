// PADS AND PUDDLES, FROM THE SEAT: how long a racer sees each puddle coming, and
// how much straight road each boost pad has. The review page is
// /gallery-pads.html; the placement rule is track-gen.mjs's placeFurniture,
// which knows the road alone, so this is the check that the world (a hill, a
// tree, a set piece) hides none of them.
//
// SIGHT is counted on the bend lap (window.__landmarks.bends, `slicks`): a puddle
// is in sight while SIGHT_PX of its own pixels show in a 960x540 cell. The road
// beside it does not count: out of a hairpin the far kerb shows long before the
// puddle. The bar is low because a flat puddle far up a clear straight is only that
// big, its cones a good deal taller: under it something hides it. No car is drawn,
// so none counts as hiding one. `lead` is how long that held without a break up to
// REACH short of it, where the car covers it. Under LEAD_MIN is a surprise (*).
//
// STRAIGHT is the road before and after a spot that turns less than TOL.
//
// Usage: npm run see:pads [-- --track a,b]
import { serveApp, launchBrowser, displayURL, waitForScene, args } from './lib/capture.mjs';
import { init as initTrack, buildTrack, trackSweep } from './native-track.mjs';

const SIGHT_PX = 10, REACH = 4, LEAD_MIN = 1.5, STEP = 0.5, TOL = 12;
const PAGES = 3;   // laps are stepped one frame at a time: a few pages share the GPU well

const a = args();
const { TRACK_LIST } = await import('../public/shared/tracks.js');
const all = TRACK_LIST.map((t) => t.id);
const ids = a.track ? String(a.track).split(',') : all;
for (const id of ids) if (!all.includes(id)) throw new Error(`unknown track ${id}`);
await initTrack();

const wrap = (v, len) => ((v % len) + len) % len;

function leadOf(lap, s, j) {
  const { frames, length, every } = lap;
  const n = frames.length;
  const ahead = (i) => wrap(s - frames[wrap(i, n)].s, length);
  const inSight = (i) => (frames[wrap(i, n)].slick?.[j] || 0) >= SIGHT_PX;
  let last = 0;
  for (let i = 0; i < n; i++) if (ahead(i) >= REACH && (ahead(last) < REACH || ahead(i) < ahead(last))) last = i;
  // One dropped sample is bridged.
  let i = last, first = null;
  while (last - i < n && (inSight(i) || inSight(i - 1))) { if (inSight(i)) first = i; i--; }
  if (first === null) return 0;
  const v = wrap(frames[wrap(last + 1, n)].s - frames[last].s, length) / every;
  return (last - first) * every + ahead(last) / v;
}

function straightOf(sweep, s) {
  const n = sweep.length - 1;
  const heading = (i) => { const { tangent } = sweep[wrap(i, n)]; return Math.atan2(tangent.x, tangent.z); };
  const at = Math.round(s / STEP);
  return [-1, 1].map((dir) => {
    let m = 1;
    for (; m < n; m++) {
      const d = heading(at + dir * m) - heading(at);
      if (Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI > TOL) break;
    }
    return (m - 1) * STEP;
  });
}

const app = await serveApp();
const browser = await launchBrowser();
const queue = [...ids], lines = new Map();
try {
  await Promise.all(Array.from({ length: Math.min(PAGES, ids.length) }, async () => {
    const page = await browser.page({ viewport: { width: 960, height: 540 } });
    await page.goto(displayURL(app.port, { scenario: 'landmarks', track: queue[0], players: 1, dpr: 1 }));
    await waitForScene(page, { timeout: 180000 });
    await page.waitForFunction(() => window.__landmarks, null, { timeout: 180000, polling: 250 });
    for (let id = queue.shift(); id; id = queue.shift()) {
      const built = buildTrack(id);
      const lap = await page.evaluate(async ([t, slicks]) => {
        const l = window.__landmarks;
        await l.ready();
        if (l.trackId() !== t) await l.track(t);
        return l.bends({ every: 0.1, slicks });
      }, [id, built.hazards.map((h) => h.s)]);
      const sweep = trackSweep(id, STEP);
      const road = (o) => {
        const [before, after] = straightOf(sweep, o.s);
        return `s ${o.s.toFixed(0).padStart(3)}  straight ${before.toFixed(0)} before, ${after.toFixed(0)} after`;
      };
      lines.set(id, [id,
        ...built.hazards.map((h, j) => {
          const lead = leadOf(lap, h.s, j);
          return `  ${lead < LEAD_MIN ? '*' : ' '} puddle ${road(h)}  in sight ${lead.toFixed(1)} s`;
        }),
        ...built.pads.filter((p) => p.shape !== 'strip').map((p) => `    pad    ${road(p)}`)].join('\n'));
    }
  }));
  for (const id of ids) console.log(lines.get(id));
} finally {
  await browser.close();
  await app.close();
}
