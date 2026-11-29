// Display entry — lobby + authoritative race. Owns the Stage (canvas + DOM HUD),
// the race session, and the countdown→race→results flow. The 3D itself is the
// engine's: see Stage.js / render/Display.js.
//
// What stays HERE is the race core and the wiring that joins the layers: the
// session, the pause/auto-pause latches, the effect walk that performs the
// orchestration layer's answers, and the net callbacks. Everything with its own
// state and no stake in a race was split out beside it — see the imports below.
import { installFrameGate } from './frameGate.js';
import { DisplayNet, renderQR, renderJoinUrl, buildReconnectCard } from './Net.js';
import { buildQRMatrix } from '../shared/qr.js';
import { Stage, HUD_TICK_MS } from './Stage.js';
import { DEV_TRACKS } from '../shared/devTracks.js';
import { LobbyDemo } from './LobbyDemo.js';
import { renderSeats, renderLobbyPick, renderCupCard, renderCupShelf } from './lobbySeats.js';
import { createWakeLock } from '../shared/wakeLock.js';
import { RaceAudio } from './Audio.js';
// The native stack, stood up once in a fixed order (configure before read, world
// before any render) — see boot.js.
import { bootEngine, trackEntry, progressChooser } from './boot.js';
// The two race-screen overlays, painting model answers; the gallery previews
// drive these same functions so a preview cannot drift from live play.
import { showCountdownBanner, renderResults, hideResults } from './raceOverlays.js';
// The lobby's 3D backdrop: reveal + the track→track crossfade state machine.
import { setBackdrop3D, crossfadeBackdrop, dissolveInto } from './backdrop.js';
// TV-surface furniture with no stake in the race: the auto-hiding chrome, the
// fullscreen toggle, the copy toast. Importing this module installs them.
import { revealRaceChrome, holdRaceChrome, enterFullscreen, showToast, copyText } from './chrome.js';
import { dismissDeviceChoice, whenDeviceChosen } from './deviceChoice.js';
// The UI MODEL is C++ too (ttp_ui.h over libttp-runtime/ttp/ui_model.cc). Every
// screen decision below — which seats, which race card, which rows, whether the
// field may freeze — is ITS answer; this file renders and decides nothing.
//
// THE CATALOGUE COMES OUT OF IT TOO. shared/tracks.js is not imported here: the
// cups, their display names, every track name and the cup difficulties
// are codegen'd into the wasm (generated/track_defs.h), so this page asks for
// them rather than bundling a copy — which is also what stops a second shell
// from having to carry one. What still comes from a JS module is DEV_TRACKS,
// below, because a dev range is a debug surface and never reaches a picker.
import * as ui from './NativeUiModel.js';
import { ITEM_IDS } from './engine/contract.js';

// THE FIRST THING THIS FILE DOES. ?gate=1 takes the frame clock away from the browser so
// an external driver owns every frame from the first one; without the param it is a
// no-op. It has to precede anything that could schedule a frame — the imports above only
// define things, and nothing below runs until this has — because the whole point is that
// no frame escapes ungated. See frameGate.js.
installFrameGate();

const { MSG, ROOM_STATE, COUNTDOWN_SECONDS, TOTAL_LAPS, CAR_COLORS, CAR_MODELS, MAX_PLAYERS, FIELD_SIZE, carStats } = window;
const el = (id) => document.getElementById(id);
const screens = { welcome: el('welcome'), lobby: el('lobby'), race: el('race') };
// Back stack (live play only): each forward step pushes one history entry, each
// backward step pops one, so the browser back button walks race → lobby →
// welcome with exactly one entry per level (the controller's SCREEN_ORDER
// pattern; the screen ENUM and what back MEANS per screen are uiModel's
// SCREEN_ORDER / BACK_EFFECT — only the History API traversal is here, which is
// the plan's non-goal). Test/gallery/solo surfaces drive screens directly and
// get no history entries (gallery lives in iframes; solo has no welcome).
let currentScreen = null;
let previewShownMs = 0;         // how long the lobby has shown its preview circuit (rotatePreview)
let previewTrackId = null;      // the lobby PICTURE. Start still launches selectedTrackId.
let previewIndex = 0;           // which entry of the preview card is on screen
let launching = false;          // a start is waiting on the race-1 scene; don't tour under it
let updateSoundHint = () => {}; // rebound below once the audio pill is wired
let suppressPopstate = false;   // the history.back() below is ours — its popstate must not act
let popstateNavigating = false; // this show() IS a popstate retreat — don't pop again (set/cleared by the handler)
function show(name) {
  const prev = currentScreen;
  currentScreen = name;
  for (const k of Object.keys(screens)) screens[k].classList.toggle('hidden', k !== name);
  el('mute-btn').classList.toggle('hidden', name === 'welcome');  // title board stays clean
  updateCover();   // the cover follows the board: welcome owes none, the other two might
  updateSoundHint();
  if (_isTestMode || _isDebugSolo) return;
  const step = ui.screenStep(prev, name);
  if (step > 0) history.pushState({ screen: name }, '');
  else if (step < 0 && prev && !popstateNavigating) { suppressPopstate = true; history.back(); }
}

// NEW GAME answers from the first paint. The engine boot below top-level-awaits
// the wasm, so a click landing mid-boot would find a button with no listener —
// this listener attaches ahead of every await. Pre-boot the click claims the
// gesture-bound unlock (fullscreen) and reveals the lobby IMMEDIATELY: its
// markup is complete without the engine (index.html seeds the open seats; the
// ticket shows a blank square until the room opens and the QR fades in). The
// bootstrap tail re-runs the reveal through show() — the history entry, the
// sound hint, the backdrop — once the engine is up. (No audio carry needed: if
// this gesture predates the AudioContext, the sound-hint pill catches the next
// one.)
let newGameClicked = false;
let newGameClick = () => {
  newGameClicked = true;
  screens.welcome.classList.add('hidden');
  screens.lobby.classList.remove('hidden');
  // …under the boot cover, unconditionally: this runs BEFORE the engine is up,
  // so there is no rule to ask and no scene that could have painted. The
  // bootstrap tail re-runs the reveal through show(), and updateCover then puts
  // the same answer behind the same element.
  el('cover').classList.remove('hidden');
  el('mute-btn').classList.remove('hidden');   // mute joins the corner off-welcome
  enterFullscreen();
};
el('newgame-btn').addEventListener('click', () => newGameClick());

// TRAILER plays the committed cut over the title board (index.html #trailer). It
// is not a screen — it opens from welcome and closes back onto it — but it holds
// one history entry while open, so browser back closes it instead of leaving the
// page. Like NEW GAME it answers from the first paint.
const trailer = el('trailer'), trailerVideo = el('trailer-video');
const trailerHistory = () => !_isTestMode && !_isDebugSolo;
function openTrailer() {
  if (!trailer.classList.contains('hidden')) return;   // one history entry, however it is activated
  trailer.classList.remove('hidden');
  trailerVideo.currentTime = 0;
  trailerVideo.play().catch(() => {});   // the click is the gesture; a refusal leaves the controls
  el('trailer-close').focus();
  if (trailerHistory()) history.pushState({ trailer: true }, '');
}
// `popped`: browser back already took the entry. Answers whether it was open.
function closeTrailer(popped = false) {
  if (trailer.classList.contains('hidden')) return false;
  trailerVideo.pause();
  trailer.classList.add('hidden');
  el('trailer-btn').focus();
  if (!popped && trailerHistory()) { suppressPopstate = true; history.back(); }
  return true;
}
el('trailer-btn').addEventListener('click', openTrailer);
el('device-trailer').addEventListener('click', openTrailer);   // the phone landing's picture
el('trailer-close').addEventListener('click', () => closeTrailer());
trailerVideo.addEventListener('ended', () => closeTrailer());
trailer.addEventListener('click', (e) => { if (e.target === trailer) closeTrailer(); });   // the glass, not the film
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTrailer(); });

// ---- tracks ----
// No track is PICKED at first — the host's "Start race" stays gated until their
// phone sends one — but the live lobby still previews a circuit from the first
// frame (the last party's pick, remembered below). ?track=<id> preselects a real
// pick (dev / gallery). `track` always holds valid geometry (the pick, the
// preview, or the first track as a render default) so the scene + gallery
// always have something to draw.
const _trackParams = new URLSearchParams(location.search);
const _scenario = _trackParams.get('scenario');
const _cometBench = _scenario === 'comets';
const _showroom = _cometBench || _scenario === 'assets';
// The ASSET SHOWROOM has one stage and only one (shared/devTracks.js's
// `showroom`), so ?scenario=assets names it for you: the gallery passes it
// explicitly, and someone typing the URL by hand gets the scene rather than an
// arbitrary catalogue track with none of the exhibition frontage on it. An
// explicit ?track= still wins — flying the showcase vocabulary around a real
// circuit is a fair thing to want.
// The WARP BENCH likewise has one surface: the ladder is the scenario (see
// devTracks.js), so ?scenario=warp needs no second parameter to be useful.
const _qTrack = _trackParams.get('track')
  || (_showroom ? 'showroom' : null)
  || (_scenario === 'warp' ? 'warp' : null);

// Gallery / test surfaces drive the scene themselves (their own onFrame + cars), so
// the live lobby attract demo must stay out of their way — guard every demo entry on it.
const _isTestMode = !!_scenario;
// ?solo[=<n>] — DEBUG single-player keyboard mode (no relay, no phones); the
// value picks the car model (bare ?solo = car 0). See DebugSolo.js; wired at
// the bootstrap tail below.
const _isDebugSolo = _trackParams.has('solo');
const _soloCar = (((parseInt(_trackParams.get('solo'), 10) || 0) % CAR_MODELS.length) + CAR_MODELS.length) % CAR_MODELS.length;
// ?item=<id> — DEBUG: every item-box roll returns this item (e.g. ?item=monster on the
// gym track), in a launch and in the racing/bench scenarios. Unknown ids are ignored. ?bots=<n> — DEBUG: cap the AI fill to n bots
// (?bots=0 = race alone) instead of topping the grid up to a full field.
const _qForceItem = ITEM_IDS.includes(_trackParams.get('item')) ? _trackParams.get('item') : null;
const _qBots = _trackParams.has('bots') ? Math.max(0, parseInt(_trackParams.get('bots'), 10) || 0) : null;
// ?laps=<n> — DEBUG: every race, lobby start and cup race alike, runs n laps
// instead of TOTAL_LAPS (?laps=1 tours the catalogue quickly).
// The strip tuner (?striptune=1, stripTuner.js) drives on without a finish.
const RACE_LAPS = Math.max(0, parseInt(_trackParams.get('laps'), 10) || 0)
  || (_trackParams.get('striptune') === '1' ? 999 : TOTAL_LAPS);
