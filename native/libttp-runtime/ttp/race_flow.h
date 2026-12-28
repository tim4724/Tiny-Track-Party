// race_flow — the display's RACE ORCHESTRATION, in C++.
//
// This is public/display/raceFlow.js, ported. The state machine main.js used to
// run inline: starting a race, launching one, the countdown beats, the finish,
// the cup chain, the return to the lobby, and the four roster-driven repairs
// that ride alongside it (forfeit, rekey, auto-pause, standings).
//
// ui_model.h is the sibling that took the PREDICATES — allRacersReady, canPause,
// raceFlow, autoPause. This is the machine that calls them in order, and the
// ORDER is what it exists to hold. Four constraints in it are load-bearing and
// none of them type-checks:
//
//   * COUNTDOWN is published only AFTER the session exists, because the
//     statechange republishes the room snapshot and each player's `inRace` is
//     read from the live session. Flip first and every racer's phone briefly
//     says "you're in the next race".
//   * the post-GO auto-pause re-check is DEFERRED off the launch stack, because
//     it runs inside the session update and its no-seats-left branch tears the
//     session down underneath the caller.
//   * cup points are banked BEFORE the final board is broadcast, because the
//     board carries this race's gains.
//   * the session is disposed BEFORE the flow flips to LOBBY, because that
//     transition sweeps held disconnected seats and would otherwise race an
//     endRace on the way out.
//
// So nothing here returns a verdict for a shell to sequence. Every entry point
// returns an ORDERED LIST OF EFFECTS, and a shell's whole job is to walk it and
// perform each op. The order is then DATA — recorded in a corpus, replayed on
// every leg — rather than prose a second shell re-derives and gets subtly wrong.
//
// PURE, on the same terms as ui_model.h: no DOM, no clock, no RNG, no handles.
// An effect NAMES a timer to arm; it never holds one. The three things this
// layer cannot compute arrive as inputs — the per-race `seed` (the shell's page
// RNG), `nowMs`, and `draws` pulled from the shell's shuffle bag (which stays
// JS on purpose: page RNG, not sim state).
//
// CATALOGUE-AGNOSTIC, like ui_model.cc. The persona table, the car-stats rows
// and the cup list arrive per call rather than being reached for, which is what
// lets the corpus carry a synthetic world and keeps a new track — or a persona
// retune — from being a corpus re-record. It is also what lets the WEB shell
// pass ttp::AI_PERSONALITIES straight through from libttp-sim instead of
// keeping the second copy public/display/aiPersonas.js used to be.
//
// CONFORMANCE. tests/fixtures/raceflow-corpus.jsonl was recorded off the live
// raceFlow.js before this file existed, and its JS-parity claim now lives in git
// history: baking the three launch flags in (below) re-recorded every launch and
// podium line, which DEMOTES the fixture to class 2 — regression evidence, not
// cross-implementation evidence (tests/fixtures/traces/README.md).
// runtimetest/raceflow_check.cc still replays every step of it — `out` AND the
// shell state its driver threads — through this header on all four legs, and an
// UNEXPLAINED disagreement is still a bug HERE: the fixture moves only on a
// deliberate, green-first, diff-read re-record (root rule 4).
//
// WHAT IS DELIBERATELY NOT HERE. The performing (sockets, timers, the History
// API, the AudioContext, scene objects), and — for the reason the plan gives
// each — the shuffle BAG itself, the host's mode pick, LobbyDemo, and the
// back-stack traversal.
//
// FLOATING POINT. Everything is double, matching JS Number. The only arithmetic
// that can round is `colorIndex % carCount` (std::fmod, JS's % exactly) and the
// bot seed's `>>> 0` (a uint32 truncation, spelled out in seedForBot). No
// transcendental appears here, and one showing up would mean something is wrong.
#pragma once

#include <string>
#include <vector>

#include "ttp/canonical.h"
#include "ttp/scalar_id.h"
#include "ttp/ui_model.h"

