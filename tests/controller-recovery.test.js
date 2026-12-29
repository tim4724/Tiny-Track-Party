'use strict';

// How a phone keeps, checks and gives up its place in a room (CONTRACT.md §6,
// §7): the real public/controller/Net.js against the modelled relay.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./wire-compat/harness.js');
const { Relay } = require('./wire-compat/relay.js');

test.after(() => H.teardownClients());

const ROOM_STATE = 'lobby';
const key = (room) => 'clientId_' + room;
const stored = (room) => JSON.parse(globalThis.localStorage.getItem(key(room)));

// A display (the kit's own connection) that answers no HELLO by itself.
async function party(t, url = 'https://x.test/{room}') {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const relay = H.setRelay(new Relay());
  const { NativePartyConnection } = await H.displayAdapters();
  globalThis.localStorage.clear();
  const heard = [];
  let room;
  const host = new NativePartyConnection('ws://relay/', { clientId: 'host' });
  host.onOpen = () => host.create(4, url);
  host.onProtocol = (type, msg) => { if (type === 'created') room = msg.room; };
  host.onMessage = (from, data) => heard.push(data);
  host.connect();
  await H.flush();
  t.after(() => host.close());
  return { relay, host, room, heard, hellos: () => heard.filter(m => m.type === 'hello').length };
}

async function phone(room, { hash = '' } = {}) {
  const { ControllerNet } = await H.controllerModules();
  Object.assign(globalThis.location, { pathname: '/' + room, search: '', hash });
  const status = [];
  const resent = [];
  const net = H.trackPhone(new ControllerNet({
    onStatus: (s, info) => status.push(typeof info === 'string' ? `${s}: ${info}` : s),
    onResend: () => resent.push(1),
  }));
  return { net, status, resent, async join(name = 'Ada') { net.connect(name); await H.flush(); return this; } };
}

const seatIn = (host, ...ids) => host.setState({ type: 'lobby_update', roomState: ROOM_STATE,
  players: ids.map(peerIndex => ({ peerIndex })) });
const dials = (relay) => relay.log.filter(e => e.dir === 'c2s' && e.text.includes('"join"')).length;

test('a reload keeps the identity and proves the seat', async (t) => {
  const { host, room, hellos } = await party(t);
  const first = await (await phone(room)).join();
  assert.match(first.net.clientId, /^[0-9a-f-]{32,36}$/);
  assert.equal(first.net.wasSeated, false, 'a relay slot is not a seat');
  seatIn(host, 1);
  await H.flush();
  assert.deepEqual(stored(room), {
    clientId: first.net.clientId, wasSeated: true, index: 1, url: `https://x.test/${room}` });

  first.net.disconnect();
  const again = await (await phone(room)).join();
  assert.equal(again.net.clientId, first.net.clientId);
  assert.equal(again.net.peerIndex, 1);
  assert.equal(again.net.wasSeated, true);
  assert.equal(hellos(), 2);
});

for (const change of ['index', 'url']) {
  test(`a room that answers with another ${change} hears nothing from us`, async (t) => {
    const { room, heard } = await party(t);
    const first = await (await phone(room)).join();
    first.net.disconnect();
    heard.length = 0;
    const record = stored(room);
    globalThis.localStorage.setItem(key(room), JSON.stringify(
      { ...record, ...(change === 'index' ? { index: 3 } : { url: 'https://other.test/' }) }));

    const again = await (await phone(room)).join();
    assert.deepEqual(again.status, ['error: Room not found']);
    assert.deepEqual(heard, []);
    assert.equal(again.net.party, null);
    assert.equal(globalThis.localStorage.getItem(key(room)), null);
    assert.notEqual(again.net.clientId, record.clientId, 'the next room never learns the old secret');
  });
}

test('a closed room ends the record; leaving and being replaced keep it', async (t) => {
  const { host, room } = await party(t);
  const ada = await (await phone(room)).join();
  const id = ada.net.clientId;
  ada.net.disconnect();
  assert.equal(stored(room).clientId, id);

  const one = await (await phone(room)).join();
  const two = await (await phone(room)).join();
  assert.deepEqual(one.status, ['replaced']);
  assert.equal(stored(room).clientId, id);

  host.closeRoom();
  await H.flush();
  assert.deepEqual(two.status, ['room_closed']);
  assert.equal(globalThis.localStorage.getItem(key(room)), null);
});

