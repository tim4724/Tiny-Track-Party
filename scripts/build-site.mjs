// `npm run build:site`: assembles site/, the static tree every deployed host
// serves through Apache with public/.htaccess — main and releases on Hetzner
// (hetzner-deploy.yml), branch previews in the Dockerfile's httpd image. Local
// dev serves the same routes live from server/index.js.
//
// site/ is public/ with the HTML templates filled in, plus what the dev server
// answers from elsewhere (server/site.js): the partyplug kit under /partyplug/
// and the JSON routes as api/<name>.json. GIT_SHA is the commit the pages
// name in their version label and the screens gallery checks its shots against;
// RELEASE is the version tag. Tagged builds show it as the label and omit
// the review galleries and their screenshots.
//
// The apps' code and images are named by content here, and public/.htaccess
// caches those names for good:
//   - the engine's folder, display/engine/<hash>/ (display/engine/dir.js is
//     rewritten to name it, for the galleries' unbundled modules too);
//   - model packs under bundle/models.<hash>.bin, shared across tracks;
//   - one esbuild bundle per app plus the chunks they share or load late, flat
//     in bundle/ because shared/assetUrl.js resolves against its own location,
//     which has to stay one level below the root;
//   - the classic scripts and stylesheets their pages name, each minified
//     beside its source so a relative url() still holds;
//   - game images under bundle/, shared by JS, HTML and CSS.
// The code, packs and individual models get <name>.br beside them,
// brotli at quality 11, which both hosts send in its place to a browser that
// takes br (public/.htaccess, server/index.js). Apache's own on-the-fly brotli
// runs at quality 5.
// The galleries and the licenses page keep loading the
// sources, which is why those stay in the tree.
//
// RELAY_URL is the E2E suite's, which runs against this tree
// (playwright.config.js); no deploy sets it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import esbuild from 'esbuild';

import site from '../server/site.js';
import { loadBiomes } from '../public/shared/biomes.js';
import { TRACK_LIST } from '../public/shared/tracks.js';
import { PROP_MODELS } from '../public/display/render/Display.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'site');
const APPS = ['display', 'controller'];
const sha = String(process.env.GIT_SHA || '').trim();
const release = String(process.env.RELEASE || '').trim();
const relayUrl = String(process.env.RELAY_URL || '').trim();