// ?bootdelay=<ms> — DEBUG: hold the engine boot this long, so the pre-boot NEW
// GAME path (the caught click held pressed, then the lobby reveal and the
// ticket's QR/URL fade) can be watched by hand instead of racing a fast machine.
const _qBootDelay = parseInt(_trackParams.get('bootdelay'), 10) || 0;
// The phone landing holds the WHOLE boot, not only the room: nothing below runs
// until the big screen is committed to (see whenDeviceChosen). Gallery iframes
// are small and ?solo is a dev surface, so neither is ever held by the chooser.
if (_isTestMode || _isDebugSolo) dismissDeviceChoice();
await whenDeviceChosen();
if (_qBootDelay) await new Promise((r) => setTimeout(r, _qBootDelay));
// ---- the native engine ------------------------------------------------------
// Stood up in boot.js, which owns the ordering; a failure is FATAL rather than a
// silent downgrade, so nothing here catches. `flow` is the RACE ORCHESTRATION
// (ttp_race.h): it answers in ORDERED EFFECT LISTS and `perform` below walks
// them — the order is the contract, so nothing here may reorder or skip.
const {
  sim: _nativeSim, audio: _nativeAudio, flow, biomes: _biomes,
  trackList: TRACK_LIST, built, trackCatalog, trackChooser, carChooser, party: _nativeParty
} = await bootEngine({
  maxPlayers: MAX_PLAYERS, fieldSize: FIELD_SIZE, carModels: CAR_MODELS, carColors: CAR_COLORS,
  carNames: window.CAR_NAMES || [], carStatsRows: CAR_MODELS.map((_, i) => carStats(i)),
  totalLaps: RACE_LAPS
});
// The livery hex palette (colorIndex → colour) rides the retained room snapshot
// beside the two chooser payloads, so a phone's livery dots always match the car
// the display paints.
const colorPalette = CAR_COLORS.slice();
// DEV_TRACKS (shared/devTracks.js): an unknown ?track= id is looked up in the dev
// catalogue and built like any track — but only the ONE requested id, and only when
// a URL names it: a ?scenario= test surface, ?solo, or a live lobby (so phones can
// drive a test range such as 'drift'). The live pick is preselected to it, though
// the phones' picker never lists it — picking anything else there leaves it.
if (_qTrack && !built.has(_qTrack)) {
  // Dev ranges are in the wasm's track table too (gen-track-defs-header.mjs
  // carries DEV_TRACKS past the catalogue), so this only has to name one.
  const _devDef = DEV_TRACKS[_qTrack];
  if (_devDef) built.set(_qTrack, trackEntry({ id: _qTrack, ..._devDef }, RACE_LAPS));
}
let selectedTrackId = (_qTrack && built.has(_qTrack)) ? _qTrack : null;
// Only an EXPLICIT ?track= preselects a room PICK (DisplayNet's defaultTrackId
// rule) — captured before the attract preview below widens selectedTrackId.
const _defaultPickId = selectedTrackId;
// The live lobby attracts from its first frame: preview the last party's
// circuit (saved on every confirmed pick, below in onTrackChange), falling back
// to the catalogue's first track — the easy cup's race 1. A PREVIEW, not a
// pick: the room pick stays null, so Start stays gated until the host's phone
// picks. Test surfaces and solo own their scenes and pick their own tracks.
const LAST_TRACK_KEY = 'tinytrack_last_track';
if (!selectedTrackId && !_isTestMode && !_isDebugSolo) {
  let last = null;
  try { last = localStorage.getItem(LAST_TRACK_KEY); } catch (_) {}
  selectedTrackId = (last && built.has(last)) ? last : TRACK_LIST[0].id;
}
previewTrackId = selectedTrackId;

// The couch's star record: the shell only ferries the blob between storage and
// the engine — every derivation (stars, the Playroom lock) is the wasm's. Test
// surfaces skip the load so gallery/E2E scenarios start from the fresh couch
// they synthesize; ?unlockAll=1 is the dev override, and it still loads the
// record so banking keeps working under it.
const PROGRESS_KEY = 'tinytrack_progress';
if (!_isTestMode) {
  let saved = null;
  try { saved = localStorage.getItem(PROGRESS_KEY); } catch (_) {}
  ui.progressLoad(saved, _trackParams.has('unlockAll'));
}
let track = built.get(selectedTrackId || TRACK_LIST[0].id);

// ---- scene ----
// The Stage owns the canvas the native renderer draws into and the DOM HUD over
// it.
//
// NOT a top-level await, deliberately: that would hold the whole module body —
// net.start() at the tail included — behind standing up a Filament engine, a
// WebGL2 context and ten .filamat fetches. The room is supposed to warm EAGERLY
// behind the welcome board, and a display that hasn't opened its room yet is a
// display phones cannot join. (The engine wasm above is a different story: the
// party layer is in it, so the room genuinely cannot start without it.)
//
// Still FATAL on failure — there is no second renderer — it just fails through
// scenePromise instead of by aborting module evaluation.
const scene = new Stage(el('scene'), CAR_COLORS);
const sceneBooted = scene.boot().catch((e) => {
  console.error('[display] renderer boot failed — nothing will draw', e);
  throw e;
});
// ?biome=<name> — inspector override: force a biome on every track regardless of its cup
// (compare any track in any biome). Off by default; an unknown name is ignored (cup decides).
const _qBiome = _trackParams.get('biome');
if (_biomes.has(_qBiome)) scene.biomeOverride = _qBiome;

// The strip tuner's road-strip overrides (?stripstep= and its siblings,
// stripTuner.js's table), handed over before the first scene build reads
// them, and under ?striptune=1 its controls as an always-on overlay. Loaded
// only for a URL that names one, and never bundled with this page: the module
// imports shared/tracks.js.
const _strip = [..._trackParams.keys()].some((k) => k.startsWith('strip'))
  ? await import('./stripTuner.js') : null;
if (_strip) sceneBooted.then(() => {
  _strip.applyStripQuery(scene.display, _trackParams);
  if (_trackParams.get('striptune') === '1') _strip.initStripTuner(scene);
}).catch(() => {});

// ?scenario=assets — the asset gallery's SHOWROOM look: the biome above (or the
// track's own) carrying every biome's vocabulary, so one scene holds the whole
// kit. Set here, before the first scene build, because it changes what that
// build resolves AND which scenery bytes the shell fetches for it.
if (_showroom) scene.showcase(true);
if (_cometBench) {
  scene.galleryMask(0);
  scene.bench('rocket');
}

// The rocket gallery compares native in-flight models, including the old
// Cruise presentation. Like the showroom, this choice precedes the scene bake.
const _rocketStyle = _trackParams.get('rocketStyle');
if (_scenario === 'racing' && /^[0-9]$/.test(_rocketStyle || '')) {
  scene.modelVariant('rocket', Number(_rocketStyle));
}

// ?dividers=0 — drop the chunky ink lines between split-screen cells (default
// ON; a debug-panel toggle so the look can be A/B'd at a party).
scene.showDividers = _trackParams.get('dividers') !== '0';
// ?cam=follow — the trailer's overview: one camera on the lead battle instead of
// the split-screen cells (scripts/trailer/shots.js `camera`).
scene.followCam = _trackParams.get('cam') === 'follow';
// ?hud=0 — the trailer's clean chase shot: the cells without any HUD.
scene.showHud = _trackParams.get('hud') !== '0';
scene.orbit = true;
scene.coverage = true; // the lobby covers its attract race in cuts between battles and chases
let sceneReady = false;
// A BUILT scene having reached the panel — the boot cover's one shell-side fact
// (ttp_ui_cover). Distinct from sceneReady, which is the build resolving: the
// two are a couple of frames apart here and seconds apart on a television.
let scenePainted = false;
// Lobby attract demo: AI driving the players' picked cars around the selected track,
// rendered under the orbiting overview camera. Runs only in the lobby (no session).
const lobbyDemo = new LobbyDemo(scene);
// Kept as a promise so the gallery TestHarness (and E2E) can wait for the first
// scene build before placing preview cars or starting a race.
const scenePromise = sceneBooted.then(() => scene.setTrack(track)).then(() => {
  sceneReady = true;
  scene.start();
  refreshLobbyDemo(); // start the attract demo if a track is already picked (?track= / picked during load)
  // The backdrop may already WANT the 3D (a mid-boot NEW GAME landed in the
  // lobby before the scene was up): reveal it only now, two frames into the
  // loop, so the fade starts from a drawn track rather than a black canvas.
  //
  // SAME MOMENT IS "PAINTED" for the boot cover, and it has to be this one
  // rather than the build resolving: a built scene is not a drawn one, and
  // lifting the cover on the build is the flash it exists to remove.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    scenePainted = true;
    // THE DIORAMA GOES WITHOUT ITS FADE, UNDER THE COVER, AND THE COVER LIFTS ON
    // THIS FRAME. Revealing the backdrop is otherwise a fade of #scene in over
    // the paper diorama, and lifting the cover on it half-run reads as THREE
    // steps — title, diorama, track — where it should be two. Holding the cover
    // for the fade was the other answer, and it spent that long on an animation
    // nobody could see.
    const sc = el('scene');
    sc.style.transition = 'none';
    updateBackdrop();
    sc.getBoundingClientRect();   // commit the opacity before the transition returns
    sc.style.transition = '';
    updateCover();
  }));
});

// Aim the launch track, and the lobby picture, at `id`.
//
// The picture can already be further along a picked card. A return whose
// launch id never changed still snaps that picture back, so the early return
// is "neither id moved". Outside the lobby this only re-aims `track`: the
// chained start places the circuit itself (prepareNextTrack), and building
// here as well meshed every chained start twice.
function selectTrack(id) {
  if (!built.has(id)) return;
  const moved = id !== selectedTrackId;
  const previewMoved = id !== previewTrackId;
  previewTrackId = id;
  previewIndex = 0;
  previewShownMs = 0;
  if (!moved && !previewMoved) return;
  if (moved) {
    selectedTrackId = id;
    track = built.get(id);
    track.totalLaps = RACE_LAPS;
    window.__track = track;
  }
  if (sceneReady && net.roomState === ROOM_STATE.LOBBY) {
    // Swap with a crossfade — see fadeBackdrop. Track→track dissolves one
    // circuit straight into the next; the very first pick reveals the track
    // over the diorama. The build runs under cover either way.
    fadeBackdrop(() => {
      // setTrack is ASYNC, so hand the crossfade something to wait on —
      // otherwise the still dissolves off a canvas that still holds the old
      // circuit. refreshLobbyDemo restarts the attract field on the new track.
      const placed = scene.setTrack(built.get(id));
      refreshLobbyDemo(true);
      return placed;
    });
  } else if (moved) {
    updateBackdrop();
  }
}

// Move the lobby picture along a picked card. The launch track stays, so
// Start still races race 1 of whatever was picked.
function showPreview(id, index) {
  if (launching || !built.has(id)) return;
  const changed = id !== previewTrackId;
  previewTrackId = id;
  previewIndex = index;
  previewShownMs = 0;
  renderPick();
  if (!(sceneReady && net.roomState === ROOM_STATE.LOBBY)) return;
  // The same circuit twice in one card still restarts the attract race: the
  // lap has to return to 1, or the next poll steps again.
  if (!changed) { refreshLobbyDemo(true); return; }
  fadeBackdrop(() => {
    const placed = scene.setTrack(built.get(id));
    refreshLobbyDemo(true);
    return placed;
  });
}

