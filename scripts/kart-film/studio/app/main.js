// The page: what is chosen, how it is shown, and where it is kept. The film itself is player.js, the maths timeline.js.
import { makePlan, startState, clipsOf, pickOf, beatRange, segAt, REF_BEAT } from './timeline.js';
import { choiceText, code } from './choice.js';
import { Player } from './player.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const html = (el, s) => { if (el.was !== s) { el.innerHTML = s; el.was = s; } };   // untouched HTML keeps its focus and its running videos
const ICON = { play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>', pause: '<svg viewBox="0 0 24 24"><path d="M8 6v12M16 6v12" stroke-width="4.5"/></svg>' };

const data = await (await fetch('app-data.json', { cache: 'no-store' })).json();
data.problems?.forEach((p) => console.info('studio:', p));
const slotOf = (id) => data.slots.find((s) => s.id === id);
const KEY = data.test ? 'ttp-studio-test' : 'ttp-studio';

// ---- the choice: one plain object, kept in the browser and, with the server, in choice.json ----
let state = { ...startState(data, data.cuts[0]), notes: {}, note: '', saved: 0 }, past = [], future = [], plan;
{
  const kept = [];
  try { kept.push(JSON.parse(localStorage.getItem(KEY))); } catch { /* a private window has none */ }
  if (data.server) kept.push(await (await fetch('api/choice')).json().catch(() => null));
  const best = kept.filter((k) => k?.order).sort((a, b) => b.saved - a.saved)[0];
  if (best) {                                                  // slots may have come or gone since
    const all = data.slots.map((s) => s.id);
    state = { ...state, ...best, order: [...best.order.filter((id) => all.includes(id)), ...all.filter((id) => !best.order.includes(id))] };
  }
}
let sending = Promise.resolve();
function save() {
  state.saved = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* still on screen, and in "Copy my choices" */ }
  const body = JSON.stringify(state);
  if (data.server) sending = sending.then(() => fetch('api/choice', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).then((r) => tellSaved(r.ok), () => tellSaved(false));
}
function tellSaved(ok) {
  $('saved').textContent = !data.server ? 'Your choices stay in this browser. "Copy my choices" is how Claude gets them.'
    : ok ? 'Your choices are saved as you go. Claude can read them.' : 'Your choices could not be saved. Please press "Copy my choices" and send the text to Claude.';
}
tellSaved(true);
// Notes are typed, not clicked: undo leaves them alone.
const film = () => { const { notes, note, saved, ...f } = state; return structuredClone(f); };
function change(edit) {
  past.push(film()); future = []; if (past.length > 200) past.shift();
  edit(state); save(); refresh();
}
// Is the film still the ready-made cut it started from? In whatever order its choices were written down.
const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const untouched = (cut) => { const was = startState(data, cut); return Object.keys(was).every((k) => JSON.stringify(sorted(was[k])) === JSON.stringify(sorted(state[k]))); };
function travel(from, to) { if (!from.length) return; to.push(film()); Object.assign(state, from.pop()); save(); refresh(); }

// ---- the film ----
let chosen = null, songsOpen = false, loopOn = false;   // the list on the right: the clips of the chosen part, or the songs
const failed = (e) => { console.error(e); $('loading').classList.remove('hidden'); $('loading').textContent = 'A part of the film did not load. Press play to try again.'; };
const player = new Player($('canvas'), data, { state: showPlay, time: showTime, failed, first: () => { $('canvas').classList.remove('blank'); $('screen').style.backgroundImage = ''; }, loading: (n, of) => { $('loading').classList.toggle('hidden', n >= of); $('loading').textContent = `Loading the film: ${Math.round(100 * n / of)} %`; } });
const segOf = (id) => plan.segs.find((s) => s.slot === id);
const endOf = (id) => { const s = segOf(id); return s ? (s.f0 + s.n) / 60 : null; };

function refresh() {
  const old = plan, t = player.time(), was = old?.frames ? segAt(old, Math.floor(t * 60)) : null, playing = player.playing || player.starting;
  plan = makePlan(data, state);
  if (!chosen || !slotOf(chosen)) chosen = plan.segs[0]?.slot || state.order[0];
  player.halt(); player.setPlan(plan); player.setMix(plan.mix);
  // Stay at the same place in the same clip, wherever that is now.
  const same = was && segOf(was.slot);
  if (same) player.pos = Math.min((same.f0 + Math.min(same.n - 1, Math.max(0, t * 60 - was.f0))) / 60, plan.seconds);
  setLoop();
  show();
  if (playing) return player.play(player.pos, player.until == null ? null : endOf(chosen));
  const now = plan;
  pictures().then(() => { player.asleep = false; return now === plan && player.load(plan); }).catch(failed);
}
// On a slow line the clips and the music take many seconds: the small pictures come first.
const pictures = () => Promise.all([...$('slots').querySelectorAll('img')].map((i) => i.src).concat([...$('panel').querySelectorAll('video')].map((v) => v.poster))
  .map((src) => { const i = new Image(); i.src = src; return i.decode().catch(() => {}); }));
function setLoop() {
  const i = plan.segs.findIndex((s) => s.slot === chosen);
  if (!loopOn || i < 0) { player.loop = null; return; }
  const a = plan.segs[Math.max(0, i - 1)], b = plan.segs[Math.min(plan.segs.length - 1, i + 1)];
  player.loop = { from: a.f0 / 60, to: (b.f0 + b.n) / 60 };
}
function choose(id, go) {
  chosen = id; songsOpen = false;
  const s = segOf(id); setLoop();
  if (loopOn && player.playing) player.play(player.loop?.from ?? 0);
  else if (go && s && player.playing && player.until != null) player.play(s.f0 / 60, endOf(id));
  else if (go && s) player.seek(s.f0 / 60);
  show();
}
const toggle = () => { if (player.playing || player.starting) { player.pause(); const s = plan.frames && segAt(plan, Math.floor(player.pos * 60)); if (s && !loopOn) chosen = s.slot; show(); } else player.play(); };
function pick(clip) {
  const was = pickOf(data, state, slotOf(clip.slot));
  if (was?.id !== clip.id || state.off.includes(clip.slot)) change((s) => { s.picks[clip.slot] = clip.id; s.off = s.off.filter((x) => x !== clip.slot); });
  const s = segOf(clip.slot);
  if (s) player.play(loopOn ? player.loop.from : s.f0 / 60, loopOn ? null : endOf(clip.slot));   // the chosen clip once, then pause
}

// ---- showing ----
function showPlay() { const on = !!(player.playing || player.starting); html($('play'), on ? ICON.pause : ICON.play); $('play').ariaLabel = on ? 'Pause' : 'Play'; showTime(); }
// While the film plays the strip follows it on a narrow screen, but not under somebody's finger.
let strips = 0;
for (const name of ['pointerdown', 'touchmove', 'wheel']) $('rail').parentElement.addEventListener(name, () => { strips = performance.now() + 4000; }, { passive: true });
function showTime() {
  const t = player.time(); if (player.playing || player.starting) document.body.classList.add('played');
  const text = `${clock(t)} / ${clock(plan.seconds)}`;
  if ($('time').textContent !== text) $('time').textContent = text;
  const s = plan.frames && segAt(plan, Math.floor(t * 60)), el = s && $(`slot-${s.slot}`);
  if (!el) return;
  const x = el.offsetLeft + el.offsetWidth * Math.min(1, (t * 60 - s.f0) / s.n);
  $('head').style.transform = `translateX(${x}px)`;
  const strip = $('rail').parentElement;
  if (player.playing && performance.now() > strips && strip.scrollWidth > strip.clientWidth + 4) strip.scrollLeft = x - strip.clientWidth / 2;
}
const slide = (el) => el.style.setProperty('--at', `${100 * (el.value - el.min) / (el.max - el.min)}%`);
const db = (n) => (n <= -18 ? 'off' : `${n > 0 ? '+' : ''}${n} dB`);

function show() {
  const cut = data.cuts.find((c) => c.id === state.cut), same = !!cut && untouched(cut);
  html($('cuts'), '<span>Start from</span>' + data.cuts.map((c) => `<button class="btn btn--ghost small" data-cut="${esc(c.id)}" aria-pressed="${same && c === cut}" title="${esc(c.about)}">${esc(c.name)}</button>`).join('') + `<span class="about${same ? '' : ' changed'}">${esc(same || !cut ? cut?.about : `Changed. Click "${cut.name}" to go back.`)}</span>`);
  $('undo').disabled = !past.length; $('redo').disabled = !future.length;

  // In film order, what is left out stays visible in its place.
  const ids = [...state.order].sort((a, b) => !!slotOf(a).end - !!slotOf(b).end);
  html($('slots'), ids.map((id) => {
    const slot = slotOf(id), s = segOf(id), clip = pickOf(data, state, slot);
    if (!s) return `<button class="slot out" id="slot-${esc(id)}" data-slot="${esc(id)}" aria-pressed="${id === chosen && !songsOpen}"><b>${esc(slot.title)}</b><small>${clip ? 'Left out' : 'No clip yet'}</small></button>`;
    return `<button class="slot" id="slot-${esc(id)}" data-slot="${esc(id)}" aria-pressed="${id === chosen && !songsOpen}" title="${esc(slot.title)}: ${esc(clip.name)}"><img src="${esc(clip.poster)}" alt=""><b>${esc(slot.title)}</b><small>${(s.n / 60).toFixed(1)} s, ${esc(clip.name)}</small></button>`;
  }).join(''));
  for (const s of plan.segs) $(`slot-${s.slot}`).style.flexGrow = s.n;
  $('rail').style.setProperty('--parts', ids.length);
  if (player.blank !== false && plan.frames) $('screen').style.backgroundImage = `url("${pickOf(data, state, slotOf(segAt(plan, Math.floor(player.pos * 60)).slot)).poster}")`;

  showPanel();
  const song = data.songs.find((x) => x.id === plan.song?.id);
  html($('songs'), `<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"/></svg><b>${esc(song?.title || 'Music')}</b><span>${esc(song?.character)}</span><em>${data.songs.length} songs</em>`);
  $('songs').setAttribute('aria-pressed', songsOpen);
  for (const bus of ['music', 'game']) { $(bus).value = state.mix[bus] <= -60 ? -18 : state.mix[bus]; $(`${bus}-db`).textContent = db(+$(bus).value); slide($(bus)); }
  if (document.activeElement !== $('note')) $('note').value = state.note;
  $('loop').setAttribute('aria-pressed', loopOn);
  showPlay();
}

let panelFor = null, shown = null, noteFor = null;
function showPanel() {
  const slot = slotOf(chosen), clips = clipsOf(data, chosen), s = segOf(chosen), clip = pickOf(data, state, slot), panel = $('panel');
  const list = songsOpen ? 'songs' : chosen, on = songsOpen ? plan.song?.id : s && clip?.id;
  if (panelFor !== list) {
    panelFor = list; shown = null;
    const head = (title, count, goal) => `<div class="head"><h2>${esc(title)} <small>${esc(count)}</small></h2><p class="goal">${esc(goal)}</p></div>`;
    const weak = (x) => (x.weak ? `<p class="weak"><b>Weak:</b> ${esc(x.weak)}</p>` : '');
    panel.innerHTML = songsOpen
      ? `${head('Music', `${data.songs.length} songs`, 'The cuts move to the beat of the song')}<div class="list"><div class="cards songs">${data.songs.map((x, i) => `<button class="clip song" data-song="${esc(x.id)}"><i>${i + 1}</i><span class="text"><b>${esc(x.title)}</b> <em>${esc(x.character)}</em><p>${esc(x.why)}</p>${weak(x)}</span></button>`).join('')}</div></div>`
      : `${head(slot.title, clips.length === 1 ? '1 clip' : `${clips.length} clips`, slot.goal)}<div class="list"><div class="cards" style="--n:${clips.length}">${clips.map((c, i) => `<button class="clip" data-clip="${esc(c.id)}"><span class="shot"><video muted loop playsinline preload="none" poster="${esc(c.poster)}" src="${esc(c.video)}#t=${c.in || 0}"></video><i>${i + 1}</i></span>
        <span class="text"><b>${esc(c.name)}</b> <em>by ${esc(c.by)}</em><p>${esc(c.what)}</p>${weak(c)}</span></button>`).join('') || '<p class="goal">There is no clip for this part yet.</p>'}</div></div>`;
  }
  for (const el of panel.querySelectorAll('.clip')) el.setAttribute('aria-pressed', (el.dataset.song || el.dataset.clip) === on);
  if (on && shown !== on) {                                     // the chosen one is always in sight in its list
    shown = on;
    const cards = panel.querySelector('.cards'), a = cards.getBoundingClientRect(), b = cards.querySelector('[aria-pressed=true]').getBoundingClientRect();
    cards.scrollTop += b.top < a.top ? b.top - a.top : Math.max(0, b.bottom - a.bottom);
  }
  $('part').classList.toggle('away', songsOpen);
  if (noteFor !== chosen) { noteFor = chosen; $('slot-note').value = state.notes[chosen] || ''; $('slot-note').ariaLabel = `Note for this part: ${slot.title}`; }
  const range = clip && beatRange(clip, plan.beat), i = plan.segs.indexOf(s), n = plan.segs.length, off = (x) => (x ? '' : 'disabled');
  html($('tools'), !clip ? '' : !s ? '<button class="btn btn--navy small" data-do="skip">Put it back in</button>' : `
    <span class="pair"><button class="btn btn--ghost small" data-do="shorter" aria-label="Shorter" title="One beat shorter. Other parts may change a little to fit the music." ${off(s.beats > range.lo)}>−</button><span class="len">${(s.n / 60).toFixed(1)} s</span><button class="btn btn--ghost small" data-do="longer" aria-label="Longer" title="One beat longer. Other parts may change a little to fit the music." ${off(s.beats < range.hi)}>+</button></span>
    ${slot.end ? '' : `<span class="pair"><button class="btn btn--ghost small" data-do="earlier" aria-label="Move earlier" title="Earlier in the film" ${off(i > 0)}>←</button><span class="len">Move</span><button class="btn btn--ghost small" data-do="later" aria-label="Move later" title="Later in the film" ${off(i < n - 1 && !slotOf(plan.segs[i + 1].slot).end)}>→</button></span>`}
    ${clip.titles.length ? `<button class="btn btn--ghost small" data-do="text">${state.noText.includes(chosen) ? 'Show text' : 'Hide text'}</button>` : ''}
    <button class="btn btn--ghost small" data-do="skip" ${off(n > 1)}>Leave out</button>`);
}
const pickSong = (id) => { player.until = null; if (id !== plan.song?.id) change((s) => { s.song = id; }); if (!player.playing) player.play(); };

const TOOLS = {
  shorter: () => resize(-1), longer: () => resize(1), earlier: () => move(-1), later: () => move(1),
  text: () => change((s) => { s.noText = s.noText.includes(chosen) ? s.noText.filter((x) => x !== chosen) : [...s.noText, chosen]; }),
  skip: () => change((s) => { s.off = s.off.includes(chosen) ? s.off.filter((x) => x !== chosen) : [...s.off, chosen]; })
};
function resize(by) { const beats = segOf(chosen).beats + by; change((s) => { s.lengths[chosen] = +(beats * plan.beat / REF_BEAT).toFixed(3); s.fixed = [...new Set([...(s.fixed || []), chosen])]; }); }
function move(by) {
  const other = plan.segs[plan.segs.indexOf(segOf(chosen)) + by].slot;
  change((s) => { const o = s.order.filter((x) => x !== chosen); o.splice(o.indexOf(other) + (by > 0 ? 1 : 0), 0, chosen); s.order = o; });
}

// ---- hands ----
document.addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset || {};
  if (d.slot) choose(d.slot, true);
  else if (d.clip) pick(data.clips.find((c) => c.id === d.clip));
  else if (d.do) TOOLS[d.do]();
  else if (d.song) pickSong(d.song);
  else if (d.cut) change((s) => Object.assign(s, startState(data, data.cuts.find((c) => c.id === d.cut))));
});
$('screen').onclick = toggle; $('play').onclick = toggle;
$('undo').onclick = () => travel(past, future); $('redo').onclick = () => travel(future, past);
$('loop').onclick = () => { loopOn = !loopOn; setLoop(); show(); if (loopOn || player.playing) player.play(loopOn && player.loop ? player.loop.from : player.time()); };
const full = () => (document.fullscreenElement ? document.exitFullscreen() : $('screen').requestFullscreen?.());
if ($('screen').requestFullscreen) $('full').onclick = full; else $('full').remove();
$('songs').onclick = () => { songsOpen = !songsOpen; show(); };
$('slot-note').oninput = (e) => { state.notes[chosen] = e.target.value; save(); };
$('note').oninput = (e) => { state.note = e.target.value; save(); };
for (const bus of ['music', 'game']) {
  let before;
  const value = () => (+$(bus).value <= -18 ? -60 : +$(bus).value);
  $(bus).oninput = () => { before ||= film(); state.mix[bus] = value(); plan.mix = { ...state.mix }; player.setMix(state.mix); $(`${bus}-db`).textContent = db(+$(bus).value); slide($(bus)); };
  $(bus).onchange = () => { if (before) { past.push(before); future = []; before = null; } save(); show(); };
}
// Clip cards play while the mouse or the keyboard rests on them. A finger rests on nothing: there a tap plays the clip in the film.
const preview = (e, on) => { if (e.pointerType ? e.pointerType !== 'mouse' : on && !e.target.matches(':focus-visible')) return; const v = e.target.closest?.('.clip')?.querySelector('video'); if (!v || (!on && e.relatedTarget && v.closest('.clip').contains(e.relatedTarget))) return; if (on) v.play().catch(() => {}); else v.pause(); };
for (const [name, on] of [['pointerover', true], ['pointerout', false], ['focusin', true], ['focusout', false]]) $('panel').addEventListener(name, (e) => preview(e, on));

