import Darwin
import Foundation

/// The cold launch as a timeline: each milestone printed once, in ms since the
/// KERNEL started the process, so dyld and everything before `main` count too.
///
/// A TV has no launch instrument a harness can read, and the boot's stages
/// (engine, staging, audio, the preview build, the relay, the first settled
/// paint) overlap in ways only a timeline shows. Read it with
/// `simctl launch --console-pty` or `devicectl device process launch --console`.
@MainActor
enum BootClock {
    private static var seen: Set<String> = []

    /// Prints `[ttp] boot <what> +<ms>` the first time `what` is reached.
    static func mark(_ what: String) {
        guard seen.insert(what).inserted else { return }
        let ms = (Date().timeIntervalSince1970 - processStart) * 1000
        print(String(format: "[ttp] boot %@ +%.0f ms", what, ms))
    }

    private static let processStart: Double = {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return Date().timeIntervalSince1970 }
        let t = info.kp_proc.p_starttime
        return Double(t.tv_sec) + Double(t.tv_usec) / 1_000_000
    }()
}