// Whether the 3D backdrop should be showing at all. The live lobby always has a
// preview track (the boot fallback above), so in practice the diorama shows
// through only on test surfaces that boot without one. The welcome board ALWAYS
// sits on the diorama (its copy is unreadable over a live track), even though a
// preview or pick exists behind it — NEW GAME re-runs updateBackdrop to reveal
// the 3D attract race already running underneath.
function backdropShow3D() {
  // Never reveal a canvas that hasn't drawn a frame yet — the fade would come
  // up from black instead of from the diorama. scenePromise re-runs
  // updateBackdrop once the first track frames exist.
  if (!sceneReady) return false;
  if (currentScreen === 'welcome') return false;
  return !!selectedTrackId || (net && net.roomState !== ROOM_STATE.LOBBY);
}

// Whether the boot cover is up. The RULE is ttp_ui_cover's — which boards owe
// one and that welcome never does — and all this side contributes is whether a
// frame has been painted. Test surfaces are exempt for the same reason they own
// the backdrop: they drive their own scene and would sit under a cover forever.
function updateCover() {
  if (_isTestMode) return;
  el('cover').classList.toggle('hidden', ui.cover(currentScreen, scenePainted) !== 'boot');
}

// The reveal itself is backdrop.js's; what stays here is WHEN, and the test-mode
// veto. Test surfaces own the backdrop (see runDisplayScenario's DIORAMA_ONLY):
// the harness un-dims #scene for its 3D scenarios before the scene has booted,
// and scenePromise's deferred call here would re-dim it back to a blank page.
function updateBackdrop() {
  if (_isTestMode) return;
  setBackdrop3D(backdropShow3D());
}

// The lobby's track→track crossfade, with the two predicates it re-asks after a
// frame: whether to reveal at all, and whether the lobby is still the thing on
// screen (a race starting under a crossfade drops the still instead).
function fadeBackdrop(mid) {
  crossfadeBackdrop(scene, mid, {
    show3D: backdropShow3D,
    stillValid: () => sceneReady && net.roomState === ROOM_STATE.LOBBY
  });
}

// ---- lobby attract demo ----
// (Re)build the demo to match the current track + roster, or tear it down when it
// shouldn't be running (no track yet, mid-race, or a test surface owns the scene).
// Cheap to call repeatedly: it skips a rebuild when nothing relevant changed, so
// re-picking the same car doesn't re-grid the field.
// The attract field and its signature are the ORCHESTRATION layer's
// (ttp_race.h): each seated human's PICKED car (livery + model), plus CPU
// racers topping the grid up to a full field, every car driven by the AI, read
// straight off the room handle (flow.demoLive). The ?bots=<n> debug cap rides
// each call rather than the configured world: it is a URL hook, not part of
// the game's shape.
function refreshLobbyDemo(force = false) {
  // A launch is putting race 1 back under the session. A roster render in that
  // gap must not stand the attract race up again on the circuit being left.
  if (launching) return;
  const preview = built.get(previewTrackId);
  if (_isTestMode || !sceneReady || session || !preview || (net && net.roomState !== ROOM_STATE.LOBBY)) {
    lobbyDemo.stop();
    return;
  }
  // The grid and its signature in one crossing, off the live room.
  const { field, sig, skill } = flow.demoLive(net.flow.handle, preview.id, _qBots);
  if (!force && lobbyDemo.active && lobbyDemo.sig === sig) return; // no relevant change

  // Same track + same field size (the ids are grid slots), so only the picks or
  // drivers changed (a car pick, or a join or leave on a full grid) → swap those
  // cars in place so the demo race keeps running, no re-grid. Anything else (a
  // field changing size, a track switch, first start) is a build — of the field
  // alone when the track did not change. `force` is a card step: restart even
  // when the geometry did not move, so the leader's lap returns to 1.
  if (!force && lobbyDemo.active && lobbyDemo.track === preview && field.length === lobbyDemo.field.length) {
    for (const [i, p] of field.entries()) {
      const prev = lobbyDemo.field[i];
      if (prev.carIndex !== p.carIndex || prev.colorIndex !== p.colorIndex
          || prev.name !== p.name || prev.player !== p.player) {
        lobbyDemo.swapCar(p.id, p);
      }
    }
    lobbyDemo.sig = sig; // record the new signature so the next diff is accurate
    return;
  }
  lobbyDemo.start(preview, field, sig, skill);
}

// The empty lobby tours the catalogue, and a picked card tours the races it
// will actually run. This side only counts how long the lobby has SHOWN the
// current circuit and reports the leader's lap; when and where to is
// ttp_race_demo_next_json's. A picked swap does not move the launch track.
function rotatePreview(dt) {
  if (launching) return;
  if (currentScreen !== 'lobby' || !lobbyDemo.active) { previewShownMs = 0; return; }
  const before = Math.floor(previewShownMs / 1000);
  previewShownMs += dt * 1000;
  if (Math.floor(previewShownMs / 1000) === before) return;
  const step = flow.demoNext(net.flow.handle, previewTrackId || '', previewShownMs,
                              lobbyDemo.leaderLap(), previewIndex);
  if (step && Number.isFinite(step.index)) previewIndex = step.index;
  if (!step || !step.trackId) return;
  if (net.pick && net.pick.trackId) showPreview(step.trackId, previewIndex);
  else selectTrack(step.trackId);
}

// ---- audio ----
// Two halves, and the split is load-bearing (docs/native-port/shared-cpp-plan.md
// P7 ported one of them to C++ and left the other per-platform):
//   audioDecide  the DECISIONS — which cue, how loud, which voice at what level.
//                NATIVE (native/runtime/ttp_audio.h over libttp-runtime/ttp/
//                audio.cc), reached through NativeAudio.js, which hands back the
//                same command stream the JS layer used to. The JS twin
//                (audio/decide.js) was the ORACLE audio-corpus.jsonl was
//                recorded from, and is now retired — git history has it.
//   audio        the DEVICE — the AudioContext, the cue palette, the song
//                element. It performs the command stream and decides nothing.
// Race events and countdown beats are decided inside the wasm as the sim fires
// them, so there is no event() call anywhere below: whatever they decided rides
// out on the next drain, ahead of that frame's own commands.
// Browsers gate audio behind a user gesture, so resume() rides the window
// gesture listeners below; until someone touches the display every cue no-ops
// silently (the decisions still run — they are what the corpus pins).
const audio = new RaceAudio();
const audioDecide = new _nativeAudio.NativeAudioDecider();
if (scene.biomeOverride) audioDecide.biome(scene.biomeOverride);   // ?biome=: the strip heard as drawn
// Perform a decision stream. Every audio call in this file goes through here.
const sfx = (cmds) => audio.apply(cmds);

// ---- the display mute switch ----
// One switch, two flippers: the corner button here and the host phone's Sound
// setting (SET_SOUND through the C++ verdict below). RaceAudio holds and
// persists the state; the snapshot's soundOn (Net.js isSoundOn) tells every
// phone, so both surfaces stay in step through the usual echo. The button rides
// every screen EXCEPT welcome (hidden in index.html, revealed by show() /
// newGameClick) — the title board stays clean.
function syncMuteBtn() {
  const b = el('mute-btn');
  b.setAttribute('aria-pressed', audio.muted ? 'true' : 'false');
  b.setAttribute('aria-label', audio.muted ? 'Unmute sound' : 'Mute sound');
}
function setSoundOn(on) {
  if (audio.muted === !on) return;   // no change — don't republish the snapshot
  audio.setMuted(!on);
  syncMuteBtn();
  net.syncState();
}
// Toggle: the desired ON state IS the current muted flag (double negation).
el('mute-btn').addEventListener('click', () => setSoundOn(audio.muted));
syncMuteBtn();   // a reload seats the button on the persisted state

// ---- the host's Performance/Quality choice ----
// Half the panel rate for a sharper picture, flipped only from the host phone
// (SET_FRAME_RATE through the C++ verdict below). The engine applies it and
// decides whether the phone is offered it at all (the snapshot's frameRate);
// this shell only remembers it. Test surfaces start at full rate.
const HALF_RATE_KEY = 'tinytrack_half_rate';
let halfRate = false;
if (!_isTestMode) {
  try { halfRate = localStorage.getItem(HALF_RATE_KEY) === '1'; } catch (_) {}
}
// After the renderer boots, which can be after the room's first snapshot, so a
// remembered Quality republishes to put its row in front of the host.
sceneBooted.then(() => {
  scene.display.scaleHalfRate(halfRate);
  if (halfRate) net.syncState();
}).catch(() => {});   // a failed boot is already reported where sceneBooted is made
function setHalfRate(on) {
  if (halfRate === on) return;   // no change — don't republish the snapshot
  halfRate = on;
  try { localStorage.setItem(HALF_RATE_KEY, on ? '1' : '0'); } catch (_) {}
  if (scene.display) scene.display.scaleHalfRate(on);
  net.syncState();
}

// ---- race state ----
let session = null;
let paused = false;        // race frozen via the pause overlay (display or a controller)
let autoPaused = false;    // race frozen because no connected human holds a car (silent; see refreshAutoPause)
let lastHudTick = 0;
// AI ("CPU") racers that filled empty seats this race: peerIndex -> controller.
// Empty when four humans race. The full field (humans + AI) is retained
// kept so the results screen can resolve AI names/liveries (they're not in the lobby).
// Which cars are CPU racers. Sourced from the FIELD, never from "do I hold a
// controller for it" — bots drive inside the wasm and hold no JS object at all, so
// a controller-derived test would answer "not an AI" for every bot (that bug broke
// the finish check, and with it cups reaching the podium, plus audio/item/cell
// targeting — see git history for aiBots). The AUDIO no longer asks: the
// decision layer reads the sim's own bot list, which is the same set by
// construction (the layer's buildField registers exactly these as bot personas).

// Reconcile every phone's held-item light against the engine's HUD block.
// The DECISION (who gets an ITEM message, only on change, AIs filtered) and the
// outbox it turns on are both C++'s; this only chooses WHEN to ask. Called from
// the slow HUD tick as the steady-state net, and from the 'item-pickup' effect
// so the light + pickup haptic land at the event instead of up to a HUD tick
// later.
const pushHeldItems = () => {
  if (!session) return;
  for (const { id, item } of ui.itemPushes(session.h)) net.sendTo(id, { type: MSG.ITEM, item });
};
// The launch effects a scene build stands between (race_flow.h's countdown
// gate): { effects, at }, or null when no launch is waiting. `at` is the walk's
// own moment, which is what the rule's backstop is measured from — a party may
// never hang on a build that will not arrive.
let pendingCountdown = null;
let fastForwarding = false; // true only inside the AI-only fast-forward burst
let raceEnded = false;      // race over → the field coasts behind the (translucent) results overlay until the next race
let debugSolo = null;       // DEBUG ?solo=1 keyboard player (null in normal play); see DebugSolo.js