// esbuild's own [hash] is eight of A-Z2-7; this is eight of 0-9A-F. The
// immutable rule in public/.htaccess matches both.
const hashOf = (...parts) => {
  const h = crypto.createHash('sha256');
  for (const part of parts) h.update(part);
  return h.digest('hex').slice(0, 8).toUpperCase();
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(PUBLIC, OUT, {
  recursive: true,
  filter: (src) => path.basename(src) !== '.DS_Store'
    && site.includeInSite(path.relative(PUBLIC, src).replaceAll(path.sep, '/'), release)
});

fs.mkdirSync(path.join(OUT, 'partyplug'));
for (const name of site.PARTYPLUG_FILES) {
  fs.copyFileSync(path.join(ROOT, 'partyplug', name), path.join(OUT, 'partyplug', name));
}

// Concatenate the original bytes and record the subarray bounds for each.
// Keep the individual files available if a pack download fails.
function packFiles(files, read, outputName) {
  const ranges = {};
  let size = 0;
  const data = Buffer.concat(files.map((name) => {
    const bytes = read(name);
    ranges[name] = [size, size + bytes.length];
    size += bytes.length;
    return bytes;
  }));
  const file = outputName(data);
  fs.writeFileSync(file, data);
  return { file: path.basename(file), size, ranges };
}

// All scenes use the same materials, so they share a single download.
const engineRoot = path.join(OUT, 'display', 'engine');
const nativeDir = path.join(engineRoot, 'native');
const engineFiles = fs.readdirSync(nativeDir).sort();
const pack = packFiles(engineFiles.filter((name) => name.endsWith('.filamat')),
    (name) => fs.readFileSync(path.join(nativeDir, name)),
    () => path.join(nativeDir, 'materials.filamat'));
engineFiles.push(pack.file);
const engine = hashOf(...engineFiles.flatMap((name) => [name, fs.readFileSync(path.join(nativeDir, name))]));
fs.renameSync(nativeDir, path.join(engineRoot, engine));
fs.writeFileSync(path.join(engineRoot, 'dir.js'), `export const ENGINE_DIR = '${engine}';\n`
    + `export const MATERIAL_PACK = ${JSON.stringify(pack)};\n`);

// Group by exactly which tracks need each model. Shared scenery has one
// URL across races. Track-specific pieces never pull in the next track,
// and variable car picks and singletons keep their individual URLs.
const biomes = await loadBiomes();
const usage = new Map();
for (const { id } of TRACK_LIST) {
  const biome = biomes.forTrack(id);
  const names = new Set([...PROP_MODELS, ...biomes.sceneryModels(biome),
                         ...biomes.propModels(biome), ...biomes.setModels(id)]);
  for (const name of names) {
    if (!usage.has(name)) usage.set(name, []);
    usage.get(name).push(id);
  }
}
const groups = Map.groupBy(usage.keys(), (name) => usage.get(name).join(','));
const modelPacks = [];
fs.mkdirSync(path.join(OUT, 'bundle'));
for (const names of groups.values()) {
  if (names.length < 2) continue;
  modelPacks.push(packFiles(names.sort(),
      (name) => fs.readFileSync(path.join(OUT, 'assets', 'toycar', name + '.glb')),
      (data) => path.join(OUT, 'bundle', `models.${hashOf(data)}.bin`)));
}
fs.writeFileSync(path.join(OUT, 'display/render/modelPacks.js'),
    `export const MODEL_PACKS = ${JSON.stringify(modelPacks)};\n`);

// One URL per image version. Keep the originals for galleries and direct links.
// The apps also choose images by name at runtime, e.g. a car's skin.
const images = {};
function imageUrl(url) {
  if (!images[url]) {
    const bytes = fs.readFileSync(path.join(OUT, url));
    const { name, ext } = path.parse(url);
    images[url] = `/bundle/${name}.${hashOf(bytes)}${ext}`;
    fs.writeFileSync(path.join(OUT, images[url]), bytes);
  }
  return images[url];
}
for (const rel of fs.globSync('assets/{pit-pass,items,store,toycar/Textures}/**/*.{svg,webp,png,jpg,jpeg}',
  { cwd: OUT, exclude: ['assets/pit-pass/tv/**'] }).sort()) {
  imageUrl('/' + rel.replaceAll(path.sep, '/'));
}
// Use a separate, content-named script so changing one picture leaves the
// hashes of the app bundles and their shared chunks alone.
fs.writeFileSync(path.join(OUT, 'shared/images.js'), `globalThis.TTP_IMAGES = ${JSON.stringify(images)};\n`);

// Local HTML references (including srcset) and the stylesheets' relative
// url(../assets/...) references. Leave absolute social preview URLs alone.
const IMAGE_REF = /(?<=["'\s(])(\.\.)?(\/(?:assets|controller)\/[\w./-]+\.(?:webp|svg|png|jpe?g))(?:\?v=[\w.-]+)?(?=["'\s,)])/g;
const nameImages = (text) => text.replace(IMAGE_REF, (_, prefix = '', url) => prefix + imageUrl(url));

// Each app's main.js and everything it imports. es2022 is what the sources
// are written in, so minifying adds no newer syntax; keepNames because the
// E2E suite tells the adapters apart by class name.
const { metafile } = await esbuild.build({
  absWorkingDir: OUT,
  entryPoints: Object.fromEntries(APPS.map((app) => [app, `${app}/main.js`])),
  outdir: 'bundle',
  entryNames: '[name].[hash]',
  chunkNames: 'chunk.[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  keepNames: true,
  sourcemap: true,
  metafile: true,
  logLevel: 'warning'
});
// Source URL to the content-named URL that replaces it in a page.
const hashed = new Map();
for (const [out, { entryPoint }] of Object.entries(metafile.outputs)) {
  if (entryPoint) hashed.set('/' + entryPoint, '/' + out);
}

// A script or stylesheet a page names: the bundle if it is an app's main.js,
// else a minified copy beside the source. Scripts keep their names, as the
// pages' other scripts reach them as globals.
function hashedUrl(url) {
  if (!hashed.has(url)) {
    const css = url.endsWith('.css');
    const source = fs.readFileSync(path.join(OUT, url), 'utf8');
    const { code } = esbuild.transformSync(css ? nameImages(source) : source, css
      ? { loader: 'css', minify: true }
      : { minifyWhitespace: true, minifySyntax: true });
    const to = url.replace(/\.(js|css)$/, `.${hashOf(code)}.$1`);
    fs.writeFileSync(path.join(OUT, to), code);
    hashed.set(url, to);
  }
  return hashed.get(url);
}
const CODE_REF = /(\b(?:src|href)=")(\/[^"?]+\.(?:js|css))(?:\?[^"]*)?(")/g;

for (const rel of fs.readdirSync(OUT, { recursive: true })) {
  if (!rel.endsWith('.html')) continue;
  const file = path.join(OUT, rel);
  let html = site.renderHtml(fs.readFileSync(file, 'utf8'), { sha, release, relayUrl });
  if (APPS.some((app) => rel === path.join(app, 'index.html'))) {
    html = nameImages(html)
      .replace('</head>', '  <script defer src="/shared/images.js"></script>\n</head>')
      .replace(CODE_REF, (_, pre, url, post) => pre + hashedUrl(url) + post);
  }
  fs.writeFileSync(file, html);
}

// Compress cache misses in parallel. E2E exercises the .br delivery path
// at Apache's lower quality to keep cold test builds fast.
const brotli = promisify(zlib.brotliCompress);
const quality = relayUrl ? 5 : 11;
// Keep compressed bytes outside site/ so an HTML edit doesn't pay for every
// model again. The size hint is determined by the input itself.
const brRoot = path.join(ROOT, '.cache', 'brotli');
const brCache = path.join(brRoot, `${process.versions.brotli}-q${quality}`);
fs.mkdirSync(brCache, { recursive: true });
let reused = 0;
const used = new Set();

async function compressedBytes(data) {
  const file = path.join(brCache, crypto.hash('sha256', data));
  used.add(path.basename(file));
  if (fs.existsSync(file)) {
    reused++;
    return fs.readFileSync(file);
  }
  const br = await brotli(data, { params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length
  } });
  // An interrupted build must never leave a partial cache hit.
  const tmp = file + '.' + crypto.randomUUID();
  fs.writeFileSync(tmp, br);
  fs.renameSync(tmp, file);
  return br;
}

const compressed = new Set([
  ...modelPacks.map(({ file }) => `bundle/${file}`),
  ...engineFiles.map((name) => `display/engine/${engine}/${name}`),
  ...Object.keys(metafile.outputs).filter((out) => !out.endsWith('.map')),
  ...[...hashed.values()].map((url) => url.slice(1)),
  ...fs.readdirSync(path.join(OUT, 'assets', 'toycar')).filter((name) => name.endsWith('.glb'))
    .map((name) => `assets/toycar/${name}`)
]);
await Promise.all([...compressed].map(async (rel) => {
  const data = fs.readFileSync(path.join(OUT, rel));
  const br = await compressedBytes(data);
  if (br.length < data.length) fs.writeFileSync(path.join(OUT, rel + '.br'), br);
}));
// The cache keeps this build's outputs only: CI restores the nearest earlier
// one (hetzner-deploy.yml), and what it saves back must not grow with every
// model that has since changed.
for (const name of fs.readdirSync(brCache)) {
  if (!used.has(name)) fs.rmSync(path.join(brCache, name));
}
// ...and another brotli version's outputs at this quality are never read again.
for (const dir of fs.readdirSync(brRoot)) {
  if (dir.endsWith(`-q${quality}`) && path.join(brRoot, dir) !== brCache) {
    fs.rmSync(path.join(brRoot, dir), { recursive: true });
  }
}

for (const [route, payload] of Object.entries(site.JSON_ROUTES)) {
  const rel = route.slice(1) + '.json';
  if (!site.includeInSite(rel, release)) continue;
  fs.mkdirSync(path.join(OUT, 'api'), { recursive: true });
  fs.writeFileSync(path.join(OUT, rel), JSON.stringify(payload()));
}

console.log(`build-site: site/ (${sha ? sha.slice(0, 7) : 'no GIT_SHA'}), reused ${reused}/${compressed.size} Brotli outputs`);
