const test = require('node:test');
const assert = require('node:assert/strict');

// Run the real sampler without the DOM panel. A timer may resolve long after
// its frame, even after the monitor has given up waiting for it.
test('a late GPU query cannot overwrite a recycled sample', async () => {
  const { PerfHud } = await import('../public/display/render/PerfHud.js');
  const queries = [];
  const gl = {
    QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2,
    isContextLost: () => false,
    createQuery() {
      const q = { ready: queries.length > 0 };
      queries.push(q);
      return q;
    },
    beginQuery() {}, endQuery() {},
    getParameter: () => false,
    getQueryParameter: (q, key) => key === 1 ? q.ready : 2000000,
    deleteQuery(q) { q.deleted = true; }
  };
  const hud = Object.assign(Object.create(PerfHud.prototype), {
    _measuring: true, _visible: false, _gl: gl, _ext: {},
    _hold: [], _spares: [], _pending: []
  });
  const draw = () => { hud.gpuBegin(); hud.gpuEnd(); };
  hud.tick(0, 16);
  draw();
  draw(); // A discarded delta means a draw without a new sample.
  assert.equal(queries.length, 1);
  const late = hud._hold[0];
  const frames = new Set();
  for (let i = 1; i <= 200; i++) {
    hud.tick(i * 16, 16);
    const frame = hud._hold.at(-1);
    assert.equal(frame.gpu, -1);
    frames.add(frame);
    draw();
    assert.equal(frame.gpu, 2);
  }
  assert.ok(frames.size < 200);
  assert.ok(!frames.has(late));
  queries[0].ready = true;
  hud.tick(201 * 16, 16);
  draw();
  assert.ok(queries[0].deleted);
  assert.equal(late.gpu, -1);
  assert.equal(hud._pending.length, 0);
});
