// theme_check — the C++ biome tables against tests/fixtures/theme-corpus.jsonl.
//
// WHAT THIS IS. Regression evidence: the corpus pins the whole palette so the
// theme module can be refactored wholesale and still prove it resolves what it
// resolved. It was originally recorded off the live JS palette (the deleted
// public/shared/themes.js + render/trackPayload.js + shared/trackBin.js);
// since 2026-08-08 a DELIBERATE look change may re-record it via --record —
// from a green suite first, so the fixture diff is exactly the intended change
// (tests/CLAUDE.md has the rule). An unexplained replay failure is still a
// defect in the change, never in the fixture.
//
// WHY IT MATTERS MORE THAN ITS SIZE SUGGESTS. A biome is pure data, so a slip
// does not crash or fail a race — it silently changes what a cup LOOKS
// like, on a surface no other test in the tree renders. The corpus therefore
// pins every biome against every track (the snow cup patches its flake cloud
// per track, and the beach's shoreline seed is a hash of the track id), the
// biome-name ORDER (user-visible in the ?biome= dropdown), the cup/track
// fallbacks to grass, all six boostShades — the HUD chip stroke is still drawn
// in the DOM from `icon` — and the scenery recolours, resolved against the
// shipped GLBs' own authored material colours.
//
// ONE CLAIM HERE IS NOT THE CORPUS'S, and is reported separately for that
// reason: that no untextured model the game stages falls through the tint table
// (see "Beyond the corpus" below). It is behavioural, derived from the shipped
// GLBs, and free to change with the assets.
//
// Usage: theme_check <theme-corpus.jsonl> <assetDir>
//        theme_check --record <corpus> --out=<file> <assetDir>
//   assetDir is public/assets/toycar (the scenery GLBs the tint maps key on).

#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "corpus_diff.h"
#include "corpus_record.h"
#include "generated/track_defs.h"
#include "ttp/detail.h"
#include "ttp/json_parse.h"
#include "ttp/showcase.h"
#include "ttp/theme.h"

using namespace ttp;
using namespace ttp::corpus;

