// Names the page's language on <html lang> before the first paint: ?lang= if the
// URL has one, else the first of the browser's languages we have a table for.
// A classic <head> script, because a module runs after the page has painted. Until
// shared/i18n.js has put the words in, `i18n-wait` hides the English ones
// (theme.css), so nobody watches the page change language.
{
  const LANGS = ['en', 'de', 'fr', 'es', 'pt', 'it', 'tr', 'ru', 'zh', 'ja', 'ko'];
  const asked = [new URLSearchParams(location.search).get('lang'), ...navigator.languages];
  const lang = asked.map((tag) => (tag || '').toLowerCase().split('-')[0]).find((l) => LANGS.includes(l)) || 'en';
  document.documentElement.lang = lang;
  if (lang !== 'en') document.documentElement.classList.add('i18n-wait');
}
