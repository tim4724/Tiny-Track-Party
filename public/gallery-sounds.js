// Sound gallery — audition surface for the candidate cue palette in
// /display/audio/cues.js. No relay, no engine: just buttons that play each
// variant the way the race would fire it, plus a star per variant to record
// which candidate wins. Picks live in localStorage; the race wiring reads the
// approved palette from cues.js once the audition round settles it.
import { CUES, resolveVariant, loadSampleBuffers } from '/display/audio/cues.js';
import { createMasterBus, storedVolume, saveVolumePercent } from '/display/audio/bus.js';
import { storedPicks, savePicks } from '/display/audio/picks.js';
import { TRACK_MUSIC, MUSIC_LEVEL } from '/display/audio/musicCatalogue.js';
import { cupPreview } from './gallery-cup-music.js';
import { assetUrl } from '/shared/assetUrl.js';

// ---- audio graph (lazy — browsers need a user gesture before audio runs) ----
let ctx = null, master = null, output = null;
function audio() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume();
    return { ctx, master: output };
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC();
  master = createMasterBus(ctx);   // the shipping bus (display/audio/bus.js)
  output = ctx.createGain();
  output.connect(master);
  loadSampleBuffers(ctx); // decode the recorded engine loop so its cue auditions here too
  return { ctx, master: output };
}


// ---- UI ----
const picks = storedPicks();
const grid = document.getElementById('sound-grid');
const running = new Map(); // cueId -> { handle, btn } for continuous cues

// Only the lobby music changes between takes. Both use the same starred join.
let songBuffer;
async function lobbyMusic(ctx) {
  if (!songBuffer) {
    songBuffer = fetch(assetUrl(TRACK_MUSIC.flurry.file))
      .then((response) => response.arrayBuffer())
      .then((bytes) => ctx.decodeAudioData(bytes))
      .catch((error) => { songBuffer = null; throw error; });
  }
  return songBuffer;
}

const scenes = [
  {
    id: 'scene_lobby', active: 'music', label: 'Lobby → countdown',
    desc: 'The lobby shuffles songs from the selected cup. B uses “New Friendly” from Snow Cup as an example.',
    variants: [{ id: 'quiet', label: 'A · No music' }, { id: 'music', label: 'B · Cup music' }],
    play(ctx, dest, t, music) {
      if (music) {
        const src = ctx.createBufferSource();
        src.buffer = music;
        const fade = ctx.createGain();
        const level = MUSIC_LEVEL * TRACK_MUSIC.flurry.gain * 10 ** (-10 / 20);
        fade.gain.setValueAtTime(0, t);
        fade.gain.linearRampToValueAtTime(level, t + 0.5);
        fade.gain.setValueAtTime(level, t + 8);
        fade.gain.linearRampToValueAtTime(0, t + 9);
        src.connect(fade).connect(dest);
        src.start(t, 15, 9);
      }
      const join = resolveVariant('join', picks);
      join.play(ctx, dest, t + 0.5);
      join.play(ctx, dest, t + 5);
      resolveVariant('countdown').play(ctx, dest, t + 9.25);
      return 13;
    }
  },
  {
    id: 'scene_items', active: 'current', label: 'Pickup + roulette',
    desc: 'Hear both effects together as they fire in a race. Star each effect separately below to mix and match.',
    variants: [{ id: 'current', label: 'A · Bubble & ticks' }, { id: 'proposed', label: 'B · Click & lock' }],
    play(ctx, dest, t, _, variant) {
      const pair = variant.id === 'proposed' ? { pickup: 'clip', roulette: 'latch' } : {};
      for (const id of ['pickup', 'roulette']) resolveVariant(id, pair).play(ctx, dest, t);
      return 1.1;
    }
  },
  {
    id: 'scene_results', active: 'celebrate', label: 'Finish → results',
    desc: 'The same lap chime at the line. B adds a short celebration as the results appear.',
    variants: [{ id: 'current', label: 'A · Finish only' }, { id: 'celebrate', label: 'B · Victory flourish' }],
    play(ctx, dest, t, _, variant) {
      resolveVariant('lap', picks).play(ctx, dest, t);
      if (variant.id === 'celebrate') {
        resolveVariant('join').play(ctx, dest, t + 0.8);
        resolveVariant('countdown').go(ctx, dest, t + 1);
      }
      return 1.6;
    }
  }
];

