import { detachFastlanePeer } from '../shared/GameNet.js';

export class ControllerFastlane extends window.PartyFastlane {
  _teardownPeer(index) {
    const peer = this.peers.get(index);
    if (peer) detachFastlanePeer(peer);
    super._teardownPeer(index);
  }
}

// The shared kit owns the reconnect budget. Bound the two stages in which
// it can otherwise wait forever without an error or close event. Overriding
// connect also covers every automatic retry made by the kit.
const OPEN_MS = 5000; // includes a possible three-second room lookup
const JOIN_MS = 3000; // a relay reply, independent of the TV

export class ControllerConnection extends window.PartyConnection {
  connect() {
    super.connect();
    this._watch(OPEN_MS);
  }

  join(room) {
    // close() drains already queued messages. If the abandoned JOIN itself
    // arrives late, it can replace the new socket in the same slot (4000).
    // Dial on schedule but let that close handshake finish before reusing
    // the slot. Bound the wait in case the old route is completely gone.
    const previous = this._closingJoin;
    const ws = this.ws;
    const send = () => {
      if (this.ws !== ws || ws.readyState !== 1) return;
      this._closingJoin = null;
      this._watch(JOIN_MS, true);
      super.join(room);
    };
    if (previous?.readyState !== 2) { send(); return; }
    this.clearDeadline();
    previous.addEventListener('close', send);
    this._stopWaiting = () => previous.removeEventListener('close', send);
    this._deadline = setTimeout(send, JOIN_MS);
  }

  _watch(ms, joining = false) {
    this.clearDeadline();
    const ws = this.ws;
    this._deadline = setTimeout(() => {
      if (this.ws !== ws) return;
      if (joining) this._closingJoin = ws;
      this.failAttempt();
    }, ms);
  }

  clearDeadline() {
    clearTimeout(this._deadline);
    this._deadline = null;
    this._stopWaiting?.();
    this._stopWaiting = null;
  }

  close() {
    this.clearDeadline();
    this._closingJoin = null;
    super.close();
  }
}
