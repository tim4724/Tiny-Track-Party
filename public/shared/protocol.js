'use strict';

// ============================================================================
// Tiny Track Party — wire contract shared by display and controllers.
// This file is GAME-SIDE config (not part of the partyplug kit): the relay/STUN
// deployment URLs and this game's message vocabulary live here and are injected
// into the kit at construction. The kit reads none of these globals.
// ============================================================================

// Party-Server relay URL (signaling + game-event fallback).
var RELAY_URL = 'wss://ws.paperballoon.games';
// Dev/test override: the server injects its RELAY_URL env into each page's
// <meta name="relay-url"> (see server/index.js), which also widens the CSP to
// exactly that origin — the E2E suite points pages at its hermetic stub
// (tests/e2e/relay-server.js) this way. Operator-set env only, no client-side
// override. Browser-only; Node imports keep the default.
if (typeof document !== 'undefined') {
  var _relayMeta = document.querySelector('meta[name="relay-url"]');
  if (_relayMeta && _relayMeta.content) RELAY_URL = _relayMeta.content;
}

// STUN server for the WebRTC fastlane to gather server-reflexive candidates so
// cross-network peers connect when host candidates aren't reachable. STUN is
// UDP and not subject to CSP connect-src (browsers ignore the `stun:` scheme
// there). On the same LAN, host candidates work even without STUN.
// VERIFIED 2026-07-29: an eturnal server answers Binding Requests here on both
// A and AAAA (it is STUN ONLY — no TURN relay is configured, so a symmetric NAT
// on both ends still has no path and falls back to the relay).
// The ONLY STUN server, deliberately: no third-party fallback, so no outside
// party sees a player's address. A stun.paperballoon.games outage costs
// cross-network play its fastlane, and input rides the relay instead.
var STUN_URL = 'stun:stun.paperballoon.games:3478';

