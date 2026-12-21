package games.paperballoon.tinytrack.baselineprofile

import android.content.Intent
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What a player's box runs, so ART compiles it ahead of the first frame instead
 * of interpreting it on the thread the renderer shares.
 *
 * The race and the screens around it go through the screenshot harness's intent-extra
 * scenarios (Scenarios.kt): they reach them with no phone and no relay, along
 * the walk live play takes. The boot and the lobby are what a scenario cannot
 * stand in for — it skips the cover and the relay — so those two launch plainly,
 * which opens the relay once per iteration and, from the second on, rejoins the
 * room the killed process saved. Only the cold start feeds the STARTUP profile
 * (R8's DEX layout puts those classes first).
 *
 * Readiness is the app's own log lines, as for the shots harness: a sleep
 * standing in for "the scene is up" profiles whatever happened to be running.
 */
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {

    @get:Rule
    val rule = BaselineProfileRule()

    /** Boot until the cover lifts on the lobby, and not a frame past it. */
    @Test
    fun startup() = rule.collect(PACKAGE, maxIterations = 3, includeInStartupProfile = true) {
        launch(Intent(), waitFor = "cover boot -> ", tag = "ttp")
    }

    /** The lobby once it is up: the attract demo racing behind the paper. */
    @Test
    fun lobby() = rule.collect(PACKAGE, maxIterations = 3) {
        launch(Intent(), waitFor = "cover boot -> ", tag = "ttp")
        Thread.sleep(LOBBY_MS)
    }

    /** A live four-cell race: the frame callback, the HUD poll, item pickups, audio. */
    @Test
    fun race() = rule.collect(PACKAGE, maxIterations = 3) {
        launch(scenario("bench").putExtra("ttpPlayers", 4), waitFor = "ready bench", tag = "TtpShot")
        Thread.sleep(RACE_MS)
    }

    /** What a party sees around the race: the lobby with seats and a picked cup, the
     *  pause, the boards, and `chain`, a cup's race into its board into the next countdown. */
    @Test
    fun screens() = rule.collect(PACKAGE, maxIterations = 3) {
        for (id in listOf("lobby-cup", "paused", "results", "intermission", "podium", "chain")) {
            launch(scenario(id), waitFor = "ready $id", tag = "TtpShot")
            Thread.sleep(SCREEN_MS)
        }
    }

    private fun scenario(id: String) = Intent()
        .putExtra("ttpScenario", id)
        .putExtra("ttpTrack", "tidepool")

    /**
     * A cold launch. The activity is singleTask, so a live process would take the
     * intent through onNewIntent and never re-run onCreate — kill it first.
     */
    private fun MacrobenchmarkScope.launch(intent: Intent, waitFor: String, tag: String) {
        killProcess()
        device.executeShellCommand("logcat -c")
        startActivityAndWait(intent.setClassName(PACKAGE, "$PACKAGE.MainActivity"))
        val deadline = System.currentTimeMillis() + READY_TIMEOUT_MS
        while (System.currentTimeMillis() < deadline) {
            val log = device.executeShellCommand("logcat -d -s $tag:I")
            if (log.contains(waitFor)) return
            // A scenario that cannot stage its scene says so: profiling on would
            // record whatever screen was left up instead.
            if (tag == "TtpShot" && (log.contains("failed ") || log.contains("unsupported "))) {
                throw AssertionError("scenario did not stage: ${log.lines().last { it.isNotBlank() }}")
            }
            Thread.sleep(250)
        }
        throw AssertionError("no '$waitFor' under $tag within $READY_TIMEOUT_MS ms")
    }

    private companion object {
        const val PACKAGE = "games.paperballoon.tinytrack"
        const val READY_TIMEOUT_MS = 60_000L
        const val LOBBY_MS = 8_000L
        const val RACE_MS = 45_000L
        const val SCREEN_MS = 4_000L
    }
}
