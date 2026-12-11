package games.paperballoon.tinytrack

import org.json.JSONArray
import org.json.JSONObject

/**
 * The lobby's attract race: a field of CPU cars driving the picked track behind
 * the join ticket, so the board is never a still photograph of an empty circuit.
 *
 * It is a SHELL concern and stayed one deliberately. `race_flow.cc`'s header
 * names LobbyDemo among the things that did not cross, alongside the shuffle bag
 * and the host's mode pick: what it needs is a session and a track, both the
 * shell's to own, stepped on the display's frame ([step]), and the field
 * composition it does need is already an ABI (`ttp_race_demo_live_json`, off the
 * live room handle).
 *
 * It is SILENT for free. The audio layer only ever hears the BOUND session
 * (`abi_check` asserts it), and this one is never bound — so nothing here has to
 * remember to mute anything, and nothing can forget to.
 */
class LobbyDemo {

    private var handle = 0

    /**
     * What the running demo was built from, for the in-place swap check: the
     * re-dress path only qualifies while the TRACK and the car-id SET both stand
     * (a field changing size or a track switch is a full build by the renderer's
     * own contract; a join or leave on a full grid keeps the ids, which are slots).
     */
    private var field: List<JSONObject> = emptyList()
    private var track = ""

    /**
     * The cheap signature of what is currently on screen. `ttp_race_demo_sig`
     * exists so a roster change that does not change the PICTURE (a rename, a
     * ready toggle) does not tear the race down and rebuild it, which would read
     * as a stutter every time someone pressed a button on their phone.
     */
    private var signature: String? = null

    /** Where the field comes from and what track to drive. */
    var room: () -> Int = { 0 }
    var trackId: () -> String = { "" }

    /** Handed the session so the coordinator can put the scene on it. Never binds audio. */
    var onSession: ((Int) -> Unit)? = null

    /**
     * Handed the attract field so the coordinator can put those cars in the SCENE
     * ROSTER, before the session is bound.
     *
     * **A BOUND SESSION IS NOT A DRAWN CAR**, and that is the whole reason this
     * callback exists rather than the demo just binding and being done. The
     * renderer's field is `ttp_display_build`'s roster: `buildFrame` walks the
     * ROSTER and looks each slot's car up in the bound session, so a car the
     * session has and the roster does not is simulated, stepped, and drawn by
     * nothing. No error, no warning, no missing-asset log — an empty circuit.
     *
     * The tvOS shell bound the demo session and left the roster at whatever the
     * last race had put there, which in a fresh lobby is EMPTY. So the attract
     * race ran perfectly, invisibly, for the whole of every lobby.
     */
    var onField: ((JSONArray) -> Unit)? = null

    /**
     * Same track, same set of cars, only the PICKS or DRIVERS changed (a car or
     * livery pick, or a phone joining or leaving, which turns a CPU's slot into
     * theirs or back): hand the new field over for an in-place re-dress
     * (`ttp_display_reroster`) so the demo race keeps driving and the preview
     * camera keeps its orbit phase. The session is deliberately NOT restarted:
     * the sim car keeps its slot's handling stats until the next restart, exactly
     * as on the web (re-seating would pop the field back to the grid).
     */
    var onRedress: ((JSONArray) -> Unit)? = null

    /**
     * Whether a [refresh] right now would stand a new attract race up on `track` —
     * and therefore rebuild the scene with its field in the roster.
     *
     * It exists so `setTrack` does not build the same scene first, with an EMPTY
     * roster, only for this to build it again a moment later. The second build
     * is only a field rebuild now (the engine keeps the static scene), but it is
     * still a second staging pass on the main thread, and the preview would show
     * the bare track before the demo's cars arrive.
     */
    fun willRebuild(forTrack: String): Boolean {
        if (forTrack.isEmpty()) return false
        val live = TtpJson.obj(Ttp.ttp_race_demo_live_json(
            room(), TtpJson.arg(forTrack), TtpJson.arg("null")))
        return live.optString("sig") != signature || handle == 0
    }

    /** Whether a [refresh] now would move a running demo onto another track — a
     *  whole scene build, where any other refresh is a cheap re-dress. */
    val trackMoving: Boolean get() = handle != 0 && trackId() != track

    /** Whether an attract race is on screen. */
    val active: Boolean get() = handle != 0

    /**
     * The leader's display lap, for the lobby's once-a-second preview poll.
     * Handle 0 (the gap between stop and the next start) reads as 0, so a poll
     * in that gap does not advance the card again.
     */
    fun leaderLap(): Double {
        if (handle == 0) return 0.0
        val cars = TtpJson.obj(Ttp.ttp_snapshot_json(handle)).optJSONArray("cars") ?: return 0.0
        var lap = 0.0
        for (i in 0 until cars.length()) {
            val n = cars.optJSONObject(i)?.optDouble("lap", 0.0) ?: continue
            if (n > lap) lap = n
        }
        return lap
    }

