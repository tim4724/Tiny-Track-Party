// RaceAudio — the DEVICE half of the big screen's sound, built on the "toy foley"
// cue palette in audio/cues.js (Web Audio synthesis, no asset files, no engine
// drone — see the rejected v1 for why).
//
// It decides nothing, and the decisions are no longer even in this language:
// every "should a sound happen, which one, how loud" rule is C++
// (native/libttp-runtime/ttp/audio.cc, behind the ttp_audio.h ABI), and arrives
// here as a stream of COMMANDS that apply() performs. NativeAudio.js decodes the
// packed block into the plain objects below; the vocabulary is unchanged from
// when the rules were JS, which is why nothing in this file moved when they
// went. The JS twin (audio/decide.js) is GONE — it was the oracle
// tests/fixtures/audio-corpus.jsonl was recorded from, and it went once the port
// was conformance-proven; the music catalogue it also held is now the pure-data
// audio/musicCatalogue.js, which this file does not read either (see below).
//
// What is left here is exactly what names a platform API: the AudioContext, the
// master bus + limiter, the variant picks, the source node playing the
// song. That split is what let the rules move at all
// (docs/native-port/shared-cpp-plan.md P7, which keeps the DSP baked and the
// device per-platform).
//
// Which variant plays per cue: the sound gallery's starred picks (localStorage,
// same browser + origin as /gallery-sounds.html) override the committed
// DEFAULT_PICKS — so an audition round applies to local races immediately, and
// every other machine (the TV, preview deploys) gets the defaults. The gallery
// volume slider shares the same key and acts as the race's master volume.
//
// Browsers require a user gesture before audio runs; call resume() from
// pointerdown/keydown. Every play method no-ops safely while locked.
import { resolveVariant, loadSampleBuffers } from './audio/cues.js';
import { loadSong } from './audio/song.js';
import { createMasterBus, storedVolume, storedMuted, saveMuted } from './audio/bus.js';
import { storedPicks } from './audio/picks.js';

// THIS FILE IMPORTS NO TABLE, and that is the whole of the device half's job
// description: it performs commands and decides nothing. The music catalogue —
// each track's song, the per-song LUFS trim, the fallback shuffle — belongs to
// the decision layer, which is C++ (libttp-runtime/ttp/audio.cc); a picked song
// reaches this file as a descriptor on a `{music:'start', song, level}` command,
// resolved once per race through ttp_audio_song_json.
//
// It used to re-export four constants from audio/decide.js so the music gallery
// and the credits test had an address for them. That pulled the whole 495-line
// ORACLE onto the shipped display page's import graph for tables nothing on the
// race path reads. Those surfaces import audio/musicCatalogue.js directly now —
// the catalogue outlived the oracle it was carved out of, as data.

// The offline render's sample rate. Its driver reads the rate back off the context
// rather than knowing this number, and nothing else has to match it: the recorded cues
// are decoded INTO the context, whatever rate they were baked at.
const OFFLINE_RATE = 48000;

// A frame to the panel: two vsyncs at 60 Hz.
const PICTURE_MS = 33;

export class RaceAudio {
  constructor(offlineSeconds = 0) {
    this.ctx = null;
    this.master = null;
    this._picks = null;
    this._voices = new Map(); // 'cueId:carId' -> live state voice {set, stop}
    // DEV: a level trim per voice cue, empty in the game. The music gallery sets
    // one to audition a bed's level against a race (its rain knob); what it
    // finds is then authored in C++ (audio.h), where the level is decided.
    this.cueTrim = new Map();
    this._music = null;       // the race song: {gain, loading, buffer, at, src, startedAt, paused}
    this._song = null;        // {file, buffer: Promise, loading}, the race song loaded ahead of its start
    this._muted = storedMuted(); // the display's mute switch, persisted in bus.js
    // ?offlineaudio=<seconds> — the trailer render's seam (scripts/trailer/render.js):
    // the same graph on an OfflineAudioContext of that length, which the driver
    // renders in lockstep with the gated frames and reads back as the clip's
    // soundtrack. Read once, here, because the test harness asks `offline` at boot
    // to decide whether a scenario is bound to the decision layer at all — before
    // any context exists. Nothing in normal play sets it.
    this._offlineSecs = offlineSeconds;
    this.samplesReady = null;    // the decode of the recorded cues, once a context exists
  }
  get offline() { return this._offlineSecs > 0; }