// Message types carried inside the Party-Server `data` field. Every message is
// a plain object with a `.type` drawn from here.
//
// The controller is a dumb renderer: it holds NO game state or content of its own.
// Almost everything display→controller is the retained room SNAPSHOT (LOBBY_UPDATE
// over set_state) — replayed on every (re)join and pushed on every change, so a
// reconnecting phone recovers its whole state (screen, roster, selection, results)
// from the replay alone. The one thing too big and too static to ride every push
// is the chooser content (cars/colors/tracks): CHOOSER carries it once, in answer
// to a HELLO, and the snapshot names the revision it was composed against. The
// other transient messages: COUNTDOWN (a momentary haptic cue) and ITEM (per-owner,
// changes too often for the blob).
var MSG = {
  // Controller -> Display (intents)
  HELLO: 'hello',               // {name?, rejoinToken?, lastSeat?, chooserRev?, resetActions?, look?, driveId?} sent right after join — rejoinToken claims a dropped seat (cross-device reconnect, from the QR's ?claim=);
                                // driveId is a random page identifier, distinct from the private relay clientId. Only the same page can keep its existing direct channel.
                                // look {carIndex?, skinIndex?, colorIndex?} offers this phone's picks for a new lobby seat only.
                                // lastSeat {room, index}: the seat this phone held in the room it was in before (null: none), which finds it again after the display moved rooms
                                // resetActions: true when the phone starts u/d at zero on a new page or after leaving the room.
                                // chooserRev is the CHOOSER rev this phone holds (null: none), answered with a CHOOSER unless it is the display's
  CONTROL: 'control',           // {s: steer[-1,1], b: brake[0,1], u: ACTION use-counter[0-255, wrapping], h: ACTION held[0|1],
                                //  d: DRIFT tap-counter[0-255, wrapping], seq?: positive integer, afterRelay?: positive integer} — hot path, sensor-rate gated.
                                // Only relay controls carry seq. It counts sends by this page and has no effect on the input mask or either action counter.
                                // After a switch, direct controls name the last relay seq they supersede until the first such input is acknowledged.
                                // `h` is level state: a banana used while it is 1 trails the car and drops when it goes 0.
                                // `d` changes once per TAP of the brake button made while leaning; the PHONE tells a tap from
                                // a held brake (TiltInput.js), and a hold rides `b`. The sim slides the car on a change.
                                // The display derives ttp_process_input's presence MASK from which fields arrived (bit1 s:number,
                                // bit2 b:number-or-boolean, bit4 u:number, bit8 h:number, bit16 d:number); the wire carries no mask. Derive from THIS line, not
                                // from another shell's code. (A C++ seam for this path was measured and refuted — stays JS.)
                                // Absent fields are left UNTOUCHED on the car, which is what makes a partial message safe —
                                // a `u` defaulted to 0 would read as a fresh use-counter and fire the car's held item.
                                // ttp_process_input answers the mask it consumed (-1 = no such car), so a shell bringing this
                                // path up can assert once rather than steer nothing in silence; tests/control-mask.test.js pins both.
  START_GAME: 'start_game',     // host only — starts the race; the display ignores it until every other player is ready (SET_READY)
  RETURN_TO_LOBBY: 'return_to_lobby', // "New game" — host only: abort the race back to the lobby
  PAUSE_GAME: 'pause_game',     // request a pause (any player, mid-countdown/race)
  RESUME_GAME: 'resume_game',   // request resume from the pause overlay
  SET_CAR: 'set_car',           // {carIndex, skinIndex?} — chosen car model in lobby, and which of that car's skins it wears (0, its own livery, when absent or unknown)
  SET_PAINT: 'set_paint',       // {colorIndex} — chosen colour, locked as the car is; one another seat holds is refused (the default
                                //   one is auto-assigned on join)
  SET_READY: 'set_ready',       // {ready} — non-host readiness toggle; gates the host's "Start race" button (START_GAME)
  SELECT_MODE: 'select_mode',   // {mode:'track'|'cup'|'random'|'tour', trackId?, cupId?, randomRaces?} — host's lobby pick: exact track (single race), a cup (4-race Grand Prix), random (a run of drawn tracks: randomRaces=0 endless, else that many races then a podium, default 4), or tour (the World Tour: one drawn track per cup, raced in cup order). EVERY accepted random/tour message deals a fresh draw, identical to the current pick or not — re-tapping the same tile re-rolls. 'track' remains part of the wire protocol. The phone picker shows cups and random modes.
  SERIES_NEXT: 'series_next',   // host only, during a series intermission — start the next race now (the display also auto-advances)
  SET_SOUND: 'set_sound',       // {on} — host only: mute/unmute the display's audio (the TV's own mute button flips the same state); echoed to everyone as the snapshot's soundOn
  SET_FRAME_RATE: 'set_frame_rate', // {half} — host only: Sharp (half the panel rate, a sharper picture) vs Smooth; echoed as the snapshot's frameRate
  PING: 'ping',

  // Display -> all controllers: the retained room snapshot (relay set_state)
  LOBBY_UPDATE: 'lobby_update', // THE room snapshot. { roomState, hostPeerIndex, paused, soundOn, mode, cupId, trackId, randomRaces,
                                //   rtcGrace?: true when the display can keep a live direct driver through a brief relay outage,
                                //   players:[{peerIndex,name,colorIndex,carIndex,skinIndex,connected,ready,inRace,awaitingHello?}],
                                //   awaitingHello: true only for the temporary seat before a new lobby phone sends its name and look
                                //   standings:{over,total,hostPeerIndex,order:[…],series?,settled?}|null (playing/results;
                                //   composed and RETAINED in C++ behind the room handle, so every shell puts the same board out).
                                //   `settled` appears ONLY as true, and only on a cup's FINAL board, once the TV's podium reveal
                                //   has landed — the phone's cue to stop reporting the race and report the cup. It is the ONLY
                                //   difference between the two pushes of that board; ahead of it the phones would crown the champion
                                //   while the TV was still counting points towards it.
                                //   region: the relay's region label from `created` (e.g. 'fra'), present only beside a
                                //   results board and only when the relay named one; the phone attaches it to its feedback.
                                //   chooserRev: the CHOOSER rev this snapshot was composed against — a phone holding another one
                                //   asks (HELLO) and applies no snapshot until the CHOOSER lands. An older display carries no rev and
                                //   puts cars/colors/tracks on every snapshot instead (tracks lobby only, null elsewhere).
                                //   progress:{cups:[{id,stars,locked,paid?,unlockDone?,unlockNeed?}],stars:{earned,total},tourPaid?} (lobby only; absent, not null, elsewhere —
                                //   the couch's DERIVED star record, composed display-side off the wasm catalogue; phones draw it, never re-derive it),
                                //   frameRate:{half,fullHz,halfHz} (ABSENT unless the display could not hold 1080@60 — the host's
                                //   Graphics row shows only when it is present; the Hz are the panel's, so 60/30 or 50/25) }.
                                //   trackId is always the RESOLVED track (exact pick / cup's current race / random draw). Pushed live
                                //   on change, replayed to each (re)joiner right after `joined`. Car images load by id from the web host.

  // Display -> specific controller (transient — not room state)
  CHOOSER: 'chooser',           // {rev, cars:[{id,name,stats}], colors:['#…'], skins:[['…']], tracks:[{id,name,cup,cupName,cupDifficulty,svg}]} — the
                                //   picker content, static while the display runs, so it goes once per phone (the HELLO answer)
                                //   instead of in every snapshot. rev is a digest of its keys; the snapshot's chooserRev names it.
                                //   `skins` runs parallel to `cars`. A display without it takes no SET_PAINT, so the phone offers no paint.
  ITEM: 'item',                 // {item} — lights the controller's ITEM button; sent on change + once on (re)connect (held-item is per-owner, so it stays OFF the shared room snapshot)
  PONG: 'pong',                 // {t?, ack?} echoes PING.t. ack is this phone's latest received relay CONTROL.seq, omitted on legacy links and before the first numbered control.

  // Display -> all controllers (transient broadcast)
  COUNTDOWN: 'countdown',       // {n} 3..2..1..GO — the haptic tick (the snapshot's roomState owns the actual screen)

  // Display -> ITS OWN SLOT (never reaches a controller). The self-heartbeat:
  // the display relays this to slot 0 once a second and expects the relay to
  // echo it back, which is the only way it can tell a half-dead socket from a
  // quiet room (see LIVENESS.HEARTBEAT_DEAD_MS). It lived as a bare string
  // literal inside display/Net.js until this entry existed, which meant a TV
  // shell reimplementing the display's own liveness had nothing to copy it
  // from — the type is as much a wire contract as any of the above.
  HEARTBEAT: '_heartbeat'
};

