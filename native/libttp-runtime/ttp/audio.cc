// audio.cc — see audio.h. Transliterated line for line from the JS decision
// layer that tests/fixtures/audio-corpus.jsonl was recorded off. That oracle was
// deleted with the engine, so the corpus is now the only surviving statement of
// what these rules were — re-emitted from here only for a deliberate change
// (root rule 4).
//
// The TUNING rationale did not come with it. Why AUD_PEAK is 0.7, why a CPU car
// is never voiced, why the roulette's reveal pop is the "item ready" beat — all
// of that lived in the JS comments, so it is now reachable only through
// `git log --diff-filter=D -- public/display/audio/decide.js`. Read it there
// before retuning anything; what IS repeated here is only what a port can get
// wrong.

#include "ttp/audio.h"

#include <cmath>
#include <limits>
#include <random>

#include "ttp/jsmath.h"
#include "ttp/theme.h"

namespace ttp {
namespace rt {
namespace audio {

namespace {

// clamp01 = (x) => Math.max(0, Math.min(1, x)). js_max/js_min rather than std::
// — the ±0 ordering differs, and a -0 level would be a different double reaching
// the VOICE_FLOOR comparison (fp-profile §3.4).
inline double clamp01(double x) { return js_max(0.0, js_min(1.0, x)); }

// JS number truthiness (`c.spin ? … : …`): false for ±0 AND NaN. `x != 0` alone
// would send a NaN down the opposite branch from the JS.
inline bool truthy(double x) { return x != 0.0 && !std::isnan(x); }

const char* const MACLEOD_ARTIST = "Kevin MacLeod";
const char* const MACLEOD_LICENSE = "CC-BY 4.0";
const char* const MACLEOD_SOURCE = "https://incompetech.com/music/royalty-free/music.html";

// `gain` is an AUTHORED LITERAL, not 10 ** ((MUSIC_TARGET_LUFS - lufs) / 20)
// evaluated here, and that is the same decision the JS made for the same reason:
// pow is implementation-approximated (fp-profile §2), and measured against the
// vendored fdlibm this port links, ttp_fd_pow(10, x) disagreed with V8's
// `10 ** x` on 2 of the 23 distinct trims when the table was frozen. A
// decimal literal has no such problem — JS and C++ both parse it correctly
// rounded, so both get the identical double. `lufs` stays beside each one as the
// authored measurement; tests/credits.test.js re-runs the derivation over the JS
// table to a few-ULP tolerance.
#define SONG(file, title, dur, lufs, gain) \
  { "/assets/audio/music/" file, title, dur, lufs, gain, \
    MACLEOD_ARTIST, MACLEOD_LICENSE, MACLEOD_SOURCE }

}  // namespace

// Catalogue order, cup by cup — the order the song indices count in and the
// music gallery walks. It is NOT a lookup order: the decisions match by id.
const TrackSong TRACK_MUSIC[] = {
  {"tidepool", SONG("island_meet_and_greet.mp3", "Island Meet and Greet", 217, -13.6, 0.5248074602497727)},
  {"cove", SONG("arroz_con_pollo.mp3", "Arroz Con Pollo", 162, -13.2, 0.5011872336272722)},
  {"driftwood", SONG("spy_groove.mp3", "Spy Groove", 181, -12.5, 0.46238102139926035)},
  {"riptide", SONG("beachfront_celebration.mp3", "Beachfront Celebration", 187, -9.2, 0.31622776601683794)},
  {"powder", SONG("digital_lemonade.mp3", "Digital Lemonade", 180, -14.0, 0.5495408738576246)},
  {"flurry", SONG("new_friendly.mp3", "New Friendly", 169, -15.7, 0.6683439175686147)},
  {"glacier", SONG("glitter_blast.mp3", "Glitter Blast", 178, -15.1, 0.6237348354824193)},
  {"avalanche", SONG("cloud_dancer.mp3", "Cloud Dancer", 220, -13.6, 0.5248074602497727)},
  {"ribbon", SONG("hyperfun.mp3", "Hyperfun", 233, -19.1, 0.9885530946569391)},
  {"pretzel", SONG("feelin_good.mp3", "Feelin Good", 225, -18.0, 0.8709635899560807)},
  {"tangle", SONG("vivacity.mp3", "Vivacity", 232, -12.8, 0.4786300923226384)},
  {"cloverleaf", SONG("happy_happy_game_show.mp3", "Happy Happy Game Show", 158, -9.7, 0.33496543915782767)},
  {"wash", SONG("still_pickin.mp3", "Still Pickin", 298, -13.9, 0.5432503314924333)},
  {"gulch", SONG("surf_shimmy.mp3", "Surf Shimmy", 123, -13.4, 0.5128613839913649)},
  {"crag", SONG("bama_country.mp3", "Bama Country", 212, -18.2, 0.8912509381337456)},
  {"sidewinder", SONG("desert_of_lost_souls.mp3", "Desert of Lost Souls", 181, -16.7, 0.7498942093324559)},
  {"skysnake", SONG("bit_shift.mp3", "Bit Shift", 192, -13.3, 0.5069907082747045)},
  {"skyline", SONG("delightful_d.mp3", "Delightful D", 184, -10.3, 0.35892193464500527)},
  {"helix", SONG("itty_bitty_8_bit.mp3", "Itty Bitty 8 Bit", 194, -11.9, 0.4315190768277653)},
  {"gauntlet", SONG("master_of_the_feast.mp3", "Master of the Feast", 228, -15.8, 0.6760829753919819)},
};

#undef SONG

// The Snow Cup's four songs: what was left of the snow pool, the fallback
// before songs were per track.
const Song* const MUSIC_FALLBACK[] = {
  &TRACK_MUSIC[5].song,  // new_friendly
  &TRACK_MUSIC[6].song,  // glitter_blast
  &TRACK_MUSIC[7].song,  // cloud_dancer
  &TRACK_MUSIC[4].song,  // digital_lemonade
};

// Both tables are `extern` in the header, so their counts cannot be derived
// there and are hand-maintained beside them. A row added without bumping its
// constant would not be a compile error: it would be a track startMusic's lookup
// never reaches, silently answered with the fallback.
static_assert(sizeof(TRACK_MUSIC) / sizeof(TRACK_MUSIC[0]) == TRACK_MUSIC_COUNT,
              "TRACK_MUSIC_COUNT must match the table above");
static_assert(sizeof(MUSIC_FALLBACK) / sizeof(MUSIC_FALLBACK[0]) == MUSIC_FALLBACK_COUNT,
              "MUSIC_FALLBACK_COUNT must match the pool above");
static_assert(MUSIC_FALLBACK_COUNT > 1, "the no-repeat filter needs an alternative to leave");

// ---------------------------------------------------------------------------
// the distance model
// ---------------------------------------------------------------------------

double nearestHumanDist(const Point& p, const Listeners& humans) {
  double best = std::numeric_limits<double>::infinity();
  for (const Point* hp : humans) {
    if (!hp) continue;
    const double dx = hp->x - p.x, dy = hp->y - p.y, dz = hp->z - p.z;
    // std::sqrt of the sum of squares, in this order, and NEVER std::hypot —
    // see audio.h. The three squares and two adds are exact IEEE ops in one
    // fixed order and must not contract into an FMA.
    const double d = std::sqrt(dx * dx + dy * dy + dz * dz);
    if (d < best) best = d;
  }
  return best;
}

double audibility(const Point* p, const Listeners& humans) {
  if (!p) return AUD_PEAK;
  const double d = nearestHumanDist(*p, humans);
  if (d <= AUD_NEAR) return AUD_PEAK;
  if (d >= AUD_CUT) return 0;
  if (d <= AUD_FAR) return AUD_PEAK - (AUD_PEAK - AUD_FLOOR) * (d - AUD_NEAR) / (AUD_FAR - AUD_NEAR);
  return AUD_FLOOR * (1 - (d - AUD_FAR) / (AUD_CUT - AUD_FAR));
}

double rocketImpactLevel(const Point* pos, bool targetIsAi, const Listeners& humans) {
  if (!pos) return 1;
  if (!targetIsAi) return 1;  // a human got hit -> full
  const double a = audibility(pos, humans);
  return a > 0 ? js_max(0.45, a) : 0;
}

// ---------------------------------------------------------------------------
// the platform RNG
// ---------------------------------------------------------------------------

// The shipped path's `Math.random`. Never on a byte path: the only consumer is
// the music shuffle, and every recorded pick comes from an injected stream.
double platform_random() {
  static std::mt19937_64 gen(std::random_device{}());
  static std::uniform_real_distribution<double> dist(0.0, 1.0);
  return dist(gen);
}

// ---------------------------------------------------------------------------
// the decider
// ---------------------------------------------------------------------------

namespace {
Command cue(const char* name, double gain) {
  Command c;
  c.kind = Command::CUE;
  c.name = name;
  c.gain = gain;
  return c;
}
}  // namespace

Decider::Decider(std::function<double()> rng)
    : rng_(rng ? std::move(rng) : std::function<double()>(&platform_random)),
      lastScreech_(-std::numeric_limits<double>::infinity()),
      lastLap_(-std::numeric_limits<double>::infinity()) {}

// ---- sustained voices ----
// A voice starts when its level rises above VOICE_FLOOR and dies when it falls
// back. `stop` is emitted on the falling edge only: a level command implicitly
// starts a voice that is not running, so a shell that dropped one (audio still
// locked when it was first asked for) picks it back up on the next frame.
void Decider::voice(std::vector<Command>& out, const char* cue, const Id& id,
                    double level, const Mod* mod) {
  const std::string key = std::string(cue) + ":" + id.key();
  if (level <= VOICE_FLOOR) {
    for (size_t i = 0; i < voices_.size(); i++) {
      if (voices_[i] != key) continue;
      voices_.erase(voices_.begin() + (ptrdiff_t) i);
      Command c;
      c.kind = Command::VOICE_STOP;
      c.name = cue;
      c.id = id;
      out.push_back(std::move(c));
      return;
    }
    return;
  }
  bool present = false;
  for (const std::string& k : voices_) if (k == key) { present = true; break; }
  if (!present) voices_.push_back(key);
  Command c;
  c.kind = Command::VOICE;
  c.name = cue;
  c.id = id;
  c.level = level;
  c.mod = mod;
  out.push_back(std::move(c));
}

void Decider::frame(const std::vector<Car>& cars, const std::vector<Rocket>& rockets,
                    const AiIds& aiIds, double nowMs, std::vector<Command>& out) {
  // The listeners: every human car's world point, in car order.
  humans_.clear();
  for (const Car& c : cars) if (!aiIds.has(c.id)) humans_.push_back(c.hasPos ? &c.pos : nullptr);

  // The weather, under everything (weather() says when it starts and stops).
  // A dry sky that was never wet emits nothing, so no recorded frame moves.
  voice(out, "rain", Id::None(), ambient_ == AMB_RAIN ? RAIN_LEVEL : 0, nullptr);

  // Curb scrub — loudness by distance to the nearest human. Unlike the one-shot
  // cues this is a continuous grind on a single shared throttle, so only
  // in-scene scrubs (>= the FLOOR) compete and the loudest wins the window — a
  // distant AI wall-grind can't claim it.
  double stripLevel = 0;
  bool haveScrub = false;
  double scrubSpd = 0, scrubG = 0;
  for (const Car& c : cars) {
    if (c.onWall && c.spd > SCRUB_SPD_MIN) {
      const double g = audibility(c.hasPos ? &c.pos : nullptr, humans_);
      if (g >= AUD_FLOOR && (!haveScrub || g > scrubG)) { haveScrub = true; scrubSpd = c.spd; scrubG = g; }
    }
    // Everyone runs the same surface loop. Drive one voice from the strongest
    // contact so a pack cannot stack identical samples or drown out a player.
    const double strip = SAND_LEVEL * c.strip * clamp01(c.spd / 0.4);
    if (strip > stripLevel) {
      const double weight = aiIds.has(c.id) ? audibility(c.hasPos ? &c.pos : nullptr, humans_) : 1;
      stripLevel = js_max(stripLevel, strip * weight);
    }
    // State-driven voices per HUMAN car — each level follows the physics this
    // frame. CPU cars stay silent here: they corner and brake constantly, and a
    // 7-car chorus would be noise.
    if (aiIds.has(c.id)) continue;
    // boostMul 1.0 -> silent; the pad/item peak (~1.6) -> full level.
    voice(out, "boost", c.id, clamp01((c.boostMul - 1) / 0.6), nullptr);
    // Tire squeal from hard steering at speed, squared so gentle corrections
    // stay silent; a spinning car's wheels aren't gripping, so no squeal.
    // A drift has its own voice, which the squeal and the brake give way to:
    // its held brake is not a brake, and its lean is not a corner.
    // Tyres off the deck make none of the three.
    const double fastGate = clamp01((c.spd - 0.45) / 0.3);
    const double ground = c.airborne ? 0 : 1;
    const double tyreGate = truthy(c.spin) ? 0 : fastGate * ground;
    voice(out, "corner", c.id, js_max(c.steer * c.steer, c.drift) * (1 - c.drift) * tyreGate, nullptr);
    voice(out, "drift", c.id, c.drift * tyreGate, nullptr);
    voice(out, "brake", c.id, c.brake * (1 - c.drift) * clamp01((c.spd - 0.2) / 0.4) * ground, nullptr);
    // Engine voice — pitch + level rise with speed (recorded loop, RPM=rate).
    // While a monster truck, the same loop deepens into a big-truck growl.
    voice(out, "engine_putt", c.id, clamp01(c.spd / 1.2) + (c.airborne ? ENGINE_FLARE : 0),
          c.monster ? &MONSTER_ENGINE_MOD : nullptr);
  }
  voice(out, strip_, Id::None(), stripLevel, nullptr);
  // the nearest scrub owns the shared throttle
  if (haveScrub) screech(out, scrubSpd, scrubG, nowMs);

  // Rocket flight: a sustained jet per in-flight rocket, held the whole air
  // time, its level set by the SAME audibility curve as every other world cue.
  // Voices stop when a rocket leaves the snapshot (hit/expired) or drifts out of
  // every human's earshot.
  seen_.clear();
  for (const Rocket& r : rockets) {
    bool dup = false;
    for (const Id& s : seen_) if (s == r.id) { dup = true; break; }
    if (!dup) seen_.push_back(r.id);
    voice(out, "rocket_fire", r.id, clamp01(audibility(r.hasPos ? &r.pos : nullptr, humans_)), nullptr);
  }
  for (const Id& id : rockets_) {
    bool live = false;
    for (const Id& s : seen_) if (s == id) { live = true; break; }
    if (!live) voice(out, "rocket_fire", id, 0, nullptr);
  }
  rockets_ = seen_;

  // Landing: a car in the air last frame and down on this one thumps, louder
  // the harder it came down, by distance like any world cue. Read off the
  // frames rather than raised as a sim event, because a landing is no part of
  // the race contract. A skim off a crest lands too softly to be worth a cue.
  airNext_.clear();
  for (const Car& c : cars) {
    if (c.air > 0) { airNext_.emplace_back(c.id, c.airRate); continue; }
    for (const auto& a : airborne_) {
      if (!(a.first == c.id)) continue;
      const double hard = landHardness(a.second);
      const double g = audibility(c.hasPos ? &c.pos : nullptr, humans_) * hard;
      if (g > 0) out.push_back(cue("land", g));
      break;
    }
  }
  airborne_.swap(airNext_);
  humans_.clear();  // it points into the caller's `cars`; never hold that past the call
}

// The bed starts with the bind rather than waiting for the first frame: the
// shell's first frame is the countdown's, which a device that has to make the
// bed's loop before it can play it would stall.
void Decider::weather(uint32_t ambient, std::vector<Command>& out) {
  ambient_ = ambient;
  voice(out, "rain", Id::None(), ambient_ == AMB_RAIN ? RAIN_LEVEL : 0, nullptr);
}

// intensity = how hard the scrub (from speed); dist = the shared throttle's
// spatial attenuation in [0,1].
void Decider::screech(std::vector<Command>& out, double intensity, double dist, double nowMs) {
  if (nowMs - lastScreech_ < SCREECH_GAP_MS) return;
  lastScreech_ = nowMs;
  Command c;
  c.kind = Command::CUE;
  c.name = "screech";
  c.gain = js_max(0.3, js_min(1.0, intensity)) * dist;
  out.push_back(std::move(c));
}

void Decider::lap(std::vector<Command>& out, double nowMs) {
  if (nowMs - lastLap_ < LAP_GAP_MS) return;
  lastLap_ = nowMs;
  Command c;
  c.kind = Command::CUE;
  c.name = "lap";
  c.gain = 1;
  out.push_back(std::move(c));
}

void Decider::event(const ttp::Event& e, const Point* pos, const Listeners& humans,
                    const AiIds& aiIds, double nowMs, std::vector<Command>& out) {
  const bool hasId = !e.id.isNull();
  const bool isAi = hasId && aiIds.has(e.id);
  const bool isHuman = !isAi;
  // AUD_PEAK for the player's own car / idless cues, distance-scaled for CPUs.
  const double g = !hasId ? AUD_PEAK : audibility(pos, humans);

  if (e.type == "pickup") {
    // A finished car has no HUD item slot to narrate, so its victory-lap grabs
    // play just the world pop (like a CPU grab) — never the player roulette.
    if (isHuman && !e.finished) {
      out.push_back(cue("pickup", 1));
      out.push_back(cue("roulette", 1));
    } else if (g > 0) {
      out.push_back(cue("pickup", g));  // any other grab: world pop, by distance
    }
    return;
  }
  // (boost item-use and pad crossings make no one-shot sound — the boost WIND in
  // frame() tracks the resulting speed state instead.)
  if (e.type == "item_use") {
    // the rocket's launch+flight is a SUSTAINED voice driven per-frame in
    // frame(), not a one-shot here; boost item-use stays silent.
    if (g > 0 && e.item == "banana") out.push_back(cue("banana_drop", g));
    else if (g > 0 && e.item == "monster") out.push_back(cue("monster_inflate", g));
    return;
  }
  // The monster transform lapsing back to a car: the deflate sputter.
  if (e.type == "monster_end") {
    if (g > 0) out.push_back(cue("monster_deflate", g));
    return;
  }
  if (e.type == "spin") {
    // rocket -> boom (its own distance metric, kept in step with the flight);
    // oil/banana -> comedy slip (oil shares the comedy cue).
    if (e.cause == "rocket") {
      const double lvl = rocketImpactLevel(pos, isAi, humans);
      if (lvl > 0) out.push_back(cue("rocket_hit", clamp01(lvl)));
    } else if (g > 0) {
      out.push_back(cue("banana_slip", g));
    }
    return;
  }
  // The chequered-flag crossing chimes like any other lap; the results overlay
  // carries the celebration.
  if (e.type == "lap" || e.type == "finish") {
    if (isHuman) lap(out, nowMs);
    return;
  }
  // A rocket self-destructing at the end of its flight (a whiff): detonate at
  // its track point, scaled by distance to the nearest human.
  if (e.type == "rocket_expire") {
    const double lvl = audibility(pos, humans);
    if (lvl > 0) out.push_back(cue("rocket_hit", clamp01(lvl)));
    return;
  }
  // Anything else: no sound. (The JS switch has no default; an unknown type
  // falls through it and returns an empty array.)
}

void Decider::countdown(int n, std::vector<Command>& out) {
  if (n < 0) return;
  Command c;
  c.kind = Command::COUNTDOWN;
  c.name = "countdown";
  c.goBeat = !(n > 0);
  out.push_back(std::move(c));
}

void Decider::roster(int count, bool inLobby, std::vector<Command>& out) {
  const bool grew = count > rosterCount_;
  rosterCount_ = count;
  if (grew && inLobby) out.push_back(cue("join", 1));
}

void Decider::stopVoices(std::vector<Command>& out) {
  voices_.clear();
  rockets_.clear();
  Command c;
  c.kind = Command::STOP_ALL;
  c.name = "stop-all";
  out.push_back(std::move(c));
}

void Decider::stopCar(const Id& id, std::vector<Command>& out) {
  // JS: `key.endsWith(':' + id)`. Reproduced as a suffix test, not as an id
  // field on the voice, because that IS the rule the corpus recorded.
  const std::string suffix = ":" + id.key();
  for (size_t i = voices_.size(); i > 0; i--) {
    const std::string& k = voices_[i - 1];
    if (k.size() >= suffix.size() && k.compare(k.size() - suffix.size(), suffix.size(), suffix) == 0)
      voices_.erase(voices_.begin() + (ptrdiff_t)(i - 1));
  }
  Command c;
  c.kind = Command::STOP_CAR;
  c.name = "stop-car";
  c.id = id;
  out.push_back(std::move(c));
}

void Decider::startMusic(const std::string& track, std::vector<Command>& out) {
  const Song* pick = nullptr;
  for (int i = 0; i < TRACK_MUSIC_COUNT; i++) {
    if (track == TRACK_MUSIC[i].track) { pick = &TRACK_MUSIC[i].song; break; }
  }
  if (!pick) {
    // The fallback: random, minus the song that just played. The pool's files
    // are distinct and there are several, so the filter always leaves one.
    std::vector<const Song*> fresh;
    for (int i = 0; i < MUSIC_FALLBACK_COUNT; i++) {
      if (musicFile_ != MUSIC_FALLBACK[i]->file) fresh.push_back(MUSIC_FALLBACK[i]);
    }
    // `(rng() * fresh.length) | 0` — ToInt32 of a value in [0, length), which is
    // truncation toward zero (fp-profile §3.3; the operand can never reach the
    // 2^31 wrap).
    const int32_t idx = (int32_t)(rng_() * (double) fresh.size());
    pick = fresh[(size_t) idx];
  }
  musicFile_ = pick->file;
  Command c;
  c.kind = Command::MUSIC;
  c.name = "start";
  c.song = pick;
  // `pick.gain || 1` — JS falsy-OR on a number, so a 0 (or absent) trim plays
  // at the bed height rather than silently (fp-profile §3.5b).
  c.level = MUSIC_LEVEL * (pick->gain != 0 ? pick->gain : 1);
  out.push_back(std::move(c));
}

void Decider::stopMusic(std::vector<Command>& out) {
  Command c; c.kind = Command::MUSIC; c.name = "stop"; out.push_back(std::move(c));
}
void Decider::pauseMusic(std::vector<Command>& out) {
  Command c; c.kind = Command::MUSIC; c.name = "pause"; out.push_back(std::move(c));
}
void Decider::resumeMusic(std::vector<Command>& out) {
  Command c; c.kind = Command::MUSIC; c.name = "resume"; out.push_back(std::move(c));
}

}  // namespace audio
}  // namespace rt
}  // namespace ttp
