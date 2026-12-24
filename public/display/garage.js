// The car review scene (?scenario=garage, /gallery-cars.html): up to a full
// grid of any cars, each in a paint and a skin, parked on a track under a
// camera the page places and the viewer flies, or seen through the chase camera
// of whichever car the page follows, parked (driver) or driven by the bots
// (race). window.__garage is the page's handle.
const VIEWS = {   // the camera from the parked cars' middle, in their own frame, by the length of the grid
  behind: { back: 1.05, up: 0.6, side: 0 },
  front: { back: -0.7, up: 0.5, side: 0.55 },
  side: { back: 0, up: 0.3, side: 0.95 }
};

export function setupGarage({ scene, track, raceField, bareSession, enableFreeCam }) {
  const { field, bots } = raceField();
  let engine = null, driving = false, chased = false;

  function look(name) {
    const v = VIEWS[name] || VIEWS.behind;
    const poses = engine.getSnapshot().cars.slice(0, scene.cars.size).map((c) => c.pose);
    const mid = (k) => (Math.min(...poses.map((p) => p.pos[k])) + Math.max(...poses.map((p) => p.pos[k]))) / 2;
    const at = { x: mid('x'), y: mid('y'), z: mid('z') };
    const f = poses[0].forward;
    const reach = Math.max(1.7, Math.max(...poses.map((p) => Math.hypot(p.pos.x - at.x, p.pos.z - at.z))) * 2);
    const eye = { x: at.x - f.x * v.back * reach - f.z * v.side * reach, y: at.y + v.up * reach,
                  z: at.z - f.z * v.back * reach + f.x * v.side * reach };
    const dx = at.x - eye.x, dy = at.y - eye.y, dz = at.z - eye.z;
    const cam = scene._free || enableFreeCam(scene, { eye });
    cam.eye = eye;
    cam.yaw = Math.atan2(dx, dz);
    cam.pitch = Math.asin(dy / Math.hypot(dx, dy, dz));
    cam.fly = 6;   // a grid is a few units long
  }

  // Sit behind the nth car shown. The race goes on under the change.
  function follow(n) {
    if (chased) scene.follow(field[n].peerIndex);
  }

  // cars: [{ model, paint, skin }], a model named as its GLB is; `n` is the one
  // the driver and race views sit behind
  async function show(cars, view = 'behind', n = 0) {
    driving = view === 'race';
    chased = driving || view === 'driver';
    const seats = field.slice(0, cars.length);
    const ids = new Set(seats.map((f) => f.peerIndex));
    if (engine) engine.dispose();
    engine = bareSession(seats, track, { bots: bots.filter((b) => ids.has(b.peerIndex)) });
    window.__engine = engine;
    for (const id of [...scene.cars.keys()]) scene.removeCar(id);
    scene.reviewCars(cars.map((c) => c.model));
    seats.forEach((f, i) => scene.addCar(f.peerIndex, cars[i].paint, cars[i].name || f.name,
      { cell: chased, carIndex: i, skinIndex: cars[i].skin }));
    follow(n);
    scene.showHud = driving;
    scene.bindSession(engine.h);
    await scene.rebuild();
    if (chased) scene.disableUserCamera();
    else look(view);
  }

  scene.onFrame = (dt) => {
    if (!engine || !driving) return;
    engine.update(dt * 1000);
    const { cars } = engine.getSnapshot();
    for (const c of cars) scene.setCarHud(c.id, c);
  };
  window.__garage = { show, look, follow };
}
