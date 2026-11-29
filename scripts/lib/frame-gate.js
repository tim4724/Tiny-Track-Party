// Playwright installs this before navigation. Each pump advances the frame
// clock once and runs the callbacks queued for that tick.
(() => {
  // CSS animations run on the browser's own clock, which under a gate is nothing like the
  // scene's. An offline capture spends ~360 ms of wall time producing each 1/60 s frame, so
  // a one-second CSS fade — the GO banner's, for one — finishes inside about three captured
  // frames and reads as a pop instead of a fade.
  //
  // So put them on the same clock as everything else: pause each animation as it appears,
  // note the step it started on, and drive its currentTime from the gated clock. An
  // animation created inside a pump callback is picked up by the same pump, so it starts at
  // zero rather than a frame late.
  function syncAnimations(clock, startedAt) {
    let running;
    try { running = document.getAnimations(); } catch (_) { return; }
    for (const anim of running) {
      try {
        if (!startedAt.has(anim)) { startedAt.set(anim, clock); anim.pause(); }
        anim.currentTime = clock - startedAt.get(anim);
      } catch (_) { /* an animation can be cancelled between the list and the write */ }
    }
  }

  const queue = [];
  const startedAt = new WeakMap();
  let clock = 0;
  window.requestAnimationFrame = (cb) => queue.push(cb);
  window.__pump = (stepMs) => {
    clock += stepMs || 0;
    // splice first: a callback that re-schedules itself must land in the NEXT pump,
    // not extend this one into an unbounded loop.
    for (const cb of queue.splice(0)) cb(clock);
    syncAnimations(clock, startedAt);
  };
})();
