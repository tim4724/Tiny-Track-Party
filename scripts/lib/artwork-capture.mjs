import { FPS } from '../artwork-scenes.mjs';
import { displayURL, hideChrome } from './capture.mjs';

const MAX_FRAMES = FPS * 180;

export async function captureArtwork(page, originOrPort, recipe, scale) {
  const frame = await prepareArtwork(page, originOrPort, recipe, scale);
  return { png: await page.screenshot({ timeout: 60000 }), frame };
}

// Hold the requested frame so a caller can photograph it from several angles
// or render separate parallax layers without advancing the simulation.
export async function prepareArtwork(page, originOrPort, recipe, scale) {
  const { key, params, moment, camera } = recipe;
  await page.goto(displayURL(originOrPort, { ...params, scenario: key, dpr: scale }));
  await page.waitForFunction(({ key, players }) =>
    window.__scene?.sceneBuilt() && window.__engine && window.__pump &&
    window.__scene.cars.size >= players && (key !== 'racing' || window.__preview),
  { key, players: params.players }, { timeout: 90000, polling: 150 });
  await page.evaluate(() => document.fonts.ready);
  await hideChrome(page);

  return page.evaluate(async ({ params, moment, camera, driver, wear, fps, maxFrames }) => {
    const scene = window.__scene;
    const preview = window.__preview;
    const deal = preview?.deal();
    const seat = scene._order[0];
    const eventSpec = moment.event;
    let subject = seat;
    let arrival = null;
    let landmark = null;
    scene.stop();
    scene.setFixedStep(1 / fps);
    if (camera?.lobby) {
      scene.soloCam = true;
      scene.coverage = true;
    }
    if (moment.landmark) {
      const layout = scene.display.setLayout();
      landmark = layout.pieces.find(({ model }) => model === moment.landmark);
      if (!landmark) throw new Error(`Landmark ${moment.landmark} is missing from ${params.track}`);
      arrival = ((landmark.s + moment.meters) % layout.length + layout.length) % layout.length;
    }
    let step = 0;
    let captureAt = moment.frame;
    let eventIndex = 0;
    let matchingEvents = 0;
    while (step < maxFrames && (captureAt == null || step < captureAt)) {
      scene.setUndrawn(step + 1 !== captureAt);
      scene.start();
      scene.pauseAfterFrame();
      window.__pump(1000 / fps);
      step++;
      if (preview?.deal() !== deal) throw new Error('Race restarted before reaching the artwork moment');
      if (arrival !== null && window.__engine.getSnapshot().cars.find((car) => car.id === seat)?.totalS >= arrival) {
        captureAt = step;
      }
      if (eventSpec && captureAt == null) {
        const { type, item, after, occurrence = 1, anyCar, triggerAt = 0 } = eventSpec;
        if (step === triggerAt) {
          eventIndex = preview.events().length;
          window.__showcase(item);
        }
        if (step <= triggerAt) continue;
        if (triggerAt && step - triggerAt > 15 * fps) break;
        const events = preview.events();
        while (eventIndex < events.length) {
          const event = events[eventIndex++];
          if ((anyCar || event.id === seat) && event.type === type && (event.item || event.cause) === item &&
              ++matchingEvents === occurrence) {
            captureAt = step + after;
            subject = event.id;
            break;
          }
        }
      }
    }
    if (step !== captureAt) throw new Error('Artwork moment was not reached');
    // Every car wears the skin the bench would seat it in, the CPU cars a race
    // leaves bare included.
    const { benchField } = await import('/display/NativeRaceFlow.js');
    const skins = new Map(benchField(params.track, window.FIELD_SIZE, 1).field.map((f) => [f.carIndex, f.skinIndex]));
    const star = driver ?? subject;
    if (wear) {
      // `wear` is a look for that one car. Whoever drove the model or had the
      // colour takes the old one, so the field still has one of each.
      for (const key of ['carIndex', 'colorIndex']) {
        const old = scene.cars.get(star)[key];
        const [other] = [...scene.cars].find(([, c]) => c[key] === wear[key]);
        scene.updateCar(other, { [key]: old });
        scene.updateCar(star, { [key]: wear[key] });
      }
    }
    for (const [id, car] of [...scene.cars]) {
      scene.updateCar(id, { skinIndex: skins.get(car.carIndex) });
    }
    if (wear) scene.updateCar(star, { skinIndex: wear.skinIndex });
    await scene._rebuild();
    if (camera?.split) {
      const cars = window.__engine.getSnapshot().cars;
      for (const [index, id] of scene._order.entries()) {
        const { pos, forward, up } = cars.find((car) => car.id === id).pose;
        const world = ([along, , rise]) => ({
          x: pos.x + forward.x * along + up.x * rise,
          y: pos.y + forward.y * along + up.y * rise,
          z: pos.z + forward.z * along + up.z * rise
        });
        scene.display.cellLook(index, world(camera.eye), world(camera.target), camera.fov);
      }
    } else if (camera && !camera.lobby) {
      const cars = window.__engine.getSnapshot().cars;
      const car = camera.rank == null ? cars.find((c) => c.id === subject)
        : [...cars].sort((a, b) => a.position - b.position)[camera.rank];
      const [road] = scene.display.trackFrames(params.track,
        [camera.carFirst ? car.totalS : (landmark?.s ?? car.totalS)]);
      const { tangent, lateral } = road;
      const pos = camera.carFirst ? car.pose.pos : road.pos;
      const bodyScale = camera.carFirst && car.monster ? car.halfLen / 0.44 : 1;
      const world = ([forward, right, up]) => ({
        x: pos.x + (tangent.x * forward + lateral.x * right) * bodyScale,
        y: pos.y + up * bodyScale,
        z: pos.z + (tangent.z * forward + lateral.z * right) * bodyScale
      });
      const eyeOffset = [...camera.eye];
      const target = world(camera.target);
      if (camera.carFirst && landmark) {
        // Put the camera across the road from the landmark and aim at the
        // car. The landmark's position never pulls the lens off the road.
        const dx = landmark.cx - pos.x;
        const dz = landmark.cz - pos.z;
        const offset = dx * lateral.x + dz * lateral.z;
        if (Math.abs(offset) > 2) eyeOffset[1] = -Math.sign(offset) * Math.abs(eyeOffset[1]);
      }
      const eye = world(eyeOffset);
      if (!landmark || camera.carFirst) {
        eye.y = Math.max(eye.y, scene.display.groundY(eye.x, eye.z) + 0.75);
      }
      scene.display.cellLook(0, eye, target, camera.fov);
    }
    // Time and event offsets get a drawn final step for the HTML HUD. A
    // landmark can be detected only after stepping, so present it here.
    if (!scene.display.repaint()) throw new Error('Artwork frame did not render');
    if (camera?.split && scene.showHud) scene._paintNameTags(scene._order);
    return step;
  }, { params, moment, camera, driver: recipe.driver, wear: recipe.wear, fps: FPS, maxFrames: MAX_FRAMES });
}
