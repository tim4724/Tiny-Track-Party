// Gives every file of a tree the time its CONTENT first went up, so the upload
// (hetzner-deploy.yml) sends only what changed:
//   node scripts/deploy-mtimes.mjs <dir> <previous manifest> <lftp exclusions>
//
// A fresh checkout stamps every file with now. lftp's mirror then re-sends
// all of them, and each gets a new Last-Modified, which is what browsers
// revalidate the assets by: every deploy made every visitor fetch the whole
// soundtrack again.
//
// The manifest, <dir>/.deploy.json, maps each file to [sha256, mtime] and is
// uploaded with the tree (a dotfile, which .htaccess never serves). The next
// deploy downloads it and passes it here. A file whose hash is in it keeps
// that mtime, so mirror sees the server's copy as current and skips it. A new
// or changed file gets now, which is always later than what the server has:
// mirror skips a file that is the same size and OLDER than the server's, so a
// time that could go backwards (a commit date, say) would leave a changed
// file behind. With no previous manifest everything is new and goes up once.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [dir, previousFile, exclusions] = process.argv.slice(2);
const MANIFEST = '.deploy.json';

const previous = fs.existsSync(previousFile) ? JSON.parse(fs.readFileSync(previousFile, 'utf8')) : {};

const now = Math.floor(Date.now() / 1000);
const manifest = {};
let changed = 0;
for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = path.join(entry.parentPath, entry.name);
  const rel = path.relative(dir, file).split(path.sep).join('/');
  if (rel === MANIFEST) continue;
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const known = previous[rel];
  const same = Array.isArray(known) && known[0] === hash && Number.isInteger(known[1]);
  const mtime = same ? known[1] : now;
  if (!same) changed++;
  fs.utimesSync(file, mtime, mtime);
  manifest[rel] = [hash, mtime];
}
console.log(`deploy-mtimes: ${changed} of ${Object.keys(manifest).length} files are new or changed`);

// An open page may load the engine or a picked car's pictures hours later.
// Keep those paths through the same grace period. A retired file gets a third
// entry, its expiry, ONCE. Subsequent deploys must not restart that clock.
// The old bytes stay on the host. Only literal build paths from the manifest
// go into lftp's glob file, never HTML, gallery assets or untrusted patterns.
const keep = new Set();
const day = 24 * 60 * 60;
for (const [rel, entry] of Object.entries(previous)) {
  if (Object.hasOwn(manifest, rel) || !Array.isArray(entry)) continue;
  const engine = /^(display\/engine\/[0-9A-F]{8}\/)[\w.-]+$/.exec(rel);
  const code = /^(?:bundle|controller|display|shared|partyplug)\/[\w-]+\.[0-9A-Z]{8}\.(?:js|css|bin)(?:\.br|\.map)?$/.test(rel);
  const image = /^bundle\/[\w.-]+\.[0-9A-F]{8}\.(?:webp|svg|png|jpe?g)$/.test(rel);
  // Controllers open before the switch to hashed images still ask for these.
  const oldCar = /^assets\/pit-pass\/vehicle-[\w-]+(?:\.strip)?\.webp$/.test(rel);
  if (!engine && !code && !image && !oldCar) continue;
  const [hash, mtime, expires = now + day] = entry;
  if (!Number.isInteger(expires) || expires <= now || expires > now + day) continue;
  manifest[rel] = [hash, mtime, expires];
  // lftp deletes an absent directory as a whole. Protect the engine folder
  // itself, including its trailing slash, instead of listing its children.
  keep.add(engine ? engine[1] : rel);
}
fs.writeFileSync(exclusions, [...keep].join('\n'));
fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest));
