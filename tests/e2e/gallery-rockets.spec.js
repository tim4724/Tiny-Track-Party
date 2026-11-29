const { test, expect } = require('./helpers');

for (const hz of [60, 120]) {
  test(`rocket flight preview follows the clock at ${hz} Hz`, async ({ page }) => {
    await page.goto('/?test=1&scenario=racing&showcase=rocket-close&track=strip&players=1&bots=1&seed=1&gate=1&detail=lite');
    await page.waitForFunction(() => window.__engine && window.__scene?.sceneBuilt(), null, { polling: 100 });

    const samples = await page.evaluate((hz) => {
      const scene = window.__scene;
      const engine = window.__engine;
      scene.setUndrawn(true);
      const interval = 1000 / hz;
      // The gated clock starts at zero. Anchor its first tick to Stage.start()
      // so time spent loading assets isn't mistaken for a display interval.
      window.__pump(scene._last + interval);
      window.__pump(interval);

      let advancedMs = 0;
      const update = engine.update.bind(engine);
      engine.update = (ms) => { advancedMs += ms; update(ms); };
      const position = () => engine.getSnapshot().cars[0].totalS;
      return [1, 0.5].map((speed) => {
        scene.setTimeScale(speed);
        advancedMs = 0;
        let previous = position();
        let heldFrames = 0;
        for (let frame = 0; frame < hz / 4; frame++) {
          window.__pump(interval);
          const current = position();
          if (current === previous) heldFrames++;
          previous = current;
        }
        return { advancedMs, heldFrames };
      });
    }, hz);

    expect(samples[0].advancedMs).toBeCloseTo(250, 1);
    expect(samples[1].advancedMs).toBeCloseTo(125, 1);
    expect(samples.map(({ heldFrames }) => heldFrames)).toEqual([0, 0]);
  });
}

test('Step frame advances both rocket previews and leaves them paused', async ({ page }) => {
  await page.goto('/gallery-rockets.html#close-shot');
  const step = page.getByRole('button', { name: 'Step frame', exact: true });
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await page.waitForFunction(() => {
    const frames = [...document.querySelectorAll('#close-shot iframe')];
    return frames.length === 2 && frames.every((frame) => frame.contentWindow.__preview?.running());
  });
  await expect(step).toBeEnabled();

  const advance = (count) => step.evaluate(async (button, count) => {
    const scenes = [...document.querySelectorAll('#close-shot iframe')].map((frame) => frame.contentWindow.__scene);
    const before = scenes.map((scene) => ({ ms: scene._clockMs, draws: scene._freshFrames }));
    for (let i = 0; i < count; i++) button.click();
    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    } while (scenes.some((scene) => scene.isRunning()));
    return scenes.map((scene, index) => ({
      ms: scene._clockMs - before[index].ms,
      draws: scene._freshFrames - before[index].draws,
    }));
  }, count);

  for (const sample of await advance(1)) {
    expect(sample.ms).toBeCloseTo(1000 / 60, 5);
    expect(sample.draws).toBe(1);
  }
  await expect(play).toBeVisible();

  await page.getByRole('button', { name: 'Half speed' }).click();
  for (const sample of await advance(3)) {
    expect(sample.ms).toBeCloseTo(3 * 1000 / 120, 5);
    expect(sample.draws).toBe(3);
  }
  await play.click();
  await page.waitForFunction(() => [...document.querySelectorAll('#close-shot iframe')]
    .every((frame) => frame.contentWindow.__preview.running()));
});
