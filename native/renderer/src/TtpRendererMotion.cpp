// The set pieces' moving parts: what an `anim_` node does (ttp/set_motion.h)
// and how it is drawn. TtpRendererImpl.h carries what the topic files share.
//
// THE TIER. A moving part is baked like the static dressing (kit colour x live
// factor x the matte light of its REST normals, unlit vcolor), so one
// transform a frame moves it: no lit vertex, no instance buffer. The light
// stays frozen at the rest pose, which is why the verbs are spins about the
// part's own axis, sways, hops and small turns: the sun's horizontal share is
// a fifth of it (kToSun), so a 60 degree turn moves a wall's light by under
// 0.2 of the sun term, and a wheel turning about its axis keeps every face's
// light exact.
//
// THE SKIN. In full, a placement's parts are ONE skinned draw, baked in world
// space at rest, each part's vertices carried whole by a bone of its own whose
// matrix is that transform times the inverse of its rest: a knot of penguins
// is one draw and every penguin still turns, waddles and slides by itself
// (Glacier's busiest full frame drew a hundred-odd penguins one draw each).
// LITE keeps a draw per part, in its node's own frame: its builds already
// group a knot into one part, and the skinned draw is a pipeline of its own
// that the Android box's driver would compile on first sight, mid-race.
// meshopt groups corners by POSITION when it simplifies, which is why the
// skin bakes in world space: in node frames two penguins of one model lie on
// each other, and the far form would join them.
//
// THE SHADOW. The sun bake renders the gltfio originals at their rest pose,
// before the merge exists. A part that moves in place keeps that shadow (it is
// its footprint under the near-overhead sun); one that TRAVELS is taken out of
// the caster set before the bake (keepTravellersOutOfBake), or its shadow
// would stay behind where it was authored.
#include "TtpRendererImpl.h"
#include "ttp/kit_colors.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <map>

utils::Entity TtpRenderer::setAnimRoot(const gltfio::FilamentAsset* asset,
        utils::Entity ent, bool outermost) const {
    auto& tcm = mEngine->getTransformManager();
    utils::Entity root;
    for (auto ti = tcm.getInstance(ent); ti; ti = tcm.getInstance(tcm.getParent(ti))) {
        const utils::Entity e = tcm.getEntity(ti);
        if (!ttp::rt::is_set_motion_name(asset->getName(e))) continue;
        root = e;
        if (!outermost) break;
    }
    return root;
}

// A part travels if any `anim_` node over it does: one riding on a traveller
// (a wind-up key on a walking robot) leaves the bake with it.
void TtpRenderer::keepTravellersOutOfBake(const gltfio::FilamentAsset* asset,
        gltfio::FilamentInstance* inst) {
    auto& rcm = mEngine->getRenderableManager();
    auto& tcm = mEngine->getTransformManager();
    for (size_t i = 0; i < inst->getEntityCount(); i++) {
        const utils::Entity e = inst->getEntities()[i];
        if (!rcm.getInstance(e)) continue;
        for (auto ti = tcm.getInstance(e); ti; ti = tcm.getInstance(tcm.getParent(ti))) {
            const char* nm = asset->getName(tcm.getEntity(ti));
            ttp::rt::SetMotion m;
            if (ttp::rt::is_set_motion_name(nm) && ttp::rt::parse_set_motion(nm, m) && m.travels()) {
                setShadows(&e, 1, false, false);
                break;
            }
        }
    }
}

namespace {
// A cloth cut across its fly where `along` (each vertex's reach down the fly)
// passes `cut`, so a joint has vertices of its own to carry (a flag is built
// as a slab or two: eight corners and nothing between them). A triangle the
// cut crosses becomes two or three, wound as it was, the new corners' colour
// mixed along the edge.
template <class Vertex>
void cutCloth(std::vector<Vertex>& pv, std::vector<uint32_t>& pi,
        std::vector<float>& along, float cut, float eps) {
    std::vector<uint32_t> out;
    out.reserve(pi.size() + 24);
    const auto on = [&](uint32_t a, uint32_t b) {
        const float t = (cut - along[a]) / (along[b] - along[a]);
        const Vertex va = pv[a], vb = pv[b];
        Vertex v{ va.px + (vb.px - va.px) * t, va.py + (vb.py - va.py) * t,
                  va.pz + (vb.pz - va.pz) * t, 0 };
        for (int sh = 0; sh < 32; sh += 8) {
            const float ca = (float) (va.abgr >> sh & 255), cb = (float) (vb.abgr >> sh & 255);
            v.abgr |= (uint32_t) std::lround(ca + (cb - ca) * t) << sh;
        }
        pv.push_back(v);
        along.push_back(cut);
        return (uint32_t) (pv.size() - 1);
    };
    for (size_t i = 0; i + 2 < pi.size(); i += 3) {
        uint32_t t[3] = { pi[i], pi[i + 1], pi[i + 2] };
        int side[3], up = 0, down = 0;
        for (int c = 0; c < 3; c++) {
            side[c] = along[t[c]] > cut + eps ? 1 : along[t[c]] < cut - eps ? -1 : 0;
            up += side[c] > 0;
            down += side[c] < 0;
        }
        if (!up || !down) {
            out.insert(out.end(), t, t + 3);
            continue;
        }
        // Turned so corner 0 is the one apart: the corner on the cut, or the
        // one alone on its side.
        int lone = 0;
        for (int c = 0; c < 3; c++) {
            if (up + down == 2 ? side[c] == 0 : side[c] == (up == 1 ? 1 : -1)) lone = c;
        }
        const uint32_t a = t[lone], b = t[(lone + 1) % 3], c = t[(lone + 2) % 3];
        if (up + down == 2) {
            const uint32_t m = on(b, c);
            out.insert(out.end(), { a, b, m, a, m, c });
        } else {
            const uint32_t m1 = on(a, b), m2 = on(a, c);
            out.insert(out.end(), { a, m1, m2, m1, b, c, m1, c, m2 });
        }
    }
    pi.swap(out);
}
} // namespace

