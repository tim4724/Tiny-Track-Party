import XCTest

/// Films the cup chain on a real Apple TV, which has no screen recorder a script
/// can start: screenshots as fast as they come, each named by the milliseconds
/// since the launch. `chain` plays a race to its flag, the board, the next
/// circuit's build under it, the advance and the next countdown.
///
/// A picture is of the order of things and never of their cost: taking one
/// disturbs the frames around it.
///
///     shells/tvos/scripts/test.sh device -R TransitionShotTests
final class TransitionShotTests: XCTestCase {

    func testChain() {
        let app = XCUIApplication()
        app.launchArguments = ["-ttpScenario", "chain", "-ttpPlayers", "4", "-ttpTrack", "tidepool",
                               "-ttpSeed", "1", "-tinytrack_sound_muted_v1", "YES"]
        app.launch()
        defer { app.terminate() }

        let start = Date()
        while Date().timeIntervalSince(start) < 50 {
            autoreleasepool {
                let ms = Int(Date().timeIntervalSince(start) * 1000)
                // Lossy: a lossless 4K picture takes long enough to miss the next moment.
                let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot(), quality: .medium)
                shot.name = String(format: "ttp-chain-%05d", ms)
                shot.lifetime = .keepAlways
                add(shot)
            }
        }
    }
}
