'use strict';

// ============================================================================
// A PRODUCTION-SHAPED relay, in process, for the wire-compat suite.
//
// READ THIS BEFORE TRUSTING A GREEN RUN.
//
// This is a MODEL of Party-Sockets, not the relay itself. It exists because the
// two things the wire-compat suite must pin — the C++ encoders/decoders on the TV
// and the JS encoders/decoders on the phone — can only be pinned against a relay
// that behaves like the real one, and CI cannot reach the real one.
//
// WHAT IT MODELS is what Party-Sockets states as its contract: the protocol
// reference, "Reconnect", "Room lifetime" and "Limits" in its README, and the
// cases of its black-box suite (tests/contract.test.ts), as of 2.4.0. Nothing
// here is read out of that repo, by a script or by a line number: the relay can
// be rewritten whole (it was, Bun to Rust) without this file noticing, and only
// a change to what it PROMISES is a reason to edit the rules below, by hand and
// on purpose. scripts/wire-mutate-js.mjs proves this file still enforces them.
//
// It is deliberately NOT tests/e2e/relay-server.js. That stub is a permissive
// pipe: it accepts anything, never frees a slot, never times out, never errors on
// a bad target, and can therefore never mint the frames that break a real party.
// Everything it cannot do is modelled here:
//
//   * a send whose `to` is null, not a plain integer (1.0, 1e0), or a vanished
//     slot                                -> "Target peer not found"
//     (the stub BROADCASTS a null and silently drops the rest)
//   * `data` crosses BYTE FOR BYTE, on send and set_state: the receiver parses
//     the sender's own spelling, never a re-serialisation of it
//   * peer indices grow past maxClients   -> a slot is never reassigned
//   * a returning owner can be refused    -> "Room is full": the cap counts LIVE
//     sockets, so a disconnect frees a place anyone may take
//   * peer_joined SUPPRESSED when a join replaces a live socket
//   * a socket that stops ANSWERING PINGS is dropped (see KEEPALIVE below)
//   * hostless grace tears the room down and 4001s everyone
//   * invalid JSON, a non-object, a non-string or unknown type each answer an
//     error and leave the socket open
//   * `created`/`joined` carry instance/region/url; create validates the url
//     template
//   * set_state: host-only, 16 KiB of bytes AS SENT, a missing `data` refused but
//     `null` RETAINED as a cleared-state signal
//
// KEEPALIVE IS NOT AN APPLICATION-TRAFFIC TIMEOUT.
// The relay sends a protocol PING after 5 s without incoming data and drops the
// connection if nothing arrives within another 5. Every browser answers a ping
// inside its network stack — no page JS, no timers, so backgrounding a phone
// cannot stop it. An application-silent socket therefore stays open
// indefinitely; only one that stops answering AT THE PROTOCOL LEVEL is dropped
// (`ws.autoPong = false`), and it is dropped without a close frame.
//
// This matters because the opposite model ("the relay drops a quiet phone")
// invents a drop path the display DOES rely on: presence is peer_left and nothing
// else now (protocol.js LIVENESS). In truth the relay reports a locked phone as
// PRESENT until its socket really dies, so that phone holds its seat — the known,
// accepted cost of one authority instead of two, and the reason the phone closes
// its own link on background rather than waiting to be noticed.
//
// WHAT THIS MODEL STILL IS NOT:
//   * not the real socket stack: no fragmentation, no backpressure and none of
//     what the relay does under it (the 256 KiB message cap, 1013 closes, the
//     "Server busy" / "Server full" / "Room slot limit reached" errors), no TLS,
//     no real close handshake timing;
//   * delivery is SYNCHRONOUS (a server->client frame lands inside the client's
//     own send() call). Real ordering is preserved, real interleaving is not;
//   * the shard/instance routing, /room/:code and /metrics are absent — nothing
//     on the wire path depends on them;
//   * every timer is explicit (relay.tick(nowMs)); nothing fires on its own.
// ============================================================================

const CLOSE_REPLACED = 4000;
const CLOSE_ROOM_CLOSED = 4001;
// A keepalive drop sends no close frame, so the client reports an abnormal
// closure. The value only matters here in that it is NEITHER 4000 nor 4001, so
// both client implementations take their reconnect path.
const CLOSE_IDLE = 1006;

