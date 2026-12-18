// ControllerNet — phone-side relay connection. Derives room/instance/clientId
// from the URL, joins the room, and exchanges messages with the display (slot 0).
// CONTROL messages ride the WebRTC fastlane (PartyFastlane) when the DataChannel
// is open; all other traffic and fallback go over the WebSocket relay.
//
// Reads globals from classic scripts loaded first:
// PartyConnection, PartyFastlane, MSG, RELAY_URL, FASTLANE_TYPES.
import { GameNet } from '../shared/GameNet.js';
import { InputGate } from './InputGate.js';
import { storedSeat, saveSeat } from './prefs.js';

const { PartyConnection, MSG, RELAY_URL, FASTLANE_TYPES, LIVENESS, MAX_PLAYERS } = window;
const enc = encodeURIComponent;

// AirConsole allows a controller 25 messages a second in total. Steering stops
// at 20 there and leaves five for pause, ready and picks.
const AIRCONSOLE_SEND_MIN_INTERVAL_MS = 50;

// Ping cadence and the overdue-PONG threshold after which we surface a "no
// signal" reading (only when the fastlane isn't carrying its own live RTT).
// Both come from the shared presence contract (protocol.js LIVENESS) rather
// than being restated here.
//
// The ping is NOT how the big screen knows we are here — presence is the
// relay's answer, from peer_joined to peer_left. It keeps the relay's own idle
// timeout off our socket, and it is the WS-path latency sample. The threshold
// below only paints this phone's chip.
const PING_INTERVAL_MS = LIVENESS.PING_INTERVAL_MS;
const PONG_TIMEOUT_MS = LIVENESS.PONG_TIMEOUT_MS;
// Allow for the relay's three-second search and the round trip, while
// keeping a hung fetch inside the socket's existing retry budget.
const ROOM_LOOKUP_MS = 5000;

// Reopening the fastlane after its channel dies while the relay stays up: 2 s,
// doubling to 30 s. Where ICE always ends in `failed` (client isolation on a
// guest Wi-Fi, two networks with no route between them) a fixed delay rebuilt a
// peer connection, gathered STUN and signalled an offer every few seconds for the
// whole session. The delay resets only once a channel has STAYED up for
// FASTLANE_STABLE_MS: a channel that opens and is then killed by the kit's
// watchdog would otherwise reset it every cycle and flap at the floor.
const FASTLANE_RETRY_MIN_MS = 2000;
const FASTLANE_RETRY_MAX_MS = 30000;
const FASTLANE_STABLE_MS = 10000;
// The channel watchdog only starts on open. Retry a lost answer, but
// leave ICE its own time to connect once the answer has arrived.
const FASTLANE_ANSWER_MS = 6000;

function deriveRoomCode() {
  const seg = (location.pathname || '/').split('/').filter(Boolean)[0];
  return seg || '';
}
function deriveInstance() {
  const raw = (location.hash || '').slice(1);
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch (_) { return raw; }
}
// Reconnect claim from the display's per-seat QR (…/ROOM?claim=<peerIndex>). When
// a player rejoins on a DIFFERENT device (the original phone's clientId is gone),
// this token tells the display which dropped seat to hand this fresh connection —
// see the HELLO walk in ttp_net.cc. A same-device reconnect keeps its relay slot by
// clientId and never needs it. Null on a normal first-time join.
//
// INTEGER OR NOTHING: the display type-checks this token and coerces nothing, so
// sending the seat as the raw query STRING would silently claim no seat at all.
// Number() here is not a convenience — it is the contract (session.h).
function deriveClaim() {
  const raw = new URLSearchParams(location.search).get('claim');
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
// { id, fresh }: fresh when this device holds no id for the room yet.
function loadClientId(roomCode) {
  const key = 'clientId_' + roomCode;
  try {
    // A player is only in one room at a time — clean up other rooms' ids.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('clientId_') && k !== key) localStorage.removeItem(k);
    }
    const stored = localStorage.getItem(key);
    if (stored) return { id: stored, fresh: false };
    const id = 'tc-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(key, id);
    return { id, fresh: true };
  } catch (_) {
    return { id: 'tc-' + Math.random().toString(36).slice(2), fresh: true };
  }
}