scene.onFrame = (dt) => {
  if (!session) { lobbyDemo.step(dt); rotatePreview(dt); return; } // no race → run the lobby attract demo
  // THE CURTAIN CALL: a finished race does not freeze behind its board. Every
  // car is home and drives its own victory lap (ttp_coast), muted and raising
  // nothing, until the next race or the lobby takes the scene.
  if (raceEnded) { session.coast(dt * 1000); return; }
  if (paused || autoPaused) return; // frozen: cars hold their last pose
  // THE COUNTDOWN GATE. A launch answers with two lists and this is where the
  // second one lands: the grid is already dressed, framed and painted, and
  // "3, 2, 1" waits here until the scene has stopped assembling itself. The
  // rule and everything it weighs are ttp_race.h's — this side reports only the
  // two facts it owns (has my build returned, am I measuring at all) and the
  // clock. The pause is the rule's too: the return above skips the ask, but it
  // is not what keeps a paused launch shut, here or on the TVs. Held cars are
  // free: the countdown holds them anyway, so a gate that skips the update
  // simply extends the pose they were already in.
  //
  // AND IT SKIPS THE AUDIO FRAME WITH IT, where the two TV shells deliberately
  // keep theirs ticking. That is each shell following its own structure rather
  // than a disagreement: here the audio drain sits INSIDE this function below
  // the early returns, so `paused` and "no session" already skip it and the gate
  // reads as one more of those; on tvOS and Android it sits after the frame body
  // and had to be called explicitly on the way out. Nothing is owed to it during
  // the hold anyway — the cars are parked on the grid.
  if (pendingCountdown && !releaseCountdown()) return;
  // During countdown the session exists but isn't racing yet: we still draw
  // the cars and let them react to steering so players can feel their tilt —
  // they just don't move until GO. session.update() advances the countdown
  // beats (this loop is the session's only clock); physics start at GO.
  if (debugSolo) debugSolo.drive(session); // DEBUG ?solo=1: feed the local keyboard car, same seam as the bots
  session.update(dt * 1000);
  // Everything the update's events mean — countdown beats, GO, pickups,
  // finishes, the race's end — is routed and decided in ONE crossing
  // (ttp_race_events_live_json): the lifecycle routing table is not this
  // shell's anymore, and neither is endRace's ranked board — the walk banks the
  // cup points and retains the standings against it, so nothing rides back but
  // effects.
  drainRaceEvents();
  // One SLOW TICK drives everything below that isn't the frame itself: the
  // finish check here, and the HUD + ITEM push further down. Hoisted so the
  // ordering is unchanged (this check still runs before the audio drain) while
  // the cost is paid on HUD_TICK_MS rather than on every frame.
  const now = performance.now();
  const slowTick = now - lastHudTick > HUD_TICK_MS;
  // Every human across the line but CPU cars still circulating? Don't make the
  // humans watch them crawl home — fast-forward the deterministic sim to the
  // flag and show the final board now (the AI get their true finish times).
  //
  // NOT PER FRAME, and it never needed to be. This question is a pure function of
  // who holds a car, who is connected and who has finished — three sets that only
  // move on discrete events — and asking it costs ~11 us against a ~15 us sim
  // tick: a car-ids readback, then two string-marshalled ABI calls PER CAR, then
  // a four-array JSON round trip. The moment it can actually flip is already
  // covered by the event drain's own finish handling (humans-all-done is read
  // in C++ exactly when a finish asks), so what is left here is the SAFETY NET for the paths that carry no
  // finish event (a drop, a forfeit, a rekey). A net does not need 60 Hz; the
  // worst case is ~160 ms before a fast-forward that then resolves the whole
  // remaining race instantly.
  // Named for what it is, not `flow` — that is the orchestration MODULE in this
  // scope, and a local of the same name shadowed it for the whole branch below.
  const finish = (slowTick && session.racing && !flourishing) ? raceFlow() : null;
  if (finish && finish.allDone) {
    // A dropped racer is NOT forfeited here: their car and cell stay, with the
    // reconnect card, until the lobby frees the seat. The flourish's end bounds
    // the race, and the sim's DNF ladder resolves the car.
    // THE FLAG — and the race does NOT stop here. The cards go up, the phones
    // get the board, and the sim is told to hold its own end open so the field
    // keeps moving for the flourish: the cars that are home drive themselves
    // (Game's victory-lap autopilot) and the ones that are not race on. Without
    // the hold there is nothing to watch — when the last human is also the last
    // car, raceOver() is true on this very frame and the next update would end
    // the race under us.
    //
    // The walk's arm-results says how long, and endFlourish() below is what runs
    // when it fires.
    flourishing = true;
    session.holdEnd(true);
    perform(flow.flagRace(session.h, net.flow.handle).effects);
    return;
  }
  // NOTHING about the race is read out per frame any more. The renderer has
  // every car's pose, lean, monster state, item props AND its steer bar — it
  // reads the live Game itself — and so does the audio: this hands the decision
  // layer a clock and takes back a list of commands (the shared curb-scrub
  // throttle, the per-human state voices, a sustained jet per in-flight rocket,
  // plus whatever the race events fired inside the update above decided). The
  // HUD is the slow-tick poll below; the last per-frame getSnapshot went with
  // this call.
  sfx(audioDecide.frame(now));
  // The other half of the slow tick hoisted above — and it runs through the
  // COUNTDOWN too: the grid already carries ranks and displayLap clamps to 1,
  // so each cell reads its start position and "Lap 1/N" while the lights count.
  // The walk's one-shot paint-hud fires before reset-scene-cars' async
  // rebuild has landed the new slot table, so this poll is what actually fills
  // the countdown chrome (and a new session's outbox is empty, so every phone's
  // ITEM is resent on this first tick, countdown or not).
  if (slowTick) {
    // Stamped only when the tick is spent — the finish.allDone branch above can
    // still return before this line, and that frame must not consume the tick.
    lastHudTick = now;
    // The HUD values (ordinal, lap counter, held item, finish card) are the
    // ENGINE's, read back packed (ttp_hud.h) rather than picked out of a
    // serialized race state; painting them is still the Stage's. uiModel.hudRows
    // is off this path — it survives as the oracle the C++ port is pinned to.
    for (const row of scene.hudRows()) scene.setCarHud(row.id, row);
    // Held item lights the phone's USE button (all other race state — place/lap,
    // standings — lives on the TV or the room snapshot). It's per-owner, so it
    // rides its own ITEM message sent ONLY ON CHANGE (a reconnect relight comes
    // from onPlayerWelcomed).
    //
    // OFF THE SAME BLOCK the HUD was just painted from, which is the last thing
    // on this loop that used to serialize a race. It read ttp_snapshot_json — a
    // canonical (key-sorted) stringify of every car's pose, forward and up
    // vectors, plus every box, banana and rocket, ~4 KB parsed back in JS — to
    // keep three fields per car. Measured, that snapshot was ~59 us against a
    // ~15 us sim tick, and the rule it fed costs ~3 us; the plan's P7 line
    // ("the shipping game simply stops calling ttp_snapshot_json") is this.
    //
    // The block carries what the rule reads: the id (its roster slot), the
    // finished flag, and the held item as a CODE. A code this build cannot name
    // resolves to null and the phone's button stays dark — the same degradation
    // the drawn slot takes, and reachable only if ITEM_IDS has drifted from the
    // sim's roll table, which tests/display-abi.test.js exists to prevent.
    pushHeldItems();
  }
};

// ---- net ----
let currentJoinUrl = '';   // full join link (same string the QR encodes); set on room-ready
// The display is held awake while a party exists (net.keepAwake, asked on every
// roster render below): a race is minutes with no input on this machine, but an
// empty lobby is an attract loop nobody is watching, so the OS may sleep it.
// Re-acquired on tab return; no-op where unsupported. Gallery/test surfaces are
// dev previews and never take it.
const wakeLock = createWakeLock();
const net = new DisplayNet({
  // The room state machine, relay framing and fastlane netcode all run on the
  // C++ party layer; DisplayNet has no JS fallback to choose from.
  ...(_nativeParty || {}),
  trackCatalog,
  // Slim, display-authoritative chooser content for the retained room snapshot.
  carChooser, trackChooser, colorPalette,
  // The couch's stars/lock for the phones' picker — composed AFTER the
  // progression load above, so a returning couch's first snapshot already
  // carries its record.
  progressChooser: progressChooser(),
  defaultTrackId: _defaultPickId,
  // The random-track shuffle bag lives BEHIND THE ROOM now; what the shell
  // supplies is one page-entropy seed (DisplayNet hands it to init_pick).
  hasBag: true,
  // selectTrack swaps the 3D preview; renderPick refreshes the cup slot even
  // when the resolved trackId didn't change (e.g. a mode switch landing on the
  // same circuit, where selectTrack early-returns).
  onTrackChange: (id) => {
    // Remember every confirmed pick's resolved circuit: it is what the NEXT
    // party's lobby attracts on before anyone joins.
    if (id && built.has(id)) { try { localStorage.setItem(LAST_TRACK_KEY, id); } catch (_) {} }
    selectTrack(id); renderPick();
  },
  // The last phone left the lobby: the pick is already cleared, so this
  // redraw drops the cup card.
  onRenderLobbyPick: () => renderPick(),
  onRoomReady: ({ roomCode, joinUrl }) => {
    // The room code rides along in the join URL's path; the ticket shows one
    // URL line with the trailing code highlighted in the accent colour.
    currentJoinUrl = joinUrl;                   // the full link the join ticket copies
    try { const u = new URL(joinUrl); renderJoinUrl(el('joinurl'), u.host + u.pathname, roomCode); }
    catch (_) { renderJoinUrl(el('joinurl'), joinUrl, roomCode); }
    renderQR(el('qr'), buildQRMatrix(joinUrl));
  },
  onRosterChange: renderRoster,
  onReconnectChange: renderReconnect,   // dropped seats awaiting a rejoin → QR cards
  onLinkChange: renderLink,             // the display's OWN link → the connection overlay
  onPlayerRekey: rekeyCarPlayer,        // cross-device rejoin: move their car to the new slot
  onPlayerRenamed: renamePlayer,        // live rename: move the copies a race froze
  // The live race itself, as a native handle: the party layer works out its own
  // participant order (cars + dropped seats), each seat's inRace flag AND the
  // welcome-item routing from it in C++ rather than being fed answers from
  // here. 0 between races.
  sessionHandle: () => (session ? session.h : 0),
  // Manual pause only: the silent auto-pause lifts on the reconnect itself
  // (refreshAutoPause fires on the roster change), before the WELCOME goes out.
  isPaused: () => paused,
  // The display's mute switch, for the snapshot's soundOn — so the host
  // phone's Sound setting shows the live state, TV-button flips included.
  isSoundOn: () => !audio.muted,
  // RoomFlow's abandoned-ROOM deadline expired: no racer connected, mid-race
  // or on the results board. Same exit as any other quit path.
  onRaceAbandoned: returnToLobby,
  // A (re)joining phone recovers all room/results state from the snapshot replay,
  // but its held item is per-owner and rides ITEM (sent only on change) — so
  // relight it here, once, or a reconnecting driver's USE button stays dark until
  // their next pickup. Fired by the welcome-item effect, which C++ emits only
  // when the live race holds this seat's car — the lobby / late-joiner filter
  // this callback used to apply itself lives behind the session handle now.
  onPlayerWelcomed: (peerIndex) => {
    if (!session) return; // the handle the effect was decided on is being torn down
    // The seat's held item, off the live race in C++ — one crossing, and it
    // stamps the outbox itself so the next push tick does not repeat it.
    net.sendTo(peerIndex, { type: MSG.ITEM, item: ui.welcomeItem(session.h, peerIndex) });
  },
  onControllerMessage: (from, data) => {
    // CONTROL stays on its own short-circuit: it is the relay-fallback INPUT
    // path (sensor-rate when the fastlane is down), and adding a crossing
    // there was measured and refuted. Every button-press message routes
    // through the verdict, gates (host, all-ready, live race) included.
    if (data.type === MSG.CONTROL) { if (session) session.processInput(from, data); return; }
    switch (net.controllerAction(from, data.type)) {
      case 'start-race': startRace(); break;
      // Host's "Next race" during a cup intermission (advanceSeriesRace
      // re-checks room state).
      case 'series-next': advanceSeriesRace(); break;
      case 'pause': pauseRace(); break;
      case 'resume': resumeRace(); break;
      case 'return-to-lobby': returnToLobby(); break;
      // Host's Sound setting (the verdict re-checks host); the republish inside
      // setSoundOn echoes the new state back to every phone.
      case 'set-sound': setSoundOn(!!data.on); break;
      // Host's Graphics row, likewise echoed by the republish inside.
      case 'set-frame-rate': setHalfRate(!!data.half); break;
    }
  }
});