// After the static merge (buildDressingMerge), which leaves every slot under an
// `anim_` node to this. A part whose bake fails keeps its gltfio draw, standing
// still and live-lit, and the scene budget's live-dressing gate names it.
void TtpRenderer::buildSetMovers() {
    mSetMovers.clear();
    mSetPaths.clear();
    mSetSkins.clear();
    if (mSmokeDrape && mTrack) {
        mSmokeOrigin.y += groundSurfaceY(*mTrack, mSmokeOrigin.x, mSmokeOrigin.z) - mSmokeFootY;
        mSmokeDrape = false;
    }
    if (!mScene || !mBakeRig.valid) return;
    auto& rcm = mEngine->getRenderableManager();
    auto& tcm = mEngine->getTransformManager();
    for (size_t m = 0; m < mSetAssets.size() && m < mSetInstances.size(); m++) {
        const gltfio::FilamentAsset* asset = mSetAssets[m];
        if (!asset) continue;
        const auto keyIt = mAssetMeshKey.find(asset);
        if (keyIt == mAssetMeshKey.end()) continue;
        const auto meshIt = mGlbMeshCache.find(keyIt->second);
        if (meshIt == mGlbMeshCache.end()) continue;
        const ttp::kitcolors::Model* const colorModel = kitColors(keyIt->second);
        for (size_t k = 0; k < mSetInstances[m].size(); k++) {
            gltfio::FilamentInstance* const inst = mSetInstances[m][k];
            if (!inst) continue;
            const utils::Entity* ents = inst->getEntities();
            const size_t nEnt = inst->getEntityCount();
            // This placement's paths: `path_<chain>_<k>` empties, in k order.
            std::map<std::string, std::map<int, float3>> chains;
            for (size_t e = 0; e < nEnt; e++) {
                const char* nm = asset->getName(ents[e]);
                if (!nm || std::strncmp(nm, "path_", 5) != 0) continue;
                const char* us = std::strrchr(nm, '_');
                if (us <= nm + 4) continue;
                chains[std::string(nm + 5, us)][std::atoi(us + 1)] =
                        tcm.getWorldTransform(tcm.getInstance(ents[e]))[3].xyz;
            }
            std::map<std::string, int> pathOf;
            const float baseY = tcm.getWorldTransform(tcm.getInstance(inst->getRoot()))[3].y;
            for (const auto& [name, pts] : chains) {
                if (pts.size() < 2) continue;
                // A `drape` chain lies on the drawn ground as a `drape` part
                // does (appendBaked): lifted by the land under each point over
                // the placement's foot, so a slide down a terrain hill follows
                // the grid's chords instead of the curve they cut across.
                // A `drapegrade` chain lies on the graded land, as the bed
                // its traveller rides does (gradeSurfaceY).
                const bool drape = mTrack && name.compare(0, 5, "drape") == 0;
                const bool grade = drape && name.compare(0, 10, "drapegrade") == 0;
                SetPath sp;
                for (const auto& [i, p] : pts) {
                    sp.pts.push_back(p);
                    if (drape) {
                        sp.pts.back().y += (grade ? gradeSurfaceY(*mTrack, p.x, p.z)
                                : groundSurfaceY(*mTrack, p.x, p.z)) - baseY;
                    }
                }
                sp.at.push_back(0);
                for (size_t i = 1; i <= sp.pts.size(); i++) {
                    sp.at.push_back(sp.at.back()
                            + length(sp.pts[i % sp.pts.size()] - sp.pts[i - 1]));
                }
                if (!(sp.at.back() > 1e-4f)) continue;   // every point on one spot: no loop
                // A leg below the piece's base is meant to be out of sight
                // (the chute's swim home): say so if the ground there no
                // longer covers it, which a reshaped terrain could do.
                for (size_t i = 0; i < sp.pts.size(); i++) {
                    const float3 a = sp.pts[i], b = sp.pts[(i + 1) % sp.pts.size()];
                    for (int k = 0; k <= 8; k++) {
                        const float3 q = a + (b - a) * (k / 8.0f);
                        if (q.y < baseY - 0.05f && q.y > groundY(q.x, q.z)) {
                            utils::slog.w << "set motion: path " << name.c_str()
                                    << " shows above the ground below its piece" << utils::io::endl;
                            i = sp.pts.size();
                            break;
                        }
                    }
                }
                pathOf[name] = (int) mSetPaths.size();
                mSetPaths.push_back(std::move(sp));
            }
            // Every `anim_` node moves what hangs under it up to the next one:
            // a node inside another rides on it (a key turning in a walking
            // robot's back), so the outer ones are built first and each inner
            // one remembers the mover it rides.
            std::map<utils::Entity, size_t> moverOf;
            std::vector<std::pair<int, size_t>> order;   // (anim nodes over it, entity slot)
            for (size_t e = 0; e < nEnt; e++) {
                if (setAnimRoot(asset, ents[e], false) != ents[e]) continue;
                int depth = 0;
                for (auto ti = tcm.getInstance(tcm.getParent(tcm.getInstance(ents[e]))); ti;
                        ti = tcm.getInstance(tcm.getParent(ti))) {
                    depth += ttp::rt::is_set_motion_name(asset->getName(tcm.getEntity(ti))) ? 1 : 0;
                }
                order.push_back({ depth, e });
            }
            std::stable_sort(order.begin(), order.end());
            const auto rowIt = mSetRowOf.find(inst);
            const int setRow = rowIt != mSetRowOf.end() ? rowIt->second : -1;
            // FULL: the placement's open skinned draw (THE SKIN, above), shut
            // at kSkinBones parts and after the last. Its SetSkin is listed
            // even when the build fails, so the movers' indices hold; its
            // parts then stay in the scene, standing still.
            MergedGroup skinGroup;
            SetSkin skin;
            float3 skinLo{ 1e30f }, skinHi{ -1e30f };
            const auto closeSkin = [&]() {
                if (skin.bones.empty()) return;
                Mesh& sm = skinGroup.baked;
                sm.weld = true;
                sm.simplify = true;   // one far form for the lot (chooseLods)
                sm.boneCount = (uint32_t) skin.bones.size();
                if (buildMesh(sm)) {
                    const auto ri = rcm.getInstance(sm.entity);
                    // The box its bones sweep, never the rest box buildMesh
                    // took off the vertices: culling and the far form both.
                    rcm.setAxisAlignedBoundingBox(ri,
                            { (skinLo + skinHi) * 0.5f, (skinHi - skinLo) * 0.5f });
                    for (size_t li = 0; li < mLods.size(); li++) {
                        if (mLods[li].entity != sm.entity) continue;
                        mLods[li].lo = skinLo;
                        mLods[li].hi = skinHi;
                        skin.lod = (int) li;
                    }
                    rcm.setLayerMask(ri, 0xFF, rcm.getLayerMask(rcm.getInstance(skinGroup.sources[0])));
                    rcm.setBones(ri, skin.bones.data(), skin.bones.size());
                    for (const utils::Entity src : skinGroup.sources) mScene->remove(src);
                    skinGroup.ent = sm.entity;
                    skinGroup.feat = kFeatDressing;
                    skinGroup.setRow = setRow;
                    skin.ent = sm.entity;
                    mMergedDress.push_back(std::move(skinGroup));
                } else {
                    utils::slog.w << "set motion: a skinned draw did not build; its "
                            << skin.bones.size() << " parts stand still" << utils::io::endl;
                    destroyMesh(sm);
                }
                mSetSkins.push_back(std::move(skin));
                skinGroup = MergedGroup{};
                skin = SetSkin{};
                skinLo = float3{ 1e30f };
                skinHi = float3{ -1e30f };
            };
            for (const auto& slot : order) {
                const size_t e = slot.second;
                const utils::Entity node = ents[e];
                const char* nodeName = asset->getName(node);
                ttp::rt::SetMotion motion;
                std::string unknown;
                ttp::rt::parse_set_motion(nodeName, motion, &unknown);
                if (!unknown.empty()) {
                    utils::slog.w << "set motion: " << nodeName << " has an unknown "
                            << unknown.c_str() << utils::io::endl;
                }
                const mat4f rest = tcm.getWorldTransform(tcm.getInstance(node));
                // Everything drawn under the node, baked into ONE mesh in its frame.
                std::vector<utils::Entity> parts;
                for (size_t i = 0; i < nEnt; i++) {
                    if (rcm.getInstance(ents[i]) && setAnimRoot(asset, ents[i], false) == node) {
                        parts.push_back(ents[i]);
                    }
                }
                if (parts.empty()) continue;
                // The mover this one rides, if any (built already: outer first):
                // the nearest `anim_` node over it that became one (a node with
                // nothing drawn of its own makes none, so its riders ride on
                // past it).
                int rides = -1;
                for (auto ti = tcm.getInstance(tcm.getParent(tcm.getInstance(node)));
                        ti && rides < 0; ti = tcm.getInstance(tcm.getParent(ti))) {
                    const auto it = moverOf.find(tcm.getEntity(ti));
                    if (it != moverOf.end()) rides = (int) it->second;
                }
                // The path a part's far-form box must cover: a traveller's own,
                // or the one the traveller it rides goes round (a robot's legs).
                int lodPath = -1;
                if (motion.path) {
                    const auto p = pathOf.find(motion.chain);
                    if (p != pathOf.end()) lodPath = p->second;
                } else if (rides >= 0) {
                    lodPath = mSetMovers[(size_t) rides].lodPath;
                }
                // Baked unlit like the static runs: in the node's own frame for
                // a draw of its own, in world space at rest for a bone of the
                // placement's skinned draw (`toBake` undoes it either way).
                const bool skinned = !mLite;
                const mat4f toNode = inverse(rest);
                std::vector<Vertex> pv;
                std::vector<uint32_t> pi;
                bool ok = colorModel != nullptr;
                for (const utils::Entity src : parts) {
                    if (!ok) break;
                    const char* nm = asset->getName(src);
                    // By name, like mergeInstancedSet: two nodes of one name
                    // on different meshes (composed kit trees) are ambiguous.
                    const ttp::rt::GlbMeshNode* found = nullptr;
                    for (const auto& n : meshIt->second) {
                        if (!nm || n.name != nm) continue;
                        if (found && found->mesh != n.mesh) { found = nullptr; break; }
                        found = &n;
                    }
                    if (!found || found->mesh < 0
                            || (uint32_t) found->mesh >= colorModel->meshCount) { ok = false; break; }
                    const ttp::kitcolors::Mesh& colors = colorModel->meshes[found->mesh];
                    const auto& prims = found->prims;
                    const auto ri = rcm.getInstance(src);
                    if (colors.primCount != prims.size() || rcm.getPrimitiveCount(ri) != prims.size()) {
                        ok = false;
                        break;
                    }
                    const mat4f xf = tcm.getWorldTransform(tcm.getInstance(src));
                    const mat3f nm3 = transpose(inverse(mat3f{ xf[0].xyz, xf[1].xyz, xf[2].xyz }));
                    const mat4f into = skinned ? xf : toNode * xf;
                    for (size_t p = 0; p < prims.size() && ok; p++) {
                        const ttp::rt::GlbMeshPrim& sp = prims[p];
                        const MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, p);
                        if (colors.prims[p].vertexCount * 3 != sp.pos.size()
                                || sp.normal.size() != sp.pos.size() || !mi
                                || !mi->getMaterial()->hasParameter("baseColorFactor")) {
                            ok = false;
                            break;
                        }
                        // The live factor is display-encoded (bakeMergedRun's note).
                        const float3 fe = mi->getParameter<float4>("baseColorFactor").xyz;
                        const float3 factor{ srgbChannel(fe.x), srgbChannel(fe.y), srgbChannel(fe.z) };
                        const uint8_t* rgb = colors.prims[p].rgb;
                        const uint32_t base = (uint32_t) pv.size();
                        for (size_t i = 0; i < sp.pos.size() / 3; i++) {
                            const float4 pos{ sp.pos[i * 3], sp.pos[i * 3 + 1], sp.pos[i * 3 + 2], 1 };
                            const float3 pl = (into * pos).xyz;
                            const float3 nw = normalize(nm3 * float3{ sp.normal[i * 3],
                                    sp.normal[i * 3 + 1], sp.normal[i * 3 + 2] });
                            const float3 lin = srgbBytesToLinear(rgb + 3 * i) * factor;
                            pv.push_back({ pl.x, pl.y, pl.z,
                                    packShown(lin * bakedMatteLight(nw), 1.0f) });
                        }
                        for (const uint32_t ix : sp.idx) pi.push_back(base + ix);
                    }
                }
                if (!ok || pv.empty() || pi.empty()) {
                    utils::slog.w << "set motion: " << (nodeName ? nodeName : "?")
                            << " did not bake; it stands still" << utils::io::endl;
                    continue;
                }
                SetMover mv;
                mv.rest = rest;
                // A `drape` part stands where the ground is drawn, as the
                // draped parts round it do (appendBaked), and what rides it
                // goes up with it: left at its rest as built, a carousel's
                // horses sank through their own deck.
                if (motion.drape && mTrack && !motion.travels()) {
                    mv.drape = groundSurfaceY(*mTrack, rest[3].x, rest[3].z) - baseY;
                } else if (rides >= 0) {
                    mv.drape = mSetMovers[(size_t) rides].drape;
                }
                mv.rest[3].y += mv.drape;
                mv.toBake = skinned ? toNode : mat4f{};
                mv.scale = length(rest[0].xyz);
                const float inv = mv.scale > 0 ? 1.0f / mv.scale : 1.0f;
                mv.restInv = transpose(mat3f{ rest[0].xyz * inv, rest[1].xyz * inv, rest[2].xyz * inv });
                // Out of step per placement and per part: the part's spot and
                // the node's slot, so the same track always moves the same; a
                // part in step (`o`) counts from its placement's root instead,
                // the spot every part of the placement shares.
                const auto spot = [](const float3& p) {
                    return (uint32_t) (int32_t) std::lround(p.x * 16) * 73856093u
                            ^ (uint32_t) (int32_t) std::lround(p.z * 16) * 19349663u;
                };
                mv.phase = ttp::rt::set_motion_part_phase(motion,
                        spot(rest[3].xyz) ^ (uint32_t) e * 83492791u,
                        spot(tcm.getWorldTransform(tcm.getInstance(inst->getRoot()))[3].xyz));
                if (motion.path) {
                    const auto p = pathOf.find(motion.chain);
                    if (p != pathOf.end()) {
                        mv.path = p->second;
                    } else {
                        // Already out of the sun bake as a traveller: it
                        // stands still with no shadow, so it must be loud.
                        utils::slog.w << "set motion: " << nodeName << " rides path "
                                << motion.chain.c_str() << ", which has no loop; it stands still"
                                << utils::io::endl;
                        motion.path = false;
                    }
                }
                mv.lodPath = lodPath;
                mv.lodOrigin = rides >= 0 ? mSetMovers[(size_t) rides].lodOrigin : mv.rest[3].xyz;
                mv.lift = mv.scale * ((motion.bob ? motion.bobHeight : 0.0f)
                        + (motion.hop ? motion.hopHeight : 0.0f) + (motion.waddle ? 0.05f : 0.0f))
                        + (rides >= 0 ? mSetMovers[(size_t) rides].lift : 0.0f);
                if (rides >= 0) {
                    mv.parent = rides;
                    mv.onParent = inverse(mSetMovers[(size_t) rides].rest) * mv.rest;
                }
                // The traveller whose pivot its box follows: itself, or the
                // one it rides (whose lodRoot is already set: outer first).
                if (lodPath >= 0) {
                    mv.lodRoot = motion.path ? (int) mSetMovers.size() : mSetMovers[(size_t) rides].lodRoot;
                }
                // A cloth's frame, read off its vertices in the node's own
                // (set_motion_flutter_frame). A part with no fly to speak of
                // stands still.
                std::vector<float> along;
                if (motion.flutter) {
                    std::vector<float3> q(pv.size());
                    for (size_t i = 0; i < pv.size(); i++) {
                        const float4 w{ pv[i].px, pv[i].py, pv[i].pz, 1 };
                        q[i] = skinned ? (toNode * w).xyz : w.xyz;
                    }
                    mv.cloth = ttp::rt::set_motion_flutter_frame(&q[0].x, q.size(), 3, motion.flutterHoist);
                    if (!(mv.cloth.len > 1e-4f)) {
                        motion.flutter = false;
                    } else if (skinned) {
                        const float3 u{ mv.cloth.u[0], mv.cloth.u[1], mv.cloth.u[2] };
                        along.resize(q.size());
                        for (size_t i = 0; i < q.size(); i++) along[i] = dot(q[i], u);
                        for (int j = 1; j < motion.flutterJoints; j++) {
                            cutCloth(pv, pi, along, mv.cloth.len * (float) j / (float) motion.flutterJoints,
                                    1e-3f * mv.cloth.len);
                        }
                    }
                }
                mv.motion = std::move(motion);
                const bool cloth = mv.motion.flutter;
                if (skinned) {
                    // A cloth takes a bone a cut, the hoist and the free end
                    // included; the rest a bone a part.
                    const size_t nBones = cloth ? (size_t) mv.motion.flutterJoints + 1 : 1;
                    if (skin.bones.size() + nBones > kSkinBones) closeSkin();
                    // A bone of the placement's open skinned draw. The draw's
                    // box holds every pose of the part: its rest vertices'
                    // reach from its anchor, turned any way and lifted, round
                    // the anchor or round every spot of the loop it rides.
                    const mat4f atRest = mv.rest * mv.toBake;
                    float reach = 0, own = 0;
                    for (const Vertex& v : pv) {
                        const float3 w = (atRest * float4{ v.px, v.py, v.pz, 1 }).xyz;
                        reach = std::max(reach, length(w - mv.lodOrigin));
                        own = std::max(own, length(w - mv.rest[3].xyz));
                    }
                    reach += mv.lift;
                    // A cloth bends about every cut: a corner's way down the
                    // fly and its way off it, end to end.
                    if (cloth) reach *= 1.42f;
                    // This frame's box (stepSetMovers): a rider turns about its
                    // own pivot as it rides, so its reach round its traveller's
                    // is bounded by the two, not by its rest pose alone.
                    mv.reach = std::max(reach, length(mv.rest[3].xyz - mv.lodOrigin) + own + mv.lift);
                    if (lodPath < 0) {
                        skinLo = min(skinLo, mv.lodOrigin - reach);
                        skinHi = max(skinHi, mv.lodOrigin + reach);
                        skin.stillLo = min(skin.stillLo, mv.lodOrigin - reach);
                        skin.stillHi = max(skin.stillHi, mv.lodOrigin + reach);
                    } else {
                        for (const float3& q : mSetPaths[(size_t) lodPath].pts) {
                            skinLo = min(skinLo, q - reach);
                            skinHi = max(skinHi, q + reach);
                        }
                        skin.travels = true;
                    }
                    Mesh& sm = skinGroup.baked;
                    const uint32_t base = (uint32_t) sm.verts.size();
                    const uint16_t bone = (uint16_t) skin.bones.size();
                    sm.verts.insert(sm.verts.end(), pv.begin(), pv.end());
                    sm.bones.resize(sm.verts.size(), Mesh::Bone{ { bone, 0, 0, 0 }, { 255, 0, 0, 0 } });
                    if (cloth) {
                        // Each corner on the cut it stands on, or shared
                        // between the two it stands between.
                        const int n = mv.motion.flutterJoints;
                        for (size_t i = 0; i < pv.size(); i++) {
                            const float x = std::min((float) n, std::max(0.0f,
                                    along[i] / mv.cloth.len * (float) n));
                            const int j = std::min(n - 1, (int) x);
                            const int w = (int) std::lround((x - (float) j) * 255.0f);
                            sm.bones[base + i] = Mesh::Bone{
                                    { (uint16_t) (bone + j), (uint16_t) (bone + j + 1), 0, 0 },
                                    { (uint8_t) (255 - w), (uint8_t) w, 0, 0 } };
                        }
                    }
                    for (const uint32_t ix : pi) sm.idx.push_back(base + ix);
                    skinGroup.sources.insert(skinGroup.sources.end(), parts.begin(), parts.end());
                    skin.bones.insert(skin.bones.end(), nBones, atRest);
                    mv.skin = (int) mSetSkins.size();
                    mv.bone = bone;
                    moverOf[node] = mSetMovers.size();
                    mSetMovers.push_back(std::move(mv));
                    if (skin.bones.size() >= kSkinBones) closeSkin();
                    continue;
                }
                MergedGroup g;
                Mesh& mesh = g.baked;
                mesh.verts = std::move(pv);
                mesh.idx = std::move(pi);
                mesh.weld = true;
                // A far form like the static runs' (chooseLods).
                mesh.simplify = true;
                if (!buildMesh(mesh)) {
                    utils::slog.w << "set motion: " << (nodeName ? nodeName : "?")
                            << " did not bake; it stands still" << utils::io::endl;
                    destroyMesh(mesh);
                    continue;
                }
                // chooseLods measures to a WORLD box: the rest pose's, which an
                // in-place motion never strays far from; for a traveller (or a
                // part riding one), every spot of its loop with the part's
                // reach round its traveller's origin, turned any way.
                for (size_t li = 0; li < mLods.size(); li++) {
                    LodRange& r = mLods[li];
                    if (r.entity != mesh.entity) continue;
                    float3 lo{ 1e30f }, hi{ -1e30f };
                    float cornerReach = 0, own = 0;
                    for (int c = 0; c < 8; c++) {
                        const float3 p{ (c & 1) ? r.hi.x : r.lo.x, (c & 2) ? r.hi.y : r.lo.y,
                                        (c & 4) ? r.hi.z : r.lo.z };
                        const float3 w = (rest * float4{ p, 1 }).xyz;
                        lo = min(lo, w);
                        hi = max(hi, w);
                        cornerReach = std::max(cornerReach, length(w - mv.lodOrigin));
                        own = std::max(own, length(w - rest[3].xyz));
                    }
                    if (lodPath >= 0) {
                        lo = float3{ 1e30f };
                        hi = float3{ -1e30f };
                        for (const float3& q : mSetPaths[(size_t) lodPath].pts) {
                            lo = min(lo, q - cornerReach);
                            hi = max(hi, q + cornerReach);
                        }
                        mv.lod = (int) li;
                        mv.reach = std::max(cornerReach, length(rest[3].xyz - mv.lodOrigin) + own) + mv.lift;
                    }
                    r.lo = lo;
                    r.hi = hi;
                }
                // The originals' layer: a traveller's already lacks the caster bit.
                if (const auto ri = rcm.getInstance(mesh.entity)) {
                    rcm.setLayerMask(ri, 0xFF, rcm.getLayerMask(rcm.getInstance(parts[0])));
                }
                for (const utils::Entity src : parts) mScene->remove(src);
                g.ent = mesh.entity;
                g.feat = kFeatDressing;
                g.sources = parts;
                g.setRow = setRow;
                mv.ent = g.ent;
                mMergedDress.push_back(std::move(g));
                moverOf[node] = mSetMovers.size();
                mSetMovers.push_back(std::move(mv));
            }
            closeSkin();
        }
    }
}

