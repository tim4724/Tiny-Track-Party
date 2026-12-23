#include "ttp/theme.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <initializer_list>

#include "generated/track_defs.h"
#include "ttp/canonical.h"
#include "ttp/detail.h"
#include "ttp/glb_mesh.h"
#include "ttp/json_parse.h"
#include "ttp/race_track.h"

namespace ttp {
namespace rt {
namespace {

// ---------------------------------------------------------------------------
// Ambient motion presets (trackPayload.js AMB_KINDS). A theme names the KIND and
// the preset supplies the motion; explicit fields on the theme override it.
// ---------------------------------------------------------------------------
void ambientKind(AmbientSpec& a, uint32_t kind) {
  a.kind = kind;
  switch (kind) {
    case AMB_FLAKE:  a.size = 0.3f;  a.opacity = 0.85f; a.fall = 1;     a.wind = 0.7f; a.bob = 0;     a.band = 1;     break;
    case AMB_MOTE:   a.size = 0.13f; a.opacity = 0.5f;  a.fall = 0.05f; a.wind = 0.4f; a.bob = 0.4f;  a.band = 0.5f;  break;
    case AMB_SAND:   a.size = 0.17f; a.opacity = 0.4f;  a.fall = 0;     a.wind = 9;    a.bob = 0.5f;  a.band = 0.1f;  break;
    case AMB_POLLEN: a.size = 0.15f; a.opacity = 0.5f;  a.fall = 0.1f;  a.wind = 1.2f; a.bob = 0.6f;  a.band = 0.35f; break;
    // The life's own: a petal sinks slowly and sways, low.
    case AMB_PETAL:  a.size = 0.26f; a.opacity = 0.95f; a.fall = 0.3f;  a.wind = 1.4f; a.bob = 1.0f;  a.band = 0.12f; break;
    // Rain: thin, fast and driven, from the whole height of the air; the
    // renderer turns its `wind` at every cell's camera (vpoint.mat). `fall`
    // is exact in a half (the per-cell cull's slack grows with what a
    // mediump load could round off it, times the race's seconds).
    case AMB_RAIN:   a.size = 0.08f; a.opacity = 0.4f;  a.fall = 8;     a.wind = 12;   a.bob = 0;     a.band = 1;     break;
    // An unlisted kind takes the flake preset, exactly as AMB_KINDS[kind] || AMB_KINDS.flake did.
    default:         a.size = 0.3f;  a.opacity = 0.85f; a.fall = 1;     a.wind = 0.7f; a.bob = 0;     a.band = 1;     break;
  }
}

// The road palette's derived fallbacks: `dash` follows `line`, and both `skirt`
// and `shoulder` follow `asphalt`. Call AFTER the biome's own road overrides so
// a biome that only repaints the deck still gets a matching belly and shoulder.
void deriveRoad(RoadPalette& r, bool dashSet, bool skirtSet, bool shoulderSet) {
  if (!dashSet) r.dash = r.line;
  if (!skirtSet) r.skirt = r.asphalt;
  if (!shoulderSet) r.shoulder = r.asphalt;
}

// The scenery<i>.glb index order: the tree models deduped in first-appearance
// order, then the bush donor if it is not already among them.
void deriveModels(ScenerySpec& s) {
  s.models.clear();
  const auto add = [&](const std::string& m) {
    for (const std::string& seen : s.models) if (seen == m) return;
    s.models.push_back(m);
  };
  for (const TreeSpec& t : s.trees) add(t.model);
  if (s.hasBush) add(s.bush.model);
}

// ---------------------------------------------------------------------------
// Green-parkland scenery, shared by every biome that keeps the grass world
// (grass + sunset: golden light over the SAME trees is the sunset look).
// No kit fir stands on a lawn: the trees are our own build
// (scripts/blender/set_prototypes.py, the tree_* pieces), one family per
// backyard track, the same trees its set pieces are made of. The list names
// every family, because the shell fetches a biome's scenery by the BIOME
// (ttp_theme_scenery_models); a track picks its own by weight (lawnTrees),
// and a lawn outside the cup wears the oak.
// ---------------------------------------------------------------------------
ScenerySpec grassScenery() {
  ScenerySpec s;
  s.trees = {
    { "set-tree-oak", 1.0f, 1.0f, 0.4f },           // Pretzel's faceted broadleaf
    { "set-tree-cherry", 0.0f, 0.8f, 0.7f },        // Cloverleaf's blossom, pink, young to old
    { "set-tree-cherry-white", 0.0f, 0.8f, 0.7f },  // and white
    { "set-tree-alder", 0.0f, 0.95f, 0.45f },       // Tangle's tall dark wood
    { "set-tree-willow", 0.0f, 0.95f, 0.3f },       // and its willows
    { "set-tree-apple", 0.0f, 1.3f, 0.6f },         // Ribbon's round orchard tree
  };
  s.hasBush = true;
  s.bush = { "set-lawn-shrub", 0.9f, 0.5f, 0.0f };
  s.mixTree = 0.62f; s.mixBush = 0.9f;
  s.rocks = { 0x767c8c, 0x6a7080, 0x80869a };  // slate: pale stone read as dropped concrete on the grass
  s.rockS[0] = 0.3f; s.rockS[1] = 0.45f;
  s.density = 0.62f;
  // Near-field pass (own rand stream — the scatter above is untouched):
  // a farm meadow down the verge, in runs: poppies and ox-eyes, a few
  // cornflower-blue spires, long grass. Each track grows its own mix.
  s.clutter = { { CL_POPPY, 0.32f, { 0xe23a2e, 0xee4b38 } }, { CL_DAISY, 0.26f, { 0xfffaf0 } },
                { CL_LUPIN, 0.1f, { 0x5b7fe6 } }, { CL_GRASS, 0.32f, { 0x8fc25a, 0xa9cf66 } } };
  s.clutterDensity = 0.8f;
  s.clutterRuns = true;
  deriveModels(s);
  return s;
}

// ---------------------------------------------------------------------------
// The biomes.
// ---------------------------------------------------------------------------

// ── grass — the canonical Sunny Circuit biome. Every value here is the VERBATIM
// constant the renderer used before theming existed; do not drift it, or the
// Backyard cup (which resolves to grass) changes look.
// Shared by grass and sunset, the grassScenery() rule: one authored list, two
// light rigs.
PropsSpec gardenProps() {
  PropsSpec p;
  // Hay bales line the kerb the way they line a real one, among crates and
  // road-works lights (a lamp authored at street scale, so staged at well
  // over twice its size). Only here: road works mean something on a country
  // road, and nothing on a beach, a ski run or a bedroom floor.
  p.models = { "prop-hay", "prop-crate", "construction-light" };
  p.scatterDensity = 0.28f;
  p.scatter = { { 0, 0.52f, 0.85f, 0.4f, false, true }, { 1, 0.28f, 0.9f, 0.25f },
                { 2, 0.20f, 2.4f, 0.4f, true, true } };
  return p;
}

Theme grassTheme() {
  Theme t;
  t.sky[0] = 0x267dda; t.sky[1] = 0x8ddcec; t.sky[2] = 0xffefd2;
  t.fog = 0xb8e6e5;
  t.boost = 0x22c9b6;  // the classic teal — the canonical backyard accent
  t.hemi = { 0xffffff, 0x9aa68f, 2.2f };
  t.key = { 0xfff1d0, 1.4f };
  t.groundKind = GROUND_LAWN;
  t.groundBase = 0x69be58;
  t.road.asphalt = 0x464e67;
  t.road.kerbB = 0xfff3d9;
  // The strip is dark grey gravel (the user's pick over a pale path's); long
  // grass read green on green. The road is a flat slab with a sudden drop to
  // it (the user's too), its white edge line kept on top.
  t.road.sand = 0x6f7379; t.road.rut = 0xc4c2be; t.road.rutInk = 1.6f; t.road.stripCue = "sand_gravel";
  t.road.sandStep = -0.03f;
  // Brief puffs of dark dust stay visible against the grey gravel.
  { const float gravel[7] = { 1.0f, 0.76f, 1.05f, 1.04f, 0.65f, -0.68f, 1.15f };
    for (int k = 0; k < 7; k++) t.road.dust[k] = gravel[k]; }
  t.hills = { 0x65be63, 0x4ca773, 0x85d25d };
  // The Backyard is a PLACE, not the default: garden clutter trackside, drifting
  // pollen in the sun, and a hot-air balloon over the meadow. The cup's four
  // tracks take their own from this (backyardTrack): no giants, and the
  // balloon over Ribbon's fete alone.
  ambientKind(t.ambient, AMB_POLLEN); t.ambient.count = 7; t.ambient.tint = 0xfff2c4;
  t.balloon = { { 0xd94f3d, 0xf5f0e2 }, 44, 6 };
  t.landmarks = { LM_GNOME, LM_DOGHOUSE, LM_PICNIC };
  t.scenery = grassScenery();
  t.props = gardenProps();  // hay bales and toy crates on the verge
  // A garden's bridges stand on painted concrete: a pale shaft on a raw
  // concrete footing, under a cap each track paints its own colour
  // (backyardTrack).
  t.pier = { PIER_PAINTED, 0xece6d8, 0, 0xaaa79e, 0xaaa79e, 0 };
  deriveRoad(t.road, false, false, false);
  return t;
}

// ── sunset — golden hour over the grass world (no cup since the stunt cup went
// playroom; reachable via ?biome=sunset). SAME grass ground + scenery as grass:
// the warm key light alone turns the green grass golden.
Theme sunsetTheme() {
  Theme t;
  t.sky[0] = 0x5e74c0; t.sky[1] = 0xffb878; t.sky[2] = 0xffd9a8;
  t.fog = 0xffb878;
  t.boost = 0x4f7ce6;  // deep sky blue — teal turns muddy in the warm key
  t.hemi = { 0xffd0a0, 0x8c7a66, 2.0f };
  t.key = { 0xffa850, 1.55f };
  t.groundKind = GROUND_LAWN;
  t.hills = { 0xc69a86, 0xb98a72, 0xd0a890 };
  ambientKind(t.ambient, AMB_POLLEN); t.ambient.count = 8; t.ambient.tint = 0xffd9a0;
  t.balloon = { { 0xf2c14e, 0x8a76d8 }, 46, 6 };
  t.landmarks = { LM_GNOME, LM_DOGHOUSE, LM_PICNIC };  // the same backyard, later in the day
  t.scenery = grassScenery();
  t.props = gardenProps();  // the same garden, later in the day
  deriveRoad(t.road, false, false, false);
  return t;
}

// ── beach — the Easy on-ramp biome. A turquoise water ring surrounds the sand
// past the dunes, and the dune hills rise out of it as headlands.
Theme beachTheme() {
  Theme t;
  t.sky[0] = 0x008de0; t.sky[1] = 0x82e0eb; t.sky[2] = 0xffedc9;
  t.fog = 0xb9e8e2;
  t.boost = 0x1fc0c9;  // bright aqua — the one biome whose accent echoes its scenery
  t.hemi = { 0xffffff, 0xd2bd8a, 2.35f };
  t.key = { 0xfff0cf, 1.55f };
  t.groundKind = GROUND_SAND;
  // Two dune tones + one scrub-grass green: a vegetated headland every third
  // feature keeps the coast from reading as bare desert dunes.
  t.hills = { 0xe6d29a, 0xefe2b3, 0x9fc48e };
  t.hillShape = HILL_ISLAND;  // the sea must show BETWEEN the hills
  // `wet` is the damp-sand tint: the SAND's own hue taken darker and MORE
  // saturated, because water deepens sand's colour.
  t.hasWater = true;
  t.water.foam = 0xf2fbf5; t.water.shallow = 0x29cfbb;
  t.water.deep = 0x007eae; t.water.wet = 0x7d5f34;
  t.fogTune = 1.3f;  // clear seaside air: the water must read from track level
  // A cool road keeps the warm sand and the rescue colours legible at a distance.
  t.road.asphalt = 0x48536d;
  t.road.sand = 0xf5cc84;
  t.road.kerbA = 0xf75436; t.road.kerbB = 0xfff1cc;
  t.road.rutInk = 1.2f;                              // dry sand barely holds a track; its cloud is the tell
  // Short, pale puffs with a bright edge above the warm sand.
  { const float cloud[7] = { 1.2f, 1.05f, 1.16f, 1.28f, 1.0f, 0.57f, 1.26f };
    for (int k = 0; k < 7; k++) t.road.dust[k] = cloud[k]; }
  deriveRoad(t.road, false, false, false);
  t.structure = 0x9a7b55;  // overpass supports stay timber piles — pier flavour
  t.pier = { PIER_TIMBER, 0, 0, 0x7a5f40, 0, 0 };   // a post under a cap beam
  t.landmarks = { LM_LIGHTHOUSE, LM_SAILBOAT, LM_UMBRELLA, LM_SANDCASTLE };
  // Gulls working the shoreline, flapping busily.
  t.birds.count = 4; t.birds.tint = 0x51616d; t.birds.size = 3.0f; t.birds.y = 13;
  t.birds.rc = 100; t.birds.rb = 32; t.birds.speed = 0.26f; t.birds.flap = 1; t.birds.flapHz = 2.1f;
  t.kites.count = 2; t.kites.tints = { 0xd94f3d, 0x3f8fd1 }; t.kites.size = 2.8f; t.kites.y = 13;
  t.gate = 0xfff1de;  // sun-bleached gate grade
  t.gantry.pylon = 0xfff6eb; t.gantry.hasRings = true; t.gantry.rings = 0xff5040;
  t.gantry.finial = 0xff5040;  // lighthouse posts — echoes the beacon landmark
  // Palms over weathered sandstone boulders, scattered sparser than parkland so
  // the beach reads open and airy.
  ScenerySpec& s = t.scenery;
  s.trees = { { "palm-tall", 0.55f, 1.6f, 0.6f }, { "palm-bend", 0.45f, 1.5f, 0.6f } };
  s.hasBush = false;
  s.mixTree = 0.45f; s.mixBush = 0.45f;  // no bushes; the rest rolls "rock"
  s.rocks = { 0xdccfa8, 0xcfbd90, 0xbca878 };
  s.rockS[0] = 0.55f; s.rockS[1] = 0.75f;  // boulder-sized, not pebbles
  s.density = 0.5f;
  // Tide-line finds close to the road, in the beach's warm coral/cream family.
  s.clutter = { { CL_SHELL, 0.45f, { 0xf5ead8, 0xecc8b4, 0xd9b8c4 } },
                { CL_STARFISH, 0.3f, { 0xe4784f, 0xd95f6a } },
                { CL_DRIFTWOOD, 0.25f, { 0xcbb794, 0xb8a686 } } };
  s.clutterDensity = 0.28f;
  deriveModels(s);
  // Washed-up freight above the tide line: crates. No rowing boats: the
  // scatter stands by the road, a long way up the sand from the water, and
  // a boat there was left high and dry. No fence — the coast stays open to
  // the water. The pirate leavings are Cove's alone (pirateCove, applied in
  // resolve_theme): a chest or a cannon on every beach told the cup one
  // story four times.
  t.props.models = { "prop-crate" };
  t.props.scatterDensity = 0.11f;
  t.props.scatter = { { 0, 1.0f, 0.9f, 0.3f } };
  // No ambient life: the spray once thrown up along the surf read as a glow
  // in front of the rocks.
  return t;
}

// Shells and starfish on the sand and no driftwood: a stick lying alone by
// the road read as litter. The density comes down by driftwood's share, so
// the shells and starfish stand as they did. Driftwood keeps its sticks: the
// storm's timber is its story (stormBeach).
void shellsAndStarfish(Theme& t) {
  ScenerySpec& s = t.scenery;
  s.clutter = { { CL_SHELL, 0.6f, { 0xf5ead8, 0xecc8b4, 0xd9b8c4 } },
                { CL_STARFISH, 0.4f, { 0xe4784f, 0xd95f6a } } };
  s.clutterDensity *= 0.75f;
}

// Cove is a pirate island and nothing else. The holiday beach goes: its
// lighthouse, sailboat, parasol and sandcastle landmarks, the kites, and the
// lighthouse bands on the gantry, whose posts stand as timber instead. The
// pirate leavings come in as its props. Sand, sea, palms, rocks, shells and
// gulls are the island's own and stay. The Pirate Kit is authored large
// against a toy car (its barrel is taller than one), so its pieces stand at
// about half size, and the small ones stand on the verge.
void pirateCove(Theme& t) {
  // The jungle's own undergrowth comes down to the road.
  t.scenery.clutter = { { CL_GRASS, 0.75f, { 0x5fae4a, 0x7cc04f } },
                        { CL_SHELL, 0.15f, { 0xf5ead8, 0xecc8b4, 0xd9b8c4 } },
                        { CL_STARFISH, 0.1f, { 0xe4784f, 0xd95f6a } } };
  t.scenery.clutterDensity = 0.8f;
  t.scenery.clutterRuns = true;
  t.landmarks.clear();
  t.kites.count = 0;
  t.kites.tints.clear();
  t.gantry.pylon = t.structure;
  t.gantry.hasRings = false;
  t.gantry.finial = 0x38383d;
  // Its boats are on the water (the ship's longboat, the one tied at the
  // jetty), none left on the sand by the road.
  t.props.models = { "prop-crate", "pirate-barrel", "pirate-chest", "pirate-crate",
                     "pirate-cannon", "pirate-flag" };
  t.props.scatterDensity = 0.24f;
  t.props.scatter = { { 0, 0.12f, 0.9f, 0.3f }, { 1, 0.23f, 0.42f, 0.12f, false, true },
                      { 2, 0.15f, 0.42f, 0.1f, false, true }, { 3, 0.2f, 0.55f, 0.15f },
                      { 4, 0.16f, 0.5f, 0.1f, true, true }, { 5, 0.14f, 0.5f, 0.15f } };
}

// The other three beaches each tell their own story, and the holiday
// postcard (lighthouse, sailboat, parasol, sandcastle) only stays where it
// belongs to it. Sand, sea, palms, shells and gulls are the island's own.
//
// Tidepool is the reef at low tide: no postcard and no kites, the boulders
// the reef's own grey stone, starfish and shells on the sand rather than
// driftwood, and the gantry's posts in the lifeboat
// station's cream and vermilion. No trees: a windswept reef coast and its grassy downs are
// treeless, and the cup's palms are the pirates' island's and the holiday
// beach's (round 46: the coast's own pines went, their green was wrong).
// Every spot that would have rolled a tree rolls a boulder instead, so the
// density falls by the trees' share to leave the boulders as they were.
void lowTideReef(Theme& t) {
  t.landmarks.clear();
  t.kites.count = 0;
  t.kites.tints.clear();
  t.gantry.pylon = 0xfff1cc; t.gantry.hasRings = true; t.gantry.rings = 0xf75436;
  t.gantry.finial = 0xe4784f;
  ScenerySpec& s = t.scenery;
  s.mixTree = 0; s.mixBush = 0;
  s.density *= 0.55f;
  s.rocks = { 0xac9f8c, 0x887b72, 0x726867 };
  // Marram on the sand in runs, the finds lying in it.
  s.clutter = { { CL_GRASS, 0.7f, { 0x9fb765, 0xb9c477 } },
                { CL_SHELL, 0.12f, { 0xf5ead8, 0xecc8b4, 0xd9b8c4 } },
                { CL_STARFISH, 0.18f, { 0xe4784f, 0xd95f6a, 0xf2c14e } } };
  s.clutterDensity = 0.8f;
  s.clutterRuns = true;
  t.props.models = { "prop-crate" };
  t.props.scatter = { { 0, 1.0f, 0.9f, 0.3f } };
  t.props.scatterDensity = 0.1f;
}

// Driftwood is a storm beach: the gulls more of them and harder at it in the
// wind, no kites and none of the postcard: the track's own light station on
// its dune is the coast's one lighthouse (a second on an islet offshore read
// as a mistake). Driftwood lies thick along the
// tide line, the freight the sea brought in is crates, and the gantry is
// timber, like the trunk. No palms: the trees here are dead.
// The storm is still on: a slate overcast over a grey-green sea,
// the sun a weak one behind it, and rain driven across the lap. The light
// comes down by a sixth, no more, and the fog keeps the beach's reach: the
// road and the cars read as they did, and no corner is hidden. The rain is
// the snow cup's cloud (vpoint.mat) drawn as streaks, at under its lightest
// day's count.
void stormBeach(Theme& t) {
  t.road.sand = 0xd9bf90;
  // Damp sand settles close to the tyre under the squall.
  { const float wet[7] = { 1.0f, 0.85f, 1.12f, 1.16f, 0.58f, -0.24f, 1.08f };
    for (int k = 0; k < 7; k++) t.road.dust[k] = wet[k]; }
  t.sky[0] = 0x55657a; t.sky[1] = 0x9db0bc; t.sky[2] = 0xb3c2c8;
  t.fog = 0x9db0bc;
  t.hemi = { 0xe9eff4, 0xc9b78a, 2.1f };
  t.key = { 0xf4f1e6, 1.3f };
  t.clouds = { 9, 0.75f, 1.5f, 0.3f, 0x8d98a4 };  // low, heavy, grey
  t.water.shallow = 0x5fb3ab; t.water.deep = 0x2c7391;
  ambientKind(t.ambient, AMB_RAIN); t.ambient.count = 2000; t.ambient.tint = 0xe4ecf2;
  t.landmarks.clear();
  t.kites.count = 0;
  t.kites.tints.clear();
  t.birds.count = 6; t.birds.speed = 0.34f; t.birds.flapHz = 2.8f;
  t.gantry.pylon = 0x8a6a46; t.gantry.hasRings = false; t.gantry.finial = 0xfff6eb;
  ScenerySpec& s = t.scenery;
  // No living tree on a coast the storm killed the trees of: the snags are
  // its one tree family (set_prototypes.py drift_snag), so the seeded palms
  // go. Every spot that would have rolled one rolls a boulder instead, so
  // the density falls by the palms' share to leave the boulders as they were.
  s.mixTree = 0; s.mixBush = 0;
  s.density *= 0.55f;
  s.clutter = { { CL_GRASS, 0.6f, { 0xa8ad6a, 0xc2ba7c } },
                { CL_DRIFTWOOD, 0.25f, { 0xcbb794, 0xb8a686, 0x9a8a70 } },
                { CL_SHELL, 0.1f, { 0xf5ead8, 0xecc8b4 } },
                { CL_STARFISH, 0.05f, { 0xe4784f } } };
  s.clutterDensity = 0.8f;
  s.clutterRuns = true;
  t.props.models = { "prop-crate" };
  t.props.scatter = { { 0, 1.0f, 0.9f, 0.3f } };
  t.props.scatterDensity = 0.22f;
}

// A brighter kerb bevel and a deeper contact shadow give the cars and
// the road edge more contrast without changing the asphalt.
void roadAccents(Theme& t) {
  t.road.kerbHighlights = true;
  t.carShadowOpacity = 0.73f;
}

// Riptide is the surf patrol's beach: its parasols and its tower are the
// holiday here, so the procedural parasol and sandcastle go; the lighthouse,
// the sailboat and the kites stay, and the gantry keeps the lifeguard's red
// and white. A town beach is raked (shellsAndStarfish).
void surfPatrol(Theme& t) {
  roadAccents(t);
  t.sky[0] = 0x116bd9; t.sky[1] = 0x90ecf3; t.skyCurve = 0.47f;
  t.clouds = { 8, 0.83f, 1.52f, 0.32f, 0xf8ffff };
  t.horizonGlow = 0.27f;
  t.landmarks = { LM_LIGHTHOUSE, LM_SAILBOAT };
  shellsAndStarfish(t);
}

// The snow cup's four tracks are four places, so each carries its own idea
// round the lap past its set pieces: the scatter's Holiday Kit leavings, and
// where it says something, the kerb banks and the gantry. One entry per
// scatter model: (name, weight, s0, s1, face, verge).
struct SnowProp { const char* model; float w, s0, s1; bool face, verge; };
void snowProps(Theme& t, std::initializer_list<SnowProp> list) {
  t.props.models.clear();
  t.props.scatter.clear();
  for (const SnowProp& p : list) {
    t.props.scatter.push_back({ (uint32_t) t.props.models.size(), p.w, p.s0, p.s1, p.face, p.verge });
    t.props.models.push_back(p.model);
  }
}

// A road through the snow is edged by what the plough threw up, not by a
// racing kerb: a lumpy white bank up to a little over a car's wheel, slush
// on its road face (RoadPalette::kerbBank). Every snow track but the resort,
// whose banks are its race course's.
void ploughBanks(Theme& t) {
  t.road.kerbA = 0xf3f7fb; t.road.kerbB = 0xf3f7fb;
  t.road.kerbH = 0.42f;
  t.road.kerbBank = true; t.road.kerbSlush = 0xa3aab4;
}

// Powder is a ski resort: the banks are the race course's red and blue gate
// colours, the gantry's posts banded like slalom poles, and what lies about
// is the guests' (a snowman by the road). The snowman is the kit's own unit
// tall, as tall as a car is long: at half that it was a speck from the seat.
// The verge carries few of them (the kit snowman is a heavy model, and the
// resort's chalets and lift spend that budget). No loose sled lies about in
// the snow cup: the user sent it back as too plain (round 45). Glacier's dog
// team and the pieces' cargo sledges stay.
void powderResort(Theme& t) {
  // Clear morning sky over the red and blue slalom gates.
  roadAccents(t);
  t.sky[0] = 0x285bc6; t.sky[1] = 0xabebff; t.sky[2] = 0xffeed2;
  t.skyCurve = 0.52f; t.horizonGlow = 0.27f;
  t.fog = 0xb6ddf7; t.groundBase = 0xdcecff;
  t.props.scatterDensity = 0.18f;
  t.road.kerbA = 0xf75655; t.road.kerbB = 0x458ade;
  t.gantry.pylon = t.road.kerbB; t.gantry.hasRings = true; t.gantry.rings = 0xff5040;
  snowProps(t, { { "snowman", 0.12f, 1.0f, 0.2f, true, true }, { "snow-pile", 0.38f, 1.0f, 0.6f, false, false },
                 { "set-snow-boulder", 0.25f, 0.6f, 0.3f, false, false } });
}

// Flurry is a frozen lake below a village: open snow round the ice (fewer
// pines, which also pays for the lake on the long view down its middle leg).
void flurryLake(Theme& t) {
  // Late sun above the lake, peach at the horizon and lilac in the shade.
  t.sky[0] = 0x737bce; t.sky[1] = 0xffd6c3; t.sky[2] = 0xffedd7;
  t.fog = 0xf6e2e0; t.groundBase = 0xe6e2fc;
  ploughBanks(t);
  t.scenery.density = 0.42f;
  // Dogwood round the lake: red stems, the winter's one bright plant.
  t.scenery.clutter = { { CL_REED, 0.4f, { 0x7d3f2c, 0xa8412f } },
                        { CL_GRASS, 0.6f, { 0xd2452f, 0xb93a34 } } };
  t.props.scatterDensity = 0.28f;
  snowProps(t, { { "snow-pile", 0.35f, 1.0f, 0.6f, false, false }, { "set-snow-boulder", 0.15f, 0.6f, 0.3f, false, false },
                 { "snow-bunker", 0.15f, 1.0f, 0.3f, false, false } });
}

// Glacier is wild ice: no cabin, no village leavings and no trees (open
// snow, where the penguins read), rock the ice dropped.
void penguinGlacier(Theme& t) {
  // Nothing grows here either: the wind's drifts, and no plants.
  t.scenery.clutter = { { CL_DRIFT, 1, { 0xf3f7fb, 0xe9eff6 } } };
  t.scenery.clutterDensity = 0.3f; t.scenery.clutterRuns = false;
  // Turquoise sky and blue ice behind the white penguin bibs.
  t.sky[0] = 0x057ba9; t.sky[1] = 0x8ce6ec; t.sky[2] = 0xe8ffff;
  t.fog = 0xb4e4ee; t.groundBase = 0xcbecf8;
  t.landmarks.clear();
  // No tree grows on a glacier (the penguins' climate, not the pines'): no
  // spot rolls one, and the snow biome has no boulder palette, so the seeded
  // scenery places nothing here. Its rock and drifts are the props below.
  t.scenery.mixTree = 0; t.scenery.mixBush = 0;
  t.scenery.density = 0.3f;
  t.fogTune = 1.2f;  // clear alpine air: the range a lap's length away must read from the opening
  ploughBanks(t);
  snowProps(t, { { "snow-pile", 0.35f, 1.0f, 0.6f, false, false }, { "set-snow-boulder", 0.45f, 0.6f, 0.6f, false, false },
                 { "snow-bunker", 0.20f, 1.0f, 0.3f, false, false } });
}

// Avalanche is a pass under a slope that lets go: tumbled snow along the
// road and now and then a trunk a slide snapped (no lone rock on the open
// snow: it read as dropped crates; its rock is the cirque's and the cuts';
// no lone young spruce either: a single small fir of the narrow make beside
// the stands' broad ones read as a tree of another kind, so the firs are
// the stands'), and the gantry's posts banded
// orange and black like the avalanche poles that mark a road through a
// slide path.
void avalanchePass(Theme& t) {
  // Approaching storm. Keep the rescue orange clear against slate blue.
  t.sky[0] = 0x3f5098; t.sky[1] = 0x9ab3cf; t.sky[2] = 0xd7dbf1;
  t.fog = 0xc1cee4; t.groundBase = 0xd8e2f5;
  ploughBanks(t);
  t.gantry.pylon = 0xff7e44; t.gantry.hasRings = true; t.gantry.rings = 0x38383d;
  snowProps(t, { { "snow-pile", 0.85f, 1.0f, 0.6f, false, false }, { "set-snow-log", 0.15f, 1.0f, 0.2f, false, true } });
}

// Each playroom track is one game played on the floor at the toy cars' own
// scale, and the finish gantry wears the track's colours (the snake's green
// and yellow, the sky's blue, the marbles' purple, the castle's red).
//
// Each is also played in a ROOM OF ITS OWN: the wall is a third of most
// frames, so one room made the four tracks one place. A room is its wall
// over the rail, the deeper wall under it, its curtains and their rod
// (playroomTheme's hills list, by index) and its floorboards (groundBase),
// chosen to set off the orange deck and the blue rails.
void room(Theme& t, uint32_t wall, uint32_t dado, uint32_t curtain, uint32_t rod, uint32_t boards) {
  t.hills[5] = wall; t.hills[6] = dado; t.hills[7] = curtain; t.hills[10] = rod;
  t.groundBase = boards;
}
// Oil reads wrong on a toy track, so a playroom slick is poster paint from a
// tipped paint pot. The paint is each room's own: dark and saturated, so it
// reads on the orange deck, and never the boost pads' green or the lane
// dashes' cream.
void playroomSlick(Theme& t, const std::string& track) {
  uint32_t paint = 0x2448d8;                      // the city-night nursery's blue
  if (track == "skysnake") paint = 0x0f7f8c;      // the board-game room: teal
  else if (track == "helix") paint = 0x7434c4;    // the marbles' purple
  else if (track == "gauntlet") paint = 0xc0245e; // the castle's raspberry
  t.slick = { SLICK_PAINT, paint };
}
void playroomTrack(Theme& t, const std::string& track) {
  if (track == "skysnake") {
    // the board-game room: cream over lagoon green, tangerine curtains, pine boards
    room(t, 0xffefcf, 0x3a9394, 0xf3a232, 0x9a7b55, 0xd6b07c);
    t.gantry.pylon = 0x5cb168; t.gantry.finial = 0xf2c14e;
  } else if (track == "skyline") {
    // a city-night nursery: dusk blue over navy, gold curtains and warm floorboards
    room(t, 0x414681, 0x191c4a, 0xffb538, 0xffe1b8, 0xc49970);
    roadAccents(t);
    t.road.kerbA = 0x275bd2; t.road.kerbB = 0x3268df;
    t.gantry.pylon = 0x5a8fd8; t.gantry.finial = 0xfff6eb;
    // the skyway's U stands on stacked toy blocks in two of the rails' blues,
    // so under a town of coloured blocks they read as the track's own
    // supports, not more towers
    t.structureStack = { 0x4a6fc4, 0x6f93df };
    // the town runs its own wooden train round the infield (set-block-town),
    // so the skateboards stand sparser here
    t.props.scatter = { { 0, 1.0f, 3.5f, 0.5f, false, true } };
    t.props.scatterDensity = 0.14f;
  } else if (track == "helix") {
    // the workshop: pale aqua over teal, the marbles' purple at the window, walnut boards
    room(t, 0x9fded7, 0x197e80, 0x9a5add, 0x5b4a3a, 0xa87c54);
    t.gantry.pylon = 0xa878e8; t.gantry.finial = 0xe66a5a;
    // the skyway and both spirals stand on one plain connector blue: a
    // striped stack is a station of the marble run, and posts banded in two
    // blues still striped into a picket along the kerb
    t.structureStack = { 0x4a6fc4 };
    // the marble run's own pieces fill the floor; the loose blocks and
    // marbles strewn across it read as coloured specks at distance
    t.scenery.density = 0.08f;
    t.scenery.clutterDensity = 0.05f;
  } else if (track == "gauntlet") {
    // the castle's hall: pale stone over stone grey, heraldic red on a gold rod, grey oak boards
    room(t, 0xffdeac, 0x67698d, 0xcd3038, 0xd9a441, 0xb5a288);
    t.gantry.pylon = 0xe66a5a; t.gantry.finial = 0xf2c14e;
    // the bridge past the ring stands on the castle's stacked toy blocks
    t.structureStack = { 0xe66a5a, 0x5a8fd8, 0xf2c14e, 0x6cbf6c };
    // One story: nothing lies about this floor that is not the tourney's.
    // The biome's train set and skateboard, its loose blocks, marbles and
    // dominoes are another game's toys; here the scatter is racks of
    // shields and archery butts at the kerb and the sides' banners further
    // out (set_prototypes.py).
    t.scenery.density = 0;
    t.scenery.clutterDensity = 0;
    t.props.models = { "set-tourney-shields", "set-tourney-butt", "set-tourney-banner" };
    t.props.scatterDensity = 0.3f;
    t.props.scatter = { { 0, 0.4f, 1.0f, 0.15f, true, true }, { 1, 0.25f, 1.0f, 0.15f, true, true },
                        { 2, 0.35f, 1.0f, 0.2f, true, false } };
  }
}

// The backyard cup's four gardens, each one idea at the tiny world's own
// scale, where a car is a car: Ribbon's village, Pretzel's treehouse,
// Tangle's mill stream, Cloverleaf's playground (their set pieces and land
// carry it). The grass biome's gnome, kennel and picnic are giants at that
// scale, so no garden keeps them; and no bale or crate is scattered on their verges. Each garden wears its idea on the kerbs and the gantry.
// A track's tree family: the scatter's weights by model, the rest at none.
void lawnTrees(Theme& t, std::initializer_list<std::pair<const char*, float>> mix) {
  for (TreeSpec& tr : t.scenery.trees) {
    tr.w = 0;
    for (const auto& m : mix) if (tr.model == m.first) tr.w = m.second;
  }
}

void backyardTrack(Theme& t, const std::string& track) {
  if (track != "ribbon" && track != "pretzel" && track != "tangle" && track != "cloverleaf") return;
  t.landmarks.clear();
  if (track == "ribbon" || track == "cloverleaf") t.hills = { 0x54b759, 0x3e9f64, 0x85cd54 };
  // The balloon is the fete's: one sky per track (Pretzel's is its kites).
  if (track != "ribbon") t.balloon.panels.clear();
  // Nothing scattered on the verge: a hay bale alone on the lawn belonged to
  // no farm, as a tent pitched alone belonged to no camp. The hay is the
  // farms' (Ribbon's hay meadow, Pretzel's wain).
  t.props.models = { "prop-hay" };
  t.props.scatter = { { 0, 1.0f, 0.34f, 0.08f, false, true } };
  t.props.scatterDensity = 0.0f;
  if (track == "ribbon") {
    roadAccents(t);
    t.sky[0] = 0x1e80dd; t.sky[1] = 0xb9edff; t.sky[2] = 0xfff3cd;
    t.skyCurve = 0.48f; t.horizonGlow = 0.27f;
    t.clouds = { 8, 0.89f, 1.65f, 0.36f, 0xfff9e9 };
    t.fog = 0xb5e6f4;
    // The village: a few fewer trees, so it fits the frame the washing lines
    // had.
    // The kerbs the maypole's blue, the gantry white like the cottages.
    t.scenery.density = 0.55f;
    // One tree family: the orchard's round apple trees, no poplar among them.
    lawnTrees(t, { { "set-tree-apple", 1.0f } });
    t.road.kerbA = 0x339cf2;
    t.gantry.pylon = 0xf8f8fb; t.gantry.finial = 0x339cf2;
    t.pier.cap = 0x339cf2;
  } else if (track == "pretzel") {
    // The children's summer. Timber kerbs and gantry, the treehouse's.
    // The verge gone to hay like the hills: ox-eye and corn marigold in straw.
    t.scenery.clutter = { { CL_DAISY, 0.42f, { 0xfffaf0, 0xffcf3f } }, { CL_LUPIN, 0.1f, { 0xf08ab8 } },
                          { CL_GRASS, 0.48f, { 0xd8c25c, 0xe6cf74 } } };
    t.road.kerbA = 0xb08a5a;
    t.gantry.pylon = 0xb08a5a; t.gantry.finial = 0x22c46e;
    t.pier.cap = 0x22c46e;
    // High summer on the downs: the garden's broadleaf oaks (the trees a
    // racer passes: no set piece repeats a stand of them round the lap, so
    // the scatter is where the downs get their trees, most spots one and
    // fewer of them a shrub or a stone), and the far hills gone to hay.
    lawnTrees(t, { { "set-tree-oak", 1.0f } });
    t.scenery.density = 0.85f;
    t.scenery.mixTree = 0.85f;
    t.hills = { 0x6ab551, 0x529e52, 0x85c75b };
    t.groundBase = 0x65b355;
  } else if (track == "tangle") {
    // The mill's water meadows: open grass mown along the stream, so the
    // stream reads across it, and fewer trees (the hose's lawn used to keep
    // them off half the map), the hay made. Meadow-green kerbs and gantry.
    // Its verge is a wet one: pale reeds, blue and purple spires and ox-eyes in them.
    t.scenery.clutter = { { CL_LUPIN, 0.32f, { 0x8f63e0, 0x6f86ee } }, { CL_DAISY, 0.16f, { 0xfffaf0 } },
                          { CL_GRASS, 0.52f, { 0xb6d873, 0xcfe08a } } };
    t.scenery.density = 0.6f;
    // A wooded valley: tall dark alders and the stream's willows. The meadow
    // is a light, yellow green, so the dark wood stands out of it.
    lawnTrees(t, { { "set-tree-alder", 0.8f }, { "set-tree-willow", 0.2f } });
    t.hills = { 0x79b84e, 0x4f9a58, 0x9acb62 };
    t.groundBase = 0x7cba4f;
    t.road.kerbA = 0x2bb673;
    t.gantry.pylon = 0x2bb673; t.gantry.finial = 0xffc044;
    t.pier.cap = 0x2bb673;
  } else if (track == "cloverleaf") {
    // The park: the gantry in the climbing frame's blue. Its verge is
    // bedded out, no long grass: tulips, one colour to a bed.
    t.scenery.clutter = { { CL_TULIP, 1, { 0xff5a4f, 0xffd23f, 0xff8fc0, 0xffffff } } };
    // The park's trees are its cherries, in blossom.
    // Thin on the open lawn: a park plants its trees in avenues and groves
    // (the set).
    lawnTrees(t, { { "set-tree-cherry", 0.55f }, { "set-tree-cherry-white", 0.45f } });
    t.scenery.density = 0.26f;
    // Petals, pink and white, drifting off the avenues across the road.
    ambientKind(t.life, AMB_PETAL);
    t.life.count = 900; t.life.tint = 0xf2a2ba; t.life.tint2 = 0xfbe4ec;
    t.life.near = "cherry-avenue"; t.life.reach = 9;
    t.gantry.pylon = 0x339cf2; t.gantry.finial = 0xff5040;
    t.pier.cap = 0x339cf2;
  }
}

// ── canyon — hot red-rock badlands (the Hard cup's biome). The air itself is
// the signature: fogTune pulls the chase-cam fog in and low dust banks drift
// across the mesas.
Theme canyonTheme() {
  Theme t;
  // A clear desert blue over the dust: the canyon's one colour that is not
  // the rock's, turning blue just over the mesas (skyCurve) instead of
  // meeting the dust halfway up the frame as a mauve.
  t.sky[0] = 0x0998e8; t.sky[1] = 0xffc096; t.sky[2] = 0xffeda9;
  // Leave a band of pale light between the mesas and the high sky.
  t.skyCurve = 0.42f;
  t.fog = 0xffc8a5;
  t.boost = 0x7a4fd0;  // violet — teal/aqua washes out in the sand-fog
  t.hemi = { 0xffeedd, 0xb9825e, 2.15f };
  t.key = { 0xffdca6, 1.6f };
  t.groundKind = GROUND_REDROCK;
  t.hills = { 0xdb7044, 0xb75543, 0xe89556 };
  t.hillShape = HILL_MESA;  // flat-topped buttes, not meadow mounds
  // Bone-dry air: a few high, stretched, barely-there wisps with a warm dust tint.
  t.clouds = { 3, 0.3f, 1.35f, 0.2f, 0xfff2e2 };
  t.fogTune = 0.72f;  // sand-fog starts noticeably closer than clear air
  t.haze = { 4, 0.16f, 0xe9c9a0, 1 };  // blowing dust at mesa height
  // Desert highway: sun-baked warm asphalt, NO painted edge lines (a dusty
  // shoulder fades to the kerb instead), a faded-yellow centre dash.
  t.road.asphalt = 0x494963;
  t.road.dash = 0xffce4c;
  t.road.edgeLines = false;
  t.road.kerbA = 0xe3552f; t.road.kerbB = 0xffe6bc;  // rust / sand
  t.road.sand = 0xf6b878; t.road.rut = 0xb89e8c; t.road.sandStep = -0.03f; t.road.sandEdge = 0xa9805f; t.road.stripCue = "sand_dirt";     // loose red dirt, a rally shoulder
  // The shoulder is the strip's packed edge band, so the road's edge keeps
  // one colour where the strip stops (a bridge, a tight inside).
  t.road.shoulder = t.road.sandEdge;
  t.road.rutInk = 3.0f; t.road.sandSink = 0.01f;     // soft enough to rut deep
  { const float plume[7] = { 1.25f, 1.27f, 1.1f, 1.36f, 1.23f, 0.18f, 1.06f };   // ...and to hang the biggest cloud
    for (int k = 0; k < 7; k++) t.road.dust[k] = plume[k]; }
  deriveRoad(t.road, /*dashSet=*/true, false, /*shoulderSet=*/true);
  // Grit on the wind: fast low sand streaks under the drifting dust banks.
  ambientKind(t.ambient, AMB_SAND); t.ambient.count = 240; t.ambient.tint = 0xe9c9a0;
  t.structure = 0xb4714d;  // supports read as red-rock columns, not city concrete
  // …built of the rock itself: sandstone in courses, a footing and a cap.
  t.pier = { PIER_STONE, 0, 0xa36443, 0xc4825c, 0x95583a, 0 };
  t.landmarks = { LM_HOODOO };
  // Vultures riding a thermal — soaring, barely a wing-beat.
  t.birds.count = 2; t.birds.tint = 0x3a322c; t.birds.size = 3.6f; t.birds.y = 36;
  t.birds.rc = 150; t.birds.rb = 20; t.birds.speed = 0.1f; t.birds.flap = 0.15f; t.birds.flapHz = 0.5f;
  t.gate = 0xffdec2;  // hot dusty gate grade
  t.gantry.pylon = 0x8a5f3e; t.gantry.finial = 0xfff6eb;  // weathered timber posts
  // Saguaros as the signature silhouette, prickly pear as the low accent:
  // the set pieces' own cacti (set_prototypes.py saguaro), in their dusty
  // grey-green, so a track's scatter and its stands are one family.
  ScenerySpec& s = t.scenery;
  s.trees = { { "set-cactus-saguaro", 0.4f, 0.8f, 0.35f }, { "set-cactus-spear", 0.32f, 0.75f, 0.4f },
              { "set-cactus-pear", 0.28f, 0.9f, 0.5f } };
  s.hasBush = false;
  s.mixTree = 0.4f; s.mixBush = 0.4f;
  s.rocks = { 0xc07a55, 0xa8623f, 0xd39a70 };  // rust -> dusty ochre family
  s.rockS[0] = 0.6f; s.rockS[1] = 0.9f;
  s.density = 0.45f;  // sparser than the shore; deserts read empty on purpose
  // Scrub and red pebbles only: no driftwood, which is the beach's (and dead
  // wood reads as the trees a canyon has none of). The scrub is sagebrush's
  // grey-green, the one green beside the cacti that is not a lawn's.
  // Bleached bunchgrass stands among it, the pale note against the red.
  s.clutter = { { CL_SCRUB, 0.4f, { 0x93a37a, 0x86996c, 0xa3ad86 } },
                { CL_GRASS, 0.4f, { 0xf0d58a, 0xe3c06c } },
                { CL_PEBBLES, 0.2f, { 0xc07a55, 0xa8623f, 0xd39a70 } } };
  s.clutterDensity = 0.8f;
  s.clutterRuns = true;
  deriveModels(s);
  // Supply crates and barrels by the road, among sandstone rocks and stone
  // heaps (Survival Kit, Mini Forest — both authored small, so they stand well
  // over their own size). The crates and barrels are on the verge, where they
  // read; the barrel is the beach's, at the beach's size. The list is every
  // canyon track's: the shell stages a BIOME's props (ttp_theme_prop_models
  // resolves no track), so a track picks among these by slot in its scatter
  // (canyonTrack) and never re-lists them. A list of its own would bind its
  // slots to the biome's models: rocks drawn as crates, lamps as barrels.
  // A band of sagebrush (set_prototypes.py canyon_sage) among them on every
  // track, its grey-green the bloom's partner.
  t.props.models = { "prop-crate", "pirate-barrel", "rock-sand", "stones", "prop-hay", "construction-light",
                     "set-canyon-sage" };
  t.props.scatterDensity = 0.24f;
  t.props.scatter = { { 0, 0.2f, 0.9f, 0.3f, false, true }, { 1, 0.24f, 0.42f, 0.12f, false, true },
                      { 2, 0.28f, 1.5f, 0.6f }, { 3, 0.18f, 1.4f, 0.5f }, { 6, 0.1f, 1.1f, 0.5f } };
  return t;
}

// Each canyon track tells its own story (its `set` and `land` in tracks.js),
// and the biome's scatter and structures follow it. The props are re-chosen
// from the biome's list by slot (0 crate, 1 barrel, 2 sandstone rocks,
// 3 stones, 4 hay, 5 road-works lamp, 6 sagebrush): no story gets another's
// leftovers. The hoodoos and the brush stand on every track: they are the
// badlands themselves, not a story.
//   wash        a dry wash and its canyon: the rock alone, rocks and stones
//   gulch       a gold mine: timber supports like a trestle, crates and
//               barrels of supplies, broken stone, no hay
//   crag        a ranch in butte country: hay by the fences, a barrel, rocks
//   sidewinder  an oil field: road-works lights on the verge, stones
void canyonTrack(Theme& t, const std::string& track) {
  const PropStamp sage = { 6, 0.0f, 1.1f, 0.5f };
  const auto with = [&](PropStamp p, float w) { p.w = w; return p; };
  if (track == "wash") {
    t.props.scatter = { { 2, 0.44f, 1.6f, 0.6f }, { 3, 0.36f, 1.4f, 0.5f }, with(sage, 0.2f) };
  } else if (track == "gulch") {
    t.structure = 0x8a6a46;  // timber, like the mine's own trestles
    t.pier = { PIER_TIMBER, 0, 0, 0x6e5236, 0, 0 };
    t.props.scatter = { { 0, 0.3f, 0.6f, 0.2f, false, true }, { 1, 0.26f, 0.3f, 0.08f, false, true },
                        { 3, 0.3f, 1.4f, 0.5f }, with(sage, 0.14f) };
  } else if (track == "crag") {
    roadAccents(t);
    t.sky[0] = 0x936491; t.sky[1] = 0xffcb99; t.sky[2] = 0xffe4af;
    t.skyCurve = 0.52f; t.horizonGlow = 0.48f;
    t.clouds = { 3, 0.4f, 1.78f, 0.17f, 0xffedd7 };
    t.road.kerbA = 0xe75d39;
    t.fog = 0xfac596;
    t.props.scatter = { { 4, 0.26f, 0.6f, 0.25f, false, true }, { 1, 0.14f, 0.3f, 0.08f, false, true },
                        { 2, 0.26f, 1.5f, 0.6f }, { 3, 0.2f, 1.4f, 0.5f }, with(sage, 0.14f) };
  } else if (track == "sidewinder") {
    t.props.scatter = { { 5, 0.2f, 2.4f, 0.4f, true, true }, { 2, 0.36f, 1.5f, 0.6f },
                        { 3, 0.3f, 1.4f, 0.5f }, with(sage, 0.14f) };
  }
}

// ── snow — winter alpine (the Medium rung of the ladder). Scenery leans on one
// trick: PINES ONLY. Dropping the round oak and the bushes makes the same kit
// assets read "winter forest" with zero new models.
Theme snowTheme() {
  Theme t;
  t.sky[0] = 0x407cca; t.sky[1] = 0xc0e5ff; t.sky[2] = 0xffebdc;
  t.fog = 0xcde5fa;
  t.boost = 0x2f7de0;  // ski-gate blue — dark-on-white reads on the pale deck
  t.hemi = { 0xedf3fc, 0xb2bdcc, 2.25f };
  t.key = { 0xf4f8ff, 1.45f };
  t.groundKind = GROUND_SNOW;
  t.hills = { 0xeef4f9, 0xdfe9f2, 0xf7fafc };
  t.clouds = { 6, 0.55f, 1.25f, 0.3f, 0xe9edf2 };  // low flat overcast
  // Wet ploughed asphalt between snowbanks: a darker deck (free contrast
  // against the white ground), ice-tinted paint, and kerbs that become plain
  // white banks — wider and taller than a racing kerb. A grey a step off
  // slate: deeper and bluer, the road filled half the picture in dark blue.
  t.road.asphalt = 0x495670;
  t.road.line = 0xd3ebfc;
  t.road.kerbA = 0xeff4f9; t.road.kerbB = 0xdde7f0;  // whisper-contrast bank pair
  // The powder the plough left: as white as fresh snow, piled up towards the
  // bank (the slope is what lights it apart from the bank), its ruts a cold
  // blue shadow, and nothing thrown up off the tyres (the user's pick over a
  // fine low powder). No band at its road edge, the ice-tinted edge line stays: a slush
  // grey one matched the step's lit face beside it, and the two read as one
  // ramp up to the snow instead of a step.
  t.road.sand = 0xe6f3ff; t.road.rut = 0xa8bfe8; t.road.rutInk = 3.2f; t.road.stripCue = "sand_snow";
  t.road.sandStep = 0.03f; t.road.sandSlope = 0.03f; t.road.sandSink = 0.015f;
  t.road.sandDust = false;
  t.road.kerbW = 0.55f; t.road.kerbH = 0.3f;         // squat ploughed bank, not a kerb
  // The slab's sides and belly a pale concrete, not the asphalt: under a
  // crossing the belly filled the top of the picture in near-black slate.
  t.road.skirt = 0x979ba6;
  deriveRoad(t.road, false, true, false);
  ambientKind(t.ambient, AMB_FLAKE);
  t.ambient.count = 3200; t.ambient.size = 0.3f; t.ambient.tint = 0xffffff;
  // A pair of geese crossing high.
  t.birds.count = 2; t.birds.tint = 0x555b66; t.birds.size = 3.4f; t.birds.y = 32;
  t.birds.rc = 140; t.birds.rb = 24; t.birds.speed = 0.12f; t.birds.flap = 0.7f; t.birds.flapHz = 1.3f;
  // Oil slicks read as black stains on ploughed snow — reskin them as ICE
  // sheets. Same spin-out, same cones.
  t.hasIce = true; t.ice = { 0xa9d7ee, 0xf0f8fd };
  t.gate = 0xdfe9f6;  // cold-cast gate grade
  // The finish gantry keeps its celebration red (GantrySpec): it pops against
  // the white world, where blue posts were the lap's one saturated dark blue.
  // Bridges on stone piers: pale granite in courses on a footing, under a
  // dressed cap, snow lying on both. Not slate: a pier stands in the deck's
  // shadow, where slate read near-black, a dark tower in a white world.
  // Vermilion bearing plates under the snow, like the poles on the pass.
  t.pier = { PIER_STONE, 0xabb9c9, 0x8393a8, 0xf15f44, 0x71819b, 0xf3f7fb };
  // The snowman that used to head this list is a Holiday Kit model now, in the
  // prop scatter below — one greeter a track became several a lap.
  t.landmarks = { LM_CABIN };
  // Snow-capped pines from the Holiday Kit — three variants so a treeline never
  // reads as stamped clones.
  ScenerySpec& s = t.scenery;
  s.trees = { { "tree-snow-a", 0.4f, 1.05f, 0.4f },
              { "tree-snow-b", 0.35f, 1.05f, 0.4f },
              { "tree-snow-c", 0.25f, 1.05f, 0.4f } };
  s.hasBush = false;
  s.mixTree = 0.55f; s.mixBush = 0.55f;
  // NO boulder palette: the flat-shaded grey granite this cup used to scatter
  // sat wrong beside the snow-capped rock in the props below, which is the
  // rock this biome has now. An empty palette places none (buildScenery).
  s.rocks = {};
  s.density = 0.55f;
  // Last summer's bulrushes and dry grass standing out of the snow, in runs:
  // a heap of white snow on white snow was never seen, and a low bush under
  // its cap read as a stone.
  s.clutter = { { CL_REED, 0.5f, { 0x7d3f2c, 0xa8412f } },
                { CL_GRASS, 0.5f, { 0xc98f4e, 0xb77a45 } } };
  s.clutterDensity = 0.7f;
  s.clutterRuns = true;
  deriveModels(s);
  // The snow the crates used to stand in for: a greeter by the road,
  // wind-heaped drifts, all Holiday Kit, and faceted rock (the kit's read
  // as stacked crates; set_prototypes.py snow_boulder, at its scale). The SNOWMAN
  // is here rather than in the landmark list it used to head, because a scatter
  // gives several a lap where a landmark gives one a track — and it is the same
  // object either way.
  t.props.models = { "snowman", "snow-pile", "set-snow-boulder", "snow-bunker" };
  t.props.scatterDensity = 0.34f;
  t.props.scatter = { { 0, 0.18f, 1.0f, 0.3f, true, true },  // snowman, at the kerb facing the cars
                      { 1, 0.20f, 1.0f, 0.6f },        // drift
                      { 2, 0.28f, 0.6f, 0.6f },        // rock, small to big
                      { 3, 0.18f, 1.0f, 0.3f } };      // snow bunker
  return t;
}

// ── playroom — the stunt cup's biome: a toy racetrack set up on a sunlit
// playroom floor. Bright orange moulded-plastic deck between solid blue clip-on
// rails; indoors, but still broad daylight.
Theme playroomTheme() {
  Theme t;
  // Indoors there is no blue overhead: over the room's walls the zenith is a
  // warm ceiling, so a racer up on a deck sees no sky above a wall.
  t.sky[0] = 0xf6ecdc; t.sky[1] = 0xf3e3c3; t.sky[2] = 0xfaf0da;
  t.fog = 0xf3e3c3;
  t.boost = 0x39c24a;  // green — complementary pop on the orange deck
  t.hemi = { 0xfff2dc, 0xa88860, 2.2f };  // warm room light, wood-floor bounce
  t.key = { 0xffeac2, 1.5f };             // low afternoon sun through the window
  t.groundKind = GROUND_WOOD;
  // The room round the floor (the renderer's buildRoomRing), each part
  // picking its colour from this list by index: red, blue, yellow, green (the
  // toys', and the bunting's), then the white trim (skirting, dado rail, window frame), the
  // wall over the rail, the deeper wall under it, the curtains, the daylight
  // at the top and the foot of the window, and the curtain rod. hills[0] also
  // tints the controller's cup panel, so the warm red keeps the playroom
  // distinct from beach sand / canyon clay.
  t.hills = { 0xe66a5a, 0x5a8fd8, 0xf2c14e, 0x6cbf6c, 0xfbf6ec, 0x9ccbea, 0x5fae6a,
              0xd9453a, 0x4f9fe6, 0xc0e2f8, 0x9a7b55 };
  t.hillShape = HILL_ROOM;
  // Indoors: no cumulus, just faint warm puffs of sunbeam bloom.
  t.clouds = { 3, 0.22f, 1.3f, 0.3f, 0xffedd2 };
  t.fogTune = 1.25f;  // the tall stunt structures must read from track level
  // The star: orange moulded-plastic track.
  t.road.asphalt = 0xe8731f;   // toy-track orange (bright, not neon — soft-toy rule)
  t.road.dash = 0xfdf4de;      // printed cream lane decal — keeps the speedometer read
  t.road.edgeLines = false;    // moulded plastic has no painted lines
  t.road.patched = false;      // nor repairs — a patch on orange plastic is a stain
  t.road.kerbA = 0x234cb5; t.road.kerbB = 0x315eca;  // solid blue snap-on rails
  t.road.sand = 0x33b576; t.road.rut = 0xbfd1bf; t.road.rutInk = 2.0f; t.road.stripCue = "sand_felt";     // a toy race mat's green felt
  t.road.sandDust = false;                           // felt throws nothing up
  t.road.sandSlope = 0.10f;                          // level with the road, rising to the rail (the user's pick)
  t.road.kerbW = 0.26f; t.road.kerbH = 0.26f;        // beefier rail profile
  t.road.skirt = 0xc25e14;     // darker plastic underside/sides
  deriveRoad(t.road, /*dashSet=*/true, /*skirtSet=*/true, false);
  // Dust motes hanging in the window sunbeams, and a paper airplane on a long
  // lazy glide around the room (REAL 3D — a folded dart that banks into turns).
  ambientKind(t.ambient, AMB_MOTE); t.ambient.count = 11; t.ambient.tint = 0xffdf9e;
  // …and thick in the shaft of window light, wherever a track's sunbeam
  // falls (a set piece named so: the playroom's set-play-sunbeam).
  ambientKind(t.life, AMB_MOTE);
  t.life.count = 500; t.life.size = 0.42f; t.life.opacity = 0.4f; t.life.tint = 0xfff1c8;
  t.life.near = "sunbeam"; t.life.reach = 4; t.life.band = 0.5f;
  t.hasPlane = true;
  t.plane.tint = 0xfaf7ec; t.plane.size = 3.2f; t.plane.y = 22;
  t.plane.rc = 95; t.plane.rb = 32; t.plane.speed = 0.3f; t.plane.bank = 0.4f;
  t.structure = 0x4a6fc4;  // support columns read as the kit's blue connectors
  // No procedural landmarks: the giant blocks, duck, ball, crayons and books
  // were everyday things at many times a toy car's scale. Each track's toys
  // are its set pieces, at their real size (tracks.js `set`); the retired
  // shapes live on in the asset gallery's model bench.
  t.landmarks.clear();
  t.gate = 0xfff3e2;  // warm indoor-light gate grade
  t.gantry.pylon = 0x5cb168; t.gantry.finial = 0xff5040;  // a third primary
  // No trees indoors — the "boulder" channel does all the work: a child's
  // building blocks left about the floor (cubes and long blocks, 3 to 7 cm,
  // the set pieces' own blocks), in the toys' painted primaries. Faceted
  // stones in those colours read as rocks, and a floor has none.
  ScenerySpec& s = t.scenery;
  s.hasBush = false;
  s.mixTree = 0; s.mixBush = 0;  // everything rolls "rock"
  s.rocks = { 0xe66a5a, 0x5a8fd8, 0xf2c14e, 0x6cbf6c };
  s.rockS[0] = 0.5f; s.rockS[1] = 0.7f;  // a block's side
  s.rockBlocks = true;
  s.density = 0.35f;                     // floors are tidier than meadows
  s.clutter = { { CL_BRICK, 0.5f, { 0xe66a5a, 0x5a8fd8, 0xf2c14e, 0x6cbf6c } },
                { CL_MARBLE, 0.3f, { 0x7db8e8, 0xe89a8a, 0x9cd89c } },
                { CL_DOMINO, 0.2f, { 0xf5f2ea } } };
  s.clutterDensity = 0.22f;
  deriveModels(s);
  // The room's one train runs round the walls on its own rails (a track's
  // set-room-train piece), so the floor's scatter lays no train set of its
  // own: a second railway would be another game's. A toy skateboard (a
  // fingerboard's big brother, about 14 cm) left on the floor stands at
  // three and a half times its kit size, by the road.
  t.props.models = { "skateboard" };
  t.props.scatterDensity = 0.18f;
  t.props.scatter = { { 0, 0.75f, 3.5f, 0.5f, false, true } };
  return t;
}

// ---------------------------------------------------------------------------
// The table, and the two lookups over it.
// ---------------------------------------------------------------------------
struct BiomeEntry { const char* name; Theme (*build)(); };
// ORDER IS USER-VISIBLE: it is the ?biome= override list, in both the display's
// debug panel and the gallery.
const BiomeEntry kBiomes[] = {
  { "grass", grassTheme },
  { "sunset", sunsetTheme },
  { "beach", beachTheme },
  { "canyon", canyonTheme },
  { "snow", snowTheme },
  { "playroom", playroomTheme },
};
constexpr int kBiomeCount = (int) (sizeof(kBiomes) / sizeof(kBiomes[0]));

// Cup id -> biome name. Cups absent here (or an undefined cup) fall back to
// grass, so resolving is always safe with whatever a track carries.
struct CupBiome { const char* cup; const char* biome; };
const CupBiome kCupBiome[] = {
  { "beach", "beach" },
  { "snow", "snow" },
  { "backyard", "grass" },
  { "canyon", "canyon" },
  { "rooftop", "playroom" },  // the stunt cup — displayed as "Playroom Cup"; id kept for wiring
};

const BiomeEntry* findBiome(const char* name) {
  if (!name) return nullptr;
  for (const BiomeEntry& b : kBiomes) if (std::strcmp(b.name, name) == 0) return &b;
  return nullptr;
}

// ---------------------------------------------------------------------------
// Scenery model recolours (themes.js scenery[].tint).
// ---------------------------------------------------------------------------
// A plain hex repaints every material of the model; a map is keyed by each
// part's AUTHORED colour, as the six lowercase hex digits of its sRGB value.
struct TintPair { const char* key; uint32_t rgb; };
struct ModelTintDef {
  const char* model;
  bool scalar;
  uint32_t rgb;              // scalar only
  const TintPair* pairs;     // map only
  int nPairs;
};
// The tint maps recolour the Nature Kit's authored colours to this game's
// palette: turquoise fronds / terracotta trunk to tropical green / sun-bleached
// tan (palms), and the same turquoise to a dusty sage (cacti). Those authored
// colours are KENNEY'S OWN and not export damage — the Nature Kit is a
// flat-material kit that ships no colormap at all (its .mtl states
// `Kd 0.1607843 0.7882353 0.6705883`, and the kit's own render shows a
// turquoise palm), so this table is art direction rather than asset repair.
// Colormap-TEXTURED kit models have nothing to recolour, which is why no entry
// here names one.
//
// KEYED BY MODEL ALONE, deliberately. It used to carry a biome column, which
// read as "beach palms are green" but never actually meant it: no model appears
// under two biomes, so the column restated what the model name already said. It
// only ever DID something in the one place a model is staged outside its home
// biome — the asset gallery (ttp/showcase.h), which unions every biome's
// vocabulary into one scene and so drew untinted turquoise palms and cacti in
// five biomes out of six. A recolour is a property of the MODEL, so it resolves
// from the model.
const TintPair kPalmTall[] = { { "70e6d6", 0x4fae6b }, { "f2be9e", 0xc09a72 } };
const TintPair kPalmBend[] = { { "70e6d6", 0x54b573 }, { "f2be9e", 0xb8926c } };
const ModelTintDef kModelTints[] = {
  { "palm-tall", false, 0, kPalmTall, 2 },
  { "palm-bend", false, 0, kPalmBend, 2 },
};

// glTF baseColorFactor is LINEAR; the theme's keys are authored as sRGB hex.
// Mirrors the JS byte for byte, Math.round included (floor(x + 0.5); every
// channel here lands at least 0.15 of a step clear of a boundary, so the
// platform pow's last ulp cannot move one).
std::string authoredKey(double r, double g, double b) {
  const auto ch = [](double c) -> int {
    const double s = c <= 0.0031308 ? c * 12.92 : 1.055 * std::pow(c, 1.0 / 2.4) - 0.055;
    return (int) std::floor(255.0 * s + 0.5);
  };
  char out[7];
  std::snprintf(out, sizeof out, "%02x%02x%02x", ch(r) & 0xff, ch(g) & 0xff, ch(b) & 0xff);
  return std::string(out);
}

}  // namespace

// The BOOST ACCENT used to live here. mix_hex + boost_shades are inline in
// theme.h now — the renderer is their biggest consumer and may not link this
// library. See the note there.

// ---------------------------------------------------------------------------
// Resolution.
// ---------------------------------------------------------------------------
int biome_count() { return kBiomeCount; }

const char* biome_name(int index) {
  return (index >= 0 && index < kBiomeCount) ? kBiomes[index].name : nullptr;
}

bool has_biome(const char* name) { return findBiome(name) != nullptr; }

const char* biome_for_cup(const char* cupId) {
  if (cupId && *cupId) {
    for (const CupBiome& c : kCupBiome) if (std::strcmp(c.cup, cupId) == 0) return c.biome;
  }
  return "grass";
}

const char* biome_for_track(const char* trackId) {
  const TrackDef* def = trackId ? find_track_def(trackId) : nullptr;
  return biome_for_cup(def ? def->cup : nullptr);
}

namespace {

// ONE TIME OF DAY PER TRACK, so four races of a cup are four different hours
// and not one repeated afternoon: the sky, the fog and the two lights'
// colours, all of it build-time data and none of it a cost in the frame. The
// sun stays overhead (the baked shadow maps need it there), so an hour is a
// colour, never a long shadow. The tracks not named here already have theirs
// (Ribbon, Powder, Crag and Riptide by the user's eye, Driftwood's storm,
// Flurry's dusk, Glacier's polar day, Avalanche's night). Post-biome and
// post-track, so it is the last word on all four.
struct Hour {
  const char* track;
  uint32_t sky[3];
  float curve, glow;
  uint32_t fog, hemiSky, hemiGround;
  float hemi;
  uint32_t key;
  float keyI;
  uint32_t cloud;
};
constexpr Hour kHours[] = {
  // Beach: low tide at first light, and the pirates' island in the last gold.
  { "tidepool", { 0x5a9fe2, 0xffe2c6, 0xfff0da }, 0.5f, 0.34f, 0xf4e4d3, 0xf2f3ff, 0xcdb58e, 2.25f, 0xffe0b4, 1.6f, 0xfff0e2 },
  { "cove", { 0x4a9cf0, 0xfff2d0, 0xfff2d4 }, 0.42f, 0.4f, 0xfcecca, 0xfff6e8, 0xcfb07c, 2.25f, 0xffe0ac, 1.65f, 0xfff2de },
  // Backyard: the downs in the hay's late sun, the mill's valley in morning
  // mist, the park's cherries at sundown.
  { "pretzel", { 0x58b0f2, 0xfff8d6, 0xfff8dc }, 0.42f, 0.34f, 0xf4efcf, 0xfffaf0, 0xa6a472, 2.2f, 0xffe6b0, 1.55f, 0xfff8e8 },
  { "tangle", { 0x5cb0e2, 0xeaf7e4, 0xf6f8e2 }, 0.42f, 0.2f, 0xdff0de, 0xf6fbff, 0xa0b58c, 2.3f, 0xfff2cc, 1.35f, 0xffffff },
  { "cloverleaf", { 0x6a74d2, 0xffd8d4, 0xffe2cc }, 0.42f, 0.3f, 0xf3d9de, 0xfaf0ff, 0xa79c94, 2.2f, 0xffdcbc, 1.45f, 0xffe8ea },
  // Canyon: the wash at noon under the desert's blue, the mine at dusk, the
  // oil field at sunset (and Crag's gold between them).
  { "wash", { 0x1c86de, 0xcfe9ee, 0xfaf0dc }, 0.45f, 0.15f, 0xecdccb, 0xfff6ea, 0xb98a68, 2.25f, 0xfff0d2, 1.65f, 0xffffff },
  { "gulch", { 0x7a72c4, 0xe6bcd6, 0xf8ccc8 }, 0.45f, 0.25f, 0xdab2c4, 0xeadcf4, 0x9e726c, 2.1f, 0xffc4a0, 1.45f, 0xf0c8d8 },
  { "sidewinder", { 0xa684b4, 0xffd2a0, 0xffd8a0 }, 0.45f, 0.45f, 0xfcc498, 0xffe8d4, 0xa8704e, 2.15f, 0xffc282, 1.65f, 0xffe0c0 },
};

void timeOfDay(Theme& t, const std::string& track) {
  for (const Hour& h : kHours) {
    if (track != h.track) continue;
    for (int k = 0; k < 3; k++) t.sky[k] = h.sky[k];
    t.skyCurve = h.curve; t.horizonGlow = h.glow; t.fog = h.fog;
    t.hemi = { h.hemiSky, h.hemiGround, h.hemi };
    t.key = { h.key, h.keyI };
    t.clouds.tint = h.cloud;
  }
}

// What one track patches over its biome's theme: its weather, its props, its
// carriers.
void patchTrack(Theme& t, const BiomeEntry* b, const std::string& track) {
  // Weather varies ACROSS the snow cup: each track patches the flake cloud, so
  // the four races read as four different winter days rather than one repeated
  // snow globe. A count is "particles in the camera box" (the renderer's
  // vpoint cloud wraps them around each view's camera), NOT over the map.
  // Glacier carries the highest count because its flakes are the cup's finest
  // — by count x size^2 it still lays less ink than flurry, an ice dust
  // rather than a heavy fall (powder is the lightest day of the four). The
  // renderer clamps at 9600.
  if (b && std::strcmp(b->name, "snow") == 0) {
    if (track == "powder") { t.ambient.count = 2800; t.ambient.size = 0.28f; powderResort(t); }
    else if (track == "flurry") { t.ambient.count = 4500; flurryLake(t); }
    else if (track == "glacier") { t.ambient.count = 6000; t.ambient.size = 0.22f; penguinGlacier(t); }
    else if (track == "avalanche") {
      t.ambient.count = 3600; t.ambient.size = 0.36f; t.ambient.wind = 1.6f;
      avalanchePass(t);
    }
  }

  // Each beach cup track is its own place (pirateCove and the three after it).
  if (b && std::strcmp(b->name, "beach") == 0) {
    if (track == "cove") pirateCove(t);
    else if (track == "tidepool") lowTideReef(t);
    else if (track == "driftwood") stormBeach(t);
    else if (track == "riptide") surfPatrol(t);
  }
  if (b && std::strcmp(b->name, "playroom") == 0) {
    playroomTrack(t, track);
    playroomSlick(t, track);
  }
  if (b && std::strcmp(b->name, "grass") == 0) backyardTrack(t, track);

  // Each canyon track's own carriers (canyonTrack): its story's props and
  // structures.
  if (b && std::strcmp(b->name, "canyon") == 0) canyonTrack(t, track);

  if (b && std::strcmp(b->name, biome_for_track(track.c_str())) == 0) timeOfDay(t, track);

  // No procedural landmark beside a set piece that contradicts it. Where
  // the track's set has its own houses (Flurry's smoking log cabins, Powder's
  // chalets round the valley station, Avalanche's cabin by the crossing), the
  // procedural cabin goes: never a lone cabin beside a village of other ones,
  // nor two cabins.
  const auto drop = [&](uint32_t k) {
    t.landmarks.erase(std::remove(t.landmarks.begin(), t.landmarks.end(), k), t.landmarks.end());
  };
  if (b && std::strcmp(b->name, "snow") == 0 && (track == "powder" || track == "flurry" || track == "avalanche")) {
    drop(LM_CABIN);
  }
}

// The prop<i>.glb slot order of a biome, which the shell fetches by the BIOME
// (ttp_theme_prop_models): the biome's own props, then each of its catalogue
// tracks' own in catalogue order. A track that patches its props (snowProps,
// pirateCove, ...) names its models in an order of its own, so resolve_theme
// puts its slots back into this one: left in its own, Glacier's snow piles
// drew as the biome's snowmen and its rocks as sleds.
std::vector<std::string> biomeProps(const BiomeEntry* b) {
  std::vector<std::string> out = b->build().props.models;
  for (int i = 0; i < TTP_TRACK_COUNT; i++) {
    if (std::strcmp(biome_for_track(TTP_TRACKS[i].id), b->name) != 0) continue;
    Theme x = b->build();
    patchTrack(x, b, TTP_TRACKS[i].id);
    for (const std::string& m : x.props.models) {
      if (std::find(out.begin(), out.end(), m) == out.end()) out.push_back(m);
    }
  }
  return out;
}

}  // namespace

namespace {
void lite_model(std::string& m) {
  for (int i = 0; i < TTP_LITE_MODEL_COUNT; i++) {
    if (m == TTP_LITE_MODELS[i]) { m += "-lite"; return; }
  }
}
}  // namespace

Theme resolve_theme(const char* biomeName, const char* trackId) {
  const BiomeEntry* b = findBiome(biomeName);
  Theme t = (b ? b->build : grassTheme)();
  const std::string track = trackId ? trackId : "";
  patchTrack(t, b, track);
  if (b) {
    const std::vector<std::string> all = biomeProps(b);
    for (PropStamp& p : t.props.scatter) {
      p.slot = (uint32_t) (std::find(all.begin(), all.end(), t.props.models[p.slot]) - all.begin());
    }
    t.props.models = all;
  }

  // shorelineFn's per-track seed, so the island's lobes/crinkle/swash come out
  // identical wherever this runs. Track ids are ASCII, so hashing the UTF-8
  // bytes is what the JS charCodeAt loop did.
  if (t.hasWater) t.water.shoreSeed = fnv1a(track);

  // The set pieces, deduped into slots in first-appearance order — the order
  // the shell fetches them in (ttp_theme_set_models).
  const bool lite = detail_in_force() == Detail::Lite;
  if (const TrackDef* def = trackId ? find_track_def(trackId) : nullptr) {
    t.gantry.cup = def->cup;
    // A piece or a form authored `lite: false` is not in the lite tier's list
    // at all; a landform anchored on a piece (SET_GROUND) follows it to its
    // new index, and the generator refuses `lite: false` on such a piece.
    std::vector<int> pieceAt((size_t) def->nSet, -1);
    const std::string& look = look_in_force();
    const auto looked = [&](const char* l) { return !l || look == l; };
    for (int i = 0; i < def->nSet; i++) {
      const SetDef& d = def->set[i];
      if ((lite && !d.lite) || !looked(d.look)) continue;
      pieceAt[(size_t) i] = (int) t.set.pieces.size();
      uint32_t slot = 0;
      while (slot < t.set.models.size() && t.set.models[slot] != d.model) slot++;
      if (slot == t.set.models.size()) t.set.models.push_back(d.model);
      t.set.pieces.push_back({ slot, (float) d.u, (float) d.lat,
                               (float) (d.yaw * M_PI / 180.0), (float) d.y, (float) d.scale });
    }
    for (int i = 0; i < def->nLand; i++) {
      const LandDef& d = def->land[i];
      if ((lite && !d.lite) || !looked(d.look)) continue;
      Landform l;
      l.kind = (uint32_t) d.kind; l.piece = d.piece < 0 ? d.piece : pieceAt[(size_t) d.piece];
      l.u = (float) d.u; l.lat = (float) d.lat; l.yaw = (float) (d.yaw * M_PI / 180.0);
      l.x = (float) d.x; l.z = (float) d.z; l.len = (float) d.len;
      l.r = (float) d.r; l.r1 = (float) d.r1; l.w = (float) d.w; l.rz = (float) d.rz;
      l.h = (float) d.h; l.h1 = (float) d.h1; l.top = (float) d.top; l.shape = (float) d.shape;
      l.tint = d.tint;
      l.near = (float) d.near;
      t.land.push_back(l);
    }
  }
  if (lite) {
    // The life is the corner of the eye's, and every millisecond on the box
    // is the race's: none until it has been priced there.
    t.life = AmbientSpec{};
    // The trees and the bush name their models, and the renderer finds each
    // one's slot in scenery.models by that name: renamed with the list, or
    // every tree with a lite build draws slot 0 (apples as oaks).
    for (TreeSpec& tr : t.scenery.trees) lite_model(tr.model);
    lite_model(t.scenery.bush.model);
    lite_models(t.scenery.models);
    lite_models(t.props.models);
    lite_models(t.set.models);
  }
  return t;
}

void lite_models(std::vector<std::string>& models) {
  for (std::string& m : models) lite_model(m);
}

std::vector<MatTint> resolve_model_tints(const std::string& model,
                                         const uint8_t* glb, size_t len) {
  std::vector<MatTint> out;
  // A lite build (<model>-lite.glb) is recoloured as the model it stands in for.
  const std::string base = model.size() > 5 && model.compare(model.size() - 5, 5, "-lite") == 0
      ? model.substr(0, model.size() - 5) : model;
  const ModelTintDef* def = nullptr;
  for (const ModelTintDef& d : kModelTints) {
    if (base == d.model) { def = &d; break; }
  }
  if (!def) return out;

  std::string text;
  if (!glb_json_chunk(glb, len, text)) return out;
  bool ok = false;
  const Value doc = json::parse(text.c_str(), &ok);
  if (!ok) return out;
  const Value* materials = doc.find("materials");
  if (!materials || materials->type != Value::ARR) return out;

  for (const Value& m : materials->arr) {
    const Value* nameV = m.find("name");
    const std::string name = (nameV && nameV->type == Value::STR) ? nameV->str : std::string();
    if (def->scalar) { out.push_back({ name, def->rgb }); continue; }
    double f[3] = { 1, 1, 1 };
    const Value* pbr = m.find("pbrMetallicRoughness");
    const Value* factor = pbr ? pbr->find("baseColorFactor") : nullptr;
    if (factor && factor->type == Value::ARR) {
      for (int i = 0; i < 3 && i < (int) factor->arr.size(); i++) {
        if (factor->arr[i].type == Value::NUM) f[i] = factor->arr[i].num;
      }
    }
    const std::string key = authoredKey(f[0], f[1], f[2]);
    for (int i = 0; i < def->nPairs; i++) {
      if (key == def->pairs[i].key) { out.push_back({ name, def->pairs[i].rgb }); break; }
    }
  }
  return out;
}

}  // namespace rt
}  // namespace ttp
