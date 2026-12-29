// A HEADLESS PHONE: the controller's half of the wire, as a Node client.
//
// It exists because the tvOS shell has a gap nothing else in the tree can see.
// `tests/wire-compat/` drives the SHIPPED WASM through the display's own JS
// adapters against the real JS controller — that covers the C++ and the phone,
// and it is the permanent gate for both. What it cannot cover is a SWIFT shell:
// PartyNet, the room lifecycle it performs, and the payloads it composes are not
// on that path at all, and the frozen session corpus replays recorded JS rather
// than a live peer.
//
// So this is deliberately NOT a second implementation of the controller. It
// speaks the vocabulary out of the protocol manifest (never a literal), sends
// what `public/controller/Net.js` sends, and reads only what
// `public/controller/main.js` reads. Everything it asserts is a fact about the
// DISPLAY under test, never about itself.
//
// It talks to a REAL relay, because the thing being tested is a real socket
// against a real room machine on real hardware. The stub in `tests/e2e/` is
// deliberately permissive and would not reproduce the frames that break a party.

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/// The message vocabulary, read from the same manifest the shells read. A
/// literal here would be a fourth copy of the fact `protocol.js` exists to be
/// the only source of.
export async function loadProtocol() {
  const mod = await import(join(ROOT, 'public/display/engine/native/ttp_runtime.mjs'));
  const M = await mod.default();
  return JSON.parse(M.cwrap('ttp_protocol_manifest_json', 'string', [])());
}

// Match ControllerNet.connect. The relay uses the room path and the QR's
// optional instance pin to route the socket before it sees the join frame.
export function phoneRelayURL(base, room, url) {
  const path = base + '/' + encodeURIComponent(room);
  if (!url) return path;
  const qr = new URL(url);
  if (qr.pathname.split('/').find(Boolean) !== room) throw new Error('QR and logged room disagree');
  let instance = qr.hash.slice(1);
  if (!instance) return path;
  try { instance = decodeURIComponent(instance); } catch { /* use the raw pin, like ControllerNet */ }
  return path + '?instance=' + encodeURIComponent(instance);
}

// The host has seen the room leave the lobby. Both seats must already be
// racing, and each phone needs its own direct messages as well as the snapshot.
export async function checkRaceStart(host, guest, check) {
  const phones = [host, guest];
  const roster = host.snapshot.players || [];
  check('both racers are marked in-race',
    phones.every(phone => roster.some(p => p.peerIndex === phone.peerIndex && p.inRace)),
    JSON.stringify(roster.map(p => ({ n: p.name, inRace: p.inRace }))));
  const racing = await Promise.all(phones.map(phone => phone.checkCountdown(check)));
  return racing.every(Boolean);
}

export class Phone {
  constructor(proto, { name = 'Probe', relay = null } = {}) {
    this.proto = proto;
    this.name = name;
    this.relayURL = relay || proto.RELAY_URL;
    this.clientId = 'phone-' + Math.random().toString(36).slice(2);
    this.peerIndex = null;
    this.snapshot = null;        // the retained host snapshot (LOBBY_UPDATE)
    this.chooser = null;         // cars/colors/tracks: the CHOOSER the display answers HELLO with
    this.fromDisplay = [];       // every direct message the display sent us
    this.relayErrors = [];
    this.closed = null;          // {code} once the socket closes
    this.displayAway = false;    // between the display's peer_left and its return
    this._waiters = [];
  }

