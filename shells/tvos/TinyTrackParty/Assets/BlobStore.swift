import Foundation

/// Bytes kept between runs, in a directory, under names the ENGINE chooses.
///
/// The store lists entries, applies the engine's read and eviction plan, and
/// writes new blobs. Cache policy lives in `libttp-runtime/ttp/blobstore.h`.
///
/// **`generation` is this shell's one real contribution.** The engine folds it
/// into the NAME, so a new binary cannot name the old one's file at all — which
/// is what makes a stale blob unreachable rather than merely rejected. Android
/// uses the APK's install time; the web uses its BUILD_STAMP hash; here it is
/// the bundle's build number plus the executable's own mtime, because a
/// developer rebuild keeps one version string across many edits and the mtime
/// moves whether the version did or not.
///
/// NOTHING HERE IS LOAD-BEARING. A miss, a short read, a corrupt blob, a full
/// disk and a failed delete all mean the same thing: compute it again.
/// The actor serializes file operations away from the display link. A plan
/// cannot list a temporary file while the previous scene is writing it.
actor BlobStore {

    private let dir: URL?
    let generation: String

    init() {
        // What identifies this binary.
        let info = Bundle.main.infoDictionary
        let version = (info?["CFBundleVersion"] as? String) ?? "0"
        let exe = Bundle.main.executableURL
        let mtime = (try? exe?.resourceValues(forKeys: [.contentModificationDateKey]))?
            .contentModificationDate?.timeIntervalSince1970 ?? 0
        generation = "\(version)-\(Int(mtime))"
        // CACHES, not Application Support: this is derived data the app can
        // rebuild at any time, and the system is entitled to reclaim it under
        // pressure — which is exactly the contract a cache wants. On tvOS that
        // matters more than on a phone, where storage is scarce by design.
        // `bake` is the directory the one store has always had, so the caches
        // already on boxes stay reachable rather than orphaned.
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        guard let base = caches?.appendingPathComponent("ttp-blobs/bake", isDirectory: true) else {
            dir = nil
            return
        }
        do {
            try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
            dir = base
        } catch {
            print("[ttp] no blob directory; nothing will be cached: \(error)")
            dir = nil
        }
    }

    /// Everything held, as the walk's `entries` argument.
    ///
    /// `usedMs` is this shell's clock and is never compared against anything but
    /// its siblings — an epoch, an uptime and a file mtime all sort the same way.
    func entriesJSON() -> String {
        guard let dir else { return "[]" }
        let names = (try? FileManager.default.contentsOfDirectory(
            at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        var entries: [[String: Any]] = []
        for url in names {
            let stamp = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?
                .contentModificationDate?.timeIntervalSince1970 ?? 0
            entries.append(["name": url.lastPathComponent, "usedMs": stamp * 1000])
        }
        return TTP.json(entries)
    }

    /// Apply the engine's drops and touch a hit so eviction sees it used.
    func apply(dropping names: [String], reading name: String) -> Data? {
        guard let dir else { return nil }
        for dropped in names {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(dropped))
        }
        guard !name.isEmpty else { return nil }
        let url = dir.appendingPathComponent(name)
        guard let data = try? Data(contentsOf: url) else { return nil }
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
        return data
    }

    /// Store bytes under `name`, through a temporary — a half-written blob that
    /// a crash leaves behind must not be read back as a whole one. The engine
    /// would refuse it on its length checks, but only after paying to find out.
    func write(_ name: String, _ bytes: Data) {
        guard let dir else { return }
        do {
            try bytes.write(to: dir.appendingPathComponent(name), options: .atomic)
            print("[ttp] stored \(name) (\(bytes.count / 1024) KiB)")
        } catch {
            print("[ttp] could not store blob \(name): \(error)")
        }
    }
}
