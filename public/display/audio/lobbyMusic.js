import { MUSIC_LEVEL, TRACK_MUSIC } from './musicCatalogue.js';
import { assetUrl } from '../../shared/assetUrl.js';

const SETTLE_MS = 1000;
const FADE_SECONDS = 2;

function fade(level, rising) {
  return Float32Array.from({ length: 65 }, (_, i) =>
    level * Math.sin((rising ? i : 64 - i) * Math.PI / 128));
}

function release(voice) {
  if (!voice) return;
  voice.el.onended = null;
  voice.el.pause();
  voice.el.removeAttribute('src');
  voice.el.load();
  voice.gain.disconnect();
}

// Shared by the game and the switching demo. Selection, loading and fading
// are separate: only a settled selection gets a stream, and an incoming
// stream must actually be playing before the old one gives up its place.
export function lobbyMusic(ctx, master, report = () => {}) {
  let selected, excluded, current, outgoing, pending, timer, fadeTimer;
  let readyAt = 0, bag = [], lastTrack;
  const bus = ctx.createGain();
  bus.connect(master);

  function schedule() {
    clearTimeout(timer);
    if (!selected || outgoing || pending || (current?.cup === selected && !current.el.ended)) return;
    timer = setTimeout(load, Math.max(0, readyAt - performance.now()));
  }

  function nextTrack() {
    if (!bag.length) {
      bag = selected.tracks.filter(id => id !== excluded && TRACK_MUSIC[id]);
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
    if (!song) return;
    const el = new Audio();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const voice = { cup, el, gain, song, level: MUSIC_LEVEL * song.gain * 10 ** (-10 / 20) };
    pending = voice;
    report('Loading ' + cup.name + '…');
    try {
      ctx.createMediaElementSource(el).connect(gain).connect(bus);
      el.src = assetUrl(song.file);
      await el.play();
    } catch {
      if (pending !== voice) return;
      pending = null;
      release(voice);
      report('Could not play ' + cup.name + '. Select it to retry.');
      return;
    }
    if (pending !== voice) return;
    pending = null;
    lastTrack = track;
    const t = ctx.currentTime;
    outgoing = current;
    current = voice;
    el.onended = schedule;
    gain.gain.setValueCurveAtTime(fade(voice.level, true), t, outgoing ? FADE_SECONDS : 0.4);
    if (outgoing) {
      outgoing.gain.gain.setValueCurveAtTime(fade(outgoing.level, false), t, FADE_SECONDS);
      fadeTimer = setTimeout(() => {
        release(outgoing);
        outgoing = null;
        schedule();
      }, FADE_SECONDS * 1000);
    }
    report(cup.name + ' · ' + song.title);
  }

  return {
    select(cup, raceTrack) {
      if (!cup) return;
      if (selected === cup) {
        if (excluded !== raceTrack) { excluded = raceTrack; bag = []; }
        if (!pending) schedule();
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