// Pull a player's car out of the live race. Fires on playerleave — a seat freed
// for good, which outside the lobby means the room closing or the relay no
// longer knowing the peer after our own reconnect. A dropped socket does NOT
// come through here: the seat and its car stay reserved until the lobby.
function forfeitCar(peerIndex) {
  // The removal happens inside the walk, against the live session; a removal
  // that ends the race queues its end events, which the next frame's drain
  // decides.
  perform(flow.forfeitCar(session ? session.h : 0, peerIndex).effects);
}
net.flow.on('playerleave', ({ peerIndex }) => forfeitCar(peerIndex));

// The TV tab going away IS the party ending: tear the room down so every phone
// bails to its "Race over" screen at once (their sockets close 4001) and stale
// join/rejoin links die with the room, instead of everyone waiting out the
// relay's ~2 min hostless grace. pagehide also fires on a RELOAD — accepted:
// a reloaded display simply opens a fresh room (reload isn't a real use case
// on a TV). If the send never flushes (bfcache freeze, crash — no pagehide at
// all), the room survives and the sessionStorage rejoin in DisplayNet turns
// the next load into a crash recovery that regathers the party instead.
window.addEventListener('pagehide', () => net.shutdown());

// ---- auto-pause ----
// A race with no connected human driving is a race nobody is playing: freeze it
// instead of letting the bots run it to the flag. SILENT on purpose — no pause
// overlay, no GAME_PAUSED broadcast — because the frosted overlay would cover
// the per-seat reconnect QR cards frozen on screen, and those are exactly what
// a dropped party needs to scan back in. The freeze lifts the moment a racer
// reconnects (same device or via their QR). When no human seat is left at all
// (everyone backed out / every grace window expired) there is nothing to wait
// for, so the room returns to the lobby — any late joiners waiting there get
// seated in the next race immediately. Re-checked on every roster change
// (disconnect, reconnect, rekey, leave, seat expiry).
//
// The escape hatch ON TOP of this — every racer gone while late joiners wait, so
// give the dropped party a short window and then return to the lobby — is NOT
// here: it is RoomFlow.graceTick, polled by DisplayNet's liveness tick and
// surfaced as onRaceAbandoned below. It used to be a second copy of this
// bookkeeping in JS.
// The RULE is uiModel.autoPause's (which seats count, when the freeze may apply,
// what an empty field means), and the whole gather is C++'s too: "is anyone AT
// those wheels?" comes from RoomFlow over the very participant set the
// abandoned-race grace waits on, synced and read behind the twin
// (ttp_room.h's synced seam) — never re-derived, which is what keeps the
// silent freeze and that policy from ever disagreeing.
function refreshAutoPause() {
  // The input (roomState, carIds, aiIds, seatedIds), the consult rule, the
  // synced participants read AND the effects are all one walk now — one
  // crossing where the shell used to make four over two ABIs. raceEnded is the
  // one input that stays: it is this shell's results-overlay latch.
  perform(flow.autoPause(session ? session.h : 0, net.flow.handle, raceEnded).effects);
}
net.flow.on('rosterchange', refreshAutoPause);

// A dropped player reconnected on a different device (new peerIndex): move their
// still-racing car — engine, render entry and results identity — onto the new
// slot so that phone drives it and the camera keeps following the same car.
function rekeyCarPlayer(oldId, newId) {
  // The session rekey happens inside the walk (before the series-rekey effect
  // it emits — safe: the two are independent wasm handles with no cross-reads,
  // and the corpus pins the order of the EFFECTS, never the query).
  perform(flow.rekeyCarPlayer(session ? session.h : 0, net.flow.handle,
                              oldId, newId).effects);
}

// A seated player renamed themselves. The lobby needs nothing — its seat grid is
// re-read off the room handle on the same _announce that delivered this — and a
// RACE's two frozen copies of the name are both repaired inside the walk now:
// the room-retained field row every later board composes from, and the ROWS of
// the board already out (patched, not recomposed, so the re-push differs in the
// name and nothing else — and the walk's own `announce` is what republishes it).
// What is left on this side is the one copy no handle knows about: the cell chip
// Stage wrote when the car was added. A no-op for a seat with no car, since a
// late joiner is in neither.
function renamePlayer(peerIndex, name) {
  scene.setCarName(peerIndex, name);
}

// Every race runs a full grid: seats no human took are filled by AI ("CPU")
// racers, so a short-handed lobby still gets a real race. The field size, the
// livery/model wrap and the 'ai-' id namespace are all the orchestration
// layer's world now (flow.configure at boot) — they used to be three consts
// here and a fourth copy of the persona table in aiPersonas.js.

// ---- Grand Prix series ----
// Picking a cup runs its 4 tracks back-to-back: each endRace banks points into
// the room's stored series, holds the room in RESULTS for an intermission, then
// chains straight into the next race (advanceSeriesRace) — the lobby only
// returns after the podium (or on any quit path, which cancels the series).
let resultsTimer = null;        // the finish flourish: the timer that ends it
// THE FLAG FIRES ONCE. The race is still running through the flourish, so
// `session.racing` and humans-all-done are BOTH still true on every slow tick
// inside it — without this latch the arm re-fires six times a second, each one
// re-arming the end and leaving stale timers that then freeze the NEXT race.
let flourishing = false;
let seriesTimer = null;         // auto-advance timeout (armed per intermission)
let seriesDeadline = 0;         // when it fires — the countdown label reads this
let intermissionTicker = null;  // ½ s "starting in N…" refresh

// Seat grid + headline live in lobbySeats.js (shared with the gallery preview).
//
// A COUNT, not a roster. The seat rows are read off the room handle in C++
// (ui.rosterSeatsFromRoom), so the only thing this callback still needs in JS is
// how many seats there are — which is the one fact the join plink turns on. The
// roster used to arrive here as an array that was immediately serialized back
// into the wasm to be turned into seats.
function renderRoster(rosterSize, hostPeerIndex) {
  // A bigger roster means someone joined (renames/car picks keep the count) —
  // greet them with the join plink. Lobby only; mid-race arrivals are reconnects.
  sfx(audioDecide.roster(rosterSize, net.roomState === ROOM_STATE.LOBBY));
  if (!_isTestMode && net.keepAwake) wakeLock.enable(); else wakeLock.disable();
  renderSeats(el('players'), ui.rosterSeatsFromRoom(net.flow.handle, hostPeerIndex));
  renderPick();   // the pre-pick cup slot names the host — track joins/renames
  // Reflect joins/leaves/car-picks in the attract demo at once. No debounce:
  // on a full grid a roster change is an in-place re-dress (swapCar), so there
  // is nothing to coalesce, and a wait here is the lag between the tap and the
  // car changing on the TV.
  refreshLobbyDemo();
}

// Lobby right-rail cup slot, driven by the same state as the phones' track-pick
// UI (the room's stored pick). Pre-pick the slot is empty; post-pick it shows
// the race card. The markup and the copy live in lobbySeats.js, shared with the
// gallery preview so the two cannot drift. The scan hint under the ticket stays
// up for the whole lobby — joining is possible until the race starts.
function renderPick() {
  // The live card is the stored pick. A cup names its circuits; random and
  // the tour stay "?" — the picture is what cycles those. The gallery uses
  // the same slot off a pick with no room (renderLobbyPick).
  const handle = net.flow && net.flow.handle;
  if (handle) renderCupCard(el('cup-slot'), ui.cupSlotRoom(handle), trackCatalog);
  else renderLobbyPick(el('cup-slot'), net.pick, trackCatalog);
}

// The race rail's "Cups" shelf, from the wasm-stamped catalogue. Refreshed
// only when the record can have moved: boot (below) and the persist performer.
function refreshCupShelf() {
  if (!_isTestMode) { const cat = ui.catalogue(); renderCupShelf(el('cup-shelf'), cat.cups, cat.stars); }
}
refreshCupShelf();

// Dropped-seat reconnect cards: a QR centred in each disconnected player's
// split-screen cell (same placement as the FINISHED card) so they can scan — their
// own phone OR a new one — and drop back into their exact seat. The card rides on
// their still-racing car via the renderer; Stage._loop keeps it centred.
// Driven by DisplayNet.onReconnectChange; we diff against what's shown so a roster
// reshuffle only adds/removes the cards that changed.
const _rcShown = new Set(); // car ids currently showing a reconnect card
let _rcSeats = [];          // the seats awaiting a rejoin, as last handed over
function renderReconnect(seats) {
  _rcSeats = seats;
  const { remove, add } = ui.reconnectDiff([..._rcShown], seats);
  for (const id of remove) { scene.setCarReconnect(id, null); _rcShown.delete(id); }
  // Putting a card up can fail (a seat whose car has no cell), so the shown set
  // records what actually landed — which is why the model only proposes.
  for (const s of add) {
    if (scene.setCarReconnect(s.peerIndex, buildReconnectCard(s))) _rcShown.add(s.peerIndex);
  }
}

// ---- performing the orchestration layer's effects ----
// Every entry point below asks ttp_race.h what happens and then walks the answer
// through here IN INDEX ORDER. That walk is the contract: four of the constraints
// it encodes are silent when broken (COUNTDOWN only after the session exists, the
// DEFERRED auto-pause re-check, points banked before the board, dispose before
// the LOBBY flip), which is exactly why the order is data now instead of the
// shape of this file. Nothing here may reorder, batch or skip.
//
// NO PERFORM CONTEXT. It used to carry endRace's results object down to
// 'show-results' and the final 'broadcast-standings', untyped and paired with
// its two readers by nothing at all. Both read the ROOM-RETAINED board now
// (the walk's executor composes and retains it before it spells either op), so
// every effect is self-contained and an op emitted from a new entry point can
// no longer arrive at an empty context.
function perform(effects) {
  for (const e of effects) applyEffect(e);
}