const status = document.getElementById('scene-status');
let sceneButton = null;
async function playScene(cue, variant, button) {
  const toggleOff = button === sceneButton;
  stopAll();
  if (toggleOff) return;
  const { ctx, master: bus } = audio();
  sceneButton = button;
  button.classList.add('playing');
  status.textContent = 'Loading…';
  try {
    const music = variant.id === 'music' ? await lobbyMusic(ctx) : null;
    if (bus !== output) return;
    const duration = cue.play(ctx, bus, ctx.currentTime + 0.02, music, variant);
    status.textContent = cue.label + ' · ' + variant.label + (music ? ' · ' + TRACK_MUSIC.flurry.title : '');
    setTimeout(() => {
      if (bus === output) {
        button.classList.remove('playing');
        sceneButton = null;
        status.textContent = '';
      }
    }, duration * 1000);
  } catch {
    if (bus !== output) return;
    stopAll();
    status.textContent = 'Could not play this scene. Try again.';
  }
}

function makeVariantRow(cue, variant) {
  const row = document.createElement('div');
  row.className = 'sound-variant';

  const play = document.createElement('button');
  play.className = 'ctrl sound-play';
  const label = document.createElement('span');
  label.textContent = variant.label;
  const badge = document.createElement('span');
  badge.className = 'sound-badge';
  play.append(label, badge);
  // A/B order and saved stars are independent of what this build ships.
  const active = (cue.active ?? resolveVariant(cue.id).id) === variant.id;
  play.classList.toggle('sound-active', active);

  if (cue.continuous) {
    // Match SAND_LEVEL in audio.h. Full slider = all wheels on the strip at speed.
    const strip = cue.id === 'sand' || cue.id.startsWith('sand_');
    const intensity = () => slider.value / 100 * (strip ? 0.2 : 1);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0'; slider.max = '100'; slider.value = strip ? '100' : '30';
    play.classList.add('sound-toggle');
    slider.className = 'sound-speed';
    slider.setAttribute('aria-label', cue.label + ' intensity');
    slider.title = strip ? 'Strip contact at speed (100% = all four wheels)' : 'Intensity';
    play.addEventListener('click', () => {
      // One live voice per cue: stop whichever variant is running (resetting
      // ITS button), and only start this one if it wasn't the one playing.
      const cur = running.get(cue.id);
      if (cur) {
        cur.handle.stop();
        running.delete(cue.id);
        cur.btn.classList.remove('playing');
        if (cur.btn === play) return; // toggled itself off
      }
      const { ctx, master } = audio();
      const handle = variant.start(ctx, master);
      handle.set(intensity());
      running.set(cue.id, { handle, btn: play });
      play.classList.add('playing');
    });
    slider.addEventListener('input', () => {
      const cur = running.get(cue.id);
      for (const other of row.parentElement.querySelectorAll('.sound-speed')) other.value = slider.value;
      if (cur) cur.handle.set(intensity());
    });
    row.appendChild(play);
    row.appendChild(slider);
  } else if (cue.play) {
    play.classList.add('sound-toggle');
    play.addEventListener('click', () => playScene(cue, variant, play));
    row.appendChild(play);
  } else {
    play.addEventListener('click', () => {
      const { ctx, master } = audio();
      const dur = variant.play(ctx, master) || 0.3;
      play.classList.add('playing');
      setTimeout(() => play.classList.remove('playing'), dur * 1000);
    });
    row.appendChild(play);
  }

  const star = document.createElement('button');
  star.className = 'ctrl sound-star';
  star.title = 'Star ' + cue.label + ' · ' + variant.label;
  function paintStar() {
    const local = !active && !cue.play && resolveVariant(cue.id, picks)?.id === variant.id;
    badge.hidden = !active && !local;
    badge.textContent = active ? 'Active' : local ? 'This browser' : '';
    play.classList.toggle('sound-local', local);
    const picked = picks[cue.id] === variant.id;
    star.setAttribute('aria-pressed', String(picked));
    star.textContent = picked ? '★' : '☆';
    star.classList.toggle('picked', picked);
    row.classList.toggle('picked', picked);
  }
  star.addEventListener('click', () => {
    if (picks[cue.id] === variant.id) delete picks[cue.id];
    else picks[cue.id] = variant.id;
    savePicks(picks);
    paintAll(cue.id);
  });
  row.appendChild(star);
  row._paint = paintStar;
  paintStar();
  return row;
}

