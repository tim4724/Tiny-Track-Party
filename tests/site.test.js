'use strict';
// The deployed hosts' Apache (public/.htaccess) and the dev server route room
// codes by the same rule, which .htaccess has to spell out as a rewrite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const site = require('../server/site.js');

const HTACCESS = fs.readFileSync(path.join(__dirname, '..', 'public', '.htaccess'), 'utf8');

test('only tagged builds omit the review galleries and their assets', () => {
  for (const rel of [
    'gallery.html', 'gallery.css', 'gallery-artwork.html', 'gallery-display.js',
    'gallery-music-draft.json', 'shared/galleryScenarios.js', 'shared/artworkManifest.js',
    'shared/landmarkRead.js', 'api/assets.json', 'assets/artwork', 'assets/artwork/gallery.json',
    'assets/shots', 'assets/shots/web/lobby.png'
  ]) {
    assert.equal(site.includeInSite(rel, ''), true, rel);
    assert.equal(site.includeInSite(rel, '1.2.3'), false, rel);
  }
});

test('releases keep the game, shared artwork, trailer and Avalanche gallery models', () => {
  for (const rel of [
    'display/index.html', 'controller/index.html', 'shared/tracks.js', 'assets/brand/web/share.jpg',
    'assets/trailer/trailer-v4.mp4', 'assets/toycar/set-avalanche-gallery-loop.glb'
  ]) {
    assert.equal(site.includeInSite(rel, '1.2.3'), true, rel);
  }
});

test('.htaccess routes room codes like server/site.js', () => {
  const m = /^RewriteCond \$1 !\^\(([^)]+)\)\$ \[NC\]\nRewriteRule \^\((\S+)\)\/\?\$ controller\/index\.html \[END\]$/m.exec(HTACCESS);
  assert.ok(m, 'the room-code rewrite in public/.htaccess');
  assert.deepEqual(m[1].split('|').sort(), [...site.RESERVED_SEGMENTS].sort());
  assert.equal('^\\/(' + m[2] + ')\\/?$', site.ROOM_CODE.source);
});
