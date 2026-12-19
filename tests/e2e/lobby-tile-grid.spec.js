// @ts-check
// The race page is one grid of equal boxes, and it has read as ragged for
// reasons no other test can see — nothing overflows, nothing overlaps, every
// element is where its own rule puts it, and the page still looks unfinished.
//
//   • The names WRAPPED — short ones on one line, long ones on two — so a tile
//     built a taller or shorter block than its neighbour, landing its stars
//     half a line off. Four baselines across the grid, and no alignment could
//     fix it because the tiles were not the same shape. Every name is now ONE
//     line under a band that takes the tile's spare height (controller.css
//     .mode-opt__band), so every tile is the same stack.
//   • The padlock had a grid column of its own, which pinned it to the tile's
//     edge while the count it qualifies centred away from it. It rides inside
//     the trail element now, so the pair centres as one thing.
//
// Both are one declaration away from coming back, and both are invisible to a
// screenshot diff at a single size, so they are measured across the tiers.
const { test, expect } = require('./helpers');

// The last two are the shortest and the narrowest phones (controller.css).
const AT = [{ width: 932, height: 430 }, { width: 844, height: 300 }, { width: 653, height: 232 }, { width: 568, height: 300 }];

for (const vp of AT) {
  const at = `${vp.width}x${vp.height}`;

  test(`cup tiles ${at}: names and trails line up right across the grid`, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto('/controller/index.html?scenario=lobby-race&color=0');
    await page.waitForSelector('.mode-opt');

    const cups = page.locator('.mode-opt:not(.mode-opt--run)');
    await expect(cups).toHaveCount(5);
    await page.waitForFunction(() => [...document.querySelectorAll('.mode-opt img')].every(i => i.complete));
    const tiles = await page.$$eval('.mode-opt', els => els.map(e => {
      const tile = e.getBoundingClientRect();
      const label = e.querySelector('.mode-opt__name');
      const name = label.getBoundingClientRect();
      const trail = e.querySelector('.mode-opt__sub, .starrow').getBoundingClientRect();
      const image = e.querySelector('img.cup-model');
      const art = e.querySelector('.mode-opt__band').getBoundingClientRect();
      return {
        top: tile.top, bottom: tile.bottom, nameTop: name.top, trailTop: trail.top,
        lines: Math.round(name.height / parseFloat(getComputedStyle(label).lineHeight)),
        clipped: label.scrollWidth > label.clientWidth + 1,
        inset: image ? Math.abs(name.left + name.right - tile.left - tile.right) :
          Math.abs(name.left - trail.left),
        trailInset: Math.abs(trail.left + trail.right - tile.left - tile.right),
        artClearance: image ? name.top - art.bottom : name.left - art.right,
        asset: image && image.naturalWidth, band: art.height
      };
    }));
    expect(tiles).toHaveLength(8);
    // Five platforms and three alternate formats have different compositions.
    // Each row aligns independently, including the locked cup and its count.
    const platforms = tiles.slice(0, 5), runs = tiles.slice(5);
    expect(platforms[0].bottom).toBeLessThan(runs[0].top);
    for (const row of [platforms, runs]) {
      for (const k of ['top', 'bottom', 'nameTop', 'trailTop']) {
        const values = row.map(t => t[k]);
        expect(Math.max(...values) - Math.min(...values), k).toBeLessThanOrEqual(1);
      }
    }
    for (const tile of tiles) {
      expect(tile.lines).toBe(1);
      expect(tile.clipped).toBe(false);
      expect(tile.band).toBeGreaterThanOrEqual(20);
      expect(tile.artClearance).toBeGreaterThanOrEqual(0);
      expect(tile.inset).toBeLessThanOrEqual(1);
    }
    for (const tile of platforms) {
      expect(tile.asset).toBeGreaterThan(0);
      expect(tile.trailInset).toBeLessThanOrEqual(2);
    }
  });
}