$('track').onpointerdown = (e) => {
  const go = (x) => {
    const at = x - $('rail').getBoundingClientRect().left;
    const s = plan.segs.find((g) => { const el = $(`slot-${g.slot}`); return at < el.offsetLeft + el.offsetWidth + 6; }) || plan.segs.at(-1), el = $(`slot-${s.slot}`);
    player.seek((s.f0 + s.n * Math.max(0, Math.min(0.999, (at - el.offsetLeft) / el.offsetWidth))) / 60); showTime();
  };
  if (!plan.frames) return;
  const resume = player.playing; player.pause();
  $('track').setPointerCapture(e.pointerId); go(e.clientX);
  $('track').onpointermove = (m) => go(m.clientX);
  $('track').onpointerup = $('track').onpointercancel = () => { $('track').onpointermove = $('track').onpointerup = $('track').onpointercancel = null; if (resume) player.play(); };
};
document.addEventListener('keydown', (e) => {
  if (e.target.closest('textarea') || $('sheet').open || e.metaKey || e.ctrlKey || e.altKey) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.target.closest('textarea')) { e.preventDefault(); if (e.shiftKey) travel(future, past); else travel(past, future); }
    return;
  }
  const range = e.target.matches('input[type=range]');
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) toggle(); }
  else if (/^[1-9]$/.test(e.key)) $('panel').querySelectorAll('.clip')[e.key - 1]?.click();
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !range) {
    const ids = [...$('slots').children].map((x) => x.dataset.slot), i = ids.indexOf(chosen) + (e.key === 'ArrowLeft' ? -1 : 1);
    if (ids[i]) { e.preventDefault(); choose(ids[i], true); $(`slot-${ids[i]}`).scrollIntoView({ block: 'nearest', inline: 'center' }); }
  } else if (e.key.toLowerCase() === 'l') $('loop').click();
  else if (e.key.toLowerCase() === 'f' && $('full')) full();
});
// A button that was clicked must not swallow the space bar.
document.addEventListener('keyup', (e) => { if (e.key === ' ' && e.target.closest('button')) e.preventDefault(); });

