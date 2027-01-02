// The words on the web display and the phone. One table per language in locales/,
// and the TV apps read the same ones (scripts/shell-strings.mjs). The page's
// language is lang.js's pick; Node has no page and reads English.
import { assetUrl } from './assetUrl.js';
import en from './locales/en.js';
import de from './locales/de.js';
import fr from './locales/fr.js';
import es from './locales/es.js';
import pt from './locales/pt.js';
import it from './locales/it.js';
import tr from './locales/tr.js';
import ru from './locales/ru.js';
import zh from './locales/zh.js';
import ja from './locales/ja.js';
import ko from './locales/ko.js';

export const LOCALES = { en, de, fr, es, pt, it, tr, ru, zh, ja, ko };

// The legal pages exist in English, which the markup links, and in German.
export const GERMAN_PAGES = {
  'https://paperballoon.games/en/privacy': 'https://paperballoon.games/datenschutz',
  'https://paperballoon.games/en/legal-notice': 'https://paperballoon.games/impressum',
};

const page = typeof document === 'undefined' ? null : document.documentElement;
export const locale = LOCALES[page?.lang] ? page.lang : 'en';

const cardinals = new Intl.PluralRules(locale);
const ordinals = new Intl.PluralRules(locale, { type: 'ordinal' });
const tenths = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });

// A key with no entry answers itself: names off the wire (a track, a car, a cup
// from a newer display) are looked up by their English and may not be in the table.
// A dev track has no name at all, and shows none.
export function t(key, params = {}, rules = cardinals) {
  let text = LOCALES[locale][key] ?? key ?? '';
  if (typeof text === 'object') text = text[rules.select(params.n)] ?? text.other;
  return text.replace(/\{(\w+)\}/g, (hole, name) => params[name] ?? hole);
}

export const ordinal = (n) => t('ordinal', { n }, ordinals);
export const points = (n) => t('points', { n });
export const seconds = (s) => t('seconds', { t: tenths.format(s) });

// What goes before and after the element that stands in for {hole}, as nodes for
// append(): a name that is styled or cut on its own.
export function around(key, hole, node) {
  const [before, after] = t(key).split(`{${hole}}`);
  return [before, node, after].filter((part) => part !== '');
}

// The markup is written in English. data-i18n names the key of an element's own
// text (a glyph beside it stays), data-i18n-attrs those of its attributes, as
// "aria-label=close placeholder=enter_name". data-i18n-src is a picture with
// words in it, one file per {lang}.
function translatePage() {
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const own = [...el.childNodes].find((n) => n.nodeType === 3 && n.data.trim());
    if (own) own.data = t(el.dataset.i18n); else el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-attrs]')) {
    for (const pair of el.dataset.i18nAttrs.split(' ')) {
      const [attr, key] = pair.split('=');
      el.setAttribute(attr, t(key));
    }
  }
  for (const img of document.querySelectorAll('[data-i18n-src]')) {
    img.src = assetUrl(img.dataset.i18nSrc.replace('{lang}', locale));
  }
  if (locale === 'de') {
    for (const [en, de] of Object.entries(GERMAN_PAGES)) {
      for (const a of document.querySelectorAll(`a[href="${en}"]`)) a.href = de;
    }
  }
  page.classList.remove('i18n-wait');
}
if (locale !== 'en') translatePage();
