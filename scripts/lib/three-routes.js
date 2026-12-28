'use strict';
// Serve three.js to a Playwright page from node_modules, under the /vendor/three/
// paths its tool imports.
//
// The GAME has no three.js — it renders with Filament in wasm — but one offline
// tool uses its SVG loader and triangulator in a browser: gen-cup-trophies.mjs,
// whose output is checked in. three is a devDependency for exactly that.
//
// Addon modules import three by BARE specifier ('three'), which a page without
// an importmap cannot resolve, so the specifier is rewritten to the routed URL
// on the way through.
const fs = require('fs');
const path = require('path');

const THREE_DIR = path.join(__dirname, '..', '..', 'node_modules', 'three');
const MODULE_URL = '/vendor/three/three.module.js';

function fileFor(urlPath) {
  if (urlPath.startsWith('/vendor/three/addons/')) {
    return path.join(THREE_DIR, 'examples', 'jsm', urlPath.slice('/vendor/three/addons/'.length));
  }
  return path.join(THREE_DIR, 'build', urlPath.slice('/vendor/three/'.length));
}

async function installThreeRoutes(page) {
  if (!fs.existsSync(THREE_DIR)) {
    throw new Error('three is not installed — run `npm install` (it is a devDependency, '
      + 'used only by gen-cup-trophies.mjs through these routes)');
  }
  await page.route('**/vendor/three/**', async (route) => {
    const file = fileFor(new URL(route.request().url()).pathname);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'Not Found' });
    const body = fs.readFileSync(file, 'utf8')
      .replace(/from\s+['"]three['"]/g, `from '${MODULE_URL}'`);
    await route.fulfill({ status: 200, contentType: 'text/javascript', body });
  });
}

module.exports = { installThreeRoutes };
