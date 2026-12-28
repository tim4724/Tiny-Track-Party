'use strict';

// ===========================================================================
// WIRE-COMPAT: the C++ host against the unchanged JS phone, over a
// production-shaped relay.
//
// WHY THIS SUITE IS PERMANENT
// docs/native-port/architecture.md: "Fastlane is an enhancement. CONTROL falls
// back to the relay by design (shipping behaviour), so the TVs may launch
// relay-only. Phones stay on the JS controller forever, so a cross-language
// wire-compat suite (C++ host <-> unchanged JS phone <-> real relay) is
// permanent." The phone is a browser on all three TV platforms, forever, so this
// is the one boundary in the system where two DIFFERENT LANGUAGES must agree on
// bytes at runtime. Everything else is either C++ talking to C++ (the corpora)
// or JS talking to JS (what the E2E stub relay used to be).
//
// WHAT IS REAL HERE
//   * C++  — public/display/engine/native/ttp_runtime.wasm, the CHECKED-IN
//            artifact the browser loads, reached through the display's own
//            adapters (NativePartyConnection / NativePartyFastlane /
//            NativeRaceSession / NativeRoomFlow), not through a
//            re-implementation of them.
//   * JS   — partyplug/PartyConnection.js, partyplug/PartyFastlane.js,
//            public/display/Net.js, public/shared/names.js,
//            public/controller/Net.js and public/controller/InputGate.js,
//            unmodified. The phone in this suite is the phone that ships, and
//            the snapshot on the wire is the one DisplayNet._publishLobby
//            actually authors — never a literal typed into a test, which
//            constrains the transport and nothing that rides in it.
//
// WHAT IS FABRICATED, AND WHY THAT IS ALLOWED
//   Only TRANSPORT: a WebSocket, a DataChannel pair, a clock, and four DOM
//   leaves (location/localStorage/window/WebSocket). The relay is a dumb pipe;
//   what it is not allowed to be is a PERMISSIVE pipe, which is the whole
//   problem with testing against tests/e2e/relay-server.js. So the relay here is
//   tests/wire-compat/relay.js — a model of the contract Party-Sockets
//   publishes, with every divergence from the stub listed in its header.
//
// GREEN HERE IS NOT "PROD-FAITHFUL". Read tests/wire-compat/relay.js's header
// for the list of things the model still is not (no backpressure, no
// fragmentation, synchronous delivery, no shard routing). What it DOES cover is
// every behavioural divergence the wire map found between prod and the E2E stub,
// each one turned into a test below with a comment naming what it breaks at a
// real party.
//
// Companion file: tests/wire-fastlane.test.js (the DataChannel reliability
// layer, where the two languages run different implementations of the same
// protocol).
// ===========================================================================

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const H = require('./wire-compat/harness.js');
const { Relay, CLOSE_REPLACED, CLOSE_ROOM_CLOSED, MAX_STATE_BYTES } = require('./wire-compat/relay.js');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// 1. Outbound: C++ encodes -> the relay (the real consumer of these bytes)
//    accepts them and means what the encoder intended.
// ---------------------------------------------------------------------------

// Bring up a display (C++ framing) on a fresh relay. Returns everything a test
// needs to assert on both the decoded and the raw side.
async function bringUpDisplay(relayOpts = {}, opts = {}) {
  const relay = H.setRelay(new Relay(relayOpts));
  const { NativePartyConnection } = await H.displayAdapters();
  const seen = { protocol: [], message: [], state: [], close: [] };
  const host = new NativePartyConnection('ws://relay/', { clientId: opts.clientId || 'host-1' });
  host.onOpen = () => host.create(opts.maxClients ?? 4, opts.url ?? null);
  host.onProtocol = (type, msg) => seen.protocol.push({ type, msg });
  host.onMessage = (from, data) => seen.message.push({ from, data });
  host.onState = (data) => seen.state.push(data);
  host.onClose = (attempt, max, meta) => seen.close.push({ attempt, max, meta });
  host.connect();
  await H.flush();
  const created = seen.protocol.find((p) => p.type === 'created');
  return { relay, host, seen, room: created && created.msg.room, created };
}

// Bring up a REAL phone (public/controller/Net.js) against the same relay.
async function bringUpPhone(relay, room, { name = 'Ada', claim = null, clientKey = 'phone-1', joinLook, isDriving } = {}) {
  const { ControllerNet } = await H.controllerModules();
  globalThis.location.pathname = '/' + room;
  globalThis.location.search = claim == null ? '' : '?claim=' + claim;
  globalThis.location.hash = '';
  // Each phone gets its own clientId slot in the shared localStorage shim.
  globalThis.localStorage.setItem('clientId_' + room, clientKey);
  const seen = { joined: [], status: [], message: [], rtt: [] };
  const net = new ControllerNet({
    joinLook,
    isDriving,
    onJoined: (idx) => seen.joined.push(idx),
    onStatus: (s, info) => seen.status.push({ s, info }),
    onMessage: (d) => seen.message.push(d),
    onRtt: (ms, viaFastlane) => seen.rtt.push({ ms, viaFastlane }),
  });
  // ControllerNet builds its own URL from window.RELAY_URL; the fake socket
  // ignores the URL and dials the active relay, so any value is fine.
  H.trackPhone(net);
  net.connect(name);
  await H.flush();
  return { net, seen };
}

// The WHOLE display edge — public/display/Net.js over the native RoomFlow,
// connection and fastlane — on a fresh relay. This is the object that AUTHORS the
// retained room snapshot, so anything asserted downstream of it is asserted about
// the shipping producer rather than about a literal.
async function bringUpRealDisplay(relayOpts = {}, opts = {}) {
  const relay = H.setRelay(new Relay(relayOpts));
  const { DisplayNet, NativeRoomFlow, NativePartyConnection, NativePartyFastlane } = await H.displayModules();
  // The room blob survives in sessionStorage exactly as it does in a browser tab,
  // and a display holding one JOINS instead of creating. Each test wants a cold
  // boot, so clear it (crash recovery is not what these tests are about).
  globalThis.sessionStorage.clear();
  const seen = { roomReady: [], roster: [], controller: [] };
  const net = H.trackDisplay(new DisplayNet({
    RoomFlowImpl: NativeRoomFlow,
    PartyConnectionImpl: NativePartyConnection,
    FastlaneImpl: NativePartyFastlane,
    // Chooser content, as display/main.js supplies it. Small on purpose here; the
    // 16 KiB cap gets its own fixture below.
    carChooser: [{ id: 'vehicle-gt', name: 'Dash' }, { id: 'vehicle-lemans', name: 'Bolt' }],
    colorPalette: ['#e6492d', '#f2b134', '#2bb673', '#2d9cdb'],
    trackChooser: [{ id: 'tidepool', name: 'Tidepool', cup: 'beach' }],
    progressChooser: { cups: [{ id: 'beach', stars: 2, locked: false }], stars: { earned: 2, total: 15 } },
    defaultTrackId: 'tidepool',
    onRoomReady: (r) => seen.roomReady.push(r),
    onRosterChange: (r, host) => seen.roster.push({ r, host }),
    onControllerMessage: (i, d) => seen.controller.push({ i, d }),
    ...opts,
  }));
  await net.start();
  await H.flush();
  return { relay, net, seen, room: net.roomCode };
}

// The last retained snapshot a phone actually received, decoded by the real
// ControllerNet exactly as controller/main.js's syncRoom would see it.
const lastLobby = (phone) => phone.seen.message.filter((m) => m && m.type === 'lobby_update').at(-1);

// ControllerNet holds a 1 Hz ping interval and DisplayNet a 1 Hz liveness tick;
// without this the runner never exits.
test.after(() => H.teardownClients());

test('wire: every C++ outbound encoder produces bytes the relay accepts', async () => {
  const abi = await H.loadAbi();
  const f = abi.framing;

  // --- create ---------------------------------------------------------------
  // The url branch has NEVER been on a live wire: E2E runs over http, so
  // DisplayNet._controllerUrlTemplate() returns undefined and the key is omitted.
  // Prod validates the template and rejects the WHOLE create on a bad one. The
  // template carries the `pbp=web` display declaration prod now registers, so the
  // relay's substitution is exercised on the string it will actually be handed —
  // placeholders on either side of a query arg.
  assert.equal(f.create('cid-1', 4, null), '{"clientId":"cid-1","maxClients":4,"type":"create"}');
  assert.equal(
    f.create('cid-1', 4, 'https://tinytrack.example/{room}?pbp=web#{instance}'),
    '{"clientId":"cid-1","maxClients":4,"type":"create","url":"https://tinytrack.example/{room}?pbp=web#{instance}"}');

  const { relay, host, seen } = await bringUpDisplay(
    { instanceId: 'm-1', region: 'ams' },
    { url: 'https://tinytrack.example/{room}?pbp=web#{instance}' });
  const created = seen.protocol.find((p) => p.type === 'created');
  assert.ok(created, 'the url-carrying create was ACCEPTED by prod validation');
  assert.equal(created.msg.instance, 'm-1');
  assert.equal(created.msg.region, 'ams');
  assert.equal(created.msg.url, `https://tinytrack.example/${created.msg.room}?pbp=web#m-1`);

  // And the reject branch, which no live test has ever taken: a plain-http
  // template (a dev origin) kills the create outright. The display's error
  // handler then calls failAttempt() rather than retrying forever.
  {
    const r2 = H.setRelay(new Relay());
    const { NativePartyConnection } = await H.displayAdapters();
    const errs = [];
    const c = new NativePartyConnection('ws://relay/', { clientId: 'h2' });
    c.onOpen = () => c.create(4, 'http://dev.local/{room}');
    c.onProtocol = (t, m) => { if (t === 'error') errs.push(m.message); };
    c.connect();
    await H.flush();
    assert.deepEqual(errs, ['url must be an https URL']);
    assert.equal(r2.rooms.size, 0, 'no room exists after a rejected create');
  }

  // --- join -----------------------------------------------------------------
  assert.equal(f.join('cid-1', 'ABCD'), '{"clientId":"cid-1","room":"ABCD","type":"join"}');

  // --- send (targeted) ------------------------------------------------------
  // encode_send_to ALWAYS emits `to`. The kit omits it when undefined. That
  // difference is the subject of its own test below.
  assert.equal(f.sendTo('1', '{"type":"ping"}'), '{"data":{"type":"ping"},"to":1,"type":"send"}');

  // --- send (broadcast) -----------------------------------------------------
  // No `to` KEY AT ALL — the only way a native host can broadcast is to call a
  // different export.
  assert.equal(f.broadcast('{"type":"countdown","n":3}'),
    '{"data":{"n":3,"type":"countdown"},"type":"send"}');
  assert.ok(!('to' in JSON.parse(f.broadcast('null'))), 'broadcast carries no `to` key');

  // --- set_state / close_room ----------------------------------------------
  assert.equal(f.setState('{"type":"lobby_update"}'), '{"data":{"type":"lobby_update"},"type":"set_state"}');
  assert.equal(f.closeRoom(), '{"type":"close_room"}');

  // Now put each through the relay and check the MEANING, not just the shape.
  host.sendTo(0, { type: '_heartbeat' });          // the display's own-slot echo
  assert.equal(seen.message.at(-1).from, 0, 'the relay allows `to` == self');
  assert.equal(seen.message.at(-1).data.type, '_heartbeat');

  host.setState({ type: 'lobby_update', players: [] });
  assert.equal(relay.rooms.get(created.msg.room).state.type, 'lobby_update');

  host.closeRoom();
  assert.equal(seen.close.at(-1).meta.roomClosed, true, 'the sender\'s own 4001 IS the ack');
  assert.equal(relay.rooms.size, 0);
});

// ---------------------------------------------------------------------------
// 2. Inbound: one frame, two decoders. The kit's JSON.parse+route and C++'s
//    ttp_framing_classify must land on the same route with the same payload.
// ---------------------------------------------------------------------------

// Drive the KIT's real onmessage handler with an arbitrary frame text and record
// which callback it routed to.
function routeThroughKit(text) {
  const { PartyConnection } = H.kit();
  const relay = H.setRelay(new Relay());
  const c = new PartyConnection('ws://relay/', { clientId: 'x' });
  const out = { route: 'none' };
  c.onMessage = (from, data) => { out.route = 'message'; out.from = from; out.data = data; };
  c.onState = (data) => { out.route = 'state'; out.data = data; };
  c.onProtocol = (type, msg) => { out.route = 'protocol'; out.type = type; out.msg = msg; };
  c.connect();
  // The socket has not opened yet (open is a microtask), but onmessage is wired
  // at connect() time — deliver straight into the real handler.
  c.ws.onmessage({ data: text });
  relay.rooms.clear();
  return out;
}

