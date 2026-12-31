// Controller entry — name → lobby → drive. A dumb renderer: it holds no game
// content, driving every screen off the display's retained room snapshot
// (LOBBY_UPDATE / set_state). Tilt steering + brake stream as CONTROL to the
// display; ITEM lights the USE button (place/lap + the race HUD live on the big
// screen). Car images load by id from the web host.
//
// What is LEFT here is the session: this phone's view of the room (identity,
// roster, pick, which screen we belong on) and the routing that keeps it in step
// with the snapshot. The self-contained parts moved out to their own files —
// the launcher contract, the two popups, the results board, the drive surface,
// the link overlay, the stored preferences — because they were nineteen
// unrelated concerns sharing one module scope, not because the file was long.
import { ControllerNet } from './Net.js';
import { TiltInput } from './TiltInput.js';
import { Haptics, airConsoleBackend } from './Haptics.js';
import { buildCarPicker, surpriseCar } from '../shared/carPicker.js';
import { setCarSpinActive } from '../shared/carThumbs.js';
import { buildModePicker } from '../shared/trackPicker.js';
import { unpackSchematic } from '../shared/schematicCodec.js';
import { showCar, applyLatencyChip, renderReadyFoot, NEXT_RACE_NOTE } from './ui.js';
import { createWakeLock } from '../shared/wakeLock.js';
// Sanitize a display name to the wire limit (trim + ≤16 chars). The cap is
// shared with the display's own re-clamp of an incoming HELLO, so it lives in
// shared/names.js — one function, imported by both pages and driven directly by
// tests/wire-compat.test.js. Returns '' for blank input; a shell without a
// launcher name keeps '' and falls back to the name screen.
import { cleanName } from '../shared/names.js';
import { inShell, shellName, canEditName, editName, leave, endSession, terminalReason, setBackMode, installBackHook, hapticBackend, canLeave } from './launcher.js';
import { storedName, saveName, storedMode, saveMode, storedCarIndex, saveCarIndex, storedPaint, savePaint, storedSkins, saveSkins, storedInputMode, saveInputMode } from './prefs.js';
import { showConn, hideConn, connShown, linkCopy, initLinkStatus } from './linkStatus.js';
import { initModals, onEnterLobby, closeAnyModal, anyModalOpen, closeTopModal, refreshSettingsState, refreshMotionState, openStarsPopup, openLeaveCupPopup, closeLeaveCupPopup } from './modals.js';
import { initCloseButton, syncCloseButton } from './closeButton.js';
import { initPauseMenu, setPauseOverlay, isPauseShown, continueRace } from './pauseMenu.js';
import { renderResultsBoard } from './resultsBoard.js';
import { buildPaintPicker } from './paintPicker.js';
import { initDriveSurface, startDriving, stopDriving, isDriving, setInputMode, setHeldItem, resetHeldItem } from './driveSurface.js';
import { initRaceStats, resetRaceStats, noteJoined, noteRtt, noteLink, noteFastlane, noteRace } from './raceStats.js';
import { initFeedback, syncFeedbackAsk, askOnLeaving, resetFeedback, feedbackOpen, closeFeedback } from './feedback.js';
import { initOrientation, keyboardUp } from './orientation.js';
import { initPressPaint } from './press.js';
import { offerPlatform, showAppOffer, dropAppOffer } from './appOffer.js';

const { MSG, ROOM_STATE } = window;
const el = (id) => document.getElementById(id);

// The AC entry must stay off the relay even if its SDK fails.
const acEntry = document.body.classList.contains('airconsole');
const acBoot = window.__acController || null;
let waitingForPrefs = !!acBoot;
let acDefaultPick = false;

const screens = { name: el('name'), lobby: el('lobby'), game: el('game'), results: el('results') };
// Screen "depth": name is the entry point (0); every in-room screen sits one
// level above it (1). lobby↔game↔results are same-level shuffles. Used to push a
// browser-history entry only on the forward step into the room, so the back
// button / phone back gesture pops cleanly back to name entry. See `show`.
const SCREEN_ORDER = { name: 0, lobby: 1, game: 1, results: 1 };
let currentScreen = null;
function show(name) {
  const prev = currentScreen;
  currentScreen = name;
  if (name !== 'lobby') {
    clearStartPending();
    clearLockedHint();
  }
  // Likewise the leave-cup question belongs to the screen that asked it: the
  // intermission board, or the pause menu over the race.
  if (name !== prev) closeLeaveCupPopup();
  if (name !== 'results') closeFeedback();
  for (const k of Object.keys(screens)) screens[k].classList.toggle('hidden', k !== name);
  if (name === 'lobby' || prev === 'lobby') syncCarSpin();
  syncThemeColor();
  // Push history only when stepping UP a level (name → lobby). Same-level and
  // back transitions don't push. Back restores this entry when it dismisses a
  // dialog, otherwise it takes the player back to the name screen.
  // In the shell the launcher owns the back gesture (§9) and the close button
  // leaves through it (§3), so we push nothing — our own back handling would
  // fight it.
  if (!inShell && (SCREEN_ORDER[name] || 0) > (SCREEN_ORDER[prev] || 0)) history.pushState({ screen: name }, '');
  syncShellBack();
  syncCloseButton(name);
}

// A browser's address bar follows the page: the player's colour while driving,
// paper elsewhere. The launcher reads the same tag for its name sheet (§2),
// which stays on paper. The AirConsole entry has no tag: the colour belongs
// to AirConsole's own page around the frame (gen-airconsole-html.mjs).
const themeColor = document.querySelector('meta[name="theme-color"]');
const paperColor = themeColor && themeColor.content;
function syncThemeColor() {
  if (inShell || !themeColor) return;
  themeColor.content = currentScreen === 'game' ? getComputedStyle(document.body).backgroundColor : paperColor;
}

// Shell §9: tell the launcher where a back goes. An open popup or a paused race
// is 'page' (back closes the popup or continues, see the back hook at the
// bottom; on iOS they close by their own buttons). The lobby and results screens
// are 'leave', the launcher's own exit. 'off' only while actually DRIVING, where
// the screen edges must stay steering input. The link and turn-your-phone
// overlays cover all of that with their own way out. Re-derived on every screen
// change, popup toggle and pause flip; setBackMode dedupes the transitions.
const portrait = window.matchMedia('(orientation: portrait)');
const covered = () => connShown() || portrait.matches;
portrait.addEventListener('change', syncShellBack);
function syncShellBack() {
  if (!inShell) return;
  setBackMode(covered() ? 'leave' : anyModalOpen() || feedbackOpen() || isPauseShown() ? 'page'
    : currentScreen === 'game' ? 'off' : 'leave');
}

// haptics — vibrate the phone (ignored where unsupported; iOS Safari has no
// navigator.vibrate, the Paper Balloon iOS launcher supplies one). The player's eyes
// are on the main display, not the phone, so a buzz is how the phone confirms
// something landed. ONE motor, so every cue routes through this instance: a
// transient fired while the brake rumble is running would otherwise silence it
// until the next renewal. Cues are NAMED effects (Haptics.js EFFECTS); the
// launcher plays them as native primitives where it can, and on AirConsole the
// SDK does (navigator.vibrate is blocked by the AC iframe's permissions policy).
const haptics = new Haptics(acBoot ? airConsoleBackend(acBoot.airconsole, window.AirConsole.VIBRATE) : hapticBackend);
const buzz = (name) => haptics.tick(name);