// Message types that ride the low-latency WebRTC fastlane (unreliable, unordered,
// latest-wins). Only idempotent, latest-state-wins inputs belong here. All other
// traffic and WS fallback still flow through the relay.
var FASTLANE_TYPES = { control: true };

// Room states (must match partyplug RoomFlow.STATES; asserted at display boot).
var ROOM_STATE = {
  LOBBY: 'lobby',
  COUNTDOWN: 'countdown',
  PLAYING: 'playing',
  RESULTS: 'results'
};

// ---- Game constants (shared so display + controller agree) ----
// Human seats per room. A short-handed lobby is topped up to a full grid with AI
// ("CPU") racers on the display side, so this is the cap on PHONES, not on cars
// in a race — FIELD_SIZE below is that.
var MAX_PLAYERS = 4;
// Cars in every race: the connected humans plus AI filling the grid up to this.
// The display feeds it to the engine's race orchestration at boot; humans start
// from the back of it. Never larger than CAR_COLORS — every seat needs its own
// livery.
var FIELD_SIZE = 8;
var TOTAL_LAPS = 3;
var COUNTDOWN_SECONDS = 3;
// The schematic codec's max deviation (shared/schematicCodec.js SCHEMATIC_EPS,
// native schematic.h EPS — both pinned to this line by tests). It lives here
// because the display PACKS with it and the phone's mini-map DECODES what it
// packed; see the codec for why 0.35 is a fidelity bound, not a size knob.
var SCHEMATIC_EPS = 0.35;

