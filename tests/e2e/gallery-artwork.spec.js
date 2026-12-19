const { test, expect } = require('./helpers');

test('Trophies shows the phone SVGs and opens one display preview on demand', async ({ page }) => {
  await page.goto('/gallery-brand.html');
  const nav = page.getByRole('navigation', { name: 'Artwork' });
  await nav.getByText('Trophies').click();
  await expect(nav.locator('[aria-current]')).toHaveText('Trophies');
  const images = page.locator('#trophy-artwork img');
  await expect(images).toHaveCount(6);
  const paths = await images.evaluateAll(nodes => Promise.all(nodes.map(async img => {
    await img.decode();
    return img.src === img.closest('a').href && new URL(img.src).pathname;
  })));
  expect(paths).toEqual([
    ...['beach', 'snow', 'backyard', 'canyon', 'rooftop'].map(id => `/assets/pit-pass/trophies/${id}.svg`),
    '/assets/pit-pass/trophy.svg'
  ]);
  const frame = page.locator('#trophy-preview iframe');
  await expect(frame).toHaveCount(0);
  // Exercise navigation without booting WebGL on every selection.
  await page.route('**/?scenario=*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.getByRole('button', { name: 'View finish line for Playroom Cup' }).click();
  await expect(frame).toHaveAttribute('src', /track=skysnake&players=1/);
  const preview = page.getByRole('dialog', { name: 'Trophy preview' });
  await preview.getByLabel('Players').selectOption('4');
  await preview.getByLabel('Track').selectOption('glacier');
  await expect(frame).toHaveAttribute('src', /track=glacier&players=4/);
  await preview.getByLabel('Screen').selectOption('podium');
  await preview.getByLabel('Best human finish').selectOption('4');
  await expect(frame).toHaveAttribute('src', /scenario=podium&track=glacier&players=4&place=4/);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'View lobby' }).click();
  await expect(frame).toHaveAttribute('src', /scenario=lobby&track=glacier&players=4&picked=cup/);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(frame).toHaveCount(0);
  await nav.getByText('Track artwork').click();
  await expect(images.first()).toBeHidden();
  await page.goBack();
  await expect(images).toHaveCount(6);
  await expect(images.first()).toBeVisible();
});

test('every cup finish uses the podium and only a human champion gets the trophy', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/gallery-artwork.html#trophies');
  await page.getByText('Compare podiums', { exact: false }).click();
  const frames = page.locator('#podium-grid iframe');
  await expect(frames).toHaveCount(4);
  for (const count of [4, 1]) {
    if (count === 1) {
      await page.selectOption('#podium-cup', 'snow');
      await page.selectOption('#podium-players', '1');
    }
    for (let place = 1; place <= 4; place++) {
      const frame = frames.nth(place - 1).contentFrame();
      const rows = frame.locator('#results.is-podium #results-list li');
      await expect(rows).toHaveCount(8);
      await expect(rows.locator('.res-cpu')).toHaveCount(8 - count);
      await expect(rows.nth(place - 1).locator('.res-cpu')).toHaveCount(0);
      await expect(frame.locator('#results-list [class*="is-medal-"]')).toHaveCount(3);
      if (place === 1) {
        const award = frame.locator('.is-medal-1 #cup-award');
        await expect(award.locator('img')).toHaveAttribute('src', count === 4 ? /beach\.svg$/ : /snow\.svg$/);
        await expect(award.locator('.star:not(.star--off)')).toHaveCount(3);
        expect(await award.evaluate(el => {
          const car = el.parentElement.querySelector('.car-model').getBoundingClientRect();
          const cup = el.getBoundingClientRect();
          return cup.left > car.left && cup.left < car.right && cup.right > car.right;
        })).toBe(true);
      } else {
        await expect(rows.first().locator('.res-cpu')).toHaveCount(1);
        await expect(frame.locator('.trophy, .starrow')).toHaveCount(0);
      }
    }
  }
  await page.getByText('Expand', { exact: true }).last().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.frameLocator('iframe').locator('#results.is-podium')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('tinytrack_progress'))).toBeNull();
});

test('Artwork groups the racing miniatures by cup and keeps the gameplay and brand views accessible', async ({ page }) => {
  await page.goto('/gallery-artwork.html#tracks');
  const nav = page.getByRole('navigation', { name: 'Artwork' });
  await expect(nav.locator('[aria-current]')).toHaveText('Track artwork');
  const cups = page.locator('#track-cups section');
  await expect(cups).toHaveCount(5);
  await expect(cups.first().getByRole('link')).toHaveText(['Tidepool', 'Cove', 'Driftwood', 'Riptide']);
  const images = page.locator('#track-cups img');
  await expect(images).toHaveCount(20);
  const loaded = await images.evaluateAll(nodes => Promise.all(nodes.map(async img => {
    img.loading = 'eager';
    await img.decode();
    return img.naturalWidth > 0 && img.src === img.closest('a').href;
  })));
  expect(loaded.every(Boolean)).toBe(true);
  await nav.getByText('Gameplay').click();
  await expect(page.locator('#artwork-images .artwork-shot').first()).toBeVisible();
  await expect(images.first()).toBeHidden();
  await page.goBack();
  await expect(images.first()).toBeVisible();
  await nav.getByText('Brand assets').click();
  await expect(page.locator('.art-plate').first()).toBeVisible();
  // The HUD inlines the item SVGs as HTML. The gallery loads them as XML.
  const items = page.locator('.art-plate img[src*="/items/"]');
  await expect(items).toHaveCount(4);
  await items.evaluateAll(images => Promise.all(images.map(img => {
    img.loading = 'eager';
    return img.decode();
  })));
  await page.getByLabel('Dark mat').check();
  await expect(page.locator('body')).toHaveClass(/dark-mat/);
  await nav.getByText('Track artwork').click();
  await expect(images.first()).toBeVisible();
});
