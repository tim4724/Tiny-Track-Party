// The car field: slot bodies and the body pool, ghosts, the shadow fits and
// the merged draws. TtpRendererImpl.h carries what the topic files share.
#include "TtpRendererImpl.h"
#include "../generated/kit_atlas.h"

#include "ttp/car_paint.h"

#include <gltfio/TextureProvider.h>
#include <utils/Log.h>

#include <set>

namespace {
// gltfio asks for a base-colour atlas as an sRGB texture, which the GPU would
// decode to linear on every sample. The scene is authored in display space
// (TtpRendererImpl.h): the atlas's bytes ARE the albedo vglb multiplies, so
// every texture is created as plain RGBA8 — the flag is dropped on the way in
// and the stb decoder behind this does the rest unchanged.
class DisplayTextureProvider final : public filament::gltfio::TextureProvider {
public:
    explicit DisplayTextureProvider(TextureProvider* inner) : mInner(inner) {}
    ~DisplayTextureProvider() override { delete mInner; }
    Texture* pushTexture(const uint8_t* data, size_t byteCount, const char* mimeType,
            TextureFlags) override {
        return mInner->pushTexture(data, byteCount, mimeType, TextureFlags::NONE);
    }
    Texture* popTexture() override { return mInner->popTexture(); }
    void updateQueue() override { mInner->updateQueue(); }
    const char* getPushMessage() const override { return mInner->getPushMessage(); }
    const char* getPopMessage() const override { return mInner->getPopMessage(); }
    void waitForCompletion() override { mInner->waitForCompletion(); }
    void cancelDecoding() override { mInner->cancelDecoding(); }
    size_t getPushedCount() const override { return mInner->getPushedCount(); }
    size_t getPoppedCount() const override { return mInner->getPoppedCount(); }
    size_t getDecodedCount() const override { return mInner->getDecodedCount(); }
private:
    TextureProvider* mInner;
};
} // namespace


// Repaint the monster truck's CHASSIS (only) to one flat neutral, per instance.
//
// Every mesh in vehicle-monster-truck.glb shares a single `colormap` material,
// so there is no material-level handle on "the frame" — setting the base factor
// on the asset's instances repaints the tyres with it. The JS answer is to clone
// the material for the chassis mesh and null its map; the Filament equivalent is
// a per-PRIMITIVE instance on the chassis renderable, with the palette atlas
// swapped for a white 1×1 so the flat colour is the whole result.
void TtpRenderer::recolourMonsterChassis(gltfio::FilamentAsset* asset,
        const std::vector<gltfio::FilamentInstance*>& instances, const math::float4& rgba) {
    if (!asset) return;
    Texture* const white = whiteTexture();
    auto& rcm = mEngine->getRenderableManager();
    const TextureSampler smp(TextureSampler::MinFilter::NEAREST, TextureSampler::MagFilter::NEAREST);
    for (gltfio::FilamentInstance* inst : instances) {
        if (!inst) continue;
        const utils::Entity* ents = inst->getEntities();
        for (size_t k = 0; k < inst->getEntityCount(); k++) {
            const char* nm = asset->getName(ents[k]);
            if (!nm || std::strcmp(nm, "chassis") != 0) continue;
            const auto ri = rcm.getInstance(ents[k]);
            if (!ri) continue;
            for (size_t p = 0, n = rcm.getPrimitiveCount(ri); p < n; p++) {
                MaterialInstance* src = rcm.getMaterialInstanceAt(ri, p);
                if (!src) continue;
                MaterialInstance* own = MaterialInstance::duplicate(src, "monster-chassis");
                if (!own) continue;
                if (own->getMaterial()->hasParameter("baseColorFactor")) {
                    // Display space: the factor is encoded like every other.
                    own->setParameter("baseColorFactor", math::float4{ encodeSrgb(rgba.xyz), rgba.w });
                }
                if (white && own->getMaterial()->hasParameter("baseColorMap")) {
                    own->setParameter("baseColorMap", white, smp);
                }
                mMonsterMatInstances.push_back(own); // freed with the monster pools
                rcm.setMaterialInstanceAt(ri, p, own);
            }
        }
    }
}

// gltfio's material provider, answered with the kit's OWN matte material — see
// vglb.mat for what that buys, and for why the parameter names below are a
// contract rather than a choice.
//
// It is an adapter, not a replacement: anything vglb cannot express goes to a
// real ubershader provider held beside it, so an asset that grows a normal map
// or a blend mode keeps rendering (just the old way). The kit's only regular
// visitors to that path are the GHOST twins, which glb.cc rewrites to alphaMode
// BLEND.
//
// It OWNS NEITHER MATERIAL. vglb is compiled by buildScene alongside every other
// .filamat and destroyed with the renderer; the ubershader cache belongs to the
// provider we delegate to. destroyMaterials/getMaterials therefore just forward,
// and freeing this object frees nothing twice.
namespace {

class TtpGlbMaterials : public gltfio::MaterialProvider {
public:
    TtpGlbMaterials(Material* material, Material* fade, Material* flat, Texture* white,
            gltfio::MaterialProvider* fallback)
            : mMaterial(material), mFade(fade), mFlat(flat), mWhite(white),
              mFallback(fallback) {}
    ~TtpGlbMaterials() override { delete mFallback; }

    // Everything vglb.mat can be, in one place. A config outside this is not an
    // error and not a warning — it is an asset that wants the full glTF surface
    // model, and gltfio already has a provider for that.
    // OUR MATERIAL FOR THIS CONFIG, or null to hand it to the ubershader. Both
    // entry points below go through here rather than re-stating the two halves
    // of the test, which would then have to be kept identical by inspection.
    Material* resolve(const gltfio::MaterialKey& c, const gltfio::UvMap& uvmap,
            const char* label) const {
        Material* const m = pick(c, label);
        return (m && expressible(c, uvmap)) ? m : nullptr;
    }

