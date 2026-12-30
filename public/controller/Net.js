// ControllerNet — phone-side relay connection. Derives room/instance/clientId
// from the URL, joins the room, and exchanges messages with the display (slot 0).
// CONTROL messages ride the WebRTC fastlane (PartyFastlane) when the DataChannel
// is answering; all other traffic and fallback go over the WebSocket relay.
//
// Transport adapters use the classic PartyConnection and PartyFastlane
// scripts loaded by the controller page.
import { GameNet } from '../shared/GameNet.js';
import { ControllerConnection, ControllerFastlane } from './ControllerConnection.js';
import { InputGate } from './InputGate.js';
import { RelayControls } from './RelayControls.js';
import { claimPage, storedSeat, saveSeat } from './prefs.js';

const { MSG, RELAY_URL, FASTLANE_TYPES, LIVENESS, MAX_PLAYERS } = window;
const enc = encodeURIComponent;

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
const PROBE_DELAY_MS = PING_INTERVAL_MS / 4;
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
// What the relay knows of this phone in one room (CONTRACT.md §6): the private
// clientId that owns our slot, the slot and URL its first `joined` answered with,
// and whether the display has seated us since. A room that answers otherwise only
// reuses the code. Kept until that room is known to be gone, whatever other
// rooms the phone tries meanwhile.
const recordKey = (roomCode) => 'clientId_' + roomCode;
function newRecord() {
  // randomUUID() is missing on plain http, a phone on a LAN dev server.
  const clientId = crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  return { clientId, wasSeated: false };
}
function loadRecord(roomCode) {
  try {
    const stored = localStorage.getItem(recordKey(roomCode));
    // A bare id is what earlier versions stored.
    if (stored) return stored[0] === '{' ? JSON.parse(stored) : { clientId: stored, wasSeated: false };
  } catch (_) { /* no storage: the record lasts as long as the page */ }
  return null;
}

export class ControllerNet extends GameNet {
  constructor(opts = {}) {
    super();
    // AirConsole has no fastlane: it sets window.PartyFastlane to null.
    this.FastlaneImpl = window.PartyFastlane && ControllerFastlane;
    this.onMessage = opts.onMessage || (() => {});
    this.onJoined = opts.onJoined || (() => {});
    this.joinLook = opts.joinLook;
    this.isDriving = opts.isDriving || (() => false);
    this.onStatus = opts.onStatus || (() => {}); // (state, info)
    this.onRtt = opts.onRtt || (() => {});       // (halfMs, viaFastlane); halfMs < 0 = no signal
    // The direct link's life, for raceStats.js: ('none') no WebRTC here, ('open'),
    // ('closed'), and ('path', 'lan' | 'nat') once an open channel's route is known.
    this.onFastlane = opts.onFastlane || (() => {});
    this.roomCode = deriveRoomCode();
    this.instance = deriveInstance();
    const record = loadRecord(this.roomCode);
    this.record = record || newRecord();
    this._saveRecord();
    // Per-page continuity only. The relay's bearer secret never goes to the
    // display. Without a random page id we use the normal fresh handshake.
    this._driveId = globalThis.crypto?.getRandomValues?.(new Uint32Array(4)).join('-');
    this._hasReplacement = null;
    this._rtcGrace = false;
    this._grace = null;
    this._lastDirect = -Infinity;
    this._inRace = false;
    this._countingDown = false;
    this.rejoinToken = deriveClaim();
    // The seat this phone held in the room it was in before. A display whose relay
    // restarted moves its race into a new room, and this is how it knows us there
    // when we arrive without a claim (the launcher's nearby card, a typed code).
    const seat = storedSeat();
    this.lastSeat = seat && seat.room !== this.roomCode ? seat : null;
    // Only a newcomer is warned of a full room: a returning clientId may still
    // swap into its live slot, which the relay allows past the cap.
    this._newcomer = !record && this.rejoinToken == null;
    this._roomGone = false;   // checkRoom found the room gone: a dial could only bounce
    this._roomCheck = null;
    this.peerIndex = null;
    this._joined = false;
    this.playerName = '';
    this._pingTimer = null;
    this._lastPong = 0;
    this._relayProbeTimer = null;
    this._relayProbeAt = null;
    this._quickRetry = true;
    // Gates the sensor-rate CONTROL stream down to what the display doesn't
    // already hold (see InputGate).
    this.gate = new InputGate();
    this.relayControls = new RelayControls();
    // TiltInput starts at zero on a new page and after leaving the room.
    // A socket reconnect or suspension keeps the same running controller.
    this._freshControls = true;
    this._srtt = 0;
    this._controlDeadline = null;
    this._directAfter = 0;
    this._fastlaneAnswerTimer = null;
    this._fastlaneRetryTimer = null;
    this._fastlaneRetryMs = 0;
    this._fastlaneStableTimer = null;
    // §7: nothing dials while the page is hidden or suspended. _wanted: a link
    // is ours to build on return, whether suspend() dropped it or a dial came
    // too late (the motion prompt answered after the player had left).
    this._asleep = false;
    this._wanted = false;
    this._resend = false;     // the relay dropped a message of ours, see _startPing
    this.onResend = opts.onResend || (() => {});
    // The CHOOSER revision this phone holds (null: none yet), whether a HELLO
    // asking for one is out, and the snapshot waiting on it (_onSnapshot).
    this.chooserRev = null;
    this._chooserAsked = false;
    this._heldSnapshot = null;
    this._waitingForSeat = false;
  }

