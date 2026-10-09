// GameNet — shared base for DisplayNet and ControllerNet.
// Owns the party (PartyConnection) and fastlane (PartyFastlane) references and
// centralises the STUN config and the helpers both sides need: _initFastlane and
// _isSignal. The page-specific subclasses handle everything else (room creation
// vs join, roster, game message routing).
//
// Relies on classic scripts having loaded PartyFastlane and protocol.js before
// any ES module runs (guaranteed by the HTML <head> load order).

// The kit tears down by index. The old peer's close can arrive after a
// replacement has taken that same index. Detach both objects before close().
export function detachFastlanePeer(peer) {
  peer.pc.onicecandidate = peer.pc.ondatachannel = peer.pc.onconnectionstatechange = null;
  const ch = peer.channel;
  if (ch) ch.onopen = ch.onmessage = ch.onclose = ch.onerror = null;
}

export class GameNet {
  constructor() {
    this.party = null;
    this.fastlane = null;
  }

  // Create/replace the fastlane for `selfIndex`. Tears down any existing one.
  // All PartyFastlane constructor options (onInput, onPeerReady, onPeerClosed,
  // emitIdleHeartbeat, …) can be passed through `opts`.
  _initFastlane(selfIndex, opts = {}) {
    const { PartyFastlane, STUN_URL } = window;
    // The display injects a subclass whose NETCODE runs in wasm (the WebRTC
    // handshake is inherited from the kit). Unset, this is the kit class.
    const Impl = this.FastlaneImpl || PartyFastlane;
    if (this.fastlane) { this.fastlane.closeAll(); this.fastlane = null; }
    // The fastlane is an enhancement, not a requirement. With WebRTC absent
    // (old phones, privacy browsers/policies that disable it) the kit's
    // constructor throws — leave this.fastlane null instead: every caller
    // treats null as "relay carries everything". AirConsole's controller sets
    // window.PartyFastlane to null for the same answer (controller-airconsole.js).
    if (typeof RTCPeerConnection === 'undefined' || !Impl) return;
    this.fastlane = new Impl({
      selfIndex,
      iceServers: [{ urls: STUN_URL }],
      sendSignal: (peerIdx, sig) => { if (this.party) this.party.sendTo(peerIdx, sig); },
      ...opts,
    });
  }

  // Returns true if `data` was an RTC signal consumed by the fastlane.
  _isSignal(from, data) {
    return !!(this.fastlane && this.fastlane.handleSignal(from, data));
  }
}