// The race walks' performers, one per op of ttp_race_effect_ops_json — a TABLE
// rather than a switch so the coverage is checkable data: the boot assert below
// holds it to the wasm's own vocabulary, turning a missing arm into a load
// failure instead of a half-built race.
const RACE_PERFORMERS = {
  'stop-lobby-demo': () => lobbyDemo.stop(),
  'show-screen': (e) => show(e.screen),
  'hide-results': () => hideResults(),
  'set-race-flags': (e) => {
    paused = e.paused; autoPaused = e.autoPaused; raceEnded = e.raceEnded;
  },
  'set-pause-overlay': (e) => setPauseOverlay(e.on),
  'set-pause-button': (e) => el('pause-btn').classList.toggle('hidden', !e.shown),
  'reveal-chrome': () => revealRaceChrome(),
  'hold-chrome': () => holdRaceChrome(),
  'reset-scene-cars': (e) => {
    for (const c of [...scene.cars.keys()]) scene.removeCar(c);
    for (const c of e.cars) scene.addCar(c.id, c.colorIndex, c.name, { cell: c.cell, carIndex: c.carIndex });
    scene.rebuild();
    // A card rides its scene car, and the cars above are new. A seat reserved
    // through a cup's chained start is still awaiting its rejoin, so put the
    // cards back on.
    _rcShown.clear();
    renderReconnect(_rcSeats);
  },
  'create-session': (e) => createSession(e),
  'transition': (e) => net.flow.transitionTo(ROOM_STATE[e.to.toUpperCase()]),
  // The renderer reads the grid poses (and then every frame) straight off the
  // engine; the audio hears only the BOUND session, which is why the lobby's
  // attract race is silent for free.
  'bind-session': () => {
    scene.bindSession(session.h);
    sfx(audioDecide.bind(session.h));
  },
  // Off the packed HUD rows — the last snapshot parse on this path went with
  // the welcome relight's. Emitted twice: to dress the grid at final size before
  // the countdown, and at the flag, where it is the only paint the finisher's
  // place card gets (the freeze that follows stops this loop's HUD tick).
  'paint-hud': () => {
    for (const row of scene.hudRows()) scene.setCarHud(row.id, row);
  },
  'start-countdown': (e) => session.startCountdown(e.seconds),
  'show-countdown': (e) => showCountdownBanner(e, scene.cellBoxes()),
  'broadcast-countdown': (e) => net.broadcast({ type: MSG.COUNTDOWN, n: e.n }),
  // DEFERRED off the calling stack on purpose — we are inside session.update()
  // and the no-seats-left branch tears the session down. Performing this
  // synchronously is the bug the flag exists to prevent.
  'refresh-auto-pause': (e) => {
    if (e.deferred) setTimeout(refreshAutoPause, 0); else refreshAutoPause();
  },
  'start-music': (e) => sfx(audioDecide.startMusic(e.track)),
  'stop-music': () => sfx(audioDecide.stopMusic()),
  'stop-voices': () => sfx(audioDecide.stopVoices()),
  'item-pickup': (e) => { scene.itemPickup(e.id, e.item); pushHeldItems(); },
  'item-ready': (e) => scene.itemReady(e.id),
  'rocket-impact': (e) => scene.rocketImpact(e.id),
  'rocket-expire': (e) => scene.rocketExpire(e.s, e.lat),
  // The board itself was composed and RETAINED behind the room inside the walk
  // — nothing about it crosses to this side, and the op is now bare. What is
  // left to perform is the republish that carries it to the phones.
  'broadcast-standings': () => net.syncState(),
  // THE FINISH FLOURISH. The race is still running when this arrives: the cards
  // are up, the song is playing and the field is moving. This is the timer that
  // ENDS it — endFlourish() freezes, resolves and lets the board land.
  'arm-results': (e) => { resultsTimer = setTimeout(endFlourish, e.ms); },
  'show-results': () => showResults(),
  'arm-intermission': (e) => {
    seriesDeadline = e.deadline;
    seriesTimer = setTimeout(advanceSeriesRace, e.ms);
    intermissionTicker = setInterval(renderIntermissionCountdown, 500);
  },
  'clear-intermission': () => clearSeriesTimers(),
  // endParty's teardown — closeRoom bails every phone terminally while the
  // display's own 4001 self-heals into a FRESH room (Net.js onClose
  // {roomClosed}, which also clears the roster), so the next NEW GAME
  // reveals a lobby already sitting on the new room's QR.
  'close-room': () => net.closeRoom(),
  // A fresh party starts clean: drop the ended party's pick so the cup slot
  // empties and Start re-gates on a fresh SELECT_MODE. The PREVIEW deliberately
  // survives — selectedTrackId stays aimed at the dead party's last circuit, so
  // the next lobby keeps its 3D attract race instead of dipping back to the
  // paper diorama (the welcome board still sits on the diorama regardless;
  // backdropShow3D gates on the screen).
  'clear-pick': () => net.clearPick(),
  'render-lobby-pick': () => renderPick(),
  'refresh-lobby-demo': () => refreshLobbyDemo(),
  'update-backdrop': () => updateBackdrop(),
  'dispose-session': () => {
    // …and with it any countdown still waiting on that race's scene: an abort
    // mid-gate would otherwise start one over the lobby a moment later.
    pendingCountdown = null;
    if (session) { scene.bindSession(0); sfx(audioDecide.bind(0)); session.dispose(); session = null; }
  },
  // ALWAYS place the track, not only on the effect's `placeTrack`. That flag
  // answers "did the PICK move" (a random re-roll, a cup rewind), which was the
  // only reason the layer knows of, while the shell moves the scene on its own
  // too (prepareNextTrack meshes a cup's next circuit ahead of its launch). A
  // lobby that trusted the flag could attract on a circuit its card does not
  // name. Placing
  // unconditionally costs nothing when the scene is already right (Stage skips
  // an unchanged signature), and the promise goes back to the crossfade so the
  // still holds until the swap lands instead of uncovering the old one.
  'fade-to-lobby': () => {
    // A cup return may not emit a track-change — the launch id never left
    // race 1 — so the picture is snapped here too.
    previewTrackId = selectedTrackId;
    previewIndex = 0;
    previewShownMs = 0;
    renderPick();
    fadeBackdrop(() => {
      for (const c of scene.cars.keys()) scene.removeCar(c);
      const placed = scene.setTrack(track);
      refreshLobbyDemo(true);                    // AI back to driving the picked cars
      return placed;
    });
  },
  'remove-scene-car': (e) => scene.removeCar(e.id),
  'stop-car-audio': (e) => sfx(audioDecide.stopCar(e.id)),
  'sync-state': () => net.syncState(),
  'rekey-scene-car': (e) => scene.rekeyCar(e.oldId, e.newId),
  'set-auto-paused': (e) => { autoPaused = e.on; },
  'sync-frozen': () => syncSessionFrozen(),
  'return-to-lobby': () => returnToLobby(),
  // The walk banked a finished cup's stars; the shell writes the blob it was
  // handed (same try/catch as every localStorage touch — Safari private mode
  // throws on access) and recomposes the snapshot's progress chooser, so the
  // phones' pickers carry the new stars when the party is back in the lobby.
  'persist-progression': (e) => {
    try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(e.progress)); } catch (_) {}
    net.setChooser({ progress: progressChooser() });
    refreshCupShelf();
  }
};

// The boot proof: every op this build's race walks can emit has a performer.
// Runs before any race can start, so a port that grew a new op fails its first
// launch instead of dropping a step mid-race.
{
  const missing = flow.effectOps().filter((op) => !RACE_PERFORMERS[op]);
  if (missing.length) throw new Error(`race effect ops with no performer: ${missing.join(', ')}`);
}

function applyEffect(e) {
  const perform = RACE_PERFORMERS[e.op];
  if (perform) return perform(e);
  // A race answer may carry NET-vocabulary ops in place: the executor merges
  // the set-track walk's tail (track-change, publish, …) into it. Those are
  // the net performer's; anything neither table knows throws there.
  net.performEffect(e);
}

// ---- race lifecycle ----
// The launch knobs the walks cannot know: a fresh seed per race (page RNG —
// the display is the sole authority, so minting it here keeps the engine
// deterministic from the seed while the rolls vary game-to-game), the E2E
// countdown override, and the two URL debug hooks.
function launchArgs() {
  return {
    seed: (Math.random() * 0xffffffff) >>> 0,
    countdownSeconds: window.__countdownSeconds || COUNTDOWN_SECONDS,
    forceItem: _qForceItem || null,   // ?item=<id>: every box rolls this (debug hook)
    botCap: _qBots
  };
}

// Hold a launch's countdown until the scene it will be driven on has settled,
// and perform it when it has. Both launch paths (the lobby start, the cup chain)
// arm through here, so a chained race waits exactly as a lobby start does, and
// a chained start's build (prepareNextTrack) is waited out here under its still.
function armCountdown(effects) {
  pendingCountdown = (effects && effects.length)
      ? { effects, at: performance.now() } : null;
}

// Asked once a frame while a launch is waiting. True the frame the countdown
// actually starts, so the caller can skip the rest of that tick.
function releaseCountdown() {
  if (!flow.countdownReady(session.h, scene.sceneBuilt(), scene.perf.measuring,
                           performance.now() - pendingCountdown.at)) {
    return false;
  }
  const effects = pendingCountdown.effects;
  pendingCountdown = null;
  perform(effects);
  return true;
}

async function startRace() {
  if (launching) return;
  // The picture may be further along the card. The session is built from
  // `track` (race 1), so the scene has to be that circuit before the launch
  // effects bind it. The await is the only yield; `launching` keeps the tour
  // from stepping again while the rebuild is in flight.
  if (previewTrackId !== selectedTrackId) {
    launching = true;
    lobbyDemo.stop();
    previewTrackId = selectedTrackId;
    previewIndex = 0;
    previewShownMs = 0;
    try {
      await scene.setTrack(track);
    } catch (err) {
      launching = false;
      throw err;
    }
    if (session) { launching = false; return; }
  }
  // ONE walk: the go/no-go (room phase, scene, pick, connected players — all
  // read off the room handle in C++), the bag draws a random pick needs, the
  // cup series stood up behind the room, and the launch effects.
  const d = flow.startRace(net.flow.handle, sceneReady, launchArgs());
  if (d.action !== 'launch') { launching = false; return; }
  launching = true;
  try {
    perform(d.effects);
    armCountdown(d.countdownEffects);
  } finally {
    launching = false;
  }
}

// The 'create-session' effect, performed. The session is the one thing an effect
// can name but not carry: it needs this shell's callbacks, and those callbacks
// are themselves entry points back into the layer.
//
// Fails loudly if the wasm module hasn't finished loading (boot races only).
function createSession(e) {
  // events:'external' — the race walk (drainRaceEvents) owns the queue and the
  // lifecycle routing; the adapter must not touch it. Fail-safe note:
  // RaceSession enforces its DNF timeout ladder internally (grace after the
  // first flag, a shorter one for a lone straggler, a hard cap when nobody
  // finishes) so AFK/DNF cars can't hang the room. A clean 3-lap is ~50-80 s.
  session = new _nativeSim.NativeRaceSession(e.field, track, {
    events: 'external',
    seed: e.seed,
    forceItem: e.forceItem,
    bots: e.bots
  });
  // Debug escape hatch (free-cam inspection recipe, manual console poking). The
  // ONE sanctioned session.engine reach outside the sim path — everything else
  // goes through the session query API (tests/portable-purity.test.js allowlists
  // exactly this line).
  window.__engine = session.engine;
}