    // OPAQUE takes vglb, BLEND takes vglbfade, and MASK is the one alpha mode
    // nothing in the kit uses — it would need an alpha-test material and a
    // maskThreshold, so it goes to the ubershader like any other feature we do
    // not have a material for. An opaque material named `<name>#flat` is one
    // flat_material_glb cloned for an all-flat mesh, and takes vglbflat.
    Material* pick(const gltfio::MaterialKey& c, const char* label) const {
        if (c.alphaMode == gltfio::AlphaMode::OPAQUE) {
            return mFlat && isFlatLabel(label) ? mFlat : mMaterial;
        }
        if (c.alphaMode == gltfio::AlphaMode::BLEND) return mFade;
        return nullptr;
    }

    static bool isFlatLabel(const char* label) {
        const size_t n = label ? std::strlen(label) : 0;
        const size_t k = std::strlen(ttp::rt::kFlatMaterialSuffix);
        return n >= k && !std::strcmp(label + n - k, ttp::rt::kFlatMaterialSuffix);
    }

    static bool expressible(const gltfio::MaterialKey& c, const gltfio::UvMap& uvmap) {
        return !c.unlit && !c.useSpecularGlossiness
                && !c.hasNormalTexture && !c.hasOcclusionTexture && !c.hasEmissiveTexture
                && !c.hasMetallicRoughnessTexture
                && !c.hasClearCoat && !c.hasSheen && !c.hasTransmission && !c.hasVolume
                && !c.hasSpecular && !c.hasIOR && !c.enableDiagnostics
                // vglb reads getUV0(), so a base colour parked on Filament's
                // second uv set would sample the wrong channel silently.
                && (!c.hasBaseColorTexture || uvmap[c.baseColorUV] == gltfio::UvSet::UV0);
    }

    Material* getMaterial(gltfio::MaterialKey* config, gltfio::UvMap* uvmap,
            const char* label) override {
        gltfio::constrainMaterial(config, uvmap);
        if (Material* m = resolve(*config, *uvmap, label)) return m;
        return mFallback->getMaterial(config, uvmap, label);
    }

    MaterialInstance* createMaterialInstance(gltfio::MaterialKey* config, gltfio::UvMap* uvmap,
            const char* label, const char* extras) override {
        gltfio::constrainMaterial(config, uvmap);
        Material* const mat = resolve(*config, *uvmap, label);
        if (!mat) {
            return mFallback->createMaterialInstance(config, uvmap, label, extras);
        }
        // The label is the glTF MATERIAL name, and it has to survive: the
        // scenery recolour matches theme tints against MaterialInstance::getName().
        MaterialInstance* mi = mat->createInstance(label);
        if (!mi) return nullptr;
        mi->setDoubleSided(config->doubleSided);
        mi->setCullingMode(config->doubleSided ? MaterialInstance::CullingMode::NONE
                                               : MaterialInstance::CullingMode::BACK);
        // The one sampler, resolved before the first draw — Filament draws with
        // every sampler bound, and gltfio only overwrites this when the glTF
        // material carries a texture at all.
        const TextureSampler smp(TextureSampler::MinFilter::LINEAR,
                TextureSampler::MagFilter::LINEAR);
        if (mWhite) mi->setParameter("baseColorMap", mWhite, smp);
        // gltfio only writes this when the source declared a uv transform, and
        // the shader multiplies by it unconditionally — so it has to start as
        // something, and zero would collapse every uv to the atlas origin.
        mi->setParameter("baseColorUvMatrix", math::mat3f());
        return mi;
    }

    // vglb needs uv0 whether or not the primitive carries one, and vglbflat
    // requires a colour stream it overwrites before reading (vglbflat.mat).
    bool needsDummyData(VertexAttribute attrib) const noexcept override {
        return attrib == VertexAttribute::UV0 || attrib == VertexAttribute::COLOR
                || mFallback->needsDummyData(attrib);
    }

    // Both of these are the cache's, and the cache is the fallback's — vglb is a
    // renderer-scope material like vlit or vroad, not something a client may
    // take ownership of here.
    size_t getMaterialsCount() const noexcept override { return mFallback->getMaterialsCount(); }
    const Material* const* getMaterials() const noexcept override {
        return mFallback->getMaterials();
    }
    void destroyMaterials() override { mFallback->destroyMaterials(); }

private:
    Material* const mMaterial;   // opaque; null falls the whole kit back
    Material* const mFade;       // alphaMode BLEND — the ghost twins
    Material* const mFlat;       // `#flat` clones — the welded car bodies
    Texture* const mWhite;
    gltfio::MaterialProvider* const mFallback;
};

}  // namespace

