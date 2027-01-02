'use strict';
// The words of every screen: public/shared/locales/, one table per language,
// English the reference. A key nobody defined shows up as its own name on a
// screen, and a placeholder a translation dropped loses a name or a number, so
// both are held here for the pages and the two TV apps alike.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const PAGES = ['public/display/index.html', 'public/controller/index.html', 'public/licenses.html'];
const COPY = [
  'shells/androidtv/app/src/main/kotlin/games/paperballoon/tinytrack/Copy.kt',
  'shells/tvos/TinyTrackParty/App/Copy.swift'
];

const forms = (entry) => (typeof entry === 'string' ? [entry] : Object.values(entry));
const holes = (text) => [...new Set(text.match(/\{\w+\}/g))].sort().join(' ');

test('every language has every key, with its placeholders and its plural forms', async () => {
  const { LOCALES } = await load('public/shared/i18n.js');
  for (const [lang, table] of Object.entries(LOCALES)) {
    assert.deepEqual(Object.keys(table), Object.keys(LOCALES.en), `${lang}: keys, in the order of en.js`);
    for (const [key, entry] of Object.entries(table)) {
      const want = holes(forms(LOCALES.en[key]).join());
      for (const text of forms(entry)) {
        assert.ok(text, `${lang} ${key} is empty`);
        assert.equal(holes(text), want, `${lang} ${key}: placeholders`);
        assert.ok(!text.includes('—'), `${lang} ${key}: no em dashes on screen`);
      }
      if (typeof entry === 'string') continue;
      const rules = new Intl.PluralRules(lang, { type: key === 'ordinal' ? 'ordinal' : 'cardinal' });
      for (let n = 0; n < 200; n++) {
        assert.ok(entry[rules.select(n)] ?? entry.other, `${lang} ${key}: no form for ${n}`);
      }
    }
    // The TVs draw the caption and the track's name as two texts, in this order.
    assert.ok(table.next_up.endsWith('{track}'), `${lang} next_up`);
  }
});

test('the early script, the tables and Apple\'s list name the same languages', async () => {
  const { LOCALES } = await load('public/shared/i18n.js');
  const langs = Object.keys(LOCALES);
  const early = read('public/shared/lang.js').match(/LANGS = \[([^\]]+)\]/)[1];
  assert.deepEqual(early.match(/\w+/g), langs);
  const apple = read('shells/tvos/project.yml').match(/CFBundleLocalizations: \[([^\]]+)\]/)[1];
  assert.deepEqual(apple.split(', ').map((l) => l.split('-')[0]), langs);
});

test('a page\'s own markup says what en.js says', async () => {
  const { default: en } = await load('public/shared/locales/en.js');
  const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  for (const page of PAGES) {
    const html = read(page);
    for (const [, key, rest] of html.matchAll(/data-i18n="([^"]+)"[^>]*>([\s\S]{0,900})/g)) {
      assert.ok(typeof en[key] === 'string', `${page}: no ${key} in en.js`);
      assert.ok(plain(rest).replace(/’/g, '\'').startsWith(en[key].replace(/’/g, '\'')),
        `${page}: ${key} is "${en[key]}" in en.js`);
    }
    for (const [tag, pairs] of html.matchAll(/<[^>]*data-i18n-attrs="([^"]+)"[^>]*>/g)) {
      for (const pair of pairs.split(' ')) {
        const [attr, key] = pair.split('=');
        assert.ok(tag.includes(` ${attr}="${en[key]}"`), `${page}: ${attr} is "${en[key]}" in en.js`);
      }
    }
  }
});

test('every key the code asks for exists', async () => {
  const { default: en } = await load('public/shared/locales/en.js');
  const asked = [];
  for (const dir of ['public/display', 'public/controller', 'public/shared']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js'))) {
      const src = read(`${dir}/${name}`);
      if (!src.includes('i18n.js')) continue;
      for (const [, call] of src.matchAll(/(?<![\w.])t\(((?:[^()]|\([^()]*\))*)\)/g)) {
        // The first argument, of `t(a ? 'x' : 'y', { ... })` too. A key put together
        // ('fb_' + field) is not a whole literal and is left out.
        const first = call.split(', {')[0];
        if (/' \+|\+ \(?\w|`/.test(first)) continue;
        for (const [, key] of first.matchAll(/(?:^|[?:] )'([^']+)'/g)) asked.push([name, key]);
      }
    }
  }
  for (const file of COPY) {
    for (const [, key] of read(file).matchAll(/[^\w.]text\("([^"]+)"/g)) asked.push([path.basename(file), key]);
  }
  assert.ok(asked.length > 150, `only ${asked.length} keys found`);
  for (const [file, key] of asked) assert.ok(key in en, `${file} asks for "${key}"`);
});

test('the TV apps say the same things', () => {
  const keys = (file) => [...new Set([...read(file).matchAll(/[^\w.]text\("([^"]+)"/g)].map((m) => m[1]))].sort();
  const [kotlin, swift] = COPY.map(keys);
  // tvOS speaks the star counts; Android TV draws them only.
  assert.deepEqual(swift.filter((k) => !k.startsWith('stars_')), kotlin);
});

test('a name the engine sends in English is in the table', async () => {
  const { default: en } = await load('public/shared/locales/en.js');
  const { TRACK_LIST } = await load('public/shared/tracks.js');
  const { SECTION_ORDER } = await load('public/shared/credits.js');
  for (const track of TRACK_LIST) {
    assert.ok(en[track.cupName], track.cupName);
    assert.ok(en[track.cupName.replace(/ Cup$/, '')], `${track.cupName} on the shelf`);
  }
  for (const section of SECTION_ORDER) assert.ok(en[section], section);
});

test('plurals, places and decimals follow the language', async () => {
  const { shellStrings } = await load('scripts/shell-strings.mjs');
  const { ordinal, points, seconds } = await load('public/shared/i18n.js');
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 111].map(ordinal),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '111th']);
  assert.deepEqual([points(1), points(0), seconds(28.44), seconds(1234)], ['1 pt', '0 pts', '28.4s', '1234.0s']);
  const { ru } = shellStrings();
  assert.deepEqual([1, 2, 5, 11, 21, 111].map((n) => ru.strings.points[ru.plural[n]] ?? ru.strings.points.other),
    ['{n} очко', '{n} очка', '{n} очков', '{n} очков', '{n} очко', '{n} очков']);
});