  get clientId() { return this.record.clientId; }
  get wasSeated() { return this.record.wasSeated; }

  _saveRecord() {
    try { localStorage.setItem(recordKey(this.roomCode), JSON.stringify(this.record)); } catch (_) {}
  }

  // The room is gone for good, and its record with it. lastSeat and the stored
  // seat stay: they are how a race that moved on knows this phone again.
  _forgetRoom() {
    try { localStorage.removeItem(recordKey(this.roomCode)); } catch (_) {}
    this.record = newRecord();
  }

  _roomMissing() {
    this._roomGone = true;
    this._dropLink();
    this.onStatus('error', 'Room not found');
    this._forgetRoom();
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
      if (res.status === 404) { this._roomMissing(); return; }
      if (!res.ok) return; // unavailable is inconclusive, leave backoff to the kit
      if (this.instance && (check.byCode || res.redirected)) this._unpin();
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

  _unpin() {
    this.instance = null;
    if (this.party) this.party.relayUrl = this._socketUrl();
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
    this._wanted = this._asleep;
    if (this._asleep) return;   // resume() dials
    this._clearGrace();
    if (this.party) {
      this._cancelRoomCheck();
      this._stopPing();
      this.party.close();
    }
    if (this.fastlane) this.fastlane.closeAll();
    this._cancelFastlaneReopen();   // closeAll fired onPeerClosed, which armed one
    const party = new ControllerConnection(this._socketUrl(), { clientId: this.clientId });
    this.party = party;
    this._joined = false;
    let extraAttempt = false;

    this.party.onOpen = () => {
      if (!this.stopIfReplaced()) party.join(this.roomCode);
    };
    this.party.onProtocol = (type, msg) => {
      if (type === 'joined') {
        // Codes are reused, and only the room we know keeps both our slot and
        // its URL. Check before it hears our name or our seat.
        const { record } = this, url = msg.url || null;
        if (record.index == null) {
          Object.assign(record, { index: msg.index, url });
          this._saveRecord();
        } else if (msg.index !== record.index || url !== record.url) {
          this._roomMissing();
          return;
        }
        party.clearDeadline();
        extraAttempt = false;
        this._cancelRoomCheck();
        const present = !Array.isArray(msg.peers) || msg.peers.includes(0);
        const keep = this._grace && this.peerIndex === msg.index && msg.room === this.roomCode &&
          present && this._directLive() && Date.now() < this._grace.until;
        this._clearGrace();
        this._joined = true;
        this.peerIndex = msg.index;
        this._hasReplacement = claimPage(this.roomCode, this.peerIndex, this._driveId);
        this.party.resetReconnectCount(); // fresh retry budget — each clean (re)join starts over
        // A phone can join during the display's absence and never see
        // peer_left(0). Wait for its return before making the first offer.
        if (!keep) this._openFastlane(present);
        // rejoinToken claims a dropped seat when this is a cross-device rejoin
        // (harmless otherwise — the display ignores a token that matches our own
        // fresh slot or names a seat that's no longer waiting).
        this._hello();
        // AirConsole owns liveness. Keep its message budget for game input.
        if (!window.airconsole) this._startPing();
        this.onJoined(this.peerIndex);
      } else if (type === 'error') {
        // Once joined, a send to a vacant slot 0 means the big screen is away (a
        // TV on Home, a Wi-Fi blip): prod answers every 1 Hz ping with this until
        // the display rejoins or the relay's hostless grace closes the room
        // (4001). That is display-gone, not a refused join.
        if (this._joined && msg.message === 'Target peer not found') this.onStatus('display_gone');
        else if (msg.message === 'Room not found') {
          // Only the room code can say so for certain (onClose unpins). Ask the
          // socket: the lookup may have dropped the instance since it dialled.
          if (!this._joined && party.ws?.url.includes('instance=')) party.failAttempt();
          else this._roomMissing();
        } else if (!this._joined) {
          // A refused join leaves the socket open without a seat. Stop it
          // before offering an exit or another try.
          this._dropLink();
          this.onStatus('error', msg.message);
        } else if (msg.message === 'Server busy') {
          this._clearRelayProbe();   // it may have dropped our probe, but it did answer
          this._resend = true;
        }
        // Any other error is about one message, never about the session.
      } else if (type === 'peer_left' && msg.index === 0) {
        this._rtcGrace = false;
        this.relayControls.reset();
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
        this.relayControls.reset();
        this._hello();
        this._openFastlane();  // discard any unanswered offer to the old display
      }
    };
    this.party.onMessage = (from, data) => {
      if (from === this.peerIndex && data?.type === MSG.PING && data.t === this._relayProbeAt) {
        this._relayProbeAt = null;
        return;
      }
      if (from !== 0 || !data) return;
      if (this._isSignal(from, data)) return;
      if (data.type === MSG.PONG) { this._handlePong(data); return; }
      if (data.type === MSG.CHOOSER) { this._onChooser(data); return; }
      // GO can arrive before the display publishes the playing snapshot.
      if (data.type === MSG.COUNTDOWN && data.n === 0) this._countingDown = false;
      this.onMessage(data);
    };
    // Retained host snapshot (the display's set_state): the lobby roster, pushed
    // live on each change and replayed by the relay right after our `joined` —
    // so a (re)join catches up on roster/track before our HELLO round-trips. The
    // payload carries the same type tag a relayed message would (LOBBY_UPDATE),
    // so it funnels into the one handler.
    this.party.onState = (data) => { if (data && data.type) this._onSnapshot(data); };
    this.party.onClose = (attempt, max, meta) => {
      party.clearDeadline();
      const wasJoined = this._joined;
      const failedExtra = extraAttempt;
      extraAttempt = false;
      this._joined = false;
      this._stopPing();
      // The DataChannel can outlive the socket. Retire it immediately so a
      // replaced tab cannot send its old counters to the reclaimed car.
      if (meta && (meta.replaced || meta.roomClosed)) {
        this._endSession(meta.replaced);
        return;
      }
      // The kit schedules a retry after this callback. Take it back.
      if (this._asleep) queueMicrotask(() => { if (this.party === party) this.suspend(); });
      if (wasJoined && this._rtcGrace && this._directLive()) {
        this._grace = { until: Date.now() + LIVENESS.DIRECT_GRACE_MS, attempt, max };
        this._checkGrace();
      }
      if (!this._grace) {
        this._resetControlPath();
        this.fastlane?.closeAll();
        this._cancelFastlaneReopen();
      }
      if (attempt > max) this._cancelRoomCheck();
      else if (this.instance && !wasJoined) {
        this._unpin();   // whatever the lookup says, or if it never answers
        this.checkRoom(true);
      }
      // The kit schedules AFTER onClose. Make the bonus dial on the next
      // microtask, preserving the entire retry ladder if that dial fails.
      if (wasJoined && this.isDriving() && this._quickRetry) {
        this._quickRetry = false;
        extraAttempt = true;
        queueMicrotask(() => {
          if (this.party !== party || !extraAttempt) return;
          party.resetReconnectCount();
          party.reconnectNow();
        });
      }
      if (failedExtra) return; // still on attempt one, already counted
      if (this._grace) {
        Object.assign(this._grace, { attempt, max });
        if (wasJoined) this.onStatus('reconnecting', { attempt, max, driving: true });
      } else {
        this._reportDown(attempt, max);
      }
    };
    this.party.connect();
  }

  _reportDown(attempt, max, alreadyCounted = false) {
    if (attempt > max) this.onStatus('lost');
    else this.onStatus('reconnecting', { attempt, max, ...(alreadyCounted && { alreadyCounted }) });
  }

  _endSession(replaced) {
    const interrupted = this._inRace;
    this._wanted = false;
    this._dropLink();
    if (!replaced) this._forgetRoom();
    this.onStatus(replaced ? 'replaced' : 'room_closed', interrupted ? { interrupted } : undefined);
  }

  // Two tabs share a relay clientId. Once a new tab has joined this seat,
  // an automatic retry from the old one would otherwise kick it back out.
  stopIfReplaced() {
    if (!this._hasReplacement?.()) return false;
    this._endSession(true);
    return true;
  }

  _directLive() {
    return this.isDriving() && this._fastlaneUp() &&
      Date.now() - this._lastDirect < LIVENESS.DIRECT_SILENCE_MS;
  }

  _clearGrace() {
    if (this._grace) clearTimeout(this._grace.timer);
    this._grace = null;
  }

  // No overlay over working steering. If either deadline expires, stop the
  // channel and show the actual retry state, including an exhausted budget.
  _checkGrace() {
    const g = this._grace;
    if (!g) return;
    const left = Math.min(g.until, this._lastDirect + LIVENESS.DIRECT_SILENCE_MS) - Date.now();
    if (left > 0 && this._directLive()) {
      g.timer = setTimeout(() => this._checkGrace(), left);
      return;
    }
    this._clearGrace();
    this.fastlane?.close(0);
    this._reportDown(g.attempt, g.max, true);
  }

  // Tear down the connection for good (no reconnect). Used when the player backs
  // out of the room to the name screen. The display hears it as the relay's
  // peer_left, exactly as it hears a lost connection: the lobby frees the seat,
  // anywhere else it stays reserved (with a reconnect QR) until the lobby.
  disconnect() {
    this._wanted = false;   // an intentional back-out is never resumed
    this._freshControls = true;
    this._dropLink();
  }

  // Everything the two INTENTIONAL endings have in common: stop the ping, drop
  // the fastlane, close the socket, forget the slot. What differs is only
  // whether each expects to come back.
  _dropLink(suspending = false) {
    if (!suspending) this._hasReplacement = null;
    this._clearGrace();
    this._rtcGrace = false;
    this._inRace = false;
    this._countingDown = false;
    this._joined = false;
    this._resend = false;
    this._resetControlPath();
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
    this._asleep = true;
    this._cancelRoomCheck();   // its late answer would end a session nobody is watching
    if (!this.party) return;
    this._dropLink(true);
    this._wanted = true;
  }

  // Hidden, but still running (another tab, a notification shade). A working
  // link may stay, a dial in progress may not.
  hide() {
    if (window.airconsole) return;   // as in suspend()
    if (this.party && !this._joined) this.suspend();
    this._asleep = true;
  }

  // Back in the foreground. §7 has no synthetic counterpart to pagehide — the
  // engine fires the standard visibilitychange, and we redial there. Same
  // clientId, so the relay returns the same slot and our HELLO restores the seat:
  // exactly the path the reconnect button takes. A tab merely being hidden and
  // shown again kept its link and costs nothing.
  resume() {
    this._asleep = false;
    if (this._wanted && !this.stopIfReplaced()) this.connect();
  }

  // The OS says the network is back. A link that is down but still ours to
  // rebuild (a backoff timer pending, or the budget spent: 'lost') dials now,
  // exactly as the Reconnect button does, rather than waiting out the timer or
  // a tap. A dial already in flight is replaced: it began on the old network.
  // True when it dialled, so the caller can show the overlay.
  redialIfDown() {
    if (!this.party || this._asleep || this.party.connected) return false;
    // Keep the connection's guard against a previous JOIN still draining.
    this.party.resetReconnectCount();
    this.party.reconnectNow();
    return !this._grace; // no overlay while still driving
  }

  // Reconnect reuses the link so a late JOIN cannot take the seat back.
  // A full room refused the join and left no link to reuse.
  retry() {
    if (this.party) this.redialIfDown();
    else this.connect();
  }

  // Live rename: adopt the new name and re-introduce ourselves to the display so
  // it updates our seat and re-broadcasts the roster (LOBBY_UPDATE) to everyone —
  // the same HELLO path used on join and on display-return, so a fresh display
  // also restores the new name. No-op until we've joined (peerIndex set); the name
  // still rides the next HELLO. Used by the launcher's name sheet (main.js renameTo).
  rename(name) {
    this.playerName = name || this.playerName;
    if (this._joined) {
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
                           lastSeat: this.lastSeat, chooserRev: this.chooserRev, resetActions: this._freshControls,
                           look: this.joinLook?.(), driveId: this._driveId });
  }