// ---- The RANDOM run length (host picks it, the display clamps it) ----
// Two numbers the phone's picker and the display's pick resolver must agree on.
// The picker offers exactly three run lengths — DEFAULT races, MAX races (the
// long card), or 0 for endless — and the display normalises whatever arrives on
// the wire against MAX, because SELECT_MODE is a message from a device we do
// not control.
//
// They lived as two private copies, one in `shared/trackPicker.js` and one in
// `display/Net.js`, with nothing between them; the first TV shell then invented
// a third and defaulted it to 1, so a fresh lobby advertised "Random, 1 race" —
// a run length the picker cannot produce and the host cannot get back to.
var RANDOM_RACES = {
  // What a bare `random` tap means, and the shorter of the two finite lengths
  // the picker offers. A card ends by itself, on a podium.
  DEFAULT: 4,
  // The widest run the display will accept from the wire. 0 is legal and means
  // ENDLESS, so this is a ceiling and not a range check: see normRandomRaces.
  // The picker also wears it as its LONG-CARD option, so the ceiling and the
  // longest run on offer are one number by construction.
  MAX: 8
};

// ---- Presence and transport recovery ----
// Only the relay can declare a phone gone. A peer_left can leave a working
// direct channel behind. In a live race that driver keeps control briefly
// while rejoining the SAME room. Silence alone never evicts a relay member.
//
// It is not free: a locked phone whose socket outlives it reads as PRESENT.
// native/libttp-party/CLAUDE.md carries that cost in full, measured against the
// real relay and pinned by tests/wire-compat.test.js.
//
// These are the WINDOWS, not the timers: setInterval/setTimeout stay with each
// platform's shell, and so does the E2E `window.__abandonGraceMs` override.
// tests/config-drift.test.js pins both files to this block, and
// scripts/gen-protocol-corpus.mjs carries it into the protocol corpus, which
// the `protocol` ctest replays against native/libttp-party/ttp/protocol.h.
var LIVENESS = {
  // PHONE. How often a controller pings the display (MSG.PING). NOT a presence
  // signal: it keeps the relay's own idle timeout from closing an
  // application-quiet socket, and it is the WS-path latency sample.
  PING_INTERVAL_MS: 1000,
  // Both ends. A direct driver can ride through a relay reconnect for up to
  // this long, while fresh controls continue to arrive.
  DIRECT_GRACE_MS: 15000,
  // Both ends. Three idle control refreshes without progress end that grace.
  DIRECT_SILENCE_MS: 1500,
  // PHONE. No PONG back inside this window and the latency chip reads "no
  // signal". A phone-side display threshold only — nothing is dropped by it,
  // here or on the big screen. Three missed pings, so one lost packet cannot
  // blink the chip.
  PONG_TIMEOUT_MS: 3000,
  // DISPLAY. The cadence of the display's own tick: the self-heartbeat below,
  // and the abandoned-race deadline. It sweeps no seats.
  TICK_MS: 1000,
  // DISPLAY. The self-heartbeat's deadline: no echo of MSG.HEARTBEAT back from
  // our own slot inside this window means OUR socket is half-dead, so force a
  // reconnect rather than wait for TCP. Wide because with the fastlane carrying
  // inputs the display's socket sees only ~1 Hz of traffic, so this lone canary
  // needs the margin. It is the one liveness detector left, and it watches
  // exactly one socket: our own.
  HEARTBEAT_DEAD_MS: 6000,
  // DISPLAY. No racer connected, mid-race or on the results board: hold the
  // room this long for the dropped party to scan back in, then return to the
  // lobby. A waiting late joiner neither starts nor shortens it.
  ABANDONED_RACE_GRACE_MS: 15000,
  // DISPLAY. The relay lost our room and the race moved into a new one: every
  // phone has to notice, leave and scan back in, so mid-race the grace above
  // only starts this long after the new room opened.
  MOVED_ROOM_HOLD_MS: 45000,
  // DISPLAY. How long an open socket may sit without a created/joined answer
  // before the attempt is written off (the relay accepted the socket and never
  // replied — no error, no close).
  CREATE_TIMEOUT_MS: 8000
};