test('wire: the kit and C++ classify every prod relay frame identically', async () => {
  const abi = await H.loadAbi();

  const FRAMES = [
    // Every frame Party-Sockets can send, in its PROD shape (the E2E stub's
    // `created`/`joined` are strict subsets of these).
    '{"type":"created","room":"ABCD","index":0,"instance":"m-1","region":"ams","url":"https://x/ABCD"}',
    '{"type":"created","room":"ABCD","index":0,"instance":"","region":"","url":null}',
    '{"type":"joined","room":"ABCD","index":7,"peers":[0,1,2,3,4,5,6],"url":"https://x/ABCD"}',
    '{"type":"peer_joined","index":3}',
    '{"type":"peer_left","index":3}',
    '{"type":"message","from":2,"data":{"type":"hello","name":"Ada","rejoinToken":null}}',
    '{"type":"message","from":0,"data":{"type":"pong","t":1234567890123}}',
    '{"type":"state","data":{"type":"lobby_update","players":[],"standings":null}}',
    '{"type":"state","data":null}',
    '{"type":"error","message":"Target peer not found"}',
    '{"type":"error","message":"Room is full"}',
    '{"type":"error","message":"Unknown message type"}',
    '{"type":"error","message":"Invalid JSON"}',
    '{"type":"error","message":"State too large"}',
    // The RTC signalling envelope. No C++ twin, no corpus line, and the largest
    // free-text payload on the wire — SDP is multi-line with \r\n.
    JSON.stringify({ type: 'message', from: 1, data: { __rtc: 'offer', sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\na=ice-ufrag:AbC/9+x\r\n' } } }),
    JSON.stringify({ type: 'message', from: 1, data: { __rtc: 'ice', candidate: { candidate: 'candidate:1 1 UDP 2122252543 192.168.1.9 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 } } }),
  ];

  for (const text of FRAMES) {
    const kitOut = routeThroughKit(text);
    const cpp = JSON.parse(abi.framing.classify(text));
    assert.equal(cpp.route, kitOut.route, `route for ${text.slice(0, 60)}`);
    if (cpp.route === 'message') {
      assert.equal(cpp.from, kitOut.from, `from for ${text.slice(0, 60)}`);
      assert.ok(H.same(cpp.data, kitOut.data), `data for ${text.slice(0, 60)}`);
    } else if (cpp.route === 'state') {
      assert.ok(H.same(cpp.data ?? null, kitOut.data ?? null), `state data for ${text.slice(0, 60)}`);
    } else if (cpp.route === 'protocol') {
      assert.equal(cpp.type ?? undefined, kitOut.type, `protocol type for ${text.slice(0, 60)}`);
      assert.ok(H.same(cpp.msg, kitOut.msg), `protocol msg for ${text.slice(0, 60)}`);
    }
  }

  // SDP survives byte for byte through json::parse + canonical_stringify. If it
  // did not, the DataChannel would silently fail to negotiate and CONTROL would
  // fall back to the relay — with every test still green, which is exactly why
  // "fastlane is an enhancement" has never been verified as an enhancement.
  const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=ice-ufrag:AbC/9+x\r\na=fingerprint:sha-256 AB:CD\r\n';
  const cls = JSON.parse(abi.framing.classify(
    JSON.stringify({ type: 'message', from: 1, data: { __rtc: 'offer', sdp: { type: 'offer', sdp } } })));
  assert.equal(cls.data.sdp.sdp, sdp, 'SDP CRLFs survive the C++ round trip verbatim');

  // ...and the kit's fastlane really does recognise the envelope C++ handed back
  // (handleSignal tests `RTC_KEY in data`, so a re-serialization that renamed or
  // dropped __rtc would make every handshake silently no-op).
  const { PartyFastlane } = H.kit();
  const fl = new PartyFastlane({ selfIndex: 0 });
  fl._handleRtcSignal = () => { fl._sawSignal = true; };
  assert.equal(fl.handleSignal(1, cls.data), true, 'the C++-decoded envelope is still an RTC signal');
});

test('wire: non-object and malformed frames are dropped by both sides', async () => {
  const abi = await H.loadAbi();
  // A frame that PARSES but is not an object is not a relay frame. Both drop it.
  for (const text of ['null', '7', '"x"', '[1,2]', 'true', 'not json at all', '']) {
    assert.equal(routeThroughKit(text).route, 'none', `kit drops ${JSON.stringify(text)}`);
    assert.equal(JSON.parse(abi.framing.classify(text)).route, 'none', `C++ drops ${JSON.stringify(text)}`);
  }
});

test('wire: hostile frames are dropped unread, and the display keeps routing', async () => {
  // Anyone holding the room code can put text on the relay, before any seat
  // check, and two shapes used to take the display down. Deep nesting: the
  // parser recursed once per bracket, and a 9 KB frame hung a Chromium tab for
  // good. Sheer length: cwrap copies a string argument onto the 1 MB wasm
  // stack, so a frame past that overflowed it before C++ ever saw it, and
  // every later call into the module failed. The abi ctest gates both limits in
  // C++; this is the shipped wasm behind the real adapter.
  const abi = await H.loadAbi();
  const route = (t) => JSON.parse(abi.framing.classify(t)).route;
  const deep = '{"type":"message","from":1,"data":' + '['.repeat(4500) + ']'.repeat(4500) + '}';
  assert.equal(route(deep), 'none', 'a frame nested past the parser\'s limit is dropped');

  // Headroom, not a bound on what the display acts on (that is a few KB): the
  // largest frame the relay sends a display at all is the replay of its own
  // snapshot, which the relay caps, and one at that cap must still classify.
  const state = '{"type":"state","data":"' + 'x'.repeat(MAX_STATE_BYTES - 2) + '"}';
  assert.equal(route(state), 'state', 'a snapshot at the relay\'s own cap still classifies');

  H.setRelay(new Relay());
  const { NativePartyConnection } = await H.displayAdapters();
  const c = new NativePartyConnection('ws://relay/', { clientId: 'hostile-1' });
  const seen = [];
  c.onMessage = (from, data) => seen.push(data.type);
  c.onProtocol = (t) => seen.push(t);
  c.connect();
  await H.flush();
  const huge = '{"type":"message","from":1,"data":{"type":"hello","name":"' + 'x'.repeat(2 << 20) + '"}}';
  for (const text of [huge, deep, '{"type":"peer_joined","index":3}']) c.ws.onmessage({ data: text });
  assert.deepEqual(seen, ['peer_joined'], 'both hostile frames dropped, the next frame routed');
  c.close();
});

// ---------------------------------------------------------------------------
// 3. The full loop: C++ host <-> prod-shaped relay <-> the real JS phone.
// ---------------------------------------------------------------------------

test('wire: action counters restart on a fresh controller, survive rename and resume', async () => {
  const { relay, room, seen } = await bringUpDisplay();
  const { net } = await bringUpPhone(relay, room);
  net.sendControl({ s: 0, b: 0, u: 1, d: 0 });
  net.rename('Eve');
  await H.flush();
  net.suspend();
  await H.flush();
  net.resume();
  await H.flush();
  net.disconnect();
  await H.flush();
  net.connect('Eve');
  await H.flush();
  const greetings = seen.message.filter(({ data }) => data.type === 'hello');
  assert.deepEqual(greetings.map(({ data }) => data.resetActions), [true, false, false, true]);
});

test('wire: a fresh controller repeats its counter reset if the display was away', async () => {
  const { relay, room, host, seen } = await bringUpDisplay();
  const phone = await bringUpPhone(relay, room);
  const seat = phone.net.peerIndex;
  await bringUpPhone(relay, room, { clientKey: 'phone-2' }); // keep the room alive
  host.close();
  phone.net.disconnect();
  await H.flush();
  const fresh = await bringUpPhone(relay, room);
  assert.equal(fresh.net.peerIndex, seat);
  assert.ok(fresh.seen.status.some(({ s }) => s === 'display_gone'));
  assert.equal(fresh.net.fastlane.peers.has(0), false, 'no offer to a vacant display slot');
  seen.message.length = 0;
  host.onOpen = () => host.join(room);
  host.connect();
  await H.flush();
  const hello = seen.message.find(({ from, data }) => from === seat && data.type === 'hello');
  assert.equal(hello?.data.resetActions, true, 'the greeting that reached the display resets the car');
  const offers = seen.message.filter(({ from, data }) => from === seat && data.__rtc === 'offer');
  assert.equal(offers.length, 1, 'a new offer reaches the returning display');
  host.close();
});

test('wire: a real phone joins a C++-hosted room and HELLO/PING cross both parsers', async () => {
  const { relay, host, seen, room } = await bringUpDisplay();
  const { net, seen: pseen } = await bringUpPhone(relay, room, { name: 'Ada' });

  assert.deepEqual(pseen.joined, [1], 'the phone got slot 1 from prod join semantics');

  // The phone's HELLO — the only free-text field on the wire — reached the
  // display through C++'s parser.
  const hello = seen.message.find((m) => m.data && m.data.type === 'hello');
  assert.ok(hello, 'HELLO arrived');
  assert.equal(hello.from, 1);
  assert.equal(hello.data.name, 'Ada');
  // rejoinToken is LITERALLY null on a normal join — the key is present, and the
  // controller only ever fills it with an integer. A token that is not a number
  // claims nothing (session.h), so this null and an absent key are one answer.
  assert.equal(hello.data.rejoinToken, null);
  assert.ok('rejoinToken' in hello.data, 'the key is PRESENT, not absent');

  // PING/PONG across the boundary. The phone pings at 1 Hz; the display answers
  // by echoing `t`. An absent `t` is silently ignored by the phone (typeof
  // check), so a `t` lost to a serialization difference reads as "no signal".
  net.send('ping', { t: 1234567890123 });
  const ping = seen.message.find((m) => m.data && m.data.type === 'ping');
  assert.equal(ping.data.t, 1234567890123, 'a 13-digit epoch survives shortest-form serialization');
  host.sendTo(1, { type: 'pong', t: ping.data.t });
  const pong = pseen.message.find((m) => m && m.type === 'pong');
  assert.equal(pong, undefined, 'PONG is consumed by ControllerNet, not surfaced as a game message');

  net.disconnect();
  host.close();
});

test('wire: the LOBBY_UPDATE the display AUTHORS survives the round trip, field by field', async () => {
  // LOBBY_UPDATE is the biggest object on the wire and the phone's ONLY source of
  // truth: identity, roster, phase, chooser content, results. It is authored by
  // DisplayNet._publishLobby over a roster the C++ RoomFlow serialises
  // (ttp_room_list_json), re-serialised by C++ again inside encode_set_state, and
  // read back by controller/main.js's syncRoom BY NAME.
  //
  // So this test writes NO snapshot. It drives the real producer and asserts the
  // NAMES, TYPES and ORDER the phone depends on — the four things a deep-equal
  // against a literal cannot see, because a literal only ever constrains the
  // transport it was handed to.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: every one of these is silent. A renamed
  // `players` empties every phone's lobby; a peerIndex that arrives as "1"
  // instead of 1 fails syncRoom's `p.peerIndex === net.peerIndex` and the player
  // never finds their own seat (no livery, no car, no drive screen); a reversed
  // roster shuffles the seat order under everyone; a dropped `ready` freezes the
  // host's Start button.
  const { MSG, ROOM_STATE } = H.kit().protocol;
  // The shuffle bag lives behind the room handle and the walk draws from it
  // itself; what a shell supplies is `hasBag`, and a bagless display refuses
  // random outright. The run-length assertions below need one, so wire it.
  const { relay, net, room } = await bringUpRealDisplay({}, { hasBag: true });
  const ada = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'lu-a' });
  const bo = await bringUpPhone(relay, room, { name: 'Bo', clientKey: 'lu-b' });

  const snap = lastLobby(ada);
  assert.ok(snap, 'the phone received the display\'s retained snapshot');

  // 1. THE TOP-LEVEL SCHEMA. Every key syncRoom reads, and nothing it does not.
  assert.deepEqual(Object.keys(snap).sort(), [
    'chooserRev', 'cupId', 'hostPeerIndex', 'mode', 'paused', 'players',
    'progress', 'randomRaces', 'roomState', 'rtcGrace', 'soundOn', 'standings', 'trackId', 'type',
  ], 'the snapshot schema is the contract; renaming or dropping a key is silent');
  assert.equal(snap.type, MSG.LOBBY_UPDATE, 'routed by the shared type tag');
  assert.equal(snap.rtcGrace, true);
  assert.equal(typeof snap.soundOn, 'boolean',
    'soundOn is a BOOLEAN — the host phone\'s Sound switch renders it directly');
  // The progression chooser crosses OPAQUELY (like tracks): the phone draws
  // stars/locks straight off it, so its shape is part of the wire contract.
  assert.deepEqual(snap.progress,
    { cups: [{ id: 'beach', stars: 2, locked: false }], stars: { earned: 2, total: 15 } },
    'the couch progression rides the lobby snapshot verbatim');

  // 2. THE ROSTER, whose every field crosses from C++ (RoomFlow) through JS
  //    (DisplayNet.roster) and back through C++ (encode_set_state).
  assert.deepEqual(snap.players.map((p) => p.peerIndex), [1, 2],
    'seats ride in JOIN order (RoomFlow sorts by joinedAt), oldest first');
  for (const p of snap.players) {
    assert.deepEqual(Object.keys(p).sort(),
      ['carIndex', 'colorIndex', 'connected', 'inRace', 'name', 'peerIndex', 'ready', 'skinIndex'],
      `a roster row carries exactly the fields the phone reads: ${JSON.stringify(p)}`);
    assert.equal(typeof p.peerIndex, 'number', 'peerIndex is a NUMBER — syncRoom matches it with ===');
    assert.equal(typeof p.name, 'string');
    assert.equal(typeof p.colorIndex, 'number');
    assert.equal(typeof p.carIndex, 'number');
    assert.equal(typeof p.connected, 'boolean', 'connected is a BOOLEAN, not 0/1');
    assert.equal(typeof p.ready, 'boolean');
    assert.equal(typeof p.inRace, 'boolean');
  }
  // The identity lookup itself, done exactly as the phone does it.
  assert.ok(snap.players.some((p) => p.peerIndex === ada.net.peerIndex),
    'Ada finds her own seat by strict equality');
  assert.equal(snap.players.find((p) => p.peerIndex === ada.net.peerIndex).name, 'Ada',
    'the HELLO name reached the roster and came back');
  assert.equal(snap.players.find((p) => p.peerIndex === bo.net.peerIndex).name, 'Bo');
  assert.equal(snap.hostPeerIndex, 1, 'the first seat is the host, and the phone reads it by name');

  // 3. THE ROSTER IS LIVE, not a constant that happens to look right. Bo readies
  //    up over the real wire; the display validates, stores and republishes.
  bo.net.send(MSG.SET_READY, { ready: true });
  await H.flush();
  const afterReady = lastLobby(ada);
  assert.equal(afterReady.players.find((p) => p.peerIndex === 2).ready, true,
    'Bo\'s ready flag reached EVERY phone, not just Bo');
  assert.equal(afterReady.players.find((p) => p.peerIndex === 1).ready, false);
  const ofAda = () => lastLobby(ada).players.find((p) => p.peerIndex === 1);
  ada.net.send(MSG.SET_CAR, { carIndex: 1, skinIndex: 3 });
  await H.flush();
  assert.deepEqual([ofAda().carIndex, ofAda().skinIndex], [1, 3], 'a car pick and its skin are echoed back through the same fields');
  ada.net.send(MSG.SET_CAR, { carIndex: 1 });
  await H.flush();
  assert.equal(ofAda().skinIndex, 0, 'a car sent without a skin wears its own livery');

  // Paint: a colour somebody wears is refused.
  const bosColor = lastLobby(ada).players.find((p) => p.peerIndex === 2).colorIndex;
  ada.net.send(MSG.SET_PAINT, { colorIndex: 5 });
  await H.flush();
  assert.equal(ofAda().colorIndex, 5, 'a colour is echoed back like the car');
  ada.net.send(MSG.SET_PAINT, { colorIndex: bosColor });
  await H.flush();
  assert.equal(ofAda().colorIndex, 5, 'Bo\'s colour is Bo\'s');

  // 3b. THE RANDOM RUN LENGTH, which is the newest field on this message and the
  //     only one whose meaning turns on a NUMBER rather than a string or a flag.
  //     0 is endless and any other value is a race count, so a length that
  //     crossed as "4", or that C++ dropped because lobby_snapshot never learned
  //     the key, would silently turn a 4-race card into an endless run nobody
  //     can leave. The clamp is the select-mode walk's (ttp_net.cc, off the
  //     manifest's RANDOM_RACES); this is the only place a real phone's message
  //     meets it over a real wire.
  //     Driven the way a real party does it: the HOST's phone sends SELECT_MODE
  //     over the wire, the display validates and clamps, C++ re-emits.
  ada.net.send(MSG.SELECT_MODE, { mode: 'random', randomRaces: 4 });
  await H.flush();
  const randomPick = lastLobby(ada);
  assert.equal(randomPick.mode, 'random', 'the mode reached every phone');
  assert.equal(randomPick.randomRaces, 4, 'the run length survived the C++ emitter');
  assert.equal(typeof randomPick.randomRaces, 'number',
    'randomRaces is a NUMBER — the phone tests it against 0 to mean endless');
  ada.net.send(MSG.SELECT_MODE, { mode: 'random', randomRaces: 0 });
  await H.flush();
  assert.equal(lastLobby(ada).randomRaces, 0,
    'ZERO survives too: it is endless, not absent, and a falsy-drop would read as a default card');
  //     And the clamp is the display's, not the phone's to bypass: a forged
  //     length comes back as the default rather than as itself.
  ada.net.send(MSG.SELECT_MODE, { mode: 'random', randomRaces: 999 });
  await H.flush();
  assert.equal(lastLobby(ada).randomRaces, 4,
    'an out-of-range length is clamped to the default before it is ever published');

  // 4. THE PHASE STRING. RoomFlow names its own states in C++ (room_flow.cc's
  //    stateName), the phone compares them against protocol.js's ROOM_STATE
  //    table, and NOTHING on the wire path checks that the two tables agree — a
  //    renamed state would just make every phone miss the race screen.
  const phases = [ROOM_STATE.COUNTDOWN, ROOM_STATE.PLAYING, ROOM_STATE.RESULTS, ROOM_STATE.LOBBY];
  for (const phase of phases) {
    assert.equal(net.flow.transitionTo(phase), true, `the machine accepts ${phase}`);
    await H.flush();
    const now = lastLobby(ada);
    assert.equal(now.roomState, phase,
      'the phase C++ publishes is the exact string protocol.js told the phone to expect');
    // 4b. THE CHOOSER PAYLOAD rides NO snapshot: it went to each phone once as
    //     the CHOOSER (its own test below), and every phase names the revision
    //     the phone has to hold to read it — the one it does hold.
    for (const k of ['cars', 'colors', 'tracks']) {
      assert.ok(!(k in now), `${k} must not ride the ${phase} snapshot — it is the CHOOSER's`);
    }
    assert.equal(typeof now.chooserRev, 'number', 'the chooser revision is a NUMBER');
    assert.equal(now.chooserRev, ada.net.chooserRev,
      `the ${phase} snapshot names the chooser the phone holds`);
  }
  assert.equal(net.roomState, ROOM_STATE.LOBBY);

  // 5. A LATE JOINER gets the same object by RELAY REPLAY rather than by push,
  //    which is the only way a reconnecting phone recovers anything.
  const cy = await bringUpPhone(relay, room, { name: 'Cy', clientKey: 'lu-c' });
  const replayed = cy.seen.message.filter((m) => m && m.type === 'lobby_update')[0];
  assert.ok(replayed, 'the retained snapshot was replayed right after `joined`');
  assert.deepEqual(Object.keys(replayed).sort(), Object.keys(snap).sort(),
    'the replay is the same schema as the push');

  ada.net.disconnect();
  bo.net.disconnect();
  cy.net.disconnect();
});

// Every snapshot ControllerNet handed the page names the chooser the phone held
// at that moment: the hold in _onSnapshot, seen from main.js's side.
function assertSnapshotsFollowTheirChooser(phone, who) {
  let held = null;
  for (const m of phone.seen.message) {
    if (m.type === 'chooser') held = m.rev;
    else if (m.type === 'lobby_update') {
      assert.equal(m.chooserRev, held, `${who} was handed a snapshot before the chooser it names`);
    }
  }
}
const choosersOf = (phone) => phone.seen.message.filter((m) => m && m.type === 'chooser');

test('wire: the CHOOSER goes once per phone, ahead of every snapshot that needs it', async () => {
  // The picker content (~6 KB in the shipping catalogue) used to ride every
  // snapshot to every phone. It is static while the display runs, so the HELLO
  // walk sends it once and the snapshot carries only its revision; a phone holds
  // back any snapshot naming a revision it does not have.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a phone that routes a snapshot before its
  // CHOOSER draws an empty car picker (a late joiner mid-race has nothing else
  // to pick from), and one that never asks again after the display's catalogue
  // moves keeps a picker for tracks the display no longer has.
  const { MSG, ROOM_STATE } = H.kit().protocol;
  const { relay, net, room } = await bringUpRealDisplay();
  const ada = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'ch-a' });

  const [first] = choosersOf(ada);
  assert.ok(first, 'the HELLO was answered with a CHOOSER');
  assert.deepEqual(Object.keys(first).sort(), ['cars', 'colors', 'rev', 'skins', 'tracks', 'type']);
  assert.deepEqual(first.cars, net.carChooser, 'cars cross verbatim');
  assert.deepEqual(first.colors, net.colorPalette, 'the livery palette crosses verbatim');
  assert.deepEqual(first.skins, net.skinNames, 'the skins cross verbatim');
  assert.deepEqual(first.tracks, net.trackChooser, 'the track chooser crosses verbatim');
  assert.equal(ada.net.chooserRev, first.rev, 'the phone holds the revision it was sent');
  assert.equal(lastLobby(ada).chooserRev, first.rev, 'and the snapshot names that same revision');

  // Nothing re-sends it to a phone that holds it: not a rename (a HELLO), not a
  // lobby push, not a dropped link that comes back (another HELLO).
  ada.net.rename('Ada Two');
  await H.flush();
  ada.net.send(MSG.SET_CAR, { carIndex: 1 });
  await H.flush();
  ada.net.suspend();
  ada.net.resume();
  await H.flush();
  assert.equal(lastLobby(ada).players.find((p) => p.peerIndex === ada.net.peerIndex).name, 'Ada Two');
  assert.equal(choosersOf(ada).length, 1, 'one CHOOSER for the whole session so far');
  ada.net.send(MSG.SET_CAR, { carIndex: 1 });   // the dropped link gave the seat, and the pick, back
  await H.flush();

  // A LATE JOINER mid-race: the replayed snapshot arrives before the CHOOSER, so
  // it is held, and the first snapshot the page sees comes with cars to pick.
  assert.equal(net.flow.transitionTo(ROOM_STATE.COUNTDOWN), true);
  assert.equal(net.flow.transitionTo(ROOM_STATE.PLAYING), true);
  await H.flush();
  const cy = await bringUpPhone(relay, room, { name: 'Cy', clientKey: 'ch-c' });
  assert.equal(choosersOf(cy).length, 1);
  assert.ok(choosersOf(cy)[0].cars.length, 'the late joiner has cars to pick from');
  assert.equal(lastLobby(cy).roomState, ROOM_STATE.PLAYING);
  assert.deepEqual(lastLobby(cy).players.map((p) => [p.colorIndex, p.carIndex]), [[0, 1], [1, 2]],
    'Ada drives the car that goes with Cy\'s colour, so Cy starts in the next one');

  // The display's catalogue moves mid-room: the next snapshot names a new
  // revision, each phone asks once, and nothing reaches the page in between.
  const tracks = [{ id: 'lagoon', name: 'Lagoon', cup: 'beach' }];
  net.setChooser({ tracks });
  await H.flush();
  for (const [phone, who] of [[ada, 'Ada'], [cy, 'Cy']]) {
    assert.equal(choosersOf(phone).length, 2, `${who} asked for the new chooser once`);
    assert.deepEqual(choosersOf(phone).at(-1).tracks, tracks);
    assert.equal(lastLobby(phone).chooserRev, choosersOf(phone).at(-1).rev);
    assertSnapshotsFollowTheirChooser(phone, who);
  }

  ada.net.disconnect();
  cy.net.disconnect();
});

test('wire: a current phone reads an older display that puts the chooser on every snapshot', async () => {
  // VERSION SKEW. The TV apps embed their engine and ship through the stores;
  // phones load this controller from the site, so a phone is routinely NEWER
  // than the display it joins. An older display sends no CHOOSER and no
  // chooserRev — the content rides each snapshot — and the phone must route
  // that snapshot at once rather than wait for a CHOOSER that never comes.
  const { MSG, ROOM_STATE } = H.kit().protocol;
  const { relay, host, seen, room } = await bringUpDisplay();
  const ada = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'old-a' });
  const hello = seen.message.find((m) => m.data && m.data.type === MSG.HELLO);
  assert.ok('chooserRev' in hello.data && hello.data.chooserRev === null,
    'the HELLO says the phone holds no chooser, which an older display ignores');

  const old = { type: MSG.LOBBY_UPDATE, roomState: ROOM_STATE.LOBBY, hostPeerIndex: 1, paused: false,
    players: [{ peerIndex: 1, name: 'Ada', colorIndex: 0, carIndex: 0, connected: true, ready: false, inRace: false }],
    cars: [{ id: 'vehicle-gt', name: 'Dash' }], colors: ['#e6492d'], tracks: [{ id: 'tidepool', name: 'Tidepool' }] };
  host.setState(old);
  await H.flush();
  assert.deepEqual(lastLobby(ada), old, 'the older snapshot reached the page untouched, unheld');
  assert.equal(choosersOf(ada).length, 0);
  // ...and the phone did not keep asking for what this display cannot send.
  const hellos = seen.message.filter((m) => m.data && m.data.type === MSG.HELLO);
  assert.equal(hellos.length, 1, 'no re-HELLO for a snapshot with no revision');

  ada.net.disconnect();
  host.close();
});

test('wire: a saved look applies to the first confirmed seat and never to a rename', async () => {
  const { MSG } = H.kit().protocol;
  const { relay, room } = await bringUpRealDisplay();
  const look = ({ carIndex, skinIndex, colorIndex }) => ({ carIndex, skinIndex, colorIndex });
  const saved = { carIndex: 1, skinIndex: 2, colorIndex: 3 };
  const ada = await bringUpPhone(relay, room, { joinLook: () => saved });
  const mine = phone => lastLobby(phone).players.find(p => p.peerIndex === phone.net.peerIndex);
  const first = ada.seen.message.flatMap(m => m.players || []).find(p => p.peerIndex === ada.net.peerIndex);
  assert.equal(first.name, 'Ada');
  assert.deepEqual(look(first), saved);
  const bo = await bringUpPhone(relay, room, {
    name: 'Bo', clientKey: 'phone-2', joinLook: () => ({ colorIndex: 3, carIndex: '1', skinIndex: 1 })
  });
  assert.deepEqual(look(mine(bo)), { colorIndex: 0, carIndex: 0, skinIndex: 0 },
    'a taken colour and a non-numeric model both leave the seat defaults alone');
  ada.net.send(MSG.SET_CAR, { carIndex: 0, skinIndex: 1 });
  ada.net.send(MSG.SET_PAINT, { colorIndex: 2 });
  ada.net.rename('Ann');
  await H.flush();
  assert.equal(mine(ada).name, 'Ann');
  assert.deepEqual(look(mine(ada)), { colorIndex: 2, carIndex: 0, skinIndex: 1 });
});

test('wire: a phone keeps the seat it held before until a display has heard of it', async (t) => {
  const seat = () => JSON.parse(globalThis.localStorage.getItem('tinytrack_seat'));
  const old = { room: 'OLD1', index: 2 };
  globalThis.localStorage.setItem('tinytrack_seat', JSON.stringify(old));
  t.after(() => globalThis.localStorage.removeItem('tinytrack_seat'));

  // A host that never answers the HELLO: a reload here must still be able to say it.
  const mute = await bringUpDisplay();
  const lost = await bringUpPhone(mute.relay, mute.room, { clientKey: 'seat-a' });
  assert.deepEqual(lost.seen.joined, [1]);
  const hello = mute.seen.message.find((m) => m.data && m.data.type === 'hello');
  assert.deepEqual(hello.data.lastSeat, old);
  assert.deepEqual(seat(), old);
  lost.net.disconnect();

  const real = await bringUpRealDisplay();
  const phone = await bringUpPhone(real.relay, real.room, { clientKey: 'seat-b' });
  assert.deepEqual(seat(), { room: real.room, index: phone.net.peerIndex });
  phone.net.disconnect();
});

test('wire: a phone whose HELLO went unanswered asks again on its ping tick', async (t) => {
  // A display that reloads onto its own socket raises no peer_joined, so the
  // HELLO the old one never answered is the only ask the phone made. Without a
  // re-ask, every snapshot naming a revision it lacks is held for good: the
  // phone never leaves its joining screen.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { MSG, ROOM_STATE, LIVENESS } = H.kit().protocol;
  const { relay, host, seen, room } = await bringUpDisplay();
  const ada = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'lost-a' });
  const hellos = () => seen.message.filter((m) => m.data && m.data.type === MSG.HELLO);
  assert.equal(hellos().length, 1);

  host.setState({ type: MSG.LOBBY_UPDATE, roomState: ROOM_STATE.LOBBY, hostPeerIndex: 1, paused: false,
    players: [], chooserRev: 7 });
  await H.flush();
  assert.equal(lastLobby(ada), undefined, 'held: it names a chooser the phone lacks');
  assert.equal(hellos().length, 1, 'the join HELLO is still out, so no second ask yet');

  t.mock.timers.tick(LIVENESS.PING_INTERVAL_MS);
  await H.flush();
  assert.equal(hellos().length, 2, 'the tick asked again');
  assert.equal(hellos()[1].data.chooserRev, null);

  host.sendTo(ada.net.peerIndex, { type: MSG.CHOOSER, rev: 7, cars: [{ id: 'vehicle-gt' }], colors: ['#e6492d'], tracks: [] });
  await H.flush();
  assert.equal(lastLobby(ada).chooserRev, 7, 'the CHOOSER released the held snapshot');
  t.mock.timers.tick(LIVENESS.PING_INTERVAL_MS);
  await H.flush();
  assert.equal(hellos().length, 2, 'nothing held, so the tick asks nothing');

  ada.net.disconnect();
  host.close();
});