  // A snapshot names the chooser revision it was composed against, and one this
  // phone does not hold is HELD until the CHOOSER lands: main.js never routes a
  // snapshot without the picker content it means. One HELLO asks, unless one is
  // already out (the join's, whose answer is on its way); the ping tick asks
  // again while one is still held, so a lost answer heals. An older display names
  // no revision and carries the content in every snapshot, so it passes straight
  // through.
  _onSnapshot(data) {
    this._rtcGrace = !!this._driveId && data.rtcGrace === true;
    this._countingDown = data.roomState === window.ROOM_STATE.COUNTDOWN;
    this._inRace = data.roomState !== window.ROOM_STATE.LOBBY &&
      !!data.players?.some(p => p.peerIndex === this.peerIndex && p.inRace);
    // The relay can replay a provisional seat before the display hears us.
    // Wait for the confirmed look. A held snapshot also retries HELLO on
    // the ping tick if the display reloaded with the same chooser revision.
    if (data.players?.some(p => p.peerIndex === this.peerIndex && p.awaitingHello)) {
      this._retryHelloOnAirConsole();
      this._heldSnapshot = data;
      return;
    }
    if (!this.record.wasSeated && data.players?.some(p => p.peerIndex === this.peerIndex)) {
      this.record.wasSeated = true;
      this._saveRecord();
    }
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
    this._retryHelloOnAirConsole();
    this._heldSnapshot = data;
    if (!this._chooserAsked) this._hello();
  }