// ---- The steering contract (phone tilt -> display sim) ----
// Five numbers that only mean anything TOGETHER, read by three files in two
// languages: the sim's steering curve (native/libttp-sim/ttp/game.cc), the
// phone's tilt mapping (controller/TiltInput.js), and the CONTROL send gate
// (controller/InputGate.js) whose dead-band is DERIVED from the other two — it
// is sized against the sensor wobble ROLL_LOCK_DEG turns into, and budgeted
// against the gain EXPO peaks at. Until this block existed, that three-file
// chain was held together by prose comments alone: nothing failed if one moved.
//
// Nothing here is enforced by a comment now:
//   * tests/config-drift.test.js pins TiltInput/InputGate to this block, re-runs
//     InputGate's derivation, and reads EXPO back out of the SHIPPED wasm;
//   * scripts/gen-protocol-corpus.mjs bakes it into the protocol corpus, which
//     the `protocol` ctest replays against native/libttp-party/ttp/protocol.h on
//     every leg — and that check also asserts the sim's own default equals it,
//     which is what closes the loop back to game.cc.
var STEER = {
  // DISPLAY. tilt->steer exponent: steerIn = sign(s) * |s|^EXPO. Above 1 it
  // softens near centre (gain ~0.70 at |s| = 0.5) and peaks at EXPO itself as
  // |s| -> 1.
  EXPO: 1.25,
  // PHONE. Degrees of left/right tip (the steering lean or twist) that reach full lock.
  ROLL_LOCK_DEG: 24,
  // PHONE. Normalized steer discarded around centre, then re-expanded so full
  // lock still reaches +/-1.
  DEADZONE: 0.06,
  // PHONE. One-pole low-pass on the steer output (1 = fully raw). Roughly halves
  // single-sample sensor noise, which is why the gate's dead-band can sit at
  // half the raw wobble figure.
  SMOOTH: 0.5,
  // WIRE. Steering deltas below this are "the display already holds this", so
  // the sample never goes out. Bounded on both sides by InputGate's derivation.
  GATE_THRESHOLD: 0.03,
  // WIRE. A steer delta at or past this is a deliberate action rather than
  // drift (5x the noise gate, past the DEADZONE scale): it may interrupt the
  // baseline cadence and go as soon as SEND_MIN_INTERVAL_MS allows. Brake and
  // the use-counter always count as strong — a press must not feel deferred.
  STRONG_THRESHOLD: 0.15,
  // WIRE. Baseline cadence for sub-strong news: an unconfirmed steering change
  // never waits longer than this to reach the wire.
  SEND_INTERVAL_MS: 100,
  // WIRE. Hard floor between ANY two CONTROL sends. Every InputGate tier waits
  // at least this long, so the wire rate is provably bounded at 1000/this
  // msgs/s — sized to the strictest platform message budget in sight
  // (AirConsole allows 25 messages/s; there every other message takes a
  // CONTROL slot, see InputGate.noteOtherSend).
  SEND_MIN_INTERVAL_MS: 40,
  // DISPLAY + PHONE. The slide (game.cc): a tap with |steer| at or past
  // DRIFT_START slides the car, so at 0 every tap does. The phone waits to tell
  // a tap from a held brake on a press made at that lean
  // (controller/TiltInput.js), so the two cannot disagree about one.
  DRIFT_START: 0
};

// Car livery palette, indexed by colorIndex: the slot RoomFlow.lowestFreeSlot
// hands out on join, or the one the player picked (SET_PAINT). One seat a
// colour. Both sides resolve a player's colorIndex to the same hex; the car's
// own ramp in it is PAINTS in scripts/gen-colormap.mjs, in this order.
var CAR_COLORS = [
  '#ea2a42', // red
  '#f4bd1c', // amber
  '#35c480', // green
  '#2d9cdb', // blue
  '#9b51e0', // purple
  '#f258b1', // pink
  '#f7822a', // orange
  '#c0f050'  // lime
];

