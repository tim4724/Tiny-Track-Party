// One SVG per held item. The web uses CSS to colour it, Android draws its
// paths, and tvOS compiles the colour variants into the app's asset catalog.
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const ITEM_KEYS = ['boost', 'banana', 'rocket', 'monster'];

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// Comment-stripped, so a mention in prose cannot satisfy a pin about code.
function shell(rel) {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) return null;
  return read(rel).split('\n').filter((l) => !/^\s*(\/\/|\/\/\/|\*|\/\*)/.test(l)).join('\n');
}

// ---- the files ------------------------------------------------------------

test('one shared SVG per item id, and the two recolour seams are in the bytes', () => {
  for (const key of ITEM_KEYS) {
    assert.ok(existsSync(path.join(ROOT, `public/assets/items/${key}.svg`)),
      `no shared icon for ${key}`);
  }
  // The seams live in the FILES, where every shell inherits them — a colour
  // moved into shell code would recolour one platform and strand the others.
  assert.match(read('public/assets/items/boost.svg'), /var\(--icon-accent/,
    'the boost chevrons no longer use the biome accent');
  assert.match(read('public/assets/items/monster.svg'), /var\(--icon-car/,
    'the monster cab no longer fills the car-body seam');
});

test('the vocabulary here is the contract\'s', () => {
  // This suite spells the four keys locally (it runs in Node, where the wasm
  // vocabulary is a heavier reach than the pin deserves), so hold the spelling
  // against the one source rather than trusting it.
  const contract = read('public/display/engine/contract.js');
  const list = contract.slice(contract.indexOf('ITEM_IDS'));
  const ids = [...list.slice(0, list.indexOf(']')).matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(ids.sort(), [...ITEM_KEYS].sort(), 'ITEM_IDS moved');
});

// ---- one copy -------------------------------------------------------------

test('the vector art has exactly one copy, and it is the files', () => {
  // The art must not be re-drawn in any shell's own language: no inline <svg>,
  // no transcribed path data.
  for (const rel of ['public/display/Stage.js',
                     'shells/tvos/TinyTrackParty/Screens/ItemIcon.swift',
                     'shells/tvos/TinyTrackParty/Screens/RaceHUDView.swift']) {
    const src = shell(rel);
    if (src === null) continue;
    assert.doesNotMatch(src, /<svg/i, `${rel}: carries inline SVG markup`);
    assert.doesNotMatch(src, /"M[\d.]+[, ][\d.]+[A-Za-z\d .,-]{20,}"/,
      `${rel}: carries transcribed path data`);
  }
});

// ---- the web half ---------------------------------------------------------

test('the web fetches the shared files and inlines them', () => {
  const icons = read('public/shared/itemIcons.js');
  assert.match(icons, /\/assets\/items\/\$\{id\}\.svg/,
    'loadItemIcons no longer loads the shared files by item id');

  const stage = shell('public/display/Stage.js');
  assert.match(stage, /loadItemIcons/, 'Stage.js no longer uses the shared loader');
  // Inlining is what lets the two CSS custom properties reach inside.
  assert.match(stage, /--icon-accent/, 'the biome accent no longer reaches the chips');
  assert.match(stage, /--icon-car/, 'the car body tone no longer reaches the monster chip');
});

// ---- the tvOS half --------------------------------------------------------

test('tvOS compiles just the required colour variants from the shared SVGs', async (t) => {
  const { stageItemIcons } = await import('../shells/tvos/scripts/gen-item-icons.mjs');
  const { loadBiomes } = await import('../public/shared/biomes.js');
  const { CAR_BODY_COLORS } = await import('../public/shared/itemIcons.js');
  const { CAR_MODELS } = require('../public/shared/protocol.js');
  const biomes = await loadBiomes();
  const catalog = mkdtempSync(path.join(tmpdir(), 'ttp-items-'));
  t.after(() => rmSync(catalog, { recursive: true, force: true }));
  await stageItemIcons(catalog);
  const items = path.join(catalog, 'Items');
  writeFileSync(path.join(items, 'obsolete.svg'), 'stale');
  await stageItemIcons(catalog);

  const expected = ['Contents.json'];
  function check(name, source) {
    expected.push(name + '.imageset');
    const dir = path.join(items, name + '.imageset');
    const contents = JSON.parse(readFileSync(path.join(dir, 'Contents.json'), 'utf8'));
    assert.equal(contents.properties['preserves-vector-representation'], true);
    assert.deepEqual(contents.images, [{ filename: name + '.svg', idiom: 'universal' }]);
    const staged = readFileSync(path.join(dir, name + '.svg'), 'utf8');
    assert.doesNotMatch(staged, /var\(/);
    assert.equal(staged.replace(' width="112" height="112"', ''), source, name);
  }

  const svg = (key) => read(`public/assets/items/${key}.svg`).replace(/<!--[\s\S]*?-->/g, '');
  check('item-banana', svg('banana'));
  check('item-rocket', svg('rocket'));
  assert.equal(CAR_BODY_COLORS.length, CAR_MODELS.length);
  CAR_BODY_COLORS.forEach((color, i) => {
    check('item-monster-' + i, svg('monster').replace(/var\(--icon-car[^)]*\)/g, color));
  });

  // Exercise the runtime's initial accent as well as every engine theme.
  const swift = shell('shells/tvos/TinyTrackParty/Screens/ItemIcon.swift');
  const fallback = /--icon-accent,\s*#([\da-f]{6})/i.exec(svg('boost'))[1];
  assert.equal(/defaultAccent: UInt32 = 0x([\da-f]{6})/i.exec(swift)[1].toLowerCase(), fallback);
  const accents = new Set([fallback, ...biomes.names.map((name) =>
    biomes.boostIcon(name).toString(16).padStart(6, '0'))]);
  for (const hex of accents) {
    check('item-boost-' + hex, svg('boost').replace(/var\(--icon-accent[^)]*\)/g, '#' + hex));
  }
  assert.deepEqual(readdirSync(items).sort(), expected.sort());
  assert.match(read('shells/tvos/scripts/stage-assets.sh'), /node "\$HERE\/gen-item-icons\.mjs"/);
  assert.doesNotMatch(swift, /\.svg|renderingMode\(\.template\)/);
});

test('the Android monster cab colours match the shared car models', async () => {
  const { CAR_BODY_COLORS } = await import('../public/shared/itemIcons.js');
  const jsColors = CAR_BODY_COLORS.map((hex) => hex.slice(1).toLowerCase());

  const kotlin = shell(
    'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/ItemIcon.kt');
  if (kotlin !== null) {
    const decl = kotlin.slice(kotlin.indexOf('CAR_BODY_COLORS'));
    const open = decl.indexOf('intArrayOf(');
    const kotlinColors = [...decl.slice(open, decl.indexOf(')', open)).matchAll(/0x([0-9a-fA-F]{6})/g)]
      .map((m) => m[1].toLowerCase());
    assert.deepEqual(kotlinColors, jsColors,
      'the Kotlin body-tone table drifted from shared/itemIcons.js');
  }
});

// ---- the slot -------------------------------------------------------------

test('the tvOS item slot draws the icon view, and its vocabulary is the ABI\'s', () => {
  const src = shell('shells/tvos/TinyTrackParty/Screens/RaceHUDView.swift');
  if (src === null) return;
  assert.match(src, /ItemIcon\(key:/,
    'the slot no longer draws the shared icon');
  assert.doesNotMatch(src, /Text\(Copy\.item\(/,
    'the slot is labelling items with words again');
  // Derived, not mirrored: a new item id must appear on the TV without a
  // Swift list to forget.
  assert.match(src, /ttp_item_id/,
    'the item vocabulary must be walked off the ABI');

  const web = shell('public/display/Stage.js');
  assert.match(web, /ITEM_IDS\.map\(/,
    'the web labels derive from the one vocabulary');
});
