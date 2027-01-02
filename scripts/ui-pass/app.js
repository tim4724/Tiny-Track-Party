const {screens, highlights} = require('./catalog');
const {icon, image, data, esc} = require('./kit');
const {display} = require('./display');
const {controller} = require('./controller');
const replay = require('./replay');
const both = require('./together');
const $ = id=> document.getElementById(id);
const labels = {base:'Current game',pit:'Pit Pass · Platforms',prior:'Pit Pass v4',third:'Pit Pass v3',second:'Pit Pass v2',first:'Pit Pass v1',night:'Night Rally'};
const tabs = {base:'Game',pit:'Pit Pass',prior:'Previous'};
const choices={photo:data.titles,lobby:{lineup:'Lineup',paddock:'Paddock'},artwork:{platforms:'Round platforms',models:'Earlier miniatures',tracks:'Track views'}};
const deviceNames = {tv:'Big screen',phone:'Controller'};
const byId = new Map(screens.map(s=>[s.key,s]));
const params = new URLSearchParams(location.hash.slice(1));
const review=Object.fromEntries(Object.entries(choices).map(([k,options])=>[k,
  Object.hasOwn(options,params.get(k))?params.get(k):Object.keys(options)[0]]));
let screen = byId.get(params.get('screen')) || screens[0];
let theme = Object.hasOwn(labels,params.get('design')) ? params.get('design') : 'pit';
let compare = params.get('with');
if (!Object.hasOwn(labels,compare) || compare === theme) compare = null;
if (!compare && !Object.hasOwn(tabs,theme)) theme='pit';
let linked = params.has('both') && !compare && theme!=='base' && both.index(screen.key)>=0;
let state = initial(screen);
let noticeTimer, activeTimer, sequence, hashTimer;
const held = new Map();

