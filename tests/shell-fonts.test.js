'use strict';
// A baked font face is named in four places that no compiler compares: the bake's
// table, tvOS's UIAppFonts, and each shell's own table. A name missing from one
// does not fail, it draws the system font. The snap from a CSS weight to a baked
// one is written twice, and has to send a weight to the same face on both TVs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SWIFT = read('shells/tvos/TinyTrackParty/Theme/Fonts.swift');
const KOTLIN = read('shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/Fonts.kt');

/** The text `re` captures, or a failure that names what went missing. */
function cut(src, re, what) {
  const m = re.exec(src);
  assert.ok(m, `${what} not found`);
  return m[1];
}
const pairs = (src, re) => [...src.matchAll(re)].map((m) => [Number(m[1]), m[2]]);

const FAMILIES = ['Fredoka', 'Nunito'];
const baked = Object.fromEntries(FAMILIES.map((f) => [f,
  pairs(cut(read('shells/tvos/scripts/gen-fonts.py'), new RegExp(`"${f}", \\{([^}]*)\\}`), `${f} in gen-fonts.py`),
    /(\d+): "(\w+)"/g)]));
const files = FAMILIES.flatMap((f) => baked[f].map(([, style]) => `${f}-${style}.ttf`)).sort();

test('the bake, the app bundle and both shells name the same faces', () => {
  assert.deepEqual(baked.Nunito.map(([w]) => w), [700, 750, 800, 900, 950, 1000]);
  for (const f of FAMILIES) {
    assert.deepEqual(pairs(cut(SWIFT, new RegExp(`Family\\(name: "${f}", faces: \\[([\\s\\S]*?)\\n    \\]\\)`), `${f} in Fonts.swift`),
      /\((\d+), "(\w+)"\)/g), baked[f], `Fonts.swift: ${f}`);
    assert.deepEqual(pairs(cut(KOTLIN, new RegExp(`val ${f.toUpperCase()} = listOf\\(([^)]*)\\)`), `${f} in Fonts.kt`),
      /(\d+) to "(\w+)"/g), baked[f], `Fonts.kt: ${f}`);
  }
  const bundled = cut(read('shells/tvos/project.yml'), /UIAppFonts:\n((?:\s+- .*\n)+)/, 'UIAppFonts');
  assert.deepEqual([...bundled.matchAll(/- (\S+)/g)].map((m) => m[1]).sort(), files, 'UIAppFonts');
});

test('every face is a committed TTF carrying its own name and weight, with none left over', () => {
  const dir = 'shells/tvos/TinyTrackParty/Resources/Fonts';
  assert.deepEqual(fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.ttf')).sort(), files);
  for (const f of FAMILIES) {
    for (const [weight, style] of baked[f]) {
      const ttf = fs.readFileSync(path.join(ROOT, dir, `${f}-${style}.ttf`));
      const table = (tag) => {
        for (let i = 0; i < ttf.readUInt16BE(4); i++) {
          const at = 12 + i * 16;
          if (ttf.toString('latin1', at, at + 4) === tag) return ttf.readUInt32BE(at + 8);
        }
        return assert.fail(`${f}-${style}.ttf has no ${tag} table`);
      };
      assert.equal(ttf.readUInt16BE(table('OS/2') + 4), weight, `${f}-${style} usWeightClass`);
      const name = table('name');
      const strings = name + ttf.readUInt16BE(name + 4);
      const post = [];
      for (let i = 0; i < ttf.readUInt16BE(name + 2); i++) {
        const at = name + 6 + i * 12;
        if (ttf.readUInt16BE(at) !== 1 || ttf.readUInt16BE(at + 6) !== 6) continue;
        const from = strings + ttf.readUInt16BE(at + 10);
        post.push(ttf.toString('latin1', from, from + ttf.readUInt16BE(at + 8)));
      }
      assert.deepEqual(post, [`${f}-${style}`], 'the PostScript name Font.custom() asks for');
    }
  }
});

test('both shells snap a CSS weight to the same baked face', () => {
  const snap = (src, re, row) => [...cut(src, re, 'the snap table').matchAll(row)].map((m) => [Number(m[1]), Number(m[2])]);
  const swift = snap(SWIFT, /pitSnap[^=]*= \[([^\]]*)\]/, /\((\d+), (\d+)\)/g);
  const kotlin = snap(KOTLIN, /PIT_SNAP = listOf\(([^)]*)\)/, /(\d+) to (\d+)/g);
  assert.deepEqual(swift, [[725, 700], [775, 750], [850, 800], [925, 900], [980, 950], [1000, 1000]]);
  assert.deepEqual(kotlin, swift);
  assert.deepEqual(swift.map(([, w]) => w), baked.Nunito.map(([w]) => w), 'a snap target with no face');
});
