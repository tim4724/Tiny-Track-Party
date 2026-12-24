// TrackBuilder — integrates a
// track DEFINITION (a segment DSL walk OR a waypoint Catmull-Rom spline) into a
// drivable centreline of oriented frames, then runs the shared furniture resolve
// (oils/pads/boxes/poles/bananas + auto loop-launch strips + ghost collision
// poles). A bit-exact transliteration per docs/native-port/fp-profile.md:
//   - double only, no float temporaries; one operation order (§1);
//   - transcendentals through the vendored fdlibm (ttp_fd_sin/cos/atan2/hypot),
//     Math.sqrt stays std::sqrt (§2);
//   - Math.round -> js_round, Math.min/max/sign -> js_* (jsmath.h, §3.1/§3.4);
//     the `x || default` falsy guards are reproduced with `!= 0.0` tests (§3.5b).
// The DEFS are carried from the JS catalogue by scripts/gen-track-defs-header.mjs
// (generated/track_defs.h); build_race_track mirrors record-trace.mjs
// buildRaceTrack (buildTrack + trackId/totalLaps/seed + resolveFurniture).
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "ttp/vec3.h"

namespace ttp {

// ---- track DEFINITION PODs (populated by generated/track_defs.h) ------------

enum class SegKind { Straight, Arc, Loop };

struct SegDef {
  SegKind kind;
  double length;   // straight run length (unscaled)
  double radius;   // arc / loop radius
  double angle;    // arc turn (degrees; >0 left)
  double rise;     // elevation delta over the segment (`rise || 0`)
  double bank;     // peak bank (degrees; falsy -> 0)
  double roll;     // heartline roll (degrees; falsy -> 0)
  double drift;    // loop lateral drift (`drift || 0`)
  bool over;       // loop vertical sense: true=up (default), false (over===false)=down
  int widthKind;   // 0 none (track default), 1 scalar w0, 2 taper [w0,w1]
  double w0, w1;
  bool pillars;
  // Straight or arc grade [in, out] in rise per unit of plan distance.
  // Graded arcs compensate for frame rotation along the slope.
  bool graded;
  double g0, g1;
};

struct WptDef {
  double x, z, y;  // plan position + elevation (`y || 0`)
  double w;        // width override, 0 = absent (`w || trackWidth`)
  double bank;     // degrees (`bank || 0`)
  bool bridge;
};

struct FurnDef {   // oil / pad / box / pole descriptor
  double u, lat;
  bool hasRadius;  // radius != null in the JS (absent -> a roadWidth-scaled default)
  double radius;
};

struct BananaDef { double u, lat; };

struct SpanDef { double from, to; };   // a stretch of the lap, in u

// A SET PIECE: one landmark model (scripts/gen-set-prototypes.mjs) the
// RENDERER places on this track. Not builder input — it rides here for the
// reason `name` and `cup` do below: the catalogue is where it is authored.
struct SetDef {
  const char* model;  // GLB base name under public/assets/toycar
  double u;           // where along the lap, [0, 1) — the furniture's `u`
  double lat;         // signed offset from the centreline, world units
  double yaw;         // degrees about +y, from the track's own heading there
  double y;           // lift (+) or sink (-) from the ground
  double scale;       // uniform; 1 = as composed
  int lite;           // 0: the full tier only (`lite: false`); 1: the lite tier draws it too
  // A REVIEW LOOK's alone (`look`): drawn only while that look is in force
  // (ttp_display_review_look), never in the shipped world. nullptr: always.
  const char* look = nullptr;
};

// A LANDFORM: a shape the RENDERER sums into this track's ground (public/
// shared/tracks.js `land`, and SET_GROUND under the set pieces modelled on
// one). Not builder input, for SetDef's reason. Lengths in world units in the
// anchor's frame: +Z along the track's heading turned `yaw`, +X the track's
// LEFT — a set piece's own frame, so a set piece's ground is authored in the
// same frame as its model.
struct LandDef {
  int kind;           // 0 ridge (a hill when len is 0), 1 ring, 2 plain, 3 mound,
                      // 4 fan (a set piece's ridge it lies on), 5 paint (colour only),
                      // 6 shore (the waterline runs through the anchor: len of
                      // shore held, r its fade back to the open shore),
                      // 7 pond (open water on the plain, len and r its water),
                      // 8 clear (no seeded scatter within r of its spine),
                      // 9 street (len of road centred on u: its kerb a kerbstone),
                      // 10 snake, 11 ladder (len of road centred on u: the
                      // deck one of the board's snakes or ladders),
                      // 12 shed (len of road centred on u under a roof: no
                      // snow, its kerb a kerbstone and concrete paving),
                      // 13 terrace (a set piece's: the land within r of its
                      // spine levelled at h over the piece's base, cut and
                      // filled, back to the land round it over w)
  int piece;          // anchored on this `set` entry (its u, lat, yaw, scale); -1: below
  double u, lat, yaw; // the anchor when piece is -1, like a set piece's; on a
                      // piece, yaw alone turns the form in the piece's frame
  double x, z;        // centre offset in the anchor frame
  double len;         // ridge / plain: length along +Z
  double r, r1;       // ridge: radius at -Z / +Z end; ring: crest radius; plain, terrace: half-width;
                      // mound: reach toward +X / toward -X
  double w;           // ring: half-width of the bank; plain, terrace: its fade
  double rz;          // mound: reach along Z
  double h, h1;       // height at -Z / +Z end (ridge), else h
  double top;         // ridge / ring: the flat crest, a fraction of the radius
  double shape;       // mound: its flank exponent
  unsigned tint;      // 0xRRGGBB over the ground it covers; 0 = none
  double near;        // ridge / ring: how close past the kerb its flank may
                      // stand at full height; 0 = the ground's own clearance
  int lite;           // 0: the full tier only (`lite: false`); 1: the lite tier has it too
  const char* look = nullptr;   // as SetDef's
};

struct TrackDef {
  const char* id;
  // THE TWO FIELDS BELOW ARE NOT BUILDER INPUT. Nothing in this library reads
  // either; they ride along because the catalogue is where each is
  // AUTHORED, and carrying them here is what keeps one source for three shells.
  // The alternative — and what the tree did until they were added — is every
  // shell bundling its own copy of the display names and cup tags, which is the
  // drift the codegen exists to stop.