function initial(s) {
  const {id} = s;
  return {car:0, cup:id==='lobby-tour'?5:id==='lobby-random'?6:id==='lobby-duo'?1:0,
    driver:'', buttons:['playing-buttons','settings-buttons','settings-unsupported'].includes(id),
    sound:true, quality:false, section:id==='notice'?data.credits.findIndex(c=>c.section==='Fonts'):0,
    entry:0, beat:0, item:!['countdown','countdown-4p','playing-blocked'].includes(id),
    rating:id==='feedback-leaving'?0:4, controls:'',bots:'',liked:'',disliked:'',field:'liked',
    stats:id!=='feedback-off', leaving:id==='feedback-leaving', previous:'', trailerBack:'tv-welcome',
    guest:['guest-pick','lobby-waiting','lobby-joining','guest-intermission','guest-results','paused-guest','settings-player'].includes(id)};
}
function notify(text) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = false;
  noticeTimer = setTimeout(()=> { $('notice').hidden = true; },2600);
}
function visit(key, carry={}) {
  clearTimeout(sequence);
  if (!byId.has(key)) throw Error('Unknown screen '+key);
  if (both.index(key)<0 || $('library').open) linked=false;
  screen=byId.get(key);
  state={...initial(screen), ...carry};
  if ($('library').open) $('library').close();
  $('notice').hidden = true;
  render();
}
function move(step) {
  if (linked) return jump(both.steps[(both.index(screen.key)+step+both.steps.length)%both.steps.length][0]);
  visit(screens[(screens.indexOf(screen)+step+screens.length)%screens.length].key);
}
function jump(key) {
  if (!linked || both.index(key)<1 || both.index(key)>2) return visit(key);
  const {driver,car,cup,sound,quality,buttons}=state;
  visit(key,{driver,car,cup,sound,quality,buttons});
}
function together() {
  compare=null;
  linked=!linked;
  if (theme==='base'||!Object.hasOwn(tabs,theme)) theme='pit';
  if (!linked) return render();
  const key=both.startingPoint(screen);
  if (key===screen.key) return render();
  jump(key);
}
function pick(design) {
  if (design==='base') linked=false;
  if (design===compare) compare=theme;
  theme=design;
  render();
}
function pair() {
  linked=false;
  if(compare) {
    compare=null;
    if(!Object.hasOwn(tabs,theme))theme='pit';
  }
  else {compare=theme==='pit'?'prior':theme;theme='pit';}
  render();
}
function setFocus(on) {
  document.body.classList.toggle('focus',on);
  render();
}
function tool(key,glyph,label,text='',extra='',attrs='') {
  return `<button type="button" class="tool ${text?'':'square'} ${extra}" data-ui="${key}" title="${label}" aria-label="${label}" ${attrs}>${icon(glyph)}${text}</button>`;
}
function stage(s, design, model, tiny=false) {
  const flat=['pit','prior','third'].includes(design);
  const art={pit:'platform',prior:'model',third:'drawn'}[design]||'studio';
  const ctx={...s,...review,artwork:design==='prior'?'tracks':review.artwork,state:model,night:design==='night',refined:flat||design==='second',
    flat,art,tiny,together:linked&&!tiny};
  const base = design==='base';
  const content=s.id==='replay'?replay.viewport(ctx,base):base?image(s.key,'reference','Current · '+s.title)
    :s.device==='tv'?display(ctx):controller(ctx);
  const classes={pit:'pit refined flat grid-art platforms',prior:'pit refined flat grid-art prior',third:'pit refined flat third',second:'pit refined second',first:'pit first'}[design]||design;
  return `<div class="screen ${s.device} ${classes}${s.portrait?' vertical':''}" data-key="${s.key}" ${tiny?'inert aria-hidden="true"':'aria-label="'+labels[design]+' · '+esc(s.title)+'"'}>
    ${base?content:`<div class="game">${content}</div>`}</div>`;
}
function fit() {
  const boards=$('boards');
  if (!boards) return;
  const horizontal = screen.device==='tv'?16/9:screen.portrait?390/844:844/390;
  const vertical = (compare || linked) && boards.clientWidth/Math.max(1,boards.clientHeight)<(linked?1.52:horizontal);
  boards.style.gridAutoFlow=vertical?'row':'column';
  boards.style.gridAutoRows=vertical?'minmax(0,1fr)':'';
  boards.style.gridTemplateColumns=linked&&!vertical?'minmax(0,1.3fr) minmax(0,1fr)':'';
  boards.style.gridTemplateRows=linked&&vertical?'minmax(0,1.38fr) minmax(0,1fr)':'';
  for (const board of boards.children) {
    const el=board.querySelector('.screen');
    const phone=el.classList.contains('phone');
    const r=phone?(el.classList.contains('vertical')?390/844:844/390):16/9;
    const margin=phone&&!document.body.classList.contains('focus')?12:0;
    const title=board.querySelector(':scope > h2');
    const space=board.clientHeight - (title?title.offsetHeight+10:0) - margin;
    const w=Math.max(1,Math.min(board.clientWidth-margin,space*r));
    el.style.width=w+'px';
    el.style.height=(w/r)+'px';
  }
}
function header() {
  const menu=(side,d)=>`<select aria-label="${side} design" data-side="${side}">${Object.entries(labels).map(([v,name])=>
    `<option value="${v}" ${v===d?'selected':''}>${v==='pit'||v==='base'?tabs[v]:name}</option>`).join('')}</select>`;
  const picker=compare?`<div class="compare-picks">${menu('First',compare)}${icon('compare')}${menu('Second',theme)}</div>`:
    `<div class="seg" role="group" aria-label="Design">${Object.entries(tabs).map(([id,label],i)=>
      `<button type="button" class="${id}" data-ui="${id}" aria-pressed="${theme===id}" title="${label} (${i+1})"><i class="seed ${id}"></i>${label}</button>`).join('')}</div>`;
  $('bar').innerHTML=`<div class="console"><i class="flag"></i>Tiny Track Party <em>UI round 5</em></div>
    ${picker}
    <div class="tools">${tool('together','devices','TV and phone together (T)','<span class="devices-label">TV + phone</span>','',`aria-pressed="${linked}"`)}
    ${tool('compare','compare','Compare (C)','<span class="compare-label">Compare</span>','',`aria-pressed="${!!compare}"`)}
    ${tool('help','info','About the designs and keyboard shortcuts (?)','','help-button')}${tool('focus','expand','Focus on the game (F)')}</div>`;
  $('controls').innerHTML=`<button class="utility" data-ui="all" title="All screens (G)">${icon('grid')}All screens <span>${screens.length}</span></button>
    <nav class="shortcuts" aria-label="Highlights">${(linked?both.steps:highlights).map(([id,label])=>
      `<button data-ui="${id}" aria-current="${screen.key===id}">${id==='tv-replay'?icon('play'):''}${label}</button>`).join('')}</nav>
    <nav class="step" aria-label="Step through screens">${tool('prev','left','Previous screen (←)')}<span>${linked?both.index(screen.key)+1:screens.indexOf(screen)+1} / ${linked?both.steps.length:screens.length}</span>${tool('next','right','Next screen (→)')}</nav>`;
}
function options() {
  if (![theme,compare].some(d=>['pit','prior','third','second'].includes(d))) return '';
  const settings=[];
  if(screen.id==='welcome')settings.push('photo');
  if(screen.key.startsWith('tv-lobby-') || (linked&&both.index(screen.key)<=2))settings.push('lobby');
  if(['phone-lobby-race','phone-lobby-race-waiting'].includes(screen.key) && [theme,compare].includes('pit'))settings.push('artwork');
  return settings.map(setting=>`<label class="review-setting">${{photo:'Photo',lobby:'Lobby',artwork:'Cup art'}[setting]}
    <select data-variant="${setting}">${Object.entries(choices[setting]).map(([value,label])=>
    `<option value="${value}" ${value===review[setting]?'selected':''}>${label}</option>`).join('')}</select></label>`).join('');
}
function boardMarkup() {
  if (!linked) {
    return (compare?[compare,theme]:[theme]).map(d=>`<section class="board" data-design="${d}">
      ${compare?`<h2>${labels[d]}</h2>`:''}${stage(screen,d,state)}</section>`).join('');
  }
  const mate=byId.get(both.companion(screen.key,state.cup));
  const views=screen.device==='tv'?[screen,mate]:[mate,screen];
  return views.map(s=>{
    const mirror=screen.id==='replay'&&s.device==='phone';
    const label=mirror?'Mia’s recorded inputs':deviceNames[s.device];
    return `<section class="board" data-design="${theme}" ${mirror?'inert':''}>
      <h2>${icon(s.device)} ${label}</h2>${stage(s,theme,state)}</section>`;
  }).join('');
}
function render() {
  held.clear();
  const focus=document.body.classList.contains('focus');
  const hash = new URLSearchParams({design:theme,screen:screen.key});
  for (const [k,v] of Object.entries(review)) if(v!==Object.keys(choices[k])[0]) hash.set(k,v);
  if (compare) hash.set('with',compare);
  if (linked) hash.set('both','1');
  // Holding an arrow key can cross WebKit's history update limit.
  clearTimeout(hashTimer);
  if (location.hash.slice(1)!==hash.toString()) {
    hashTimer=setTimeout(()=>history.replaceState(null,'','#'+hash.toString()),140);
  }
  const target=document.activeElement?.dataset;
  const prev = target && (target.do || target.ui);
  const oldDesign=document.activeElement?.closest('.board')?.dataset.design;
  const hadKeyFocus = document.activeElement?.matches(':focus-visible');
  header();
  const note=linked?both.notes[both.index(screen.key)]:
    theme==='pit' && screen.id==='welcome'?'Choose a race photo. Compare shows the previous design.':
    theme==='pit' && screen.key==='phone-lobby-race'?'Each platform features scenery from its cup.':
    theme==='pit' && screen.id==='lobby-cup'?'Try both layouts. Select the star count to see cup progress.':screen.note;
  $('viewer').innerHTML=`<div id="boards" class="${linked?'together':''}">${boardMarkup()}</div>
    ${screen.id==='replay'?replay.controls():`<div class="captions" aria-live="polite">
      <span class="device">${linked?icon('devices')+'TV + phone':icon(screen.device)+deviceNames[screen.device]}</span>
      <strong>${screen.title}</strong>
      ${options()}
      <span class="caption-note">${theme==='base'&&!compare?'Current game capture. Pick a design to try the controls.':note}</span>
    </div>`}${focus?tool('shrink','collapse','Exit focus (Esc)','','','id="shrink"'):''}`;
  fit();
  replay.mount();
  if (prev && hadKeyFocus) {
    const newEl=document.querySelector(`[data-ui="${prev}"], .board[data-design="${oldDesign}"] [data-do="${prev}"]`);
    newEl?.focus({preventScroll:true});
  }
}
function library(device=screen.device) {
  replay.freeze();
  document.querySelectorAll('.board video').forEach(v=>v.pause());
  const modal=$('library');
  const filtered=screens.filter(s=>s.device===device);
  const sections=[...new Set(filtered.map(s=>s.chapter))];
  modal.innerHTML=`<div class="panel-top library-head"><h2>All screens</h2>
   <div class="screen-tabs">${Object.keys(deviceNames).map(kind=>`<button data-ui="list-${kind}" aria-pressed="${device===kind}">${icon(kind)}${deviceNames[kind]} · ${screens.filter(s=>s.device===kind).length}</button>`).join('')}</div>
   ${tool('close','close','Close')}</div>
   <nav class="library-nav">${sections.map((s,i)=>`<button data-ui="jump-${i}">${s}</button>`).join('')}</nav>
   <div class="panels">${sections.map((section,i)=>`<h3 id="chapter-${i}">${section}</h3>
   <div class="tiles">${filtered.filter(s=>s.chapter===section).map(s=>
     `<div class="tile" data-slot="${s.key}"><div class="thumb">${stage(s,theme,initial(s),true)}</div>
       <button class="tile-label" data-ui="${s.key}" aria-current="${s===screen}">${s.title}</button></div>`).join('')}</div>`).join('')}</div>`;
  if (!modal.open) modal.showModal();
  modal.querySelector('[aria-current=true]')?.closest('.tile')?.scrollIntoView({block:'center'});
}
function help() {
  replay.freeze();
  document.querySelectorAll('.board video').forEach(v=>v.pause());
  $('help').innerHTML=`<div class="panel-top"><h2>Pit Pass</h2>${tool('close','close','Close')}</div>
   <div class="help-body"><p><strong>Pit Pass</strong> features the game's scenery on five round platforms. Use Cup art to compare them with the earlier miniatures or track views. Lobby switches layouts and Photo changes the title image.</p>
   <p><strong>Previous</strong> opens the fourth round with track views. Compare includes the earlier versions, Night Rally and the current game.</p>
   <p><strong>Game</strong> shows captures from this checkout and the TV info shot. The replay uses the same recorded race in every design.</p>
   <p>These are interactive layout studies. Room codes, driving and feedback are simulated. No data leaves this preview. External links open only when selected.</p>
   <div class="about-keys"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> Game · Pit Pass · Previous</div>
   <div class="about-keys"><kbd>←</kbd><kbd>→</kbd> Previous and next screen</div>
   <div class="about-keys"><kbd>G</kbd> All screens <kbd>C</kbd> Compare</div>
   <div class="about-keys"><kbd>T</kbd> TV and phone together</div>
   <div class="about-keys"><kbd>F</kbd> Focus <kbd>Esc</kbd> Close</div></div>`;
  $('help').showModal();
}
function ui(key) {
  if (byId.has(key)) return jump(key);
  if (Object.hasOwn(labels,key)) return pick(key);
  if (key.startsWith('list-')) return library(key.slice(5));
  if (key.startsWith('jump-')) return $('chapter-'+key.slice(5)).scrollIntoView({block:'start'});
  if (key==='all') return library();
  if (key==='help') return help();
  if (key==='close') return document.querySelector('dialog[open]')?.close();
  if (key==='compare') return pair();
  if (key==='together') return together();
  if (key==='play') return replay.toggle();
  if (key==='restart') return replay.seek(0);
  if (key==='prev'||key==='next') return move(key==='next'?1:-1);
  if (key==='focus'||key==='shrink') return setFocus(key==='focus');
}
document.addEventListener('keydown',e=>{
  if (e.altKey||e.ctrlKey||e.metaKey||e.target.matches('input,textarea,select,video')) return;
  if (document.querySelector('dialog[open]')) return;
  if(e.key==='Escape'&&state.showStars){
    state.showStars=false;
    render();
    return;
  }
  if (e.key==='t') {ui('together');return;}
  if (screen.id==='replay'&&e.key===' '&&!e.target.matches('button')) {
    e.preventDefault();replay.toggle();return;
  }
  const keys={ArrowLeft:'prev',ArrowRight:'next',1:'base',2:'pit',3:'prior',g:'all',c:'compare',f:document.body.classList.contains('focus')?'shrink':'focus','?':'help',Escape:'shrink'};
  const key=keys[e.key];
  if (key) { e.preventDefault(); ui(key); }
});
for (const modal of document.querySelectorAll('dialog')) {
  modal.addEventListener('close',()=>modal.replaceChildren());
  modal.addEventListener('click',e=>{ if(e.target===modal) modal.close(); });
}
document.addEventListener('pointermove',()=>{
  if (!document.body.classList.contains('focus')) return;
  document.body.classList.add('active');
  clearTimeout(activeTimer);
  activeTimer=setTimeout(()=>document.body.classList.remove('active'),1450);
});
new ResizeObserver(fit).observe($('viewer'));
function decide(key) {
  const [cmd,arg] = key.split(':');
  const current=screen.key;
  const {driver,car,cup,sound,quality,buttons,guest,previous,stats,field,leaving} = state;
  const setup={driver,car,cup,sound,quality,buttons,guest};
  const answers={rating:state.rating,controls:state.controls,bots:state.bots,liked:state.liked,
    disliked:state.disliked,field,stats,leaving,previous:state.previous};
  function next(id,add={}) { visit(id,{...setup,...add}); }
  function change(change) { Object.assign(state,change); render(); }
  if (byId.has(key)) {
    if (key==='tv-trailer'||key==='tv-licenses') {
      next(key,{trailerBack:current});
      if (key==='tv-trailer'&&!compare) watchTrailer();
      return;
    }
    if (key==='phone-name') return visit(key);
    if (key==='phone-motion-blocked') return next(key,{previous:current});
    if (key==='phone-lobby-host') return next(key,{guest:false});
    if (key==='phone-feedback-leaving') return next(key,{leaving:true,rating:0});
    return next(key);
  }
  switch(cmd) {
    case 'progress': return change({showStars:!state.showStars});
    case 'mute': return change({sound:!sound});
    case 'focus': return setFocus(!document.body.classList.contains('focus'));
    case 'install': return notify('Preview only · The app store would open here.');
    case 'share': return notify('Preview only · Your phone’s share sheet would open here.');
    case 'allow': return notify('Preview only · The browser would ask for motion access.');
    case 'return': return next(state.trailerBack);
    case 'join': {
      if (!driver.trim()) return;
      next('phone-name-connecting');
      sequence=setTimeout(()=>next('phone-settings-intro'),720);
      return;
    }
    case 'beat': {
      if (state.beat===3) return visit('tv-new-powder');
      return change({beat:state.beat+1});
    }
    case 'car': return change({car:+arg});
    case 'cup': return change({cup:+arg});
    case 'launch': {
      if (linked) {
        visit('tv-replay');
        replay.seek(0);
        replay.toggle();
        return;
      }
      next('phone-countdown');
      sequence=setTimeout(()=>next(buttons?'phone-playing-buttons':'phone-playing'),1100);
      return;
    }
    case 'settings': return next(guest?'phone-settings-player':buttons?'phone-settings-buttons':'phone-settings',{previous:current});
    case 'option': return change({[arg]:key.endsWith(':on')});
    case 'settings-back': {
      const back = previous?.startsWith('phone-playing') ? (buttons?'phone-playing-buttons':'phone-playing') :
        previous || (guest?'phone-guest-pick':'phone-lobby-host');
      return next(back);
    }
    case 'resume': return next(buttons?'phone-playing-buttons':'phone-playing');
    case 'confirm': return next('phone-leave-cup',{previous:current});
    case 'cancel': return next(previous||'phone-intermission');
    case 'rating': return next('phone-feedback-form',{...answers,rating:+arg,previous:current});
    case 'answer': return change({[arg]:arg!=='rating'&&state[arg]===key.split(':')[2]?'':key.split(':')[2]});
    case 'stats': return change({stats:!stats});
    case 'details': return next(stats?'phone-feedback-whats-sent':'phone-feedback-off', answers);
    case 'write': return next('phone-feedback-typing',{...answers,field:arg});
    case 'form': return next(leaving?'phone-feedback-leaving':'phone-feedback-form',answers);
    case 'dismiss': return leaving?visit('phone-name'):next(previous||'phone-cup-podium-settled',answers);
    case 'thanks': return next('phone-feedback-thanks',{leaving});
    case 'done': return leaving?visit('phone-name'):next('phone-feedback-sent');
    case 'category': return change({section:+arg});
    case 'license': return next('tv-notice',{section:state.section,entry:+arg,trailerBack:state.trailerBack});
    case 'credit-list': return next('tv-licenses',{section:state.section,trailerBack:state.trailerBack});
    case 'try': {
      next('phone-conn-retrying');
      sequence=setTimeout(()=>next(buttons?'phone-playing-buttons':'phone-playing'),1100);
      return;
    }
    case 'recover': {
      visit('tv-reconnecting');
      sequence=setTimeout(()=>visit('tv-lobby-empty'),1100);
      return;
    }
    case 'item': return change({item:false});
    case 'left': case 'right': case 'brake': return;
    default: throw Error('Unhandled demo action '+key);
  }
}
function watchTrailer(button=document.querySelector('.board .watch-video')) {
  const chosen=button?.closest('.trailer')?.querySelector('video');
  if (!chosen) return;
  for (const video of document.querySelectorAll('.board video')) if (video!==chosen) video.pause();
  chosen.play().then(()=>{button.hidden=true;}).catch(err=>{
    if (err.name!=='AbortError') notify('Use the player controls to start the trailer.');
  });
}
document.addEventListener('click',e=>{
  if (e.target.closest('.board .movie')) return replay.toggle();
  const el=e.target.closest('[data-ui],[data-do],[data-slot]');
  if (!el || el.disabled) return;
  if (el.dataset.do==='watch') return watchTrailer(el);
  if (el.dataset.ui||el.dataset.slot) ui(el.dataset.ui||el.dataset.slot);
  else decide(el.dataset.do);
});
document.addEventListener('play',e=>{
  if (e.target.closest?.('.trailer')) e.target.closest('.trailer').querySelector('.watch-video').hidden=true;
},true);
document.addEventListener('input',e=>{
  const box=e.target;
  if (box.id==='scrub') return replay.seek(Number(box.value));
  const name=box.dataset.input;
  if (!name) return;
  state[name]=box.value;
  for (const other of document.querySelectorAll(`.board [data-input="${name}"]`)) {
    if (other!==box) other.value=box.value;
  }
  if (name==='driver') {
    for (const b of document.querySelectorAll('[data-do="join"]')) b.disabled=!state.driver.trim();
  } else {
    for (const label of document.querySelectorAll('.characters')) label.textContent=box.value.length+' / '+box.maxLength;
  }
});
document.addEventListener('change',e=>{
  const variant=e.target.dataset.variant;
  if (variant) {
    review[variant]=e.target.value;
    render();
    document.querySelector(`[data-variant="${variant}"]`)?.focus({preventScroll:true});
    return;
  }
  const side=e.target.dataset.side;
  if(!side) return;
  const id=e.target.value;
  if(side==='First'){
    if(theme===id) theme=compare;
    compare=id;
  } else {
    if(compare===id) compare=theme;
    theme=id;
  }
  render();
  document.querySelector(`[data-side="${side}"]`)?.focus();
});
document.addEventListener('keydown',e=>{
  if (e.key==='Enter' && e.target.dataset.input==='driver') decide('join');
});
function paintPads(){
  const pressed=[...held.values()];
  const l=pressed.includes('left'), r=pressed.includes('right');
  for(const pad of document.querySelectorAll('.board .pad')) {
    pad.classList.toggle('held',pressed.includes(pad.dataset.do));
  }
  for(const hud of document.querySelectorAll('.board .driving')) {
    hud.style.setProperty('--tilt',l===r?'0':l?'-1':'1');
    hud.classList.toggle('braking',(l&&r)||pressed.includes('brake'));
  }
}
document.addEventListener('pointerdown',e=>{
  const pad=e.target.closest('.board .pad:not([disabled])');
  if (!pad) return;
  held.set(e.pointerId,pad.dataset.do);
  pad.setPointerCapture(e.pointerId);
  paintPads();
});
for (const type of ['pointerup','pointercancel','lostpointercapture']) document.addEventListener(type,e=>{
  if (held.delete(e.pointerId)) paintPads();
});
window.addEventListener('blur',()=>{ if (held.size) {held.clear();paintPads();} });
render();