namespace {
mat4f axisTurn(char axis, float a) {
    return mat4f::rotation(a, axis == 'x' ? float3{ 1, 0, 0 }
            : axis == 'z' ? float3{ 0, 0, 1 } : float3{ 0, 1, 0 });
}
} // namespace

void TtpRenderer::stepSetMovers(const std::vector<float3>& carPosW) {
    if (mSetMovers.empty()) return;
    auto& tcm = mEngine->getTransformManager();
    // The point `s` along a closed path (arclength, any value). `glide` rounds
    // it off as the uniform cubic B-spline of its points, whose heading AND
    // turn run on without a step: walked straight from point to point, a
    // flier's lean came and went at every one.
    const auto pathPoint = [](const SetPath& p, float s, bool glide = false) {
        const float loop = p.at.back();
        s -= std::floor(s / loop) * loop;
        const size_t n = p.pts.size();
        size_t i = (size_t) (std::upper_bound(p.at.begin(), p.at.end(), s) - p.at.begin());
        i = i ? std::min(i - 1, n - 1) : 0;
        const float seg = p.at[i + 1] - p.at[i];
        const float t = seg > 0 ? (s - p.at[i]) / seg : 0;
        if (glide) {
            const float u = 1 - t;
            return (p.pts[(i + n - 1) % n] * (u * u * u) + p.pts[i] * (3 * t * t * t - 6 * t * t + 4)
                    + p.pts[(i + 1) % n] * (3 * u * u * u - 6 * u * u + 4) + p.pts[(i + 2) % n] * (t * t * t)) / 6.0f;
        }
        return p.pts[i] + (p.pts[(i + 1) % n] - p.pts[i]) * t;
    };
    // Where each mover is this frame, for the ones riding it (outer first),
    // handed to its draw: its bone of the placement's skinned draw, or its own
    // renderable's transform.
    mSetMoverNow.resize(mSetMovers.size());
    const auto place = [&](size_t k, const mat4f& w) {
        const SetMover& mv = mSetMovers[k];
        mSetMoverNow[k] = w;
        if (mv.skin >= 0) mSetSkins[(size_t) mv.skin].bones[mv.bone] = w * mv.toBake;
        else if (const auto ti = tcm.getInstance(mv.ent)) tcm.setTransform(ti, w);
    };
    for (size_t k = 0; k < mSetMovers.size(); k++) {
        const SetMover& mv = mSetMovers[k];
        mSetMoverNow[k] = mv.rest;
        const ttp::rt::SetMotion& m = mv.motion;
        if (m.path && mv.path >= 0) {
            // Along the path at a steady pace, facing along it. The heading is
            // the chord across a short window, so a corner turns the part
            // round instead of flipping it.
            const SetPath& p = mSetPaths[(size_t) mv.path];
            const float s = ttp::rt::set_motion_path_at(m, mTime) * p.at.back();
            const bool flies = m.pathFace == 3;
            const float3 at = pathPoint(p, s, flies);
            float3 fwd = pathPoint(p, s + 0.4f, flies) - pathPoint(p, s - 0.4f, flies);
            mat3f rot{ mv.rest[0].xyz / mv.scale, mv.rest[1].xyz / mv.scale,
                       mv.rest[2].xyz / mv.scale };
            if (m.pathFace == 1 || m.pathFace == 3) fwd.y = 0;
            if (m.pathFace > 0 && dot(fwd, fwd) > 1e-8f) {
                const float3 x = normalize(fwd);
                // Back up; straight up or down, the back faces the way the
                // part was tipping from (its rest +X behind a climb, ahead of
                // a dive), which is where world-up's projection was heading.
                float3 up{ 0, 1, 0 };
                if (std::fabs(x.y) > 0.995f) up = rot[0] * (x.y > 0 ? -1.0f : 1.0f);
                float3 y = normalize(up - x * dot(up, x));
                if (m.pathFace == 3) {
                    // A flier banked into its turn (set_motion_bank), the
                    // turn read across a stride either side, wider than the
                    // heading's window so the lean comes and goes smoothly.
                    constexpr float STRIDE = 1.0f;
                    const float3 back = at - pathPoint(p, s - STRIDE, true), on = pathPoint(p, s + STRIDE, true) - at;
                    const float turn = std::atan2(back.x * on.z - back.z * on.x, back.x * on.x + back.z * on.z);
                    const float bank = ttp::rt::set_motion_bank(turn, STRIDE, p.at.back() / m.pathPeriod);
                    y = y * std::cos(bank) + cross(x, y) * std::sin(bank);
                }
                rot = mat3f{ x, y, cross(x, y) };
            }
            mat4f w{ float4{ rot[0] * mv.scale, 0 }, float4{ rot[1] * mv.scale, 0 },
                     float4{ rot[2] * mv.scale, 0 }, float4{ at, 1 } };
            // A traveller may also bob, spin and waddle in its own frame as it
            // goes: a ball bounces and rolls along its path, a walking
            // penguin rocks from foot to foot.
            if (m.spin || m.bob || m.waddle) {
                const ttp::rt::SetMotionPose pose = ttp::rt::set_motion_pose(m, mTime, mv.phase,
                        nullptr, 0);
                w = w * mat4f::translation(float3{ 0, pose.lift, 0 });
                if (m.spin) w = w * axisTurn(m.spinAxis, pose.spin);
                if (pose.roll != 0) w = w * mat4f::rotation(pose.roll, float3{ 1, 0, 0 });
            }
            place(k, w);
            continue;
        }
        if (m.flutter) {
            // A cloth: in full every cut on its own bone, in lite the whole
            // part swinging on its first joint's bend.
            const mat4f base = mv.parent >= 0 ? mSetMoverNow[(size_t) mv.parent] * mv.onParent : mv.rest;
            const ttp::rt::SetFlutterFrame& f = mv.cloth;
            if (mv.skin >= 0) {
                ttp::rt::SetFlutterJoint joints[ttp::rt::kFlutterMax + 1];
                ttp::rt::set_motion_flutter_joints(m, f, mTime, mv.phase, joints);
                const float3 u{ f.u[0], f.u[1], f.u[2] };
                auto& bones = mSetSkins[(size_t) mv.skin].bones;
                for (int j = 0; j <= m.flutterJoints; j++) {
                    const float* r = joints[j].rot;
                    const mat4f turn{ float4{ r[0], r[1], r[2], 0 }, float4{ r[3], r[4], r[5], 0 },
                                      float4{ r[6], r[7], r[8], 0 },
                                      float4{ joints[j].pos[0], joints[j].pos[1], joints[j].pos[2], 1 } };
                    bones[mv.bone + (uint32_t) j] = base * turn
                            * mat4f::translation(u * (-f.len * (float) j / (float) m.flutterJoints))
                            * mv.toBake;
                }
                mSetMoverNow[k] = base;
            } else {
                float out = 0, dip = 0;
                ttp::rt::set_motion_flutter_bend(m, mTime, mv.phase, 1, out, dip);
                place(k, base * mat4f::rotation(out, float3{ f.h[0], f.h[1], f.h[2] })
                        * mat4f::rotation(dip, float3{ f.n[0], f.n[1], f.n[2] }));
            }
            continue;
        }
        size_t n = 0;
        if (m.watch || m.hop) {
            mSetMotionCars.resize(carPosW.size());
            const float3 o = mv.rest[3].xyz;
            for (const float3& c : carPosW) {
                const float3 d = c - o;
                const float dist = length(d);
                if (!(dist < std::max(m.watch ? m.watchRadius : 0.0f, m.hop ? m.hopRadius : 0.0f))) {
                    continue;
                }
                const float3 l = mv.restInv * d;
                mSetMotionCars[n++] = { l.x, l.z, dist };
            }
        }
        const ttp::rt::SetMotionPose pose = ttp::rt::set_motion_pose(m, mTime, mv.phase,
                mSetMotionCars.data(), n);
        mat4f local = mat4f::translation(float3{ 0, pose.lift, 0 });
        if (pose.yaw != 0) local = local * mat4f::rotation(pose.yaw, float3{ 0, 1, 0 });
        if (m.sway) local = local * axisTurn(m.swayAxis, pose.sway);
        if (m.spin) local = local * axisTurn(m.spinAxis, pose.spin);
        if (pose.roll != 0) local = local * mat4f::rotation(pose.roll, float3{ 1, 0, 0 });
        const mat4f base = mv.parent >= 0 ? mSetMoverNow[(size_t) mv.parent] * mv.onParent : mv.rest;
        place(k, base * local);
    }
    // Each traveller's box is where it is this frame, its reach round the
    // pivot of the traveller it rides: in lite its own far form's, in full
    // the skin's, culling and far form both, with the box of what moves in
    // place there. A loop's sweep stood in for it, and a line round the map
    // swept the whole map: never culled, never far.
    // The far-form range of `ent`, its index kept in `at` and found again
    // when a rebuild elsewhere moved it (destroyMesh erases from mLods).
    const auto lodOf = [&](int& at, utils::Entity ent) -> LodRange* {
        if (at < 0) return nullptr;
        if ((size_t) at >= mLods.size() || mLods[(size_t) at].entity != ent) {
            at = -1;
            for (size_t li = 0; li < mLods.size(); li++) {
                if (mLods[li].entity == ent) { at = (int) li; break; }
            }
        }
        return at >= 0 ? &mLods[(size_t) at] : nullptr;
    };
    for (SetSkin& sk : mSetSkins) {
        sk.nowLo = sk.stillLo;
        sk.nowHi = sk.stillHi;
    }
    for (SetMover& mv : mSetMovers) {
        if (mv.lodRoot < 0) continue;
        const float3 c = mSetMoverNow[(size_t) mv.lodRoot][3].xyz;
        if (mv.skin >= 0) {
            SetSkin& sk = mSetSkins[(size_t) mv.skin];
            sk.nowLo = min(sk.nowLo, c - mv.reach);
            sk.nowHi = max(sk.nowHi, c + mv.reach);
        } else if (LodRange* r = lodOf(mv.lod, mv.ent)) {
            r->lo = c - mv.reach;
            r->hi = c + mv.reach;
        }
    }
    auto& rcm = mEngine->getRenderableManager();
    for (SetSkin& sk : mSetSkins) {
        const auto ri = rcm.getInstance(sk.ent);
        if (!ri) continue;
        rcm.setBones(ri, sk.bones.data(), sk.bones.size());
        if (!sk.travels) continue;
        rcm.setAxisAlignedBoundingBox(ri, { (sk.nowLo + sk.nowHi) * 0.5f, (sk.nowHi - sk.nowLo) * 0.5f });
        if (LodRange* r = lodOf(sk.lod, sk.ent)) {
            r->lo = sk.nowLo;
            r->hi = sk.nowHi;
        }
    }
}

