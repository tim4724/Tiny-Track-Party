'use strict';

// The trailer the welcome board plays: the 4K master (cut.js) re-encoded for the web
// and committed under public/assets/trailer/, so the game's own server serves it.
//
//   npm run trailer        # render + cut → artwork/trailer/trailer.mp4
//   npm run trailer:web    # → public/assets/trailer/trailer-v7.mp4, then commit it
//   npm run trailer:web -- <master.mp4>   # from another 4K film
//
// trailer-v7.mp4 was made from another film, the kart racer trailer, not from the cut
// trailer.json describes; nothing in this tree rebuilds it. So bump OUT before a run
// without <master.mp4>.
//
// 1080p H.264 + AAC, the one pairing every browser and TV browser plays. faststart puts
// the index up front so playback starts before the download ends, and the server
// answers byte ranges, so seeking works. The size budget is held by
// tests/trailer-web.test.js: a recut is a new copy in git history and in the image's
// assets layer, which every deploy pulls.
//
// The Paper Balloon apps play this file from paperballoon.games/games-manifest.json and cache it
// by URL forever, so a recut must ship under a new name (trailer-v2.mp4, …): bump OUT,
// display/index.html, gallery-trailer.js and tests/trailer-web.test.js, then the manifest's `video` in
// Couch-Games and its bundled copies in Couch-Games-Controller.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MASTER = path.resolve(process.argv[2] || path.join(ROOT, 'artwork', 'trailer', 'trailer.mp4'));
const OUT = path.join(ROOT, 'public', 'assets', 'trailer', 'trailer-v7.mp4');

if (!fs.existsSync(MASTER)) throw new Error(`no master at ${path.relative(ROOT, MASTER)}: run npm run trailer first`);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync('ffmpeg', [
  '-loglevel', 'error', '-y', '-i', MASTER,
  '-vf', 'scale=1920:1080:flags=lanczos',
  // veryslow, not slow: the same quality in fewer bytes, which the budget in
  // tests/trailer-web.test.js needs.
  '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '29', '-pix_fmt', 'yuv420p',
  // The master's colour tags (cut.js), carried over so the web copy is read the same way.
  '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv',
  '-c:a', 'aac', '-b:a', '160k',
  '-movflags', '+faststart', OUT,
], { stdio: 'inherit' });
console.log(`${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB → ${path.relative(ROOT, OUT)}`);
