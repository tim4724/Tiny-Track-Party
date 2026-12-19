// Stage the approved art independently of the comparison gallery.
// Usage after the Riptide capture and Blender bake: node scripts/ui-pass/export.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drawings } from './illustrations.mjs';
import identity from './identity.js';
import protocol from '../../public/shared/protocol.js';
import { CUPS, TRACK_LIST } from '../../public/shared/tracks.js';

const out = new URL('../../public/assets/pit-pass/', import.meta.url);
const input = new URL('../../scratch/ui-pass/', import.meta.url);
fs.mkdirSync(out, { recursive: true });

function write(name, svg) {
  fs.writeFileSync(new URL(name + '.svg', out),
    svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ') + '\n');
}
function copy(file, name) {
  fs.copyFileSync(new URL(file + '.webp', input), new URL(name + '.webp', out));
}
function copyMiniatures() {
  for (const [i, { id }] of CUPS.entries()) copy('art/platform' + i, id);
  fs.mkdirSync(new URL('tracks/', out), { recursive: true });
  for (const { id } of TRACK_LIST) copy('art/track-' + id, 'tracks/' + id);
}
if (process.argv.includes('--miniatures')) {
  copyMiniatures();
  console.log('Pit Pass miniatures in', fileURLToPath(out));
  process.exit(0);
}
for (const [i, id] of protocol.CAR_MODELS.entries()) {
  for (const suffix of ['', '-right']) copy('art/grid-car' + i + suffix, id + suffix);
  copy('art/' + id + '.strip', id + '.strip');
}
if (process.argv.includes('--cars')) {
  console.log('Pit Pass cars in', fileURLToPath(out));
  process.exit(0);
}
for (const name of ['bolt', 'cube', 'brake', 'wheel', 'next', 'flag', 'crown', 'scan', 'check',
  'phone', 'play', 'clock', 'alert', 'offline', 'tv', 'exit']) {
  const svg = identity.icon(name);
  write(name, name === 'check' ? svg.replaceAll('currentColor', 'white') : svg);
}
write('wordmark', identity.logo(false));
fs.writeFileSync(new URL('trophy.svg', out), drawings.trophy + '\n');
copy('captures/welcome-riptide', 'riptide');
copyMiniatures();
console.log('Pit Pass artwork in', fileURLToPath(out));