// ---- the end: a video, or a message ----
const sheet = (s) => { $('sheet-body').innerHTML = s; if (!$('sheet').open) $('sheet').showModal(); };
$('sheet-close').onclick = () => $('sheet').close();
$('sheet').onclose = () => { $('sheet-body').innerHTML = ''; };
$('share').onclick = copyChoices; $('make').onclick = makeVideo;
if (!data.server) { $('make').remove(); $('share').className = 'btn btn--navy'; }
async function makeVideo() {
  player.pause();
  const credit = data.songs.find((s) => s.id === plan.song?.id)?.credit;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  sheet('<h2>Making the video</h2><p id="step">Starting</p><progress id="bar" max="1" value="0"></progress>');
  try {
    let job = await (await fetch('api/render', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) })).json();
    while (job.done < 1 && !job.error) {
      await wait(400);
      job = await (await fetch(`api/render/${job.id}`)).json();
      if (!$('sheet').open) return;
      if ($('bar')) { $('bar').value = job.done; $('step').textContent = job.step; }
    }
    if (job.error) throw new Error(job.error);
    sheet(`<h2>Your video is ready</h2><video controls playsinline src="${esc(job.url)}"></video><a class="btn btn--navy" download href="${esc(job.url)}">Save the video</a><p>${job.seconds.toFixed(1)} seconds. The file is also here:</p><code>${esc(job.file)}</code>${credit ? `<p>Wherever you publish it, this has to stand beside it:</p><code>${esc(credit)}</code>` : ''}`);
  } catch (e) { sheet(`<h2>The video could not be made</h2><p>Your choices are safe. This is what went wrong:</p><code>${esc(e.message)}</code>`); }
}
function copyChoices() {
  player.pause();
  sheet('<h2>Copy my choices</h2><p>Send this text back. The last line holds everything you chose.</p><textarea id="choices" readonly></textarea><div class="row"><button class="btn btn--navy" id="copy">Copy</button><span id="copied" role="status"></span></div>');
  const area = $('choices'); area.value = `${choiceText(data, state)}\n\n${code(state)}`;
  $('copy').onclick = async () => {
    area.select();
    try { await navigator.clipboard.writeText(area.value); $('copied').textContent = 'Copied.'; } catch { $('copied').textContent = document.execCommand('copy') ? 'Copied.' : 'Please copy the marked text yourself.'; }
  };
}

if (!('VideoDecoder' in window)) { $('big').remove(); $('loading').classList.remove('hidden'); $('loading').textContent = 'This browser is too old to play the film. Please open the page in a current Chrome or Safari.'; }
addEventListener('resize', showTime);
player.asleep = true;
refresh();
window.studio = { player, data, get state() { return state; }, get plan() { return plan; } };