const rowsByCue = new Map(); // cueId -> [row]
function paintAll(cueId) {
  for (const row of rowsByCue.get(cueId) || []) row._paint();
}

const notes = {
  join: 'A player connects. Compare two rising notes with a double click and a single ping.',
  pickup: 'The instant a car hits an item box. Try tapping several times in a row.',
  roulette: 'The item locks in at 0.88 seconds in both versions.',
  land: 'A car touches down after a jump. Listen for the chassis settling.',
  lap: 'Crossing a checkpoint. Compare the rhythm with the lobby join.',
  banana_slip: 'A banana or oil spill sends the car spinning.',
  drift: 'Switch between tyre textures at the same drift intensity.',
  rocket_fire: 'Switch between jet sounds at the same distance.'
};
const compare = Object.keys(notes);
for (const cue of [...scenes, ...compare.map(id => CUES.find(c => c.id === id)), ...CUES.filter(c => !compare.includes(c.id))]) {
  const card = document.createElement('div');
  card.className = 'card sound-card';

  const head = document.createElement('div');
  head.className = 'card-title';
  const title = document.createElement('span');
  title.textContent = cue.label;
  head.appendChild(title);
  card.appendChild(head);

  const desc = document.createElement('p');
  desc.className = 'sound-desc';
  desc.textContent = notes[cue.id] || cue.desc;
  card.appendChild(desc);

  card.dataset.cue = cue.id;
  const rows = cue.variants.map((v, i) => {
    if (!compare.includes(cue.id) || i) return makeVariantRow(cue, v);
    return makeVariantRow(cue, { ...v, label: 'A · ' + v.label.replace(/^A · /, '') });
  });
  rowsByCue.set(cue.id, rows);
  for (const row of rows) card.appendChild(row);

  const target = cue.play ? document.getElementById('scenes') : compare.includes(cue.id) ? document.getElementById('compare') : grid;
  target.appendChild(card);
}

// ---- header controls ----
const vol = document.getElementById('master-volume');
vol.value = String(Math.round(storedVolume() * 100));
vol.addEventListener('input', () => {
  saveVolumePercent(vol.value);
  if (master) master.gain.setTargetAtTime(vol.value / 100, ctx.currentTime, 0.02);
});

// Export the starred picks as JSON — the bridge from "auditioned in this
// browser" to "baked into DEFAULT_PICKS for every machine".
const copyBtn = document.getElementById('copy-picks');
copyBtn.addEventListener('click', async () => {
  const json = JSON.stringify(picks);
  let ok = false;
  try { await navigator.clipboard.writeText(json); ok = true; }
  catch (_) {
    try {
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (_) { /* leave ok=false */ }
  }
  copyBtn.textContent = ok ? 'Copied ✓' : 'Copy failed';
  setTimeout(() => { copyBtn.textContent = 'Copy picks'; }, 1500);
});

document.getElementById('clear-picks').addEventListener('click', () => {
  for (const k of Object.keys(picks)) delete picks[k];
  savePicks(picks);
  for (const id of rowsByCue.keys()) paintAll(id);
});

// Disconnect scheduled countdown beats too, including a scene still decoding.
const stopCups = cupPreview(audio, stopAll);
function stopAll() {
  stopCups();
  sceneButton = null;
  status.textContent = '';
  for (const cur of running.values()) cur.handle.stop();
  running.clear();
  if (output) {
    const old = output;
    old.gain.setTargetAtTime(0, ctx.currentTime, 0.005);
    setTimeout(() => old.disconnect(), 50);
    output = ctx.createGain();
    output.connect(master);
  }
  for (const btn of document.querySelectorAll('.sound-play.playing')) {
    btn.classList.remove('playing');
  }
}
document.getElementById('stop-sounds').addEventListener('click', stopAll);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') stopAll(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopAll(); });
