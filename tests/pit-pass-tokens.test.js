'use strict';
// What the TV shells owe the Pit Pass half of design-tokens.json: both loaders
// demand the same names, the one colour Android must spell in XML is the token,
// and no screen retypes a colour the file carries.
// tests/design-tokens.test.js proves the file itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PIT = JSON.parse(read('public/shared/design-tokens.json')).pitPass;
const KOTLIN = 'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/Tokens.kt';
const SWIFT = 'shells/tvos/TinyTrackParty/Theme/Tokens.swift';

function required(file) {
  const m = /PIT_REQUIRED\s*=\s*(?:listOf\(|\[)([^)\]]*)[)\]]/.exec(read(file));
  assert.ok(m, `${file} declares no PIT_REQUIRED list`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

test('both loaders require the same Pit Pass colours, and the file has them all', () => {
  const names = required(KOTLIN);
  assert.deepEqual(required(SWIFT), names);
  const colours = new Set([...PIT.tokens, ...PIT.roles].filter((e) => e.rgba).map((e) => e.name));
  for (const n of names) assert.ok(colours.has(n), `pitPass has no colour ${n}`);
  for (const r of PIT.roles) assert.ok(names.includes(r.name), `neither loader requires the role ${r.name}`);
});

test('every colour or number a shell asks Tokens.pit for exists', () => {
  const colours = new Set([...PIT.tokens, ...PIT.roles].filter((e) => e.rgba).map((e) => e.name));
  for (const file of sources()) {
    for (const [, kind, name] of read(file).matchAll(/\bpit\.(role|uiRole|tint|uiTint|number)\(\s*"([^"]+)"/g)) {
      const known = /role/i.test(kind) ? colours.has(name)
        : /tint/i.test(kind) ? PIT.tints[name]?.length === 8 : name in PIT.numbers;
      assert.ok(known, `${file}: pit.${kind}("${name}") is not in design-tokens.json`);
    }
  }
});

test('the window background Android resolves before any code runs is Pit Pass paper', () => {
  const xml = read('shells/androidtv/app/src/main/res/values/colors.xml');
  assert.equal(/<color name="paper">(#\w+)</.exec(xml)[1].toLowerCase(),
    PIT.tokens.find((t) => t.name === 'paper').value);
});

// The loaders hold no palette, the perf overlay is a diagnostic with colours of
// its own, and Ttp.kt is generated.
const EXEMPT = /\/(Tokens|PerfOverlay|Ttp)\.(kt|swift)$/;

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(kt|swift)$/.test(e.name) && !EXEMPT.test(p)) out.push(p);
    }
  };
  walk('shells/androidtv/app/src');
  walk('shells/tvos/TinyTrackParty');
  return out;
}

// Every spelling of an opaque-or-not RGB literal the two languages have here:
// 0xRRGGBB, 0xAARRGGBB, "#rrggbb", Color(r, g, b) and `red: n / 255, ...`.
function literals(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const key = (...c) => c.map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const n = '\\s*(0x[0-9a-fA-F]+|\\d+)';
  return [
    ...[...src.matchAll(/(?:0x|#)(?:[0-9a-fA-F]{2})?([0-9a-fA-F]{6})\b/g)].map((m) => m[1].toLowerCase()),
    ...[...src.matchAll(new RegExp(`\\b(?:Color|rgb)\\(${n},${n},${n}\\s*[,)]`, 'g'))].map((m) => key(...m.slice(1))),
    ...[...src.matchAll(new RegExp(`red:${n}\\s*/\\s*255[.0]*,\\s*green:${n}\\s*/\\s*255[.0]*,\\s*blue:${n}\\s*/\\s*255`, 'g'))]
      .map((m) => key(...m.slice(1))),
  ];
}

test('the literal scan sees each spelling', () => {
  for (const s of ['Color(0xFFE9F4FF)', 'hex(0xe9f4ff)', '"#E9F4FF"', 'Color(233, 244, 255)',
    'Color(red: 233 / 255.0, green: 244 / 255.0, blue: 255 / 255.0)']) {
    assert.deepEqual(literals(s), ['e9f4ff'], s);
  }
});

test('no shell source spells a Pit Pass colour', () => {
  const name = new Map();
  const add = (n, rgba) => name.set(rgba.slice(0, 3).map((c) => c.toString(16).padStart(2, '0')).join(''), n);
  for (const e of [...PIT.tokens, ...PIT.roles]) if (e.rgba) add(e.name, e.rgba);
  for (const [kind, rows] of Object.entries(PIT.tints)) {
    for (const rgba of Array.isArray(rows[0]) ? rows : [rows]) add(kind, rgba);
  }
  name.delete('ffffff');
  name.delete('000000');
  for (const file of sources()) {
    for (const rgb of literals(read(file))) {
      assert.ok(!name.has(rgb), `${file} spells #${rgb}: read it as Tokens.pit (${name.get(rgb)})`);
    }
  }
});