// Car models (public/assets/toycar/, built by scripts/toy_cars.py in the Toy
// Car Kit's construction), indexed by carIndex. The player picks one in
// the lobby (SET_CAR); the display renders that model painted in the player's
// CAR_COLORS livery. Car choice and colour are independent — two players may
// drive the same model in different colours. CAR_MODELS / CAR_NAMES
// are parallel arrays (one source of truth shared by renderer + picker).
var CAR_MODELS = [
  'vehicle-gt', 'vehicle-lemans', 'vehicle-stock', 'vehicle-rally',
  'vehicle-vintage', 'vehicle-buggy', 'vehicle-hotrod', 'vehicle-jeep'
];
var CAR_NAMES = [
  'Dash', 'Bolt', 'Carve', 'Rumble',
  'Ace', 'Skip', 'Blaze', 'Grit'
];
// Each car's skins, parallel to CAR_MODELS and indexed by skinIndex; 0 is its own
// livery. The shapes are ttp/car_skins.h's, in this order.
var CAR_SKINS = [
  ['Original', 'Stripes', 'Falcon', 'Finish'],
  ['Original', 'Slash', 'Voltage', 'Comet'],
  ['Original', 'Tiger', 'Koi', 'Splinter'],
  ['Original', 'Blizzard', 'Compass', 'Chevron'],
  ['Original', 'Aviator', 'Bumblebee', 'Spades'],
  ['Original', 'Big Wave', 'Aloha', 'Sundown'],
  ['Original', 'Inferno', 'Lava', 'Eight Ball'],
  ['Original', 'Camo', 'Zebra', 'Dino']
];
// Per-model handling stats, parallel to CAR_MODELS. The native engine reads a
// resolved stats object per car; these are the source of truth the display feeds
// in. accel/vmax/turn are MULTIPLIERS on the engine's benchmark; `mass` is
// relative (only the ratio matters when two cars collide); halfLen/halfWid are
// the collision footprint half-extents in WORLD units, measured from the
// meshes (every car 0.88-0.93 long, 0.55-0.57 over the wheels).
//
// The roster is FOUR CORNERS and then FOUR BLENDS, a row of the picker each: the
// corners are the free cars, the blends the extra ones. The corners are one balanced car
// (Dash) and three specialists, each with ONE deep hole (Bolt turn, Carve vmax,
// Rumble accel). Each blend sits between two corners in every stat, so it has no
// deep hole and is never the roster's extreme in a row: a new car goes inside
// the corners, never past them. Skip alone leaves its pair, in accel: an open
// buggy has to be light, and its vmax and turn pay for the launch.
//
// Weight is not a fourth lever: it is DERIVED from accel (carMass below) — the
// weakest launch is the heaviest car — so Rumble's contact strength is the flip
// side of its launch hole, never a separate number to tune. The accel ORDER —
// and so the weight order — follows the bodies, light to heavy: Bolt's
// prototype, Skip's buggy, Ace's vintage racer, Dash's GT coupe, Carve's stock
// car, Blaze's V8 hot rod, Grit's jeep, Rumble's expedition 4x4. The picker shows the
// Accel and Weight rows, so keep that ladder.
//
// The picker's pips are scaled to the roster (carPicker.js statDomain), so a
// blend too close to a corner's best costs that corner a pip. No two cars may
// show the same four ratings.
//
// Hole depth is priced by how often the stat bills, measured flat-out
// (probe_cli --nobrake) because humans drive flat-out:
//   - vmax bills on every meter: its hole is the SHALLOWEST, and ±0.01 here
//     moves packed-race points by whole placings. Touch it last.
//   - turn ("Handling" in the picker) SATURATES flat-out: past holding the line
//     without scrub, extra turn converts poorly — Carve's big number is worth
//     less than linear, Bolt's deep hole is livable. The engine does NOT
//     auto-slow: a low-turn car carrying too much speed washes WIDE into the
//     curb (brake yourself); a grippy one rails the same bend and scrubs less
//     speed steering.
//   - accel bills per RECOVERY (launch, wall hit, knock, spin): nearly free in
//     lap time alone or packed, but it is the hole players FEEL, so a deep one
//     reads as "slow car" even when the points say otherwise.
//   - mass is not priced in points (bots do not seek contact), so its slope in
//     carMass is set for how clearly a crash READS — the push splits by inverse
//     mass. Steepen the slope rather than giving one car its own mass.
//   - the balanced car sits slightly ABOVE baseline: the specialists' packages
//     all net positive, so an exactly-1.0 car finishes last.
//   - a blend at the exact midpoint of its corners comes out FASTER than their
//     average (a deep hole costs more than two shallow ones): price it a touch
//     under.
// After ANY edit here — or to the engine's base TURN_RATE / STEER_SCRUB, which
// set how much of a lap turn bills — re-run `npm run probe:cars` and judge the
// --nobrake variant of both modes: Bolt should win the flowing tracks solo,
// Carve the twisty ones, Dash the technical middle and never be worst. A blend
// should be neither first nor last over the whole catalogue.
function carMass(accel) { return Math.round((1 + 6 * (1 - accel)) * 100) / 100; }
var CAR_STATS = [
  { accel: 1.01, vmax: 1.01, turn: 1.04, halfLen: 0.44, halfWid: 0.28 }, // Dash (GT coupe) — the balanced pick: no hole, never punished, never the best
  { accel: 1.03, vmax: 1.06, turn: 0.90, halfLen: 0.44, halfWid: 0.28 }, // Bolt (Le Mans prototype) — the fastest: top-speed king, BAD TURN (washes wide in tight corners) and light enough to shove
  { accel: 0.98, vmax: 0.97, turn: 1.24, halfLen: 0.44, halfWid: 0.28 }, // Carve (stock car) — corner king: rails bends, never washes out, BAD VMAX — tops out early on every straight; its taller body launches a touch soft
  { accel: 0.93, vmax: 1.00, turn: 1.08, halfLen: 0.44, halfWid: 0.28 }, // Rumble (expedition 4x4) — the heavy roller: BAD ACCEL (slow launch, slow recovery), heaviest by far — wins every shove
  { accel: 1.015, vmax: 1.033, turn: 0.97, halfLen: 0.44, halfWid: 0.28 }, // Ace (vintage grand prix car) — Bolt with some of Dash's manners: quick on the straights, still wide in a tight bend
  { accel: 1.018, vmax: 0.985, turn: 1.11, halfLen: 0.44, halfWid: 0.28 }, // Skip (buggy) — Dash leaning to Carve, on an open frame: nimble, light, quick off the line, short of top speed
  { accel: 0.955, vmax: 1.008, turn: 1.05, halfLen: 0.44, halfWid: 0.28 }, // Blaze (hot rod) — Dash with Rumble's weight: an all-rounder that is soft off the line and hard to push aside
  { accel: 0.952, vmax: 0.984, turn: 1.15, halfLen: 0.44, halfWid: 0.28 }  // Grit (jeep) — Carve with most of Rumble's weight: holds its line and its ground, short of top speed
].map(function (c) { c.mass = carMass(c.accel); return c; });

// Resolve a carIndex to its stats (wraps the array; null/garbage → the Dash
// benchmark). Both the display engine wiring and the controller picker call this.
function carStats(carIndex) {
  var i = (carIndex == null || isNaN(carIndex)) ? 0 : ((carIndex % CAR_STATS.length) + CAR_STATS.length) % CAR_STATS.length;
  return CAR_STATS[i];
}

// Export for both Node.js and browser.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MSG, FASTLANE_TYPES, ROOM_STATE,
    RELAY_URL, STUN_URL,
    MAX_PLAYERS, FIELD_SIZE, TOTAL_LAPS, COUNTDOWN_SECONDS, SCHEMATIC_EPS, STEER, LIVENESS, RANDOM_RACES,
    CAR_COLORS, CAR_MODELS, CAR_NAMES, CAR_SKINS,
    CAR_STATS, carStats
  };
}