  _ensure() {
    if (this.ctx) return;
    if (this.offline) {
      this.ctx = new OfflineAudioContext(2, Math.ceil(this._offlineSecs * OFFLINE_RATE), OFFLINE_RATE);
    } else {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    // Master gain + soft limiter, from audio/bus.js — the SAME bus the audition
    // galleries build, which is what makes their A/B a comparison of cues rather
    // than of mixes.
    this.master = createMasterBus(this.ctx);
    if (this._muted) this.master.gain.value = 0;
    // Decode the one recorded cue (the engine loop) up front, on the same
    // user-gesture that creates the context — so the buffer is ready by the
    // time the first race frame asks for an engine. Fire-and-forget: the voice
    // stays silent until it resolves and never throws if the fetch fails. The
    // offline driver awaits it instead, since its first frame comes at once.
    this.samplesReady = loadSampleBuffers(this.ctx);
    // Play the pickup cue once into a muted gain. Its first play fills the
    // cues' shared noise buffer and runs the synth path cold, which otherwise
    // lands mid-race on the first item box.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    silent.connect(this.ctx.destination);
    this._variant('pickup')?.play(this.ctx, silent);
  }

  resume() {
    this._ensure();
    if (this.ctx && !this.offline && this.ctx.state === 'suspended') this.ctx.resume();
  }
  // An offline context sits suspended between the frames its driver renders and is
  // usable throughout: there, readiness is the driver's business, not a gesture's.
  get ready() { return !!this.ctx && (this.offline || this.ctx.state === 'running'); }

  // How much later a cue is heard than the frame it was fired on is seen. Next to
  // nothing on a computer's own output; a TV, a receiver or a Bluetooth speaker
  // is where it counts. A browser that does not report it reads as no lag.
  soundLagMs() {
    if (!this.ready || this.offline) return 0;
    const sound = ((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000;
    return Math.max(0, sound - PICTURE_MS);
  }

  // The display's mute switch: everything audible is routed through the master.
  get muted() { return this._muted; }
  setMuted(on) {
    this._muted = !!on;
    saveMuted(this._muted);
    if (this.master) this.master.gain.value = this._muted ? 0 : storedVolume();
  }

  // Gallery picks, read once per session (re-read after resume() if you ever
  // need live re-picking; a race doesn't).
  _loadPicks() {
    if (!this._picks) this._picks = storedPicks();
    return this._picks;
  }
  _variant(cueId) {
    return resolveVariant(cueId, this._loadPicks());
  }

  // Play a cue, optionally attenuated (vol < 1 routes through a trim gain so
  // cue code stays volume-agnostic). Returns silently while audio is locked.
  // `skipMs` starts it that far in, by placing its start in the past.
  _play(cueId, vol = 1, skipMs = 0) {
    if (!this.ready) return;
    const v = this._variant(cueId);
    if (!v) return;
    let dest = this.master;
    if (vol < 1) {
      dest = this.ctx.createGain();
      dest.gain.value = vol;
      dest.connect(this.master);
    }
    v.play(this.ctx, dest, this.ctx.currentTime - (skipMs || 0) / 1000);
  }

  // ---- the command bus ----
  // Perform a decision stream, in order. This is the ONLY way a sound starts:
  // NativeAudio.js hands over the wasm's answers, and the gallery previews walk
  // the same decision layer rather than firing cues of their own (they run a
  // real sim with real player seats, so there is nothing for a bespoke surface
  // to stand in for).
  apply(cmds) {
    for (const c of cmds) {
      if (c.cue !== undefined) {
        if (c.cue === 'countdown') this._countdownBeat(c.part);
        else if (c.cue === 'results') this._celebrate();
        else this._play(c.cue, c.gain, c.skipMs);
      } else if (c.voice !== undefined) {
        if (c.stop) this._stopVoice(c.voice, c.id);
        else this._stateVoice(c.voice, c.id, c.level, c.mod);
      } else if (c.voices === 'stop-all') {
        this.stopVoices();
      } else if (c.voices === 'stop-car') {
        this.stopCarVoices(c.id);
      } else if (c.music === 'start') {
        this._startMusic(c.song, c.level);
      } else if (c.music === 'stop') {
        this.stopMusic();
      } else if (c.music === 'pause') {
        this.pauseMusic();
      } else if (c.music === 'resume') {
        this.resumeMusic();
      }
    }
  }

  // The results entrance reuses the gallery's join and GO samples.
  _celebrate() {
    if (!this.ready || this.offline) return;
    resolveVariant('join').play(this.ctx, this.master);
    resolveVariant('countdown').go(this.ctx, this.master, this.ctx.currentTime + 0.2);
  }

  // ---- race moments ----

  // One beat of the 3-2-1-GO countdown: the cue exposes tick()/go() so the race
  // can play a beat at a time as RaceSession's 1 Hz timer fires.
  _countdownBeat(part) {
    if (!this.ready) return;
    const v = this._variant('countdown');
    if (!v) return;
    if (part === 'go') v.go(this.ctx, this.master);
    else v.tick(this.ctx, this.master);
  }

  // STATE-DRIVEN voices: a continuous sound per (cue, car) whose level follows
  // live physics every frame (boost wind, cornering squeal, brake skid, the
  // engine loop, a rocket's jet). The decision layer owns when one starts and
  // stops; this just holds the live nodes.
  //
  // `mod` — {rateMul, gainMul, lpMul} — DEEPENS a voice into a heavy big-truck
  // growl (pitch down, a touch louder, top end muffled). It rides the command as
  // NUMBERS rather than as a flag this file resolves through a table of its own,
  // so the monster truck's timbre is written down once, in the C++ layer that
  // authored it (audio.cc's MONSTER_ENGINE_MOD).
  _stateVoice(cueId, id, level, mod) {
    if (!this.ready) return;
    const key = cueId + ':' + id;
    let voice = this._voices.get(key);
    level *= this.cueTrim.get(cueId) ?? 1;
    if (level <= 0.02) { this._stopVoice(cueId, id); return; }
    if (!voice) {
      const v = this._variant(cueId);
      if (!v || !v.start) return;
      voice = v.start(this.ctx, this.master);
      this._voices.set(key, voice);
    }
    voice.set(level, mod);
  }
  _stopVoice(cueId, id) {
    const key = cueId + ':' + id;
    const voice = this._voices.get(key);
    if (voice) { voice.stop(); this._voices.delete(key); }
  }
  // Kill all live voices — pause, race end, return to lobby. Without this a
  // frozen frame would hold its sounds forever (the loop stops updating levels).
  stopVoices() {
    for (const voice of this._voices.values()) voice.stop();
    this._voices.clear();
  }
  // One car left the race (forfeit) or changed id (cross-device rejoin) — the
  // render loop will never feed that id a zero level, so kill its voices here.
  stopCarVoices(id) {
    for (const [key, voice] of this._voices) {
      if (key.endsWith(':' + id)) { voice.stop(); this._voices.delete(key); }
    }
  }

  // ---- background music ----
  // Ambient, not a cue: the race song plays globally for the whole race, into the
  // master so the limiter and the volume slider apply (audio/song.js: why it is a
  // decoded buffer).
  //
  // WHICH song and at WHAT level is decided in native/libttp-runtime/ttp/audio.cc
  // (the track's own song, per-song LUFS trim) and arrives as a
  // 'start' command.
  //
  // Not offline: the trailer lays its own bed (scripts/trailer/cut.js).
  _startMusic(song, level) {
    if (!this.ready || this.offline) return;
    this.preloadSong(song.file);
    const { buffer, loading } = this._song;
    this._song = null;   // this race's from here on, so stopMusic leaves it alone
    this.stopMusic();
    const gain = this.ctx.createGain();
    gain.gain.value = level;
    gain.connect(this.master);
    const music = this._music = { gain, loading, buffer: null, at: 0, src: null, startedAt: 0, paused: false };
    buffer.then((decoded) => {
      if (!decoded || this._music !== music) return;
      music.buffer = decoded;
      if (!music.paused) this._playMusic();
    });
  }
  // Called as the race is set up, so the download and the decode are over by GO.
  // One that fails is asked for again at GO, and failing there is a silent race.
  preloadSong(file) {
    if (!file || !this.ready || this.offline || this._song?.file === file) return;
    this._song?.loading.abort();
    const loading = new AbortController();
    const song = this._song = { file, loading };
    song.buffer = loadSong(this.ctx, file, loading.signal).catch(() => {
      if (this._song === song) this._song = null;
      return null;
    });
  }
  // A source node starts once, so a resume is a new one from where the last stopped.
  _playMusic() {
    const m = this._music;
    m.src = this.ctx.createBufferSource();
    m.src.buffer = m.buffer;
    m.src.loop = true;
    m.src.connect(m.gain);
    m.src.start(0, m.at);
    m.startedAt = this.ctx.currentTime - m.at;
  }
  pauseMusic() {
    const m = this._music;
    if (!m || m.paused) return;
    m.paused = true;
    if (!m.src) return;
    m.src.stop();
    m.src = null;
    m.at = (this.ctx.currentTime - m.startedAt) % m.buffer.duration;
  }
  resumeMusic() {
    const m = this._music;
    if (!m || !m.paused || !this.ready) return;
    m.paused = false;
    if (m.buffer) this._playMusic();
  }
  stopMusic() {
    this._song?.loading.abort();
    this._song = null;   // tens of MB: held for one race
    if (!this._music) return;
    this._music.loading.abort();
    this._music.src?.stop();
    this._music.gain.disconnect();
    this._music = null;
  }
}