// Six soft puffs rising, growing and fading on a staggered loop, close
// enough to overlap into a column (the JS sprites, as blend quads billboarded
// per cell); renderWorld moves them.
void TtpRenderer::buildSmokePuffs(const float3& origin, float scale, float period, const float3& dir) {
    mSmokeOrigin = origin;
    mSmokeScale = scale;
    mSmokePeriod = period;
    mSmokeDir = dir;
    if (!mBlendMaterial) return;
    mSmoke.resize(6);
    const BlurKernel blur(6.0f);
    // 8px cells: the 6px blur spreads the disc edge over ~12px of the 64x64
    // field, so every gradient still gets a sample.
    constexpr int NX = 8, NY = 8;
    for (Mesh& m : mSmoke) {
        // Wood-smoke grey: every chimney is on the snow cup, where a white
        // puff is one more snowflake. A gun's burst is powder smoke, pale,
        // and its first puff is the muzzle's flash (renderWorld shows it for
        // an instant): chimney grey, it hung over a beach as dark blots.
        const uint32_t tint = period <= 0 ? 0x8d949e : &m == &mSmoke[0] ? 0xffd684 : 0xf1ede2;
        for (int j = 0; j <= NY; j++) {
            for (int k = 0; k <= NX; k++) {
                const float px = (float) k / NX * 64.0f;
                const float py = (float) j / NY * 64.0f;
                const float cov = blur.coverage(px, py, [](float bx, float by) {
                    const float dx = bx - 32, dy = by - 32;
                    return dx * dx + dy * dy <= 18 * 18;
                });
                m.verts.push_back({ (float) k / NX - 0.5f, 0.5f - (float) j / NY, 0,
                                    packShown(srgbToLinear(tint), 1.0f, cov) });
            }
        }
        for (int j = 0; j < NY; j++) {
            for (int k = 0; k < NX; k++) {
                const uint32_t b = (uint32_t) (j * (NX + 1) + k);
                const uint32_t n = b + (uint32_t) (NX + 1);
                m.idx.insert(m.idx.end(), { b, n, b + 1, b + 1, n, n + 1 });
            }
        }
        buildMesh(m, true, mBlendMaterial->getDefaultInstance(), 5);
    }
}