namespace {

Value f(float v) { return Value::Num((double) v); }
Value u(uint32_t v) { return Value::Num((double) v); }

Value colors(const std::vector<uint32_t>& v) {
  Value a = Value::Arr();
  for (uint32_t c : v) a.push(u(c));
  return a;
}

Value roadOf(const rt::RoadPalette& r) {
  Value o = Value::Obj();
  o.set("asphalt", u(r.asphalt)); o.set("line", u(r.line)); o.set("dash", u(r.dash));
  o.set("kerbA", u(r.kerbA)); o.set("kerbB", u(r.kerbB));
  o.set("skirt", u(r.skirt)); o.set("shoulder", u(r.shoulder));
  o.set("kerbW", f(r.kerbW)); o.set("kerbH", f(r.kerbH));
  if (r.kerbHighlights) o.set("kerbHighlights", Value::Bool(true));
  o.set("edgeLines", Value::Bool(r.edgeLines));
  return o;
}

Value sceneryOf(const rt::ScenerySpec& s) {
  Value o = Value::Obj();
  o.set("density", f(s.density));
  o.set("mixTree", f(s.mixTree));
  o.set("mixBush", f(s.mixBush));
  Value models = Value::Arr();
  for (const std::string& m : s.models) models.push(Value::Str(m));
  o.set("models", models);
  Value trees = Value::Arr();
  for (const rt::TreeSpec& t : s.trees) {
    Value e = Value::Obj();
    e.set("model", Value::Str(t.model));
    e.set("w", f(t.w)); e.set("s0", f(t.s0)); e.set("s1", f(t.s1));
    trees.push(e);
  }
  o.set("trees", trees);
  if (s.hasBush) {
    Value b = Value::Obj();
    b.set("model", Value::Str(s.bush.model));
    b.set("s0", f(s.bush.s0)); b.set("s1", f(s.bush.s1)); b.set("sink", f(s.bush.sink));
    o.set("bush", b);
  } else {
    o.set("bush", Value::Null());
  }
  o.set("rocks", colors(s.rocks));
  Value rockS = Value::Arr();
  rockS.push(f(s.rockS[0])); rockS.push(f(s.rockS[1]));
  o.set("rockS", rockS);
  if (s.rockBlocks) o.set("rockBlocks", Value::Bool(true));  // absent: stones
  o.set("clutterDensity", f(s.clutterDensity));
  if (s.clutterRuns) o.set("clutterRuns", Value::Bool(true));  // absent: spread evenly
  Value cl = Value::Arr();
  for (const rt::ClutterSpec& c : s.clutter) {
    Value e = Value::Obj();
    e.set("kind", u(c.kind)); e.set("w", f(c.w)); e.set("tints", colors(c.tints));
    cl.push(e);
  }
  o.set("clutter", cl);
  return o;
}

// The same field projection scripts/gen-theme-corpus.mjs records, so a diff
// localizes to the field rather than the object.
Value themeOf(const rt::Theme& t) {
  Value o = Value::Obj();
  o.set("road", roadOf(t.road));
  if (t.carShadowOpacity) o.set("carShadowOpacity", f(t.carShadowOpacity));
  if (t.horizonGlow) o.set("horizonGlow", f(t.horizonGlow));
  Value sky = Value::Arr();
  for (uint32_t c : t.sky) sky.push(u(c));
  o.set("sky", sky);
  o.set("fog", u(t.fog));
  o.set("hillShape", u(t.hillShape));
  o.set("hills", colors(t.hills));
  o.set("scenery", sceneryOf(t.scenery));
  o.set("landmarks", colors(t.landmarks));
  {
    // The landforms the codegen carried (tracks.js `land` and SET_GROUND).
    Value land = Value::Arr();
    for (const rt::Landform& l : t.land) {
      Value e = Value::Obj();
      e.set("kind", u(l.kind)); e.set("piece", f((float) l.piece));
      e.set("u", f(l.u)); e.set("lat", f(l.lat)); e.set("yaw", f(l.yaw));
      e.set("x", f(l.x)); e.set("z", f(l.z)); e.set("len", f(l.len));
      e.set("r", f(l.r)); e.set("r1", f(l.r1)); e.set("w", f(l.w)); e.set("rz", f(l.rz));
      e.set("h", f(l.h)); e.set("h1", f(l.h1)); e.set("top", f(l.top)); e.set("shape", f(l.shape));
      e.set("tint", u(l.tint));
      if (l.near > 0) e.set("near", f(l.near));   // absent at its default, so older lines stand
      land.push(e);
    }
    o.set("land", land);
  }
  o.set("structure", u(t.structure));
  o.set("groundKind", u(t.groundKind));
  o.set("fogTune", f(t.fogTune));
  {
    Value k = Value::Obj();
    k.set("color", u(t.key.color)); k.set("intensity", f(t.key.intensity));
    o.set("key", k);
  }
  {
    Value h = Value::Obj();
    h.set("sky", u(t.hemi.sky)); h.set("ground", u(t.hemi.ground));
    h.set("intensity", f(t.hemi.intensity));
    o.set("hemi", h);
  }
  {
    Value c = Value::Obj();
    c.set("count", u(t.clouds.count)); c.set("opacity", f(t.clouds.opacity));
    c.set("scale", f(t.clouds.scale)); c.set("aspect", f(t.clouds.aspect));
    c.set("tint", u(t.clouds.tint));
    o.set("clouds", c);
  }
  o.set("gate", u(t.gate));
  {
    Value g = Value::Obj();
    g.set("pylon", u(t.gantry.pylon)); g.set("finial", u(t.gantry.finial));
    g.set("hasRings", Value::Bool(t.gantry.hasRings)); g.set("rings", u(t.gantry.rings));
    o.set("gantry", g);
  }
  o.set("boost", u(t.boost));
  if (t.hasWater) {
    Value w = Value::Obj();
    w.set("foam", u(t.water.foam)); w.set("shallow", u(t.water.shallow));
    w.set("deep", u(t.water.deep)); w.set("wet", u(t.water.wet));
    w.set("shoreSeed", u(t.water.shoreSeed));
    o.set("water", w);
  } else {
    o.set("water", Value::Null());
  }
  {
    Value h = Value::Obj();
    h.set("count", u(t.haze.count)); h.set("opacity", f(t.haze.opacity));
    h.set("tint", u(t.haze.tint)); h.set("scale", f(t.haze.scale));
    o.set("haze", h);
  }
  {
    Value a = Value::Obj();
    a.set("kind", u(t.ambient.kind)); a.set("count", u(t.ambient.count));
    a.set("size", f(t.ambient.size)); a.set("opacity", f(t.ambient.opacity));
    a.set("tint", u(t.ambient.tint));
    a.set("fall", f(t.ambient.fall)); a.set("wind", f(t.ambient.wind));
    a.set("bob", f(t.ambient.bob)); a.set("band", f(t.ambient.band));
    o.set("ambient", a);
  }
  {
    Value b = Value::Obj();
    b.set("count", u(t.birds.count)); b.set("tint", u(t.birds.tint));
    b.set("size", f(t.birds.size)); b.set("y", f(t.birds.y));
    b.set("rc", f(t.birds.rc)); b.set("rb", f(t.birds.rb));
    b.set("speed", f(t.birds.speed)); b.set("flap", f(t.birds.flap));
    b.set("flapHz", f(t.birds.flapHz)); b.set("dys", f(t.birds.dys));
    o.set("birds", b);
  }
  {
    Value k = Value::Obj();
    k.set("count", u(t.kites.count)); k.set("size", f(t.kites.size)); k.set("y", f(t.kites.y));
    k.set("tints", colors(t.kites.tints));
    o.set("kites", k);
  }
  if (t.hasPlane) {
    Value p = Value::Obj();
    p.set("tint", u(t.plane.tint)); p.set("size", f(t.plane.size)); p.set("y", f(t.plane.y));
    p.set("a0", f(t.plane.a0)); p.set("rc", f(t.plane.rc)); p.set("rb", f(t.plane.rb));
    p.set("speed", f(t.plane.speed)); p.set("bank", f(t.plane.bank));
    o.set("plane", p);
  } else {
    o.set("plane", Value::Null());
  }
  {
    Value b = Value::Obj();
    b.set("panels", colors(t.balloon.panels));
    b.set("y", f(t.balloon.y)); b.set("size", f(t.balloon.size));
    o.set("balloon", b);
  }
  if (t.hasIce) {
    Value i = Value::Obj();
    i.set("sheet", u(t.ice.sheet)); i.set("frost", u(t.ice.frost));
    o.set("ice", i);
  } else {
    o.set("ice", Value::Null());
  }
  return o;
}

Value shadesOf(uint32_t boost) {
  const rt::BoostShades s = rt::boost_shades(boost);
  Value o = Value::Obj();
  o.set("base", u(s.base)); o.set("light", u(s.light)); o.set("dark", u(s.dark));
  o.set("strip", u(s.strip)); o.set("disk", u(s.disk));
  o.set("streak", u(s.streak)); o.set("icon", u(s.icon));
  return o;
}

Value pairsOf(const std::vector<rt::MatTint>& pairs) {
  Value got = Value::Arr();
  for (const rt::MatTint& p : pairs) {
    Value e = Value::Arr();
    e.push(Value::Str(p.name));
    e.push(u(p.rgb));
    got.push(e);
  }
  return got;
}

std::vector<uint8_t> readFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return {};
  return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                              std::istreambuf_iterator<char>());
}

