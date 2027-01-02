const {race} = require("./race");
const {data,media,cups,colors,names,stars,esc,repeat,image,toy,island,icon,logo,markRow,circuit,btn,circle,action,anchor,legal,confetti} = require('./kit');

const bands='<span class="stripes" aria-hidden="true"><i></i><i></i><i></i></span>';
const loading='<span class="loader"><i></i><i></i><i></i></span>';
function scenery({night,refined,photo}) {
  if(refined) return `<div class="scene race-photo">${image('welcome-'+photo,'',data.titles[photo]+' race')}</div>`;
  return `<div class="scene">${night?'<div class="sky-specks"></div>':'<div class="sky-cloud"></div>'}${image(night?'boulevard':'day')}</div>`;
}
function welcome(ctx) {
  const {night}=ctx;
  const title=logo(night);
  const ctas=`<div class="start-actions">${action('tv-lobby-empty','New game'+icon('next'),'start-game')}${action('tv-trailer',icon('play')+'Trailer','ghost watch')}</div>`;
  return `<div class="title-screen">
    ${scenery(ctx)}
    ${night?'':`<div class="cut"></div><div class="cut-stripe"></div><div class="title-track"></div>`}
    <div class="title-copy enter">
      <div class="players">${night?'':bands}1–4 players <i></i> One big screen</div>
      ${title}
      <p>Race toy cars with your phones.</p>
      ${ctas}
    </div>
    ${legal()}
  </div>`;
}
function video({tiny}) {
  const poster=media['race-new-riptide'];
  return `<div class="trailer">${tiny?image('race-new-riptide','photo'):`<video src="${media.trailer}" preload="metadata" playsinline controls poster="${poster}"></video>`}
    ${action('watch',icon('play')+'Play trailer','watch-video')}
    ${circle('return','close','Close trailer')}</div>`;
}
function header(ctx) {
  return `<div class="top-tools">${circle('mute',ctx.state.sound?'sound':'mute',ctx.state.sound?'Mute':'Unmute')}${circle('focus','expand','Expand preview')}${circle('tv-info','info','Information')}</div>`;
}
function ticket(empty,busy) {
  return `<button type="button" class="ticket" data-do="phone-name" aria-label="Preview joining on your phone" ${busy?'disabled':''}>
    <span class="scan">${icon('scan')}${busy?'Opening room':'Scan to join'}</span>
    ${busy?`<span class="qr collecting">${loading}</span>`:`<span class="qr">${data.codes.join}</span>`}
    <span class="stub">${busy?'Getting your code…':`<span class="address">tinytrack.paperballoon.games/</span><strong>TEST</strong>`}</span>
    <span class="hint">${icon('phone')}${empty?'First to join is host':'Use your phone'}</span>
  </button>`;
}
function seats(ctx,empty) {
  const duo=ctx.id==='lobby-duo', host=duo?1:0;
  return `<div class="roster">${repeat(4,i=>{
    const open=empty||(duo&&i>=2);
    const car = i===0 ? ctx.state.car : i;
    const name=esc(i===0&&ctx.state.driver?ctx.state.driver:names[i]);
    const number=`<span class="seat-no">P${i+1}</span>`;
    const inline=ctx.refined&&ctx.lobby==='lineup';
    return `<div class="seat${open?' vacant':''}${host===i?' host':''}" style="--color:${colors[i]}">
      ${inline?'':number}${open?icon('plus'):toy(car,ctx.art)}
      <div class="seat-label">${inline?number:''}<b>${open?'Open':name}</b>
      ${open?'':`<span>${i!==host?icon('check')+'Ready':icon('crown')+'Host'}</span>`}</div></div>`;
  })}</div>`;
}
function shelf(art) {
  const progress=data.boards.progress;
  return `<section class="shelf"><div class="shelf-name"><h3>Cup stars</h3><span>${icon('star')}${progress.stars.earned} / ${progress.stars.total}</span></div>
    ${progress.cups.map((c,i)=>`<div class="tally"><span>${island(i,art)}${c.name.replace(' Cup','')}</span>${c.locked?`<span class="locked">${icon('lock')}${c.unlockDone} / ${c.unlockNeed}</span>`:markRow(stars[i])}</div>`).join('')}</section>`;
}
function series(id,cup,art) {
  const tour = id==='lobby-tour', random=id==='lobby-random';
  const index=id==='lobby-duo'?1:cup;
  const endless=random&&cup===7;
  const name=tour?'World Tour':endless?'Endless Run':random?'Random':cups[index].name;
  const list=tour?cups.map((c,i)=>`<div class="mini ${i===4?'late':''}">${island(i,art)}${i===4?icon('lock'):''}<span>${c.name.replace(' Cup','')}</span></div>`).join('')
    :endless?`<div class="mini infinity">${icon('endless')}<span>Random draw</span></div>`
    :random?repeat(data.random,i=>`<div class="mini"><b>?</b><span>Race ${i+1}</span></div>`)
      :cups[index].tracks.map(t=>`<div class="mini">${circuit(t)}<span>${t.name}</span></div>`).join('');
  return `<div class="series ${tour?'tour':''}">
    <div class="series-top">${tour?icon('globe'):random?icon('shuffle'):island(index,art)}
      <div><h2>${name}</h2><span>${endless?'Race until you stop':(random?data.random:4)+' races'}${tour?' · One per cup':''}</span></div></div>
    <div class="minis">${list}</div>
  </div>`;
}
function lobby(ctx) {
  const {id,night,art}=ctx;
  const busy=id==='lobby-loading', empty=busy||id==='lobby-empty';
  const cup=ctx.together?ctx.state.cup:0;
  const view=id==='lobby-cup'&&cup>0?cups[cup].tracks[0].id:id;
  const demo=id==='lobby-duo'||id==='lobby-random'?'powder':id==='lobby-cup'?cups[cup].tracks[0].id:'tidepool';
  const scene=busy?scenery(ctx):image(ctx.refined?'demo-'+demo:'view-'+view,'photo');
  if(ctx.refined) {
    const count=data.boards.progress.stars;
    const paddock=ctx.lobby==='paddock';
    const starsOpen=ctx.state.showStars&&!empty;
    const starControl=empty?'':btn('progress',starsOpen?icon('close')+'Close':icon('star')+count.earned+'/'+count.total,
      'progress-total',starsOpen?'Hide cup progress':'Show cup progress',`aria-expanded="${starsOpen}"`);
    const tools=`<div class="room-controls">${starControl}${header(ctx)}</div>`;
    const lineup=empty?'':seats(ctx,false);
    const emptyMessage=busy?'Opening room':'Waiting for players';
    const pick=empty?`<div class="waiting">${icon('wheel')}${emptyMessage}</div>`:series(id,cup,art);
    return `<div class="lobby ${ctx.lobby} ${empty?'empty':''} ${starsOpen?'stars-open':''}">
      ${scene}<div class="lobby-tint"></div>${tools}
      <div class="join-rail">
        <div class="lobby-mark">${logo(false,true)}</div>
        ${paddock||!starsOpen?ticket(empty,busy):shelf(art)}
        ${paddock?lineup:''}
      </div>
      <div class="race-plan">${paddock&&starsOpen?shelf(art):pick}</div>
      ${empty?shelf(art):paddock?'':lineup}
    </div>`;
  }
  return `<div class="lobby ${empty?'empty':''}">
    ${scene}<div class="lobby-tint"></div>
    <div class="lobby-mark">${logo(night,true)}</div>${header(ctx)}
    ${ticket(empty,busy)}
    ${empty?'':series(id,cup)}
    ${shelf()}${seats(ctx,empty)}
  </div>`;
}
function display(ctx){
  const {id,night}=ctx;
  switch(id) {
    case 'welcome':return welcome(ctx);
    case 'cover':return `<div class="cover">${logo(night)}${loading}</div>`;
    case 'trailer':return video(ctx);
    case 'info':return info(ctx);
    case 'licenses':return licenses(ctx);
    case 'notice':return notice(ctx);
    case 'results':case 'tally':case 'intermission':return results(ctx);
    case 'podium':return podium(ctx);
    case 'reconnecting':case 'disconnected':return link(ctx);
    default:if(id.startsWith('lobby-')) return lobby(ctx);
  }
  return race(ctx);
}
module.exports={display};

