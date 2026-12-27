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

const FREE_FOV = 50;   // the free camera's lens (OVERVIEW_FOV, ttp/framing.h)
const TAG_UP = 0.5;    // a name stands this far over the road, clear of the tallest car

export function setupGarage({ scene, track, raceField, bareSession, enableFreeCam }) {
  const { field, bots } = raceField();
  let engine = null, driving = false, chased = false, behind = 0, tags = [];

  // The parked cars' names, in the game's own name tag. The game tags only the
  // other players' cars in a split screen, so the page's row is projected here.
  // In a race the cell's own label names the car.
  function tagCars(cars) {
    for (const t of tags) t.remove();
    tags = driving ? [] : cars.map((c) => {
      const tag = document.createElement('div'), badge = document.createElement('span');
      tag.className = 'name-tag';
      badge.className = 'driver-badge';
      badge.textContent = c.name;
      tag.append(badge);
      tag.style.setProperty('--c', scene.colors[c.paint]);
      scene._tagLayer.append(tag);
      return tag;
    });
  }

  function camera(poses) {
    if (chased) {
      const { pos, forward } = poses[behind];
      const rig = scene.display.chaseRig(pos.x, pos.y, pos.z, forward.x, forward.z, 0);
      const [x, y, z] = rig.eye, [tx, ty, tz] = rig.target;
      return { eye: { x, y, z }, yaw: Math.atan2(tx - x, tz - z),
               pitch: Math.atan2(ty - y, Math.hypot(tx - x, tz - z)), fov: rig.fov };
    }
    return { ...scene._free, fov: FREE_FOV };
  }

  function placeTags() {
    const poses = engine.getSnapshot().cars.slice(0, tags.length).map((c) => c.pose);
    const { eye, yaw, pitch, fov } = camera(poses);
    const w = scene.container.clientWidth, h = scene.container.clientHeight;
    const lens = h / 2 / Math.tan(fov * Math.PI / 360);
    const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
    tags.forEach((tag, i) => {
      const { pos } = poses[i];
      const dx = pos.x - eye.x, dy = pos.y + TAG_UP - eye.y, dz = pos.z - eye.z;
      const flat = dx * sy + dz * cy, depth = flat * cp + dy * sp;
      tag.style.display = depth > 0.1 ? 'block' : 'none';
      const x = w / 2 + (dz * sy - dx * cy) * lens / depth, y = h / 2 - (dy * cp - flat * sp) * lens / depth;
      const scale = Math.max(0.6, Math.min(1, 3 / depth));
      tag.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale}) translate(-50%, -100%)`;
    });
  }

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
    behind = n;
    if (chased) scene.follow(field[n].peerIndex);
  }

  // cars: [{ model, paint, skin }], a model named as its GLB is; `n` is the one
  // the driver and race views sit behind
  async function show(all, view = 'behind', n = 0) {
    const cars = all.slice(0, field.length);
    driving = view === 'race';
    chased = driving || view === 'driver';
    // each drives as the car it shows, a concept car as the first of the roster
    const seats = cars.map((c, i) => ({ ...field[i], stats: window.carStats(Math.max(0, window.CAR_MODELS.indexOf(c.model))) }));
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
    tagCars(cars);
    await scene.rebuild();
    if (chased) scene.disableUserCamera();
    else look(view);
  }

  scene.onFrame = (dt) => {
    if (!engine) return;
    if (!driving) {
      if (scene.sceneBuilt() && (chased || scene._free)) placeTags();
      return;
    }
    engine.update(dt * 1000);
    const { cars } = engine.getSnapshot();
    for (const c of cars) scene.setCarHud(c.id, c);
  };
  window.__garage = { show, look, follow };
}