let myColorIndex = null;
let mySkinIndex = 0;
let restoreLook = null;
const pendingCars = [];
let pendingColors = [];
let pendingReady = null;   // the Ready we asked for and no snapshot has shown yet
let modeRequested = false;
let myCarIndex = 0;
let myName = '';           // this player's name, shown at the top of the lobby
let amHost = false;
let roster = [];           // latest lobby roster (for the host name in the wait text)
let hostPeerIndex = null;
let displaySoundOn = true; // the DISPLAY's mute state (snapshot soundOn) — the host's Sound setting renders it
let displayFrameRate = null; // the snapshot's frameRate {half, fullHz, halfHz}, null where the TV holds 60 and offers no choice
// Chooser content, driven entirely off the display (the CHOOSER message, or an
// older display's snapshots; see adoptChooser) — the phone bundles none of it, so
// it can't diverge from a differently-versioned display. Car images load by id
// from the web host (carThumbs.js).
let trackCatalog = [];     // [{id,name,svg,cup,cupName,cupDifficulty}] — chooser.tracks
let trackCatalogRaw = '';  // the packed chooser.tracks it was decoded from (skip re-decoding per push)
let carCatalog = [];       // [{id,name,stats}] — chooser.cars
let skinNames = null;         // chooser.skins, each car's; null from a display that cannot paint cars
const mySkins = storedSkins();   // the skin this phone last gave each car, by model id
let colorPalette = (window.CAR_COLORS || []).slice(); // chooser.colors (bundled palette = pre-chooser fallback)
const liveryOf = (i) => colorPalette[i] || '#888';
let selectedMode = null;   // current pick {mode:'cup'|'random'|'tour', cupId?, randomRaces?} (host-controlled, echoed to all)
let displayMode = null;    // pick the display last reported (LOBBY_UPDATE snapshot); null = it has none
let progressData = null;   // snapshot.progress — the couch's stars/locks (lobby only; cached like tracks)
let lobbyTab = 'car';      // the host's lobby page: 'car' | 'race' (non-hosts only ever see 'car')
let amReady = false;       // my lobby ready flag (optimistic; LOBBY_UPDATE confirms)
// The host's Start press, held until the display answers it. Unlike every other
// optimistic flag here it needs a way OUT on its own: the display validates
// START_GAME and a refusal (no track, no scene) publishes nothing at all, so
// there is no snapshot coming to clear this one. See armStartGiveUp.
let startPending = false;
let startGiveUpTimer = null;
let inResults = false;     // showing the results overlay (my car finished / race over)
// Joined while a race was already running (the snapshot says our inRace is
// false): we have
// no car out there, so we wait on the lobby screen — car picker live, no ready
// button — and ignore the current race's broadcasts. The display seats us
// automatically when the next race builds its field; GAME_END (back to the
// lobby) clears the flag.
let waitingForNextRace = false;
let lastStandings = null;  // latest STANDINGS payload — the results button reads its series to pick its message
let region = null;         // the relay's region, off the last snapshot that named it (only results boards do)
// The cup just played, from the lobby that follows it until the next cup starts:
// what leaving from that lobby is asked about (feedbackCup). Its race stats are
// kept as long (raceStats.js).
let finishedCup = null;
let roomState = null;      // the last snapshot's, so a return to the lobby is seen once

// Keep the phone's screen on while seated in a room: tilt steering means whole
// races go by without a touch, so the screen would otherwise dim and lock
// mid-race. Held from join (lobby included — waiting on the host shouldn't dim
// either) until the player backs out; re-acquired on tab return (the browser
// drops the lock whenever the phone is pocketed / the tab hidden).
const wakeLock = createWakeLock();

// Latency chip (bottom-right). Stays hidden until the first reading lands so it
// never flashes on the pre-join name screen. See applyLatencyChip in ui.js.
const latencyEl = el('latency');

function resetLobbyRequests() {
  restoreLook = joinLook() ?? {};
  // A cold greeting can only guess the model order. Resolve its skin by
  // the display's model id once the chooser arrives. A live seat knows it.
  if (myColorIndex == null) delete restoreLook.skinIndex;
  pendingCars.length = pendingColors.length = 0;
  pendingReady = null;
  modeRequested = false;
}

// The relay was too busy to pass on something we sent (Net.js). Ask again for
// what the display has not confirmed. Never for Start or a pause: those are
// moments, and the player presses again.
function resendUnconfirmed() {
  if (currentScreen !== 'lobby') return;
  const car = pendingCars.pop();
  const color = pendingColors.pop();
  pendingCars.length = pendingColors.length = 0;
  if (car) requestCar(car.carIndex, car.skinIndex);
  if (color != null) requestColor(color);
  if (pendingReady != null) net.send(MSG.SET_READY, { ready: pendingReady });
  if (modeRequested) net.send(MSG.SELECT_MODE, selectedMode);
}

const net = new ControllerNet({
  joinLook,
  isDriving: () => !document.hidden && isDriving(),
  onJoined: () => { resetLobbyRequests(); setStatus(''); hideConn(); wakeLock.enable(); noteJoined(); },
  onStatus: (state, info) => {
    if (state === 'display_gone') resetLobbyRequests();
    if (!info?.alreadyCounted) noteLink(state, info);
    if (state === 'reconnecting' && info.driving) return; // direct controls still work
    // Any status callback means the clean join→lobby path didn't carry us all the
    // way through, so re-enable the join form. It's a no-op once we've moved off
    // the name screen (the button is hidden), but it prevents a player getting
    // stuck on a disabled button — display gone, kicked, or reconnect exhausted.
    setJoining(false);
    // The launcher closes the WebView on a terminal error (§3). Only a
    // snapshot confirming our seat puts us in a room, even on an auto-join.
    if (inShell) {
      const reason = terminalReason(state, info, net.wasSeated);
      if (reason && endSession(reason)) return;
    }
    const { status, conn } = linkCopy(state, info);
    if (status != null) setStatus(status);
    // A refused join (checkRoom's answer included) or a closed room: drop the
    // offer, so the name screen's status line says why.
    if (state === 'error' || state === 'room_closed') dropAppOffer();
    // Automatic retries leave a feedback draft open underneath.
    if (state !== 'reconnecting') closeFeedback();
    // Only the name form has its own status and Join button. A launcher
    // that skips it needs the overlay even before the first snapshot.
    if (conn && currentScreen !== 'name') showConnectionOverlay(conn);
  },
  onMessage: handleMessage,
  onRtt: (halfMs, viaFastlane) => { applyLatencyChip(latencyEl, halfMs, viaFastlane); noteRtt(halfMs, viaFastlane); },
  onFastlane: noteFastlane,
  onResend: resendUnconfirmed
});