test('wire: a live rename republishes the roster AND raises the rename signal', async () => {
  // ControllerNet.rename re-HELLOs — the launcher's setName (§2 of the Couch
  // Games contract), and a plain browser reaches the same path by backing out and
  // rejoining. TWO things have to come of that and only one of them is bytes: the
  // retained snapshot carries the new name, and DisplayNet raises onPlayerRenamed.
  // That signal is the ONLY thing the copies a RACE froze at its start can move
  // by — the cell name chip Stage wrote when the car was added, and the
  // `currentField` every standings board is composed from (main.js renamePlayer).
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a rename that raises nothing leaves a
  // racing player's chip and results row reading their old name for the whole
  // race, while their phone and the lobby show the new one — and a first HELLO
  // that also counted as a rename would fire it on every single join.
  const renamed = [];
  const { relay, room } = await bringUpRealDisplay({}, {
    onPlayerRenamed: (peerIndex, name) => renamed.push({ peerIndex, name }),
  });
  const ada = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'rn-1' });
  assert.deepEqual(renamed, [], 'a JOIN is not a rename, however new the name is');

  ada.net.rename('Zephyr');
  await H.flush();
  assert.deepEqual(renamed, [{ peerIndex: ada.net.peerIndex, name: 'Zephyr' }],
    'the re-HELLO raised the signal ONCE, carrying the seat and the new name');
  assert.equal(lastLobby(ada).players.find((p) => p.peerIndex === ada.net.peerIndex).name,
    'Zephyr', 'and the snapshot every phone reads was republished with it');

  // An unchanged name is not an event: phones re-introduce themselves whenever
  // they see the display return, and that must not look like a rename.
  ada.net.rename('Zephyr');
  await H.flush();
  assert.equal(renamed.length, 1, 'a re-HELLO carrying the same name raises nothing');

  ada.net.disconnect();
});

