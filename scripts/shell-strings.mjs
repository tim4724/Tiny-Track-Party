// node scripts/shell-strings.mjs <assets dir>: the words of public/shared/locales/
// as one strings.json for a TV app's Copy table. Both stage-assets.sh run it.
//
// Which plural form a number takes is a rule per language that neither TV has for
// free, so it is asked of Intl here and written out: `plural` and `ordinal` hold
// the form's name for 0 to 199, and a larger n reads as 100 + n % 100.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCALES } from '../public/shared/i18n.js';

const forms = (lang, type) => {
  const rules = new Intl.PluralRules(lang, { type });
  return Array.from({ length: 200 }, (_, n) => rules.select(n));
};

export const shellStrings = () => Object.fromEntries(Object.entries(LOCALES).map(([lang, strings]) =>
  [lang, { strings, plural: forms(lang, 'cardinal'), ordinal: forms(lang, 'ordinal') }]));

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) fs.writeFileSync(path.join(process.argv[2], 'strings.json'), JSON.stringify(shellStrings()));