namespace ttp {
namespace rt {
namespace race {

using Id = ScalarId;
using ui::OptNum;
using ui::OptStr;
using ui::RoomState;

// ---- the ops ----------------------------------------------------------------
// One enum entry per effect the layer can emit. `key()` gives the wire spelling
// the corpus recorded and a shell dispatches on; the two must stay in step and
// raceflow_check pins every one of them.
enum class Op {
  STOP_LOBBY_DEMO, SET_FIELD, CLEAR_ITEM_CACHE, SHOW_SCREEN,
  HIDE_RESULTS, SET_RACE_FLAGS, SET_PAUSE_OVERLAY, SET_PAUSE_BUTTON,
  REVEAL_CHROME, HOLD_CHROME, RESET_SCENE_CARS, CREATE_SESSION, TRANSITION,
  BIND_SESSION, PAINT_HUD, START_COUNTDOWN, SHOW_COUNTDOWN,
  BROADCAST_COUNTDOWN, REFRESH_AUTO_PAUSE, START_MUSIC, STOP_MUSIC,
  STOP_VOICES, ITEM_PICKUP, ITEM_READY,
  BROADCAST_STANDINGS, APPLY_RACE_POINTS, ARM_RESULTS, SHOW_RESULTS,
  ARM_INTERMISSION, CLEAR_INTERMISSION, SERIES_ADVANCE,
  CLEAR_SERIES, SET_TRACK_FROM_SERIES, SET_TRACK, DISPOSE_SESSION,
  CLEAR_FIELD, FADE_TO_LOBBY, REMOVE_SCENE_CAR, STOP_CAR_AUDIO, SYNC_STATE,
  SERIES_REKEY, REKEY_SCENE_CAR, REKEY_FIELD, SET_AUTO_PAUSED, SYNC_FROZEN,
  RETURN_TO_LOBBY, CLOSE_ROOM, CLEAR_PICK, RENDER_LOBBY_PICK,
  REFRESH_LOBBY_DEMO, UPDATE_BACKDROP, PERSIST_PROGRESSION
};
// One past the last op — the vocabulary export walks [0, OP_COUNT) and a new
// op joins it by construction. Keep PERSIST_PROGRESSION the last enumerator or
// move this with it.
inline constexpr int OP_COUNT = static_cast<int>(Op::PERSIST_PROGRESSION) + 1;
const char* key(Op op);

// ---- the pieces an effect carries -------------------------------------------

// A persona row. `name` is display identity; the two knobs are the sim's.
struct Persona {
  std::string name;
  double caution = 1.0;
  double laneBias = 0.0;
};

// One CPU seat: which livery, which model, which persona, and the stats row
// that model resolves to. `stats` is an OPAQUE pass-through — the layer never
// reads inside it, which is what keeps the stat table out of this library.
struct CpuSeat {
  int n = 0;
  Persona persona;
  int colorIndex = 0;
  int carIndex = 0;
  Value stats = Value::Null();
};

// The skin a CPU's car RACES in: none (car_skins.h kSkinBare), so a printed car
// on the track is a player's. The lobby's wear random ones (demoSeed). A player who never picked wears the car's own (0).
inline constexpr int CPU_SKIN = -1;

// One grid entry. `carIndex` keeps JS null distinct from 0 (a player who never
// picked drives car 0 but is not the same input as one who picked it).
struct FieldEntry {
  Id peerIndex;
  std::string name;
  int colorIndex = 0;
  OptNum carIndex;
  int skinIndex = 0;
  Value stats = Value::Null();
  bool ai = false;
};

// A bot as the wasm takes it.
//
// `player` is the AUTOPILOT MARKER, and it is the one field that does not
// describe how the car drives. A spec carrying it names a seat that is still a
// PLAYER — it counts as a participant, it grids with the humans, it keeps its
// split-screen cell and it is not in `aiIds` — and that also carries a
// controller, so the sim drives it instead of a phone. Default false, so no
// existing launch changes and no recorded effect list gains a key
// (ttp_race.cc's writer emits it only when set).
//
// It exists because a bench, a screenshot and an attract race all need a field
// that DRIVES without a room full of phones, and the alternative every shell
// reached for — spec every seat as a bot — files the players under `bots`, and
// then the session has no participants left and tears the race down a second
// after it starts.
struct BotSpec {
  Id peerIndex;
  double caution = 1.0;
  double laneBias = 0.0;
  // ttp::AI_TIER_SKILL for the race's cup; 1 = the full bot. Emitted only when
  // below 1, so a launch at full skill keeps its recorded bots array.
  double skill = 1.0;
  // The seat's share of the cup's mistake rate (ttp::aiSeatMistakes); likewise
  // emitted only when above 1.
  double mistakes = 1.0;
  double seed = 0;   // already >>>0'd; double so it round-trips as a JS Number
  bool player = false;
};

// A car as the renderer takes it.
struct SceneCar {
  Id id;
  int colorIndex = 0;
  std::string name;
  bool cell = false;
  OptNum carIndex;
  int skinIndex = 0;
};

// ---- an effect ---------------------------------------------------------------
// One tagged record. Only the fields an op names are meaningful; the rest keep
// their defaults and the marshaller does not emit them. It is a flat struct
// rather than a variant because a C ABI has to spell it out anyway, and a
// tvOS/Android shell switching on `op` reads this more easily than a visitor.
struct Effect {
  Op op = Op::SYNC_STATE;