test('wire: the C++-composed PONG closes the phone\'s RTT loop', async () => {
  // The PONG used to be a JS object literal in Net.js; the peer-message walk
  // composes it in C++ now (type off the manifest, `t` echoed verbatim), so a
  // second language owns bytes the phone's RTT chip depends on. The phone
  // ignores a PONG whose `t` is not a number (typeof gate in _handlePong), so
  // a dropped or retyped echo is SILENT: the chip just never updates.
  //
  // Driven end to end: a real phone's ping through the real display's walk,
  // asserting the phone's own onRtt fired — the only observable that proves
  // `t` survived, not just that a frame moved.
  const { relay, room } = await bringUpRealDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'rtt-1' });
  const before = phone.seen.rtt.length;
  phone.net.send('ping', { t: Date.now() - 42 });
  await H.flush();
  assert.ok(phone.seen.rtt.length > before, 'the PONG came back and carried a numeric t');
  assert.equal(phone.seen.rtt.at(-1).viaFastlane, false, 'over the relay, not the fastlane');
  assert.ok(phone.seen.rtt.at(-1).ms >= 21, 'the RTT reading is derived from the echoed t');

  // And a ping with NO t answers a PONG with no t — absent stays absent, so the
  // phone's typeof gate skips it instead of reading Date.now() - undefined.
  const count = phone.seen.rtt.length;
  phone.net.send('ping', {});
  await H.flush();
  assert.equal(phone.seen.rtt.length, count, 'a t-less PONG raises no reading');
  phone.net.disconnect();
});

