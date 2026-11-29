const el = id => document.getElementById(id);
const pick = el('pick'), view = el('view'), split = el('split'), flicker = el('flicker');
const highlight = el('highlight');
const notes = {
  'driftwood-horizon': '35.75 s. The candidate doubles the spacing between fog samples on the flat outer ground. In this view 29 pixels change by one colour level.',
  'driftwood-hd': '29.35 s. Look at the flat sand in the distance. Across this full-resolution capture, 18 pixels change by more than eight colour levels.',
  'gulch-horizon': '22.95 s. The candidate uses the coarser outer ground. Seven pixels change by one colour level.',
  'glacier-horizon': '25.08 s. The two captures of this player view match pixel for pixel with the coarser outer ground.',
  'glacier-control': '25.08 s. Both scenes use shipping settings. The penguins move differently between these captures despite matching car poses and scenery clocks. This is the control for interpreting moving scenery.',
  'pretzel-sections': '18.68 s. Each road section spans 13 rings instead of 26. Look at the kerbs and painted edges in the distance.'
};
let timer;
function stopFlicker() {
  clearInterval(timer);
  timer = undefined;
  delete view.dataset.side;
  split.disabled = view.hasAttribute('data-highlight');
  flicker.setAttribute('aria-pressed', 'false');
  el('phase').textContent = '';
}
function load() {
  stopFlicker();
  el('base').src = 'frames/' + pick.value + '-base.webp';
  el('delta').src = 'frames/' + pick.value + '-delta.webp';
  view.style.setProperty('--changes', 'url("' + el('delta').src + '")');
  el('note').textContent = notes[pick.value];
}
function position() { view.style.setProperty('--at', split.value + '%'); }
function drag(event) {
  const rect = view.getBoundingClientRect();
  split.value = Math.max(0, Math.min(100, 100 * (event.clientX - rect.left) / rect.width));
  position();
}
view.onpointerdown = event => {
  if (split.disabled) return;
  view.setPointerCapture(event.pointerId);
  drag(event);
};
view.onpointermove = event => { if (view.hasPointerCapture(event.pointerId)) drag(event); };
flicker.onclick = () => {
  if (timer) { stopFlicker(); return; }
  split.disabled = true;
  flicker.setAttribute('aria-pressed', 'true');
  function alternate() {
    view.dataset.side = view.dataset.side === 'before' ? 'after' : 'before';
    el('phase').textContent = view.dataset.side === 'before' ? 'Before' : 'After';
  }
  alternate();
  timer = setInterval(alternate, 800);
};
split.oninput = position;
function setHighlight(on) {
  view.toggleAttribute('data-highlight', on);
  stopFlicker();
  flicker.disabled = on;
  highlight.setAttribute('aria-pressed', String(on));
}
highlight.onclick = () => setHighlight(!view.hasAttribute('data-highlight'));
pick.onchange = load;
const params = new URLSearchParams(location.search);
if (Object.hasOwn(notes, params.get('frame'))) pick.value = params.get('frame');
load();
setHighlight(params.get('highlight') === '1');