  // On AirConsole HELLO can beat the screen's engine boot, and there is no
  // ping tick to repeat it. The first held snapshot proves the screen is
  // listening: give an in-flight reply time to land, then retry once.
  _retryHelloOnAirConsole() {
    if (!window.airconsole || this._heldSnapshot || !this._chooserAsked) return;
    const party = this.party;
    setTimeout(() => {
      if (this.party === party && this._heldSnapshot) this._hello();
    }, PING_INTERVAL_MS);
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
    if (!this._joined) return;
    const msg = payload || {};
    msg.type = type;
    if (FASTLANE_TYPES[type] && this.fastlane && this.fastlane.enqueue(0, msg) === 'p2p') return;
    this.party.sendTo(0, msg);
    // AirConsole budgets every message a controller sends (25 a second), and
    // CONTROL alone may use all of it, so this one takes the next CONTROL slot.
    if (window.airconsole) this.gate.noteOtherSend(Date.now());
  }

  // Hot-path CONTROL send. Unlike send(), this is GATED: a sample the display
  // already holds never reaches the wire (see InputGate). Returns true when it
  // was transmitted. `nowMs` is injectable so tests drive the clock.
  sendControl(sample, nowMs = Date.now()) {
    // An explicit leave and rejoin can reuse a cached chooser, so no reply
    // is required. Never reset a live counter on a subsequent HELLO.
    if (sample.u || sample.d) this._freshControls = false;
    if (!this.party) return false;
    // An open DataChannel can swallow every packet until the kit's 3 s
    // watchdog fires. Retire a stalled channel before handing the current
    // sample to the relay. The normal close path stops resends and retries ICE.
    const relayReady = this._joined && this.party.connected;
    // The grid snapshot precedes the display's first expensive scene build.
    // Keep sending during countdown, but let the display catch up before
    // retiring the channel. The original deadline still applies at GO.
    const stalled = relayReady && !this._countingDown &&
      this._controlDeadline != null && nowMs >= this._controlDeadline;
    if (!this.gate.decide(sample, nowMs, this._srtt, stalled)) return false;
    if (stalled) this.fastlane.close(0);
    const msg = { s: sample.s, b: sample.b, u: sample.u, h: sample.h, d: sample.d, type: MSG.CONTROL };
    // Routed through FASTLANE_TYPES exactly like send() does, so protocol.js
    // stays the one place that decides what rides P2P — this path must not
    // quietly keep using the fastlane if CONTROL is ever taken off it.
    const direct = FASTLANE_TYPES[MSG.CONTROL] && this._fastlaneUp();
    // Tell the TV which queued relay turns this channel supersedes. Repeat
    // only until a direct input carrying the number has been acknowledged.
    if (direct && this._rtcGrace && this.relayControls.sent > this._directAfter)
      msg.afterRelay = this.relayControls.sent;
    const viaP2p = direct && this.fastlane.enqueue(0, msg) === 'p2p';
    if (viaP2p) {
      // Long enough to sit out a busy TV or a gap in the Wi-Fi: a dropped
      // channel costs seconds on the relay before the next one is up.
      // Only a reply can restart the window, never a new steering sample.
      this._controlDeadline ??= nowMs + this.gate.idleMs;
      this.gate.markSent(sample, nowMs);
    } else {
      // The kit silently discards writes to a closed socket. They must
      // never count as confirmed inputs while we're rejoining. (AirConsole's
      // adapter has no socket, so nothing is ever buffered there.)
      if (!relayReady || !this.relayControls.prepare(msg, nowMs, this.party.ws?.bufferedAmount)) return false;
      this.party.sendTo(0, msg);
      this.gate.markRelayed(sample, nowMs);
    }
    return true;
  }