test('wire: each pong acknowledges only its own driver’s numbered relay controls', async () => {
  const { relay, room, seen } = await bringUpRealDisplay();
  const a = await bringUpPhone(relay, room);
  const b = await bringUpPhone(relay, room, { clientKey: 'phone-2' });
  const pong = phone => {
    const t = Date.now() - 20;
    phone.net.send('ping', { t });
    const packets = relay.log.filter(e => e.dir === 's2c').map(e => JSON.parse(e.text));
    const reply = packets.at(-1).data;
    assert.equal(reply.t, t);
    return reply;
  };
  assert.ok(!('ack' in pong(a)), 'no numbered steering yet');
  const before = relay.log.length;
  a.net.sendControl({ s: -1 }, 0);
  a.net.sendControl({ s: 1 }, 40);
  b.net.sendControl({ s: 0.3 }, 40);
  assert.equal(relay.log.length - before, 6, 'each send crossed the relay once without a new reply');
  assert.deepEqual(seen.controller.map(({ i, d }) => [i, d.seq]), [[1, 1], [1, 2], [2, 1]]);
  assert.equal(a.net.relayControls.ack, null, 'queuing a send is not a receipt');
  assert.equal(pong(a).ack, 2);
  assert.equal(a.net.relayControls.ack, 2);
  assert.equal(b.net.relayControls.ack, null);
  assert.equal(pong(b).ack, 1);
  const beforeReplay = seen.controller.length;
  for (const seq of [1, 2]) a.net.party.sendTo(0, { type: 'control', s: 0.5, seq });
  assert.equal(seen.controller.length, beforeReplay, 'old turns cannot steer twice');
  for (const seq of [0, -1, 1, 3.5, '20', null, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
    a.net.party.sendTo(0, { type: 'control', s: 0.5, seq });
  }
  assert.equal(pong(a).ack, 2, 'invalid or earlier sequences cannot advance or roll back the ack');
  a.net.rename('Bea');
  assert.equal(pong(a).ack, 2, 'a rename keeps the same counter');
  // The relay will not emit peer_left on a live tab replacement.
  const next = await bringUpPhone(relay, room);
  assert.equal(next.net.peerIndex, 1);
  assert.ok(!('ack' in pong(next)), 'no old receipt on a new page');
  next.net.party.sendTo(0, { type: 'control', s: 0 });
  assert.ok(!('ack' in pong(next)), 'legacy controls need no receipt');
  assert.ok(!JSON.stringify(lastLobby(next)).includes(next.net._driveId));
  next.net.disconnect();
  b.net.disconnect();
});

test('wire: a frozen tab that missed its replacement cannot kick it out on resume', async () => {
  const { relay, room, host } = await bringUpDisplay();
  const first = await bringUpPhone(relay, room);
  const guest = await bringUpPhone(relay, room, { clientKey: 'phone-2' });
  assert.equal(first.net.stopIfReplaced(), false, 'a different seat is independent');
  first.net.suspend();
  const next = await bringUpPhone(relay, room);
  assert.equal(next.net.peerIndex, 1);
  first.net.resume();
  await H.flush();
  assert.equal(first.seen.status.at(-1)?.s, 'replaced');
  assert.equal(first.net.party, null);
  assert.equal(first.net.redialIfDown(), false);
  assert.equal(next.net.party.connected, true);
  assert.equal(guest.net.stopIfReplaced(), false);
  next.net.disconnect();
  guest.net.disconnect();
  host.close();
});

test('wire: WebRTC takes over a held turn at the send floor even if the relay is stuck', async () => {
  const { connectPair } = require('./wire-compat/rtc.js');
  const { relay, room, net: tv, seen } = await bringUpRealDisplay();
  const { net } = await bringUpPhone(relay, room);
  H.withFakeClock(clock => {
    const ws = net.party.ws, send = ws.send.bind(ws);
    const delayed = [];
    ws.send = data => delayed.push(data);
    const sample = { s: -1, b: 1, u: 1, h: 1, d: 1 };
    assert.ok(net.sendControl(sample));
    ws.send = send;
    connectPair(net.fastlane, 0, tv.fastlane, 1);
    clock.advance(39);
    assert.equal(net.sendControl(sample), false);
    clock.advance(1);
    assert.ok(net.sendControl(sample), 'resend the current state on the newly opened channel');
    clock.flush();
    assert.deepEqual(seen.controller.map(c => c.d), [{ type: 'control', ...sample, afterRelay: 1 }]);
    delayed.forEach(send);
    clock.advance(40);
    assert.equal(net.sendControl(sample), false, 'the direct confirmation is now enough');
    assert.equal(seen.controller.length, 1);
  });
  net.disconnect();
});

test('wire: late steering cannot undo a newer turn on the other transport', async () => {
  const { connectPair } = require('./wire-compat/rtc.js');
  const { relay, room, net: tv, seen } = await bringUpRealDisplay();
  const { net } = await bringUpPhone(relay, room);
  const steer = () => seen.controller.map(({ d }) => d.s);
  H.withFakeClock(clock => {
    // The last relay turn before the channel opened is still in transit.
    const ws = net.party.ws, send = ws.send.bind(ws);
    const delayed = [];
    ws.send = data => delayed.push(data);
    assert.ok(net.sendControl({ s: -1 }));
    ws.send = send;
    const { chA } = connectPair(net.fastlane, 0, tv.fastlane, 1);
    chA.medium = () => 'drop';
    clock.advance(40);
    assert.ok(net.sendControl({ s: 0.5 }));
    chA.medium = () => 'deliver';
    clock.advance(40);
    assert.ok(net.sendControl({ s: 1 }));
    clock.flush();
    assert.deepEqual(steer(), [1]);
    delayed.forEach(send);
    const afterOpen = steer();
    // Now the direct channel stalls. A packet already in transit can
    // still reach the TV after the phone has switched back to the relay.
    chA.medium = () => 'hold';
    clock.advance(40);
    assert.ok(net.sendControl({ s: -1 }));
    assert.deepEqual(chA.sent.map(text => JSON.parse(text).h[0].afterRelay), [1, 1, undefined],
      'repeat the handoff through packet loss, then stop once confirmed');
    clock.advance(240);
    assert.ok(net.sendControl({ s: 0 }));
    assert.equal(chA.readyState, 'closed');
    chA.releaseHeld();
    clock.flush();
    assert.deepEqual([afterOpen, steer()], [[1], [1, 0]]);
    net.send('ping', { t: Date.now() });
    assert.equal(net.relayControls.ack, 2, 'only the two relay controls spent sequence numbers');
  });
  net.disconnect();
});

test('wire: relay congestion coalesces turns, preserves button changes and recovers on progress', async t => {
  const { relay, room, host, seen } = await bringUpDisplay();
  const { PING_INTERVAL_MS: period } = H.kit().protocol.LIVENESS;
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const { net } = await bringUpPhone(relay, room, { isDriving: () => true });
  const controls = () => seen.message.filter(m => m.data.type === 'control').map(m => m.data);
  const send = (s, held = 0) => net.sendControl({ s, b: 0, u: 1, h: held, d: 1 });
  const reply = ack => host.sendTo(net.peerIndex, { type: 'pong', t: Date.now(), ack });
  const clock = t.mock.timers;
  send(1);
  for (const ack of [-1, 2, null, '1', 0.5]) reply(ack);
  assert.equal(net.relayControls.ack, null);
  reply(1);
  clock.tick(40);
  send(-1);
  clock.tick(period - 40); // the regular ping follows control 2
  send(1);
  clock.tick(period / 4);
  reply(1); // old progress, the display has not caught up to that ping
  assert.ok(send(-1));
  clock.tick(40);
  assert.equal(send(1), false, 'thin steering while a known receipt is overdue');
  assert.ok(send(1, 1), 'hold still goes');
  clock.tick(40);
  assert.ok(send(1), 'release still goes');
  clock.tick(40);
  assert.ok(send(0), 'centering still goes');
  reply(2);
  clock.tick(40);
  assert.ok(send(1), 'caught up to the ping, newer controls can still be in flight');
  assert.equal(net.relayControls.ack, 2);
  net.party.ws.bufferedAmount = 100;
  clock.tick(40);
  assert.equal(send(-1), false);
  clock.tick(40);
  assert.equal(send(0), false);
  net.party.ws.bufferedAmount = 0;
  assert.ok(send(0));
  assert.deepEqual(controls().map(c => [c.seq, c.s, c.h]), [
    [1, 1, 0], [2, -1, 0], [3, 1, 0], [4, -1, 0], [5, 1, 1],
    [6, 1, 0], [7, 0, 0], [8, 1, 0], [9, 0, 0],
  ]);
  net.disconnect();
  host.close();
});

test('wire: legacy timestamp-only pongs never slow steering or add pings', async t => {
  const { relay, room, host, seen } = await bringUpDisplay();
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const { net } = await bringUpPhone(relay, room, { isDriving: () => true });
  const receive = host.onMessage;
  host.onMessage = (from, data) => {
    receive(from, data);
    if (data.type === 'ping') host.sendTo(from, { type: 'pong', t: data.t });
  };
  for (let i = 0; i < 75; i++) {
    assert.ok(net.sendControl({ s: i % 2 ? -1 : 1 }));
    t.mock.timers.tick(40);
  }
  assert.equal(net.relayControls.ack, null);
  assert.equal(seen.message.filter(m => m.data.type === 'control').length, 75);
  assert.equal(seen.message.filter(m => m.data.type === 'ping').length, 3);
  net.disconnect();
  host.close();
});

test('wire: a racing phone retries a dropped socket immediately once, then respects backoff', async t => {
  const { relay, room, seen } = await bringUpDisplay();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = await bringUpPhone(relay, room, { isDriving: () => true });
  const { net } = phone;
  const first = net.party.ws;
  net.sendControl({ s: -1, u: 1 });
  relay._serverClose(first, 1006);
  assert.equal(net.sendControl({ s: 1, u: 1 }), false, 'a dropped write cannot be confirmed');
  await H.flush();
  assert.deepEqual(phone.seen.joined, [1, 1], 'same seat with no backoff wait');
  assert.equal(net.sendControl({ s: 1, u: 1 }), true);
  assert.deepEqual(seen.message.filter(m => m.data.type === 'control').map(m => m.data.s), [-1, 1]);
  assert.equal(seen.message.filter(m => m.data.type === 'hello').at(-1).data.resetActions, false);

  // An immediate second drop before the first PONG must not spin.
  relay._serverClose(net.party.ws, 1006);
  await H.flush();
  assert.deepEqual(phone.seen.joined, [1, 1]);
  t.mock.timers.tick(1000);
  await H.flush();
  assert.deepEqual(phone.seen.joined, [1, 1, 1]);
  net.disconnect();
});

for (const stage of ['connect', 'join']) {
  test(`wire: a stalled ${stage} during the bonus retry still gets the first scheduled attempt`, async t => {
    const { relay, room, host } = await bringUpDisplay();
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
    const { net, seen } = await bringUpPhone(relay, room, { isDriving: () => true });
    const Socket = relay.webSocketClass();
    const stalled = stage === 'connect' ? class {
      readyState = 0;
      close() { this.readyState = 3; }
    } : class extends Socket {
      send(text) { if (JSON.parse(text).type !== 'join') super.send(text); }
    };
    let dials = 0;
    t.mock.method(relay, 'webSocketClass', () => ++dials === 1 ? stalled : Socket);
    relay._serverClose(net.party.ws, 1006);
    await H.flush();
    assert.equal(dials, 1, 'immediate retry');
    const stuck = net.party.ws;
    assert.equal(stuck.readyState, stage === 'connect' ? 0 : 1);
    const timeout = stage === 'connect' ? 5000 : 3000;
    t.mock.timers.tick(timeout);
    assert.equal(stuck.readyState, 3);
    t.mock.timers.tick(999);
    assert.equal(dials, 1);
    t.mock.timers.tick(1);
    await H.flush();
    assert.deepEqual(seen.joined, [1, 1]);
    assert.deepEqual(seen.status, [{ s: 'reconnecting', info: { attempt: 1, max: 5 } }]);
    t.mock.timers.tick(5000);
    assert.equal(dials, 2, 'no late deadline can kill the new socket');
    net.disconnect();
    host.close();
  });
}

async function delayedJoin(t, { drains = true, retry = 'scheduled' } = {}) {
  const { relay, room, host } = await bringUpDisplay();
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  // In the manual case, exhaust the last scheduled attempt in the lobby.
  // A driver gets an extra immediate attempt before the backoff starts.
  const manual = retry === 'manual';
  const { net, seen } = await bringUpPhone(relay, room, { isDriving: () => !manual });
  if (manual) net.party.maxReconnectAttempts = 1;
  const Socket = relay.webSocketClass();
  let delayed;
  class SlowJoin extends Socket {
    send(text) { this.request = text; }
    // Closing a browser WebSocket lets its earlier writes drain first.
    close() { this.readyState = 2; }
    addEventListener(name, fn) { if (name === 'close') this.release = fn; }
    removeEventListener(name, fn) { if (name === 'close' && this.release === fn) this.release = null; }
    flushAndClose() {
      this.readyState = 1;
      super.send(this.request);
      super.close();
      this.release?.();
    }
  }
  t.mock.method(relay, 'webSocketClass', () => delayed ? Socket : SlowJoin);
  relay._serverClose(net.party.ws, 1006);
  if (manual) t.mock.timers.tick(1000);
  await H.flush();
  delayed = net.party.ws;
  t.mock.timers.tick(3000);
  if (manual) {
    assert.equal(seen.status.at(-1).s, 'lost');
    net.retry();
  } else if (retry === 'online') assert.ok(net.redialIfDown());
  else t.mock.timers.tick(1000);
  await H.flush();
  assert.notEqual(net.party.ws, delayed);
  assert.deepEqual(seen.joined, [1], 'new socket waits for the previous closing JOIN');
  if (drains) delayed.flushAndClose();
  else t.mock.timers.tick(3000);
  await H.flush();
  assert.equal(delayed.release, null, 'the abandoned socket no longer owns a callback');
  assert.deepEqual(seen.joined, [1, 1]);
  assert.equal(net.party.connected, true);
  assert.equal(relay.rooms.get(room).members[1].ws, net.party.ws);
  assert.equal(seen.status.some(s => s.s === 'replaced'), false);
  net.disconnect();
  host.close();
}

test('wire: a delayed JOIN cannot displace the retry that got our seat back', t => delayedJoin(t));
test('wire: coming online during backoff still waits for the delayed JOIN', t => delayedJoin(t, { retry: 'online' }));
test('wire: Reconnect after exhaustion waits for the delayed JOIN', t => delayedJoin(t, { retry: 'manual' }));
test('wire: a previous JOIN stuck closing cannot block a new JOIN forever', t => delayedJoin(t, { drains: false }));

test('wire: only a missing relay echo forces a racing phone off a half-open socket', async t => {
  const { relay, room, host } = await bringUpDisplay();
  const { PING_INTERVAL_MS } = H.kit().protocol.LIVENESS;
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const phone = await bringUpPhone(relay, room, { isDriving: () => true });
  const { net } = phone;
  const socket = net.party.ws;
  // This host never answers a game PING. The relay can still echo to
  // the phone itself, so a busy or missing display cannot cost a seat.
  const tick = () => {
    for (let q = 0; q < 4; q++) t.mock.timers.tick(PING_INTERVAL_MS / 4);
  };
  for (let i = 0; i < 5; i++) tick();
  await H.flush();
  assert.equal(net.party.ws, socket);
  assert.deepEqual(phone.seen.status, []);
  assert.ok(!phone.seen.message.some(data => data.type === 'ping'));
  assert.ok(relay.log.some(e => e.dir === 'c2s' && JSON.parse(e.text).to === net.peerIndex));
  // Only this phone's writes now vanish. TCP still reports OPEN.
  socket.send = () => {};
  tick();
  await H.flush();
  assert.notEqual(net.party.ws, socket);
  assert.deepEqual(phone.seen.joined, [1, 1]);
  assert.equal(net.sendControl({ s: 1 }), true);
  net.disconnect();
  host.close();
});

test('wire: healthy steering, paused play and a suspended phone need no relay probe', async t => {
  const { relay, room, host } = await bringUpDisplay();
  const { PING_INTERVAL_MS } = H.kit().protocol.LIVENESS;
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  let driving = true;
  const { net } = await bringUpPhone(relay, room, { isDriving: () => driving });
  const seat = net.peerIndex;
  const ping = () => t.mock.timers.tick(PING_INTERVAL_MS);
  ping();
  host.sendTo(net.peerIndex, { type: 'pong', t: Date.now() });
  t.mock.timers.tick(PING_INTERVAL_MS / 2);
  driving = false;
  ping();
  ping();
  driving = true;
  t.mock.timers.tick(PING_INTERVAL_MS / 2); // the next unanswered ping arms a probe
  net.suspend();
  ping();
  const pings = relay.log.filter(e => e.dir === 'c2s').map(e => JSON.parse(e.text))
    .filter(msg => msg.data?.type === 'ping');
  assert.ok(pings.length > 0);
  assert.ok(!pings.some(msg => msg.to === seat));
  assert.equal(net.party, null);
  host.close();
});

test('wire: the self-heartbeat the display composes echoes home through slot 0', async () => {
  // The display's own-socket canary — sendTo(0, HEARTBEAT) — is the walk
  // layer's other new C++-composed SEND. Its type must round-trip through the
  // relay AND route back as 'self-heartbeat' (ttp::session::inbound_route), or
  // the in-flight flag never clears and the display force-reconnects a healthy
  // socket once the dead window elapses.
  const { MSG } = H.kit().protocol;
  const { relay, net } = await bringUpRealDisplay();
  const hbFrames = () => relay.log.filter((e) => e.dir === 'c2s' && e.text.includes('"' + MSG.HEARTBEAT + '"'));

  net._livenessTick();   // in-room, nothing in flight → the walk answers SEND
  await H.flush();
  const first = hbFrames();
  assert.equal(first.length, 1, 'the canary frame reached the relay');
  const frame = JSON.parse(first[0].text);
  assert.equal(frame.type, 'send');
  assert.equal(frame.to, 0, 'addressed to our own slot');
  assert.equal(frame.data.type, MSG.HEARTBEAT, 'spelled off the manifest, both sides');

  // The echo already came home (synchronous relay), so the next tick SENDS
  // again instead of waiting out the window or reconnecting.
  net._livenessTick();
  await H.flush();
  assert.equal(hbFrames().length, 2, 'the echo cleared the in-flight flag — the canary re-arms');
});

test('wire: a control character in a name stays ESCAPED all the way round', async () => {
  // Names are the only free-text field on the wire and nothing strips control
  // characters from them (cleanName trims and truncates, that is all). A TAB
  // therefore rides the HELLO as \t, is parsed by C++, is re-emitted by
  // canonical_stringify into the set_state frame, and is parsed AGAIN by the
  // relay.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: an escaper that emits the raw byte instead
  // makes that frame invalid JSON, and prod answers "Invalid JSON" — so one
  // player with a tab in their name silently stops the roster updating for the
  // whole room. The kit-to-kit path cannot see it (JSON.stringify escapes on both
  // sides), and no corpus rides a control character through the SET_STATE
  // encoder into a parser.
  const { relay, net, room } = await bringUpRealDisplay();
  const odd = await bringUpPhone(relay, room, { name: 'Ada\tB', clientKey: 'ctl-1' });

  const snap = lastLobby(odd);
  assert.ok(snap, 'the set_state frame was accepted as valid JSON by the relay');
  assert.equal(snap.players[0].name, 'Ada\tB', 'the control character survived verbatim');
  assert.equal(relay.log.filter((e) => e.dir === 's2c' && e.text.includes('Invalid JSON')).length, 0,
    'the relay never had to reject a frame the display encoded');
  // ...and it really was escaped on the wire, not smuggled through as a byte.
  const frame = relay.log.filter((e) => e.dir === 'c2s' && e.text.includes('"set_state"')).at(-1);
  assert.ok(frame.text.includes('Ada\\tB'), `escaped on the wire: ${frame.text.slice(0, 120)}`);
  assert.equal(frame.text.includes('\t'), false, 'no raw TAB byte in the frame');
  assert.equal(net.roomState, 'lobby');

  odd.net.disconnect();
});

test('wire: an emoji name is the ONE place C++ loses data the kit would keep', async () => {
  // shared/names.js's cleanName slices names to 16 UTF-16 UNITS, which cuts a
  // trailing emoji in half. JSON.stringify emits the lone high surrogate as
  // \ud83c; json_parse writes it as 3-byte WTF-8; canonical_stringify passes it
  // through; and emscripten's non-fatal TextDecoder turns it into U+FFFD on the
  // way back.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a player whose name ends in an emoji at the
  // 16-character boundary sees three replacement characters on the TV. It is
  // reachable from ordinary input, it is silent, and the kit-to-kit path (which
  // is what E2E and the corpora both exercise) is LOSSLESS — so nothing else in
  // the tree can see it.
  //
  // Pinned as CURRENT behaviour, not as desired behaviour: the fix is to slice by
  // code POINT. The input below is produced BY CALLING cleanName, and the name is
  // carried by a real phone through a real display, so landing that fix flips
  // these assertions instead of leaving them agreeing with a copy of the old
  // expression. (It used to inline `.slice(0, 16)` — with which the fix could
  // ship, and this test would have stayed green and claimed to have checked it.)
  const abi = await H.loadAbi();
  const { cleanName, NAME_MAX } = await H.sharedNames();
  const sliced = cleanName('abcdefghijklmno\u{1F3CE}');
  assert.equal(NAME_MAX, 16);
  assert.equal(sliced.length, 16);
  assert.equal(sliced.charCodeAt(15), 0xd83c, 'the slice really does end in a lone high surrogate');

  const frame = JSON.stringify({ type: 'message', from: 1, data: { type: 'hello', name: sliced } });
  assert.ok(frame.includes('\\ud83c'), 'JSON.stringify escapes the lone surrogate');

  // The kit keeps it exactly.
  assert.equal(routeThroughKit(frame).data.name, sliced, 'JSON.parse is lossless');

  // C++ does not.
  const viaCpp = JSON.parse(abi.framing.classify(frame)).data.name;
  assert.notEqual(viaCpp, sliced, 'the lone surrogate does NOT survive the C++ path');
  assert.equal(viaCpp, 'abcdefghijklmno���',
    'it comes back as three U+FFFD (WTF-8 bytes through a non-fatal TextDecoder)');

  // A WELL-FORMED emoji is fine, so this is specifically about the slice.
  const whole = 'Ada \u{1F3CE}';
  assert.equal(
    JSON.parse(abi.framing.classify(JSON.stringify({ type: 'message', from: 1, data: { name: whole } }))).data.name,
    whole, 'a paired surrogate survives intact');
  assert.equal(cleanName('  ' + whole + '  '), whole, 'and it is short enough to be untouched');

  // ...and now the whole path, which is what a player actually sees. It is NOT
  // the three replacement characters above: the display re-clamps the name it
  // received with the same 16-unit cleanName, and the half-emoji has already
  // grown from one UTF-16 unit to three, so two of the three U+FFFD are sliced
  // straight back off. One replacement character reaches the roster, and it does
  // so having cost the player two characters of their own name.
  const { relay, room } = await bringUpRealDisplay();
  const phone = await bringUpPhone(relay, room, { name: sliced, clientKey: 'emoji-1' });
  assert.equal(lastLobby(phone).players[0].name, 'abcdefghijklmno�',
    'what the TV and every phone show — fix cleanName and this line is what changes');
  assert.equal(cleanName(viaCpp), 'abcdefghijklmno�',
    'and that is the display\'s own re-clamp of the mangled name, not a wire effect');
  phone.net.disconnect();
});

test('wire: the retained snapshot fits prod\'s 16 KiB cap AFTER the C++ round trip', async () => {
  // display/main.js:67 sizes the lobby snapshot against this cap deliberately
  // ("reduced schematics (~24 pts) so the whole catalog fits 16 KiB"), and the
  // snapshot now makes a full JSON round trip through C++ before the relay
  // measures it. Key sorting and shortest-form numbers preserve byte length;
  // escape normalisation does NOT (an escaped lone surrogate shrinks 6 bytes to
  // 3, a non-ASCII character grows 6 to 2-4). So the cap holds by luck of
  // direction and nothing measured the margin. This does.
  const abi = await H.loadAbi();

  // A realistic worst case: 20 tracks with schematics, 4 players, full standings.
  const tracks = [];
  for (let i = 0; i < 20; i++) {
    const pts = [];
    for (let p = 0; p < 24; p++) pts.push([Math.round(Math.cos(p) * 1000) / 10, Math.round(Math.sin(p) * 1000) / 10]);
    tracks.push({ id: 'track-' + i, name: 'Track Number ' + i, cup: 'cup-' + (i % 5), cupName: 'Cup ' + (i % 5), cupDifficulty: (i % 4) + 1, svg: pts });
  }
  const snapshot = {
    type: 'lobby_update', hostPeerIndex: 1, roomState: 'lobby', paused: false,
    players: [0, 1, 2, 3].map((i) => ({ peerIndex: i + 1, name: 'Player ' + i, colorIndex: i, carIndex: i % 4, connected: true, ready: i > 0, inRace: false })),
    mode: 'cup', cupId: 'beach', trackId: 'tidepool',
    standings: {
      over: false, hostPeerIndex: 1, total: 8,
      order: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ playerId: i, name: 'Racer ' + i, colorIndex: i % 8, ai: i > 3, finished: true, time: 61.234 + i, points: 9 - i, gained: 0 })),
      series: { cupId: 'beach', cupName: 'Beach Cup', endless: false, raceIndex: 1, raceCount: 4, nextTrackId: 'lagoon', nextTrackName: 'Lagoon', final: false, autoAdvanceMs: 12000 },
    },
    cars: [{ id: 'vehicle-gt', name: 'Dash', stats: { accel: 1.04, vmax: 1.02, turn: 1.1, mass: 1 } }],
    colors: ['#e6492d', '#f2b134', '#2bb673', '#2d9cdb'],
    tracks,
  };

  // WHICH BYTES? Two different numbers, and only one of them is the wire.
  // NativePartyConnection does ws.send(fn.encSetState(...)) — the cwrap'd STRING —
  // so the bytes on the socket are that JS string's UTF-8 encoding, NOT the bytes
  // C++ wrote into the wasm heap. The two differ whenever emscripten's non-fatal
  // TextDecoder had to substitute, which is exactly the lone-surrogate case below.
  const WRAP = Buffer.byteLength('{"data":,"type":"set_state"}');
  const jsBytes = Buffer.byteLength(JSON.stringify(snapshot));
  const frame = abi.framing.setState(JSON.stringify(snapshot));
  const wireBytes = Buffer.byteLength(frame) - WRAP;             // what ws.send() ships
  const heapBytes = (await H.wasmCStringBytes(
    'ttp_framing_encode_set_state', ['string'], [JSON.stringify(snapshot)])) - WRAP;  // what C++ wrote

  assert.ok(jsBytes > 8000, `the fixture must actually stress the cap (got ${jsBytes} B)`);
  assert.ok(wireBytes <= MAX_STATE_BYTES,
    `the C++ round trip must not push the snapshot past the relay cap (${wireBytes} > ${MAX_STATE_BYTES})`);
  // For an ASCII payload all three agree, which is the property that makes
  // display/main.js:67's "sized to fit 16 KiB" reasoning survive the port.
  assert.equal(wireBytes, jsBytes, 'ASCII snapshots round-trip byte-length-identical');
  assert.equal(heapBytes, jsBytes, '...in the heap too');

  // Well-formed non-ASCII is also length-neutral: JSON.stringify does not escape
  // BMP characters, so both sides emit the same UTF-8.
  const wide = { type: 'lobby_update', players: [{ name: 'こんにちは世界' }] };
  const wideJs = Buffer.byteLength(JSON.stringify(wide));
  const wideCpp = Buffer.byteLength(abi.framing.setState(JSON.stringify(wide))) - WRAP;
  assert.equal(wideCpp, wideJs, 'a well-formed multi-byte name is length-neutral');

  // The one payload that is NOT length-neutral, and it GROWS — the opposite of
  // what the escape-shrinks intuition predicts. A lone surrogate is 6 bytes of
  // JSON escape (\ud83c); C++ stores 3 bytes of WTF-8 (so the HEAP shrinks); the
  // decode on the way out turns those 3 invalid bytes into three U+FFFD, which is
  // 9 bytes of UTF-8 ON THE WIRE. Net +3 bytes per unpaired surrogate.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: four players with emoji-clipped names on a
  // snapshot already sized to the cap can push it over, and the relay answers
  // "State too large" — which means the roster silently stops updating for
  // everyone. Nothing measured this margin before.
  // The name comes from the REAL producer, so the day cleanName slices by code
  // point this arithmetic stops describing anything and says so (there is no
  // lone surrogate left to grow). That is the intended failure: the margin below
  // only exists because of the clipping.
  const { cleanName } = await H.sharedNames();
  const lone = { type: 'lobby_update', players: [{ name: cleanName('abcdefghijklmno\u{1F3CE}') }] };
  const loneJs = Buffer.byteLength(JSON.stringify(lone));
  const loneWire = Buffer.byteLength(abi.framing.setState(JSON.stringify(lone))) - WRAP;
  const loneHeap = (await H.wasmCStringBytes(
    'ttp_framing_encode_set_state', ['string'], [JSON.stringify(lone)])) - WRAP;
  assert.equal(loneHeap, loneJs - 3, 'the heap shrinks 6 escape bytes to 3 WTF-8 bytes');
  assert.equal(loneWire, loneJs + 3, 'the WIRE grows: 6 escape bytes become three U+FFFD (9 bytes)');
});

