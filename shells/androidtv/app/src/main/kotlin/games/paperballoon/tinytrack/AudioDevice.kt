package games.paperballoon.tinytrack

import android.content.res.AssetFileDescriptor
import android.content.res.AssetManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import java.nio.ByteOrder

/**
 * The DEVICE half of the audio, and only that half.
 *
 * **Nothing here decides which cue, what gain or which song.** All of that is
 * `libttp-runtime/ttp/audio.cc`, replayed by a frozen corpus on every leg, and it
 * reaches this file as an ordered command stream: `ttp_audio_frame(now)` runs the
 * decisions and `ttp_audio_drain()` hands back the block. What is left is a
 * sample player.
 *
 * The cue table is **derived from the engine**, not mirrored: `ttp_audio_cue_id`
 * names the file behind each code, exactly as `ttp_item_id` names an item. A
 * shell that listed the 28 names would have a table nothing watches.
 *
 * ## The two halves
 *
 * [AudioMixer] carries every cue — the one-shots, the four sustained beds and the
 * engine loop — summed into one always-open stream through the web's own master
 * gain and limiter. [CueBank] decodes the bake it plays. This file is what is
 * left: the drain, the music bed, and turning a command into a mixer call.
 *
 * It used to be a `SoundPool`, which could only play the one-shots — see
 * [AudioMixer] for why everything moved into the mix.
 */
