// Every string of the game, one row per key and one column per language.

import { LOCALES } from './shared/i18n.js';

const langs = Object.keys(LOCALES);

function cell(tag, ...content) {
  const el = document.createElement(tag);
  el.append(...content);
  return el;
}

const row = (first, cells) => {
  const tr = document.createElement('tr');
  tr.append(first, ...cells);
  return tr;
};

// A plural shows each of its forms behind the form's name.
function words(lang, key) {
  const entry = LOCALES[lang][key];
  const td = cell('td', ...(typeof entry === 'string' ? [entry]
    : Object.entries(entry).map(([form, text]) => cell('div', cell('small', form), ' ', text))));
  td.lang = lang;
  return td;
}

document.querySelector('thead').append(row(cell('th', 'Key'), langs.map((lang) => {
  const th = cell('th', new Intl.DisplayNames(lang, { type: 'language' }).of(lang));
  th.scope = 'col';
  return th;
})));
const rows = Object.keys(LOCALES.en).map((key) => row(cell('th', key), langs.map((lang) => words(lang, key))));
document.querySelector('tbody').append(...rows);

const find = document.getElementById('find');
function filter() {
  const wanted = find.value.trim().toLowerCase();
  for (const tr of rows) tr.hidden = !tr.textContent.toLowerCase().includes(wanted);
  document.getElementById('count').textContent = `${rows.filter((tr) => !tr.hidden).length} of ${rows.length}`;
}
find.addEventListener('input', filter);
filter();
