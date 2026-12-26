// carpaint_check — ttp/car_paint.h over the cars that ship: every paint and
// every skin must come out a GLB the renderer's own reader takes, in the paint
// asked for, with the same wheels, all-flat still (or the body would fall off
// the weld), inside the model's own bounds.
//
// Usage: carpaint_check <assetDir> [model color skin out.glb]
//   the long form writes one painted car, which is how the menu art and a
//   contact sheet get theirs (scripts/ui-pass/art.py).

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "ttp/car_paint.h"
#include "ttp/flat_weld.h"
#include "ttp/protocol.h"

using namespace ttp::rt;

namespace {

int checked = 0, failed = 0;
void expect(bool ok, const std::string& what) {
  checked++;
  if (ok) return;
  failed++;
  std::fprintf(stderr, "FAIL %s\n", what.c_str());
}

std::vector<uint8_t> readFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  return { std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>() };
}

struct Tally { double paint = 0, kit = 0, prints = 0; float hi[3] = { 0, 0, 0 }; size_t tris = 0, verts = 0; bool flat = true; };
Tally tally(const std::vector<GlbMeshNode>& nodes, carpaint_detail::Cell paint, int kitColumn) {
  Tally t;
  for (const GlbMeshNode& n : nodes) {
    if (n.name.rfind("wheel", 0) == 0 || n.name == "spare") continue;
    for (const GlbMeshPrim& p : n.prims) {
      t.flat = t.flat && prim_all_flat(p);
      t.tris += p.idx.size() / 3;
      t.verts += p.pos.size() / 3;
      for (size_t i = 0; i < p.pos.size(); i++) t.hi[i % 3] = std::fmax(t.hi[i % 3], std::fabs(p.pos[i]));
      for (size_t i = 0; i + 2 < p.idx.size(); i += 3) {
        const uint32_t v = p.idx[i];
        const double a = carpaint_detail::tri_area(&p.pos[v * 3], &p.pos[p.idx[i + 1] * 3], &p.pos[p.idx[i + 2] * 3]);
        const int r = carpaint_detail::row(p, v), c = carpaint_detail::column(p, v);
        if (carpaint_detail::is_print(p, v)) t.prints += a;
        else if (r == paint.row && c == paint.column) t.paint += a;
        else if (r == 2 && c == kitColumn) t.kit += a;
      }
    }
  }
  return t;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 2 && argc != 6) {
    std::fprintf(stderr, "usage: carpaint_check <assetDir> [model color skin out.glb]\n");
    return 2;
  }
  const std::string dir = argv[1];
  if (argc == 6) {
    const std::vector<uint8_t> src = readFile(dir + "/" + argv[2] + ".glb");
    std::vector<uint8_t> out = paint_car_glb(src.data(), src.size(), std::atoi(argv[3]), std::atoi(argv[4]));
    if (out.empty()) out = src;
    std::ofstream(argv[5], std::ios::binary).write((const char*) out.data(), (std::streamsize) out.size());
    return out.empty() ? 1 : 0;
  }
  for (const auto& skins : ttp::protocol::CAR_SKINS) expect(skins.size() == kCarSkins, skins[1] + ": a car has as many skins as car_skins.h draws");
  expect(ttp::protocol::CAR_SKINS.size() == ttp::protocol::CAR_MODELS.size(), "every car has its skins");
  for (const std::string& model : ttp::protocol::CAR_MODELS) {
    const std::vector<uint8_t> src = readFile(dir + "/" + model + ".glb");
    const auto before = read_glb_meshes(src.data(), src.size());
    expect(!before.empty(), model + ": reads");
    if (before.empty()) continue;
    const int kit = carpaint_detail::paint_column(before);
    const Tally was = tally(before, { 0, 1 }, kit);
    expect(was.prints > 0, model + ": carries a livery of its own");
    expect(paint_car_glb(src.data(), src.size(), -1, 0).empty(), model + ": as built is left alone");
    size_t most = 0;
    for (int color = 0; color < kCarPaints; color++) {
      for (int skin = kSkinBare; skin < kCarSkins; skin++) {
        const std::string at = model + " paint " + std::to_string(color) + " skin " + std::to_string(skin);
        const std::vector<uint8_t> out = paint_car_glb(src.data(), src.size(), color, skin);
        const auto after = read_glb_meshes(out.data(), out.size());
        expect(after.size() == before.size(), at + ": reads back whole");
        if (after.size() != before.size()) continue;
        const bool bare = skin == kSkinBare;
        const carpaint_detail::Cell to = bare ? carpaint_detail::kCpuPaints[color % carpaint_detail::kCpuPaintCount] : carpaint_detail::Cell{ color * 2, 1 };
        const Tally is = tally(after, to, kit);
        // A neutral is a kit swatch, which the car's trim may wear already.
        const double had = bare ? tally(before, to, kit).paint : 0;
        expect(std::fabs(is.paint - had - was.kit) < 1e-4 && is.kit < 1e-6, at + ": every painted face moved");
        expect((is.prints > 0) == (skin != kSkinBare), at + ": bare has no print, and nothing else goes without");
        expect((is.tris > was.tris) || skin <= 0, at + ": the skin prints something");
        expect(is.flat, at + ": still flat");
        // The top layer's lift, thrown out by a corner's mitre.
        const double out_by = (carpaint_detail::kLift + (carpaint_detail::kLayers - 1) * carpaint_detail::kLayer) / carpaint_detail::kMitre;
        for (int k = 0; k < 3; k++) {
          expect(is.hi[k] < was.hi[k] + out_by + 1e-5, at + ": inside the model's bounds");
        }
        most = std::max(most, is.verts);
      }
    }
    std::printf("%s: %zu vertices as built, %zu in its heaviest skin\n", model.c_str(), was.verts, most);
  }
  std::printf("carpaint: %d checks, %d failed\n", checked, failed);
  return failed ? 1 : 0;
}