void TtpRenderer::ensureAssetLoader() {
    if (mAssetLoader) return;
    gltfio::MaterialProvider* uber = gltfio::createUbershaderProvider(mEngine,
            UBERARCHIVE_DEFAULT_DATA, UBERARCHIVE_DEFAULT_SIZE);
    // vglb.filamat absent (an older asset set) leaves the ubershader in place on
    // its own, which is what every shell did before this material existed.
    mMatProvider = mGlbMaterial
            ? (gltfio::MaterialProvider*) new TtpGlbMaterials(
                    mGlbMaterial, mGlbFadeMaterial, mGlbFlatMaterial, whiteTexture(), uber)
            : uber;
    gltfio::AssetConfiguration ac{};
    ac.engine = mEngine;
    ac.materials = mMatProvider;
    // Node names, which gltfio only records when handed a manager. Without
    // one getName() is nullptr everywhere and every name-driven rule below
    // (chassis recolour, monster wheels, the "skip the wheels" graft-seat
    // measurement) no-ops without a word.
    mNames = new utils::NameComponentManager(utils::EntityManager::get());
    ac.names = mNames;
    mAssetLoader = gltfio::AssetLoader::create(ac);
    gltfio::ResourceConfiguration rc{};
    rc.engine = mEngine;
    // No `gltfPath`: it only resolves RELATIVE uris against a base file and
    // there is no filesystem here (the shell hands every byte over by name, see
    // addResourceData below), so the `rc{}` zero is already the right answer.
    // The field is UTILS_DEPRECATED upstream and scheduled for removal — setting
    // it to nullptr bought nothing and cost a warning on every renderer build.
    rc.normalizeSkinningWeights = true;
    mResourceLoader = new gltfio::ResourceLoader(rc);
    mStbProvider = new DisplayTextureProvider(gltfio::createStbProvider(mEngine));
    mResourceLoader->addTextureProvider("image/png", mStbProvider);
    mResourceLoader->addTextureProvider("image/jpeg", mStbProvider);
}

// gltfio fills baseColorFactor from the glTF, in LINEAR, on every material
// instance it creates. The scene is authored in display space
// (TtpRendererImpl.h), so the factor is encoded here, once, right after the
// asset is made — every later writer of a factor (the biome recolour, the box
// tint, the monster chassis, the fade twins) encodes its own. A set, because
// one MaterialInstance serves many primitives and must not be encoded twice.
void TtpRenderer::displayKitFactors(gltfio::FilamentAsset* asset) {
    if (!asset) return;
    auto& rcm = mEngine->getRenderableManager();
    std::set<MaterialInstance*> seen;
    const utils::Entity* ents = asset->getEntities();
    for (size_t e = 0; e < asset->getEntityCount(); e++) {
        const auto ri = rcm.getInstance(ents[e]);
        if (!ri) continue;
        for (size_t p = 0, n = rcm.getPrimitiveCount(ri); p < n; p++) {
            MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, p);
            if (!mi || !seen.insert(mi).second) continue;
            if (!mi->getMaterial()->hasParameter("baseColorFactor")) continue;
            const math::float4 f = mi->getParameter<math::float4>("baseColorFactor");
            mi->setParameter("baseColorFactor", math::float4{ encodeSrgb(f.xyz), f.w });
        }
    }
}

// The kit GLBs reference their texture by EXTERNAL uri (Textures/colormap.png)
// — the shell provides those bytes under that exact name; register them so
// loadResources finds them (no filesystem here). mAssets outlives the loader,
// so the descriptors carry no release callback.
// gltfio decodes and uploads a GLB's textures afresh on every loadResources, so
// the shared atlas is paid once per kit model loaded: that is why the one atlas
// (scripts/gen-colormap.mjs) is 128 x 128 and must stay small.
void TtpRenderer::registerAssetUris(filament::gltfio::FilamentAsset* asset) {
    const char* const* uris = asset->getResourceUris();
    for (size_t u = 0; u < asset->getResourceUriCount(); u++) {
        const auto res = mAssets.find(uris[u]);
        if (res != mAssets.end()) {
            mResourceLoader->addResourceData(uris[u],
                    gltfio::ResourceLoader::BufferDescriptor(
                            res->second.data(), res->second.size(), nullptr));
        }
    }
}

// The asset a slot's body (and its ghost) is provided under: named by the
// MODEL, so a reordered grid finds the bytes it already holds (ttp_display.h).
static std::string carAssetName(const std::vector<int32_t>& models, uint32_t c, bool ghost) {
    const int32_t model = models.size() > c ? models[c] : 0;
    return "car-model" + std::to_string(model) + (ghost ? "-ghost.glb" : ".glb");
}

// Keyed by what is painted on what, never by the painted bytes, so a body the
// pool or the mesh cache still holds is found without painting it again. A
// decoded body with none parked is parsed anew (two seats may wear one paint),
// and that does need the bytes.
bool TtpRenderer::paintedCar(uint32_t c, const std::vector<uint8_t>& glb, uint64_t& key,
        std::vector<uint8_t>& bytes) const {
    const int paint = mTrack->carPaints.size() > c ? mTrack->carPaints[c] : -1;
    const int skin = mTrack->carSkins.size() > c ? mTrack->carSkins[c] : 0;
    if (paint < 0 && skin == 0) return false;
    const uint64_t wear = (uint64_t) (paint + 2) * 64 + (uint64_t) (skin + 2);   // both start at -1
    const uint64_t painted = (key ^ (wear * 0x9E3779B97F4A7C15ull)) | 1;          // 0 is "none"
    if (std::none_of(mBodyPool.begin(), mBodyPool.end(),
            [&](const auto& parked) { return parked.first == painted; })) {
        bytes = ttp::rt::paint_car_glb(glb.data(), glb.size(), paint, skin);
        if (bytes.empty()) return false;   // no kit car (a gallery's own GLB): as it came
    }
    key = painted;
    return true;
}