// The way out — the close button, and the link overlay's "Exit to start". In
// the launcher: hand over (§3); closing the web view ends the socket, and we do
// not navigate. In a browser: pop the room's history entry — the popstate
// handler runs the real leave (leaveToName), exactly as the back gesture would,
// keeping the stack clean. Fullscreen stays: the name screen may ask how the cup
// was, and any tap would only go fullscreen again (orientation.js); that
// screen's own X is the way out of it. Either way a player walking
// out of a cup may be asked how it was (feedback.js askOnLeaving): in the app
// that happens HERE, the room dropped under the form and leave() once it
// closes, because nothing of the page runs after leave(). Not under the
// turn-your-phone overlay, which would cover the question.
function exitRoom() {
  if (acEntry) return;
  buzz('tap');
  closeFeedback();
  if (canLeave) {
    if (!portrait.matches && askOnLeaving(feedbackCup(), leave)) dropRoom(); else leave();
    return;
  }
  if (inShell) leaveToName();   // no history entry to pop
  else if (currentScreen !== 'name') history.back();
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// Dismiss room controls that may be stale on reconnect.
function showConnectionOverlay(conn) {
  closeAnyModal();
  showConn(conn);
}

const showRedialing = () => showConnectionOverlay({ title: 'Reconnecting…', msg: '', retry: false });

initLinkStatus({
  onRetry: () => {
    buzz('tap');
    showRedialing();
    net.retry();
  },
  onLeave: exitRoom,
  onToggle: syncShellBack
});

// The network came back (Wi-Fi rejoined, airplane mode off): redial a dropped
// link now instead of waiting out the backoff, or for a tap once it gave up.
window.addEventListener('online', () => {
  if (net.redialIfDown() && currentScreen !== 'name') showRedialing();
});
window.addEventListener('storage', () => net.stopIfReplaced());
initCloseButton(exitRoom);

const tilt = new TiltInput({
  surface: el('game'),
  // sendControl (not send) — the sensor-rate stream is gated down to what the display
  // doesn't already hold. See InputGate.js.
  onControl: (c) => net.sendControl(c),
  onMotionState
});

// Steering input mode — 'tilt' (default) or 'buttons', remembered per device.
// setInputMode applies it everywhere (TiltInput signal path + the #game mode
// class); the Settings popup's seg drives changes through here. A page that
// can't get tilt can never steer by it, so it's forced onto buttons and the
// settings card shows Tilt disabled (refreshSettingsCard).
//
// Where tilt is unsupported the mode is FORCED, not chosen, so it isn't saved:
// the stored pref only means anything where tilt exists, and the same browser
// on a page that does get the sensors must not inherit a fallback as a
// preference. Every caller goes through here, so the rule holds in one place —
// the startup seed below, the Settings seg, the background fallback and the
// heal that undoes it alike.
let inputMode = tilt.motionState === 'unsupported' ? 'buttons' : storedInputMode();
function applyInputMode(mode) {
  inputMode = mode;
  if (tilt.motionState !== 'unsupported') saveInputMode(mode);
  setInputMode(mode);
}

// The phone joins on tilt optimistically and TiltInput settles delivery in the
// background, so the verdict lands whenever it lands — often with the first-run
// Settings card already up. Act on it here, and redraw what shows it.
//
// No sample in time → buttons, unsaved, so the stored pref still says what the
// player chose. A late sample takes the verdict back → back onto the stored
// pref. That can never override a deliberate Buttons pick: applyInputMode
// declines to save while the state is 'unsupported', so a stored 'tilt' is the
// player's own preference, untouched by the fallback that ignored it.
function onMotionState() {
  if (tilt.motionState === 'unsupported' && inputMode === 'tilt') applyInputMode('buttons');
  else if (inputMode !== 'tilt' && tilt.haveTilt && storedInputMode() === 'tilt') applyInputMode('tilt');
  refreshMotionState();
}

initModals({
  screens, tilt, buzz,
  playerName: () => myName || 'Racer',
  getInputMode: () => inputMode,
  setInputMode: applyInputMode,
  // The host-only Sound row — the DISPLAY's mute, not this phone's.
  // Optimistic like every lobby control: the next LOBBY_UPDATE's soundOn
  // (echoed by the display's republish) is the truth.
  isHost: () => amHost,
  getSoundOn: () => displaySoundOn,
  setSoundOn: (on) => { displaySoundOn = on; net.send(MSG.SET_SOUND, { on }); },
  // The host-only Graphics row (Performance / Quality), the same optimistic shape.
  getFrameRate: () => displayFrameRate,
  setHalfRate: (half) => {
    if (displayFrameRate) displayFrameRate = { ...displayFrameRate, half };
    net.send(MSG.SET_FRAME_RATE, { half });
  },
  // Both ways of ending the cup return everyone to the lobby.
  leaveCup: () => net.send(MSG.RETURN_TO_LOBBY),
  onModalToggle: syncShellBack
});
initDriveSurface({ tilt, buzz, haptics });
initRaceStats({ isDriving, inputMode: () => inputMode, fastlaneUp: () => net._fastlaneUp() });
initFeedback({ buzz, onToggle: syncShellBack });
setInputMode(inputMode);
// "The platform owns the device" covers AirConsole too: the SDK pins the
// orientation (see the bootstrap's constructor options), and fullscreen
// requests from inside the AC iframe are its host's business, not ours.
initOrientation({ inShell: inShell || !!acBoot });
initPressPaint();

function setStatus(t) { el('name-status').textContent = t; }
// Lock the join form while a connection is in flight so a double-tap can't fire
// two joins; unlocked again only if the attempt errors out (success navigates
// away to the lobby).
function setJoining(on) {
  el('name-input').disabled = on;
  syncJoinButton();
}
// Join needs a name: a blank or all-space field keeps it disabled, so nobody
// joins under an anonymous default. A disabled default button also blocks the
// keyboard's Go/Enter (implicit submission).
function syncJoinButton() {
  const input = el('name-input');
  el('join-btn').disabled = input.disabled || !cleanName(input.value);
}

// The display's pick as {mode, cupId, trackId} (the LOBBY_UPDATE snapshot
// carries it flat). A display that predates modes sends a bare trackId — read it as an
// exact pick so a mid-deploy pairing still works.
function modeFrom(data) {
  if (data.mode) {
    return {
      mode: data.mode,
      cupId: data.cupId != null ? data.cupId : null,
      // How long a Random run is (0 = endless). The display owns it — it clamps
      // whatever we sent — so the picker's length tiles read it back from here.
      // null when the snapshot carries none, which lets the picker apply its own
      // default instead of reading the absence as endless.
      randomRaces: Number.isInteger(data.randomRaces) ? data.randomRaces : null,
      trackId: data.trackId != null ? data.trackId : null
    };
  }
  if (data.trackId != null) return { mode: 'track', cupId: null, randomRaces: null, trackId: data.trackId };
  return null;
}

function handleMessage(data) {
  switch (data.type) {
    // The retained room snapshot (set_state) is the single source of truth:
    // identity, roster, selection, and which screen we belong on. Replayed on
    // every (re)join and pushed on every change, so a reconnecting phone
    // recovers its whole state here — no unicast WELCOME round-trip to miss.
    case MSG.LOBBY_UPDATE:
      syncRoom(data);
      break;
    // The picker content, once per (re)join. Net.js holds back every snapshot
    // that names it until it is here, so the next syncRoom renders with it.
    case MSG.CHOOSER:
      adoptChooser(data);
      break;
    // Transient haptic tick (3..2..1..GO). The snapshot owns the screen; this is
    // just the buzz plus a fresh-race USE reset.
    case MSG.COUNTDOWN:
      if (waitingForNextRace || inResults) break;
      if (data.n >= 0) buzz(data.n > 0 ? 'count' : 'go');
      setHeldItem(null);               // USE off at the line — ITEM relights it once boxes roll
      break;
    // Held item → lights the USE button. Per-owner, so it rides its own message
    // (on change + once on reconnect), never the shared room snapshot.
    case MSG.ITEM:
      if (inResults) break;
      setHeldItem(data.item);
      break;
  }
}

// Chooser content, display-authoritative: a current display sends it as the
// CHOOSER message, an older one puts it on every snapshot (tracks in the lobby
// only), so keep the last set of each key.
function adoptChooser(data) {
  if (data.cars) carCatalog = data.cars;
  if (data.colors) colorPalette = data.colors;
  if (data.skins) skinNames = data.skins;
  // Each track's svg rides as a packed base64 string (RDP + uint8); decode it
  // back to the { viewBox, d, start } the picker renders. An older display sends
  // the same catalogue on EVERY lobby push, so only re-decode when it changed.
  if (data.tracks) {
    const raw = JSON.stringify(data.tracks);
    if (raw !== trackCatalogRaw) {
      trackCatalogRaw = raw;
      trackCatalog = data.tracks.map((t) => ({ ...t, svg: unpackSchematic(t.svg) }));
    }
  }
}

// Land this phone on the screen the snapshot describes, and adopt its identity /
// roster. Idempotent by design: it runs on every replay and every push, so each
// branch must be a safe no-op when we're already there.
function syncRoom(data) {
  hideConn();   // the snapshot reached us ⇒ the relay link + the display are alive

  adoptChooser(data);   // an older display's snapshot; a current one's carries none
  if (data.progress) progressData = data.progress;

  roster = data.players || [];
  hostPeerIndex = data.hostPeerIndex;
  amHost = net.isHost(hostPeerIndex);
  // A handover can happen without leaving pause or the intermission board.
  if (!amHost) closeLeaveCupPopup();
  // The display's mute state — absent (an older display) means sound ON. Keep
  // the open settings card in step: a host handover or the TV's own mute
  // button can move it while the card is up.
  displaySoundOn = data.soundOn !== false;
  // Absent unless the TV could not hold 1080@60 — and the row hides with it.
  displayFrameRate = data.frameRate || null;
  refreshSettingsState();
  displayMode = modeFrom(data);
  if (displayMode) selectedMode = displayMode;
  if (displayMode || !amHost) modeRequested = false;

  const me = roster.find((p) => p.peerIndex === net.peerIndex);
  // The first replay after `joined` can arrive before our HELLO is seated — wait
  // for the push that includes us instead of routing off a roster we're not in.
  if (!me) return;
  myColorIndex = me.colorIndex;
  mySkinIndex = me.skinIndex ?? 0;
  if (me.carIndex != null) myCarIndex = me.carIndex;
  // Keep the phone's name through older displays' placeholder seats and
  // snapshots still in flight when the player renames themselves.
  amReady = !!me.ready;
  if (amReady === pendingReady || data.roomState !== ROOM_STATE.LOBBY) pendingReady = null;
  // A reconnect to a locked or racing seat inherits that car, including
  // when the driver returns to the lobby on a replacement phone.
  if (!amReady && (data.roomState === ROOM_STATE.LOBBY || me.inRace === false)) {
    syncLobbyLook();
  } else {
    restoreLook = null;
    pendingCars.length = pendingColors.length = 0;
  }
  applyLivery();

  const rs = data.roomState;
  if (!amHost || rs !== ROOM_STATE.LOBBY) acDefaultPick = false;
  const cupOver = rs === ROOM_STATE.LOBBY && roomState != null && roomState !== ROOM_STATE.LOBBY;
  const midRace = rs === ROOM_STATE.COUNTDOWN || rs === ROOM_STATE.PLAYING;
  // A rejoining phone can miss the whole lobby. A race after the final
  // board is a new cup too. Ordinary intermissions keep their stats.
  const afterFinal = roomState === ROOM_STATE.RESULTS && lastStandings?.over &&
    (!lastStandings.series || lastStandings.series.final);
  const newCup = (rs !== ROOM_STATE.LOBBY && !!finishedCup) || (midRace && afterFinal);
  roomState = rs;
  if (rs !== ROOM_STATE.RESULTS || newCup) resetFeedback(newCup);
  if (newCup) { resetRaceStats(); finishedCup = null; lastStandings = null; }
  waitingForNextRace = midRace && me.inRace === false;
  const board = data.standings;
  if (board) lastStandings = board;
  if (data.region) region = data.region;
  // My car is home (finished, or the race is over) → the results board owns my
  // screen even while others are still out.
  const mineDone = board && (board.over || (board.order || []).some((o) => o.playerId === net.peerIndex && o.finished));

  if (rs === ROOM_STATE.RESULTS || (midRace && !waitingForNextRace && mineDone)) {
    if (board) { renderResults(board, rs, data.trackId); showResultsScreen(); }
  } else if (midRace && !waitingForNextRace) {
    // Drop into the live race (or the countdown — tilt streams so the display reacts).
    inResults = false;
    show('game');
    el('drive-hud').classList.remove('hidden');  // pause + settings ride inside it
    setPauseOverlay(!!data.paused);  // re-raise a pause missed while away
    if (data.paused) haptics.stopLoop();
    startDriving(myName || 'Racer', !!data.paused); // stream tilt to our car, or hold it under the pause
  } else if (waitingForNextRace && board && board.over) {
    // Late joiner and the FINAL board is up — it lists us as "Next race", so join
    // everyone on the results screen.
    renderResults(board, rs, data.trackId); showResultsScreen();
  } else {
    // Lobby proper, or waiting on the next race. May be reached FROM the game
    // screen (display reloaded mid-race), so shut the drive surface down.
    if (rs === ROOM_STATE.LOBBY) {
      waitingForNextRace = false; inResults = false;
      if (cupOver) finishedCup = feedbackCup();
      lastStandings = null;
    }
    const entering = currentScreen !== 'lobby';
    stopDriving();
    setPauseOverlay(false);
    renderLobby();
    show('lobby');
    // Teach controls / surface blocked motion once, on entry, but not before the
    // player has answered the motion prompt: a denial picks the popup.
    if (entering && !waitingForPrefs) motionAsked.then(() => {
      if (currentScreen === 'lobby' && !connShown() && !anyModalOpen()) onEnterLobby();
    });
  }
}

// --- results ---
// Switch the phone to the results board. Stops driving (the car is on autopilot
// now) and clears the pause UI so a still-racing player's pause can't surface
// over the board.
function showResultsScreen() {
  if (!inResults) { inResults = true; stopDriving(); }
  setPauseOverlay(false);
  show('results');
}

// The name of the car in `peerIndex`'s seat, off the roster and catalogue the
// snapshot carries (a board row names a player, never their car).
function carOf(peerIndex) {
  const p = roster.find((r) => r.peerIndex === peerIndex);
  const car = p && carCatalog[p.carIndex];
  return car ? car.name : null;
}

// A controller can be paired with a display that orders its models differently.
function myCarModel() {
  return carCatalog[myCarIndex]?.id ?? myCarIndex;
}

// How this phone's car is painted. A display with no skins to offer draws the
// cars in their own colours, and so do the pictures here (shared/carArt.js).
const myLook = () => (skinNames ? { colorIndex: myColorIndex, skinIndex: mySkinIndex } : {});

// What car `i` is to wear: the skin this phone last gave it, its own livery until then.
function skinOf(i) {
  const skin = mySkins[carCatalog[i]?.id];
  return Number.isInteger(skin) && skinNames?.[i]?.[skin] ? skin : 0;
}

function renderResults(data, roomState, trackId) {
  const meId = net.peerIndex;
  renderResultsBoard(data, { model: myCarModel(), look: myLook(), meId, hostPeerIndex, amHost, liveryOf, roomState });
  if (data.over && roomState === ROOM_STATE.RESULTS) noteRace(data, { meId, trackId, carOf });
  syncFeedbackAsk(data, roomState, meId, feedbackCup());
}

// The cup feedback.js asks about: off the board's series, or mid-race, where
// the live standings carry none, off the host's pick (a cup's name from the
// catalogue; Random and the World Tour go by their id alone there). In the
// lobby after a cup, that cup.
function feedbackCup() {
  if (finishedCup) return finishedCup;
  const s = lastStandings && lastStandings.series;
  const cupId = s ? s.cupId : displayMode && (displayMode.cupId || displayMode.mode);
  const track = !s && trackCatalog.find((t) => t.cup === cupId);
  return { car: carOf(net.peerIndex), cupId, cupName: s ? s.cupName : track && track.cupName, region };
}

const hostPlayer = () => roster.find((p) => p.peerIndex === hostPeerIndex);

function applyLivery() {
  document.documentElement.style.setProperty('--car', liveryOf(myColorIndex));
  syncThemeColor();
  // The host can change while a guest has Settings open, including mid-race.
  el('tv-seg').style.setProperty('--host-color', liveryOf(hostPlayer()?.colorIndex));
  showCar(el('paused-car'), myCarModel(), myLook());
}

// The display supplies the model catalogue. Only the selected car turns,
// and ready locks the pick until the player opts back into choosing.
function renderLobby() {
  maybeAutoSelectMode();    // host: leave the display's plain diorama for the 3D preview right away
  el('me-name').textContent = myName || 'Racer';
  renderLobbyPage();
  buildCarPicker({ gridEl: el('carpick'), selected: myCarIndex, onPick: chooseCar, canPick: !amReady, cars: carCatalog, look: myLook(),
    skins: carCatalog.map((_, i) => (i === myCarIndex ? mySkinIndex : skinOf(i))), skinEl: el('skinpick') });
  renderPaint();
  renderModePicker();
  renderLobbyFoot();
}

// The colours in the ribbon and the skins on the panel. Ready locks both, like
// the tiles' own picks.
function renderPaint() {
  el('surprise-btn').classList.toggle('hidden', amReady);
  el('paintpick').classList.toggle('hidden', !skinNames || amReady);
  el('skinpick').classList.toggle('hidden', !skinNames);
  if (!skinNames) return;
  buildPaintPicker(el('paintpick'), el('skinpick'), {
    model: myCarModel(), colors: colorPalette, skins: skinNames[myCarIndex] ?? [], colorIndex: myColorIndex, skinIndex: mySkinIndex,
    locked: amReady, taken: takenColors(), onColor: chooseColor, onSkin: chooseSkin
  });
}
const takenColors = () => new Set(roster.filter(p => p.peerIndex !== net.peerIndex && !p.awaitingHello)
  .map(p => p.colorIndex));

function renderLobbyFoot() {
  if (!amReady || amHost || waitingForNextRace) clearLockedHint();
  const hostP = hostPlayer();
  if (waitingForNextRace) {
    // Late joiner: a race is running without us. No ready button (readiness
    // gates a lobby we're not in) — pick a car and hold for the next race.
    // If host promotion lands on us mid-race (original host gone), this branch
    // still hides the start controls — acceptable: the abandoned-race timer on
    // the display returns everyone to the lobby, where we get them normally.
    el('ready-btn').classList.add('hidden');
    el('ready-note').textContent = NEXT_RACE_NOTE;
    return;
  }
  renderReadyFoot(el('ready-btn'), el('ready-note'), {
    amHost, amReady,
    lockedHint: !!lockedHintTimer,
    backEl: el('lobby-back'),     // the corner's other half: shown on the race page only
    tab: lobbyTab,                // the stepper: CAR says "Select race", RACE "Start race"
    canStart: !!selectedMode,     // host can't start without a pick (auto-picked, so ~always true)
    starting: startPending,       // the press owns the button until the display answers
    host: hostP && { name: hostP.name, color: liveryOf(hostP.colorIndex) },
    others: roster   // every non-host racer but me (for the host that's everyone else)
      .filter((p) => p.peerIndex !== net.peerIndex && p.peerIndex !== hostPeerIndex && p.connected !== false)
      .map((p) => ({ name: p.name, color: liveryOf(p.colorIndex), ready: !!p.ready }))
  });
}

// Which lobby page we're on. There is no tab strip: the action corner's two
// buttons ARE the stepper (forward is renderReadyFoot's, back is the chip
// below). Both steps come through here, so the buzz and the transition live
// here too rather than at the call sites — the forward step used to buzz and
// the back chip didn't, which is exactly the drift a shared path prevents.
function syncCarSpin() {
  setCarSpinActive(currentScreen === 'lobby' && lobbyTab === 'car' && !document.hidden);
}
document.addEventListener('visibilitychange', syncCarSpin);

function setLobbyPage(tab) {
  if (tab === lobbyTab) return;
  lobbyTab = tab;
  renderLobby();
  syncCarSpin();
  // Without a page change to explain it, the corner's label simply mutates
  // under the thumb that pressed it. The content fades; the button itself
  // deliberately does NOT move, animate or fade — it is the fixed point the
  // finger is already on. (Its node is swapped for a fresh one on a face
  // change; see renderReadyFoot.)
  const lobby = el('lobby');
  lobby.classList.remove('lobby--step');
  void lobby.offsetWidth;             // restart it when stepping twice quickly
  lobby.classList.add('lobby--step');
  buzz('tap');
}
// A race page exists only for a host with a catalogue to pick from. Anyone
// else's lobby IS the car page, so we pin them there rather than leaving a
// stale 'race' behind a vanished picker (host handover mid-lobby does exactly
// that).
function renderLobbyPage() {
  const canPickRace = amHost && trackCatalog.length > 0 && !waitingForNextRace;
  if (!canPickRace) lobbyTab = 'car';
  el('lobby').classList.toggle('lobby--race', lobbyTab === 'race');
}
el('lobby-back').addEventListener('click', () => setLobbyPage('car'));

// Mode picker — host only: one tile per cup (which runs its 4-race Grand Prix)
// then the three random runs. Sent as SELECT_MODE. Everyone else gets no picker
// at all — the big screen shows the host's pick. Also hidden until the catalog
// arrives (no snapshot yet). Layout in shared/trackPicker.js.
function renderModePicker() {
  const wrap = el('trackpick');
  if (!amHost || !trackCatalog.length || lobbyTab !== 'race') { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  buildModePicker({
    gridEl: el('track-strip'), keyEl: el('race-key'),
    catalog: trackCatalog, progress: progressData,
    selection: selectedMode, canPick: true, onPickMode: chooseMode,
    onStarsInfo: () => { buzz('tap'); openStarsPopup(progressData, trackCatalog); },
    // AirConsole's own Hero offer; only a controller may ask for it.
    onPaid: acBoot ? () => { buzz('tap'); acBoot.airconsole.getPremium(); } : null
  });
}

// Cup ids the snapshot's progression marks LOCKED. UX only — the display's
// walks refuse a locked pick regardless — but re-asserting one would silently
// no-op, and auto-picking one would strand the Start gate.
function lockedCupIds() {
  return new Set(((progressData && progressData.cups) || [])
    .filter((c) => c.locked).map((c) => c.id));
}

// A stored pick is only worth re-asserting if this catalog still backs it
// (cups can churn between visits; 'random' always resolves) AND the couch hasn't
// got it locked (a progress reset can re-lock a cup this phone once raced).
//
// 'track' — an exact single-race pick — is deliberately NOT here. The picker
// stopped offering it, so a phone still holding one in localStorage from an
// earlier version must fall through to the first cup rather than re-assert a
// pick no tile can show as picked.
function modeInCatalog(m) {
  if (!m) return false;
  const locked = lockedCupIds();
  if (m.mode === 'random') return true;
  if (m.mode === 'tour') return !(progressData && progressData.tourPaid)
    && trackCatalog.some((t) => t.cup);   // needs cups to tour, and not sold
  if (m.mode === 'cup') return !locked.has(m.cupId) && trackCatalog.some((t) => t.cup === m.cupId);
  return false;
}

// The host supplies a missing pick on join or after the display reloads.
// Several roster snapshots can arrive before the first answer. Asking again
// on each of them would deal another random track every time.
function maybeAutoSelectMode() {
  if (!amHost || !trackCatalog.length) return;
  // AirConsole: a saved cup can arrive after the default pick, or unlock when
  // the screen receives another controller's record. Only replace our default.
  if (acDefaultPick && !startPending && modeInCatalog(storedMode())) {
    acDefaultPick = false;
    selectedMode = storedMode();
    modeRequested = true;
    net.send(MSG.SELECT_MODE, selectedMode);
    return;
  }
  // A lock can close under the pick we hold (AirConsole's last Hero leaving):
  // the display would refuse to start it, so fall back to an open one.
  const lockable = selectedMode?.mode === 'cup' || selectedMode?.mode === 'tour';
  const lockedPick = lockable && !startPending && !modeInCatalog(selectedMode);
  if (!lockedPick && (displayMode || modeRequested)) return;
  if (!modeInCatalog(selectedMode)) {
    const stored = storedMode();
    // The first UNLOCKED cup — auto-picking a locked one would send a pick the
    // display silently refuses, stranding the Start gate.
    const locked = lockedCupIds();
    const firstCup = trackCatalog.find((t) => t.cup && !locked.has(t.cup));
    const available = modeInCatalog(stored);
    if (!available && !firstCup) return;   // nothing pickable to assert
    acDefaultPick = !!acBoot && !available;
    selectedMode = available ? stored : { mode: 'cup', cupId: firstCup.cup };
  }
  modeRequested = true;
  net.send(MSG.SELECT_MODE, selectedMode);
}

function chooseMode(pick) {
  acDefaultPick = false;
  const cur = selectedMode || {};
  const same = cur.mode === pick.mode
    // The random family is never filtered: a tap that changes the run changes
    // the pick, and EVERY tap — same pick included — deals fresh track(s). Both
    // need the display.
    && (pick.mode === 'cup' ? cur.cupId === pick.cupId : false);
  if (same) return;
  selectedMode = { ...pick };  // optimistic; LOBBY_UPDATE is the source of truth
  saveMode(pick);              // remember it so the next lobby auto-picks this mode
  renderModePicker();          // move the mark now
  net.send(MSG.SELECT_MODE, pick);
  buzz('tap');
}

function chooseCar(i) {
  if (amReady || i === myCarIndex) return; // ready = car locked (tiles are disabled; belt-and-braces)
  takeCar(i);
}
// Optimistic; LOBBY_UPDATE is the source of truth.
function takeCar(i) {
  saveCarIndex(i);      // a skin pick also chooses the car wearing it
  requestCar(i);
  applyLivery();
  renderLobby();        // move the highlight now
  buzz('tap');
}

// Optimistic like the car; the display refuses a colour someone else got first.
function chooseColor(i) {
  if (amReady || i === myColorIndex) return;
  savePaint({ colorIndex: i });
  requestColor(i);
  applyLivery();
  renderLobby();
  buzz('tap');
}
// The skin goes with its car, and stays that car's.
function chooseSkin(i) {
  if (amReady || i === mySkinIndex) return;
  mySkins[myCarModel()] = i;
  saveSkins(mySkins);
  takeCar(myCarIndex);
}

// Any other car, in any of its skins.
function surprise() {
  buzz('tap');
  surpriseCar(el('carpick'), (i) => {
    if (skinNames) {
      mySkins[carCatalog[i].id] = Math.floor(Math.random() * skinNames[i].length);
      saveSkins(mySkins);
    }
    chooseCar(i);
  });
}

// A tap on the LOCKED strip — while ready the tiles are disabled with
// pointer-events off (controller.css), so the tap lands here on the container.
// Keep the hint through roster updates. Only another tap extends the timer.
let lockedHintTimer = 0;
function clearLockedHint() {
  if (!lockedHintTimer) return;
  clearTimeout(lockedHintTimer);
  lockedHintTimer = 0;
  el('ready-btn').classList.remove('btn--nudge');
}

el('carpick').addEventListener('click', () => {
  if (!amReady || amHost || waitingForNextRace) return;
  clearLockedHint();
  const btn = el('ready-btn');
  void btn.offsetWidth; // restart the wiggle when it's already run
  btn.classList.add('btn--nudge');
  lockedHintTimer = setTimeout(() => {
    clearLockedHint();
    renderLobbyFoot();
  }, 2500);
  renderLobbyFoot();
});

// Offer the saved pick with the name, so the first preview already wears it.
// The display checks every index. Once its catalogue arrives, syncLobbyLook
// also covers an older display that ignored the offer.
function joinLook() {
  // On this page we know the actual car, even if the player accepted a
  // default or the browser blocked storage. Defaults stay local to the room.
  if (myColorIndex != null) {
    return { carIndex: myCarIndex, skinIndex: mySkinIndex, colorIndex: myColorIndex };
  }
  return storedLook();
}

// The look this device saved last time, or undefined.
function storedLook() {
  const carIndex = storedCarIndex();
  const { colorIndex } = storedPaint();
  const look = {};
  if (Number.isInteger(colorIndex)) look.colorIndex = colorIndex;
  if (carIndex != null && carIndex >= 0) {
    look.carIndex = carIndex;
    const model = carCatalog[carIndex]?.id ?? window.CAR_MODELS?.[carIndex];
    if (Number.isInteger(mySkins[model])) look.skinIndex = mySkins[model];
  }
  return Object.keys(look).length ? look : undefined;
}

function requestCar(i, skin = skinOf(i)) {
  myCarIndex = i;
  mySkinIndex = skin;
  const pick = { carIndex: i, skinIndex: skin };
  pendingCars.push(pick);
  net.send(MSG.SET_CAR, pick);
}

function requestColor(i) {
  myColorIndex = i;
  pendingColors.push(i);
  net.send(MSG.SET_PAINT, { colorIndex: i });
}

// Restore once per seat. Match the ordered replies from the front and show
// the newest tap. With A → B → A the first A still has two replies to come.
function syncLobbyLook() {
  if (restoreLook && carCatalog.length) {
    const { carIndex, skinIndex, colorIndex } = restoreLook;
    restoreLook = null;
    const car = carCatalog[carIndex] ? carIndex : myCarIndex;
    const skin = skinNames?.[carIndex]?.[skinIndex] ? skinIndex : skinOf(car);
    if (car !== myCarIndex || skin !== mySkinIndex) requestCar(car, skin);
    if (skinNames && Number.isInteger(colorIndex) && colorPalette[colorIndex] &&
        colorIndex !== myColorIndex && !takenColors().has(colorIndex)) requestColor(colorIndex);
    return;
  }
  const next = pendingCars[0];
  if (next && next.carIndex === myCarIndex && next.skinIndex === mySkinIndex) pendingCars.shift();
  const latest = pendingCars[pendingCars.length - 1];
  if (latest) {
    myCarIndex = latest.carIndex;
    mySkinIndex = latest.skinIndex;
  }
  if (pendingColors.length) {
    // A competing player may have won the colour. No reply follows a refusal.
    const taken = takenColors();
    pendingColors = pendingColors.filter(i => !taken.has(i));
    if (pendingColors[0] === myColorIndex) pendingColors.shift();
    if (pendingColors.length) myColorIndex = pendingColors[pendingColors.length - 1];
  }
}

// --- name screen ---
el('name-input').value = storedName();
syncJoinButton();
el('name-input').addEventListener('input', syncJoinButton);

// Compact the form while the software keyboard is up for the field, and pin it
// to the strip the keyboard leaves. That strip is the VISUAL viewport, and iOS
// pans it over the page to reach the field (and lets the player drag it on), so
// a form laid out in the page — or scrolled into view once — ends up above it.
// The compact form is fixed to the layout viewport and offset by the pan,
// re-read on every pan. No blur listener: a tap on Join blurs the field at
// pointerdown, and relaying out there would move Join from under the finger
// before its click lands — the keyboard's own resize restores the layout after
// the click.
function syncNameKeyboard() {
  const open = document.activeElement === el('name-input') && keyboardUp();
  screens.name.classList.toggle('kb-open', open);
  if (open) screens.name.style.setProperty('--vv-top', `${window.visualViewport.offsetTop}px`);
}
el('name-input').addEventListener('focus', syncNameKeyboard);
window.visualViewport?.addEventListener('resize', syncNameKeyboard);
window.visualViewport?.addEventListener('scroll', syncNameKeyboard);
// The page fits its viewport, but under the keyboard iOS keeps it full height
// and lets a drag pan the strip over it — there is nothing down there to reach,
// so refuse the drag. Not on the field itself: that is where the caret drags.
document.addEventListener('touchmove', (e) => {
  if (screens.name.classList.contains('kb-open') && e.target !== el('name-input')) e.preventDefault();
}, { passive: false });

// Back out of the room (back button / phone back gesture) → name entry. Drops
// the relay connection so the display removes us from the roster, resets the
// transient in-room UI, and re-fills the name input so the player can edit it
// and re-join. The history entry pushed by `show` on name → lobby is what the
// pop lands on; here we just react to it. The field is NOT focused: on a phone
// that raises the keyboard over a screen the player may only be passing through.
// A player walking out of a cup may be asked how it was, over the name screen.
function leaveToName() {
  const cup = feedbackCup();   // before dropRoom forgets the room
  dropRoom();
  el('name-input').value = shellName || storedName();
  setJoining(false);
  setStatus('');
  show('name');
  askOnLeaving(cup);
}

// Off the room: the link (the display hears peer_left), the drive surface, and
// every layer that stood over the room's screens.
function dropRoom() {
  net.disconnect();
  stopDriving();
  wakeLock.disable();  // off the room — let the phone sleep normally again
  resetHeldItem();     // USE goes dark again for the next race
  inResults = false;
  waitingForNextRace = false;
  lastStandings = null;
  region = null;
  roomState = null;
  amHost = false;
  amReady = false;
  roster = [];
  setPauseOverlay(false);
  closeAnyModal();     // don't strand either popup over the name screen
  hideConn();
}
window.addEventListener('popstate', () => {
  // The launcher and AirConsole own leaving (§3): we never pushed, and don't
  // self-leave. In the AC iframe a spurious pop (SDK location check, bfcache)
  // must not disconnect a live seat.
  if (inShell || acBoot) return;
  if (!currentScreen || currentScreen === 'name') return;
  // Match the launcher's dialog order. Keep the room entry for the next Back.
  if (!covered() && (closeTopModal() || closeFeedback())) {
    history.pushState({ screen: currentScreen }, '');
    return;
  }
  leaveToName();
});

// ---- app lifecycle: hand the seat back while backgrounded (§7) ----
// The launcher dispatches a SYNTHETIC persisted `pagehide` when the player leaves
// the app (home, app switch, lock); a plain browser fires the real one on
// navigation or a bfcache freeze. Either way the page stops running while the
// relay socket would not, which is what leaves a zombie player on the big screen
// (see ControllerNet.suspend). There is no synthetic counterpart on return — the
// standard visibilitychange → visible is the signal, and net.resume() redials
// onto the same slot. Both are ordinary web events, so this is NOT gated on
// inShell: the handling is equally right in a plain browser, and net.suspend()
// no-ops when we never joined (the name screen has no link to drop).
window.addEventListener('pagehide', () => net.suspend());
const syncAwake = () => { if (document.hidden) net.hide(); else net.resume(); };
document.addEventListener('visibilitychange', syncAwake);
syncAwake();   // a page can be loaded in the background
// pageshow is the second half of a belt-and-braces pair, and it earns its place
// because the pagehide above closes the socket in a PLAIN BROWSER too: a bfcache
// restore that didn't also flip visibility would strand a live-looking lobby on a
// link we deliberately dropped. It is the guaranteed counterpart of the event the
// teardown hangs on, and resume() no-ops unless there is a link to rebuild.
window.addEventListener('pageshow', syncAwake);

// A rename from the launcher's sheet: the labels that carry the name, then a
// re-HELLO so the display renames the seat (Net.rename).
function renameTo(n) {
  myName = n;
  el('me-name').textContent = n;    // lobby identity
  el('hud-name').textContent = n;   // in-race HUD
  net.rename(n);                    // → display roster + LOBBY_UPDATE echo
}

// The name stickers — the lobby's and the race's alike, since a name that
// renames in one place and not the other gives no hint why. In the launcher a
// tap opens ITS name sheet (§2), which owns the name and its rules; the resolved
// name is already its PaperBalloonHost.name. A browser player named themselves on
// the name screen a moment ago and renames by going back to it (the X), so
// there the stickers are plain labels: an in-room field would raise the
// keyboard over a fullscreen page, which Android Chrome mishandles.
async function onNameTap() {
  buzz('tap');
  const n = await editName();
  if (n && n !== myName) renameTo(n);
}
for (const sticker of [el('me-name'), el('hud-name')]) {
  if (!canEditName) { sticker.disabled = true; continue; }
  sticker.setAttribute('aria-haspopup', 'dialog');
  sticker.setAttribute('aria-label', 'Change name');
  sticker.addEventListener('click', onNameTap);
}

// Join the room under `name`, already cleaned by the caller.
let motionAsked = Promise.resolve();
function joinRace(n) {
  myName = n;
  setStatus('');           // the disabled button signals the in-flight join
  setJoining(true);
  // Request motion permission within this user gesture (iOS requirement) — but
  // only when TILT is the steering mode; a buttons phone never needs the sensor
  // (switching to Tilt later re-requests inside that tap, see modals.js). The
  // join does not wait for the answer, only the lobby's first popup does.
  // Delivery is not awaited either: the phone joins on tilt and onMotionState
  // falls back if no sample ever comes. A request the platform refused to even
  // put (a launcher join, no gesture behind it) leaves 'unknown' and re-asks on
  // the next tap.
  if (inputMode === 'tilt') motionAsked = tilt.enableMotion();
  net.connect(n);
}
// The name screen's Join: the name is this device's default for next time.
el('name-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (acEntry) return;
  const n = cleanName(el('name-input').value);
  saveName(n);
  joinRace(n);
});

// Let go of a held Start that nothing answered, and say so rather than silently
// re-enabling: the display logs its refusal to a console this phone cannot see,
// so "nothing happened" is the whole of what the host would otherwise get.
//
// The wait is generous ON PURPOSE. What it has to outlast is the display's launch
// build — a track mesh plus a shadow bake, which on the Android TV shell runs on
// the main thread BEFORE the launch publishes anything — and giving up early
// would flip the button back to "Start race" while the race it started is still
// assembling. Only a genuine refusal ever reaches the end of it.
const START_GIVE_UP_MS = 8000;

function armStartGiveUp() {
  clearTimeout(startGiveUpTimer);
  startGiveUpTimer = setTimeout(() => {
    if (!startPending) return;
    clearStartPending();
    // renderLobby FIRST: it owns the note and would overwrite this line.
    renderLobby();
    el('ready-note').textContent = 'The TV didn’t start the race. Try again.';
  }, START_GIVE_UP_MS);
}

function clearStartPending() {
  clearTimeout(startGiveUpTimer);
  startGiveUpTimer = null;
  startPending = false;
}

// Lobby footer button — for the host it's "Start race" (enabled only once
// everyone else is ready — see renderReadyFoot); for everyone else it's the
// ready toggle. The display validates both messages.
// DELEGATED from the corner rather than bound to the button: renderReadyFoot
// swaps the primary button's NODE whenever its face changes, and a listener
// bound to the old node would go with it. (#lobby-back needs none of this — it
// is static markup, only ever shown and hidden.)
el('ready-btn').closest('.lobby-go').addEventListener('click', (e) => {
  if (e.target.closest('#surprise-btn')) { surprise(); return; }
  if (!e.target.closest('#ready-btn')) return;
  if (amHost) {
    // The stepper: on the CAR page the button ADVANCES to the race page; on
    // the RACE page it starts. Two taps from a fresh lobby, matching the two
    // decisions a host actually makes.
    if (lobbyTab !== 'race') { setLobbyPage('race'); return; }   // setLobbyPage buzzes
    startPending = true;  // optimistic; the snapshot that moves us off the lobby confirms it
    renderLobby();
    armStartGiveUp();
    net.send(MSG.START_GAME);
  } else {
    amReady = !amReady;   // optimistic; LOBBY_UPDATE is the source of truth
    pendingReady = amReady;
    renderLobby();        // flip the button (and note) now
    net.send(MSG.SET_READY, { ready: amReady });
  }
  buzz('tap');
});

// --- pause --- (pauseMenu.js)
initPauseMenu({
  send: (type) => net.send(type),
  buzz,
  leave: exitRoom,
  inRace: () => currentScreen === 'game',
  isHost: () => amHost,
  // The mode, not the board: a race's live standings carry no series chip.
  inSeries: () => !!displayMode && displayMode.mode !== 'track',
  onToggle: syncShellBack   // a paused race welcomes back (= continue); a live one doesn't
});

// Host's results button: mid-series it advances to the next race, otherwise it
// sends everyone to the lobby. Abandoning a running cup is #leavecup-btn beside
// it, labelled "End cup", which asks first (see resultsBoard's renderFoot).
el('newgame-btn').addEventListener('click', () => {
  if (!amHost) return;
  buzz('tap');
  const s = lastStandings && lastStandings.series;
  net.send(s && !s.final ? MSG.SERIES_NEXT : MSG.RETURN_TO_LOBBY);
});
el('leavecup-btn').addEventListener('click', () => {
  if (!amHost) return;
  buzz('tap');
  openLeaveCupPopup();
});

// Shell §9: what a back DOES in 'page' mode. A popup closes (motion above
// settings); a paused race continues. Those are the only states syncShellBack
// maps to 'page', so the false is a backstop: it hands the exit to the launcher.
installBackHook(() => {
  if (covered()) return false;
  if (closeTopModal() || closeFeedback()) return true;
  if (isPauseShown()) { continueRace(); return true; }
  return false;
});

// Boot. In the shell the launcher owns the name (§1): skip the name screen and
// join straight away under it. Otherwise land on the name screen and wait for
// the player to pick a name. Either way, ask the relay first whether the room is
// there (Net.checkRoom); a ?scenario= page's fake code is held by no relay.
const isScenario = !!new URLSearchParams(location.search).get('scenario');
// AirConsole has no relay room to ask about: the SDK is the transport.
if (!isScenario && !acEntry) net.checkRoom();
if (acEntry && !acBoot) {
  setStatus('AirConsole could not load. Please reopen the game.');
} else if (shellName && !acEntry) {
  // Never flash the name screen (it's the default-visible section): hide it up
  // front and go straight to joining. The launcher's own joining cover floats
  // over the blank paper until the replayed room snapshot lands and
  // show('lobby') takes over — the close button is up from the start.
  screens.name.classList.add('hidden');
  syncCloseButton(null);   // no screen yet; the shell's X ignores it anyway
  // A ?scenario= page inside the launcher (its store-screenshot test) lays out
  // its screen from fake data below. Joining would race that harness import to
  // the relay's "Room not found" for the fake code, and end the session.
  if (!isScenario) joinRace(shellName);
} else if (acBoot) {
  // Keep the name screen's status line until a snapshot seats this phone.
  // AirConsole supplies the nickname, so the form stays hidden.
  setStatus('Connecting…');
  acBoot.ready.then(async () => {
    // Both joinRace and the synchronous joined callback clear the status.
    await joinRace(cleanName(acBoot.nickname()));
    setStatus('Waiting for the screen…');
  });
  // Join immediately. Only the first-run help waits for the seen flag.
  function offerHelp() {
    if (!waitingForPrefs) return;
    waitingForPrefs = false;
    if (currentScreen === 'lobby') onEnterLobby();
  }
  const helpTimeout = setTimeout(offerHelp, 1500);
  acBoot.storage.onLoad(() => {
    clearTimeout(helpTimeout);
    const saved = storedInputMode();
    if (saved !== inputMode) {
      inputMode = saved;
      setInputMode(inputMode);
    }
    refreshSettingsState({ prefsLoaded: true });
    if (currentScreen === 'lobby') {
      // AirConsole's storage answers after the greeting, which offered none.
      if (!amReady) { restoreLook = storedLook() ?? {}; syncLobbyLook(); }
      renderLobby();
    }
    offerHelp();
  });
  // Live profile rename (the AC profile editor, or a late-loading profile):
  // same path as the CouchPad launcher's setName. Only our own device — the
  // event fires for every device whose profile changed. The adapter never
  // wires onDeviceProfileChange, so this assignment is durable.
  acBoot.airconsole.onDeviceProfileChange = (deviceId) => {
    if (deviceId !== acBoot.airconsole.getDeviceId()) return;
    const n = cleanName(acBoot.nickname());
    if (n) renameTo(n);
  };
  // TILT rides the SDK's device_motion relay (armed in the bootstrap): no AC
  // embedder delegates motion sensors to the game iframe, so DeviceOrientation
  // never fires here and the relay is the only source. Its alpha/beta/gamma
  // are orientation angles (see TiltInput.relayOrientation); x/y/z, the
  // accelerometer, is not needed.
  acBoot.airconsole.onDeviceMotion = (data) => {
    if (data && typeof data.beta === 'number') tilt.relayOrientation(data.beta, data.gamma);
  };
} else {
  show('name');
  // A phone browser is offered the app first (appOffer.js). A launcher too old
  // to name the player lands here as well, and is already the app.
  const offerOs = inShell || isScenario ? null : offerPlatform(navigator.userAgent);
  if (offerOs) showAppOffer(offerOs, buzz);
}
window.__net = net; window.__wakeLock = wakeLock; window.__tilt = tilt; // debug/test handles (parity with the display)

// Gallery / test mode: ?scenario=… lays out a single screen from fake data
// without connecting to the relay (the controller never auto-connects, so
// there's nothing to suppress — we just drive the screens directly).
const _params = new URLSearchParams(location.search);
const _scenario = _params.get('scenario');
if (_scenario) {
  const _int = (v, def) => { const n = parseInt(v, 10); return isNaN(n) ? def : n; };
  import('./TestHarness.js').then(({ runControllerScenario }) => runControllerScenario({
    scenario: _scenario,
    color: _int(_params.get('color'), 0),
    airconsole: _params.has('airconsole')
  }));
}
