'use strict';
// The design tokens as data (public/shared/design-tokens.json), and the two
// things that make that file worth having.
//
// FIDELITY. The JSON is baked from theme.css by scripts/gen-design-tokens.mjs,
// and tests/codegen-freshness.test.js re-runs that generator and byte-compares —
// which catches a STALE bake but not a WRONG one: a parser that silently drops a
// declaration produces a stable, permanently green, permanently incomplete file.
// So the first test re-extracts the :root block with a deliberately dumb regex
// that shares no code with the generator, and demands the same tokens, in the
// same order, with the same authored values. Two implementations, one answer —
// the same trick the corpora use against the C++ twins.
//
// RULES. Once the tokens are data, two design rules that theme.css can only
// state in prose become checkable, and both are rules this project has already
// broken once: the button ledge geometry (--btn-sink MUST stay under
// --btn-drop) and the four-colour chrome veto (yellow/amber and pink are
// liveries, never chrome). That is the part of "tokens as data" that pays off
// today rather than when a TV shell exists.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public/shared/theme.css'), 'utf8');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/shared/design-tokens.json'), 'utf8'));

// The independent scrape: cut the :root block, strip every comment, take every
// `--name: value;`. No group tracking, no typing, no alias resolution — just the
// declarations, which is the only thing the two implementations must agree on.
function scrapeRoot() {
  const open = CSS.indexOf(':root {');
  const body = CSS.slice(open + ':root {'.length);
  const block = body.slice(0, body.indexOf('\n}')).replace(/\/\*[\s\S]*?\*\//g, '');
  return [...block.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)]
    .map((m) => ({ name: m[1].slice(2), value: m[2].replace(/\s+/g, ' ').trim() }));
}

const byName = new Map(DATA.tokens.map((t) => [t.name, t]));

test('the token data is every :root declaration, in order, with the authored value', () => {
  const scraped = scrapeRoot();
  assert.ok(scraped.length > 0, 'the dumb scrape found declarations at all');
  assert.deepEqual(
    DATA.tokens.map((t) => ({ name: t.name, value: t.value })),
    scraped,
    'design-tokens.json disagrees with an independent scrape of theme.css :root — '
    + 'a token was dropped, renamed, reordered or re-valued by the generator',
  );
  assert.equal(DATA.count, scraped.length, 'the declared count is the real count');
});