bool TtpRenderer::loadCarAsset(uint32_t index, const std::string& name,
        const std::vector<uint8_t>& unpainted) {
    ensureAssetLoader();
    // ALREADY PARSED? The body a previous scene left parked is this model's, is
    // already uploaded, and needs no re-dressing (mBodyPool says why). Putting
    // its entities back in the scene is the whole of the reuse — everything
    // below this point runs identically for a fresh parse and a parked one,
    // because all of it reads the asset rather than the bytes.
    const uint64_t shapeKey = glbKey(name, unpainted);   // the model's, whatever it wears
    uint64_t modelKey = shapeKey;
    std::vector<uint8_t> painted;
    const std::vector<uint8_t>& glb = paintedCar(index, unpainted, modelKey, painted) ? painted : unpainted;
    const auto* meshes = glbMeshes(modelKey, glb);   // per-model mesh decode, memoised by key
    gltfio::FilamentAsset* asset = takeAsset(modelKey);
    if (!asset) {
        // An all-flat body mesh loads on a `#flat` clone of its material, so it
        // gets a vglbflat instance of its own while the wheels keep the kit's
        // shared one; buildMergedGroup then draws it welded (ttp/flat_weld.h).
        std::vector<uint8_t> flat;
        if (mGlbFlatMaterial && meshes) {
            flat = ttp::rt::flat_material_glb(glb.data(), glb.size(), *meshes);
        }
        const std::vector<uint8_t>& bytes = flat.empty() ? glb : flat;
        asset = mAssetLoader->createAsset(bytes.data(), (uint32_t) bytes.size());
        if (!asset) return false;
        registerAssetUris(asset);
        if (!mResourceLoader->loadResources(asset)) {
            mAssetLoader->destroyAsset(asset);
            return false;
        }
        asset->releaseSourceData();
        displayKitFactors(asset);
        snapshotRestPose(asset);
    }
    mScene->addEntities(asset->getEntities(), asset->getEntityCount());
    // Cars neither cast nor catch the sun shadow (they carry a ground blob) —
    // gltfio opts renderables in by default, the JS opts them out.
    setShadows(asset->getEntities(), asset->getEntityCount(), false, false);
    mCarAssets[index] = asset;
    // The merged draw groups: remember which MODEL this slot wears (the bytes
    // are the identity — same rule as the shadow fits), and let the next frame
    // regroup the field.
    if (mCarModelKey.size() <= index) mCarModelKey.resize(index + 1, 0);
    mCarModelKey[index] = modelKey;
    mCarMergeDirty = true;

    // Wheel handles for the per-frame steer/roll cosmetics. Original local
    // translations are kept so the animation rotates each wheel IN PLACE.
    if (mCarWheels.size() <= index) mCarWheels.resize(index + 1);
    CarWheels& w = mCarWheels[index];
    auto& tcm = mEngine->getTransformManager();
    const auto grab = [&](const char* node, utils::Entity& e, float3& t) {
        e = asset->getFirstEntityByName(node);
        if (!e.isNull()) {
            const mat4f local = tcm.getTransform(tcm.getInstance(e));
            t = local[3].xyz;
        }
    };
    grab("wheel-fl", w.fl, w.flT);
    grab("wheel-fr", w.fr, w.frT);
    grab("wheel-bl", w.bl, w.blT);
    grab("wheel-br", w.br, w.brT);
    grab("axle", w.axle, w.axleT);
    // Roll/pitch axis sign, measured exactly as addCar does: the node's local
    // +X in the POSED frame (the kit models face −Z, so the pose's half-turn
    // flips it). Positive rotation about the POSED +X rolls the wheel forward
    // and noses the body down — apply the raw angle about the model-local axis
    // and both run BACKWARDS (the wheels visibly span the wrong way).
    if (!w.bl.isNull()) {
        const mat4f local = tcm.getTransform(tcm.getInstance(w.bl));
        const float3 axis = (mat4f::rotation(M_PI, float3{ 0, 1, 0 }) * local)[0].xyz;
        w.rollSign = axis.x >= 0 ? 1.0f : -1.0f;
    }
    w.pitchSign = w.rollSign; // same posed frame (the body carries no extra yaw)
    // Each wheel's own seat in the POSED body frame — the four points the
    // ground conform probes the deck under, and where the suspension travel is
    // applied. The conform used to straddle a wheel TRACK taken off the asset
    // AABB, which is the body's full width and so stands wider than the wheels
    // do; these are the wheels themselves.
    if (!w.fl.isNull() && !w.fr.isNull() && !w.bl.isNull() && !w.br.isNull()) {
        // WORLD transforms: the wheel nodes' local translations sit inside the
        // asset's own scaled hierarchy, so the local delta isn't in world units.
        // The asset root is identity at load, so world here IS asset-root space.
        const auto wp = [&](utils::Entity e) {
            return tcm.getWorldTransform(tcm.getInstance(e))[3].xyz;
        };
        const float3 fm = (wp(w.fl) + wp(w.fr)) * 0.5f, bm = (wp(w.bl) + wp(w.br)) * 0.5f;
        const float wb = length(fm - bm);   // wheelbase, world units
        if (wb > 0.2f) {
            // Into the POSED frame: the kit models face −Z and the pose applies
            // a half-turn about Y (FLIP), so x and z negate, y is untouched.
            const utils::Entity order[4] = { w.fl, w.fr, w.bl, w.br };
            for (int k = 0; k < 4; k++) {
                const float3 p = wp(order[k]);
                w.wheelOff[k] = { -p.x, p.y, -p.z };
            }
            // World units per node-local unit, so a travel computed in world
            // units can be written back into a local translation. Measured on
            // the wheelbase, the span least likely to be degenerate.
            const float localWb = length((w.flT + w.frT) * 0.5f - (w.blT + w.brT) * 0.5f);
            if (localWb > 1e-4f) w.assetScale = wb / localWb;
            w.hasWheelOff = true;
        }
    }
    // MonsterRig graft seat: the body with the WHEELS (and axle) taken off,
    // stretched to the truck's chassis width and wheel-footprint length with
    // its own height kept (a car's body is narrower than its wheels, and the
    // truck's cab is chassis-wide), centred on the footprint, its bottom on
    // the cab slot floor plus MOUNT_LIFT (−0.07, onto the suspension rods).
    // The truck's measures are constants because its cab shares the chassis's
    // vertex buffer (the split is index-only), so no runtime AABB isolates it.
    {
        constexpr float SLOT_MIN_Y = 0.4375f, MOUNT_LIFT = -0.07f;
        auto& rcm = mEngine->getRenderableManager();
        float3 lo{ 1e9f }, hi{ -1e9f };
        for (size_t k = 0; k < asset->getEntityCount(); k++) {
            const utils::Entity e = asset->getEntities()[k];
            const char* nm = asset->getName(e);
            if (nm && (std::strncmp(nm, "wheel", 5) == 0 || std::strcmp(nm, "axle") == 0)) continue;
            const auto ri = rcm.getInstance(e);
            if (!ri) continue;
            const filament::Box bx = rcm.getAxisAlignedBoundingBox(ri);
            const mat4f wm = tcm.getWorldTransform(tcm.getInstance(e));
            for (int sx = -1; sx <= 1; sx += 2)
                for (int sy = -1; sy <= 1; sy += 2)
                    for (int sz = -1; sz <= 1; sz += 2) {
                        const float3 corner = bx.center
                                + bx.halfExtent * float3{ (float) sx, (float) sy, (float) sz };
                        const float3 wp = (wm * float4{ corner, 1 }).xyz;
                        lo = min(lo, wp);
                        hi = max(hi, wp);
                    }
        }
        if (hi.y > lo.y && hi.x > lo.x && hi.z > lo.z) {
            const float3 s{ MONSTER_BODY_HALF.x / ((hi.x - lo.x) * 0.5f), 1.0f,
                            MONSTER_BODY_HALF.y / ((hi.z - lo.z) * 0.5f) };
            w.monsterBodyScale = s;
            w.monsterMount = { -(lo.x + hi.x) * 0.5f * s.x,
                               (SLOT_MIN_Y - lo.y) + MOUNT_LIFT,
                               -(lo.z + hi.z) * 0.5f * s.z };
            w.monsterRoof = w.monsterMount.y + hi.y;
            w.monsterSeat = SLOT_MIN_Y + MOUNT_LIFT;
            w.monsterBodyHalf = MONSTER_BODY_HALF;
        }
    }
    // Footprint (blob shadow + boost-disk sizing) from the asset AABB — the JS
    // measures the posed proto's Box3 the same way.
    const filament::Aabb bb = asset->getBoundingBox();
    if (bb.max.x > bb.min.x) {
        w.footW = bb.max.x - bb.min.x;
        w.footL = bb.max.z - bb.min.z;
        w.roof = bb.max.y;
        // The ground shadow's fitted shape, off THIS model while it still
        // sits at rest: the outline is a fact about the model rather than
        // about this frame, so it is keyed by the model and fitted once. A model whose bake fails is simply absent from the
        // store, stamps the default fit, and is retried on its next load.
        const uint64_t key = shapeKey;
        if (mCarShadowMaskOfSlot.size() <= index) {
            mCarShadowMaskOfSlot.resize(index + 1, 0);
        }
        mCarShadowMaskOfSlot[index] = key;
        if (key && !mCarShadowFits.count(key)) {
            bakeCarFootprint(key, unpainted, asset, bb.min, bb.max);
        }
    }
    // Tyre-contact width for the skid ribbons: min(0.24, max(0.06,
    // min(wheelBox.x, wheelBox.z))) — SceneRenderer addCar's measurement.
    if (!w.bl.isNull()) {
        auto& rcm = mEngine->getRenderableManager();
        const auto ri = rcm.getInstance(w.bl);
        if (ri) {
            const filament::Box box = rcm.getAxisAlignedBoundingBox(ri);
            const float wx = box.halfExtent.x * 2, wz = box.halfExtent.z * 2;
            if (wx > 0 && wz > 0) {
                w.skidWidth = std::min(0.24f, std::max(0.06f, std::min(wx, wz)));
            }
            // Rolling radius, off the z half-extent (the rolling direction; x
            // is the tread width); the monster rig's mMonsterWheelRadius
            // measures the same quantity.
            if (box.halfExtent.z > 0) {
                w.wheelRadius = std::max(0.04f, box.halfExtent.z);
            }
        }
    }
    return true;
}

