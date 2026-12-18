// A single video clock drives both boards. The upper half is the game as
// captured, the lower half the same race with its HUD disabled. The two
// proposals take their labels, angles and items from the same frame log.
const {data,media,icon,image} = require('./kit');
const {tags,hud} = require('./race');
let film, targets=[], request=null, lastIndex=-1, phone;
const {fps,width,height,frames}=data.replay;

function setup() {
  if (film) return;
  film=document.createElement('video');
  film.muted=true;
  film.playsInline=true;
  film.loop=true;
  film.preload='auto';
  film.src=media.replay;
  film.addEventListener('loadeddata',refresh);
  film.addEventListener('seeked',refresh);
  film.addEventListener('play',refresh);
  film.addEventListener('pause',refresh);
  film.addEventListener('error',()=>{
    const label=document.getElementById('clock');
    if(label) label.textContent='Video unavailable';
  });
}
function viewport(ctx,base) {
  const shot=image(base?'tv-replay':'race-replay','photo');
  const layer=base?'':`<div class="movie-chrome">${tags(frames[0],false,ctx.refined)}${frames[0].cells.map(c=>hud(ctx,frames[0],c)).join('')}</div>`;
  return `<div class="movie">${shot}${ctx.tiny?'':`<canvas width="${width}" height="${height}"></canvas>`}${layer}</div>`;
}
function controls(){
  return `<div class="transport"><strong>Riptide · 4 players</strong>
    <button class="tool square" data-ui="play" aria-label="Play replay">${icon('play')}</button>
    <input id="scrub" aria-label="Race replay" type="range" min="0" max="${frames.length-1}" value="0">
    <span id="clock">0.0 s</span>
    <button class="tool square" data-ui="restart" aria-label="Restart replay">${icon('repeat')}</button>
  </div>`;
}
function sync() {
  const slider=document.getElementById('scrub');
  if(!slider) return;
  const btn=document.querySelector('[data-ui="play"]');
  btn.innerHTML=icon(film.paused?'play':'pause');
  btn.setAttribute('aria-label',film.paused?'Play replay':'Pause replay');
}
function paint(time) {
  if(!targets.length||film.readyState<2) return;
  const index=Math.max(0,Math.min(frames.length-1,Math.round(time*fps)));
  if(index===lastIndex) return;
  const frame=frames[index];
  const prev=frames[lastIndex];
  if (phone) {
    const driver=frame.cells[0];
    phone.style.setProperty('--tilt',driver.steer);
    if (!prev || !!prev.cells[0].item!==!!driver.item) {
      const pad=phone.querySelector('.pad.item');
      pad.disabled=!driver.item;
      pad.querySelector('svg').outerHTML=icon(driver.item?'bolt':'cube');
    }
  }
  for (const {canvas,layer,ctx,base} of targets) {
    canvas.drawImage(film,0,base?0:height,width,height,0,0,width,height);
    if(!base) {
      // Only the moving tags and tilt feedback change on every frame.
      // Keep the rest of the DOM intact through long shots.
      layer.querySelectorAll('.rival').forEach(el=>el.remove());
      layer.insertAdjacentHTML('afterbegin',tags(frame,false,ctx.refined));
      const cells=layer.querySelectorAll('.cell');
      frame.cells.forEach((car,i)=>{
        const was=prev?.cells[i];
        if (!was||was.item!==car.item||was.place!==car.place||was.lap!==car.lap) {
          cells[i].outerHTML=hud(ctx,frame,car);
        } else {
          cells[i].querySelector('.steer-rail').style.setProperty('--steer',car.steer);
        }
      });
    }
  }
  lastIndex=index;
  document.getElementById('scrub').value=String(index);
  document.getElementById('clock').textContent=(index/fps).toFixed(1)+' s';
}
function tick(_,meta) {
  request=null;
  if (!targets.length) return;
  paint(meta?.mediaTime??film.currentTime);
  schedule();
}
function schedule(){
  if (request!=null || film.paused||!targets.length) return;
  request=film.requestVideoFrameCallback?film.requestVideoFrameCallback(tick):requestAnimationFrame(tick);
}
function refresh(){
  if (!targets.length) return;
  sync();
  paint(film.currentTime);
  schedule();
}
function mount(){
  const nodes=[...document.querySelectorAll('#boards .movie')];
  phone=document.querySelector('#boards.together .driving');
  targets=[];
  lastIndex=-1;
  if (!nodes.length) {
    if (film) {
      film.pause();
      if(request!=null) {
        if(film.cancelVideoFrameCallback) film.cancelVideoFrameCallback(request);
        else cancelAnimationFrame(request);
        request=null;
      }
    }
    return;
  }
  setup();
  targets=nodes.map(node=>({
    base:!!node.closest('.base'),
    ctx:{id:'replay',night:!!node.closest('.night'),refined:!!node.closest('.refined'),art:node.closest('.grid-art')?'model':node.closest('.flat')?'drawn':'studio'},
    canvas:node.querySelector('canvas').getContext('2d'),
    layer:node.querySelector('.movie-chrome')
  }));
  refresh();
}
function toggle() {
  if (!film) return;
  if(film.paused) film.play().catch(sync);
  else film.pause();
}
function seek(index) {
  if(!film) return;
  film.pause();
  film.currentTime=index/fps;
}
function freeze() {film?.pause();}
module.exports={mount,controls,viewport,seek,toggle,freeze};
