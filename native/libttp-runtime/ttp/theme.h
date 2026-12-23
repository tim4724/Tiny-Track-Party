// theme — the per-cup visual BIOMES, and the rules that resolve one.
//
// This is the C++ home of what public/shared/themes.js and
// public/display/render/trackPayload.js used to author in the browser. It is
// DATA plus three resolution rules, no renderer and no platform API, so it
// compiles and is ctested on every leg — and the palette is authored once for
// the three shells rather than once per shell.
//
// A biome is resolved from a track's CUP (generated/track_defs.h carries the cup
// id alongside the descriptor); an unknown or unlisted cup falls back to `grass`,
// the canonical "Sunny Circuit" look, so a cup added without a biome renders
// byte-for-byte as it did before theming existed.
//
// WHAT "RESOLVED" MEANS HERE. Theme below is the FINAL value set: the ambient
// kind's motion preset, the cloud/bird/plane defaults, the "field absent -> the
// verbatim pre-theming literal" fallbacks and the per-track ambient patch are all
// already folded in. Nothing downstream re-applies a default, and the renderer
// reads these fields straight.
//
// FLOATS ARE float, NOT double, deliberately. Every one of these numbers reached
// the renderer through track.bin as f32 for the whole life of the theming
// system, so f32 IS the value the shipped game has always drawn with;
// tests/fixtures/theme-corpus.jsonl records them Math.fround'd for the same
// reason. Widening them would silently change the palette in the third decimal.
//
// The oracle: tests/fixtures/theme-corpus.jsonl, recorded off the live JS
// palette before it was deleted (scripts/gen-theme-corpus.mjs, now frozen) and
// replayed by native/runtimetest/theme_check.cc — 6 biomes x 22 tracks, plus the
// cup/track resolution, the biome-name order and every boostShades shade.
#pragma once