function lace(night) {
  return night?`<div class="curves"></div>`:'<div class="checker"></div>';
}
function link(ctx){
  const lost=ctx.id==='disconnected';
  return `<div class="interrupt connection">${image(ctx.flat?'demo-tidepool':'view-lobby-empty','photo')}
    <div class="dialog-copy">
      <div class="symbol">${icon(lost?'offline':'wifi')}</div>
      <h2 class="headline">${lost?'Disconnected':'Reconnecting'}</h2>
      <p>${lost?'The big screen lost its connection.':'Attempt 3 of 5'}</p>
      ${lost?action('recover',icon('repeat')+'Reconnect'):loading}
    </div></div>`;
}
function info(ctx) {
  return `<div class="legal-page info">${lace(ctx.night)}${circle('tv-lobby-cup','back','Back to lobby')}
    ${logo(ctx.night)}
    <div class="info-tickets">${[['Privacy','privacy','privacy'],['Legal notice','imprint','legal-notice']].map(([label,id,page])=>{
      return `<div class="info-ticket"><h2>${label}</h2><div class="qr">${data.codes[id]}</div><span>paperballoon.games/en/${page}</span></div>`;
    }).join('')}</div>
    ${action('tv-licenses','Licenses'+icon('arrow'))}<small class="version">${esc(data.version)}</small>
  </div>`;
}
function licenses({state,night}) {
  const cat=data.credits[state.section];
  return `<div class="legal-page licenses">${lace(night)}
    <div class="license-title">${circle('return','back','Go back')}<h2 class="headline">Credits &amp; licenses</h2>${logo(night,true)}</div>
    <div class="license-body"><nav>${data.credits.map((c,i)=>btn('category:'+i,esc(c.section)+icon('right'),'','',`aria-pressed="${i===state.section}"`)).join('')}</nav>
      <div class="license-board">
      ${cat.entries.map((entry,i)=>`<div class="credit">
         <div>${entry.url?anchor(entry.url,esc(entry.title)):esc(entry.title)}
         <span>${esc(entry.author||'')}</span></div>
         ${entry.notice||data.terms[entry.license]?btn('license:'+i,esc(entry.license),'pill'):
    entry.license?anchor(entry.licenseUrl,esc(entry.license)):''}</div>`).join('')}
      </div>
    </div>
  </div>`;
}
function notice({state,night}) {
  const entry=data.credits[state.section].entries[state.entry];
  return `<div class="legal-page licenses notice-page">${lace(night)}
    <div class="license-title">${circle('credit-list','back','Back to credits')}
      <h2 class="headline">${esc(entry.title)}</h2><span class="pill">${esc(entry.license)}</span></div>
    <pre class="terms" tabindex="0">${esc(entry.notice||data.terms[entry.license])}</pre>
    </div>`;
}
function scoreRow(row,i,id,art) {
  const points=id==='intermission'||id==='podium';
  return `<li style="--color:${colors[row.colorIndex]}">
    <strong class="row-index">${i+1}</strong>
    ${!row.ai?toy(row.colorIndex,art):'<span class="cpu-label">CPU</span>'}
    <span class="row-name">${esc(row.name)}</span>
    ${id==='tally'?`<span class="earned-points">+${row.gained} ${row.gained===1?'pt':'pts'}</span>`:''}
    <strong class="row-time">${points?row.points:row.time.toFixed(1)}<small>${points?(row.points===1?' pt':' pts'):'s'}</small></strong>
  </li>`;
}
function podiumStep(row,i) {
  return `<div class="step-car place${i+1}" style="--color:${colors[row.colorIndex]}">
     <div class="champ-name">${i===0?icon('crown'):''}${esc(row.name)}</div>
     <div class="rostrum-car">${toy(row.colorIndex)}</div>
     <div class="stand"><b>${i+1}</b><span>${row.points} pts</span></div>
  </div>`;
}
function podium(ctx) {
  const {order,series:s} = data.boards.podium;
  if(ctx.refined) return ceremony(order,s.cupName,ctx);
  return `<div class="podium">${lace(ctx.night)}${confetti(54)}
    <div class="podium-left">
     <div class="cup-banner">${image('trophy')}<div><div class="label">Grand Prix · Final</div><h2 class="headline">${s.cupName}</h2></div></div>
     <div class="winners">${order.slice(0,3).map(podiumStep).join('')}</div>
    </div>
    <div class="podium-right"><ol class="board-list">${order.slice(3).map((r,i)=>scoreRow(r,i+3,ctx.id)).join('')}</ol>
    ${action('tv-lobby-cup','New game'+icon('next'))}</div>
  </div>`;
}
function ceremony(order,cupName,{flat,art}) {
  const first=order[0];
  return `<div class="ceremony">
    <div class="victory-lines" aria-hidden="true"></div>${confetti(76)}
    <div class="victory-head">
      ${image(flat?'flat-trophy':'trophy','prize-cup')}
      <div><p><i class="flag"></i>${esc(cupName)} · Final<i class="flag"></i></p>
        <h2 class="headline">${esc(first.name)} wins!</h2></div>
    </div>
    <div class="platform">
      ${flat?'':image('rostrum','presentation','The top three cars on the podium')}
      ${order.slice(0,3).map((row,i)=>`<div class="place-label finish-${i+1}" style="--color:${colors[row.colorIndex]}">
        ${flat?toy(row.colorIndex,art,i===1):''}
        <b>${i+1}</b><div><strong>${esc(row.name)}</strong><span>${row.points} pts</span></div>
      </div>`).join('')}
    </div>
    <ol class="remaining" start="4">${order.slice(3).map((row,i)=>`<li>
      <b>${i+4}</b><div><strong>${esc(row.name)}${row.ai?'<small>CPU</small>':''}</strong><span>${row.points} pts</span></div>
    </li>`).join('')}</ol>
    ${action('tv-lobby-cup','New game'+icon('next'))}
  </div>`;
}
function results({id,night,art}) {
  const tally=id==='tally', points=id==='intermission';
  const {order,series:s} = data.boards[tally?'intermission':id];
  const rows=order.filter(row=>!row.joining);
  if (tally) rows.sort((a,b)=>a.racePlace-b.racePlace);
  const title=points?'Standings':tally?'Race points':'Race results';
  const heading=s?`${s.cupName} · Race ${s.raceIndex+1} of ${s.raceCount}`:'Tidepool';
  const button=points?action('tv-countdown-4p','Next race'+icon('next')):tally?
    action('tv-intermission','Standings'+icon('arrow')):action('tv-lobby-cup','New game'+icon('next'));
  const leader=rows[0];
  const late=order.find(row=>row.joining);
  return `<div class="results ${id}">${lace(night)}
    <div class="results-lead" style="--color:${colors[leader.colorIndex]}">
      <div class="label">${bands} ${heading}</div>
      <h2 class="headline">${title}</h2>
      <div class="feature-toy">${points?island(0,art):toy(leader.colorIndex,art)}</div>
      <div class="callout">${points?
        `<span>Up next</span><strong>${s.nextTrackName}</strong><b>${icon('clock')}${s.autoAdvanceMs/1000}s</b>`:
        `<i class="flag"></i><strong>${leader.name} wins!</strong><i class="flag"></i>`}</div>
      ${button}
    </div>
    <div class="scores"><ol class="board-list">${rows.map((r,i)=>scoreRow(r,i,id,art)).join('')}</ol>
    ${late?`<div class="late-join">${icon('plus')}${esc(late.name)} joins next race</div>`:''}</div>
  </div>`;
}