const char* str(const Value* v) { return (v && v->type == Value::STR) ? v->str.c_str() : nullptr; }

// Re-emit the corpus from the port: the same resolutions as the replay below,
// the comparison replaced by a write. The header row copies through verbatim
// (UNDEF), and the inputs are read straight off the committed line, so a
// re-record can never invent a case — corpus_record.h states the contract.
int recordCorpus(const std::string& fixture, const std::string& outPath,
                 const std::string& assetDir) {
  bool bad = false;
  const int rc = corpus::record(fixture, outPath, [&](const Value& root) {
    const Value* kindV = root.find("case");
    if (!kindV) return Value();
    const std::string kind = kindV->str;
    // The generator's key SET per case; canonical_stringify sorts them.
    Value line = Value::Obj();
    line.set("case", Value::Str(kind));
    if (kind == "biomes") {
      Value names = Value::Arr();
      for (int i = 0; i < rt::biome_count(); i++) names.push(Value::Str(rt::biome_name(i)));
      line.set("names", names);
    } else if (kind == "cup") {
      const Value* cupV = root.find("cup");  // JSON null is JS's "no cup at all"
      line.set("cup", cupV ? *cupV : Value::Null());
      line.set("biome", Value::Str(rt::biome_for_cup(str(cupV))));
    } else if (kind == "track") {
      const Value* trackV = root.find("track");
      line.set("track", trackV ? *trackV : Value::Null());
      line.set("biome", Value::Str(rt::biome_for_track(str(trackV))));
    } else if (kind == "boost") {
      const char* biome = str(root.find("biome"));
      line.set("biome", Value::Str(biome ? biome : ""));
      line.set("shades", shadesOf(rt::resolve_theme(biome, "").boost));
    } else if (kind == "theme") {
      const char* biome = str(root.find("biome"));
      const char* track = str(root.find("track"));
      line.set("biome", Value::Str(biome ? biome : ""));
      line.set("track", Value::Str(track ? track : ""));
      line.set("resolved", themeOf(rt::resolve_theme(biome, track)));
    } else if (kind == "tints") {
      const Value* biomeV = root.find("biome");
      const char* model = str(root.find("model"));
      const std::vector<uint8_t> glb =
          readFile(assetDir + "/" + (model ? model : "") + ".glb");
      if (!model || glb.empty()) {
        std::fprintf(stderr, "--record: missing asset %s/%s.glb\n",
                     assetDir.c_str(), model ? model : "?");
        bad = true;
        return Value();
      }
      line.set("biome", biomeV ? *biomeV : Value::Null());
      line.set("model", Value::Str(model));
      line.set("pairs", pairsOf(rt::resolve_model_tints(model, glb.data(), glb.size())));
    } else {
      std::fprintf(stderr, "--record: unknown corpus case '%s'\n", kind.c_str());
      bad = true;
      return Value();
    }
    return line;
  });
  return bad ? 2 : rc;
}

}  // namespace

