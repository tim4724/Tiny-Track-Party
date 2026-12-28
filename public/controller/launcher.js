// The Paper Balloon launcher shell (CONTRACT.md) — everything that only means
// something when this page is hosted inside the native launcher (the Android
// app's WebView or the iOS app's WKWebView), in one file so the rest of the
// controller can read as a plain web page. This is the one module that reads
// window.PaperBalloonHost. The bridge exists only inside the launcher, so its
// PRESENCE is the shell gate, and every touchpoint on it is feature-detected on
// top of that — the same deployed controller keeps working untouched in a plain
// browser.
//
// `pb*` is the launcher's RESERVED query namespace — this game mints no param
// starting with `pb`, and ignores any it doesn't know, since they may be
// addressed to the launcher rather than to us (`pbp`, which the display puts on
// the join URL to name itself, is exactly that).
import { cleanName } from '../shared/names.js';
import { hapticChain } from './Haptics.js';

const host = window.PaperBalloonHost;

export const inShell = !!host;

// §1: the player's name, shared across games and always set — the launcher makes
// one up on first run, so the shell joins without a name screen. Sanitized
// defensively anyway, exactly as the name screen's own field is. '' means a
// launcher that cannot define the property (an Android WebView too old for
// document-start scripts, which gets neither `name` nor editName()), and that
// one gets the name screen.
export const shellName = inShell && typeof host.name === 'string' ? cleanName(host.name) : '';

// §2: a rename opens the LAUNCHER's name sheet, which owns the name's rules. The
// Promise resolves to the saved name, or null when the player dismisses it.
export const canEditName = inShell && typeof host.editName === 'function';
export async function editName() {
  return cleanName(await host.editName()) || null;
}

// §3: the player's own exit. The launcher closes the web view, which ends the
// relay socket with it, so the caller neither cleans up nor navigates. canLeave
// gates every way out the shell shows (the close button, "Exit to start").
export const canLeave = !!(host && typeof host.leave === 'function');
export function leave() {
  host.leave();
}

// Report a TERMINAL session end to the launcher (§3), feature-detected +
// fire-once. Terminal = the session cannot continue (room gone/closed, join
// rejected, seat taken over). The launcher tears down the web view and returns
// home with a message, so the caller must NOT also navigate. Returns true once it
// has signalled (caller stops); false when there is no host to signal (plain
// browser, or a shell without the interface) so the caller falls back to its
// normal in-game handling.
let _sessionEnded = false;
export function endSession(reason) {
  if (!(host && host.gameEnded)) return false;
  if (_sessionEnded) return true;  // fire-once on our side too; extra calls are ignored anyway
  _sessionEnded = true;
  // Unknown reasons read as "The party ended" in older launchers.
  host.gameEnded(reason === 'room_lost' && !host.supportsRoomLost?.() ? 'room_not_found' : reason);
  return true;
}

// Which §3 reason a link state amounts to, or null when the state is recoverable
// (reconnecting, a display that may come back) and stays in-game as our own
// overlay. Pure — the caller decides whether to act on it.
export function terminalReason(state, info, inRoom) {
  if (state === 'error') {
    if (info === 'Room not found') return inRoom ? 'room_lost' : 'room_not_found';
    return info === 'Room is full' ? 'game_full' : 'game_ended';
  }
  if (state === 'replaced') return 'replaced';
  if (state === 'room_closed') return inRoom && info?.interrupted ? 'room_lost' : 'game_ended';
  // Even after retries run out ('lost'), the room may still be live.
  return null;
}

// §12: the Haptics backend — transients as primitives, and the brake rumble as
// a timed sequence where the launcher has that call, so both cues sit under ONE
// Android setting (the launcher's are media vibration; the WebView's own
// navigator.vibrate files under touch feedback). A launcher without the
// sequence call keeps the rumble on §11's vibrate, which both apps provide.
// Undefined outside the shell (and in a launcher too old for `haptic`), so
// Haptics falls back to vibrate for everything.
export const hapticBackend = host && typeof host.haptic === 'function'
  ? {
      play: (primitive, scale) => host.haptic(primitive, scale),
      vibrate: typeof host.hapticComposition === 'function'
        ? (p) => host.hapticComposition(hapticChain(p))   // [] on vibrate(0) = the contract's stop
        : undefined,
    }
  : undefined;

// System back (§9): where a back goes. 'off' keeps the screen edges gameplay
// input and the close button the only exit; 'page' hands each back to
// window.PaperBalloon.back (Android only — iOS never steps back inside the
// page); 'leave' lets the launcher leave the game directly, which on iOS is the
// swipe back to home. Deduped on transitions — the contract expects state
// changes, not chatter — and feature-detected like every other touchpoint.
let _backMode = null;
export function setBackMode(mode) {
  if (!(host && typeof host.setBackMode === 'function')) return;
  if (mode === _backMode) return;
  _backMode = mode;
  host.setBackMode(mode);
}

// The launcher calls this once per back, only in 'page' mode. Return true =
// consumed (a dialog closed), anything else = the launcher leaves the game.
export function installBackHook(onBack) {
  window.PaperBalloon = window.PaperBalloon || {};
  window.PaperBalloon.back = () => onBack() === true;
}
