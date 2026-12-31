import { MUSIC_LEVEL, TRACK_MUSIC } from './musicCatalogue.js';
import { Song } from './song.js';

const SETTLE_MS = 1000;
const FADE_SECONDS = 2;
// The next song fades in over the last one's end, which is mostly silence.
const TAIL_SECONDS = 5;

function fade(level, rising) {
  return Float32Array.from({ length: 65 }, (_, i) =>
    level * Math.sin((rising ? i : 64 - i) * Math.PI / 128));
}

function release(voice) {
  if (!voice) return;
  clearTimeout(voice.endTimer);
  voice.player.stop();
  voice.gain.disconnect();
}

// Shared by the game and the switching demo. Selection, loading and fading
// are separate: only a settled selection gets loaded, and an incoming
// song must be ready to play before the old one gives up its place.
export function lobbyMusic(ctx, master, report = () => {}) {
  let selected, excluded, current, outgoing, pending, timer, fadeTimer;
  let readyAt = 0, bag = [], lastTrack;
  const failed = new Set();
  const bus = ctx.createGain();
  bus.connect(master);

  function schedule() {
    clearTimeout(timer);
    if (!selected || outgoing || pending || (current?.cup === selected && !current.ended)) return;
    timer = setTimeout(load, Math.max(0, readyAt - performance.now()));
  }

  function nextTrack() {
    if (!bag.length) {
      bag = selected.tracks.filter(id => id !== excluded && TRACK_MUSIC[id] && !failed.has(id));
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (bag.length > 1 && bag.at(-1) === lastTrack) bag.unshift(bag.pop());
    }
    return bag.pop();
  }

  async function load() {
    const cup = selected;
    const track = nextTrack();
    const song = TRACK_MUSIC[track];
    if (!song) {
      report('Could not play ' + cup.name + '. Select it to retry.');
      return;
    }
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const voice = { cup, gain, song, player: new Song(ctx, song.file), ended: false, level: MUSIC_LEVEL * song.gain * 10 ** (-10 / 20) };
    pending = voice;
    gain.connect(bus);
    report('Loading ' + cup.name + '…');
    try {
      await voice.player.decode();
      if (pending !== voice) return;
      voice.player.play(gain, false);
    } catch {
      if (pending !== voice) return;
      pending = null;
      release(voice);
      failed.add(track);
      schedule();
      return;
    }
    pending = null;
    lastTrack = track;
    const t = ctx.currentTime;
    outgoing = current;
    current = voice;
    voice.endTimer = setTimeout(() => {
      voice.ended = true;
      failed.clear();
      schedule();
    }, (song.duration - TAIL_SECONDS) * 1000);
    // There is no more of it than its head: on to another song.
    voice.player.decoded.catch(() => {
      if (current !== voice) return;
      voice.ended = true;
      failed.add(track);
      schedule();
    });
    // Wall time advances while Web Audio is suspended. Schedule both curves
    // on the audio clock, after any previous fade-in on the outgoing gain.
    const start = Math.max(t, outgoing?.fadeEnd ?? t);
    const duration = outgoing ? FADE_SECONDS : 0.4;
    voice.fadeEnd = start + duration;
    gain.gain.setValueCurveAtTime(fade(voice.level, true), start, duration);
    if (outgoing) {
      outgoing.gain.gain.setValueCurveAtTime(fade(outgoing.level, false), start, duration);
      const finish = () => {
        const remaining = voice.fadeEnd - ctx.currentTime;
        if (remaining > 0) {
          fadeTimer = setTimeout(finish, Math.max(25, remaining * 1000));
          return;
        }
        release(outgoing);
        outgoing = null;
        schedule();
      };
      fadeTimer = setTimeout(finish, duration * 1000);
    }
    report(cup.name + ' · ' + song.title);
  }

  return {
    select(cup, raceTrack) {
      if (!cup) return;
      failed.clear();
      if (selected === cup) {
        if (excluded !== raceTrack) { excluded = raceTrack; bag = []; }
        // A track change within a cup leaves an audible song alone, but a
        // still-loading song may now belong to the upcoming race.
        if (pending && pending.song === TRACK_MUSIC[raceTrack]) {
          release(pending);
          pending = null;
        }
        schedule();
        return;
      }
      selected = cup;
      excluded = raceTrack;
      bag = [];
      release(pending);
      pending = null;
      readyAt = performance.now() + SETTLE_MS;
      report(current ? current.cup.name + ' · ' + current.song.title : 'Waiting for a selection to settle…');
      schedule();
    },
    stop() {
      clearTimeout(timer);
      clearTimeout(fadeTimer);
      selected = null;
      release(pending);
      pending = null;
      bus.gain.setTargetAtTime(0, ctx.currentTime, 0.025);
      setTimeout(() => {
        release(current);
        release(outgoing);
        bus.disconnect();
      }, 160);
    }
  };
}