// glTF assets own their instances — drop the entities from the scene first
// so nothing dangles between destroyAsset() and the next build. Was a lambda
// local to releaseScene() until destroyCarSlot() needed it too.
void TtpRenderer::dropAsset(gltfio::FilamentAsset*& a) {
    if (!a) return;
    mScene->removeEntities(a->getEntities(), a->getEntityCount());
    mBodyRest.erase(a);
    mAssetLoader->destroyAsset(a);
    a = nullptr;
}

// The parse pose, kept and put back — mBodyRest says why a reuse needs it.
//
// EVERY node, not the handful the frame loop currently writes: the question a
// reuse has to answer is what a fresh createAsset would have guaranteed, and
// that is the whole hierarchy. Costs one mat4 per node, once per parse.
void TtpRenderer::snapshotRestPose(gltfio::FilamentAsset* a) {
    if (!a) return;
    auto& tcm = mEngine->getTransformManager();
    RestPose rest;
    rest.nodes.reserve(a->getEntityCount());
    for (size_t i = 0; i < a->getEntityCount(); i++) {
        const auto ti = tcm.getInstance(a->getEntities()[i]);
        rest.nodes.push_back(ti ? tcm.getTransform(ti) : mat4f{});
    }
    const auto ri = tcm.getInstance(a->getRoot());
    rest.root = ri ? tcm.getTransform(ri) : mat4f{};
    mBodyRest[a] = std::move(rest);
}