// Chain into the cup's next race, straight from the intermission (RESULTS →
// COUNTDOWN — no lobby in between; RoomFlow allows the transition). Reached
// three ways: the intermission's auto-advance timer, the host's "Next race"
// (SERIES_NEXT / the display's results button). startRace's LOBBY guard stays
// intact, so nothing else — a stale START_GAME, __startRace — can skip an
// intermission.
function advanceSeriesRace() {
  // ONE walk: verdict, the series advanced, the pick re-aimed at the cup's
  // next circuit AND the launch — RESULTS → COUNTDOWN with nothing sequenced
  // here. Phones that sat out flip to the wheel off the COUNTDOWN republish.
  const series = flow.seriesState(net.flow.handle);
  const next = series && series.nextTrack;
  const d = flow.advanceSeriesRace(net.flow.handle, sceneReady, launchArgs());
  if (d.action === 'return-to-lobby') { returnToLobby(); return; } // everyone left mid-intermission
  if (d.action !== 'advance') return;
  prepareNextTrack(next);
  perform(d.effects);
  armCountdown(d.countdownEffects);
}

// THE FLOURISH'S FAR END. The live part is over: stop holding the race open,
// freeze the picture, and resolve whatever is still running.
//
// THE ORDER IS THE WHOLE FUNCTION. fastForwardToEnd advances the deterministic
// sim with NO rendering, so every car still running teleports to the line — the
// freeze has to bracket that burst or the just-finished human's chase camera is
// seen whipping across the track to a pose the screen never showed. That is why
// the hold is not an effect: this walk's own _raceEnd event is raised BY the
// burst, so anything it emitted would land too late.
//
// The drain is what runs endRace, which banks the points, lands the board and —
// mid-cup — arms the intermission off the clock as it stands HERE, so a chained
// race keeps its whole budget rather than the flourish eating into it.
function endFlourish() {
  resultsTimer = null;
  if (!flourishing || !session) return;
  flourishing = false;
  session.holdEnd(false);
  freezeCars();
  fastForwarding = true;
  session.fastForwardToEnd(); // runs to raceOver, queueing the end events
  drainRaceEvents();          // ...decided muted: the burst is skipping, not racing
  fastForwarding = false;
  freezeCars(false);          // the jump is done, under the board's fade: coast on
}

// Every exit from the results screen clears these, and the flourish timer is one
// of them: a race still being held open when the host jumps to the next race (or
// back to the lobby) would end itself over a countdown.
function clearSeriesTimers() {
  clearTimeout(seriesTimer); seriesTimer = null;
  clearTimeout(resultsTimer); resultsTimer = null;
  flourishing = false;
  clearInterval(intermissionTicker); intermissionTicker = null;
}

// Mesh the cup's next circuit at the chained start, under cover. The board
// stays on the race that was just run (it coasts behind the glass) rather than
// on a turntable of the next one, so the swap waits for the advance: the
// finished race freezes into a still blurred like the board, the board goes,
// the launch's countdown is held on the scene settling (armCountdown), and the
// still dissolves into the new grid once the build lands.
//
// It is also the only place the chained start's circuit reaches the scene: the
// advance's track-change re-aims `track` outside the lobby, where selectTrack
// does not build, and the launch's reset-scene-cars rebuilds whatever circuit
// the scene holds. The field is the same one the launch will build (the AI fill
// is a function of the connected humans, not of the race seed), so that rebuild
// re-adds the same roster onto the prepared scene and falls out as a no-op. If
// a player joins or leaves in the meantime the roster moves, the launch
// rebuilds, and we are back to the old behaviour rather than a wrong scene.
//
// WHICH circuit is next is the series', never guessed here, and it has to be
// read BEFORE the advance walk, which moves the series on.
function prepareNextTrack(next) {
  if (!(next && built.has(next))) return;
  dissolveInto(scene, () => scene.prepare(built.get(next)));
}

// ---- race events ----
// The frame's one drain. WHICH events do what — the victory-lap grab that
// spins no roulette, the rocket-strike burst, the countdown routing, the
// intermediate board that is skipped when the last human is home, the whole
// end-of-race order — is the orchestration layer's, decided inside the wasm
// off the queued events and the three live handles. NO AUDIO HERE: the sounds
// were decided as the sim fired the events (ttp_audio_bind).
function drainRaceEvents() {
  if (!session) return;
  const d = flow.drainEvents(session.h, net.flow.handle, {
    audioReady: audio.ready, fastForwarding,
    intermissionMs: intermissionMs(), nowMs: Date.now()
  });
  if (d.effects.length) perform(d.effects);
}

// The finish-moment pair, off one call: `allDone` is true once every CONNECTED
// human car has crossed the line (CPU cars may still be out — the cue to skip
// to results), and `forfeit` names the dropped-racer ghosts to pull out at that
// moment. Both rules are the native UI model's, and the role sets they read
// (car/AI/dropped/finished ids) are gathered off the two handles in C++ —
// the shell no longer crosses the boundary per car to build them.
function raceFlow() {
  return ui.raceFlow(session ? session.h : 0, net.flow.handle);
}

// NO STANDINGS COMPOSER HERE. The board is composed and RETAINED behind the
// room handle inside the walk (ttp_ui.h), the lobby frame carries it, and the
// no-session refusal that used to be this file's `if (!session) return` is the
// seam's. What a 'broadcast-standings' effect asks of this shell is a
// republish, and nothing else.

// The intermission budget — the layer's number (race_flow.h), with the E2E
// override (__intermissionMs) applied shell-side.
function intermissionMs() { return window.__intermissionMs || flow.intermissionMs(); }

// The host ends the results screen with "New game" (RETURN_TO_LOBBY); a room
// nobody is left in recovers on its own through the liveness tick's
// race-abandoned effect. The end-of-race walk itself rides the event drain
// above — banking the points BEFORE the board goes out, and arming the
// intermission only mid-cup, are the layer's order.

// Tick the intermission's "starting in N…" against the auto-advance deadline
// (a fresh ceil each beat instead of a decrementing counter, so it can't drift).
function renderIntermissionCountdown() {
  const secs = el('results-next-secs');
  if (secs) secs.textContent = String(ui.intermissionSecs(seriesDeadline, Date.now()));
}

// The results overlay, painted by raceOverlays.js. WHICH dressing (single race,
// cup intermission, podium) and every row's content are the ui model's, read off
// the ROOM-RETAINED board the walk composed a step earlier. The one crossing
// that still needs this shell's state is the intermission budget (the E2E
// override lives here).
//
// A null answer is NO board out, and that is no overlay rather than a blank
// one — which is the whole reason the live form answers null instead of an
// empty board.
function showResults() {
  const view = ui.resultsViewLive(net.flow.handle, { intermissionMs: intermissionMs() });
  if (!view) return hideResults();
  // The phones were handed this board the moment the race ended, which is the
  // moment this one STARTS revealing what the cup did with it. So once the
  // reveal has landed the board is STAMPED `settled` and pushed again — the
  // phones' cue to stop reporting the race and report the cup. Ahead of it they
  // would be crowning the champion on four screens while the TV was still
  // counting points towards it. WHICH boards settle is the rule's, not this
  // file's — only a cup's last — so the callback is armed on every board and
  // the answer decides whether anything moved and needs republishing.
  renderResults(view, CAR_COLORS,
                () => { if (ui.settleStandings(net.flow.handle)) net.syncState(); });
}

function returnToLobby() {
  const d = flow.returnToLobby(net.flow.handle);
  if (d.action === 'return') perform(d.effects);
}

// End the party and return to the title board (back from the lobby, or a
// future in-UI "End party" action). closeRoom() bails every phone terminally
// (their party-over overlay) while the display's own 4001 self-heals into a
// FRESH room (Net.js onClose {roomClosed}, which also clears the roster) — so
// the next NEW GAME reveals a lobby already sitting on the new room's QR.
function endParty() {
  returnToLobby(); // no-op from the lobby; full race teardown from anywhere else
  // The teardown ORDER is the layer's (flow.endParty), corpus-pinned like
  // every other lifecycle path — this was the one that ran outside perform().
  perform(flow.endParty().effects);
}

// ---- pause ----
// Any player's controller (or the on-screen pause button) can freeze the race;
// the display is authoritative, so it owns `paused` and tells the controllers.
// "New game" routes through returnToLobby (a full reset), so it isn't handled
// here. The verdict AND the five-step order are the walk's
// (ttp_race_pause_json / resume_json); these two only hand in the shell's
// latches and perform.
function pauseRace() {
  perform(flow.pauseRace(session ? session.h : 0, net.flow.handle,
                         { paused, autoPaused, raceEnded }).effects);
}

function resumeRace() {
  perform(flow.resumeRace(session ? session.h : 0, net.flow.handle,
                          { paused, autoPaused, raceEnded }).effects);
}

// The sim is frozen while EITHER pause is set (manual overlay pause OR the
// silent auto-pause), so the two compose: a manual resume while every racer is
// still disconnected keeps the field frozen, and a reconnect during a manual
// pause keeps the overlay's authority. Sync the session's timers to the
// combined state instead of letting each path drive pause()/resume() directly.
function syncSessionFrozen() {
  if (!session) return;
  // What freeze/thaw MEAN — which member ops, in which order, thaw not being
  // freeze reversed — is the plan's (ttp_ui_freeze_plan_json). This walk only
  // performs; an op it cannot perform is a missing capability, same contract
  // as the race-flow walk.
  for (const op of ui.freezePlan(paused, autoPaused, session.paused).ops) {
    switch (op) {
      case 'pause-session': session.pause(); break;
      case 'resume-session': session.resume(); break;
      case 'stop-voices': sfx(audioDecide.stopVoices()); break;
      case 'pause-music': sfx(audioDecide.pauseMusic()); break;
      case 'resume-music': sfx(audioDecide.resumeMusic()); break;
      case 'hold-cars': freezeCars(); break;
      case 'release-cars': freezeCars(false); break;
      default: throw new Error(`freeze op this build cannot perform: ${op}`);
    }
  }
}

// Hold every car where it is, at rest, so nothing keeps spinning its wheels or
// laying rubber while the field is frozen behind an overlay. Two callers: the
// pause overlay, and the finish moment before the AI-only fast-forward runs the
// sim on to the flag (which would otherwise whip the just-finished player's
// chase camera across the track behind the results glass).
function freezeCars(held = true) {
  scene.hold(held);
}

function setPauseOverlay(on) {
  el('pause-overlay').classList.toggle('hidden', !on);
  scene.setCovered('pause', on);
}

