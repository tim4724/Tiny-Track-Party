import XCTest

final class SceneTransitionTests: XCTestCase {
    func testReclaimedCarStillReportsItsLap() {
        let app = XCUIApplication()
        app.launchArguments = ["-ttpScenario", "racing", "-ttpPlayers", "1",
                               "-ttpTrack", "tidepool", "-ttpTestRejoin", "YES",
                               "-tinytrack_sound_muted_v1", "YES"]
        app.launch()
        defer { app.terminate() }

        // The name comes from Swift, but the lap requires a live native slot
        // for the new ID. With one camera neither can belong to another car.
        XCTAssertTrue(app.staticTexts["Rejoined"].waitForExistence(timeout: 30))
        let lap = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH[c] 'Lap '")).firstMatch
        XCTAssertTrue(lap.waitForExistence(timeout: 5))
    }
}