export class ControllerNet extends GameNet {
  constructor(opts = {}) {
    super();
    this.onMessage = opts.onMessage || (() => {});
    this.onJoined = opts.onJoined || (() => {});
    this.onStatus = opts.onStatus || (() => {}); // (state, info)
    this.onRtt = opts.onRtt || (() => {});       // (halfMs, viaFastlane); halfMs < 0 = no signal
    // The direct link's life, for raceStats.js: ('none') no WebRTC here, ('open'),
    // ('closed'), and ('path', 'lan' | 'nat') once an open channel's route is known.
    this.onFastlane = opts.onFastlane || (() => {});
    this.roomCode = deriveRoomCode();
    this.instance = deriveInstance();
    const { id, fresh } = loadClientId(this.roomCode);
    this.clientId = id;
    this.rejoinToken = deriveClaim();
    // The seat this phone held in the room it was in before. A display whose relay
    // restarted moves its race into a new room, and this is how it knows us there
    // when we arrive without a claim (the launcher's nearby card, a typed code).
    const seat = storedSeat();
    this.lastSeat = seat && seat.room !== this.roomCode ? seat : null;
    // Only a newcomer is warned of a full room: a returning clientId may still
    // swap into its live slot, which the relay allows past the cap.
    this._newcomer = fresh && this.rejoinToken == null;
    this._roomGone = false;   // checkRoom found the room gone: a dial could only bounce
    this._roomCheck = null;
    this.peerIndex = null;
    this.playerName = '';
    this._pingTimer = null;
    this._lastPong = 0;
    // Gates the sensor-rate CONTROL stream down to what the display doesn't
    // already hold (see InputGate).
    this.gate = new InputGate(window.airconsole
      ? { sendMinIntervalMs: AIRCONSOLE_SEND_MIN_INTERVAL_MS } : {});
    // TiltInput starts at zero on a new page and after leaving the room.
    // A socket reconnect or suspension keeps the same running controller.
    this._freshControls = true;
    this._srtt = 0;
    this._fastlaneAnswerTimer = null;
    this._fastlaneRetryTimer = null;
    this._fastlaneRetryMs = 0;
    this._fastlaneStableTimer = null;
    // §7 lifecycle state. _suspended: the link was dropped by suspend() and is
    // ours to rebuild on return. _terminal: the relay finished this session for
    // good (4000/4001) — redialling would only bounce, so suspend/resume stay out
    // of it. Set where onClose already classifies those two, so the rule isn't
    // written down twice.
    this._suspended = false;
    this._terminal = false;
    // The CHOOSER revision this phone holds (null: none yet), whether a HELLO
    // asking for one is out, and the snapshot waiting on it (_onSnapshot).
    this.chooserRev = null;
    this._chooserAsked = false;
    this._heldSnapshot = null;
    this._waitingForSeat = false;
  }

