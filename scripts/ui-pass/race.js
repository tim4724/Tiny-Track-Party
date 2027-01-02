const {data,cups,colors,names,repeat,image,toy,icon,btn,action,circle,circuit} = require('./kit');

function rank(ordinal) {
  return `<span class="type">${ordinal.slice(0,-2)}<sup>${ordinal.slice(-2)}</sup></span>`;
}
function itemSlot(c) {
  return `<span class="pickup ${c.item?'loaded':'empty-slot'}" aria-label="${c.item||'Empty slot'}">${c.item?data.items[c.item]:icon('cube')}</span>`;
}
function player(c) {
  return `<div class="driver"><span class="driver-no">P${c.color+1}</span><b>${c.name}</b></div>`;
}
function meter(c) {
  const [lap,total]=c.lap.replace('Lap ','').split('/');
  return `<div class="lap"><span>Lap</span><strong>${lap}<small>/${total}</small></strong></div>`;
}
function timing(c) {
  return `<div class="timing">${rank(c.place)}${meter(c)}</div>`;
}
function corners(c, {night,refined,art}, stacked) {
  if (stacked) {
    if(refined) return `<div class="wing personal">${player(c)}${itemSlot(c)}</div>
      <div class="wing stats">${timing(c)}${toy(c.car,art)}</div>`;
    return `<div class="wing personal">${player(c)}${toy(c.car)}</div>
      <div class="wing stats">${timing(c)}${itemSlot(c)}</div>`;
  }
  if (night) return `<div class="instruments">${rank(c.place)}<div>${player(c)}${meter(c)}</div></div>${itemSlot(c)}`;
  return `<div class="instruments">${player(c)}${itemSlot(c)}</div>${timing(c)}`;
}
function finishCard(c) {
  return `<div class="race-card finish-card">
    <div><i class="flag"></i>Finished<i class="flag"></i></div>
    ${rank(c.place)}<strong>${icon('clock')}${c.finished}</strong></div>`;
}
function dropped(c) {
  return `<div class="reclaim">
    <div class="race-card return-code"><div class="qr">${data.codes.rejoin}</div>
    <div class="reclaim-body">${player(c)}<h3>Scan to rejoin</h3><span>Connection lost</span></div></div></div>`;
}
function lights(beat) {
  return `<div class="lights ${beat===3?'go':''}"><strong>${['3','2','1','GO!'][beat]}</strong>
    <div class="lamps">${repeat(3,i=>`<i class="${beat>=i?'lit':''}"></i>`)}</div>
    <span>Race 1 / 4</span></div>`;
}
function hud(ctx,frame,c) {
  const solo=frame.cells.length===1;
  const stacked=frame.cells.length===2;
  const mid=c.reconnect?dropped(c):c.finished?finishCard(c):'';
  const hud=mid?(c.reconnect?'':player(c)):corners(c,ctx,stacked);
  const layout=solo?'solo':stacked?(c.y>0?'dual lower':'dual'):'split';
  return `<div class="cell ${layout}" style="--color:${colors[c.color]};left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%">
    ${hud}${ctx.id==='countdown-4p'?lights(ctx.state.beat):''}
    ${mid||`<div class="steer-rail" style="--steer:${c.steer||0}"><i></i></div>`}
   </div>`;
}

// Re-use the projected anchor of each visible competitor. Stack nearby
// labels upward inside their view so text doesn't overprint another name.
function tags(frame,grid,refined=false) {
  if(grid) return '';
  const used=[];
  return frame.tags.slice().sort((a,b)=>b.y-a.y).map(t=>{
    const car=frame.cells.find(c=>c.name===t.name);
    const cell=frame.cells.find(c=>t.x>c.x && t.x<c.x+c.w && t.y>c.y && t.y<c.y+c.h);
    if(!car||!cell||cell.reconnect||cell.finished) return '';
    const scale=Math.min(1.09,Math.max(.82,t.w/3.6));
    const w=4.4*scale, h=3*scale;
    let x=Math.max(cell.x+w/2+.1,Math.min(cell.x+cell.w-w/2-.1,t.x));
    let y=t.y;
    // The slot and the slant of its edge occupy the upper left fifth
    // of a split picture. Park a competing label just beyond that area
    // with an arrow towards the car. Recheck after each vertical move.
    const split=refined && frame.cells.length>=3;
    for (let i=0;i<=used.length;i++) {
      if(split && y-h<cell.y+.46*cell.h) x=Math.max(x,cell.x+.215*cell.w+w/2);
      const other=used.find(o=>Math.abs(x-o.x)<(o.w+w)/2+.13 && y>=o.y-o.h-.24 && y-h<=o.y+.24);
      if(!other) break;
      y=other.y-other.h-.39;
    }
    if (y-h<cell.y+(split?9.8:7)) return '';
    used.push({x,y,w,h});
    return `<div class="rival${split&&x-t.x>1.3?' toward-left':''}" style="--color:${colors[car.color]};left:${x}%;top:${y}%;font-size:${scale*1.03}cqw;opacity:${t.opacity}">${t.name}</div>`;
  }).join('');
}
function thirdPanel(frame,art) {
  const track=cups[2].tracks[0];
  return `<div class="spare">
    <div class="course-card"><h2>${track.name}</h2><span>Backyard Cup</span>${circuit(track)}</div>
    <div class="positions"><div class="label">Players</div>
    ${frame.cells.slice().sort((a,b)=>parseInt(a.place)-parseInt(b.place)).map(c=>
      `<div style="--color:${colors[c.color]}">${rank(c.place)}<strong>${names[c.color]}</strong>${toy(c.car,art)}</div>`).join('')}</div>
  </div>`;
}
function race(ctx) {
  const frame=data.races[ctx.id];
  const grid=ctx.id==='countdown-4p',paused=ctx.id==='paused';
  const shot=`<div class="race-shot ${grid?'grid-start':''}">${image('race-'+ctx.id,'photo')}
    ${tags(frame,grid,ctx.refined)}
    ${frame.cells.map(c=>hud(ctx,frame,c)).join('')}
    ${frame.cells.length===3?thirdPanel(frame,ctx.art):''}
    ${ctx.id==='race-tools'?`<div class="race-tools">${circle('mute',ctx.state.sound?'sound':'mute',ctx.state.sound?'Mute':'Unmute')}${circle('focus','expand','Expand preview')}${circle('tv-paused','pause','Pause')}</div>`:''}
    ${grid?btn('beat','','next-beat','Advance countdown'):''}</div>`;
  if (paused) return shot+`<div class="interrupt pause">
     <div class="dialog-copy"><div class="symbol">${icon('pause')}</div>
      <h2 class="headline">Paused</h2><p>Beach Cup · Tidepool</p>
      <div class="lineup">${action('tv-racing',icon('play')+'Continue')}${action('tv-lobby-cup','New game','ghost')}</div>
     </div></div>`;
  return shot;
}
module.exports={race,rank,tags,hud};