const MAX_STATE_BYTES = 16 * 1024;
const MAX_URL_BYTES = 512;
const URL_PLACEHOLDERS = new Set(['room', 'instance']);
const PING_MS = 5_000;
const HOST_GRACE_MS = 120_000;

// The top-level values of a message AS THE CLIENT SPELLED THEM (the last of a
// repeated key wins, as in JSON.parse). The relay forwards `data` untouched and
// reads `to` and `maxClients` only when written as plain integers, so the
// spelling is part of the wire and a parse would normalise it away. `text` has
// already parsed as a JSON object.
function rawFields(text) {
  const out = {};
  let i = text.indexOf('{') + 1;
  const space = () => { while (' \t\n\r'.includes(text[i])) i++; };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    return text.slice(start, ++i);
  };
  for (space(); text[i] !== '}'; space()) {
    const key = JSON.parse(string());
    space();
    i++;                                   // the colon
    space();
    const start = i;
    for (let depth = 0; depth > 0 || !',}'.includes(text[i]);) {
      if (text[i] === '"') { string(); continue; }
      if ('[{'.includes(text[i])) depth++;
      else if (']}'.includes(text[i])) depth--;
      i++;
    }
    out[key] = text.slice(start, i).trimEnd();
    if (text[i] === ',') i++;
  }
  return out;
}

// 4, never 4.0 or 4e0.
function plainInteger(raw) {
  return raw !== undefined && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

function fillUrlTemplate(template, code, instance) {
  return template
    .replaceAll('{room}', encodeURIComponent(code))
    .replaceAll('{instance}', encodeURIComponent(instance));
}

// The relay's rule set: same order, same messages.
function validateUrlTemplate(url) {
  if (typeof url !== 'string') return 'url must be a string';
  if (Buffer.byteLength(url) > MAX_URL_BYTES) return 'url too large';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(url)) {
    return 'url must not contain spaces or control characters';
  }
  for (const match of url.matchAll(/\{([^}]*)\}/g)) {
    if (!URL_PLACEHOLDERS.has(match[1])) return `Unknown url placeholder: {${match[1]}}`;
  }
  if (/[{}]/.test(url.replaceAll('{room}', '').replaceAll('{instance}', ''))) {
    return 'url has an unmatched placeholder brace';
  }
  let parsed;
  try {
    parsed = new URL(fillUrlTemplate(url, 'room', 'instance'));
  } catch (_) {
    return 'url is not a valid URL';
  }
  if (parsed.protocol !== 'https:') return 'url must be an https URL';
  return null;
}

