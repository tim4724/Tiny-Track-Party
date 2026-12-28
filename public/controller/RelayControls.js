// One sequence per page. Only WebSocket controls spend a number. The TV
// reports the last one received on its ordinary pong. A healthy link can
// have a full second of unconfirmed controls, so compare against the input
// sent BEFORE the ping, never the latest input at the time of its reply.
const SLOW_SEND_MS = 200;

export class RelayControls {
  constructor() {
    this.sent = 0;
    this.reset();
  }

  reset() {
    this.baseline = this.sent;
    this.ack = null;
    this.waiting = null;
    this.last = null;
  }

  ping(nowMs, allowanceMs) {
    if (this.ack != null && this.sent > this.ack && !this.waiting) {
      this.waiting = { seq: this.sent, due: nowMs + allowanceMs };
    }
  }

  pong(ack) {
    // A legacy TV can still steer at full rate. Never feed an old relay
    // receipt into the WebRTC gate, even if the path changed mid-flight.
    if (!Number.isSafeInteger(ack) || ack <= (this.ack ?? this.baseline) || ack > this.sent) return;
    this.ack = ack;
    if (this.waiting && ack >= this.waiting.seq) this.waiting = null;
  }

  // The sensor loop offers the latest state at least every 40 ms. Skipping
  // leaves the gate untouched, so the first opportunity carries the newest
  // state and action counters without draining a history of obsolete turns.
  prepare(msg, nowMs, bufferedAmount) {
    if (bufferedAmount > 0) return false;
    const last = this.last;
    if (last && this.waiting && nowMs >= this.waiting.due && nowMs - last.at < SLOW_SEND_MS) {
      // Only thin ordinary steering. A brake, item, drift, or release back
      // to centre should still go at the normal input rate.
      if (msg.b === last.b && msg.h === last.h && msg.u === last.u && msg.d === last.d &&
          !(msg.s === 0 && last.s !== 0)) return false;
    }
    msg.seq = ++this.sent;
    this.last = { s: msg.s, b: msg.b, u: msg.u, h: msg.h, d: msg.d, at: nowMs };
    return true;
  }
}