  double num = 0;         // create-session's seed | n | ms | seconds
  double deadline = 0;    // arm-intermission — when the auto-advance fires
  bool on = false;        // set-pause-overlay/set-auto-paused
  bool shown = false;     // set-pause-button
  bool over = false;      // broadcast-standings
  bool deferred = false;  // refresh-auto-pause — see the header
  bool go = false;        // show-countdown: this beat is GO!
  bool slap = false;      // show-countdown: re-slap the numeral
  // show-countdown: the cup line under the lights (countdownTick), "" outside
  // a cup. cupRaceOf is unread when the key is "race".
  std::string cupRaceKey;
  double cupRace = 0, cupRaceOf = 0;
  bool placeTrack = false;  // fade-to-lobby

  // set-race-flags
  bool paused = false, autoPaused = false, raceEnded = false;

  std::string str;        // screen | to | trackId | item
  OptStr forceItem;       // create-session, null when there is no ?item override

  Id id, id2;             // item-pickup/item-ready/remove/stop-car-audio; rekey pairs

  std::vector<SceneCar> cars;      // reset-scene-cars
  std::vector<FieldEntry> field;   // set-field
  std::vector<BotSpec> bots;       // set-field, create-session
  std::vector<Id> aiIds;           // set-field
};

using Effects = std::vector<Effect>;

// ---- the CPU field -----------------------------------------------------------

// carStats' wrap-and-default rule, which is a rule and not a lookup: a null,
// undefined or NaN carIndex is car 0, and anything else wraps into range (the
// modulo is applied twice so a negative index lands positive, exactly as
// protocol.js does it). Returns Null when the table is empty.
Value carStatsAt(const std::vector<Value>& table, const OptNum& carIndex);

// The lowest livery slot not already taken, or 0 when none is. RoomFlow owns
// this rule for seats; the CPU fill needs the same one and must not grow a
// second spelling of it.
int lowestFreeSlot(const std::vector<int>& used, int count);

// The world the field rules are resolved against. Passed per call, never held.
struct FieldWorld {
  // 0, not a plausible 4: an UNCONFIGURED world must produce an empty field
  // (the ttp_race.h contract "the CPU fill seats nobody"), never a
  // real-looking all-CPU grid a shell could race without noticing its boot
  // never ran.
  int fieldSize = 0;
  int carCount = 0;
  int colorCount = 0;
  std::vector<Persona> personas;
  std::vector<Value> carStats;
  OptNum botCap;               // the ?bots=<n> debug cap; None = fill the grid
  // The CPU fill's skill for THIS race — resolved per launch from the track's
  // cup by the caller, so this layer stays catalogue-agnostic. Player seats
  // under autopilot keep 1.
  double botSkill = 1.0;
  // ...and how much more often its last seat runs wide (CupDef::botMistakes,
  // spread over the seats by ttp::aiSeatMistakes), resolved the same way.
  double botMistakes = 1.0;
  // Deals the CPU fill a random car and persona each, no model twice and none a
  // player drives while the roster has others (buildField). Set by the
  // live launch to a seed that holds for a whole cup, so a bot keeps its name
  // and car across the series; 0 keeps the fixed colour/table order the bench,
  // the lobby demo and the corpora read.
  double fieldSeed = 0;
  // Deals the attract field's CPU cars a printed skin each (buildDemoField);
  // 0 leaves them bare. Set by the live lobby and never by a race, where a
  // printed car is a player's.
  double demoSeed = 0;
  std::string aiPrefix = "ai-";
};

// A connected human, as the roster hands them over.
struct Human {
  Id peerIndex;
  std::string name;
  int colorIndex = 0;
  OptNum carIndex;
  int skinIndex = 0;
};

// CPU seats that top a human roster up to fieldSize. Each gets the lowest free
// livery, the model that livery slot maps to (what the renderer already drew
// when carIndex was omitted) + its stats, and a persona cycled by CPU index.
// That is the FIXED order; buildField re-deals car and persona when
// FieldWorld::fieldSeed is set.
std::vector<CpuSeat> cpuSeats(const std::vector<Human>& humans, const FieldWorld& w);

// The race field: the connected humans plus AI racers topping the grid up to
// fieldSize. AI get string ids ("ai-0"…) that never collide with the integer
// phone slots.
struct BuiltField {
  std::vector<FieldEntry> field;
  std::vector<BotSpec> bots;
  std::vector<Id> aiIds;
};
BuiltField buildField(const std::vector<Human>& humans, double seed, const FieldWorld& w);

// The BENCH ROSTER: `n` player seats for a field nobody joined — a perf run, a
// screenshot, an attract race. Names, liveries, cars and skins are decided HERE, once,
// because three shells photographing the same screen side by side must differ
// in the UI under inspection and in nothing else (the tvOS harness picked its
// own names and every comparison since carried that as noise).
//
// peerIndex is the seat number, so a bench roster and a real lobby's first `n`
// players are the same ids — which is what lets the bench exercise the scalar-id
// path a shell actually ships.
std::vector<Human> benchPlayers(int n, const FieldWorld& w);

// The attract field: a full grid of cars, each in a SLOT of its own, with ids by grid slot
// ("demo-<slot>") and persona by slot so they spread across the whole field;
// each CPU takes that persona's name so its HUD name matches how it drives.
// Humans keep their own name but still drive on a persona — no phones steer
// here — and `player` is what tells their cars from the fill.
//
// A player's slot comes from their SEAT, never from what they picked, so a new
// colour or model re-dresses the car they are already watching instead of
// moving them into another one. A CPU slot keeps its model and wears its own
// livery, or the lowest free one while a player has that. The ids are by slot
// too, so a join or a leave re-dresses cars in the running demo instead of
// restarting it. A field that does change shape (a bot cap) still changes the
// id set.
struct DemoEntry {
  std::string id;
  std::string name;
  int colorIndex = 0;
  OptNum carIndex;
  int skinIndex = 0;
  Value stats = Value::Null();
  Persona persona;
  bool player = false;
};
std::vector<DemoEntry> buildDemoField(const std::vector<Human>& humans, const FieldWorld& w);

// Cheap signature of what the demo renders, so a refresh can skip a no-op
// rebuild. Track + each car's id/livery/model/player; a rename alone won't
// re-grid.
std::string demoSig(const std::vector<DemoEntry>& field, const std::string& trackId);

// How long an EMPTY lobby previews one circuit before the attract race moves
// on to another. The shells count only the time the lobby is on screen, so the
// welcome board never pays a scene build nobody sees.
inline constexpr double DEMO_ROTATE_MS = 90000;

// Whether the EMPTY lobby's catalogue tour moves on. Once a phone is seated
// (a dropped seat still counts) that tour holds, and a pick ends it. A picked
// cup, card or tour is a different walk — previewCardNext — which advances
// on the leader's lap and does not ask this.
bool demoRotates(double shownMs, bool anySeated, bool hasPick);

// The next circuit on a picked preview card. `trackId` empty means stay.
// `previewIndex` disambiguates a card that names the same circuit twice
// (an endless refill's deck contains the race just shown): it is used when
// it is in range and names `current`, otherwise the first match. A card of
// one circuit never advances. A lap of 2 or more on a longer card steps to
// (index + 1) mod size, even when that id equals `current`. An id that is
// not on the card snaps to card[0] once the lap is due, and stays otherwise.
struct PreviewStep {
  std::string trackId;
  int index = 0;
};
PreviewStep previewCardNext(const std::vector<std::string>& card,
                            const std::string& current, double leaderLap,
                            int previewIndex);

// A LOBBY PICK THAT MOVES THE PREVIEW TO ANOTHER TRACK: build now, or wait for
// the picks to settle? A build blocks a TV's main thread (~0.85 s on a Fire TV
// Stick) and every relay frame queues behind it, so a host flicking through
// cups must not pay one build per pick. A LONE pick builds at once (0); a pick
// that follows another within PREVIEW_SETTLE_MS waits that long with no further
// move (a trailing debounce: each one restarts the wait, and the burst builds
// once more, for its last pick).
//
// THE END OF THE LAST BUILD COUNTS AS A PICK. The picks a host makes during a
// blocking build are handled only once it returns, bunched together, each long
// after the pick that started it: measured from that pick alone the first of
// them reads as lone and builds again, and so on down the queue — a build per
// pick, which is the freeze this exists to prevent. Measured from the build's
// end they read as the burst they are. What it costs is that ANY pick inside the
// window after a build waits it out: on a box whose build is near a second (the
// Fire TV Stick), a host picking about once a second waits on every pick after
// the first, as every pick did before the lone-pick rule.
//
//   nowMs         the shell's monotonic clock
//   lastAskMs     when the previous track move was asked for (-inf: never)
//   lastBuildMs   when the last scene build returned (-inf: never)
//   -> 0 to build now, else how long to wait before building
inline constexpr double PREVIEW_SETTLE_MS = 400;
double previewMoveWaitMs(double nowMs, double lastAskMs, double lastBuildMs);

// ---- the series behind a start ----------------------------------------------

// The lobby card's cup row, shared rather than mirrored — this layer reads
// only id/name/tracks, and ui::Cup's extra `color` is a picker concern it
// never touches.
using Cup = ui::Cup;

// What Start commits to, as a DESCRIPTOR the shell hands to CupSeries — never a
// series object, because constructing one is the shell's job and this layer
// holds no handles.
enum class SeriesKind { NONE, CUP, RANDOM_ENDLESS, RANDOM_CARD };
const char* key(SeriesKind k);

struct SeriesPlan {
  SeriesKind kind = SeriesKind::NONE;
  std::string cupId;
  std::string cupName;
  std::vector<std::string> tracks;
};
struct SeriesForStart {
  bool has = false;          // false spells JS null
  SeriesPlan series;
  int drawsUsed = 0;         // how many bag draws a rule actually consumed
};

struct StartInput {
  RoomState roomState = RoomState::LOBBY;
  bool sceneReady = false;
  OptStr selectedTrackId;
  std::vector<Human> players;
  std::string mode;
  OptStr cupId;
  std::string trackId;
  double randomRaces = 0;
  std::vector<Cup> cups;
  std::vector<std::string> draws;
};

// How many bag draws a start with these settings WOULD consume, deciding
// nothing and taking none. It exists because a draw cannot be put back: a shell
// that pre-draws for startRace and is then told "no-players" has advanced the
// shuffle for a race that never happened.
int drawsNeeded(const std::string& mode, double randomRaces);

// The same question for a lobby return: only the random family (random, and
// the tour, whose draw the walk restricts to the first cup) re-rolls its pick
// on the way back (returnToLobby's trackSwap), so only those modes spend a draw.
int returnDrawsNeeded(const std::string& mode);

SeriesForStart seriesForStart(const std::string& mode, const OptStr& cupId,
                              const std::string& trackId, double randomRaces,
                              const std::vector<Cup>& cups,
                              const std::vector<std::string>& draws);

// ---- start / launch ----------------------------------------------------------

enum class StartAction { NONE, LAUNCH };
enum class StartReason { NONE, ROOM_STATE, SCENE, NO_TRACK, NO_PLAYERS };
const char* key(StartAction a);
const char* key(StartReason r);

struct StartResult {
  StartAction action = StartAction::NONE;
  StartReason reason = StartReason::NONE;
  SeriesForStart series;
  int drawsUsed = 0;
};

// The START_GAME go/no-go. The host's button is only enabled once every other
// player is ready; re-checked here so a stale or forged START_GAME cannot jump
// the lobby. The readiness rule itself stays ui_model's.
StartResult startRace(const StartInput& in);

struct LaunchInput {
  std::vector<Human> players;
  double seed = 0;
  std::string trackId;
  double countdownSeconds = 3;
  OptStr forceItem;
  FieldWorld world;
  // Grid order. The field array IS the grid — index 0 is pole (the session
  // seats cars in field order) — and it is reordered AFTER the fill by the
  // GAME'S ONE RULE, which has no off switch: HUMANS START AT THE BACK, behind
  // the CPU field. `gridOrder`, when non-empty, is the previous race's finish
  // order and wins outright over it (a chained series race); ids it does not
  // name — a mid-series joiner, a fresh fill bot — fall to the back-of-grid
  // rule. An empty gridOrder is a first race, where the rule is the whole
  // ordering.
  std::vector<Id> gridOrder;
  // Give every PLAYER seat a controller too (BotSpec::player) — the bench, the
  // attract race and the screenshot harnesses, where nobody is holding a phone.
  // The field is otherwise identical to a real launch's: same fill, same grid
  // rule, same cells, same ids. Only the source of the steering changes.
  //
  // THE ONE FLAG LEFT, and it cannot be baked in the way the grid and countdown
  // rules were: it is not what a shipping race does — a real party steers from
  // phones — and ttp_race_autopilot_players() sets a runtime latch the live
  // launch path reads, so OFF is a state the shipping build reaches.
  bool autopilotPlayers = false;
};
struct LaunchResult {
  Effects effects;
  // The launch's tail: `start-countdown` alone, held until countdownReady()
  // says the scene has stopped assembling. THE COUNTDOWN DOES NOT START ON A
  // SCENE THAT IS STILL ASSEMBLING ITSELF — see countdownReady for what the
  // wait is actually for. A second list rather than a marker op in the first,
  // because a walk is performed whole: a shell that had to suspend halfway
  // through one would be sequencing the launch itself, which is the thing this
  // layer exists to stop.
  Effects countdownEffects;
  std::vector<FieldEntry> field;
  std::vector<Id> aiIds;
  std::vector<BotSpec> bots;
};

// The actual race launch, shared by the lobby start and the series chain.
// THE ORDER OF THE EFFECTS IS THE CONTRACT — read this file's header first.
LaunchResult launchRace(const LaunchInput& in);

// ---- the countdown gate ------------------------------------------------------
//
// A SCENE'S FIRST SECONDS ARE NOT ITS COST, and the countdown used to be spent
// paying them. `reset-scene-cars` starts a full build and `start-countdown` is
// eleven ops later in the same walk, so "3, 2, 1" ran while the thread was still
// meshing — and a build RETURNING is not the end of it either. render_scale.h's
// kScaleSceneGraceSec records the measurement: on an A10X a solo race presented
// at 7-25 fps for the first ~2.6 s after the build returned, because staging
// keeps costing in shader compiles, first uploads and the shadow bake, all of
// which are paid by DRAWING the scene rather than by building it.
//
// So the wait is for FRAMES, not for the build, and the same seconds now buy
// something: they are also what lets the render-scale rule reach a verdict on
// the race's own cost (four cells, not the lobby's one) before anybody is
// driving. What is on screen meanwhile is the grid, already dressed and framed
// — the launch places the cars and paints the HUD before this gate.
//
// STEADINESS, NOT SPEED, is the test, and it has to be: a 4-cell race on the
// reference Android box costs well over one budget per frame and always will, so
// a rule that waited for frames INSIDE budget would wait forever there and mean
// nothing. What separates assembly from racing is DISPERSION — a 300 ms compile
// stall sits next to 20 ms frames, and once the scene is warm the spread
// collapses. p95 over p50 is that, off the window ttp_perf.h is already keeping
// (every shell resets it on a build, so the window IS this scene's).
//
// IT MUST BE THE PRESENT SERIES, never the loop's. perf_stats.h's Readout
// carries both and says why they diverge: a CADisplayLink and a Choreographer
// fire every vsync whatever the last frame did, so on the two TV shells `frame`
// is a flat vsync period all the way through the worst of the assembly and would
// report a stalling box as perfectly settled. The seam that feeds this passes
// `present`, which is the same series the render-scale rule steers off.
//
// Cheap hardware therefore pays nothing: a Mac clears the gate on the first fold
// and the launch looks exactly as it did.
//
// A SHELL THAT IS NOT MEASURING IS NOT A SLOW ONE, and `measuring` is the fact
// that separates them. An empty window looks identical either way, and the two
// answers are opposites: a scene whose first frames have not landed yet must
// wait, while a surface that will never feed the monitor has no evidence coming
// and must not sit out the backstop on every start. The web turns instrumenting
// off under automation and under a pinned ?dpr= (the E2E suite, the trailer, an
// A/B) precisely so the GPU timer cannot perturb what those runs measure.
inline constexpr int kSceneWarmMinFrames = 12;      // under this a fold is noise
inline constexpr double kSceneWarmSpread = 1.6;     // p95/p50 at or below this is settled
// THE BACKSTOP, and it is not a tuning knob: a scene that never settles, or a
// build that never returns (a hung asset fetch), must still start the race. Long
// enough that a slow box gets its warm-up, short enough that a party never reads
// it as a hang.
inline constexpr double kSceneWarmCapMs = 4000.0;

// May the deferred countdown start? `frames`, `p50Ms` and `p95Ms` are the frame
// window's, `sinceLaunchMs` the shell's clock since the launch walk. Pure: the
// facts arrive, nothing is reached for.
//
// NEVER WHILE THE RACE IS PAUSED, and that outranks the backstop: a launch
// paused inside the gate would otherwise count 3 under the Paused board. The
// backstop's clock keeps running through the pause — the pause already explains
// the wait, and the scene went on assembling under it — so the first unpaused
// ask past the cap goes at once.
bool countdownReady(bool paused, bool sceneBuilt, bool measuring, int frames,
                    double p50Ms, double p95Ms, double sinceLaunchMs);

// One countdown beat. n > 0 is "3/2/1", n === 0 is "GO!", n < 0 is banner-gone.
// The n<0 beat clears the LOCAL banner only and is never broadcast: the phones'
// COUNTDOWN handler flips them onto the drive HUD, so a race that ends within a
// second of GO would otherwise have this trailing beat land after the final
// standings and yank their results board back to the wheel.
//
// `cup` is the series this race belongs to, null outside one. It puts the cup
// line under the lights on every show-countdown beat (Effect::cupRaceKey), so
// the couch knows which race of the cup is starting: "race_of" (race 2 of 4),
// "final_race" on a cup's last race, and "race" for an endless series, which
// has no "of N" — the results board's subtitle follows the same rule.
struct CupRace {
  bool endless = false;
  double raceIndex = 0;   // 0-based
  double raceCount = 0;   // unread when endless
};
Effects countdownTick(double n, const CupRace* cup = nullptr);

// The "GO!" beat: physics are live and the banner is still up.
Effects raceStart(const std::string& trackId, bool audioReady);

// ---- the finish --------------------------------------------------------------

// A race event, filtered to what the shell must do about it. No audio: a
// pickup, a banana, a spin and a lap chime are decided into sound inside the
// wasm as the sim fires them, and no world visual: a rocket's fireball, like
// everything else in the scene, is read off the sim by the frame builder
// (Game::detonations). `fastForwarding` silences the HUD's roulette for the
// same reason it silences the sound — the burst is skipping, not racing.
struct RaceEvent {
  bool present = false;
  std::string type;
  Id id;
  std::string item;
  bool finished = false;
};
Effects raceEvent(const RaceEvent& e, bool fastForwarding, bool humansAllDone);

// THE FINISH FLOURISH. The sim raises the last car's finish and raceOver in ONE
// update, so a board shown the moment every human is home lands on the same
// frame the flag does: the finisher never sees the place card their own cell
// just earned, and a race that was being driven a moment ago is replaced
// mid-breath. So the flag paints the cards and the race KEEPS RUNNING for this
// long — the field still moving, finished cars on the sim's own victory-lap
// autopilot — and only then does it end and the board arrive.
//
// A DURATION, not a budget: nothing waits on it and no phone is told about it,
// which is why it is emitted from here rather than passed in the way the
// intermission is. Long enough to read your own place, short enough that a
// party never feels stalled.
inline constexpr double FINISH_FLOURISH_MS = 3000;

// THE FLAG: every human is home. The cards go up and the phones are handed the
// standings — the people holding them are out of control the moment they cross,
// so there is nothing left to spoil — and the race is told to keep running.
// The arm-results timer starts scoring while the field keeps moving.
Effects flagRace();

struct EndRaceInput {
  bool hasSeries = false;
  bool seriesFinished = false;
  double intermissionMs = 0;
  double nowMs = 0;
};
// The flourish is over. NOW the race is decided (the shell resolves the cars
// still running while the field coasts on ttp_coast), the
// cup banks its points, the board goes up, and, mid-cup, the intermission
// clock starts, measured from here so a chained race gets its full budget
// rather than the flourish eating into it.
Effects endRace(const EndRaceInput& in);

// ---- the cup chain -----------------------------------------------------------

enum class AdvanceAction { NONE, RETURN_TO_LOBBY, ADVANCE };
const char* key(AdvanceAction a);

struct AdvanceInput {
  RoomState roomState = RoomState::LOBBY;
  bool hasSeries = false;
  bool seriesFinished = false;
  bool sceneReady = false;
  std::vector<Human> players;
};
struct AdvanceResult {
  AdvanceAction action = AdvanceAction::NONE;
  Effects effects;
};
// Chain into the cup's next race straight from the intermission (RESULTS →
// COUNTDOWN, no lobby in between). startRace's LOBBY guard stays intact, so
// nothing else can skip an intermission. The shell runs launchRace() next.
AdvanceResult advanceSeriesRace(const AdvanceInput& in);

// Which circuit to mesh under a settled board, so the advance finds it standing;
// none when nothing is owed. A read and not an effect: one fact orders nothing,
// and only the shell knows when its board has settled.
struct PrepareInput {
  RoomState roomState = RoomState::LOBBY;
  bool seriesFinished = false;
  std::string nextTrackId;    // "" = no series, or no next race queued
  std::string sceneTrackId;   // the circuit whose scene is standing
  bool sceneBuilt = false;
};
OptStr prepareNext(const PrepareInput& in);

// ---- the way out -------------------------------------------------------------

enum class ReturnAction { NONE, RETURN };
const char* key(ReturnAction a);

struct ReturnInput {
  RoomState roomState = RoomState::LOBBY;
  std::string mode;
  OptStr cupId;
  OptStr trackId;
  std::vector<Cup> cups;
  std::vector<std::string> draws;
};
struct ReturnResult {
  ReturnAction action = ReturnAction::NONE;
  Effects effects;
  OptStr trackSwap;
  int drawsUsed = 0;
};
// Back to the lobby, from anywhere. Every exit route cancels a running cup.
// `trackSwap` re-aims the pick for the next lobby: random re-rolls every visit,
// a cup rewinds to its race 1.
ReturnResult returnToLobby(const ReturnInput& in);

// Ending the PARTY, not just the race: the ordered teardown AFTER the shell's
// own returnToLobby() call (which owns the race half and the draw protocol).
// Was the one lifecycle path written outside the effect walk.
Effects endParty();

// The manual overlay pause and its resume, as walks. The verdicts are
// ui_model's (canPause/canResume, called here); the ORDER is the contract —
// flag first, then the freeze sync, the republish, the overlay, the chrome.
// autoPaused/raceEnded pass through untouched: this walk owns neither.
enum class PauseAction { NONE, PAUSE, RESUME };
const char* key(PauseAction a);
struct PauseInput {
  bool hasSession = false;
  bool paused = false;
  bool autoPaused = false;
  bool raceEnded = false;
  RoomState roomState = RoomState::LOBBY;  // read by the pause verdict only
};
struct PauseResult {
  PauseAction action = PauseAction::NONE;
  Effects effects;
};
PauseResult pauseRace(const PauseInput& in);
PauseResult resumeRace(const PauseInput& in);

// The game-timing budget endRace takes as an input. It lives HERE — the
// layer that arms the timer's effect — and shells read it through the ABI (main.js
// used to own the number, which made it a game timing a second shell had to
// re-author). The E2E override (__intermissionMs) stays a shell-side override
// of this default; the raceflow corpus header records the value it was driven
// with and raceflow_check pins it to this, so the oracle and the layer cannot
// drift.
inline constexpr double INTERMISSION_MS = 10000;       // auto-advance budget; the host can advance early

// ---- the roster-driven repairs ----------------------------------------------

// Pull a player's car out of the live race. `removed` is whether the session
// actually held that car — only the shell holds the handle, so it asks and
// passes the answer in.
Effects forfeitCar(bool removed, const Id& peerIndex);

// A dropped player reconnected on a different device. The cup rekey happens
// even with no car: banked points follow the PLAYER.
Effects rekeyCarPlayer(bool hasSeries, bool rekeyed, const Id& oldId, const Id& newId);

// The auto-pause arbitration's EFFECT half. The RULE is ui_model's autoPause —
// which seats count, when the freeze may apply, what an empty field means — and
// the shell passes its answer in.
struct AutoPauseDecision {
  bool present = false;
  std::string action;     // "none" | "return-to-lobby" | anything else = set
  bool autoPaused = false;
};
Effects autoPauseEffects(const AutoPauseDecision& d);

}  // namespace race
}  // namespace rt
}  // namespace ttp
