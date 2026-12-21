'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./wire-compat/harness.js');

async function phone() {
  const { ControllerNet } = await H.controllerModules();
  globalThis.location.pathname = '/ABCD';
  globalThis.location.hash = '#offline';
  const reports = [];
  const net = new ControllerNet({ onStatus: (...args) => reports.push(args) });
  return { net, reports };
}

test('a timed-out pin still gets a fresh room-code lookup', async t => {
  const { net, reports } = await phone();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const paths = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    paths.push(url);
    if (paths.length === 1) {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }
    return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve(Response.json({ clients: 1, maxClients: 5 }));
  });
  const lookup = net.checkRoom();
  t.mock.timers.tick(5000);
  await lookup;
  assert.deepEqual(paths.map(url => new URL(url).search), ['?instance=offline', '']);
  assert.equal(net.instance, null);
  assert.deepEqual(reports, []);
});

test('unavailable discovery keeps the pin and leaves the retry budget to the socket', async t => {
  const { net, reports } = await phone();
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await net.checkRoom(true);
  assert.equal(net.instance, 'offline');
  assert.equal(net._roomGone, false);
  assert.deepEqual(reports, []);
});

test('a lookup finishing after the player left cannot close the next connection', async t => {
  const { net, reports } = await phone();
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => pending.promise);
  const lookup = net.checkRoom(true);
  net.disconnect();
  pending.resolve(new Response(null, { status: 404 }));
  await lookup;
  assert.equal(net._roomGone, false);
  assert.deepEqual(reports, []);
});