int main(int argc, char** argv) {
  {
    // record_roundtrip.cmake appends the assetDir as the trailing positional.
    std::string fixture, outPath;
    if (corpus::wants_record(argc, argv, &fixture, &outPath))
      return recordCorpus(fixture, outPath, argv[argc - 1]);
  }
  if (argc != 3) {
    std::fprintf(stderr, "usage: theme_check <theme-corpus.jsonl> <assetDir>\n"
                         "       theme_check --record <corpus> --out=<file> <assetDir>\n");
    return 2;
  }
  std::ifstream in(argv[1]);
  if (!in) { std::fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }
  const std::string assetDir = argv[2];

  std::string line;
  if (!std::getline(in, line)) { std::fprintf(stderr, "empty corpus\n"); return 2; }  // header

  int cases = 0, passed = 0, spew = 0;
  const auto report = [&](const std::string& what, const Diff& d) {
    cases++;
    if (!d.differ) { passed++; return; }
    if (spew++ < 20) {
      std::fprintf(stderr, "FAIL %s  path %s\n  expected %s\n  actual   %s\n",
                   what.c_str(), d.path.c_str(), d.expected.c_str(), d.actual.c_str());
    }
  };

  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Value root;
    std::string err;
    if (!read_line(line, root, &err)) {
      std::fprintf(stderr, "parse error: %s\n", err.c_str());
      return 2;
    }
    const char* kind = str(root.find("case"));
    if (!kind) { std::fprintf(stderr, "corpus line has no 'case'\n"); return 2; }

    if (std::string(kind) == "biomes") {
      Value got = Value::Arr();
      for (int i = 0; i < rt::biome_count(); i++) got.push(Value::Str(rt::biome_name(i)));
      report("biomes", diff_val(*root.find("names"), got, "names"));

    } else if (std::string(kind) == "cup") {
      // A JSON null cup is JS's "no cup at all" (every dev-only surface).
      const Value* cupV = root.find("cup");
      const char* cup = str(cupV);
      report("cup " + std::string(cup ? cup : "<null>"),
             diff_val(*root.find("biome"), Value::Str(rt::biome_for_cup(cup)), "biome"));

    } else if (std::string(kind) == "track") {
      const char* track = str(root.find("track"));
      report("track " + std::string(track ? track : "?"),
             diff_val(*root.find("biome"), Value::Str(rt::biome_for_track(track)), "biome"));

    } else if (std::string(kind) == "boost") {
      const char* biome = str(root.find("biome"));
      const Value got = shadesOf(rt::resolve_theme(biome, "").boost);
      report("boost " + std::string(biome), diff_val(*root.find("shades"), got, "shades"));

    } else if (std::string(kind) == "theme") {
      const char* biome = str(root.find("biome"));
      const char* track = str(root.find("track"));
      const rt::Theme t = rt::resolve_theme(biome, track);
      report("theme " + std::string(biome) + "/" + track,
             diff_val(*root.find("resolved"), themeOf(t), "resolved"));

    } else if (std::string(kind) == "tints") {
      // The corpus recorded each model under its own home biome, back when the
      // table was keyed by both. Tints resolve from the MODEL now, so the
      // recorded biome no longer reaches the call — it stays in the label, and
      // the every-biome invariant below is what replaces it.
      const char* biome = str(root.find("biome"));
      const char* model = str(root.find("model"));
      const std::vector<uint8_t> glb = readFile(assetDir + "/" + model + ".glb");
      if (glb.empty()) {
        std::fprintf(stderr, "missing asset %s/%s.glb\n", assetDir.c_str(), model);
        return 2;
      }
      const Value got = pairsOf(rt::resolve_model_tints(model, glb.data(), glb.size()));
      report("tints " + std::string(biome) + "/" + model,
             diff_val(*root.find("pairs"), got, "pairs"));

    } else {
      std::fprintf(stderr, "unknown corpus case '%s'\n", kind);
      return 2;
    }
  }

  std::printf("theme corpus: %d/%d cases passed\n", passed, cases);

  // ---- Beyond the corpus: every untextured model the game plants is tinted --
  //
  // The corpus can only replay the eleven (biome, model) pairs the JS oracle
  // recorded, each under its own home biome — the one case a model-keyed and a
  // biome-keyed table agree on, which is why it could not catch the gallery
  // drawing untinted palms in five biomes out of six. This is the claim it
  // cannot make: that nothing the game stages falls through kModelTints.
  //
  // Derived from the ASSETS rather than a list, so a newly vendored kit model
  // with no row fails here instead of quietly drawing the kit's own colours. A
  // colormap-TEXTURED model is correct by construction and is skipped; an
  // untextured one has nothing but its baseColorFactor. The model list is the
  // SHOWCASE's, that being the union of what every biome plants — walking the
  // shipping biomes one at a time would miss a model only the gallery stages.
  //
  // Re-walks the GLB header that resolve_model_tints also walks (chunk 0 is
  // JSON, its length at offset 12). Four lines, against widening theme.h with a
  // predicate only a test wants.
  const auto untextured = [](const std::vector<uint8_t>& glb) {
    if (glb.size() < 20) return false;
    uint32_t jsonLen = 0;
    std::memcpy(&jsonLen, glb.data() + 12, 4);
    if (jsonLen == 0 || (size_t) jsonLen + 20 > glb.size()) return false;
    bool ok = false;
    const Value doc =
        ttp::json::parse(std::string((const char*) glb.data() + 20, jsonLen).c_str(), &ok);
    if (!ok) return false;
    const Value* mats = doc.find("materials");
    if (!mats || mats->type != Value::ARR) return false;
    for (const Value& m : mats->arr) {
      const Value* pbr = m.find("pbrMetallicRoughness");
      if (pbr && pbr->find("baseColorTexture")) return false;
    }
    return true;
  };
  int tintable = 0, tinted = 0;
  for (const std::string& model : rt::showcase_models()) {
    const std::vector<uint8_t> glb = readFile(assetDir + "/" + model + ".glb");
    if (glb.empty()) {
      std::fprintf(stderr, "missing asset %s/%s.glb\n", assetDir.c_str(), model.c_str());
      return 2;
    }
    if (!untextured(glb)) continue;
    tintable++;
    if (!rt::resolve_model_tints(model, glb.data(), glb.size()).empty()) {
      tinted++;
    } else {
      std::fprintf(stderr,
                   "FAIL untinted %s: untextured, so it draws in the kit's own authored\n"
                   "  colours. Add a row to kModelTints in theme.cc (see the note there).\n",
                   model.c_str());
    }
  }
  std::printf("untextured models tinted: %d/%d\n", tinted, tintable);

  // ---- Beyond the corpus: a track stamps the props it names ----------------
  //
  // The shell fetches prop<i>.glb by the BIOME (ttp_theme_prop_models), and
  // the renderer stamps a track's scatter by slot into that list. A track that
  // patches its props must therefore come back in the biome's slot order, or
  // its slots name other models: Glacier drew snowmen for its snow piles.
  int propTracks = 0, propAgree = 0;
  for (int i = 0; i < TTP_TRACK_COUNT; i++) {
    const char* id = TTP_TRACKS[i].id;
    const char* biome = rt::biome_for_track(id);
    const rt::Theme t = rt::resolve_theme(biome, id);
    propTracks++;
    if (t.props.models == rt::resolve_theme(biome, "").props.models) {
      propAgree++;
    } else {
      std::fprintf(stderr, "FAIL props %s: its prop slots are not the %s biome's\n", id, biome);
    }
  }
  std::printf("tracks stamping their biome's prop slots: %d/%d\n", propAgree, propTracks);

  // ---- Beyond the corpus: a tree names a model its scenery list holds ------
  //
  // The renderer draws a tree by its model's slot in scenery.models, and a
  // name the list does not hold draws slot 0. The lite tier renames the list
  // to the lite builds, and left the trees naming the full ones: Ribbon's
  // apples stood as oaks on the box, every cactus as the saguaro.
  int treeTracks = 0, treeAgree = 0;
  for (const rt::Detail d : { rt::Detail::Full, rt::Detail::Lite }) {
    rt::detail_in_force() = d;
    for (int i = 0; i < TTP_TRACK_COUNT; i++) {
      const char* id = TTP_TRACKS[i].id;
      const rt::ScenerySpec s = rt::resolve_theme(rt::biome_for_track(id), id).scenery;
      const auto held = [&](const std::string& m) {
        for (const std::string& have : s.models) if (have == m) return true;
        return false;
      };
      bool ok = !s.hasBush || held(s.bush.model);
      for (const rt::TreeSpec& t : s.trees) ok = ok && held(t.model);
      treeTracks++;
      if (ok) treeAgree++;
      else std::fprintf(stderr, "FAIL trees %s (%s): a tree names a model not in scenery.models\n",
                        id, rt::detail_name(d));
    }
  }
  rt::detail_in_force() = rt::Detail::Full;
  std::printf("tracks whose trees name a scenery slot, both tiers: %d/%d\n", treeAgree, treeTracks);

  return (passed == cases && tinted == tintable && propAgree == propTracks
          && treeAgree == treeTracks) ? 0 : 1;
}
