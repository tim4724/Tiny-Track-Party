// Generate the AirConsole HTML entry points — public/display/screen.html and
// public/controller/controller.html — from the canonical index.html files.
// Both outputs are COMMITTED; tests/airconsole-html.test.js regenerates and
// compares, so an index.html edit that forgets to re-run this fails there.
//
// AirConsole loads screen.html / controller.html from the root of the
// uploaded zip inside www.airconsole.com iframes, with no server behind them:
// so paths turn relative (the dev server keeps them working by rewriting
// /screen.html → /display/screen.html while the browser URL stays at the
// root), the SDK loads from their CDN by pinned version, and the AC bootstrap
// (display-airconsole.js / controller-airconsole.js) slots in after the
// partyplug transport and before the module entry. Serve-time placeholders
// (__APP_V__ …) survive into the committed files — the dev server substitutes
// them as it does for index.html, and scripts/build-airconsole.sh bakes them
// for the zip.
//
// Usage: node scripts/gen-airconsole-html.mjs [--sdk-version 1.12.0]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export const SDK_VERSION = '1.12.0';

// The upload lives under a versioned prefix. Each srcset candidate has
// its own URL, including those after a comma.
export function relativeAssets(html) {
  return html.replace(/(src|href)="\/(?!\/)/g, '$1="')
    .replace(/\b((?:image)?srcset)="([^"]*)"/g, (_, name, urls) =>
      `${name}="${urls.replace(/(^|,)(\s*)\/(?!\/)/g, '$1$2')}"`);
}

export function generateAirconsoleHtml(sdkVersion = SDK_VERSION) {
  const sdkTag = `<script defer src="https://www.airconsole.com/api/airconsole-${sdkVersion}.js"></script>`;

  const transform = (html, bootstrap) => {
    // Every `body.airconsole` rule and check hangs on this class, so a body
    // tag it cannot find fails the build rather than shipping without it.
    const body = /<body(?: class="([^"]*)")?>/;
    if (!body.test(html)) throw new Error('gen-airconsole: no <body> tag to mark');
    html = html.replace(body, (_, cls) => `<body class="${cls ? cls + ' ' : ''}airconsole">`);

    // Strip what the AC iframe can never surface to the host browser: favicons
    // and home-screen icons belong to the top document, theme-color /
    // cp-accent-color are launcher-shell hints. Anchored on the TAG, not on
    // line isolation: the zip prunes assets/icon/ whole, so an icon reference
    // this regex missed after a head reflow would 404 only in the uploaded
    // build — the one surface nothing automated exercises.
    html = html.replace(/[ \t]*<link rel="(icon|apple-touch-icon)"[^>]*>\n?/g, '');
    html = html.replace(/[ \t]*<meta name="(theme-color|cp-accent-color)"[^>]*>\n?/g, '');
    // Hidden media can still be fetched. Keep the controls main.js binds
    // but remove the landing picture and trailer from the AC entry.
    html = html.replace(/[ \t]*<link rel="preload" as="image"[^>]*>\n?/g, '');
    html = html.replace(/(<button id="device-trailer"[^>]*>)\s*<picture>[\s\S]*?<\/picture>/, '$1');
    html = html.replace(/(<video id="trailer-video") src="[^"]*"/, '$1');
    html = html.replace(/[ \t]*<img class="app-(?:offer|nudge)__icon"[^>]*>\n?/g, '');
    html = relativeAssets(html);

    // The SDK, the kit's AC modules and the page bootstrap, straight after the
    // transport scripts (the bootstrap constructs `new AirConsole(...)` and
    // re-points the transport globals at load time, so it must follow both and
    // precede the module entry). The transport tags are `defer`, so these are
    // too: deferred scripts run in document order, and a plain classic tag
    // would run during parsing, BEFORE the transport it re-points.
    const anchor = /(<script defer src="partyplug\/PartyFastlane\.js[^>]*><\/script>)/;
    if (!anchor.test(html)) throw new Error('gen-airconsole-html: PartyFastlane tag not found');
    html = html.replace(anchor, [
      '$1',
      `  ${sdkTag}`,
      '  <script defer src="partyplug/AirConsoleAdapter.js?v=__APP_V__"></script>',
      ...(bootstrap.startsWith('controller/') ? [
        '  <script defer src="partyplug/AirConsoleStorage.js?v=__APP_V__"></script>'
      ] : []),
      `  <script defer src="${bootstrap}?v=__APP_V__"></script>`
    ].join('\n'));

    return html;
  };

  return {
    screenHtml: transform(
      fs.readFileSync(path.join(PUBLIC, 'display', 'index.html'), 'utf8'),
      'display/display-airconsole.js'),
    controllerHtml: transform(
      fs.readFileSync(path.join(PUBLIC, 'controller', 'index.html'), 'utf8'),
      'controller/controller-airconsole.js')
  };
}

// Generate when run directly (imported by the freshness test otherwise).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argIdx = process.argv.indexOf('--sdk-version');
  const version = argIdx !== -1 ? process.argv[argIdx + 1] : SDK_VERSION;
  const { screenHtml, controllerHtml } = generateAirconsoleHtml(version);
  fs.writeFileSync(path.join(PUBLIC, 'display', 'screen.html'), screenHtml);
  fs.writeFileSync(path.join(PUBLIC, 'controller', 'controller.html'), controllerHtml);
  console.log(`Generated display/screen.html and controller/controller.html (SDK ${version})`);
}