// The display's OWN link, from the set-link effect. The overlay is the kit's
// attempt counter made visible, and RECONNECT is the one way out of the gave-up
// state (net.reconnect re-arms the budget before it dials). The auto-pause rule
// is re-asked here because a link that is down reads as every participant gone
// (ttp_net.h's seam): a race must not run blind behind this glass.
function renderLink(link) {
  const on = link.state !== 'connected';
  el('link-overlay').classList.toggle('hidden', !on);
  scene.setCovered('link', on);
  if (on) {
    el('link-heading').textContent = link.state === 'disconnected' ? 'Disconnected' : 'Reconnecting…';
    // Attempt 0 is the heartbeat's unnumbered immediate retry: heading only.
    el('link-status').textContent = (link.state === 'reconnecting' && link.attempt > 0)
      ? `Attempt ${Math.min(link.attempt, link.max)} of ${link.max}` : '';
    const btn = el('link-reconnect');
    btn.classList.toggle('hidden', !link.button);
    if (link.button) btn.focus();
  }
  refreshAutoPause();
}

// ---- audio unlock + the sound hint ----
// Unlock audio on the first real gesture (pointermove is not a user activation,
// so it can't resume a suspended AudioContext — only clicks/keys count).
for (const ev of ['pointerdown', 'keydown']) {
  window.addEventListener(ev, () => { audio.resume(); updateSoundHint(); }, { passive: true });
}
// Until that gesture happens the page is silently muted — surface it, or a solo
// auto-race / an untouched TV reads as "the game has no sound". The pill shows
// while audio is locked and disappears the moment it unlocks; clicking it is a
// gesture, so the window pointerdown listener above does the actual resume.
// Hidden on gallery/test surfaces (their iframes never get gestures) and where
// Web Audio doesn't exist (nothing to unlock).
// The welcome board needs no hint: leaving it takes a click (NEW GAME), which
// IS the unlocking gesture — the pill would nag about a problem already solved.
const _audioSupported = !!(window.AudioContext || window.webkitAudioContext);
if (!_isTestMode && _audioSupported) {
  // Both inputs are events, so no poll: screens change in show() (which calls
  // this) and readiness flips on the context's own statechange, hooked after
  // each unlock gesture (idempotent — resume() reuses the one context).
  updateSoundHint = () => {
    el('sound-hint').classList.toggle('hidden', audio.ready || currentScreen === 'welcome');
    if (audio.ctx) audio.ctx.onstatechange = () => updateSoundHint();
  };
  updateSoundHint();
}

// ---- the buttons the race screen owns ----
el('pause-btn').addEventListener('click', () => { paused ? resumeRace() : pauseRace(); });
el('pause-continue').addEventListener('click', resumeRace);
el('pause-newgame').addEventListener('click', returnToLobby); // mid-race quit — cancels a cup too
el('link-reconnect').addEventListener('click', () => net.reconnect());
// On the results board the same button is "Next race ▸" during a cup
// intermission and "New Game" otherwise (label swapped by showResults). The
// ACTION behind the click is the model's too — label and branch can no longer
// disagree.
el('results-newgame').addEventListener('click', () => {
  if (ui.resultsAction(net.flow.handle) === 'advance') advanceSeriesRace();
  else returnToLobby();
});

// ---- join link → clipboard ----
el('joinbox').addEventListener('click', async () => {
  if (!currentJoinUrl) return;
  showToast(await copyText(currentJoinUrl) ? 'Copied' : 'Copy failed');
});

// Gallery / test mode: any ?scenario=… skips the relay and lets the
// TestHarness drive a single screen from fake data. Normal play connects.
if (_scenario) {
  // Which backdrop each scenario gets (diorama vs the 3D scene) is the
  // harness's call, in ONE place next to the scenarios — see runDisplayScenario.
  const _int = (v, def) => { const n = parseInt(v, 10); return isNaN(n) ? def : n; };
  import('./TestHarness.js').then(({ runDisplayScenario }) => runDisplayScenario(
    {
      scenario: _scenario,
      players: _int(_trackParams.get('players'), 4),
      host: _trackParams.get('host') === null ? null : _int(_trackParams.get('host'), 0),
      picked: _trackParams.get('picked') || false,  // lobby scenario: post-pick chrome ('cup'|'track'|'random'; legacy '1' = cup)
      // ?seed=: the race's item/wander seed. Harness races are otherwise pinned to
      // ONE seed (NativeRaceSession's default), so every take of a preview is the
      // same take — fine for a gallery card, useless for a capture that wants a
      // choice of takes. Naming a seed re-rolls the whole race; the trailer rig
      // scouts seeds this way and then pins the number it liked.
      seed: _trackParams.get('seed') === null ? null : _int(_trackParams.get('seed'), 1),
      forceItem: _qForceItem   // ?item=: the live race scenarios roll it as a launch does
    },
    // `built` is the track catalogue as entries — the chained-start preview is
    // the one scenario that shows a SECOND circuit, so it needs to name one.
    { scene, track, scenePromise, built }
  ));
} else if (_isDebugSolo) {
  // DEBUG ?solo=1: one local keyboard player on the main display, no relay. The
  // module seats a synthetic human in net.flow and feeds the keyboard through the
  // normal engine input path, so the whole race lifecycle runs unchanged. Booting
  // through the lobby (not the test harness) keeps that path identical to live play.
  show('lobby');
  renderRoster(0, null);
  updateBackdrop();
  import('./DebugSolo.js').then(({ DebugSolo }) => {
    debugSolo = new DebugSolo({
      net, scenePromise,
      startRace, returnToLobby,
      defaultTrackId: selectedTrackId || TRACK_LIST[0].id,
      carIndex: _soloCar,
    });
    window.__debugSolo = debugSolo;
    debugSolo.start();
  });
} else {
  // NEW GAME — reveal the (already-connecting) lobby. The listener and the
  // pre-boot half of the handshake live at the top of the file; here the click
  // becomes the real reveal, adding what only the booted engine can do: the
  // history entry, the sound hint, the backdrop. The audio unlock rides the
  // window pointerdown listener above (this same click trips it; the explicit
  // resume() just makes the intent readable).
  newGameClick = () => {
    enterFullscreen();
    audio.resume();
    show('lobby');
    updateBackdrop(); // a pick made while on the title board reveals its preview now
  };
  show('welcome');
  // The caught-click replay runs IMMEDIATELY after show('welcome'), before
  // anything that forces a style recalc: if the lobby's display:none from
  // show('welcome') were committed between the two, re-showing it would restart
  // every entrance animation in it — the already-visible chrome re-slapping is
  // what a mid-boot click must NOT cause.
  if (newGameClicked) newGameClick();
  renderRoster(0, null); // paint the open-seat placeholders now, so the lobby reveal is complete
  updateBackdrop();       // diorama until the host picks a track (then the 3D preview)
  net.start(); // warms the room BEHIND the welcome board (the device chooser, where it shows, was answered before the boot)

  // Browser back: one level up the SCREEN_ORDER stack. WHAT that means is
  // uiModel's back table, which reads the two race latches as well as the
  // screen (a live race freezes behind the pause overlay, whose own "New game"
  // is the way out; the overlay thaws; a FINISHED race retreats; lobby → end
  // the party, with a fresh room warming behind the title board; welcome is the
  // root and swallows it). Only the History API traversal is here — the plan's
  // non-goal, and the reason this handler owns the two show()-coordination
  // flags: while it runs, show()'s backward steps must not history.back() again
  // (the browser already popped), and our own compensating back() must be
  // swallowed.
  //
  // FREEZING IS NOT NAVIGATING, and the browser has already popped the entry by
  // the time we know that — so those two answers push one back. Without it the
  // stack sits one level under the board, and the NEXT back would leave the
  // party from a live race. (pushState fires no popstate, so nothing to
  // suppress.)
  const stay = (act) => () => { history.pushState({ screen: currentScreen }, ''); act(); };
  const BACK_ACTION = {
    'return-to-lobby': returnToLobby,
    'end-party': endParty,
    'pause-race': stay(pauseRace),
    'resume-race': stay(resumeRace),
  };
  window.addEventListener('popstate', (e) => {
    if (suppressPopstate) { suppressPopstate = false; return; }
    if (closeTrailer(true)) return;   // the trailer's own entry: back closes it, nothing more
    const act = BACK_ACTION[ui.backEffect(currentScreen, paused, raceEnded)];
    if (!act) {
      // Forward-nav (or a stale reloaded entry) landed ahead of the UI — the
      // welcome board is the root, so swallow the entry instead of acting.
      if (e.state && (e.state.screen || e.state.trailer)) { suppressPopstate = true; history.back(); }
      return;
    }
    popstateNavigating = true;
    act();
    popstateNavigating = false;
  });
}
// ---- The window.__* automation surface (E2E + console debugging) ----
// The ONE sanctioned reach into this module's internals: the E2E suite drives the
// real display flow through these globals, and ?solo/console poking reads them (e.g.
// tune music by ear via __audio). Everything is assigned HERE, in one block, so the
// surface is auditable at a glance — with four exceptions that track runtime state
// where it changes: __engine (per-race, in startRace), __track (re-pointed in
// selectTrack), __debugSolo (lazy ?solo loader), __deviceChoicePending (boot flow).
// E2E may also SET timing overrides read elsewhere: __countdownSeconds,
// __intermissionMs, __abandonGraceMs.
window.__net = net; window.__scene = scene; window.__startRace = startRace; window.__track = track; window.__audio = audio; window.__audioDecide = audioDecide;
window.__series = () => flow.seriesState(net.flow.handle); // the room's series state (null outside a cup)
window.__session = () => session; window.__lobbyDemo = lobbyDemo; window.__wakeLock = wakeLock;
window.__sceneReady = scenePromise; // awaited by E2E before starting a race (startRace gates on sceneReady)
window.__stripSpeed = _nativeSim.debugStripSpeed; // the strip's speed ceiling, live (stripTuner.js's slow-down slider)
// Perf HUD (render/PerfHud.js). show()/hide() arm it without a reload, and
// sample() hands back the same numbers it prints — which is how a scripted GPU
// budget sweep across the catalogue reads a track: show(), race it, sample().
window.__perf = scene.perf;
// The bound biome ABI (shared/biomes.js). Here for the ASSET GALLERY, which
// hosts this page in a frame and draws its own biome picker and legend from it:
// reaching into the frame costs nothing, where importing the module in the
// parent would stand up a second wasm instance to read two lists.
window.__biomes = _biomes;

// Debug settings (faint gear, bottom-left): interactive editor for this
// page's query params — edits reload the page so each param takes effect
// through its normal boot path above. Lazy import: dev aid, not boot-critical;
// it waits for the scene, because the camera sliders read their defaults off
// the renderer. The field list is debugFields.js.
Promise.all([import('../shared/debugPanel.js'), import('./debugFields.js'), sceneBooted])
  .then(([{ initDebugPanel }, { displayDebugFields }]) => initDebugPanel(
    displayDebugFields({
      maxPlayers: MAX_PLAYERS, carNames: window.CAR_NAMES || [], trackList: TRACK_LIST, itemIds: ITEM_IDS,
      biomeNames: _biomes.names, scene, sim: _nativeSim
    }),
    { title: 'Display' }
  ));
