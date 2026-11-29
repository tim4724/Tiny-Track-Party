const el = id => document.getElementById(id);
const video = el('source'), pick = el('pick'), split = el('split'), view = el('view');
const canvas = view.querySelector('canvas'), ctx = canvas.getContext('2d');
const notes = {
  'driftwood-both': 'All four players are visible. Watch the rain in the two upper views and compare the clouds above each player as their cars turn.',
  'glacier-thin': 'Watch the gaps between flakes ahead of the car. The candidate uses half the seeds and refreshes one camera’s visibility list per frame during ordinary driving.',
  'glacier-lens': 'Follow a flake against the hillside as the camera turns. Each camera has a budget of 94 flakes in this race.',
  'driftwood-lens': 'Watch the angle and density of rain against the dark sky. The four-player candidate has 42 streaks per camera.',
  'driftwood-painted': 'Watch the clouds against the horizon as the car turns. The candidate paints them into the sky and rotates it slowly.'
};
let timer, side;

function draw() {
  if (video.readyState < 2) return;
  const w = canvas.width, h = canvas.height;
  const x = side === 'before' ? w : side === 'after' ? 0 : Math.round(w * split.value / 100);
  if (x) ctx.drawImage(video, 0, 0, x, h, 0, 0, x, h);
  if (x < w) ctx.drawImage(video, w + x, 0, w - x, h, x, 0, w - x, h);
}

function showFlicker(on) {
  clearInterval(timer);
  el('line').hidden = split.disabled = on;
  el('flicker').setAttribute('aria-pressed', String(on));
  side = on ? 'before' : undefined;
  const renderSide = () => {
    el('phase').textContent = side === 'before' ? 'Before' : side === 'after' ? 'After' : '';
    draw();
  };
  renderSide();
  if (on) timer = setInterval(() => {
    side = side === 'before' ? 'after' : 'before';
    renderSide();
  }, 650);
}

function position() {
  el('line').style.left = split.value + '%';
  draw();
}
function drag(e) {
  const r = view.getBoundingClientRect();
  split.value = Math.max(0, Math.min(100, 100 * (e.clientX - r.left) / r.width));
  position();
}
view.onpointerdown = e => {
  if (split.disabled || !e.isPrimary || e.button !== 0) return;
  view.setPointerCapture(e.pointerId);
  drag(e);
};
view.onpointermove = e => { if (view.hasPointerCapture(e.pointerId)) drag(e); };
split.oninput = position;
el('flicker').onclick = () => showFlicker(!split.disabled);
el('play').onclick = () => {
  if (video.paused) video.play().catch(e => { el('error').textContent = e.message; });
  else video.pause();
};
video.onplay = () => { el('play').textContent = 'Pause'; };
video.onpause = () => { el('play').textContent = 'Play'; };
video.onloadeddata = () => {
  canvas.width = video.videoWidth / 2;
  canvas.height = video.videoHeight;
  draw();
};
video.onseeked = draw;
video.onerror = () => { el('error').textContent = 'This comparison clip could not be opened.'; };
function nextFrame() {
  draw();
  video.requestVideoFrameCallback(nextFrame);
}
if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(nextFrame);
else video.ontimeupdate = draw;
function load() {
  video.pause();
  el('error').textContent = '';
  showFlicker(false);
  // In the four-camera clip the midpoint falls on the game's own divider.
  split.value = pick.value === 'driftwood-both' ? 25 : 50;
  position();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  el('note').textContent = notes[pick.value];
  video.src = 'clips/' + pick.value + '.mp4';
}
const selection = new URLSearchParams(location.search).get('clip');
if (Object.hasOwn(notes, selection)) pick.value = selection;
pick.onchange = load;
load();