test('every token is grouped, typed, and resolves to a literal', () => {
  for (const t of DATA.tokens) {
    assert.ok(t.group, `--${t.name} has no group`);
    assert.ok(t.type, `--${t.name} has no type`);
    assert.ok(!/var\(/.test(t.resolved),
      `--${t.name} resolves to ${t.resolved}, which still contains a var() — an alias was not followed`);
    if (t.alias) assert.ok(byName.has(t.alias), `--${t.name} aliases unknown --${t.alias}`);
    if (t.type === 'color') {
      assert.equal(t.rgba.length, 4, `--${t.name} has no rgba`);
      assert.ok(t.rgba.slice(0, 3).every((c) => Number.isInteger(c) && c >= 0 && c <= 255),
        `--${t.name} rgba channels out of range: ${JSON.stringify(t.rgba)}`);
      assert.ok(t.rgba[3] >= 0 && t.rgba[3] <= 1, `--${t.name} alpha out of range`);
    }
    if (t.type === 'shadow') {
      assert.equal(t.shadow.blur, 0,
        `--${t.name} has a blurred shadow — the sticker language is hard, ZERO-blur offsets`);
      assert.ok(t.shadow.rgba, `--${t.name} shadow colour did not resolve`);
    }
  }
  // Every group's token list must be the tokens that actually claim it.
  for (const g of DATA.groups) {
    assert.deepEqual(g.tokens, DATA.tokens.filter((t) => t.group === g.label).map((t) => t.name),
      `group "${g.label}" lists tokens that disagree with the tokens' own group field`);
  }
});

// theme.css states this as a MUST in prose; the data lets it be a test.
test('the button ledge cannot be pressed through itself', () => {
  const drop = byName.get('btn-drop');
  const sink = byName.get('btn-sink');
  assert.ok(drop && sink, 'the ledge tokens exist');
  assert.ok(sink.px < drop.px,
    `--btn-sink (${sink.px}px) must stay under --btn-drop (${drop.px}px): press travel equal to `
    + 'the drop punches the button through its own ledge and flattens it');
});

// CLAUDE.md's hard veto: chrome is red/green/blue/purple ONLY. amber/pink (and
// orange/cyan) exist as car liveries and nowhere else. The role tokens are the
// place that veto gets broken — --accent was amber once.
test('chrome roles resolve to chrome colours only', () => {
  const chrome = new Set(['paper', 'ink', 'red', 'green', 'blue', 'purple']
    .map((n) => byName.get(n).resolved.toLowerCase()));
  const roles = DATA.tokens.filter((t) => /^(semantic roles|connection quality)/.test(t.group || ''));
  assert.ok(roles.length >= 8, 'found the role tokens');
  for (const t of roles) {
    assert.ok(chrome.has(t.resolved.toLowerCase()),
      `--${t.name} resolves to ${t.resolved}, which is not one of the four chrome colours `
      + '(+ paper/ink) — yellow/amber and pink are liveries, never chrome');
  }
});

// The FIRST two tokens with a second implementation behind them. The renderer
// draws the steer bar and the cell dividers now (they are cell-anchored and
// textless, so they need no UI toolkit — voverlay.mat carries the argument),
// which means --ink and --surface are written down in C++ as well as in
// theme.css. That is exactly the shape P2 exists to police: one source for a
// number two languages share, with a check instead of a prose comment.
//
// Scraped out of the header rather than generated into it: two colours do not
// earn a codegen step, and a wrong constant here is silent — the bar simply
// stops matching the chrome around it.
test('the renderer quotes --ink and --surface, and has not drifted from them', () => {
  const header = fs.readFileSync(
    path.join(ROOT, 'native/renderer/include/ttp_render.h'), 'utf8');
  const hex = (name) => {
    const m = header.match(new RegExp(`#define\\s+${name}\\s+0x([0-9A-Fa-f]{6})u`));
    assert.ok(m, `${name} is not defined in ttp_render.h`);
    return m[1].toLowerCase();
  };
  const token = (name) => {
    const t = byName.get(name);
    assert.equal(t.type, 'color', `--${name} is not a colour`);
    assert.equal(t.rgba[3], 1, `--${name} is not opaque, so a 0xRRGGBB copy cannot be faithful`);
    return t.rgba.slice(0, 3).map((c) => c.toString(16).padStart(2, '0')).join('');
  };
  assert.equal(hex('TTP_HUD_INK'), token('ink'),
    'TTP_HUD_INK has drifted from --ink: the steer bar\'s glass would be tinted '
    + 'a different ink from the chrome beside it');
  assert.equal(hex('TTP_HUD_SURFACE'), token('surface'),
    'TTP_HUD_SURFACE has drifted from --surface');
});

// The CHOICE washes are `color-mix(in srgb, <chrome colour> p%, #fff)`, baked to
// the colour the browser draws. Re-derived here per channel, independently of
// the generator's parser, from the two inputs the mix names.
test('a color-mix token bakes to the sRGB mix of its two colours', () => {
  for (const [name, pct] of [['pick', 26], ['press', 14]]) {
    const t = byName.get(name);
    assert.equal(t.type, 'color', `--${name} is a colour`);
    assert.match(t.value, new RegExp(`^color-mix\\(in srgb, var\\(--blue\\) ${pct}%, #fff\\)$`));
    const blue = byName.get('blue').rgba;
    const want = blue.slice(0, 3).map((c) => Math.round(c * pct / 100 + 255 * (1 - pct / 100)));
    assert.deepEqual(t.rgba.slice(0, 3), want, `--${name} = blue ${pct}% toward white`);
  }
});

// ---- pitPass -----------------------------------------------------------------
// The same two-implementations trick for the `.pit-pass` scope and the colours
// its rules spell inline.
const PIT = DATA.pitPass;
const SHEETS = Object.fromEntries(['public/shared/theme.css', 'public/display/display.css']
  .map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')]));
const squash = (s) => s.replace(/\s+/g, ' ').trim();

function hex(s) {
  let h = s.slice(1);
  if (h.length < 6) h = [...h].map((c) => c + c).join('');
  const n = h.match(/../g).map((b) => parseInt(b, 16));
  return [n[0], n[1], n[2], n.length > 3 ? Number((n[3] / 255).toFixed(4)) : 1];
}
const pitColor = (v) => {
  const alias = /^var\(--([\w-]+)\)$/.exec(v);
  if (!alias) return hex(v);
  const t = PIT.tokens.find((x) => x.name === alias[1]) || byName.get(alias[1]);
  return pitColor(t.value);
};

// Every value a rule with exactly this selector gives the property.
function declared(file, selector, property) {
  const found = [];
  for (let at = SHEETS[file].indexOf('{'); at >= 0; at = SHEETS[file].indexOf('{', at + 1)) {
    const css = SHEETS[file];
    const head = css.slice(Math.max(css.lastIndexOf('}', at), css.lastIndexOf('{', at - 1), css.lastIndexOf(';', at)) + 1, at);
    if (squash(head) !== selector) continue;
    for (const decl of css.slice(at + 1, css.indexOf('}', at)).split(';')) {
      const colon = decl.indexOf(':');
      if (decl.slice(0, colon).trim() === property) found.push(squash(decl.slice(colon + 1)));
    }
  }
  return found;
}

test('pitPass.tokens is every .pit-pass declaration, in order, resolved', () => {
  const css = SHEETS['public/shared/theme.css'];
  const body = css.slice(css.indexOf('\n.pit-pass {') + '\n.pit-pass {'.length);
  const scraped = [...body.slice(0, body.indexOf('\n}')).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
    .map((m) => ({ name: m[1].slice(2), value: squash(m[2]) }));
  assert.ok(scraped.length > 0, 'the dumb scrape found declarations at all');
  assert.deepEqual(PIT.tokens.map((t) => ({ name: t.name, value: t.value })), scraped);
  for (const t of PIT.tokens) {
    assert.ok(!/var\(/.test(t.resolved), `--${t.name} still contains a var(): ${t.resolved}`);
    if (t.type === 'color') assert.deepEqual(t.rgba, pitColor(t.value), `--${t.name}`);
  }
});

test('every pitPass role is the one colour its rule spells', () => {
  assert.equal(new Set([...PIT.roles, ...PIT.tokens].map((r) => r.name)).size,
    PIT.roles.length + PIT.tokens.length, 'a role and a token share a name, and the shells key on it');
  for (const r of PIT.roles) {
    assert.deepEqual(declared(r.file, r.selector, r.property), [r.value], `${r.name}: ${r.selector}`);
    const colours = r.value.match(/#[0-9a-f]+\b|var\(--[\w-]+\)/gi);
    assert.equal(colours.length, 1, `${r.name} is not one colour: ${r.value}`);
    assert.deepEqual(r.rgba, pitColor(colours[0]), r.name);
  }
});

test('every pitPass tint is the sRGB mix its rule asks for', () => {
  const DISPLAY = 'public/display/display.css';
  const cars = DATA.tokens.filter((t) => t.name.startsWith('car-'));
  const mixes = {
    rowTint: [DISPLAY, '#results-list li', 'background'],
    finishedFace: [DISPLAY, '.cell-finish__badge', 'background'],
    finishedInk: [DISPLAY, '.cell-finish__badge', 'color'],
    rowTintBot: [DISPLAY, '.is-podium #results-list li[class*="is-medal-"]:has(.res-cpu)', 'background'],
  };
  const tinted = (kind) => {
    const [value] = declared(...mixes[kind]);
    const [, pct, other] = /\s([\d.]+)%,\s*(#\w+|white)\)$/.exec(value);
    const to = hex(other === 'white' ? '#fff' : other);
    return (from) => [0, 1, 2].map((i) => Math.round((from[i] * pct + to[i] * (100 - pct)) / 100)).concat(1);
  };
  assert.deepEqual(Object.keys(PIT.tints).sort(), ['driverFill', ...Object.keys(mixes)].sort());
  // The badge fill is the one tint that is no mix: the livery itself.
  const [fill] = declared('public/shared/theme.css', '.pit-pass, .driver-badge, .driver-chip, .name-tag', '--driver-fill');
  assert.equal(fill, 'var(--c,var(--car,white))');
  assert.deepEqual(PIT.tints.driverFill, cars.map((c) => c.rgba));
  for (const kind of Object.keys(mixes)) {
    // A bot has no livery: its step is one mix, of the role beside the tints.
    const want = kind === 'rowTintBot'
      ? tinted(kind)(PIT.roles.find((r) => r.name === 'bot-step').rgba)
      : cars.map((c) => tinted(kind)(c.rgba));
    assert.deepEqual(PIT.tints[kind], want, kind);
  }
});

test('the pitPass numbers are the ones the CSS states', () => {
  const only = (...at) => { const v = declared(...at); assert.equal(v.length, 1, at.join(' ')); return v[0]; };
  assert.deepEqual(PIT.numbers, {
    'preview-scale': Number(only('public/display/display.css', 'body', '--preview-scale')),
    'base-weight': Number(only('public/shared/theme.css', '.pit-pass', 'font-weight')),
    'border-px': Number((parseFloat(/(\.\d+)vw/.exec(PIT.tokens.find((t) => t.name === 'pp-border').value)[1]) * 19.2).toFixed(4)),
  });
});