    /** [force] restarts the sim even when the picture would not change, so a card
     *  that steps onto the circuit already showing still resets the lap. */
    fun refresh(force: Boolean = false) {
        val t = trackId()
        if (t.isEmpty()) { stop(); return }

        // The grid and its signature in ONE crossing, off the live room. The last
        // argument is a bot CAP as a JSON scalar, not a seed: the attract grid is a
        // deterministic fill (persona by final grid index), so there is nothing
        // random to seed. "null" means fill to the field size.
        val live = TtpJson.obj(Ttp.ttp_race_demo_live_json(
            room(), TtpJson.arg(t), TtpJson.arg("null")))
        val sig = live.optString("sig")
        // Same picture as the one already running: leave it alone.
        if (!force && sig == signature && handle != 0) return

        val rawField = live.optJSONArray("field") ?: JSONArray()
        val fresh = (0 until rawField.length()).mapNotNull { rawField.optJSONObject(it) }

        // Same track + same field size (the ids are grid slots) → swap the picks
        // and drivers in place; anything else is a full teardown and rebuild.
        if (!force && handle != 0 && t == track && fresh.size == field.size) {
            field = fresh
            signature = sig
            onRedress?.invoke(rawField)
            return
        }

        stop()
        signature = sig
        field = fresh
        track = t
        // The CPU skill a real race on this track uses, for every demo car.
        start(rawField, t, live.optDouble("skill", 1.0))
    }

    fun stop() {
        signature = null
        field = emptyList()
        track = ""
        if (handle == 0) return
        Ttp.ttp_dispose(handle)
        handle = 0
        onSession?.invoke(0)
    }

    private fun start(rawField: JSONArray, track: String, skill: Double) {
        // The ROSTER first, then the cars, then the bind. See [onField]: a slot the
        // roster does not name is a car nothing draws.
        onField?.invoke(rawField)

        // Laps are irrelevant to an attract race that nobody finishes; a seed of 0
        // keeps it reproducible, which makes a lobby screenshot the same picture
        // twice. `begin_field` is the one construction road (the demo grid is all
        // bots, so every entry carries a spec). The persona rides NESTED on the
        // demo field entry — reading caution/laneBias off the top level finds
        // nothing and every bot drives the default persona on the same wander seed.
        // 0x5eed is the web twin's DEMO_SEED: lobby determinism, distinct weave per
        // grid slot.
        val rows = JSONArray()
        val bots = JSONArray()
        for (i in 0 until rawField.length()) {
            val b = rawField.optJSONObject(i) ?: continue
            rows.put(JSONObject()
                .put("peerIndex", b.opt("id") ?: JSONObject.NULL)
                .put("stats", b.opt("stats") ?: JSONObject.NULL))
            val persona = b.optJSONObject("persona") ?: JSONObject()
            bots.put(JSONObject()
                .put("peerIndex", b.opt("id") ?: JSONObject.NULL)
                .put("caution", if (persona.has("caution")) persona.opt("caution") else 1)
                .put("laneBias", if (persona.has("laneBias")) persona.opt("laneBias") else 0)
                .put("skill", skill)
                .put("seed", 0x5eed + i * 2 + 1))
        }

        handle = Ttp.ttp_session_begin_field(
            TtpJson.arg(track), 0, 3, null,
            TtpJson.arg(rows.toString()), TtpJson.arg(bots.toString()))
        if (handle == 0) return

        // BARE start (< 0): racing from frame 0, no countdown. A countdown of ZERO
        // is not the same thing: it still runs the countdown state machine, whose
        // GO rides the event drain, and this demo deliberately acts on no events
        // (it is scenery) — so the grid sat parked at the gantry forever, a track
        // preview with no ongoing race.
        Ttp.ttp_session_start(handle, -1)
        onSession?.invoke(handle)
    }

    /**
     * One frame of the demo race, on the DISPLAY's frame (GameCoordinator.frame)
     * and its clamped dt. Never a clock of its own: the lobby's coverage films
     * the cars up close with a camera that moves every frame, and a sim ticking
     * on a separate 30 Hz timer moved the cars on every other frame at uneven
     * times, so they lurched back and forth against the scenery.
     */
    fun step(dt: Double) {
        if (handle == 0) return
        Ttp.ttp_update(handle, dt * 1000)
        // Nothing here acts on the race's events (its fireballs are the frame
        // builder's, read off the sim), but they queue until drained, and an
        // endless race fires them for as long as the lobby is up.
        Ttp.ttp_events_json(handle)
    }
}