test('wire: a snapshot over the cap is REFUSED, and the room silently keeps the stale one', async () => {
  // The consequence the byte-counting test above only NAMES. Measuring the margin
  // proves nothing about what happens when it is missed, and "the roster silently
  // stops updating for everyone" is the kind of claim a suite has to be able to
  // demonstrate — otherwise the cap in the model is decoration: it could be
  // deleted outright and every test would stay green.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: nothing errors. The display keeps
  // publishing, the relay keeps refusing, and every phone keeps rendering the
  // last roster that fit — including every phone that joins afterwards, which is
  // replayed the stale one. The display never learns: its only feedback is an
  // `error` frame it logs with console.warn.
  const { relay, net, room } = await bringUpRealDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'cap-1' });
  const good = lastLobby(phone);
  assert.ok(good, 'the small snapshot went through');
  assert.equal(good.progress.cups.length, 1);

  // Now the one chooser key that still rides the snapshot grows past the cap: a
  // progress record for hundreds of cups. (The track schematics, which used to
  // be the risk here, go to each phone once as the CHOOSER instead.)
  //
  // JUST past it, on purpose. ttp_framing_encode_set_state takes its argument as
  // a cwrap 'string', which emscripten copies onto the 64 KiB wasm STACK, so a
  // snapshot in the tens of KiB is a wasm trap rather than a relay error — the
  // shipped (Filament) build and CI's sim-only build even disagree on where it
  // starts to go wrong. The relay cap is what keeps the display far away from
  // that, and this fixture stays on the relay's side of it deliberately.
  const fat = { cups: [], stars: { earned: 0, total: 900 } };
  for (let i = 0; i < 300; i++) {
    fat.cups.push({ id: 'cup-number-' + i, stars: i % 4, locked: i > 0, unlockDone: i, unlockNeed: i + 3 });
  }
  const fatBytes = Buffer.byteLength(JSON.stringify(fat));
  assert.ok(fatBytes > MAX_STATE_BYTES, `the fixture really is oversize (${fatBytes} B)`);
  assert.ok(fatBytes < 32 * 1024, `...and stays well clear of the stack limit (${fatBytes} B)`);

  // setChooser rather than a field poke: the chooser payload lives in the native
  // session model now (it is authored data, handed over once instead of crossing
  // the boundary on every publish), so replacing it goes through the setter that
  // re-configures it. The publish it triggers is the one under test.
  const before = phone.seen.message.length;
  net.setChooser({ progress: fat });
  await H.flush();

  assert.equal(phone.seen.message.length, before, 'the phone received NOTHING — no error, no update');
  assert.equal(relay.rooms.get(room).state.progress.cups.length, 1, 'the relay still retains the OLD snapshot');
  assert.deepEqual(relay.log.filter((e) => e.dir === 's2c' && e.text.includes('State too large')).length, 1,
    'the only sign anything went wrong is one error frame to the display');

  // And the seat that joins next inherits the stale roster, which is the part
  // that makes this a party-wide failure rather than one lost frame.
  const late = await bringUpPhone(relay, room, { name: 'Bo', clientKey: 'cap-2' });
  const replayed = late.seen.message.filter((m) => m && m.type === 'lobby_update')[0];
  assert.ok(replayed, 'the late joiner got the retained snapshot');
  assert.equal(replayed.players.length, 1, 'which does not know Bo exists');

  phone.net.disconnect();
  late.net.disconnect();
});

test('wire: only slot 0 may publish the room snapshot, and a phone that tries is refused', async () => {
  // set_state is host-only. The display is slot 0 by construction,
  // so nothing in this repo has ever taken the refusal branch — and a model that
  // stopped enforcing it would make every "the display owns the snapshot" test
  // vacuous, because any peer could have written it.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a phone (or a shell reusing the kit for a
  // second screen) that calls setState gets an error string outside the two the
  // Paper Balloon launcher survives, so the WebView is torn down.
  const { relay, net, room } = await bringUpRealDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'host-only' });
  const retained = relay.rooms.get(room).state;
  assert.equal(retained.type, 'lobby_update');

  phone.net.party.setState({ type: 'lobby_update', players: [], hijacked: true });
  await H.flush();
  assert.equal(phone.seen.status.at(-1).s, 'error');
  assert.equal(phone.seen.status.at(-1).info, 'Only the host can set state');
  assert.equal(relay.rooms.get(room).state, retained, 'the retained snapshot is untouched');
  assert.equal(net.roomState, 'lobby');

  phone.net.disconnect();
});

test('wire: a draining instance refuses new rooms outright', async () => {
  // The relay's drain path, modelled because a Fly deploy runs it on every
  // release: the instance stops accepting creates while it finishes serving the
  // rooms it has. The display's create fails with an error string, no room
  // exists, and the ONLY correct answer is to retry (a different instance answers
  // next time) — which is what failAttempt's backoff does.
  const relay = H.setRelay(new Relay());
  relay.draining = true;
  const { NativePartyConnection } = await H.displayAdapters();
  const errs = [];
  const c = new NativePartyConnection('ws://relay/', { clientId: 'drain-1' });
  c.onOpen = () => c.create(4, null);
  c.onProtocol = (t, m) => { if (t === 'error') errs.push(m.message); };
  c.connect();
  await H.flush();
  assert.deepEqual(errs, ['Server draining']);
  assert.equal(relay.rooms.size, 0);
  c.close();
});

// ---------------------------------------------------------------------------
// 4. The asymmetries. Each one is a real divergence the wire map found; each
//    comment names what it breaks at a real party.
// ---------------------------------------------------------------------------

test('asym: prod forwards `data` byte for byte and counts only plain integers', async () => {
  // The relay never re-serialises `data`: what one end wrote is what the other
  // end's parser gets, on a send and on the replayed snapshot, and the 16 KiB cap
  // is counted on those bytes. `to` and `maxClients` are read only when spelled
  // as plain integers. The E2E stub round-trips everything through JSON instead.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: an encoder that spells a count `4.0`
  // creates no room and reaches no peer, one that spells a snapshot longer than
  // JSON.stringify would is refused below the size JS measured, and each parser
  // meets the OTHER language's spelling with nothing in between to normalise it.
  const relay = new Relay();
  const WS = relay.webSocketClass();
  const open = async () => {
    const ws = new WS('ws://relay/');
    const got = [];
    ws.onmessage = (e) => got.push(e.data);
    await Promise.resolve();
    return { ws, got };
  };
  const error = (text) => JSON.parse(text).message;

  const host = await open();
  host.ws.send('{"type":"create","clientId":"h","maxClients":3.0}');
  assert.equal(error(host.got.at(-1)), 'maxClients must be a positive safe integer');
  host.ws.send('{"type":"create","clientId":"h","maxClients":3}');
  const room = JSON.parse(host.got.at(-1)).room;
  const guest = await open();
  guest.ws.send(JSON.stringify({ type: 'join', clientId: 'g', room }));

  // Spellings JSON.stringify never writes, in a key order it would not keep.
  const data = String.raw`{"b":1.0,"a":"\u00e9 ] } ,","n":[1e2,-0]}`;
  guest.ws.send(`{"data":${data},"to":0,"type":"send"}`);
  assert.equal(host.got.at(-1), `{"type":"message","from":1,"data":${data}}`);
  for (const to of ['1.0', '1e0', 'null', '9007199254740992']) {
    host.ws.send(`{"type":"send","to":${to},"data":1}`);
    assert.equal(error(host.got.at(-1)), 'Target peer not found', `to: ${to}`);
  }

  // 20 KB as sent, 10 KB once re-serialised: refused, and the retained bytes
  // are the last ones accepted.
  host.ws.send(`{"type":"set_state","data":${data}}`);
  host.ws.send(`{"type":"set_state","data":[${'1.0,'.repeat(5000)}0]}`);
  assert.equal(error(host.got.at(-1)), 'State too large');
  const late = await open();
  late.ws.send(JSON.stringify({ type: 'join', clientId: 'late', room }));
  assert.equal(late.got.at(-1), `{"type":"state","data":${data}}`);
});

test('asym: a null `to` MEANS something different in each implementation', async () => {
  // encode_send_to ALWAYS emits `to`; NativePartyConnection coerces `to ?? null`;
  // the kit omits the key when `to` is undefined. Prod then reads a present-but-
  // null `to` as an invalid target and answers "Target peer not found"; the E2E
  // stub tests `msg.to != null` and BROADCASTS it instead.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a TV shell that reaches for sendTo with a
  // peer index it doesn't have yet gets an error frame on prod and a silent
  // broadcast in every test — and on the phone, that error frame is
  // session-ending (see the next test).
  const abi = await H.loadAbi();
  const { PartyConnection } = H.kit();

  const cpp = JSON.parse(abi.framing.sendTo('null', '{"type":"ping"}'));
  assert.equal(cpp.to, null, 'C++ emits an explicit null `to`');
  assert.ok('to' in cpp);

  // The kit, same call, on a socket whose send() we capture.
  H.setRelay(new Relay());
  const kitConn = new PartyConnection('ws://relay/', { clientId: 'k' });
  const sentTexts = [];
  kitConn.connect();
  kitConn.ws.readyState = 1;
  kitConn.ws.send = (t) => sentTexts.push(t);
  kitConn.sendTo(undefined, { type: 'ping' });
  assert.ok(!('to' in JSON.parse(sentTexts[0])), 'the kit DROPS the key, which means broadcast');
  kitConn.close();

  // And the two frames get OPPOSITE answers from prod: one is an error, the
  // other is a fan-out to every peer.
  const { relay, host, seen, room } = await bringUpDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'nullto' });
  const phoneMsgs = () => phone.seen.message.length;

  const before = phoneMsgs();
  host.sendTo(null, { type: 'countdown', n: 3 });     // C++ shape: to === null
  assert.equal(phoneMsgs(), before, 'nobody received it');
  assert.equal(seen.protocol.at(-1).type, 'error');
  assert.equal(seen.protocol.at(-1).msg.message, 'Target peer not found');

  host.broadcast({ type: 'countdown', n: 3 });        // the DIFFERENT export
  assert.equal(phoneMsgs(), before + 1, 'the broadcast export reached the phone');
  assert.equal(phone.seen.message.at(-1).type, 'countdown');

  phone.net.disconnect();
  host.close();
});