void TtpRenderer::restoreRestPose(gltfio::FilamentAsset* a) {
    const auto it = a ? mBodyRest.find(a) : mBodyRest.end();
    // A miss is not a state to have an answer for: everything that reaches here
    // came out of the pool, both parse paths snapshot, and both destroys erase.
    if (it == mBodyRest.end()) return;
    auto& tcm = mEngine->getTransformManager();
    const RestPose& rest = it->second;
    for (size_t i = 0; i < a->getEntityCount() && i < rest.nodes.size(); i++) {
        const auto ti = tcm.getInstance(a->getEntities()[i]);
        if (ti) tcm.setTransform(ti, rest.nodes[i]);
    }
    const auto ri = tcm.getInstance(a->getRoot());
    if (ri) tcm.setTransform(ri, rest.root);
}

// Park a parsed body instead of destroying it — see mBodyPool.
//
// This is dropAsset minus the destroy: OUT OF THE SCENE, which is what makes a
// parked body invisible and inert, but still owned by the loader that made it
// and still holding its uploaded buffers — and minus the rest-pose erase, on
// purpose: the snapshot is what takeAsset hands the body back with. A key of 0 means "we never learned
// what model this was", which is not something to file under any model.
void TtpRenderer::parkAsset(uint64_t key, gltfio::FilamentAsset*& a) {
    if (!a) return;
    if (!key) { dropAsset(a); return; }
    if (mBodyPool.size() >= kBodyPoolMax) {
        const uint64_t oldest = mBodyPool.front().first;
        dropAsset(mBodyPool.front().second);
        mBodyPool.erase(mBodyPool.begin());
        const bool worn = oldest == key
                || std::count(mCarModelKey.begin(), mCarModelKey.end(), oldest)
                || std::any_of(mBodyPool.begin(), mBodyPool.end(),
                        [&](const auto& parked) { return parked.first == oldest; });
        if (!worn) dropMeshes(oldest);
    }
    mScene->removeEntities(a->getEntities(), a->getEntityCount());
    mBodyPool.emplace_back(key, a);
    a = nullptr;
}

// Forget a car body's decode with the last body that wears it. What is filed
// under its prims' addresses goes first.
void TtpRenderer::dropMeshes(uint64_t key) {
    const auto it = mGlbMeshCache.find(key);
    if (it == mGlbMeshCache.end()) return;
    for (const auto& node : it->second) {
        for (const auto& prim : node.prims) {
            mPrimTwins.erase(&prim);
            const auto weld = mFlatWelds.find(&prim);
            if (weld == mFlatWelds.end()) continue;
            mWeldOrder.erase(&weld->second);
            mFlatWelds.erase(weld);
        }
    }
    mGlbMeshCache.erase(it);
}

gltfio::FilamentAsset* TtpRenderer::takeAsset(uint64_t key) {
    if (!key) return nullptr;
    const auto it = std::find_if(mBodyPool.begin(), mBodyPool.end(),
            [&](const auto& parked) { return parked.first == key; });
    if (it == mBodyPool.end()) return nullptr;
    gltfio::FilamentAsset* a = it->second;
    mBodyPool.erase(it);
    // Parked is not parsed: the body still wears the last frame's pose, and
    // every caller's next move assumes it does not (mBodyRest). One funnel, so
    // that is answered here rather than at each reuse site.
    restoreRestPose(a);
    return a;
}

void TtpRenderer::drainBodyPool() {
    for (auto& [key, a] : mBodyPool) dropAsset(a);
    mBodyPool.clear();
}

// Texture decodes ride the provider's async queue even on the synchronous
// loadResources path — finished textures only ATTACH on a queue pump (the
// sync path pumps at the START of the next load, so without this the last
// assets' textures never bind and those cars render black).
void TtpRenderer::pumpTextures() {
    if (mStbProvider) {
        mStbProvider->waitForCompletion();
        mResourceLoader->asyncUpdateLoad();
    }
}

// One car slot's body: the real GLB when the shell provided its model's
// (gltfio + ubershaders, textures via stb), else a roster-coloured box
// marker. Split out of buildField so reroster() can rebuild one slot.
bool TtpRenderer::buildCarSlot(uint32_t c) {
    const auto glb = mAssets.find(carAssetName(mTrack->carModels, c, false));
    if (glb != mAssets.end() && loadCarAsset(c, glb->first, glb->second)) return true;
    Mesh& m = mCars[c];
    destroyMesh(m); // a re-dress replaces the live marker; empty on a fresh build
    const uint32_t col = (mTrack->carColors.size() > c) ? mTrack->carColors[c] : 0xff888888u;
    const float HL = 0.62f, HW = 0.36f, Y0 = 0.06f, Y1 = 0.62f;
    for (const float y : { Y0, Y1 }) {
        m.verts.push_back({ -HW, y, -HL, col });
        m.verts.push_back({  HW, y, -HL, col });
        m.verts.push_back({ -HW, y,  HL, col });
        m.verts.push_back({  HW, y,  HL, col });
    }
    m.idx = { 0,1,2, 1,3,2,  4,6,5, 5,6,7,   // bottom, top
              0,2,4, 2,6,4,  1,5,3, 3,5,7,   // sides
              2,3,6, 3,7,6,  0,4,1, 1,4,5 }; // front, back
    return buildMesh(m);
}