  // Display name (public/shared/tracks.js `name`), for pickers and boards.
  const char* name;
  // The CUP this track belongs to (CUPS), or nullptr for a dev-only surface
  // that no cup lists. The tag the biome resolves from
  // (libttp-runtime/ttp/theme.h).
  const char* cup;
  bool isSpline;
  const SegDef* segs; int nSegs;
  const WptDef* wpts; int nWpts;
  double width;    // trackWidth = (desc.width) || ROAD_WIDTH
  double sand;     // sand strip per side, between the asphalt and the kerb, on road that lies on the ground
  // Stretches of the lap that carry NO sand, where the kerbs stand at the
  // asphalt's edge: road off the land that the builder cannot tell from the
  // geometry (a causeway on piles over water). The world makes room for the
  // strip everywhere else.
  const SpanDef* sandOff; int nSandOff;
  double startU;   // desc.startU ?? 0
  const FurnDef* oils; int nOils;
  const FurnDef* pads; int nPads;
  const FurnDef* boxes; int nBoxes;
  const FurnDef* poles; int nPoles;
  const BananaDef* bananas; int nBananas;
  const FurnDef* kickers; int nKickers;   // u only: a kicker spans the road
  // Renderer-only, like name and cup: nothing in this library reads them.
  const SetDef* set; int nSet;
  const LandDef* land; int nLand;
};

// A CUP: a curated, ordered set of tracks, and the catalogue's own arrangement.
// Populated by generated/track_defs.h like TrackDef, and read by nothing in
// this library for the same reason — cups are a UI grouping, not builder input.
// It lives beside TrackDef because it is authored in the same file
// (public/shared/tracks.js CUPS) and codegen'd by the same script.
// ADDING A FIELD HERE MEANS REGENERATING:  node scripts/gen-track-defs-header.mjs
// generated/track_defs.h is COMMITTED, and deliberately not a build step — a C++
// build has no other reason to need node, and a platform that had to install one
// to compile the game would be paying for a convenience the web already has. The
// cost is this note: a stale header shows up as `missing field initializer` on
// the TTP_CUPS rows, which names the symptom and not the cure.
struct CupDef {
  const char* id;
  const char* name;
  const char* const* tracks; int nTracks;  // ids, easiest -> hardest
  // Authored, 1..5: the cup's place on the ladder, which picks its bot skill
  // (ttp::aiSkillForTier). No track carries one of its own.
  int difficulty;
  // The cup's PAPER colour, packed 0xRRGGBB — the picker's surface tint, and
  // NOT the biome's. The two were the same source once and it did not survive
  // contact: a colour chosen for a 3D horizon is not legible as a pale wash
  // (public/shared/trackPicker.js records which two cups broke and how).
  uint32_t color;
  // A car's speed ceiling on the cup's road strip, as a share of what it would
  // be on the asphalt (GameTrack::sandSpeed).
  double stripSpeed;
  // Seconds a boost pad's boost holds before it fades (GameTrack::padHold).
  double padHold;
  // The spread of the cup's bot field: how many times as often as its front
  // bot the last one runs wide (ttp::aiSeatMistakes).
  double botMistakes;
};

// ---- built-track OUTPUT (the augmented race-track object) --------------------
// Field sets mirror docs/native-port/contract/race-track.schema.json.

struct OutSample {
  Vec3 pos, tangent, up, lateral;
  double s = 0.0;
  double width = 0.0;
  // The strip on each side (L: -lateral, R: +lateral), inside `width`: the
  // inside of a tight corner carries less. `pos` is the middle between the
  // kerbs, so the asphalt's own centre stands asphaltMid() along `lateral`.
  double sandL = 0.0, sandR = 0.0;
  double asphaltMid() const { return (sandL - sandR) / 2; }
  bool pillars = false;
  bool hillable = false;
};

struct Hazard { double s, lat, radius; };          // cones never present on shipped tracks
struct Box { double s, lat, radius; };
struct Banana { double s, lat; };
struct LoopStart { double s, width; };
struct Kicker { double s; };                        // arclength of the ramp's FOOT

// A kicker ramp's shape, in world units: a wedge across the whole road that
// climbs KICKER_RISE over KICKER_LEN of arclength from its foot to its lip.
// Here because it is geometry two layers must agree on — the sim rides a car
// up this slope and launches it off the lip, and the renderer draws the wedge
// the car is seen to ride.
inline constexpr double KICKER_LEN = 1.6;
inline constexpr double KICKER_RISE = 0.29;

struct Pad {                                        // disc OR strip (shape:'strip')
  double s, lat;
  bool strip;
  double radius;                                    // disc only
  double halfLen, halfWidth;                        // strip only
};

struct Pole {                                       // authored (ghost=false) + autoPoles (ghost=true)
  double s, lat, radius;
  bool ghost;
};

// The finish gantry's pylons, drawn and collided alike: their radius, and how
// far past the kerb they stand. On a sand track they stand where they would on
// a track without sand, just past where its kerb would be (the default kerb's
// 0.22, RoadPalette::kerbW, which this library cannot read), which is out on
// the sand, so they collide. The sand is authored wide enough to pass a pylon
// on either side (Tidepool's leaves about two car widths between pylon and
// kerb), and a nose-on hit glances off (Game::collidePole).
inline constexpr double GANTRY_POST_RADIUS = 0.30;
inline constexpr double GANTRY_CLEAR = 0.55;
inline constexpr double sand_gantry_lat(double roadWidth) { return roadWidth / 2 + 0.22 + GANTRY_CLEAR; }

struct AutoPole { double s, lat, radius; };         // top-level autoPoles; serialize ghost:true

struct Pillar { double x, z, baseY, topY, radius; };
struct HillRing { double cx, cz, lx, lz, halfW, topL, topR; };
struct SupportPost {
  double x, z, radius, baseY;
  Vec3 contactPos, contactUp;
};

struct RaceTrack {
  int version;
  bool startGate;
  std::vector<Pillar> pillars;
  std::vector<std::vector<HillRing>> hills;
  std::vector<LoopStart> loopStarts;
  std::vector<SupportPost> supportPosts;
  std::vector<AutoPole> autoPoles;
  std::vector<OutSample> samples;   // centerline.samples (== ring)
  double length;
  bool closed;
  double gap;
  double roadWidth;  // the asphalt; a sample's width runs kerb to kerb, so it includes the sand
  double sand = 0;   // per side, the authored width; a sample's own may be narrower
  double groundY;
  std::string trackId;
  int totalLaps;
  uint32_t seed;
  std::vector<Hazard> hazards;
  std::vector<Pad> pads;
  std::vector<Box> boxes;
  std::vector<Pole> poles;
  std::vector<Banana> bananas;
  std::vector<Kicker> kickers;
};

// The drawn kerb's fold: how far its far edge may fall behind the asphalt's
// centre line, as a share of that line's advance, and the arclength that is
// measured over. Over a bend's own length, not a ring's: the spline's
// curvature wobbles from sample to sample and steps at every knot, which a
// kerb near its limit draws as a crease a few centimetres deep, and read at
// that scale a hairpin's inside lost the strip it had room for. The builder
// narrows a strip to keep under it (sandWidths, narrowFolds) and `track_fold`
// holds every track to it.
inline constexpr double KERB_FOLD_MAX = 0.9, KERB_FOLD_WINDOW = 2.0;
// The same for the road the cars drive, asphalt and strip out to the kerb's
// foot, at the scale of those wobbles: where its cross-sections meet, a
// point of it has two places on the road, and the sim's projection picks
// either (`curb_hang`).
inline constexpr double SURFACE_FOLD_MAX = 0.9, SURFACE_FOLD_WINDOW = 0.5;
// The widest kerb any biome draws (the snow bank's), which the builder narrows
// for: it cannot read the theme. `track_fold` fails a track whose own kerb is
// wider.
inline constexpr double KERB_MAX = 0.55;

// The fold itself, per side (0 left, 1 right: -lateral and +lateral), on the
// drawn rulings: how far the point `past` beyond the sample's edge falls
// behind the ASPHALT's centre (pos + lateral * asphaltMid) over `window` about
// arclength s, as 1 - (its advance) / (the centre's). A strip on a corner's
// outside alone moves the centre line out and leaves the inner kerb where it
// was, so the centre line is no reference; the asphalt's centre is. The
// advance is taken along the tangent at s: only curvature in the road's plane
// stretches an offset, and a loop's pitch does not fold its kerbs. 0 where the
// centre does not advance. The builder narrows by this and `track_fold` judges
// by it, one function for the reason post_at_sample gives below.
class Centerline;   // ttp/centerline.h
struct EdgeFold { double side[2]; };
EdgeFold edge_fold(Centerline& cl, double s, double window, double past);

// buildTrack + identity + resolveFurniture, matching record-trace.mjs
// buildRaceTrack(trackId, {laps, seed}).
RaceTrack build_race_track(const TrackDef& def, int laps, uint32_t seed);

// ---- support-post corridor probe (exposed for the geometry audit) -----------
// The gate the builder itself uses to decide whether a bridge pillar or loop
// shaft intrudes into a drivable corridor, and so whether it needs a ghost
// collision pole. scripts/audit-tracks.mjs reports the NEAR misses — a post
// intruding a couple of centimetres is an invisible wall behind the kerb — and
// it has to ask with THIS function: a hand-synced copy of the measure is exactly
// how the radial-intrusion bug once slipped its own regression test.
struct Post { double x, z, radius, baseY, topY; };
struct PostHit { bool valid; double lat, tan, intrusion; };
PostHit post_at_sample(const OutSample& sm, const Post& post);

}  // namespace ttp
