// The licenses page. It renders shared/credits.js and decides nothing: the
// sections and their order are data, so the only thing here is DOM. Songs
// arrive from the live music catalogue, never a list typed on this page.
// Relative, not root-absolute: this module resolves its own imports against
// where IT was loaded from, so the page survives being hosted under a prefix
// (see shared/assetUrl.js and tests/asset-urls.test.js).
import { TRACK_MUSIC } from './display/audio/musicCatalogue.js';
import { creditsFor, licenseInfo } from './shared/credits.js';
import { t } from './shared/i18n.js';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function link(href, cls, text) {
  const a = el('a', cls, text);
  a.href = href;
  // Everything linked from here is either an upstream project or a license
  // text — both leave the game, so both open away from it.
  if (/^https?:/.test(href)) { a.target = '_blank'; a.rel = 'noopener'; }
  return a;
}

// The license chip is the entry's ONE link to its terms, and it points at the
// most specific text there is: where the license requires its own text to ship
// with the build, that is our served copy, which carries the real copyright
// line. Otherwise it is the canonical text of the license itself.
function licenseChip(entry) {
  return link(entry.notice ?? licenseInfo(entry.license).url, 'pill entry__license', entry.license);
}

// One credited work as a row: what it is and who made it on the left, what it
// costs us on the right.
function entryRow(entry) {
  const row = el('li', 'entry');
  // Title + author share one shrinkable box so a long name wraps INSIDE it and
  // the license chip stays on the row rather than being pushed under it.
  const what = el('span', 'entry__what');
  what.appendChild(link(entry.url, 'entry__title', entry.title));
  // A bundle of many works names no one author (credits.js), so the row shows none.
  if (entry.author) what.appendChild(el('span', 'entry__author', entry.author));
  row.appendChild(what);
  // A credit for no shipped file (credits.js) has no terms to link.
  if (entry.license) row.appendChild(licenseChip(entry));
  return row;
}

function sectionCard({ section, entries }) {
  const card = el('section', 'card sec');

  // The section's name is the card's LABEL, a tint of the section's colour.
  card.appendChild(el('h2', 'pill sec__badge', t(section)));

  // Every section renders the same way, music included: one row per work, its
  // own author and license on each.
  const list = el('ul', 'entries');
  for (const entry of entries) list.appendChild(entryRow(entry));
  card.appendChild(list);
  return card;
}

const sections = document.getElementById('sections');
for (const group of creditsFor(TRACK_MUSIC)) sections.appendChild(sectionCard(group));