// The inverse of buildCarSlot + buildCarGhost,
// for one slot of a LIVE scene (reroster). Sizes are left alone — the field's
// shape is the scene's, and a re-roster never changes it.
void TtpRenderer::destroyCarSlot(uint32_t c) {
    // The merged car groups may share this asset's material instances and hold
    // its node entities as instance sources, so they go FIRST — the drop below
    // would leave them referencing destroyed objects. The other cars' original
    // renderables come back with the teardown and the next frame regroups.
    destroyMergedGroups(mMergedCars);
    mCarMergeDirty = true;
    // PARKED, like a scene release — this is the CAR PICK path, so the body
    // being dismissed is very often the one the next pick asks for back.
    if (mCarAssets.size() > c) {
        parkAsset(mCarModelKey.size() > c ? mCarModelKey[c] : 0, mCarAssets[c]);
    }
    if (mCarGhostAssets.size() > c) {
        parkAsset(mCarGhostKey.size() > c ? mCarGhostKey[c] : 0, mCarGhostAssets[c]);
    }
    if (mCarModelKey.size() > c) mCarModelKey[c] = 0;
    if (mCarGhostKey.size() > c) mCarGhostKey[c] = 0;
    if (mCarGhostIn.size() > c) mCarGhostIn[c] = 0;
    // The shadow-fit STORE is keyed by model and very likely still read by
    // another slot, so only this slot's pointer into it is cleared.
    if (mCarShadowMaskOfSlot.size() > c) mCarShadowMaskOfSlot[c] = 0;
    if (mCars.size() > c) destroyMesh(mCars[c]);
    // The morph state is the SIM car's, not the model's: a pick on a car
    // already wearing the rig must not read as a fresh monster edge and pop.
    if (mCarWheels.size() > c) {
        CarWheels& w = mCarWheels[c];
        const bool on = w.monsterOn;
        const float pop = w.popT;
        w = CarWheels{};
        w.monsterOn = on;
        w.popT = pop;
    }
    if (mMonsterViews.size() > c) mMonsterViews[c] = MonsterView{};
}

bool TtpRenderer::reroster(const std::vector<TtpRosterCar>& roster,
        const std::vector<uint32_t>& remodel,
        const std::vector<uint32_t>& redress) {
    if (!mTrack || roster.size() != mTrack->carColors.size()) return false;
    applyRoster(*mTrack, roster); // colours, in place
    for (uint32_t c : remodel) {
        if (c >= roster.size()) return false;
        destroyCarSlot(c);
        if (!buildCarSlot(c)) return false;
        pumpTextures(); // bind the body's decodes before the ghost queues its own
        buildCarGhost(c);
    }
    for (uint32_t c : redress) {
        if (c >= roster.size()) return false;
        // Same body, new livery: only what WEARS it, a GLB-less slot's marker.
        if ((mCarAssets.size() <= c || !mCarAssets[c]) && !buildCarSlot(c)) return false;
    }
    pumpTextures();
    return true;
}

// One car's ghost body (the 50%-alpha occlusion twin), loaded with its own
// decode pump — see the ordering note where buildField calls it. Also
// reroster()'s, after the slot's solid body reloads. Best-effort: a missing
// or unparseable ghost just means no monster occlusion fade for that car.
void TtpRenderer::buildCarGhost(uint32_t c) {
    if (mCarAssets.size() <= c || !mCarAssets[c]) return;
    if (mCarGhostIn.size() > c) mCarGhostIn[c] = 1; // in scene below; frame 1 re-parks it
    const auto ghost = mAssets.find(carAssetName(mTrack->carModels, c, true));
    if (ghost == mAssets.end()) return;
    // Keyed by the GHOST's own bytes, not the body's: it is a different
    // container (the 50%-alpha clone), so it is a different model to the pool.
    uint64_t ghostKey = glbKey(ghost->first, ghost->second);
    std::vector<uint8_t> painted;
    const std::vector<uint8_t>& glb = paintedCar(c, ghost->second, ghostKey, painted) ? painted : ghost->second;
    gltfio::FilamentAsset* ga = takeAsset(ghostKey);
    if (!ga) {
        ga = mAssetLoader->createAsset(
                glb.data(), (uint32_t) glb.size());
        if (!ga) return;
        registerAssetUris(ga);
        if (!mResourceLoader->loadResources(ga)) {
            mAssetLoader->destroyAsset(ga);
            return;
        }
        ga->releaseSourceData();
        displayKitFactors(ga);
        snapshotRestPose(ga);
    }
    if (mCarGhostKey.size() <= c) mCarGhostKey.resize(c + 1, 0);
    mCarGhostKey[c] = ghostKey;
    mScene->addEntities(ga->getEntities(), ga->getEntityCount());
    setShadows(ga->getEntities(), ga->getEntityCount(), false, false);
    auto& tcmG = mEngine->getTransformManager();
    tcmG.setTransform(tcmG.getInstance(ga->getRoot()),
            mat4f::translation(float3{ 0, -1000, 0 }));
    // Ghosts are only ever grafted onto a truck. Keep the stripped wheels
    // off every layer even when the whole asset rejoins the scene. The
    // collapse still applies to any children hanging from these nodes.
    auto& rcm = mEngine->getRenderableManager();
    for (const char* wn : { "wheel-fl", "wheel-fr", "wheel-bl", "wheel-br", "axle" }) {
        const utils::Entity we = ga->getFirstEntityByName(wn);
        if (we.isNull()) continue;
        if (const auto ri = rcm.getInstance(we)) rcm.setLayerMask(ri, 0xff, 0);
        const auto wi = tcmG.getInstance(we);
        mat4f local = mat4f::scaling(float3{ 1e-4f });
        local[3] = tcmG.getTransform(wi)[3];
        tcmG.setTransform(wi, local);
    }
    mCarGhostAssets[c] = ga;
    pumpTextures();
}