  // Ask the relay whether the room is there (GET /room/:code), so a gone or full
  // room says so before the player types a name. Answers through onStatus as the
  // relay's own refusal of a join would, so the name screen and the shell treat
  // it exactly like one.
  //
  // A stale machine pin can fail the HTTP lookup, be redirected to the bare
  // code, or fail only at WebSocket upgrade. In all three cases use a confirmed
  // room-code route for this client, including automatic and manual retries.
  async checkRoom(byCode = false) {
    if (this._roomCheck?.byCode) return;
    this._cancelRoomCheck();
    const check = { byCode: byCode || !this.instance };
    this._roomCheck = check;
    const url = RELAY_URL.replace(/^ws/, 'http') + '/room/' + enc(this.roomCode);
    let timeout;
    const ask = path => {
      // The unpinned request needs a fresh signal even if the pin timed out.
      clearTimeout(timeout);
      const controller = check.controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), ROOM_LOOKUP_MS);
      return fetch(path, { signal: controller.signal }).catch(() => null);
    };
    try {
      let res = await ask(check.byCode ? url : url + '?instance=' + enc(this.instance));
      if (this._roomCheck !== check) return;
      if (!check.byCode && !res?.ok) {
        check.byCode = true;
        res = await ask(url);
      }
      if (!res || this._roomCheck !== check) return;
      if (res.status === 404) {
        this._roomGone = true;
        this._dropLink();
        this.onStatus('error', 'Room not found');
        return;
      }
      if (!res.ok) return; // unavailable is inconclusive, leave backoff to the kit
      if (this.instance && (check.byCode || res.redirected)) {
        this.instance = null;
        if (this.party) this.party.relayUrl = this._socketUrl();
      }
      if (!byCode && this._newcomer) {
        const info = await res.json().catch(() => null);
        if (this._roomCheck === check && info && info.clients >= info.maxClients) {
          this.onStatus('error', 'Room is full');
        }
      }
    } finally {
      clearTimeout(timeout);
      if (this._roomCheck === check) this._roomCheck = null;
    }
  }

  _cancelRoomCheck() {
    this._roomCheck?.controller.abort();
    this._roomCheck = null;
  }

  _socketUrl() {
    return RELAY_URL + '/' + enc(this.roomCode) + (this.instance ? '?instance=' + enc(this.instance) : '');
  }

  connect(playerName) {
    if (this._roomGone) { this.onStatus('error', 'Room not found'); return; }
    this.playerName = playerName || this.playerName;
    this._suspended = false;
    this._terminal = false;   // a fresh dial: whatever finished the last socket no longer applies
    if (this.party) {
      this._cancelRoomCheck();
      this.party.close();
    }
    if (this.fastlane) this.fastlane.closeAll();
    this._cancelFastlaneReopen();   // closeAll fired onPeerClosed, which armed one
    this.party = new PartyConnection(this._socketUrl(), { clientId: this.clientId });
    let joined = false;

    this.party.onOpen = () => this.party.join(this.roomCode);
    this.party.onProtocol = (type, msg) => {
      if (type === 'joined') {
        this._cancelRoomCheck();
        joined = true;
        this.peerIndex = msg.index;
        this.party.resetReconnectCount(); // fresh retry budget — each clean (re)join starts over
        // A phone can join during the display's absence and never see
        // peer_left(0). Wait for its return before making the first offer.
        this._openFastlane(!Array.isArray(msg.peers) || msg.peers.includes(0));
        // rejoinToken claims a dropped seat when this is a cross-device rejoin
        // (harmless otherwise — the display ignores a token that matches our own
        // fresh slot or names a seat that's no longer waiting).
        this._hello();
        // TEMPORARY on AirConsole, with the debug overlay in
        // controller-airconsole.js: the 1 Hz ping measures the round trip
        // through AirConsole's servers, inside the five spare messages a
        // second the steering cap leaves.
        this._startPing();
        this.onJoined(this.peerIndex);
      } else if (type === 'error') {
        // Once joined, a send to a vacant slot 0 means the big screen is away (a
        // TV on Home, a Wi-Fi blip): prod answers every 1 Hz ping with this until
        // the display rejoins or the relay's hostless grace closes the room
        // (4001). That is display-gone, not a refused join — inside the Paper Balloon
        // shell any other error ends the session.
        if (this.peerIndex != null && msg.message === 'Target peer not found') this.onStatus('display_gone');
        else {
          // A refused join leaves the socket open without a seat. Stop it
          // before offering an exit (or another try for a full room).
          if (msg.message === 'Room not found' || msg.message === 'Room is full') {
            this._roomGone = msg.message === 'Room not found';
            this._dropLink();
          }
          this.onStatus('error', msg.message);
        }
      } else if (type === 'peer_left' && msg.index === 0) {
        // Retire the channel and cancel any retry its close armed. Offers
        // to an empty slot would keep the retry loop running for no reason.
        if (this.fastlane) this.fastlane.close(0);
        this._cancelFastlaneReopen();
        this.onStatus('display_gone');
      } else if (type === 'peer_joined' && msg.index === 0) {
        // The display came back (reconnect — or a RELOAD that wiped its
        // roster): re-introduce ourselves so a fresh display restores this
        // seat's name, and re-open the fastlane right away instead of waiting
        // for the retry tick. The snapshot it republishes clears any
        // "waiting for the big screen" overlay.
        this._hello();
        this._openFastlane();  // discard any unanswered offer to the old display
      }
    };
    this.party.onMessage = (from, data) => {
      if (from !== 0 || !data) return;
      if (this._isSignal(from, data)) return;
      if (data.type === MSG.PONG) { this._handlePong(data); return; }
      if (data.type === MSG.CHOOSER) { this._onChooser(data); return; }
      this.onMessage(data);
    };
    // Retained host snapshot (the display's set_state): the lobby roster, pushed
    // live on each change and replayed by the relay right after our `joined` —
    // so a (re)join catches up on roster/track before our HELLO round-trips. The
    // payload carries the same type tag a relayed message would (LOBBY_UPDATE),
    // so it funnels into the one handler.
    this.party.onState = (data) => { if (data && data.type) this._onSnapshot(data); };
    this.party.onClose = (attempt, max, meta) => {
      this._stopPing();
      this.gate.reset(); // link down: what the display holds is no longer knowable
      // The DataChannel can outlive the socket. Retire it immediately so a
      // replaced tab cannot send its old counters to the reclaimed car.
      if (meta && (meta.replaced || meta.roomClosed)) {
        this._terminal = true;
        this._dropLink();
        this.onStatus(meta.replaced ? 'replaced' : 'room_closed');
        return;
      }
      // attempt > max: PartyConnection has stopped retrying — the link is down for
      // good until the player acts. Surface a distinct 'lost' so the UI can offer a
      // retry (and point at the big screen's reconnect QR).
      if (attempt > max) { this._cancelRoomCheck(); this.onStatus('lost'); return; }
      if (this.instance && !joined) this.checkRoom(true);
      joined = false;
      this.onStatus('reconnecting', { attempt, max });
    };
    this.party.connect();
  }

  // Tear down the connection for good (no reconnect). Used when the player backs
  // out of the room to the name screen. The display hears it as the relay's
  // peer_left, exactly as it hears a lost connection: the lobby frees the seat,
  // anywhere else it stays reserved (with a reconnect QR) until the lobby.
  disconnect() {
    this._suspended = false;   // an intentional back-out is never resumed
    this._freshControls = true;
    this._dropLink();
  }

  // Everything the two INTENTIONAL endings have in common: stop the ping, drop
  // the fastlane, close the socket, forget the slot. What differs is only
  // whether each expects to come back.
  _dropLink() {
    this._cancelRoomCheck();
    this._stopPing();
    // Detached first: our own close is no lost channel (onPeerClosed), so it
    // neither arms a reopen nor counts as a drop in the race stats.
    const lane = this.fastlane;
    this.fastlane = null;
    if (lane) lane.closeAll();
    this._cancelFastlaneReopen();
    if (this.party) { this.party.close(); this.party = null; }
    this.peerIndex = null;
  }

  // Drop the link while the page is backgrounded (CONTRACT §7, and any real
  // pagehide). Without this the display keeps a ZOMBIE SEAT: the socket outlives
  // the running page and keeps answering the relay, so no peer_left fires and the
  // display's 1 Hz liveness never expires us — on iOS indefinitely (WKWebView's
  // network stack is out-of-process and survives suspension), on Android whenever
  // the OS gets round to freezing the cached process.
  //
  // Deliberately NOT disconnect(): backgrounding is not a back-out, so the link
  // is resumed on return. party.close() detaches the socket handlers,
  // so our own close can't come back through onClose and flash 'Reconnecting…'
  // over a page nobody is looking at.
  suspend() {
    // AirConsole owns the app lifecycle: the platform pauses the iframe and
    // reconnects devices itself, and tearing the adapter down here would
    // orphan it — the SDK's onReady never re-fires into a replacement.
    if (window.airconsole) return;
    if (!this.party || this._terminal) return;
    this.gate.reset();   // link down: what the display holds is no longer knowable
    this._dropLink();
    this._suspended = true;
  }

  // Back in the foreground. §7 has no synthetic counterpart to pagehide — the
  // engine fires the standard visibilitychange, and we redial there. Same
  // clientId, so the relay returns the same slot and our HELLO restores the seat:
  // exactly the path the reconnect button takes. No-op unless suspend() ran, so a
  // tab merely being hidden and shown again costs nothing.
  resume() {
    if (this._suspended) this.connect();   // connect() clears _suspended
  }

  // The OS says the network is back. A link that is down but still ours to
  // rebuild (a backoff timer pending, or the budget spent: 'lost') dials now,
  // exactly as the Reconnect button does, rather than waiting out the timer or
  // a tap. A dial already in flight is replaced: it began on the old network.
  // True when it dialled, so the caller can show the overlay.
  redialIfDown() {
    if (!this.party || this._terminal || this.party.connected) return false;
    this.connect();
    return true;
  }

  // Live rename: adopt the new name and re-introduce ourselves to the display so
  // it updates our seat and re-broadcasts the roster (LOBBY_UPDATE) to everyone —
  // the same HELLO path used on join and on display-return, so a fresh display
  // also restores the new name. No-op until we've joined (peerIndex set); the name
  // still rides the next HELLO. Used by the launcher's name sheet (main.js renameTo).
  rename(name) {
    this.playerName = name || this.playerName;
    if (this.party && this.peerIndex != null) {
      this._hello();
    }
  }

  // The one introduction, on join, on the display's return, on a rename, and
  // when a snapshot names a chooser we do not hold. chooserRev tells the display
  // whether to answer with a CHOOSER.
  _hello() {
    this._chooserAsked = true;
    // The relay can accept a join while the display is away. Repeat the
    // zero baseline until the display answers or an action changes it.
    this.party.sendTo(0, { type: MSG.HELLO, name: this.playerName, rejoinToken: this.rejoinToken,
                           lastSeat: this.lastSeat, chooserRev: this.chooserRev, resetActions: this._freshControls });
  }

  // A snapshot names the chooser revision it was composed against, and one this
  // phone does not hold is HELD until the CHOOSER lands: main.js never routes a
  // snapshot without the picker content it means. One HELLO asks, unless one is
  // already out (the join's, whose answer is on its way); the ping tick asks
  // again while one is still held, so a lost answer heals. An older display names
  // no revision and carries the content in every snapshot, so it passes straight
  // through.
  _onSnapshot(data) {
    if (!('chooserRev' in data) || data.chooserRev === this.chooserRev) {
      this._chooserAsked = false;
      this._heldSnapshot = null;
      // AirConsole admits more phones than the room can seat. Retry once
      // per vacancy, including a dropped racer's transferable seat.
      if (window.airconsole && data.players) {
        const seated = data.players.some(p => p.peerIndex === this.peerIndex);
        const full = !seated && data.players.filter(p => p.connected !== false).length >= MAX_PLAYERS;
        if (full && !this._waitingForSeat) this.onStatus('waiting_for_seat');
        const retry = this._waitingForSeat && !full && !seated;
        this._waitingForSeat = full;
        if (retry) this._hello();
      }
      this.onMessage(data);
      return;
    }
    // On AirConsole HELLO can beat the screen's engine boot. Its first
    // snapshot proves the screen is listening. Give an in-flight reply
    // time to land, then retry once without starting the relay ping.
    if (window.airconsole && !this._heldSnapshot && this._chooserAsked) {
      const party = this.party;
      setTimeout(() => {
        if (this.party === party && this._heldSnapshot) this._hello();
      }, PING_INTERVAL_MS);
    }
    this._heldSnapshot = data;
    if (!this._chooserAsked) this._hello();
  }

  _onChooser(data) {
    this._freshControls = false;  // the display handled our HELLO
    // Not on `joined`: a reload before this would have forgotten lastSeat.
    saveSeat({ room: this.roomCode, index: this.peerIndex });
    this.chooserRev = data.rev;
    this._chooserAsked = false;
    this.onMessage(data);
    const held = this._heldSnapshot;
    this._heldSnapshot = null;
    if (held) this._onSnapshot(held);
  }

  // Send to the display. FASTLANE_TYPES messages ride the WebRTC DataChannel
  // when it's open; everything else (and fallback) goes over the WS relay.
  send(type, payload) {
    if (!this.party) return;
    const msg = payload || {};
    msg.type = type;
    if (FASTLANE_TYPES[type] && this.fastlane && this.fastlane.enqueue(0, msg) === 'p2p') return;
    this.party.sendTo(0, msg);
  }

  // Hot-path CONTROL send. Unlike send(), this is GATED: a sample the display
  // already holds never reaches the wire (see InputGate). Returns true when it
  // was transmitted. `nowMs` is injectable so tests drive the clock.
  sendControl(sample, nowMs = Date.now()) {
    // An explicit leave and rejoin can reuse a cached chooser, so no reply
    // is required. Never reset a live counter on a subsequent HELLO.
    if (sample.u || sample.d) this._freshControls = false;
    if (!this.party) return false;
    const why = this.gate.decide(sample, nowMs, this._srtt);
    if (!why) return false;
    const msg = { s: sample.s, b: sample.b, u: sample.u, h: sample.h, d: sample.d, type: MSG.CONTROL };
    // Routed through FASTLANE_TYPES exactly like send() does, so protocol.js
    // stays the one place that decides what rides P2P — this path must not
    // quietly keep using the fastlane if CONTROL is ever taken off it.
    const viaP2p = !!(FASTLANE_TYPES[MSG.CONTROL] && this.fastlane
      && this.fastlane.enqueue(0, msg) === 'p2p');
    if (!viaP2p) this.party.sendTo(0, msg);
    this.gate.markSent(sample, nowMs);
    // The relay path carries no acks — WS is reliable and ordered, so handing
    // the message over IS the confirmation. Only the fastlane (unreliable,
    // unordered) has to wait for a real one via onAcked.
    if (!viaP2p) this.gate.markAcked(sample);
    return true;
  }

  _openFastlane(displayPresent = true) {
    // Fresh (re)join: the display may be a brand new one with no memory of us,
    // so nothing previously confirmed still counts.
    this.gate.reset();
    this._initFastlane(this.peerIndex, {
      onPeerReady: (peerIdx) => { if (peerIdx === 0) this._noteFastlaneOpen(); },
      emitIdleHeartbeat: true,
      // Latest-only: CONTROL is absolute state ({s,b,u}) resampled at sensor rate,
      // not a stream of discrete events, so the kit's resend window can't help.
      // The display applies inputs on arrival, straight into the sim's car
      // fields, and only steps physics from rAF — so a recovered older event's
      // steer/brake write is overwritten by the newer one in the same task,
      // before any frame observes it, and `u` (a level-triggered use-counter)
      // collapses the same way. Carrying the window would inflate every packet
      // ~5x to restore values that provably can't change the outcome.
      maxRing: 1,
      // Idle heartbeats keep acks flowing even with no inputs, so this fires
      // ~continuously while the P2P channel is up — smoothed half-RTT (srtt/2),
      // lower than the WS path. viaFastlane=true so the UI lights the bolt.
      onRtt: (peerIdx, halfMs) => {
        if (peerIdx !== 0) return;
        this._srtt = halfMs * 2; // halfMs is srtt/2; the gate's resend cadence wants the round trip
        this.onRtt(Math.round(halfMs), true);
      },
      // The display confirmed applying this payload — the only truth about what
      // it actually holds, and what the gate compares against.
      onAcked: (peerIdx, ev) => { if (peerIdx === 0) this.gate.markAcked(ev); },
      onPeerClosed: () => {
        if (!this.fastlane) return;   // our own teardown (_dropLink)
        // Channel gone (watchdog, ICE failed, display reconnect); retry with
        // backoff. Its state is now unknowable, so drop the gate's confirmed
        // value: the next sample re-establishes ground truth instead of being
        // filtered against a belief formed before the channel died.
        this.gate.reset();
        this._scheduleFastlaneReopen();
        this.onFastlane('closed');
      },
    });
    // A fresh (re)join starts the backoff over; closing the previous fastlane
    // above fired its onPeerClosed, which armed a retry at the old delay.
    this._cancelFastlaneReopen();
    if (!this.fastlane) this.onFastlane('none');
    else if (displayPresent) this._dialFastlane();
  }

  _dialFastlane() {
    const lane = this.fastlane;
    const opening = lane.open(0);
    const peer = lane.peers.get(0);
    const current = () => this.fastlane === lane && lane.peers.get(0) === peer;
    // Without a timeout option open() resolves when the offer has been sent.
    // The kit's timeout would close even an answered peer waiting on ICE.
    opening.then(() => {
      if (!current() || lane.isOpen(0)) return;
      this._fastlaneAnswerTimer = setTimeout(() => {
        this._fastlaneAnswerTimer = null;
        if (current() && !peer.pc.remoteDescription) lane.close(0);
      }, FASTLANE_ANSWER_MS);
    }, () => {
      // Creating the peer or its offer failed. Only retire this attempt.
      if (!current()) return;
      if (peer) lane.close(0);
      else this._scheduleFastlaneReopen();
    });
  }

  // Whether the open channel stays on the local network ('lan': both ends chose
  // a host candidate) or goes out through the router ('nat'). Only the KIND of
  // route is read; no address leaves the browser's own stats.
  async _reportFastlanePath() {
    try {
      const peer = this.fastlane && this.fastlane.peers.get(0);
      const stats = await peer.pc.getStats();
      let pair = null;
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && (r.nominated || r.selected)) pair = r;
      });
      if (!pair) return;
      const kind = (id) => (stats.get(id) || {}).candidateType;
      const local = kind(pair.localCandidateId), remote = kind(pair.remoteCandidateId);
      if (local && remote) this.onFastlane('path', local === 'host' && remote === 'host' ? 'lan' : 'nat');
    } catch (_) { /* stats are a courtesy; the link works without them */ }
  }

  _scheduleFastlaneReopen() {
    if (this._fastlaneRetryTimer) return;
    this._clearFastlaneTimers();
    this._fastlaneRetryMs = this._fastlaneRetryMs
      ? Math.min(this._fastlaneRetryMs * 2, FASTLANE_RETRY_MAX_MS)
      : FASTLANE_RETRY_MIN_MS;
    this._fastlaneRetryTimer = setTimeout(() => {
      this._fastlaneRetryTimer = null;
      if (this.fastlane && this.peerIndex != null) this._dialFastlane();
    }, this._fastlaneRetryMs);
  }

  // The channel opened: stop any pending retry, but hold the backoff until the
  // channel has proved itself.
  _noteFastlaneOpen() {
    this.onFastlane('open');
    this._reportFastlanePath();
    this._clearFastlaneTimers();
    this._fastlaneStableTimer = setTimeout(() => {
      this._fastlaneStableTimer = null;
      this._fastlaneRetryMs = 0;
    }, FASTLANE_STABLE_MS);
  }

  _clearFastlaneTimers() {
    clearTimeout(this._fastlaneAnswerTimer);
    clearTimeout(this._fastlaneRetryTimer);
    clearTimeout(this._fastlaneStableTimer);
    this._fastlaneAnswerTimer = null;
    this._fastlaneRetryTimer = null;
    this._fastlaneStableTimer = null;
  }

  _cancelFastlaneReopen() {
    this._clearFastlaneTimers();
    this._fastlaneRetryMs = 0;
  }

  // ---- ping / pong (relay keepalive + WS-path latency) ----
  // The fastlane reports its own (lower) RTT via onRtt; this WS ping is the
  // fallback latency source, and it keeps the relay's idle timeout off a socket
  // whose inputs are all going over the fastlane. When the fastlane is open its
  // samples win — we don't let the 1 Hz WS reading clobber the live P2P chip
  // (the gate in _handlePong / the timeout below).
  _startPing() {
    this._stopPing();
    this._lastPong = Date.now();
    this._pingTimer = setInterval(() => {
      if (!this.party) return;
      this.send(MSG.PING, { t: Date.now() });
      // A snapshot still held at a tick: its ask may have gone to a display
      // that never answered it (one reloading onto its own socket, which
      // raises no peer_joined to re-HELLO on), so ask again.
      if (this._heldSnapshot) this._hello();
      if (Date.now() - this._lastPong > PONG_TIMEOUT_MS && !this._fastlaneUp()) {
        this.onRtt(-1, false);
      }
    }, PING_INTERVAL_MS);
  }

  _stopPing() {
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
  }

  _handlePong(data) {
    this._lastPong = Date.now();
    // Only drive the chip from the WS reading when the fastlane isn't already
    // feeding higher-fidelity P2P samples — otherwise the 1 Hz relay RTT would
    // stomp the live bolt reading once a second.
    if (typeof data.t === 'number' && !this._fastlaneUp()) {
      this.onRtt(Math.round((Date.now() - data.t) / 2), false);
    }
  }

  _fastlaneUp() { return !!(this.fastlane && this.fastlane.isOpen(0)); }

  isHost(hostPeerIndex) { return this.peerIndex != null && this.peerIndex === hostPeerIndex; }
}