test('asym: prod answers a send to a vanished slot with an error, and a joined phone reads it as display-gone', async () => {
  // Phones PING slot 0 at 1 Hz, so any window where the display's socket is
  // gone (a TV on Home, a tab asleep, a network blip) produces exactly this
  // frame. Inside the Paper Balloon shell an 'error' status other than 'Room not
  // found'/'Room is full' maps to endSession('game_ended') and the launcher
  // tears the WebView down — so a JOINED phone must route this one to
  // display_gone (the waiting overlay), never to error. Structurally
  // unreachable in E2E: the stub has no such error at all.
  const { relay, host, room } = await bringUpDisplay();
  const { net, seen: pseen } = await bringUpPhone(relay, room);

  // The display's socket goes away.
  host.close();
  assert.equal(relay.rooms.get(room).members[0].ws, undefined, 'slot 0 is vacant but the room lives');

  // The phone's next 1 Hz PING targets slot 0.
  const before = relay.log.length;
  net.party.sendTo(0, { type: 'ping', t: 1 });
  assert.ok(relay.log.slice(before).some((e) => e.dir === 's2c' && e.text.includes('Target peer not found')),
    'prod answered with an error frame');
  assert.equal(pseen.status.some((s) => s.s === 'error'), false, 'nothing session-ending reached the phone');
  assert.equal(pseen.status.at(-1).s, 'display_gone');

  net.disconnect();
});

test('asym: peer indices grow past maxClients, and both decoders must cope', async () => {
  // Prod counts LIVE clients against maxClients and pushes new joiners to
  // members.length, so indices grow monotonically past the cap after churn.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a lobby that has seen a few players come
  // and go hands the next phone index 5, 6, 7... A display keying colour slots or
  // roster arrays by peerIndex-as-array-index reads undefined and seats a
  // nameless ghost.
  const abi = await H.loadAbi();
  const { relay, room } = await bringUpDisplay({}, { maxClients: 4 });

  const indices = [];
  for (let i = 0; i < 6; i++) {
    const { net, seen } = await bringUpPhone(relay, room, { name: 'P' + i, clientKey: 'churn-' + i });
    indices.push(seen.joined[0]);
    net.disconnect();            // frees the cap, keeps the slot allocated
    await H.flush();
  }
  assert.deepEqual(indices, [1, 2, 3, 4, 5, 6], 'indices grow past maxClients=4');

  // Both decoders read the high index the same way.
  const frame = '{"type":"joined","room":"ABCD","index":6,"peers":[0,1,2,3,4,5]}';
  assert.equal(JSON.parse(abi.framing.classify(frame)).msg.index, 6);
  assert.equal(routeThroughKit(frame).msg.index, 6);
});

test('asym: a returning owner can be told the room is full', async () => {
  // A disconnect frees a place, so by the time the original owner comes back the
  // room may have re-filled — first-come-first-served, no priority for the prior
  // owner.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: the phone shows "Room is full" on a
  // reconnect the player believes is theirs. It is one of only two error strings
  // the Paper Balloon shell survives, which is not an accident — but nothing in
  // this repo ever produced it before this test.
  const { relay, room } = await bringUpDisplay({}, { maxClients: 2 });
  const a = await bringUpPhone(relay, room, { name: 'A', clientKey: 'own-A' });
  assert.deepEqual(a.seen.joined, [1]);
  a.net.disconnect();                       // frees the one non-host seat
  await H.flush();

  const b = await bringUpPhone(relay, room, { name: 'B', clientKey: 'own-B' });
  assert.deepEqual(b.seen.joined, [2], 'the freed cap went to a new joiner');

  const back = await bringUpPhone(relay, room, { name: 'A', clientKey: 'own-A' });
  assert.deepEqual(back.seen.joined, [], 'the returning owner never got joined');
  assert.equal(back.seen.status.find((s) => s.s === 'error').info, 'Room is full');

  b.net.disconnect();
  await H.flush();
  back.net.retry();
  await H.flush();
  assert.deepEqual(back.seen.joined, [1], 'Reconnect after a refusal can reclaim the freed seat');
});

test('asym: a newcomer the freed cap let in takes over the reserved seat', async () => {
  // The other side of the test above. Prod's cap counts LIVE sockets, while the
  // display counts SEATS and keeps a dropped racer's seat reserved until the
  // lobby — so mid-race a newcomer can be in the room with no seat to give.
  //
  // WHAT THIS BREAKS AT A REAL PARTY if it regresses: the newcomer's phone sits
  // on "joining" forever, AND holds the freed socket, so the dropped racer's
  // own rejoin is answered "Room is full".
  const rekeys = [];
  const { relay, net, room } = await bringUpRealDisplay({}, {
    onPlayerRekey: ({ oldId, newId }) => rekeys.push({ oldId, newId }),
  });
  const phones = [];
  for (const k of ['A', 'B', 'C', 'D']) phones.push(await bringUpPhone(relay, room, { name: k, clientKey: 'to-' + k }));
  for (const phase of ['countdown', 'playing']) net.flow.transitionTo(phase);
  await H.flush();

  const dIndex = phones[3].net.peerIndex;
  phones[3].net.disconnect();   // D's socket closes; the seat stays reserved
  await H.flush();
  assert.equal(net.flow.isDisconnected(dIndex), true, 'premise: D dropped and is reserved');

  const eve = await bringUpPhone(relay, room, { name: 'Eve', clientKey: 'to-E' });
  assert.equal(eve.seen.joined.length, 1, 'the relay let the newcomer in through the freed socket');
  assert.deepEqual(rekeys, [{ oldId: dIndex, newId: eve.net.peerIndex }],
    "the newcomer's HELLO moved D's reserved seat onto it, car included");
  const me = lastLobby(eve).players.find((p) => p.peerIndex === eve.net.peerIndex);
  assert.ok(me && me.connected && me.name === 'Eve', 'Eve is seated, connected, under her own name');
  assert.ok(!lastLobby(eve).players.some((p) => p.peerIndex === dIndex), "D's old seat is gone");

  for (const p of [...phones.slice(0, 3), eve]) p.net.disconnect();
});

test('asym: replacing a live socket fires NO peer_joined, so phones never re-HELLO', async () => {
  // Prod broadcasts peer_joined only when the slot had no live socket. The E2E
  // stub fires it unconditionally.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: the display's crash-recovery path replaces
  // its own still-live socket. On prod the phones see nothing, so
  // controller/Net.js's peer_joined-0 re-HELLO never runs, and a display that lost its
  // roster (a reload) never recovers anyone's name — every seat shows blank.
  const { relay, room } = await bringUpDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'p' });
  const before = phone.seen.message.length;

  // Same clientId, new socket: prod REPLACES the live one.
  const { NativePartyConnection } = await H.displayAdapters();
  const replacement = new NativePartyConnection('ws://relay/', { clientId: 'host-1' });
  const seen2 = [];
  replacement.onOpen = () => replacement.join(room);
  replacement.onProtocol = (t, m) => seen2.push({ t, m });
  replacement.connect();
  await H.flush();

  assert.equal(seen2.find((e) => e.t === 'joined').m.index, 0, 'the replacement took slot 0');
  const sawPeerJoined = phone.seen.status.some((s) => s.s === 'display_gone')
    || phone.seen.message.length !== before;
  assert.equal(sawPeerJoined, false, 'the phone saw NOTHING — no peer_joined, no peer_left');

  // ...and therefore sent no HELLO. The display's roster stays empty.
  const hellos = relay.log.filter((e) => e.dir === 'c2s' && e.text.includes('"hello"'));
  assert.equal(hellos.length, 1, 'exactly the join-time HELLO, never a re-introduction');
});

test('asym: prod does NOT drop an application-idle socket — only one that stops answering', async () => {
  // The relay's ten-second keepalive reads like "a quiet phone is dropped in ten
  // seconds". It is not: the relay PINGS a socket it has not heard from in five
  // and drops it only if nothing comes back in another five, and browsers answer
  // inside the network stack — no page JS, no timers, so backgrounding a tab
  // cannot stop it.
  //
  // WHAT THIS MEANS AT A REAL PARTY: the relay reports a locked, backgrounded or
  // Wi-Fi-parked phone as PRESENT, for as long as its socket survives. peer_left
  // is not a silence detector — and peer_left is now the display's ONLY presence
  // signal, so this is the exact shape of what that costs. It is the accepted
  // price of a single authority: the display's own 3 s window disagreed with the
  // relay's cap (which counts live sockets), and a seat dropped here still filled
  // a slot, so its reconnect QR was answered "Room is full". What keeps a pocketed
  // phone from holding a seat is the phone itself: controller/Net.js suspend()
  // closes the link on background. A shell that skips THAT will show ghosts.
  //
  // The E2E stub never times out at all, so neither half of this was ever
  // exercised; the previous version of this test asserted the OPPOSITE of what
  // prod does, and the model happily agreed with it.
  const { relay, host, seen, room } = await bringUpDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'idle-1' });
  const phoneWs = relay.rooms.get(room).members[1].ws;

  // A full minute of total application silence from BOTH ends. Nothing is
  // dropped.
  relay.tick(60_000);
  assert.equal(seen.protocol.filter((p) => p.type === 'peer_left').length, 0,
    'the relay never declared the silent phone gone');
  assert.equal(phoneWs.readyState, 1, 'its socket is still open');
  assert.ok(phoneWs._pingsSent >= 5, `and it was pinged along the way (${phoneWs._pingsSent})`);
  assert.deepEqual(phone.seen.status.filter((s) => s.s === 'reconnecting'), [],
    'the phone saw nothing at all');

  // Now the phone stops answering at the PROTOCOL level, which is what a dead
  // peer looks like: airplane mode, a killed app, a router that ate the flow.
  phoneWs.autoPong = false;
  relay.tick(60_000 + 10_000);
  const left = seen.protocol.find((p) => p.type === 'peer_left');
  assert.ok(left, 'THAT is the socket the relay closes, and the display gets a real peer_left');
  assert.equal(left.msg.index, 1);
  // The phone is told nothing by the protocol — its SOCKET simply closes with a
  // non-4000/4001 code, which is the ordinary reconnect path. So a relay-initiated
  // idle drop and a real network failure are indistinguishable to the phone, which
  // is correct: they are the same event.
  assert.deepEqual(phone.seen.status.at(-1), { s: 'reconnecting', info: { attempt: 1, max: 5 } });
  host.close();
});

test('asym: the hostless grace is the most likely real-party ending and has no E2E coverage', async () => {
  // The display vanishes and does not come back; ~2 minutes later
  // the relay tears the room down and 4001s everyone. The E2E stub deletes a room
  // only once it is fully empty, so it can never produce this.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: this is how most parties actually end (the
  // TV is switched off), and it is the path that must land phones on the
  // party-over overlay rather than in a reconnect loop.
  const { relay, host, room } = await bringUpDisplay({ hostGraceMs: 120_000 });
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'grace-1' });

  host.close();                       // the TV goes away, WITHOUT close_room
  assert.ok(relay.rooms.has(room), 'the room outlives the host, for now');
  assert.equal(phone.seen.status.at(-1).s, 'display_gone', 'the phone saw peer_left(0)');

  // Two minutes of the phone doing exactly what it does: pinging slot 0 at 1 Hz.
  // (Its socket would survive the wait either way — the relay's idle timeout is
  // protocol-level, see the keepalive test above. The pings are the phone's own
  // liveness signal to the DISPLAY, and here they are what makes the grace
  // observable at all.)
  for (let t = 1000; t < 120_000; t += 1000) {
    relay.tick(t);
    phone.net.send('ping', { t });
  }
  assert.ok(relay.rooms.has(room), 'still alive at 119 s');
  relay.tick(120_000);
  assert.equal(relay.rooms.has(room), false, 'the grace expired and the room is gone');

  // The phone got a 4001, which is TERMINAL — no auto-reconnect.
  assert.equal(phone.seen.status.at(-1).s, 'room_closed');

  // AND — the finding this test exists for. Every one of those 119 pings targeted
  // a vacant slot 0, so prod answered every one with "Target peer not found".
  // Read as an error, the Paper Balloon shell ended the session about one second
  // after the TV went away and the grace was dead code from the phone's side;
  // the phone reads it as display-gone, so the whole grace is spent waiting.
  // Neither the E2E stub nor any corpus can produce this.
  assert.equal(phone.seen.status.filter((s) => s.s === 'error').length, 0,
    'no session-ending error in two minutes of grace');
  assert.equal(phone.seen.status.filter((s) => s.s === 'display_gone').length, 120,
    'peer_left(0) and every unanswered ping read as the big screen being away');
});

test('wire: a TV that goes to the background keeps its room, and the phone waits it out', async () => {
  // The TV shells' Home (ttp_net_on_background_json): a seated room detaches
  // WITHOUT close_room, and the return dials the same code as slot 0. Driven
  // here through the web display's performers for the same walk, against the
  // modelled relay and a real phone.
  const { relay, net, room } = await bringUpRealDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'bg-1' });
  const seat = phone.net.peerIndex;
  // The display's OWN module instance — the walk reads the room's net state.
  const { loadNativeRuntime } = await import(require('node:url')
    .pathToFileURL(path.join(H.ROOT, 'public/display/nativeRuntime.js')).href);
  const background = (await loadNativeRuntime()).cwrap('ttp_net_on_background_json', 'string', ['number']);

  net._walk(net.flow.runWalk(() => background(net.flow.handle)));
  await H.flush();
  assert.ok(relay.rooms.has(room), 'no close_room: the relay holds the room');
  assert.equal(phone.seen.status.at(-1).s, 'display_gone', 'the phone saw peer_left(0)');
  phone.net.party.sendTo(0, { type: 'ping', t: 1 });
  assert.equal(phone.seen.status.at(-1).s, 'display_gone', 'a ping into the gap is still display-gone');

  net._connect();   // the return: the shells redial through the ordinary connect
  await H.flush();
  assert.equal(net.roomCode, room, 'the same room, rejoined');
  assert.equal(phone.seen.status.some((s) => s.s === 'error' || s.s === 'room_closed'), false,
    'nothing ended the phone\'s session');
  const me = lastLobby(phone).players.find((p) => p.peerIndex === seat);
  assert.ok(me && me.connected && me.name === 'Ada', 'the seat survived the absence, name and all');

  phone.net.disconnect();
});