// Regroup the whole field into merged draws: per CAR, per distinct MESH (the
// per-side wheel pairs share one, so a car's four wheels land in two
// 2-instance groups; a body or axle node alone keeps its gltfio draw unless
// it is a flat body on vglbflat, drawn welded as a child of its gltfio node).
// The pairs mirror their gltfio nodes in an instance buffer each frame
// (updateMergedTransforms). Per car rather than per model because a group's
// box is the union of its instances: a group spanning two cars spread round
// the lap meets nearly every cell's frustum, while a car's own group culls
// with the car. Runs lazily off mCarMergeDirty — addCar fires per slot, and
// grouping mid-roster would rebuild eight times for one launch.
//
// The GHOST twins stay out: they are four assets on a different material
// (vglbfade), parked at -1000 except while a monster is occluding someone.
void TtpRenderer::rebuildCarMerge() {
    destroyMergedGroups(mMergedCars);
    if (!mScene || !mEngine) return;
    auto& rcm = mEngine->getRenderableManager();
    int carNodes = 0;
    for (uint32_t c = 0; c < mCarAssets.size(); c++) {
        if (!mCarAssets[c] || c >= mCarModelKey.size() || !mCarModelKey[c]) continue;
        const auto it = mGlbMeshCache.find(mCarModelKey[c]);
        if (it == mGlbMeshCache.end() || it->second.empty()) continue;
        // Node names by mesh, so shared-mesh nodes join one group.
        std::unordered_map<int, std::vector<const ttp::rt::GlbMeshNode*>> byMesh;
        for (const auto& n : it->second) {
            if (!n.name.empty()) byMesh[n.mesh].push_back(&n);
        }
        for (const auto& [mesh, nodes] : byMesh) {
            std::vector<utils::Entity> sources;
            for (const auto* n : nodes) {
                const utils::Entity e = mCarAssets[c]->getFirstEntityByName(n->name.c_str());
                if (!e.isNull() && rcm.getInstance(e)) sources.push_back(e);
            }
            carNodes += (int) sources.size();
            const size_t before = mMergedCars.size();
            buildMergedGroup(mMergedCars, sources, nodes[0]->prims,
                    /*dynamic=*/true, kFeatCars);
            // A WHEEL group draws on copies of its materials, which the body
            // shares on the asset, so a drift's glow lands on this car's wheels
            // alone (renderDriftTyres). Same draws: only the instances differ.
            bool wheels = true;
            for (const auto* n : nodes) wheels = wheels && n->name.rfind("wheel", 0) == 0;
            for (size_t k = before; wheels && k < mMergedCars.size(); k++) {
                MergedGroup& g = mMergedCars[k];
                const auto ri = rcm.getInstance(g.ent);
                if (!ri) continue;
                for (size_t p = 0; p < rcm.getPrimitiveCount(ri); p++) {
                    MaterialInstance* src = rcm.getMaterialInstanceAt(ri, p);
                    if (!src || !src->getMaterial()->hasParameter("glow")) continue;
                    MaterialInstance* own = MaterialInstance::duplicate(src, "hot-tyre");
                    rcm.setMaterialInstanceAt(ri, p, own);
                    g.ownMis.push_back(own);
                }
                g.car = (int) c;
                // Only omit nodes that renderCars actually collapses. A
                // decorative wheel on the body can keep its own draw.
                const CarWheels& w = mCarWheels[c];
                g.graftWheels = std::all_of(g.sources.begin(), g.sources.end(),
                        [&](utils::Entity e) {
                            return e == w.fl || e == w.fr || e == w.bl || e == w.br;
                        });
            }
            // A BODY group lights its brake lamps on the asset's own vglbflat
            // instance, which no other car shares (loadCarAsset), told here
            // where the lamp cell is. What the lamps show is left alone: this
            // frame's renderBrakeLamps already wrote it on these instances.
            for (size_t k = before; !wheels && k < mMergedCars.size(); k++) {
                MergedGroup& g = mMergedCars[k];
                const auto ri = rcm.getInstance(g.ent);
                if (!ri) continue;
                for (size_t p = 0; p < rcm.getPrimitiveCount(ri); p++) {
                    MaterialInstance* mi = rcm.getMaterialInstanceAt(ri, p);
                    if (!mi || !mi->getMaterial()->hasParameter("brakeLamp")) continue;
                    const float* cell = ttp::kitcolors::kLampCell;
                    mi->setParameter("lampCell", math::float4{ cell[0], cell[1], cell[2], cell[3] });
                    g.lampMis.push_back(mi);
                }
                if (!g.lampMis.empty()) g.car = (int) c;
            }
        }
    }
    int merged = 0;
    size_t verts = 0, submitted = 0;   // the groups' vertices, once and per instance
    for (const MergedGroup& g : mMergedCars) {
        merged += (int) g.sources.size();
        size_t nv = 0;
        for (const MergedPrim& p : g.prims) nv += p.pos.size();
        verts += nv;
        submitted += nv * g.sources.size();
    }
    utils::slog.i << "ttp carmerge: per-car " << (int) mMergedCars.size() << " groups over "
            << merged << " nodes, " << (carNodes - merged) << " nodes on their own draw, "
            << verts << " vertices (" << submitted << " over the instances)"
            << utils::io::endl;
}