test('a stale instance is dropped for the room code before anyone hears of it', async (t) => {
  const { relay, room } = await party(t);
  const ada = await phone(room, { hash: '#gone' });
  // The pinned instance does not know the room.
  const real = relay.rooms.get(room);
  relay.rooms.delete(room);
  await ada.join();
  assert.equal(ada.net.instance, null);
  assert.deepEqual(ada.status, ['reconnecting']);
  relay.rooms.set(room, real);
  ada.net.party.reconnectNow();
  await H.flush();
  assert.equal(ada.net.peerIndex, 1);

  // The lookup drops the instance first, and then the pinned socket answers.
  const cy = await phone(room, { hash: '#gone' });
  const refuse = t.mock.method(relay, '_handleJoin', (ws) => {
    cy.net._unpin();
    relay._send(ws, { type: 'error', message: 'Room not found' });
  });
  await cy.join();
  assert.deepEqual(cy.status, ['reconnecting']);
  refuse.mock.restore();
  cy.net.disconnect();

  // Without an instance the relay's word is final.
  relay.rooms.delete(room);
  const bo = await (await phone(room)).join();
  assert.deepEqual(bo.status, ['error: Room not found']);
});

test('an error about one message never ends the session', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { relay, host, room, hellos } = await party(t);
  const ada = await (await phone(room)).join();
  seatIn(host, 1);
  await H.flush();
  const say = (message) => relay._send(ada.net.party.ws, { type: 'error', message });
  const tick = async () => { t.mock.timers.tick(1000); await H.flush(); };

  say('Something new');
  await tick();
  assert.deepEqual([ada.status, ada.resent.length, hellos()], [[], 0, 1]);

  say('Server busy');
  say('Server busy');
  await tick();
  seatIn(host, 1);
  await tick();
  assert.deepEqual([ada.status, ada.resent.length, hellos()], [[], 1, 2], 'one resend for the burst');
  assert.ok(ada.net.party.connected);

  // Our own relay probe was the message it dropped.
  ada.net._relayProbeAt = Date.now();
  say('Server busy');
  assert.equal(ada.net._relayProbeAt, null);
});

test('an unanswered HELLO is repeated until the display answers', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { host, room, hellos } = await party(t);
  await (await phone(room)).join();
  t.mock.timers.tick(1000);
  await H.flush();
  assert.equal(hellos(), 2);
  seatIn(host, 1);
  t.mock.timers.tick(1000);
  await H.flush();
  assert.equal(hellos(), 2);
});

test('a refused join says why and stops', async (t) => {
  const { relay, room } = await party(t);
  t.mock.method(relay, '_handleJoin', (ws) => relay._send(ws, { type: 'error', message: 'Server full' }));
  const ada = await (await phone(room)).join();
  assert.deepEqual(ada.status, ['error: Server full']);
  assert.equal(ada.net.party, null);
  assert.ok(stored(room).clientId, 'the identity survives for the next try');
});

test('nothing dials while the page is away, and coming back dials once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { relay, room } = await party(t);
  const ada = await phone(room);

  // The motion prompt answered after the player left.
  ada.net.suspend();
  await ada.join();
  assert.equal(dials(relay), 0);
  ada.net.resume();
  ada.net.resume();
  await H.flush();
  assert.equal(dials(relay), 1);
  assert.equal(ada.net.peerIndex, 1);

  // Hidden with a working link: it stays. Lost meanwhile: no retry until we return.
  ada.net.hide();
  assert.ok(ada.net.party.connected);
  relay._serverClose(ada.net.party.ws, 1006, '');
  await H.flush();
  t.mock.timers.tick(60000);
  await H.flush();
  assert.equal(dials(relay), 1);
  ada.net.resume();
  await H.flush();
  assert.equal(dials(relay), 2);

  // Hidden mid-join: the join deadline must not dial either.
  ada.net.disconnect();
  t.mock.method(relay, '_handleJoin', () => {});
  const before = dials(relay);
  ada.net.connect('Ada');
  await H.flush();
  ada.net.hide();
  t.mock.timers.tick(60000);
  await H.flush();
  assert.equal(dials(relay), before + 1);

  // Leaving is final.
  ada.net.disconnect();
  ada.net.resume();
  await H.flush();
  assert.equal(dials(relay), before + 1);
});

test('a room lookup answered after the page went away ends nothing', async (t) => {
  const { room } = await party(t);
  const ada = await phone(room);
  const answer = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => answer.promise);
  const lookup = ada.net.checkRoom();
  ada.net.suspend();
  answer.resolve(new Response(null, { status: 404 }));
  await lookup;
  ada.net.resume();
  assert.deepEqual(ada.status, []);
});

test('trying another room keeps the record of the one we left', async (t) => {
  const { room } = await party(t);
  globalThis.localStorage.setItem(key(room), 'from-an-older-version');
  const ada = await (await phone(room)).join();
  assert.equal(ada.net.clientId, 'from-an-older-version');
  ada.net.disconnect();

  const other = await (await phone('ZZZZ')).join();
  assert.deepEqual(other.status, ['error: Room not found']);
  assert.equal(globalThis.localStorage.getItem(key('ZZZZ')), null);

  const back = await (await phone(room)).join();
  assert.equal(back.net.clientId, 'from-an-older-version');
  assert.equal(back.net.peerIndex, 1);
});
