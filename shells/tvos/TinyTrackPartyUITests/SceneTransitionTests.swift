import XCTest

final class SceneTransitionTests: XCTestCase {
    func testIntermissionCanAdvanceWithoutAPreviousScene() {
        let app = XCUIApplication()
        app.launchArguments = ["-ttpScenario", "chain", "-ttpPlayers", "3",
                               "-ttpTrack", "tidepool", "-ttpSeed", "1",
                               "-ttpTestMissingScene", "YES", "-tinytrack_sound_muted_v1", "YES"]
        app.launch()
        defer { app.terminate() }

        let next = app.buttons["Next race"]
        XCTAssertTrue(next.waitForExistence(timeout: 60))
        guard next.waitForNonExistence(timeout: 25) else {
            return XCTFail("The intermission timer left the cup on its results board")
        }
        XCTAssertTrue(app.staticTexts["Cove"].waitForExistence(timeout: 20))
    }

    func testAdvancingTwiceDuringPreparationStartsOnlyTheNextRace() {
        let app = XCUIApplication()
        app.launchArguments = ["-ttpScenario", "chain", "-ttpPlayers", "3",
                               "-ttpTrack", "tidepool", "-ttpSeed", "1",
                               "-ttpTestAdvance", "YES", "-tinytrack_sound_muted_v1", "YES"]
        app.launch()
        defer { app.terminate() }

        // The harness advances while staging the next track, then asks again
        // during the launch. The three-player panel names the circuit in play.
        let next = app.buttons["Next race"]
        XCTAssertTrue(next.waitForExistence(timeout: 60))
        XCTAssertTrue(next.waitForNonExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["Cove"].waitForExistence(timeout: 20))

        // A live focus target must replace the button as the board goes away.
        XCUIRemote.shared.press(.menu)
        XCTAssertTrue(app.buttons["Continue"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Beach Cup · Cove"].exists)
        XCUIRemote.shared.press(.playPause)
        XCTAssertTrue(app.buttons["Continue"].waitForNonExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground)
    }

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