  async join(room, { url, timeout = 10000 } = {}) {
    this.room = room;
    this.ws = new WebSocket(phoneRelayURL(this.relayURL, room, url));
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('relay connect timed out')), timeout);
      this.ws.onopen = () => { clearTimeout(timer); res(); };
      this.ws.onerror = () => { clearTimeout(timer); rej(new Error(`cannot reach ${this.relayURL}`)); };
    });
    this.ws.onclose = (ev) => { this.closed = { code: ev.code }; this._pump(); };
    this.ws.onmessage = (ev) => this._onText(ev.data);
    this._send({ type: 'join', clientId: this.clientId, room });
    await this.waitFor(() => this.peerIndex != null || this.relayErrors.length,
      'join to be answered', timeout);
    if (this.peerIndex == null) throw new Error(`${this.name} could not join ${room}: ${this.relayErrors.join(', ')}`);
  }

  /// The HELLO handshake. `rejoinToken` is passed through as given (including
  /// `undefined`, which drops the key), so a harness can send the shapes a real
  /// phone would not. Only an integer claims a seat — see `session.h`.
  hello(rejoinToken) {
    const msg = { type: this.proto.MSG.HELLO, name: this.name };
    if (rejoinToken !== undefined) msg.rejoinToken = rejoinToken;
    this.sendToDisplay(msg);
  }

  setCar(carIndex, colorIndex) {
    this.sendToDisplay({ type: this.proto.MSG.SET_CAR, carIndex, colorIndex });
  }

  setReady(ready) {
    this.sendToDisplay({ type: this.proto.MSG.SET_READY, ready });
  }

  selectMode(payload) {
    this.sendToDisplay({ type: this.proto.MSG.SELECT_MODE, ...payload });
  }

  startGame() {
    this.sendToDisplay({ type: this.proto.MSG.START_GAME });
  }

  // The room commits to COUNTDOWN before the TV has painted the grid. A cold
  // driver can take most of the launch to do that. Check the actual messages
  // by GO, with a single deadline for the whole launch.
  async checkCountdown(check) {
    let racing = true;
    try {
      await this.waitFor(() => this.snapshot.roomState === 'playing', 'the countdown to reach GO', 28000);
    } catch { racing = false; }
    const beats = this.received(this.proto.MSG.COUNTDOWN).map(m => m.n);
    const seconds = this.proto.COUNTDOWN_SECONDS;
    // Zero is the phone's GO buzz. It is sent before the playing snapshot.
    const complete = beats.length === seconds + 1 && beats.every((n, i) => n === seconds - i);
    check(`${this.name} receives every countdown beat through GO`, complete, JSON.stringify(beats));
    check(`${this.name} enters the race`, racing, `roomState=${this.snapshot.roomState}`);
    return racing;
  }

  /// One steering sample: `s` steer (-1..1), `b` brake, `u` a rising counter the
  /// display's gate reads. The real controller sends these through `InputGate`,
  /// which drops samples the display already holds — that gating is the PHONE's
  /// and is covered by `tests/wire-fastlane.test.js`, so nothing here reproduces
  /// it. This is the raw wire shape, sent every time.
  control({ s = 0, b = 0 } = {}) {
    this._u = (this._u ?? 0) + 1;
    this.sendToDisplay({ type: this.proto.MSG.CONTROL, s, b, u: this._u });
  }

  /// Hold the wheel for `ms`, sampling at roughly the controller's own rate.
  /// `steer` may be a function of elapsed time, so a caller can weave.
  async drive(ms, steer = () => 0) {
    const started = Date.now();
    this._driving = true;
    while (this._driving && Date.now() - started < ms) {
      this.control({ s: steer(Date.now() - started) });
      await new Promise((r) => setTimeout(r, 40));   // ~25 Hz, the real cadence
    }
  }

  stopDriving() { this._driving = false; }

  sendToDisplay(data) { this._send({ type: 'send', to: 0, data }); }

  /// Our own seat in the display's roster, or null while unseated.
  get seat() {
    return (this.snapshot?.players || []).find((p) => p.peerIndex === this.peerIndex) || null;
  }

  /// Every direct message of one type the display has sent us.
  received(type) { return this.fromDisplay.filter((m) => m?.type === type); }

  /// Resolve once `pred()` is true, else throw. Every wait in a check should go
  /// through this rather than a sleep: a fixed delay either flakes on a cold
  /// Metal shader compile or pads every run to the worst case.
  waitFor(pred, what, timeout = 10000) {
    return new Promise((res, rej) => {
      const w = { pred, res, rej, what };
      w.timer = setTimeout(() => {
        this._waiters = this._waiters.filter((x) => x !== w);
        rej(new Error(`timed out waiting for ${what}`));
      }, timeout);
      this._waiters.push(w);
      this._pump();
    });
  }

  close() { try { this.ws?.close(); } catch { /* already gone */ } }

  _send(obj) { this.ws.send(JSON.stringify(obj)); }

  _onText(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    switch (m.type) {
      case 'joined':
        this.peerIndex = m.index;
        this.url = m.url;
        this.displayAway = !m.peers.includes(0);
        break;
      case 'state':
        // The retained host snapshot: replayed right after `joined` and pushed
        // live on every change. It is the ONLY roster message a phone gets.
        this.snapshot = m.data;
        break;
      case 'message':
        if (m.from === 0) {
          this.fromDisplay.push(m.data);
          if (m.data?.type === this.proto.MSG.CHOOSER) this.chooser = m.data;
        }
        break;
      case 'error':
        this.relayErrors.push(m.message);
        break;
      case 'peer_left':
      case 'peer_joined':
        if (m.index === 0) this.displayAway = m.type === 'peer_left';
        break;
      default:
        break;
    }
    this._pump();
  }

  _pump() {
    for (const w of [...this._waiters]) {
      let ok = false;
      try { ok = w.pred(); } catch { /* a predicate that throws is simply not ready yet */ }
      if (!ok) continue;
      clearTimeout(w.timer);
      this._waiters = this._waiters.filter((x) => x !== w);
      w.res();
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/// Home during a race: `leave` and `comeBack` drive the TV. The phone's socket
/// stays open throughout, so a display it hears return is in the same room.
export async function checkLeavingMidRace(phone, check, leave, comeBack) {
  console.log('\n== the viewer leaves mid-race, and comes back ==');
  let back = true;
  try {
    await leave();
    await phone.waitFor(() => phone.displayAway, 'the display to leave the room', 30000);
    await sleep(5000);
  } catch { back = false; }
  const before = phone.snapshot;
  await comeBack();
  try {
    await phone.waitFor(() => !phone.displayAway && phone.snapshot !== before,
      'the display to rejoin and publish', 45000);
  } catch { back = false; }
  check('the display comes back to the same room', back && phone.closed == null);
  const racing = back && phone.snapshot.roomState === 'playing' && phone.seat?.inRace === true;
  check('the same race is still on', racing,
    `roomState=${phone.snapshot.roomState}, inRace=${phone.seat?.inRace}`);
  return racing;
}

/// Home in an empty lobby. Somebody may have scanned the code and not joined
/// yet: the relay holds the empty room for a while, and a phone that joins it
/// holds it for longer.
export async function checkEmptyLobby(proto, { room, url }, check, leave, comeBack) {
  await sleep(3000);   // the last peer_left reaches the display; nothing here can observe it
  console.log('\n== the viewer leaves an empty lobby, a phone joins it, and they come back ==');
  await leave();
  await sleep(10000);   // long enough to be gone, short of the relay giving the room up
  const dora = new Phone(proto, { name: 'Dora' });
  let joined = true;
  try {
    await dora.join(room, { url });
  } catch { joined = false; }
  check('a phone can join while the display is away', joined && dora.displayAway,
    dora.relayErrors.join(', '));
  await comeBack();
  try {
    await dora.waitFor(() => !dora.displayAway && dora.seat != null, 'the returning display to seat a phone', 45000);
    dora.hello();
    await dora.waitFor(() => dora.seat?.name === 'Dora', 'the phone to be greeted', 15000);
  } catch { joined = false; }
  check('a phone that joined meanwhile is in the lobby', joined,
    dora.relayErrors.join(', ') || `seat ${JSON.stringify(dora.seat)}`);
  check('the lobby is clean (no stale results board)',
    joined && dora.snapshot?.roomState === 'lobby' && dora.snapshot?.standings == null,
    `roomState=${dora.snapshot?.roomState}, standings=${dora.snapshot?.standings ? 'STALE' : 'null'}`);
  check('the lobby has no ghosts of the old roster',
    joined && (dora.snapshot?.players || []).length === 1,
    `${(dora.snapshot?.players || []).length} seat(s)`);
  dora.close();
}