// Unambiguous A-Z/2-9, like the real relay's short codes. Deterministic here so a
// failing test names the same room every run.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class Relay {
  constructor(opts = {}) {
    this.instanceId = opts.instanceId ?? '';
    this.region = opts.region ?? '';
    this.hostGraceMs = opts.hostGraceMs ?? HOST_GRACE_MS;
    this.draining = false;
    // code -> { maxClients, members: [{clientId, ws}|undefined], active, url, state?,
    //           hostGraceDeadline }
    this.rooms = new Map();
    this.now = 0;
    this._codeSeq = 0;
    this._sockets = new Set();
    // Every frame that crossed the wire, both directions, for assertions about
    // BYTES rather than about decoded values.
    this.log = [];
  }

  // ---- clock -------------------------------------------------------------
  // Nothing in this relay fires on its own. Tests advance the clock explicitly,
  // which runs exactly the two timers the real relay owns.
  //
  // The timers run EVENT BY EVENT, earliest first, rather than being evaluated
  // once at `nowMs`: a test that jumps the clock a minute must see the same
  // sequence of pings a real socket would have answered, and a room that closed
  // before a socket would have been dropped must 4001 it, not 1006 it.
  tick(nowMs) {
    for (;;) {
      let due = null;
      const at = (ms, run) => { if (ms <= nowMs && (!due || ms < due.ms)) due = { ms, run }; };
      for (const ws of this._sockets) {
        if (ws.readyState === 1) at((ws._pingedAt ?? ws._lastRead) + PING_MS, () => this._keepalive(ws));
      }
      for (const [code, room] of this.rooms) {
        if (room.hostGraceDeadline != null) at(room.hostGraceDeadline, () => this._closeRoom(code, room));
      }
      if (!due) break;
      this.now = due.ms;
      due.run();
    }
    this.now = nowMs;
  }

  // A socket quiet for PING_MS gets a protocol PING. A peer that answers — every
  // browser, in its network stack — has been heard from again, so it is never
  // dropped. One that does not is dropped PING_MS later, which the client sees
  // as the ordinary reconnect path: indistinguishable from a network failure,
  // which is exactly what it is.
  _keepalive(ws) {
    if (ws._pingedAt != null) return this._serverClose(ws, CLOSE_IDLE, '');
    ws._pingsSent++;
    if (ws.autoPong) ws._lastRead = this.now;
    else ws._pingedAt = this.now;
  }

  // ---- the client-facing WebSocket ---------------------------------------
  // A constructor with the shape both PartyConnection and NativePartyConnection
  // expect: readyState, send(text), close(), on{open,message,close,error}.
  webSocketClass() {
    const relay = this;
    return class FakeWebSocket {
      constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.onopen = this.onmessage = this.onclose = this.onerror = null;
        this._data = { origin: 'wire-compat', room: undefined, clientId: undefined, index: undefined };
        // The last PROTOCOL-level sign of life: an application frame or an
        // answered ping. A browser answers in its network stack, so autoPong
        // defaults on; a test sets it false to model a peer that has genuinely
        // gone away (airplane mode, a killed app, a dead route).
        this._lastRead = relay.now;
        this._pingedAt = null;
        this.autoPong = true;
        this._pingsSent = 0;
        relay._sockets.add(this);
        // Real sockets never open inside the constructor — the caller has not
        // attached handlers yet. One microtask is the smallest honest delay.
        queueMicrotask(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          if (this.onopen) this.onopen();
        });
      }

      send(text) {
        if (this.readyState !== 1) throw new Error('InvalidStateError');
        relay.log.push({ dir: 'c2s', text });
        this._lastRead = relay.now;   // application traffic answers the keepalive too
        this._pingedAt = null;
        relay._onMessage(this, text);
      }

      // Client-initiated close. The relay sees a socket close, exactly as it does
      // for a real one.
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        relay._sockets.delete(this);
        relay._removeFromRoom(this);
        // A client-initiated close fires no onclose here: the kit detaches its
        // handlers in _discardOldWs before calling close(), so a real one would
        // not be observed either.
      }
    };
  }

  // ---- server -> client ---------------------------------------------------
  _send(ws, msg) {
    if (!ws || ws.readyState !== 1) return;
    // A string is a frame assembled around a client's own bytes.
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    this.log.push({ dir: 's2c', text });
    if (ws.onmessage) ws.onmessage({ data: text });
  }

  _serverClose(ws, code, reason) {
    if (ws.readyState === 3) return;
    ws.readyState = 3;
    this._sockets.delete(ws);
    this._removeFromRoom(ws);
    if (ws.onclose) ws.onclose({ code, reason: reason || '' });
  }

  _broadcast(code, msg, exclude) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (const member of room.members) {
      if (!member || !member.ws || member.ws === exclude) continue;
      this._send(member.ws, msg);
    }
  }

  // ---- inbound dispatch --------------------------------------------------
  _onMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return this._send(ws, { type: 'error', message: 'Invalid JSON' });
    }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
      return this._send(ws, { type: 'error', message: 'Expected an object with a string type' });
    }
    const sent = rawFields(raw);
    switch (msg.type) {
      case 'create': return this._handleCreate(ws, msg, sent);
      case 'join': return this._handleJoin(ws, msg);
      case 'send': return this._handleSend(ws, sent);
      case 'set_state': return this._handleSetState(ws, msg, sent);
      case 'close_room': return this._handleCloseRoom(ws);
      default: return this._send(ws, { type: 'error', message: 'Unknown message type' });
    }
  }

  _newCode() {
    // Deterministic 4-char codes: AAAB, AAAC, ... Room identity is not the thing
    // under test, and a stable code makes failures reproducible.
    const n = this._codeSeq++;
    let c = '';
    let v = n;
    for (let i = 0; i < 4; i++) { c = ALPHABET[v % ALPHABET.length] + c; v = Math.floor(v / ALPHABET.length); }
    return c;
  }

  _handleCreate(ws, msg, sent) {
    if (this.draining) return this._send(ws, { type: 'error', message: 'Server draining' });
    if (ws._data.room) return this._send(ws, { type: 'error', message: 'Already in a room' });
    if (!msg.clientId || typeof msg.clientId !== 'string') {
      return this._send(ws, { type: 'error', message: 'clientId is required' });
    }
    const maxClients = plainInteger(sent.maxClients);
    if (!maxClients) {
      return this._send(ws, { type: 'error', message: 'maxClients must be a positive safe integer' });
    }
    if (msg.url !== undefined) {
      const urlError = validateUrlTemplate(msg.url);
      if (urlError) return this._send(ws, { type: 'error', message: urlError });
    }
    const code = this._newCode();
    const room = {
      maxClients,
      members: [{ clientId: msg.clientId, ws }],
      active: 1,
      url: msg.url === undefined ? undefined : fillUrlTemplate(msg.url, code, this.instanceId),
      hostGraceDeadline: null,
    };
    this.rooms.set(code, room);
    ws._data.clientId = msg.clientId;
    ws._data.room = code;
    ws._data.index = 0;
    this._send(ws, {
      type: 'created', room: code, instance: this.instanceId, region: this.region,
      index: 0, url: room.url,
    });
  }

  _handleJoin(ws, msg) {
    if (ws._data.room) return this._send(ws, { type: 'error', message: 'Already in a room' });
    if (!msg.clientId || typeof msg.clientId !== 'string') {
      return this._send(ws, { type: 'error', message: 'clientId is required' });
    }
    if (!msg.room || typeof msg.room !== 'string') {
      return this._send(ws, { type: 'error', message: 'room is required' });
    }
    const room = this.rooms.get(msg.room);
    if (!room) return this._send(ws, { type: 'error', message: 'Room not found' });

    const existingIndex = room.members.findIndex((m) => m && m.clientId === msg.clientId);
    if (existingIndex !== -1) {
      const existing = room.members[existingIndex];
      const wasActive = existing.ws !== undefined;
      if (existing.ws) {
        const old = existing.ws;
        old._data.room = undefined;
        old._data.clientId = undefined;
        old._data.index = undefined;
        this._serverClose(old, CLOSE_REPLACED, 'replaced');
      } else {
        // Disconnects free the cap, so a returning owner races new joiners for it.
        if (room.active >= room.maxClients) {
          return this._send(ws, { type: 'error', message: 'Room is full' });
        }
        room.active++;
        if (existingIndex === 0) room.hostGraceDeadline = null;
      }
      existing.ws = ws;
      ws._data.clientId = msg.clientId;
      ws._data.room = msg.room;
      ws._data.index = existingIndex;
      this._send(ws, {
        type: 'joined', room: msg.room, index: existingIndex,
        peers: this._peerIndices(room, existingIndex), url: room.url,
      });
      this._sendRetainedState(ws, room);
      // THE SUPPRESSION: a replace is invisible to the room.
      if (!wasActive) this._broadcast(msg.room, { type: 'peer_joined', index: existingIndex }, ws);
      return;
    }

    if (room.active >= room.maxClients) {
      return this._send(ws, { type: 'error', message: 'Room is full' });
    }
    // Indices grow monotonically and MAY EXCEED maxClients.
    const index = room.members.length;
    room.members.push({ clientId: msg.clientId, ws });
    room.active++;
    ws._data.clientId = msg.clientId;
    ws._data.room = msg.room;
    ws._data.index = index;
    this._send(ws, {
      type: 'joined', room: msg.room, index, peers: this._peerIndices(room, index), url: room.url,
    });
    this._sendRetainedState(ws, room);
    this._broadcast(msg.room, { type: 'peer_joined', index }, ws);
  }

  _sendRetainedState(ws, room) {
    if (room.stateFrame) this._send(ws, room.stateFrame);
  }

  _peerIndices(room, selfIndex) {
    const out = [];
    for (let i = 0; i < room.members.length; i++) {
      if (i !== selfIndex && room.members[i] && room.members[i].ws) out.push(i);
    }
    return out;
  }

  _handleSend(ws, sent) {
    const { index, room: roomCode } = ws._data;
    if (index === undefined || !roomCode) {
      return this._send(ws, { type: 'error', message: 'Not in a room' });
    }
    const room = this.rooms.get(roomCode);
    if (!room) return this._send(ws, { type: 'error', message: 'Room not found' });

    let target = null;
    if (sent.to !== undefined) {
      // A `to` that is PRESENT must be a plain integer naming a live slot, so an
      // explicit `to: null` lands HERE, not in the broadcast branch. This is the
      // single sharpest divergence from the E2E stub, which tests
      // `msg.to != null` and broadcasts instead.
      const to = plainInteger(sent.to);
      target = to === null ? null : room.members[to];
      if (!target || !target.ws) {
        return this._send(ws, { type: 'error', message: 'Target peer not found' });
      }
    }
    const frame = `{"type":"message","from":${index}${sent.data === undefined ? '' : `,"data":${sent.data}`}}`;
    if (target) this._send(target.ws, frame);
    else this._broadcast(roomCode, frame, ws);
  }

  _handleSetState(ws, msg, sent) {
    const { index, room: roomCode } = ws._data;
    if (index === undefined || !roomCode) {
      return this._send(ws, { type: 'error', message: 'Not in a room' });
    }
    const room = this.rooms.get(roomCode);
    if (!room) return this._send(ws, { type: 'error', message: 'Room not found' });
    if (index !== 0) return this._send(ws, { type: 'error', message: 'Only the host can set state' });
    if (sent.data === undefined) {
      return this._send(ws, { type: 'error', message: 'State data is required' });
    }
    // UTF-8 BYTES, not UTF-16 units, and of `data` AS SENT: an encoder that
    // spells the same value longer hits the cap sooner.
    if (Buffer.byteLength(sent.data) > MAX_STATE_BYTES) {
      return this._send(ws, { type: 'error', message: 'State too large' });
    }
    room.state = msg.data;       // decoded, for a test to read
    room.stateFrame = `{"type":"state","data":${sent.data}}`;
    this._broadcast(roomCode, room.stateFrame, ws);
  }

  _handleCloseRoom(ws) {
    const { index, room: roomCode } = ws._data;
    if (index === undefined || !roomCode) {
      return this._send(ws, { type: 'error', message: 'Not in a room' });
    }
    const room = this.rooms.get(roomCode);
    if (!room) return this._send(ws, { type: 'error', message: 'Room not found' });
    if (index !== 0) {
      return this._send(ws, { type: 'error', message: 'Only the host can close the room' });
    }
    this._closeRoom(roomCode, room);
  }

  _closeRoom(code, room) {
    room.hostGraceDeadline = null;
    this.rooms.delete(code);
    for (const member of room.members) {
      const memberWs = member && member.ws;
      if (!memberWs) continue;
      member.ws = undefined;
      memberWs._data.room = undefined;
      memberWs._data.clientId = undefined;
      memberWs._data.index = undefined;
      this._serverClose(memberWs, CLOSE_ROOM_CLOSED, 'room closed');
    }
  }

  _removeFromRoom(ws) {
    const { index, room: roomCode } = ws._data;
    if (index === undefined || !roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;
    const member = room.members[index];
    if (!member || member.ws !== ws) return;
    member.ws = undefined;
    room.active--;
    ws._data.room = undefined;
    ws._data.clientId = undefined;
    ws._data.index = undefined;
    if (room.active === 0) {
      room.hostGraceDeadline = null;
      this.rooms.delete(roomCode);
    } else {
      this._broadcast(roomCode, { type: 'peer_left', index });
      // The display vanishing arms the room's death clock.
      if (index === 0) room.hostGraceDeadline = this.now + this.hostGraceMs;
    }
  }
}

module.exports = {
  Relay,
  CLOSE_REPLACED,
  CLOSE_ROOM_CLOSED,
  MAX_STATE_BYTES,
};