class AudioDevice(
    private val assets: AssetManager,
    /**
     * The origin, and the music's FALLBACK source rather than its usual one:
     * the catalogue ships in the APK now. See [openBundledSong].
     */
    private val baseUrl: String,
) {
    private companion object {
        const val TAG = "AudioDevice"

        // ttp_audio.h. The kinds this device acts on; the rest are consumed.
        const val AUD_CUE = 1
        const val AUD_COUNTDOWN = 2
        const val AUD_VOICE = 3
        const val AUD_VOICE_STOP = 4
        const val AUD_STOP_ALL = 5
        const val AUD_STOP_CAR = 6
        const val AUD_MUSIC = 7

        const val MUSIC_START = 1
        const val MUSIC_STOP = 2
        const val MUSIC_PAUSE = 3
        const val MUSIC_RESUME = 4

        const val F_GO = 1
        const val F_MOD = 2


        const val BLOCK_VERSION = 1
        const val HEADER_BYTES = 16
        const val CMD_BYTES = 56

        /** Frame callback to panel: 32 to 53 ms on the two reference boxes. */
        const val PICTURE_MS = 45.0

        /** The next lobby song fades in this long before the last one's mostly silent end; `lobbyMusic.js` has the same 5 s. */
        const val LOBBY_TAIL_MS = 5000L
    }

    /**
     * True once the palette is decoded and the mix stream is open.
     * `ttp_race_events_live_json` takes it, and the GO beat gates the music pick on
     * it — a device that cannot play yet picks no song rather than burning one from
     * the no-repeat shuffle unheard.
     */
    val ready: Boolean get() = bank.ready && mixer.ready

    /**
     * The display's mute, which is ONE state whatever flipped it — the host
     * phone's Sound row here, plus the corner button on the web.
     *
     * TWO SILENCERS, where the web needs one because its music is in the mix: the
     * mixer's master gain covers every cue, voice and bed it renders, and the
     * music, race and lobby, is [MediaPlayer]s that never pass through it.
     */
    var muted: Boolean = false
        set(on) {
            field = on
            mixer.muted = on
            musicHandler.post {
                musicMuted = on
                applyMusicVolume()
                if (fade == null) volume(lobbyPlayer, playing?.level ?: 0f)
                if (on) { volume(lobbyPlayer, 0f); volume(outgoing, 0f) }
            }
        }

    private val bank = CueBank(assets)
    private val mixer = AudioMixer(bank)


    /**
     * THE MUSIC BED LIVES ON ITS OWN THREAD, and every field from here to
     * [musicUrl] is touched only there. Standing a [MediaPlayer] up is a run of
     * synchronous binder calls (the player itself, its audio attributes, the
     * file descriptor), and the song starts at GO — inside the frame callback, on
     * the one frame where the field starts to move. The player's own callbacks
     * arrive on the looper that created it, so they land here as well.
     */
    private val musicThread = HandlerThread("ttp-music").apply { start() }
    private val musicHandler = Handler(musicThread.looper)
    private var music: MediaPlayer? = null
    /** The same song, prepared and chained behind [music]: the loop ([queueLoop]). */
    private var musicNext: MediaPlayer? = null
    /**
     * Whether [music] has reached Prepared. `pause()` and `start()` are documented
     * INVALID before it and throw IllegalStateException, which on the music thread
     * is an uncaught crash. A pause in the first seconds of a race (or the auto-pause that freezes
     * the field at GO) is exactly when the stream is still preparing.
     */
    private var musicPrepared = false
    /** A pause that arrived before Prepared, applied when it lands. */
    private var musicWantsPause = false
    private var musicGain = 1f
    private var musicMuted = false
    /** The song's own level, before the mute and the master gain. */
    private var musicBed = 1f
    /** [suspend] paused the bed itself, so [resume] plays it again. Any music command clears it. */
    private var musicHeld = false
    /** What [music] is streaming, so a repeat rewinds instead of re-fetching. */
    private var musicUrl: String? = null

    /**
     * The music bed's level, which is the song's own times the master gain and
     * zero while muted. The bed does NOT pass through [AudioMixer] on this
     * platform (a [MediaPlayer] renders straight to the device), so its mute and
     * its gain are applied here rather than in the mix — same split as the tvOS
     * twin's `applyMusicVolume`.
     */
    private fun applyMusicVolume() {
        musicGain = if (musicMuted) 0f else musicBed * AudioMixer.MASTER
        try {
            music?.setVolume(musicGain, musicGain)
            musicNext?.setVolume(musicGain, musicGain)
        } catch (_: IllegalStateException) {
            // A player torn down or not yet prepared; the next start applies it.
        }
    }

    // Read the engine tables on the frame thread. All players and fade steps
    // below are owned by musicHandler, including the preparation callbacks.
    private data class LobbySong(val id: String, val cup: String, val file: String, val level: Float)
    private val lobbySongs by lazy {
        val rows = TtpJson.obj(Ttp.ttp_ui_catalogue_json()).getJSONArray("catalog")
        (0 until rows.length()).map { i ->
            val row = rows.getJSONObject(i)
            val song = TtpJson.obj(Ttp.ttp_audio_song_json(i))
            LobbySong(row.getString("id"), row.getString("cup"), song.getString("file"),
                (song.getDouble("gain") * 0.51 / kotlin.math.sqrt(10.0)).toFloat() * AudioMixer.MASTER)
        }
    }
    private var target: LobbySong? = null
    private val failedSongs = mutableSetOf<String>()
    private var currentGain = 0f
    private var outgoingGain = 0f
    private var playing: LobbySong? = null
    private var lobbyBag = mutableListOf<LobbySong>()
    private var lobbyPlayer: MediaPlayer? = null
    private var loading: MediaPlayer? = null
    private var outgoing: MediaPlayer? = null
    private var settleAt = 0L
    private val switchSong = Runnable { advanceLobby() }
    /** [lobbyPlayer] has come to its tail, so the next song may take over. */
    private var ending = false
    private val endSong = object : Runnable {
        override fun run() {
            val player = lobbyPlayer ?: return
            // A song that stalled on the way still has music left.
            val left = player.duration - player.currentPosition - LOBBY_TAIL_MS
            if (left > 100) {
                musicHandler.postDelayed(this, left)
                return
            }
            ending = true
            failedSongs.clear()
            scheduleSong()
        }
    }
    private var fade: Runnable? = null

    fun lobby(track: String?, fadeOut: Boolean = false) {
        val next = track?.let { id -> lobbySongs.firstOrNull { it.id == id } }
        musicHandler.post {
            if (next == null) {
                stopLobby(fadeOut)
            } else if (target != next || failedSongs.isNotEmpty()) {
                failedSongs.clear()
                if (target?.cup != next.cup) settleAt = android.os.SystemClock.uptimeMillis() + 1000
                target = next
                lobbyBag.clear()
                loading?.release()
                loading = null
                scheduleSong()
            }
        }
    }

    private fun scheduleSong() {
        musicHandler.removeCallbacks(switchSong)
        if (target != null && fade == null && loading == null &&
            (lobbyPlayer == null || ending || playing?.cup != target?.cup)) {
            musicHandler.postAtTime(switchSong, settleAt)
        }
    }

    private fun advanceLobby() {
        val pick = target ?: return
        if (lobbyBag.isEmpty()) {
            lobbyBag = lobbySongs.filter { it.cup == pick.cup && it.id != pick.id && it.id !in failedSongs }.shuffled().toMutableList()
            if (lobbyBag.size > 1 && lobbyBag.last().id == playing?.id) lobbyBag.add(0, lobbyBag.removeAt(lobbyBag.lastIndex))
        }
        val song = lobbyBag.removeLastOrNull() ?: return
        fun skipFailedSong() {
            failedSongs.add(song.id)
            scheduleSong()
        }
        val player = openSong(song.file) ?: return skipFailedSong()
        loading = player
        player.setOnErrorListener { failed, _, _ ->
            val retry = loading === failed || lobbyPlayer === failed
            if (loading === failed) loading = null
            if (lobbyPlayer === failed) lobbyPlayer = null
            if (outgoing === failed) outgoing = null
            failed.release()
            if (retry) skipFailedSong()
            true
        }
        player.setOnCompletionListener { done ->
            if (lobbyPlayer === done) {
                lobbyPlayer = null
                done.release()
                failedSongs.clear()
                scheduleSong()
            }
        }
        player.setOnPreparedListener {
            if (loading !== player) return@setOnPreparedListener
            loading = null
            player.setVolume(0f, 0f)
            player.start()
            outgoing = lobbyPlayer
            val oldLevel = playing?.level ?: 0f
            playing = song
            lobbyPlayer = player
            ending = false
            musicHandler.removeCallbacks(endSong)
            if (player.duration > LOBBY_TAIL_MS) musicHandler.postDelayed(endSong, player.duration - LOBBY_TAIL_MS)
            val start = android.os.SystemClock.uptimeMillis()
            val duration = if (outgoing == null) 400.0 else 2000.0
            val ramp = object : Runnable {
                override fun run() {
                    val progress = ((android.os.SystemClock.uptimeMillis() - start) / duration).coerceIn(0.0, 1.0)
                    val angle = progress * Math.PI / 2
                    currentGain = song.level * kotlin.math.sin(angle).toFloat()
                    outgoingGain = oldLevel * kotlin.math.cos(angle).toFloat()
                    volume(lobbyPlayer, currentGain)
                    volume(outgoing, outgoingGain)
                    if (progress < 1) musicHandler.postDelayed(this, 20)
                    else {
                        outgoing?.release()
                        outgoing = null
                        fade = null
                        scheduleSong()
                    }
                }
            }
            fade = ramp
            ramp.run()
        }
    }

    private fun volume(player: MediaPlayer?, gain: Float) {
        val level = if (musicMuted) 0f else gain
        player?.setVolume(level, level)
    }

    private fun stopLobby(fadeOut: Boolean = false) {
        target = null
        musicHandler.removeCallbacks(switchSong)
        musicHandler.removeCallbacks(endSong)
        fade?.let { musicHandler.removeCallbacks(it) }
        fade = null
        loading?.release()
        loading = null
        // At launch, taper both sides of any crossfade from their actual
        // levels. Suspension and final release cancel this ramp immediately.
        if (fadeOut && (lobbyPlayer != null || outgoing != null)) {
            val start = android.os.SystemClock.uptimeMillis()
            val ramp = object : Runnable {
                override fun run() {
                    val left = 1f - (android.os.SystemClock.uptimeMillis() - start) / 120f
                    if (left > 0) {
                        volume(lobbyPlayer, currentGain * left)
                        volume(outgoing, outgoingGain * left)
                        musicHandler.postDelayed(this, 20)
                    } else {
                        releaseLobbyPlayers()
                        scheduleSong()
                    }
                }
            }
            fade = ramp
            ramp.run()
            return
        }
        releaseLobbyPlayers()
    }

    private fun releaseLobbyPlayers() {
        fade = null
        outgoing?.release()
        outgoing = null
        lobbyPlayer?.release()
        lobbyPlayer = null
    }

    private var cueIds = emptyMap<String, Int>()
    private val main = Handler(android.os.Looper.getMainLooper())
    fun celebrate() {
        fun hit(id: String, variant: Int) {
            val code = cueIds[id] ?: return
            mixer.post(AudioMixer.CMD_ONE_SHOT, code, 0, variant, 1.0, 1.0, 1.0, 1.0)
        }
        hit("join", 0)
        main.postDelayed({ hit("countdown", 1) }, 200)
    }

    fun start() {
        mixer.start()
        // The code -> file map is asked of the ENGINE, so it is built HERE, on main
        // (rule 1), and handed over whole; only the decode leaves the thread.
        // DERIVED, walking the code space until it stops naming families — the
        // same move the item vocabulary makes. The bound guards a corrupt artifact
        // answering forever, not a claim about how many there are.
        val ids = HashMap<Int, String>()
        var code = 1
        while (code < 64) {
            ids[code] = TtpJson.str(Ttp.ttp_audio_cue_id(code)) ?: break
            code += 1
        }
        // The palette is DECODED off the frame's thread, and that is not tidiness:
        // every sustained stop is a WAV to decode and the engine loop needs a
        // MediaCodec, so [CueBank.load] is hundreds of milliseconds of work, and
        // the shell renders on the main-thread Choreographer ([DisplayHost] says
        // why). The thread retires after this one job. `bank.ready` flips inside
        // `load`, which is the only write, and the mixer reads it per block — a
        // benign race whose worst case is one silent block on the frame the
        // palette lands. The cold-play trap this design retires is in
        // shells/androidtv/CLAUDE.md.
        cueIds = ids.entries.associate { it.value to it.key }
        Thread({ bank.load(ids) }, "ttp-cues").start()
    }

    /** The session whose events are heard. The lobby's attract race is never bound, so it is silent for free. */
    fun bind(session: Int) = Ttp.ttp_audio_bind(session)

    /** Before a countdown starts: how far its sound has to run ahead of its picture. */
    fun leadCountdown() {
        val lead = if (mixer.latencyMs > 0) mixer.latencyMs - PICTURE_MS else 0.0
        Log.i(TAG, "countdown sound leads by %.0f ms".format(lead))
        Ttp.ttp_audio_lead(lead)
    }

    fun roster(count: Int, inLobby: Boolean) =
        Ttp.ttp_audio_roster(count, if (inLobby) 1 else 0)

    fun stopVoices() = Ttp.ttp_audio_stop_voices()

    /**
     * Kill the mix because the app is going away.
     *
     * `stopVoices` only QUEUES a STOP_ALL; the drain is what performs it, and the
     * drain rides the Choreographer callback that `surfaceDestroyed` has just
     * removed. So a backgrounded race left every engine, bed and squeal sounding at
     * whatever level it last held, forever — nothing was updating them any more,
     * which is the exact situation `ttp_audio.h` says `ttp_audio_stop_voices` exists
     * for. Draining here is what makes the call arrive.
     */
    private fun silence() {
        stopVoices()
        drain()
    }

    /**
     * The app left the screen: silence the decisions, then close the mix stream
     * so the box can idle ([AudioMixer.release] says what an open one holds).
     * [resume] reopens it on the way back.
     *
     * THE MUSIC BED IS PAUSED HERE TOO, after the drain has performed whatever the
     * decisions queued. A race with a seated phone is already frozen by the
     * link-down the background walk answers, and its pause is in that drain; but
     * Android keeps a stopped app's process running (tvOS suspends it), so a bed
     * nothing froze, a scenario race's, would play on over the launcher. Only a
     * bed paused HERE is played again by [resume]; the frozen race's waits for
     * its thaw.
     */
    fun suspend() {
        silence()
        mixer.release()
        musicHandler.post {
            val m = music
            if (musicPrepared && m != null && m.isPlaying) { m.pause(); musicHeld = true }
        }
    }

    fun resume() {
        mixer.start()
        musicHandler.post {
            if (musicHeld) { musicHeld = false; music?.start() }
        }
    }

    fun stopCar(id: EngineId) = Ttp.ttp_audio_stop_car(TtpJson.arg(id.json))

    /** `start-music` (that track's own song) / `stop-music`. Null track stops. */
    fun music(track: String?) {
        if (track == null) Ttp.ttp_audio_music(MUSIC_STOP, null)
        else Ttp.ttp_audio_music(MUSIC_START, TtpJson.arg(track))
    }

    fun setMusicPaused(paused: Boolean) =
        Ttp.ttp_audio_music(if (paused) MUSIC_PAUSE else MUSIC_RESUME, null)

    /**
     * One frame: run the decisions, then perform what they produced.
     *
     * The two halves are deliberately one call from the shell's point of view.
     * `ttp_audio_frame` reads the bound session and queues; `ttp_audio_drain`
     * hands the queue over. Draining without framing plays nothing; framing
     * without draining silently fills a queue.
     */
    fun frame(nowMs: Double) {
        Ttp.ttp_audio_frame(nowMs)
        drain()
    }

    // A finish batch still owes stops and pause commands while the live
    // car mix is suspended.
    fun drain() {
        val buf = Ttp.ttp_audio_drain() ?: return
        buf.order(ByteOrder.nativeOrder())
        if (buf.capacity() < HEADER_BYTES) return
        val version = buf.getInt(0)
        val count = buf.getInt(4)
        val stride = buf.getInt(8)
        // `stride < CMD_BYTES`, not `!=`: the field exists so a reader can walk the
        // array without having compiled the struct, so a LARGER record is
        // forward-compatible and this reader simply skips the tail. A SHORTER one is
        // not — the offsets below run to o+48 — and would throw out of the drain and
        // take the render callback with it. Neither twin checks stride at all.
        if (version != BLOCK_VERSION || stride < CMD_BYTES) {
            if (!loggedBlock) {
                loggedBlock = true
                Log.w(TAG, "audio block v$version stride $stride — nothing will sound")
            }
            return
        }

        for (i in 0 until count) {
            val o = HEADER_BYTES + i * stride
            if (o + stride > buf.capacity()) break
            val kind = buf.getInt(o)
            val code = buf.getInt(o + 4)
            val subject = buf.getInt(o + 8)
            val flags = buf.getInt(o + 12)
            val level = buf.getDouble(o + 16)
            val rateMul = buf.getDouble(o + 24)
            val gainMul = buf.getDouble(o + 32)
            val lpMul = buf.getDouble(o + 40)
            val skipMs = buf.getDouble(o + 48)

            when (kind) {
                AUD_CUE -> mixer.post(AudioMixer.CMD_ONE_SHOT, code, 0, 0, level, 1.0, 1.0, 1.0, skipMs)

                // The countdown's two beats. The GO flag picks which, and the
                // DECISION that it is a beat at all was made in C++ — this only
                // chooses between two samples of the one cue family.
                //
                // AT FULL, never at `level`: the packer never sets it on this arm,
                // so it arrives 0 and multiplying by it would silence the count.
                // `code`, NOT a mirrored TTP_CUE_COUNTDOWN: the arm carries its own
                // cue code like every other, and one fewer constant spelled twice.
                AUD_COUNTDOWN -> mixer.post(AudioMixer.CMD_ONE_SHOT, code, 0,
                    if (flags and F_GO != 0) 1 else 0, 1.0, 1.0, 1.0, 1.0)

                // THE TIMBRE MULTIPLIERS ARE 1 UNLESS TTP_AUD_F_MOD SAYS OTHERWISE.
                // `ttp_audio.h` promises "a field an arm does not use is zero, never
                // stale", so an un-modded voice arrives with 0.0 in all three — and
                // passing those through would mute the engine and park its filter at
                // DC. The flag is what makes them meaningful.
                AUD_VOICE -> {
                    val mod = flags and F_MOD != 0
                    mixer.post(AudioMixer.CMD_VOICE, code, subject, 0, level,
                        if (mod) rateMul else 1.0,
                        if (mod) gainMul else 1.0,
                        if (mod) lpMul else 1.0)
                }

                AUD_VOICE_STOP ->
                    mixer.post(AudioMixer.CMD_VOICE_STOP, code, subject, 0, 0.0, 1.0, 1.0, 1.0)

                // STOP_ALL is scoped to VOICES (`ttp_audio.h`); the music bed has its
                // own MUSIC_STOP and is deliberately NOT silenced here.
                AUD_STOP_ALL ->
                    mixer.post(AudioMixer.CMD_STOP_ALL, 0, 0, 0, 0.0, 1.0, 1.0, 1.0)

                AUD_STOP_CAR ->
                    mixer.post(AudioMixer.CMD_STOP_CAR, 0, subject, 0, 0.0, 1.0, 1.0, 1.0)

                AUD_MUSIC -> when (code) {
                    // DEFERRED past the walk: startMusic reads ttp_audio_song_json,
                    // and no ABI call may happen while the drained block is still
                    // being read. Only the index and the bed are kept.
                    MUSIC_START -> { pendingSong = subject; pendingBed = level }
                    MUSIC_STOP -> { pendingSong = null; musicHandler.post { stopMusic() } }
                    MUSIC_PAUSE -> musicHandler.post {
                        musicHeld = false
                        if (musicPrepared) music?.pause() else musicWantsPause = true
                    }
                    MUSIC_RESUME -> musicHandler.post {
                        musicHeld = false
                        musicWantsPause = false
                        if (musicPrepared && music?.isPlaying == false) music?.start()
                    }
                }
            }
        }
        // The block is finished with; ABI calls are safe again.
        pendingSong?.let { pendingSong = null; startMusic(it, pendingBed) }
    }

    private var loggedBlock = false
    private var pendingSong: Int? = null
    private var pendingBed = 1.0

    /** On the frame thread, because it asks the engine which song; the player is [playSong]'s. */
    private fun startMusic(index: Int, bed: Double) {
        val song = TtpJson.obj(Ttp.ttp_audio_song_json(index))
        val file = song.optString("file")
        if (file.isEmpty()) return
        musicHandler.post { playSong(file, bed) }
    }

    private fun playSong(file: String, bed: Double) {
        // applyMusicVolume scales it by MASTER, the same 0.6 the mix bus carries.
        musicBed = bed.toFloat().coerceIn(0f, 1f)
        applyMusicVolume()

        // THE SAME SONG REWINDS; it does not re-stream. Every track has its own
        // song (`audio.cc`), so racing a track again plays the same one — and
        // tearing the player down for that pays a fresh
        // `prepareAsync` over the network and a silent gap in front of the grid.
        // tvOS keeps its player and seeks the same way.
        val live = music
        if (live != null && musicPrepared && musicUrl == file) {
            try {
                live.setVolume(musicGain, musicGain)
                live.seekTo(0)
                musicWantsPause = false
                musicHeld = false
                if (!live.isPlaying) live.start()
                return
            } catch (t: Throwable) {
                Log.w(TAG, "music could not rewind; restarting it", t)
            }
        }
        stopMusic()
        musicUrl = file
        val mp = openSong(file) ?: return
        mp.setOnPreparedListener {
            musicPrepared = true
            if (musicWantsPause) musicWantsPause = false else it.start()
            queueLoop(file)
        }
        music = mp
    }

    /**
     * THE LOOP IS A SECOND PLAYER, NEVER `isLooping`. NuPlayer loops by draining
     * its AudioTrack at the end, seeking and restarting it, and on the Streamer
     * the mix pulls no music for over 100 ms of every wrap (AudioFlinger's frame
     * counter for the track stalls; MP3 and AAC alike). `setNextMediaPlayer` is
     * the framework's gapless road: at the end of [music] it hands the same
     * AudioTrack to a copy already prepared ("Recycling track for gapless
     * playback" in the log), and the counter runs straight through. It is tvOS's
     * AVPlayerLooper in the same shape, a queue of copies of one item.
     */
    private fun queueLoop(file: String) {
        val playing = music ?: return
        val next = openSong(file) ?: return
        next.setOnPreparedListener {
            if (music !== playing) { it.release(); return@setOnPreparedListener }
            it.setVolume(musicGain, musicGain)
            // Any native refusal throws IllegalStateException, and uncaught on
            // this thread that is the app; without a copy the wrap rewinds.
            try {
                playing.setNextMediaPlayer(it)
                musicNext = it
            } catch (t: Throwable) {
                Log.w(TAG, "music $file could not chain its loop", t)
                it.release()
            }
        }
    }

    /** [done] played out, and the framework has started [musicNext] in its place. */
    private fun onSongEnd(done: MediaPlayer) {
        val file = musicUrl
        if (done !== music || file == null) return
        val next = musicNext
        if (next == null) {
            // No copy was ready in time: rewind this one, gap and all.
            done.seekTo(0)
            done.start()
            return
        }
        Log.i(TAG, "music $file looped")
        done.release()
        music = next
        musicNext = null
        queueLoop(file)
    }

    /** One copy of [file], preparing. */
    private fun openSong(file: String): MediaPlayer? {
        var allocated: MediaPlayer? = null
        try {
            // PLAYED FROM THE APK, and streamed from the origin only if it is not
            // there. stage-assets.sh bundles the catalogue; the fallback is what
            // makes a build that staged none of it still play, and what covers an
            // aapt2 that decided to deflate the file after all.
            val mp = MediaPlayer()
            allocated = mp
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            // `baseUrl + file`, NOT an `/assets/` of our own: `audio.cc`'s SONG macro
            // bakes the path in ORIGIN-ABSOLUTE ("/assets/audio/music/" + name), so
            // adding a second one asks for `/assets//assets/audio/music/...`, which
            // `server/index.js` normalises to a directory that does not exist and
            // answers 404. Every song on this shell had 404'd since the port, and
            // the error listener swallows it, so the race ran silently. Both twins
            // RESOLVE rather than concatenate — `assetUrl(song.file)` on the web,
            // `URL(string:relativeTo:)` on tvOS.
            //
            // The SAME leading "/assets/" is why the local lookup strips it: the
            // AssetManager's root already IS that directory, so it wants the
            // remainder ("audio/music/x.mp3") and nothing else.
            val local = openBundledSong(file)
            if (local != null) {
                local.use { mp.setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            } else {
                mp.setDataSource(baseUrl + file)
            }
            // WHICH SOURCE WON, once per copy. The fallback above degrades in
            // silence by design — that is what makes it safe — so without this
            // line an APK that bundles 62 MB of music and streams anyway looks
            // exactly like one that works.
            Log.i(TAG, "music $file from ${if (local != null) "the APK" else "the origin"}")
            mp.setVolume(musicGain, musicGain)
            mp.setOnCompletionListener { onSongEnd(it) }
            // A player in the Error state throws from pause(), start() and
            // isPlaying, so it is released here rather than left for the next
            // pause or resume to call into; the next song stands a fresh one up.
            // A queued copy that fails takes only itself: the song plays out and
            // [onSongEnd] rewinds it.
            mp.setOnErrorListener { _, what, extra ->
                Log.w(TAG, "music $file failed ($what/$extra)")
                if (music === mp) {
                    stopMusic()
                } else {
                    if (musicNext === mp) { music?.setNextMediaPlayer(null); musicNext = null }
                    mp.release()
                }
                true
            }
            mp.prepareAsync()
            return mp
        } catch (t: Throwable) {
            allocated?.release()
            Log.w(TAG, "music $file could not start", t)
            return null
        }
    }

    /**
     * The bundled copy of a song, or null when this build did not stage one.
     *
     * `file` arrives ORIGIN-ABSOLUTE from `audio.cc` ("/assets/audio/music/x.mp3")
     * and the AssetManager is rooted at that same `assets/`, so the prefix comes
     * off. An `openFd` rather than an `open`: `MediaPlayer` wants to seek, and a
     * deflated asset has no offset to give it — which is the one way this returns
     * null for a file that is genuinely present, and why the caller falls back to
     * the origin instead of treating null as "no music".
     */
    private fun openBundledSong(file: String): AssetFileDescriptor? {
        val path = file.removePrefix("/assets/")
        if (path == file) return null
        return try {
            assets.openFd(path)
        } catch (t: Throwable) {
            Log.w(TAG, "music $file is not readable from the APK; streaming it", t)
            null
        }
    }

    private fun stopMusic() {
        musicPrepared = false
        musicUrl = null
        musicWantsPause = false
        musicHeld = false
        music?.let { try { it.stop() } catch (_: Throwable) { }; it.release() }
        music = null
        musicNext?.release()
        musicNext = null
    }

    fun release() {
        main.removeCallbacksAndMessages(null)
        musicHandler.post { stopLobby(); stopMusic() }
        musicThread.quitSafely()
        // The mixer owns its own thread and stream; joining it is [AudioMixer.release].
        mixer.release()
    }
}