#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace ttp {
namespace rt {

// ---- shared enums (the ints the renderer switches on) -----------------------

enum GroundKind : uint32_t { GROUND_LAWN = 0, GROUND_SAND, GROUND_REDROCK, GROUND_SNOW, GROUND_WOOD };
// A shape change rebuilds the horizon ring: 'dome' soft meadow mounds, 'mesa'
// flat-topped buttes, 'room' the playroom's walls (a skirting board and the
// wall over it), 'island' a sparse low offshore chain with sea gaps between
// features.
enum HillShape : uint32_t { HILL_DOME = 0, HILL_MESA, HILL_ROOM, HILL_ISLAND };
// Ambient particle motion presets (trackPayload.js AMB_KINDS), and the one
// the cups' ambient life added (Theme::life): a petal tumbling down. Rain is
// the one kind drawn as a STREAK (vpoint.mat `streak`): `size` is its width.
enum AmbKind : uint32_t { AMB_NONE = 0, AMB_POLLEN, AMB_MOTE, AMB_SAND, AMB_FLAKE,
                          AMB_PETAL, AMB_RAIN };
// Hero set-piece kinds. The renderer dispatches these in buildLandmarks' SOURCE
// order rather than id order — several kinds share one rand stream, so the draw
// order is part of the contract and these ids must not be renumbered.
enum LandmarkKind : uint32_t {
  // A kind here is PROCEDURAL geometry the renderer builds. Some are gone:
  // the snowman and the wind-up train, because the snow and playroom biomes
  // plant built models for both now (a snowman prop, the room train set
  // piece); the windmill, a windpump at three times its size, because Crag's
  // ranch carries the real-size one as a set piece; and the playroom's giants
  // (alphabet blocks, bath duck, play ball, crayons, picture books), because
  // indoors every toy stands at its real size beside a toy car, as a track's
  // set piece. The numbering is not stable across such a retirement, and does
  // not need to be: nothing outside this tree stores a kind, the renderer
  // selects on these NAMES, and the theme corpus is re-recorded with the change.
  LM_GNOME = 0, LM_DOGHOUSE, LM_PICNIC, LM_HOODOO,
  LM_LIGHTHOUSE, LM_SAILBOAT, LM_UMBRELLA,
  LM_SANDCASTLE, LM_CABIN
};
// Near-field ground clutter kinds (procedural — the renderer's clutter builders).
enum ClutterKindId : uint32_t {
  CL_LUPIN = 0, CL_SHELL, CL_STARFISH, CL_DRIFTWOOD, CL_DRIFT,
  CL_SCRUB, CL_PEBBLES, CL_BRICK, CL_MARBLE, CL_DOMINO,
  CL_GRASS, CL_REED, CL_DAISY, CL_POPPY, CL_TULIP
};
// Asset-gallery category bits, in inventory order (cars, items, scenery, props,
// landmarks, clutter, set). A mask of 0 draws the pads and nothing on them.
// The display shim restates the same bits beside DisplayState::galleryMask
// without including this header.
enum GalleryCat : uint32_t {
  GAL_CARS = 1, GAL_ITEMS = 2, GAL_SCENERY = 4, GAL_PROPS = 8,
  GAL_LANDMARKS = 16, GAL_CLUTTER = 32, GAL_SET = 64,
  GAL_ALL = 127
};
// Which mesh channel a gallery spot is. The slot is an index into that
// channel's model list, or the landmark / clutter kind id.
enum GalleryChannel : uint32_t {
  GAL_CH_SCENERY = 0, GAL_CH_PROP, GAL_CH_SET, GAL_CH_CAR,
  GAL_CH_NAMED, GAL_CH_LANDMARK, GAL_CH_CLUTTER, GAL_CH_ROCKET
};
// Set pieces are authored at track size. Showcase lays their spots this far
// apart; the renderer shrinks any piece wider than the foot so two neighbours
// stay apart. The foot is inside the pitch.
constexpr float kGallerySetPitch = 8.f;
constexpr float kGallerySetFoot = 6.5f;

// ---- the resolved theme -----------------------------------------------------
// Every default here is the VERBATIM constant the renderer used before theming
// existed. A biome only overrides what it changes, so these literals are what
// the Backyard cup still renders with — do not drift them.

inline constexpr int kRoadDustMuls = 7;   // RoadPalette::dust

struct RoadPalette {
  uint32_t asphalt = 0x5a6078;   // Kenney blue-grey plastic deck
  uint32_t line = 0xc4c4d9;      // painted edge-line / dash
  uint32_t dash = 0xc4c4d9;      // centre-dash override (defaults to `line`)
  uint32_t kerbA = 0xfa6b41;     // kerb band pair (red / white)
  uint32_t kerbB = 0xf8f8fb;
  uint32_t skirt = 0x5a6078;     // deck side/belly (defaults to `asphalt`)
  uint32_t shoulder = 0x5a6078;  // dusty edge tint where edge lines are dropped
  // The strip between asphalt and kerb on a track that has one. Each biome's
  // own loose ground (sand, powder snow, gravel, dirt, felt). What it costs a
  // car is the cup's, not the theme's (CupDef::stripSpeed). `rut` is what a
  // tyre track multiplies it by (vroad.mat rutTint).
  uint32_t sand = 0xe4cc94;
  uint32_t rut = 0xccb894;
  bool sandDust = true;          // whether a tyre on it throws a dust cloud
  float rutInk = 2.2f;           // how fast a tyre track deepens: crisp in snow, faint in felt
  const char* stripCue = "sand"; // the cue a tyre on it plays (a TTP_CUE_* name)
  float sandSlope = 0;         // how far its outer edge stands over its inner (snow piled to the bank); drawn only
  // Its dust against the renderer's authored cloud (TtpRenderer.h
  // kSandDustAuthored): rate, life, start size, end size, rise, whiteness and
  // opacity, as multiples. A
  // whiteness of 2 is off-white, 0 the strip's own colour, under 0 darker, to
  // black at -2.
  float dust[kRoadDustMuls] = { 1, 1, 1, 1, 1, 1, 1 };
  uint32_t sandEdge = 0;       // the damp or packed band between asphalt and strip; 0 keeps the edge line
  float sandSink = 0;          // world units a tyre sinks into it (loose snow); drawn only
  float sandStep = 0;        // world units the strip stands over (+) or under (-) the asphalt; drawn only
  float kerbW = 0.22f, kerbH = 0.20f;  // kerb cross-section (visual only)
  bool kerbHighlights = false;  // widen the bevel and shade the kerb profile
  bool edgeLines = true;         // false drops the painted side lines
  // The kerb drawn as a plough's snowbank (buildRoadMesh): rounded and lumpy,
  // its height wandering under kerbH, slush (`kerbSlush`) on its road face,
  // no bands, its outer slope running down to the land. Visual only,
  // post-corpus (theme_check does not serialize either).
  bool kerbBank = false;
  uint32_t kerbSlush = 0xa3aab4;
  // Whether this deck has ever been REPAIRED — the asphalt patches of
  // ttp/wear.h. A moulded-plastic deck has not: a patch on it reads as a
  // stain, not as a season of racing. Post-corpus (theme_check does not
  // serialize it), so a biome authors it freely.
  bool patched = true;
};

struct TreeSpec {
  std::string model;   // GLB base name; its index in ScenerySpec::models is what track.bin carried
  float w = 0;         // weight; the entries' w's sum to 1
  float s0 = 0, s1 = 0;  // stamp scale = s0 + rand() * s1
};
struct BushSpec {
  std::string model;
  float s0 = 0, s1 = 0, sink = 0;  // sunk to its canopy — the "bush" trick
};
struct ClutterSpec {
  uint32_t kind = CL_LUPIN;
  float w = 0;
  std::vector<uint32_t> tints;
};
struct ScenerySpec {
  float density = 0;                 // per-side spawn chance at each corridor candidate
  float mixTree = 0, mixBush = 0;    // CUMULATIVE roll thresholds; tree == bush means no bushes
  // Dedupe of the tree models then the bush donor, in first-appearance order.
  // That order IS the scenery<i>.glb index the renderer binds by.
  std::vector<std::string> models;
  std::vector<TreeSpec> trees;
  bool hasBush = false;
  BushSpec bush;
  std::vector<uint32_t> rocks;       // boulder tint family (flat-shaded)
  float rockS[2] = { 0.3f, 0.45f };  // boulder radius = rockS[0] + rand() * rockS[1]
  bool rockBlocks = false;           // the boulders are toy building blocks, not stones
  float clutterDensity = 0;          // chance a spot; in a run's middle when they stand in runs
  bool clutterRuns = false;          // plants: thick for a stretch, then bare
  std::vector<ClutterSpec> clutter;  // drawn from its OWN seeded stream
};

// Trackside props: a scattered set-dressing pass from prop-*.glb (GENERATED by
// scripts/gen-props.mjs, colormap-textured so no tint entry ever names one). A
// post-corpus channel: the frozen theme corpus predates it, so theme_check
// does not serialize it and each biome authors it freely — unlike every field
// above.
struct PropStamp {
  uint32_t slot = 0;     // index into PropsSpec::models
  float w = 0;           // scatter weight; a biome's w's sum to 1
  float s0 = 1, s1 = 0;  // stamp scale = s0 + rand() * s1
  // FACE THE CARS instead of taking the scatter's random yaw. For a prop with a
  // front (a snowman, a cannon) a random turn is a coin flip on whether the
  // chase camera ever sees that front, and the camera only ever comes down the
  // road. The renderer turns it to the oncoming cars (buildProps).
  bool face = false;
  // STAND ON THE VERGE, a step off the kerb, instead of in the scatter's band
  // (3 to 11 units out), where anything smaller than a car is a few pixels.
  bool verge = false;
};
struct PropsSpec {
  std::vector<std::string> models;  // prop<i>.glb slot order (the scenery rule)
  float scatterDensity = 0;         // per-side chance at each 9u candidate
  std::vector<PropStamp> scatter;
};

struct KeyLight { uint32_t color = 0xfff1d0; float intensity = 1.4f; };
struct HemiLight { uint32_t sky = 0xffffff, ground = 0x9aa68f; float intensity = 2.2f; };
struct CloudSpec {  // trackPayload.js DEF_CLOUDS
  uint32_t count = 8; float opacity = 0.8f, scale = 1, aspect = 0.42f; uint32_t tint = 0xffffff;
};
struct GantrySpec {  // FinishGate's DEFAULT_GANTRY: celebration-red posts + paper domes
  uint32_t pylon = 0xff5040, finial = 0xfff6eb;
  bool hasRings = false;             // rings switches the pylon to lighthouse bands
  uint32_t rings = 0xff5040;
  const char* cup = nullptr;         // catalogue id for the finish plate, independent of biome overrides
};
struct WaterSpec {
  uint32_t foam = 0xffffff, shallow = 0x62d3c8, deep = 0x2596c8, wet = 0x7d5f34;
  uint32_t shoreSeed = 0;            // shorelineFn's per-track seed: FNV-1a over the track id
};
struct HazeSpec { uint32_t count = 0; float opacity = 0.16f; uint32_t tint = 0xffffff; float scale = 1; };
struct AmbientSpec {
  uint32_t kind = AMB_NONE, count = 0;
  float size = 0.3f, opacity = 0.85f;
  uint32_t tint = 0xffffff;
  float fall = 1, wind = 0.7f, bob = 0, band = 1;
  // The rest is the ambient LIFE's (Theme::life), post-corpus: theme_check
  // serializes the fields above only.
  uint32_t tint2 = 0;     // every second particle's tint; 0 = `tint`
  // Where it lives: round every set piece whose model name holds `near`, out
  // to `reach` past its footprint (an avenue's petals, a sunbeam's motes).
  std::string near;
  float reach = 0;
};
struct BirdSpec {  // trackPayload.js DEF_BIRDS
  uint32_t count = 0, tint = 0xffffff;
  float size = 2.4f, y = 18, rc = 120, rb = 22, speed = 0.2f, flap = 0.8f, flapHz = 1.8f, dys = 1;
};
struct KiteSpec { uint32_t count = 0; float size = 2.8f, y = 13; std::vector<uint32_t> tints; };
struct PlaneSpec {  // trackPayload.js DEF_PLANE
  uint32_t tint = 0xfaf7ec;
  float size = 3.2f, y = 22, a0 = 1.3f, rc = 95, rb = 32, speed = 0.3f, bank = 0.4f;
};
struct BalloonSpec { std::vector<uint32_t> panels; float y = 44, size = 6; };
// How a bridge pillar is BUILT (TtpRenderer::buildStructures), each cup's own
// make: a plain column, a stone pier in courses (on snow, with snow lying on
// its cap and its footing), a painted concrete pier on a footing under a cap,
// or a timber post under a cap beam. The shaft wears `shaft`, or
// `Theme::structure` where that is 0.
// Renderer-only: the sim's pillar is a 0.5 u column whatever this says, and a
// make stays inside the margin the builder keeps a pillar from any road
// beside it, so nothing drawn reaches a road the sim lets a car onto.
// Post-corpus (theme_check does not serialize it).
enum PierKind : uint32_t { PIER_COLUMN = 0, PIER_STONE, PIER_PAINTED, PIER_TIMBER };
struct PierSpec {
  uint32_t kind = PIER_COLUMN;
  uint32_t shaft = 0;   // 0: Theme::structure
  uint32_t course = 0;  // STONE: every second course's stone
  uint32_t cap = 0;     // the cap block (TIMBER: the cap beam)
  uint32_t foot = 0;    // the footing
  uint32_t snow = 0;    // STONE: the snow on the cap and the footing; 0 = none
};
struct IceSpec { uint32_t sheet = 0xa9d7ee, frost = 0xf0f8fd; };
// What an oil slick is drawn as where a biome makes it something of its own.
// OIL: the dark film (the beach's puddle and snow's ice by hasWater / hasIce).
// PAINT: a splat in `fill`, spilled from a tipped paint tin. Post-corpus
// (theme_check does not serialize it).
enum : uint32_t { SLICK_OIL = 0, SLICK_PAINT = 1 };
struct SlickSpec {
  uint32_t kind = SLICK_OIL;
  uint32_t fill = 0;
};

// The track's SET PIECES (public/shared/tracks.js `set`): composed landmark
// models placed by the track, not scattered by the biome. A post-corpus channel
// like props, and a function of the TRACK alone — the same pieces stand
// whatever biome the inspector forces. Floats for this file's reason.
struct SetPiece {
  uint32_t slot = 0;          // index into SetSpec::models
  float u = 0, lat = 0;       // lap fraction; world units off the centreline, + = right
  float yaw = 0;              // RADIANS about +y from the track's heading there
  float y = 0, scale = 1;     // lift off the ground; uniform size
};
struct SetSpec {
  std::vector<std::string> models;  // set<i>.glb slot order (the scenery rule)
  std::vector<SetPiece> pieces;
};

// The track's LANDFORMS (public/shared/tracks.js `land`, plus SET_GROUND under
// the set pieces modelled on one): ttp::LandDef's fields, as the renderer's
// terrain reads them. A function of the track alone, like the set.
struct Landform {
  uint32_t kind = 0;          // 0 ridge, 1 ring, 2 plain, 3 mound, 4 fan, 5 paint, 6 shore, 7 pond, 8 clear, 9 street, 10 snake, 11 ladder, 12 shed, 13 terrace (LandDef)
  int piece = -1;             // anchored on set.pieces[piece]; -1: on u/lat/yaw
  float u = 0, lat = 0, yaw = 0;   // yaw RADIANS, like SetPiece's
  float x = 0, z = 0, len = 0, r = 0, r1 = 0, w = 0, rz = 0, h = 0, h1 = 0, top = 0, shape = 1;
  uint32_t tint = 0;          // 0xRRGGBB over the ground it covers; 0 = none
  float near = 0;             // ridge / ring: its flank's clearance past the kerb; 0 = the default
};

// One scenery model's recolour, resolved against that model's authored glTF
// materials — gltfio names its material instances after the glTF material, so
// the renderer applies these by name.
struct MatTint { std::string name; uint32_t rgb = 0xffffff; };

// One coloured rectangle of the asset gallery's flat ground. Post-corpus.
struct GalleryPad { float x0 = 0, z0 = 0, x1 = 0, z1 = 0; uint32_t color = 0; };
// One thing stood on a pad. `scale` is the uniform GLB (or rocket) scale; the
// yaw is the gallery's three-quarter, not a track heading.
struct GallerySpot {
  uint32_t cat = 0, channel = 0, slot = 0;
  float x = 0, z = 0, yaw = 0, scale = 1;
};

struct Theme {
  RoadPalette road;
  float carShadowOpacity = 0.0f;  // zero uses the renderer's default
  float horizonGlow = 0.0f;  // sunward tint at the horizon
  uint32_t sky[3] = { 0x59a7e8, 0x8ecae6, 0xc8e9f2 };  // zenith / horizon / below
  // How fast the dome climbs from the horizon's colour to the zenith's: the
  // mix's exponent over the sine of the elevation. Lower turns the sky above a
  // chase camera's horizon to the zenith's sooner, where two far-apart colours
  // (the canyon's dust over a blue) would otherwise meet as a third, a mauve.
  // Post-corpus, like groundBase.
  float skyCurve = 0.65f;
  uint32_t fog = 0x8ecae6;        // race + overview + perimeter fog AND the background
  uint32_t hillShape = HILL_DOME;
  std::vector<uint32_t> hills = { 0x8cc578, 0x7cb86a, 0x9bce86 };
  ScenerySpec scenery;
  PropsSpec props;
  std::vector<uint32_t> landmarks;
  uint32_t structure = 0x9aa1b4;  // pillars / poles / loop shafts (toy concrete)
  // Non-empty: the bridge pillars are a toy kit's stacked cylinders, one
  // colour per piece round this list, on a foot disc under a cap (Helix's
  // marble kit). Empty: piers of `pier`'s make.
  std::vector<uint32_t> structureStack;
  PierSpec pier;
  uint32_t groundKind = GROUND_LAWN;
  // The ground canvas's base colour where a track's land is not its kind's
  // own (a hay-yellow down, a water meadow); 0 keeps the kind's. A landform
  // tint only multiplies, so it cannot warm or lighten a lawn. Post-corpus
  // (theme_check does not serialize it).
  uint32_t groundBase = 0;
  float fogTune = 1;              // scalar on the RACE + lobby-perimeter fog distances
  KeyLight key;
  HemiLight hemi;
  CloudSpec clouds;
  uint32_t gate = 0xffffff;       // near-white grade over the start/finish gate
  GantrySpec gantry;
  uint32_t boost = 0x22c9b6;      // the biome's ONE speed-accent identity colour
  bool hasWater = false;
  WaterSpec water;
  HazeSpec haze;
  AmbientSpec ambient;
  // THE CUP'S AMBIENT LIFE, beside its weather: what tells the places apart in
  // the corner of the eye (petals by Cloverleaf's cherries, motes in the
  // playroom's sunbeam).
  // The same cloud as `ambient` (vpoint.mat), a second draw; none on snow,
  // whose weather is its life, nor on the beach or in the canyon. Post-corpus, and left out of
  // the lite tier.
  AmbientSpec life;
  BirdSpec birds;
  KiteSpec kites;
  bool hasPlane = false;
  PlaneSpec plane;
  BalloonSpec balloon;
  bool hasIce = false;
  IceSpec ice;
  SlickSpec slick;
  SetSpec set;
  std::vector<Landform> land;
  // One entry per `scenery.models` index, filled by resolve_model_tints() once
  // the shell has handed over that model's bytes. Empty until then.
  std::vector<std::vector<MatTint>> modelTints;
  // THE ASSET GALLERY (showcase_theme). Post-corpus, like `life` and
  // `modelTints`: theme_check does not serialize these, and resolve_theme
  // leaves them off, so a race theme never carries a pad. The renderer reads
  // the fields and does not call showcase.cc — it may not link that code.
  bool gallery = false;
  // The sheet under the pads. A step darker than the kit pad so that pad
  // reads as a pad. 0 off a race theme.
  uint32_t galleryGround = 0;
  std::vector<GalleryPad> galleryPads;
  std::vector<GallerySpot> gallerySpots;
  std::vector<std::string> galleryCars;   // kit car GLB base names, slot order
  std::vector<std::string> galleryNamed;  // always-loaded item GLBs, slot order
};

// ---- boost accent -----------------------------------------------------------
// Every boost SURFACE derives from one identity hex, so the pad disc, the launch
// strip, the under-car aura, the wind streaks and the HUD chip read as one
// accent per biome. Keep the recipe here so all surfaces stay in lockstep.
struct BoostShades {
  uint32_t base;    // the biome accent itself
  uint32_t light;   // pad-disc bright core
  uint32_t dark;    // pad-disc rim
  uint32_t strip;   // flat launch-strip body
  uint32_t disk;    // under-car aura tint
  uint32_t streak;  // near-white wind streak with the accent's cast
  uint32_t icon;    // HUD item-chip stroke — darkened for contrast on paper
};

// INLINE, in the header, because the RENDERER is the biggest consumer of these
// shades and may not link libttp-runtime (neither library may link the other, or
// libttp-runtime would stop building on the legs with no Filament SDK — see
// native/CMakeLists.txt). It reaches theme.h by include path alone, so anything
// it must AGREE with has to be callable from a header.
//
// It used to re-derive them instead, with its own float/lround copy of mixHex
// against this file's double/floor one, and four coefficients retyped as
// literals. Four of the five stayed in step by luck; the fifth, the wind streak,
// was a hardcoded 0xdffcf8 that matches no biome's accent at all — so the one
// surface no biome drove was the one the recipe below names last. `boostShades`
// is pinned shade-by-shade for all six biomes by the frozen theme corpus, which
// is exactly the gate the renderer's copy could never be under.
//
// double, not float, and floor(x + 0.5) rather than lround: this is themes.js's
// arithmetic, and the corpus was recorded off it.
inline uint32_t mix_hex(uint32_t hex, double t) {
  const double to = t >= 0 ? 255.0 : 0.0, a = t < 0 ? -t : t;
  const auto m = [&](uint32_t c) -> uint32_t {
    return (uint32_t) std::floor((double) c + (to - (double) c) * a + 0.5);
  };
  return (m((hex >> 16) & 255) << 16) | (m((hex >> 8) & 255) << 8) | m(hex & 255);
}

inline BoostShades boost_shades(uint32_t hex) {
  BoostShades s;
  s.base = hex;
  s.light = mix_hex(hex, 0.55);    // pad-disc bright core (radial-gradient centre)
  s.dark = mix_hex(hex, -0.42);    // pad-disc rim (radial-gradient edge)
  s.strip = mix_hex(hex, -0.12);   // flat launch-strip body — reads as paint
  s.disk = mix_hex(hex, 0.15);     // under-car aura tint: the SATURATED accent, small lift
  s.streak = mix_hex(hex, 0.86);   // near-white wind streak with the accent's cast
  s.icon = mix_hex(hex, -0.2);     // HUD item-chip stroke — darkened for paper
  return s;
}

// ---- resolution -------------------------------------------------------------

// The biome names, in the order the ?biome= override list shows them.
int biome_count();
const char* biome_name(int index);          // nullptr out of range
bool has_biome(const char* name);

// Cup id -> biome name; unknown, unlisted or null -> "grass".
const char* biome_for_cup(const char* cupId);
// Track id -> biome name, via that track's cup (an unknown or cupless track,
// which is what every dev-only surface is, resolves to "grass").
const char* biome_for_track(const char* trackId);

// The fully resolved palette for a biome on a track. An unknown biome name
// resolves to grass, matching themeForCup's fallback. `trackId` reaches the
// track's own patch over its biome (weather, props, carriers), the shoreline
// seed and the set pieces. Its props keep the biome's slot order
// (ttp_theme_prop_models), whatever order the patch named them in.
//
// In the LITE tier in force (detail.h) a piece authored `lite: false` is left
// out, and every model with a lite build is named by it (lite_models), so the
// shell fetches and the renderer builds the lite world from the same lists.
// A piece or a form authored `look` is in the list only while that REVIEW
// LOOK is in force (look_in_force).
Theme resolve_theme(const char* biomeName, const char* trackId);

// THE REVIEW LOOK IN FORCE: what ttp_display_review_look last named, "" (the
// shipped world) until one is. Process state, like detail_in_force.
inline std::string& look_in_force() {
  static std::string look;
  return look;
}

// Each model that has a lite build (<model>-lite.glb, TTP_LITE_MODELS) renamed
// to it, in place.
void lite_models(std::vector<std::string>& models);

// The recolour table for `model`, resolved against that model's own authored
// glTF materials.
//
// buildScenery baked `tint` into vertex colours for UNTEXTURED models: a plain
// hex repaints the whole model, a map is keyed by each part's AUTHORED colour (a
// palm's fronds and trunk differ). `glb` is the model's raw GLB bytes, whose
// JSON chunk names the materials and their linear baseColorFactors; the theme's
// keys are authored as sRGB hex, so the factors convert before the lookup.
// Returns empty when nothing tints that model, or the bytes are
// missing/unparseable (which simply renders it in its authored colours).
//
// NO BIOME ARGUMENT: a recolour belongs to the model, so the same model looks
// the same wherever it is planted. theme.cc's table says what that costs.
std::vector<MatTint> resolve_model_tints(const std::string& model,
                                         const uint8_t* glb, size_t len);

}  // namespace rt
}  // namespace ttp