test('asym: a terminal close RESETS the C++ adapter\'s attempt counter, unlike the kit', async () => {
  // NativePartyConnection._applyClose writes `this.reconnectAttempt = o.closeAttempt`
  // unconditionally, and close_outcome returns closeAttempt 0 for 4000/4001. The
  // kit returns early and leaves reconnectAttempt untouched. The framing corpus
  // records the onClose ARGUMENTS, not the field, so it is blind to this.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: nothing today, because every terminal close
  // is followed by a brand-new connection object. A future reconnectNow() after a
  // 4000 would silently get a fresh 5-attempt budget on a socket that was evicted
  // for cause. Pinned as CURRENT behaviour so the divergence is a decision, not a
  // surprise.
  const { PartyConnection } = H.kit();
  const { NativePartyConnection } = await H.displayAdapters();
  H.setRelay(new Relay());

  for (const [label, Ctor] of [['kit', PartyConnection], ['native', NativePartyConnection]]) {
    const c = new Ctor('ws://relay/', { clientId: 'x' });
    c.onClose = () => {};
    c.connect();
    c.reconnectAttempt = 3;                       // three failed retries so far
    c.ws.onclose({ code: CLOSE_REPLACED });
    if (label === 'kit') assert.equal(c.reconnectAttempt, 3, 'the kit leaves the counter alone');
    else assert.equal(c.reconnectAttempt, 0, 'the adapter resets it to 0');
    c.close();
  }

  // The onClose ARGUMENTS — the thing the corpus does pin — are identical.
  const abi = await H.loadAbi();
  const o = JSON.parse(abi.framing.closeOutcome(1, CLOSE_ROOM_CLOSED, 3, 5, 1));
  assert.equal(o.closeAttempt, 0);
  assert.equal(o.closeMax, 0);
  assert.deepEqual(o.meta, { roomClosed: true });
  assert.equal(o.stopReconnect, true);
});

test('asym: setState(undefined) means "clear the state" in C++ and "error" in the kit', async () => {
  // NativePartyConnection coerces `data ?? null`, so setState(undefined) puts
  // {"data":null} on the wire. Prod RETAINS null as a cleared-state signal and
  // pushes it to every peer. The kit drops the key entirely and gets
  // "State data is required".
  //
  // WHAT THIS BREAKS AT A REAL PARTY: a TV shell that clears the lobby by passing
  // undefined silently publishes `null` to every phone, whose onState handler
  // does `if (data && data.type)` and ignores it — so the roster freezes at its
  // last value instead of erroring visibly.
  const { relay, host, room } = await bringUpDisplay();
  const phone = await bringUpPhone(relay, room, { name: 'Ada', clientKey: 'st-1' });

  host.setState({ type: 'lobby_update', players: [] });
  assert.ok(phone.seen.message.find((m) => m.type === 'lobby_update'));

  const before = phone.seen.message.length;
  host.setState(undefined);
  assert.equal(relay.rooms.get(room).state, null, 'prod retained an explicit null');
  assert.equal(phone.seen.message.length, before, 'the phone ignored it (no `.type`)');

  // The kit, same call, gets an error instead.
  const { PartyConnection } = H.kit();
  const kitHost = new PartyConnection('ws://relay/', { clientId: 'kit-host' });
  const kitErrs = [];
  kitHost.onOpen = () => kitHost.create(4, undefined);
  kitHost.onProtocol = (t, m) => { if (t === 'error') kitErrs.push(m.message); };
  kitHost.connect();
  await H.flush();
  kitHost.setState(undefined);
  assert.deepEqual(kitErrs, ['State data is required']);
});

// ---------------------------------------------------------------------------
// 5. The parsers are not the same parser, and C++'s is the display's.
// ---------------------------------------------------------------------------

test('asym: C++ json::parse accepts frames JSON.parse rejects, with different values', async () => {
  // NativePartyConnection hands ttp_framing_classify the RAW socket text
  // DELIBERATELY, so C++'s parser semantics ARE the display's parser semantics.
  // Where the kit drops a malformed frame, C++ accepts it — sometimes with a
  // different value.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: nothing MALFORMED comes from the relay,
  // which refuses a frame that is not valid JSON. But it forwards a peer's `data`
  // as the peer wrote it, so every valid spelling below reaches this parser
  // untouched, and the malformed ones matter for anything else that can reach
  // the socket (a proxy). The divergence is SILENT: the display acts on a value
  // no other implementation would have produced.
  const abi = await H.loadAbi();
  const cls = (t) => JSON.parse(abi.framing.classify(t));
  const kitDrops = (t) => routeThroughKit(t).route === 'none';

  // 1. Trailing bytes after the value.
  const trailing = '{"type":"peer_left","index":3}garbage';
  assert.ok(kitDrops(trailing), 'the kit drops it (JSON.parse throws)');
  assert.equal(cls(trailing).route, 'protocol');
  assert.equal(cls(trailing).msg.index, 3, 'C++ ACCEPTS it and acts on it');

  // 2. Leading '+' and multi-dot numbers: `1.2.3` parses as 1.2.
  const weird = '{"type":"peer_left","index":1.2.3}';
  assert.ok(kitDrops(weird));
  assert.equal(cls(weird).msg.index, 1.2, 'C++ reads 1.2.3 as 1.2');
  assert.equal(cls('{"type":"peer_left","index":+7}').msg.index, 7, 'C++ accepts a leading +');

  // 3. Raw control characters inside a string (a literal 0x01, unescaped).
  const CTL = String.fromCharCode(1);
  const rawCtl = `{"type":"error","message":"a${CTL}b"}`;
  assert.ok(kitDrops(rawCtl), 'JSON.parse rejects an unescaped control char');
  assert.equal(cls(rawCtl).msg.message, `a${CTL}b`, 'C++ accepts it verbatim');

  // 4. Duplicate keys: BOTH parsers take the LAST now. Value::set gained JS
  // assignment semantics (2026-07-31, replace-in-place), so C++'s parser
  // collapses a hostile duplicate at parse time exactly as JSON.parse does.
  // This used to be the sharpest edge in the file: ONE frame yielded TWO
  // different values on the same display, depending on whether C++ EXTRACTED
  // the field (first won) or PASSED THE OBJECT THROUGH to JSON.parse (last
  // won). Both routes agree with each other and with the kit now.
  const dup = '{"type":"message","from":1,"from":2,"data":{"type":"ping"}}';
  assert.equal(routeThroughKit(dup).from, 2, 'JSON.parse: last wins');
  assert.equal(cls(dup).from, 2, 'C++: last wins too');

  const dupProto = '{"type":"peer_left","index":1,"index":2}';
  const raw = abi.framing.classify(dupProto);
  assert.equal((raw.match(/"index"/g) || []).length, 1,
    `the duplicate collapses at the C++ parse: ${raw}`);
  assert.equal(cls(dupProto).msg.index, 2, 'passed through: same last-wins value');
  assert.equal(routeThroughKit(dupProto).msg.index, 2, '...which is what the kit says too');
});

test('asym: numbers cross the boundary in shortest form, both directions', async () => {
  // canonical_stringify uses double-conversion's EcmaScriptConverter::ToShortest,
  // which IS JSON.stringify's algorithm — so every finite double round-trips
  // byte-identically. The gap is the non-finites: canonical_stringify emits bare
  // NaN/Infinity (invalid JSON) where JSON.stringify emits null.
  //
  // WHAT THIS BREAKS AT A REAL PARTY: outbound, nothing today — JS stringifies
  // first, so no non-finite reaches a Value::Num the display SENDS. Inbound it is
  // reachable: the relay forwards a peer's `1e400` as written, C++ reads it as
  // Infinity, and ttp_framing_classify answers text no JSON parser accepts. A TV
  // shell building a Value directly would likewise put an unparseable frame on
  // the relay, and scripts/gen-json-number-corpus.mjs explicitly excludes
  // non-finites, so nothing tests it in either direction. This pins the finite
  // half and names the hole.
  const abi = await H.loadAbi();
  const NUMBERS = [
    0, -0, 1, -1, 0.1, 1e-7, 1e21, 1e-21, 5e-324, 1.7976931348623157e308,
    1234567890123, 0.30000000000000004, 123.456, -9007199254740991, 9007199254740991,
  ];
  for (const n of NUMBERS) {
    const text = abi.framing.sendTo(JSON.stringify(n), JSON.stringify({ v: n }));
    const want = `{"data":{"v":${JSON.stringify(n)}},"to":${JSON.stringify(n)},"type":"send"}`;
    assert.equal(text, want, `shortest form for ${n}`);
    // ...and back through the kit's parser, bit-identical.
    assert.equal(Object.is(JSON.parse(text).data.v, Object.is(n, -0) ? 0 : n), true, `round trip for ${n}`);
  }
  // -0 is the one value JSON cannot carry: JSON.stringify(-0) is "0" on both
  // sides, so it is a shared limitation rather than a divergence.
  assert.equal(JSON.stringify(-0), '0');
});

// ---------------------------------------------------------------------------
// 6. CONTROL: the only game-vocabulary message that becomes typed C++ state.
// ---------------------------------------------------------------------------

test('wire: a real phone\'s CONTROL reaches the sim through the real marshalling rules', async () => {
  // ttp::protocol is a constant TABLE, not a parser — nothing in C++ decodes
  // hello/set_car/select_mode/lobby_update. CONTROL is the exception, and the
  // rules that turn a wire object into (mask, s, b, u) live in
  // public/display/NativeRaceSession.js:127-134, i.e. in the shell the
  // architecture says may contain no logic. Three TV shells will each re-derive
  // them from nothing, and there is no fixture to check them against — so this
  // drives the REAL adapter with the REAL phone's samples.
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(ROOT, 'public/display/NativeRaceSession.js')).href);
  await mod.init();
  const { InputGate } = await H.controllerModules();

  const session = new mod.NativeRaceSession(
    [{ peerIndex: 0 }], { trackId: 'tidepool', seed: 1, totalLaps: 3 });
  session.startBare();
  const car = () => session.getSnapshot().cars.find((c) => String(c.id) === '0');

  // The exact object ControllerNet.sendControl puts on the wire. `steerInput` is
  // the sim's copy of it (the snapshot's `steer` is the rendered wheel angle).
  const wireMsg = (s, b, u) => ({ s, b, u, type: 'control' });

  session.processInput(0, wireMsg(0.5, 0, 0));
  session.update(16);
  assert.equal(car().steerInput, 0.5, 'steer crossed as a double, not a rounded string');

  // `b` may be a BOOLEAN — a rule that exists only in the shell, nowhere in the
  // protocol table, and that three TV shells will each have to rediscover.
  session.processInput(0, { b: true, type: 'control' });
  session.update(16);
  assert.equal(car().brake, 1, 'typeof m.b === "boolean" -> +m.b');
  session.processInput(0, { b: false, type: 'control' });
  session.update(16);
  assert.equal(car().brake, 0, '...and false is 0, not "absent"');

  // ABSENT fields leave the car untouched (the mask bits), which is exactly what
  // makes the phone's gate safe: a filtered field is not a zeroed field. Get this
  // wrong in a shell and every gated sample slams the wheel straight.
  session.processInput(0, wireMsg(0.75, 0, 0));
  session.update(16);
  session.processInput(0, { u: 1, type: 'control' });
  session.update(16);
  assert.equal(car().steerInput, 0.75, 'an absent `s` did NOT reset steering to 0');

  // A non-numeric `s` is NOT marshalled at all (mask bit stays clear), so a shell
  // that stringified its samples would silently freeze every wheel rather than
  // erroring. Pinned because a string is exactly what a naive port produces.
  session.processInput(0, { s: '0.1', type: 'control' });
  session.update(16);
  assert.equal(car().steerInput, 0.75, 'a stringified steer is dropped, not coerced');

  // The sim clamps, the wire does not. Both halves of that matter: a phone
  // sending 5 must not drive at 5x lock, and the display must not pre-clamp and
  // hide a broken sender.
  session.processInput(0, wireMsg(5, 5, 0));
  session.update(16);
  assert.equal(car().steerInput, 1, 'steer clamps to [-1, 1] IN THE SIM');
  assert.equal(car().brake, 1, 'brake clamps to [0, 1]');

  // Full double precision survives the boundary — the controller sends {s,b,u}
  // verbatim and nothing rounds on the wire, so the phone's gate threshold and
  // the sim's value are the same number.
  const gate = new InputGate();
  const sample = { s: 0.123456789, b: 0, u: 0 };
  assert.equal(gate.decide(sample, 0, 0), 'change');
  gate.markSent(sample, 0);
  session.processInput(0, { ...sample, type: 'control' });
  session.update(16);
  assert.equal(car().steerInput, 0.123456789, 'full double precision survives');

  // `u`'s wrap at 256 is NOT observable here — Game::processInput only sets
  // wantUse, which does nothing without a held item, and no ABI export surfaces
  // useSeq. It is asserted where it IS observable: the fastlane's applied-payload
  // stream (tests/wire-fastlane.test.js), which is also the only place the wrap
  // actually crosses a language boundary.

  session.dispose();
});

test('phone: joining a room drops the clientIds of other rooms and keeps its own', async () => {
  const { ControllerNet } = await H.controllerModules();
  globalThis.localStorage.clear();
  globalThis.localStorage.setItem('clientId_OLD1', 'old-1');
  globalThis.localStorage.setItem('clientId_OLD2', 'old-2');
  globalThis.localStorage.setItem('clientId_ROOM', 'phone-1');
  globalThis.localStorage.setItem('tinytrack_other', 'kept');
  globalThis.location.pathname = '/ROOM';
  globalThis.location.search = '';
  globalThis.location.hash = '';

  const net = new ControllerNet({});

  assert.equal(net.clientId, 'phone-1', 'a reload in the same room keeps the seat');
  assert.deepEqual(
    [...globalThis.localStorage._store.keys()].sort(),
    ['clientId_ROOM', 'tinytrack_other'],
  );
});
