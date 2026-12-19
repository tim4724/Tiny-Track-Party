// The framing is the engine's, including the unusual three-player layout
// and black bars. Store text and tag anchors with the photo, in percentages.
function readOverlay(racing) {
  const stage = window.__scene;
  const snap = window.__engine.getSnapshot().cars;
  const cells = stage.cellBoxes().map((box, i) => {
    const c = stage.cars.get(stage._order[i]);
    // The snapshot is signed for the car. The HUD shows the driver's raw input.
    const steer = !racing ? 0 : -snap.find(car=>car.id===stage._order[i]).steer;
    return { x: box.x / innerWidth * 100, y: box.y / innerHeight * 100,
      w: box.w / innerWidth * 100, h: box.h / innerHeight * 100,
      name: c.name, color: c.colorIndex, car: c.carIndex, item: c.itemEl.title.toLowerCase() || null, steer,
      place: c.placeTextEl.textContent, lap: c.lapTextEl.textContent,
      finished: c.finTimeEl.textContent, reconnect: c.reconnecting };
  });
  const tags = [...document.querySelectorAll('.name-tag')].flatMap(tag => {
    const box = tag.getBoundingClientRect();
    if (!box.width || getComputedStyle(tag).visibility === 'hidden' || Number(tag.style.opacity) < 0.25) return [];
    return [{ name: tag.textContent, opacity: Number(tag.style.opacity), w: box.width / innerWidth * 100,
      x: (box.left + box.width / 2) / innerWidth * 100, y: box.bottom / innerHeight * 100 }];
  });
  return { cells, tags };
}

module.exports = {readOverlay};