  _resetControlPath() {
    this.gate.reset();
    this._controlDeadline = null;
    this._directAfter = 0;
    this._lastDirect = -Infinity;
    this._srtt = 0;
  }

  _openFastlane(displayPresent = true) {
    // Fresh (re)join: the display may be a brand new one with no memory of us,
    // so nothing previously confirmed still counts.
    this._resetControlPath();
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
        if (peerIdx !== 0 || !this._fastlaneUp()) return;
        // A reply to a superseded sample still proves the path works.
        // With maxRing: 1 and RTT above the send interval, onAcked alone
        // can stay silent through a whole turn on a healthy link.
        this._controlDeadline = null;
        this._lastDirect = Date.now();
        this._srtt = halfMs * 2; // halfMs is srtt/2; the gate's resend cadence wants the round trip
        this.onRtt(Math.round(halfMs), true);
      },
      // The display confirmed applying this payload — the only truth about what
      // it actually holds, and what the gate compares against.
      onAcked: (peerIdx, ev) => {
        if (peerIdx !== 0 || !this._fastlaneUp()) return;
        this._controlDeadline = null;
        this._lastDirect = Date.now();
        if (ev?.afterRelay) this._directAfter = ev.afterRelay;
        this.gate.markAcked(ev);
      },
      onPeerClosed: () => {
        if (!this.fastlane) return;   // our own teardown (_dropLink)
        // Channel gone (watchdog, ICE failed, display reconnect); retry with
        // backoff. Its state is now unknowable, so drop the gate's confirmed
        // value: the next sample re-establishes ground truth instead of being
        // filtered against a belief formed before the channel died.
        this._resetControlPath();
        if (this._joined) this._scheduleFastlaneReopen();
        else this._checkGrace();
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
    this.gate.reset({ keepSendTime: true });
    this.relayControls.reset();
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
      const now = Date.now();
      if (this._watchRelay()) {
        if (!this._fastlaneUp()) this.relayControls.ping(now, PROBE_DELAY_MS);
        // Give the echo at least half a tick even if its timer ran late.
        if (this._relayProbeAt != null && now - this._relayProbeAt >= PING_INTERVAL_MS / 2) {
          this.party.failAttempt();
          return;
        }
        if (this._relayProbeAt == null && this._relayProbeTimer == null) this._armRelayProbe();
      } else this._clearRelayProbe();
      this.send(MSG.PING, { t: now });
      // No answer to our HELLO by a tick: it may have gone to a display that
      // never got it (one reloading onto its own socket, which raises no
      // peer_joined to re-HELLO on), so ask again. Likewise when the relay was
      // too busy to pass a message on: it does not say which, so the name goes
      // again with whatever else the display has not confirmed.
      if (this._heldSnapshot || this._chooserAsked || this._resend) this._hello();
      if (this._resend) { this._resend = false; this.onResend(); }
      if (Date.now() - this._lastPong > PONG_TIMEOUT_MS && !this._fastlaneUp()) {
        this.onRtt(-1, false);
      }
    }, PING_INTERVAL_MS);
  }

  _watchRelay() {
    // On a supporting display, repair a silent socket while we can still
    // steer. An older display would close that working channel on peer_left.
    return this.isDriving() && this._joined && this.party.connected &&
      (this._rtcGrace || !this._fastlaneUp());
  }

  // The display could be busy. If its PONG is late, ask the relay to echo
  // directly to this phone. Only silence from BOTH can trigger a redial.
  // Start a quarter of the way to the next tick, so a healthy link normally
  // sends nothing extra and a broken one can retry on that very next tick.
  _armRelayProbe() {
    this._relayProbeTimer = setTimeout(() => {
      this._relayProbeTimer = null;
      if (!this._watchRelay()) return;
      const now = Date.now();
      this._relayProbeAt = now;
      this.party.sendTo(this.peerIndex, { type: MSG.PING, t: now });
    }, PROBE_DELAY_MS);
  }

  _clearRelayProbe() {
    clearTimeout(this._relayProbeTimer);
    this._relayProbeTimer = null;
    this._relayProbeAt = null;
  }

  _stopPing() {
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
    this.relayControls.reset();
    this._clearRelayProbe();
  }

  _handlePong(data) {
    this.relayControls.pong(data.ack);
    this._lastPong = Date.now();
    this._clearRelayProbe();
    this._quickRetry = true;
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
