const {data,colors,names,cars,cups,stars,choices,icon,image,logo,esc,repeat,toy,island,markRow,circuit,
  btn,circle,action,legal,confetti} = require('./kit');
const {rank} = require('./race');
const {feedback,ask} = require('./feedback');

const stripe='<span class="stripes" aria-hidden="true"><i></i><i></i><i></i></span>';
const backdrop=night=>night?'<div class="curves"></div>':'<div class="checker"></div>';
const pname=ctx=>esc(ctx.state.driver.trim()||names[0]);
const progress=data.boards.progress;
const lock=progress.cups.find(x=>x.locked);
const totalStars=`${progress.stars.earned}/${progress.stars.total}`;
const lockedStars=`${lock.unlockDone}/${lock.unlockNeed}`;
const cross=circle('phone-name','close','Leave this screen');
const gear=circle('settings','settings','Settings');
const infoStars=btn('phone-stars',icon('star')+totalStars,'star-btn','Cup stars');

function player(ctx) {
  return `<span class="player-name" style="--color:${colors[0]}"><strong>P1</strong><b>${pname(ctx)}</b></span>`;
}
function ping(ctx) {
  const wait=ctx.id==='countdown';
  return `<span class="latency">${icon(wait?'signal':'bolt')}${wait?24:16} ms</span>`;
}
function photo(ctx) {
  if(ctx.refined) return `<div class="scene race-photo">${image('welcome-'+ctx.photo,'',data.titles[ctx.photo]+' race')}</div>`;
  return `<div class="scene">${image(ctx.night?'night':'day')}</div>`;
}
function appCard() {
  return `<div class="app-id">${image('app','app-icon')}<div><h2>Paper Balloon Controller</h2><p>Under 5 MB</p></div></div>`;
}
function offer() {
  return `<div class="offer-copy">${appCard()}
    ${action('install','Get the app'+icon('arrow'))}
    ${action('phone-app-nudge','Play in the browser','ghost')}</div>`;
}
function landing(ctx) {
  const selling=ctx.id==='portrait-offer';
  return `<div class="landing ${selling?'selling':''}">
    ${logo(ctx.night)}
    <p>Toy car racing for 1–4 players</p>
    ${selling?`<div class="poster">${photo(ctx)}</div>${offer()}`:
    `<button type="button" class="poster" aria-label="Watch trailer" data-do="tv-trailer">${photo(ctx)}<span>${icon('play')}</span></button>
    <ol>${[['tv','Open on a big screen','Use a TV, laptop or tablet.'],['scan','Scan the QR code','Each phone becomes a controller.'],['wheel','Tilt or tap to steer','Your car accelerates on its own.']].map(([symbol,title,line])=>
      `<li>${icon(symbol)}<div><b>${title}</b><span>${line}</span></div></li>`).join('')}</ol>
    ${action('share',icon('share')+'Send to a big screen')}
    <strong>tinytrack.paperballoon.games</strong>
    ${btn('tv-welcome','Use this phone as the big screen','text-link')}
    <div><a href="mailto:info@paperballoon.games">info@paperballoon.games</a>${legal()}</div>`}
  </div>`;
}
function join(ctx) {
  const off=ctx.id==='app-offer';
  const busy=ctx.id==='name-connecting';
  const nudge=ctx.id==='app-nudge';
  const name=busy?pname(ctx):esc(ctx.state.driver);
  const input=`<div class="join-copy">
    <div class="label">${stripe} Room TEST</div>
    <h2 class="headline">${busy?'Joining…':'Your name'}</h2>
    <input type="text" aria-label="Your name" data-input="driver" autocomplete="off" placeholder="Enter your name" maxlength="${data.nameMax}" value="${name}" ${busy?'disabled':''}>
    ${action('join',busy?'Connecting…':'Join race'+icon('arrow'),'',busy||!name.trim()?'disabled':'')}
    ${nudge?btn('install',image('app')+'Get the app'+icon('right'),'nudge'):''}
  </div>`;
  return `<div class="join">${photo(ctx)}<div class="join-title">${logo(ctx.night)}</div>${off?offer():input}</div>`;
}
function rotate(ctx) {
  return `<div class="rotate">${backdrop(ctx.night)}${logo(ctx.night)}
    <div class="rotation-pic">${miniWheel(ctx,false)}<span>${icon('repeat')}</span></div>
    <h2>Turn your phone sideways</h2>
    <p>Lock rotation once you’re in landscape so the screen stays put when you steer.</p>
  </div>`;
}

function top(ctx,label,race=false) {
  return `<div class="phone-head">
    <div class="identity">${player(ctx)}${!ctx.state.guest?`<span class="hosting">${icon('crown')}Host</span>`:''}</div>
    <h2 class="headline">${label}</h2><div class="phone-keys">${race?infoStars:''}${gear}${cross}</div></div>`;
}
function gauges(i) {
  return `<span class="gauges">${data.ratings[i].map(([name,value])=>`<span class="stat"><span>${name}</span>
    <span class="pips" role="img" aria-label="${name} ${value} of 5">${repeat(5,k=>`<i class="${k<value?'full':''}"></i>`)}</span></span>`).join('')}</span>`;
}
function garage(ctx) {
  const {id,night,state:{car}}=ctx;
  const ready=id==='lobby-waiting', late=id==='lobby-joining', host=id==='lobby-host';
  const tags=['All-rounder','Top speed','Cornering','Heavyweight'];
  const tips=['Balanced for every track.','Quick starts and fast straights.','Tight turns are its speciality.','Hard to push off the road.'];
  const info=late?'You’re in the next race.':ready?'Waiting for Theo to start…':tips[car];
  const click=host?'phone-lobby-race':ready?'phone-guest-pick':'phone-lobby-waiting';
  const button=host?'Select race'+icon('next'):ready?icon('check')+'Ready':'I’m ready'+icon('check');
  return `<div class="garage setup ${ready?'locked-in':''}">
    ${backdrop(night)}${top(ctx,'Choose a car')}
    <div class="car-grid">
      ${night?`<div class="row-key">${data.ratings[0].map(([label])=>`<b>${label}</b>`).join('')}</div>`:''}
      ${cars.map((name,i)=>btn('car:'+i,`<span class="kit-swatch"></span>
        ${car===i?`<span class="picked">${icon(ready?'lock':'check')}</span>`:''}
        ${toy(i,ctx.art)}<strong>${name}</strong>${night?`<small>${tags[i]}</small>`:''}${gauges(i)}`,
        'car-tile paint-'+i,name,`aria-pressed="${car===i}" ${ready?'disabled':''}`)).join('')}
    </div>
    <div class="phone-foot">
      <div class="selection-tip">${icon(late?'clock':ready?'check':'wheel')}${info}</div>
      ${late?'':action(click,button,host?'stepper':ready?'ready':'')}
    </div></div>`;
}
function racePicker(ctx) {
  const {night,id,state:{cup}}=ctx;
  const waiting=id==='lobby-race-waiting';
  const pick=cups[cup];
  const info=waiting?`${icon('clock')}Waiting for Ava to get ready`:pick?
    `<span class="track-key">${pick.tracks.map(circuit).join('')}</span><span>${pick.tracks.length} races</span>`:
    [ 'One race per unlocked cup', data.random+' random races', 'Random races until you stop' ][cup-cups.length];
  const button=(name,i)=>{
    const special=i>=cups.length, selected=i===cup;
    const locked=progress.cups[i]?.locked;
    const photo=!special && (ctx.art==='model'||ctx.art==='platform') && ctx.artwork==='tracks';
    const art=ctx.art==='platform' && ctx.artwork==='models'?'model':ctx.art;
    const graphic=special?icon(['globe','shuffle','endless'][i-cups.length]):
      photo?image('cup-'+cups[i].id,'track-view',name):island(i,art);
    const sub=special?['One per cup','Random draw','Random draw'][i-cups.length]
      :locked?icon('lock')+lockedStars+icon('star'):markRow(stars[i]);
    return btn(locked?'phone-stars':'cup:'+i,`
      ${selected?`<span class="picked">${icon('check')}</span>`:''}
      <span class="mode-art">${graphic}</span>
      <span class="mode-info"><strong>${name}</strong><span>${sub}</span></span>`,
    'mode-tile biome-'+i+(special?' special':'')+(locked?' locked':'')+(photo?' postcard':''),name+(locked?', locked':''),`aria-pressed="${selected}"`);
  };
  const platforms=ctx.art==='platform' && ctx.artwork==='platforms';
  return `<div class="setup choose-race${platforms?' round-cups':''}">${backdrop(night)}${top(ctx,'Choose a race',true)}
    <div class="mode-grid">${choices.map(button).join('')}</div>
    <div class="phone-foot">
      ${action('phone-lobby-host',icon('back')+'Car','ghost')}
      <div class="picked-summary">${info}</div>
      ${action('launch',waiting?'Start race':'Start race'+icon('flag'),'',waiting?'disabled':'')}
    </div>
    <span class="launch-note">All cups free during launch</span>
  </div>`;
}

function starGuide(ctx) {
  return `<div class="star-guide split-page">${backdrop(ctx.night)}
    <section class="prize">${island(4,ctx.art)}<div class="locked-progress">${icon('lock')} Playroom Cup · ${lockedStars} ${icon('star')}</div></section>
    <section class="star-copy">
      <div class="label">${stripe} ${totalStars} collected</div>
      <h2 class="headline">Cup stars</h2>
      <ul>${['Finish the cup','Finish in the top 3','Win the cup'].map((t,i)=>`<li>${markRow(i+1)}${t}</li>`).join('')}</ul>
      <p>Earn one more star to unlock the Playroom Cup.</p>
      ${action('phone-lobby-race','Got it'+icon('check'))}
    </section>
  </div>`;
}

function miniWheel(ctx,buttons) {
  return `<div class="demo-phone ${buttons?'mini-buttons':'leaning'}" aria-hidden="true">
     <span class="demo-name">P1 · ${pname(ctx)}</span>
     <div class="demo-gauge"></div>
     <div class="mini-controls">${buttons?`<span>${icon('left')}</span>`:''}
      <span class="mini-item">${icon('cube')} Item</span>
      ${buttons?`<span>${icon('right')}</span>`:`<span class="mini-stop">${icon('brake')} Brake</span>`}</div>
  </div>`;
}
function options(ctx) {
  const {id, night, state:{buttons,sound,quality}}=ctx;
  const intro=id==='settings-intro', guest=id==='settings-player', noMotion=id==='settings-unsupported';
  const tvOptions=id!=='settings'&&!intro;
  const choose=(key,title,values,val,lock=false)=>`<div class="option"><span>${title}</span>
    <div class="switches">${values.map((text,i)=>btn(
    'option:'+key+':'+(i?'on':'off'),text,'','',`aria-pressed="${Number(val)===i}" ${(lock||key==='buttons'&&!i&&noMotion)?'disabled':''}`)).join('')}</div>
    </div>`;
  const steering=choose('buttons','Steering',[noMotion?'Tilt <small>Unavailable</small>':intro?'Tilt <small>Recommended</small>':'Tilt','Buttons'],buttons);
  const title=intro?'How to drive':'Settings';
  return `<div class="prefs ${intro?'intro':''}">${backdrop(night)}
    <div class="settings-main">
      <h2 class="headline">${title}</h2>
      <div class="settings-stack">${steering}
      ${intro?'':`<div class="setting-cap"><span>${icon('tv')} Big screen</span><strong>${guest?icon('lock')+'Host only':icon('crown')+'Host'}</strong></div>
        ${choose('sound','Sound',['Off','On'],sound,guest)}
        ${tvOptions?choose('quality','Graphics',['Performance','Quality <small>30 fps</small>'],quality,guest):''}`}
      </div>
      ${action('settings-back',intro?'Got it'+icon('check'):'Done'+icon('check'))}
    </div>
    <div class="settings-demo">
      ${miniWheel(ctx,buttons)}
      <h3>${buttons?'Tap left or right to steer':'Tilt your phone to steer'}</h3>
      <dl>
        <div><dt>Item</dt><dd>Tap when lit to use a pickup.</dd></div>
        <div><dt>Brake</dt><dd>${buttons?'Hold both arrows.':'Hold to slow down or stop.'}</dd></div>
        <div><dt>Drift</dt><dd>${buttons?'Hold one arrow and tap the other.':'Tap brake while steering.'}</dd></div>
      </dl>
    </div>
  </div>`;
}
function drive(ctx) {
  const {id,state:{buttons,item}}=ctx;
  const blocked=id==='playing-blocked', grid=id==='countdown';
  const pad=(key,text,glyph)=>btn(key,icon(glyph)+(text?`<strong>${text}</strong>`:''),'pad '+key,
    text||(key==='left'?'Steer left':'Steer right'),key==='item'&&!item?'disabled':'');
  const message=blocked?btn('phone-motion-blocked',icon('alert')+'Tilt is off. Tap to fix.','warn')
    :buttons?'Hold both arrows to brake':'Tilt to steer';
  return `<div class="driving ${buttons?'drive-buttons':'drive-tilt'}" style="--tilt:${grid||blocked?0:buttons?-1:.4}">
    <div class="drive-top">${player(ctx)}
      <div class="phone-keys">${ping(ctx)}${gear}${circle('phone-paused','pause','Pause')}</div></div>
      <div class="steer-center">
        <div class="rail"><i></i><b></b></div>
        <div class="steer-note"><span>${message}</span><b>Braking</b></div>
      </div>
      <div class="pads">${buttons?pad('left','','prev'):''}
        ${pad('item','Item',item?'bolt':'cube')}
        ${buttons?pad('right','','next'):pad('brake','Brake','brake')}
      </div></div>`;
}
function result(ctx) {
  const {id,state:{guest,car},night}=ctx;
  const done=['cup-podium-settled','feedback-sent'].includes(id);
  const during=id==='cup-podium', waiting=id==='finished';
  const pre=id==='intermission'||id==='guest-intermission';
  const title=done?'Beach Cup · Final':during?'Race 4 of 4':pre?'Race 2 of 4':waiting?'Finished':'Race results';
  const place=ctx.together&&done?'2nd':done||waiting||id==='intermission'?'1st':during?'3rd':'2nd';
  const score=done?(ctx.together?data.boards.podium.order[1].points+' pts':'52 pts'):during?'33.0s':id==='intermission'?'28.4s':'31.2s';
  const call=waiting?'Waiting for the other racers…':guest?pre?'Driftwood starts soon':'Waiting for Theo to start a new game…':'';
  const actions=call?`<p>${call}</p>`:pre?`${action('confirm','New game','ghost')}${action('launch','Next race'+icon('next'))}`:action('phone-lobby-host','New game'+icon('next'));
  const prompt=!waiting&&!pre;
  if(ctx.refined&&done) {
    const won=place==='1st';
    return `<div class="personal-result with-ask cup-final ${won?'champion':''}">${backdrop(false)}${confetti(28)}
      ${cross}<div class="outcome">
        <div class="result-meta">${player(ctx)}<span>${title}</span></div>
        <div class="medal">
          <div class="medal-art">${won?image(ctx.flat?'flat-trophy':'trophy','personal-trophy'):''}${toy(car,ctx.art)}</div>
          <div class="personal-place">${rank(place)}<b>${score}</b></div>
        </div>
        <div class="result-actions">${actions}</div></div>
      ${ask(ctx)}${ping(ctx)}</div>`;
  }
  return `<div class="personal-result ${prompt?'with-ask':''}">${backdrop(night)}${place==='1st'?confetti(32):''}
    ${cross}<div class="outcome">
      <div class="result-meta">${player(ctx)}<span>${title}</span></div>
      <div class="result-figure"><div class="result-picture">${done?image('trophy'):toy(car,ctx.art)}</div>
       <div class="result-figures">${rank(place)}<b>${icon(done?'star':'clock')}${score}</b></div>
      </div><div class="result-actions">${actions}</div></div>
    ${prompt?ask(ctx):''}
    ${ping(ctx)}
  </div>`;
}
function overlay(ctx) {
  const {id,state,night}=ctx;
  const paused=id.startsWith('paused');
  const intro=id==='motion-request', blocked=id==='motion-blocked';
  const confirm=id==='leave-cup';
  const links={
    'conn-lost':['offline','Connection lost','Scan the code on the big screen to get your seat back, or try again here.',true],
    'conn-screen-gone':['tv','Waiting for the big screen','We’ll reconnect you when the display is back.'],
    'conn-replaced':['phone','Seat in use','Another tab or device now controls this seat.'],
    'conn-full':['lock','Room full','Wait for a seat to open, then try again.',true],
    'conn-retrying':['wifi','Reconnecting','Attempt 3 of 5'],
    'conn-closed':['flag','Race over','The party has ended. Scan a new code on the big screen to join another race.']
  };
  let title, sub, symbol, actions;
  if (paused) {
    title='Paused'; symbol='pause'; sub=state.guest?'You’re racing with Theo.':'You’re the host.';
    actions=action('resume',icon('play')+'Continue')+(!state.guest?action('confirm','New game','ghost'):'')+action('phone-feedback-leaving','Leave game','ghost quit');
  } else if (intro||blocked) {
    symbol=blocked?'alert':'phone'; title=blocked?'Motion is blocked':'Allow motion';
    sub=blocked?'Reload to let this phone ask for tilt access again.':'Tilt steering needs access to your phone’s motion sensor.';
    actions=action('allow',intro?'Allow motion':'Reload & ask again') +action('settings-back',intro?'Not now':'Got it','ghost');
  } else if (confirm) {
    symbol='alert'; title='Start a new game?';sub='Everyone returns to the lobby and loses this cup’s points.';
    actions=action('cancel','Keep racing','ghost')+action('phone-lobby-host','New game','danger');
  } else {
    const [glyph,head,copy,retry] = links[id];
    symbol=glyph;title=head;sub=copy;
    actions=id==='conn-retrying'?'<div class="loader"><i></i><i></i><i></i></div>':
      (retry?action('try',icon('repeat')+'Try again'):'')+action('phone-name','Exit to start',retry?'ghost':'');
  }
  return `<div class="phone-alert ${paused?'paused':''}">${backdrop(night)}
    <div class="message-art">${paused?toy(state.car,ctx.art):icon(symbol)}</div>
    <div class="message">
      ${paused?player(ctx):''}
      <h2 class="headline">${title}</h2>
      <p>${sub}</p>
      ${blocked?'<div class="fix-note">Still blocked? Check Settings → Apps → Safari → Motion &amp; Orientation Access, then rejoin.</div>':''}
      <div class="message-actions">${actions}</div>
    </div>
  </div>`;
}
function controller(ctx) {
  switch(ctx.id){
    case 'device-choice':case 'portrait-offer':return landing(ctx);
    case 'rotate':return rotate(ctx);
    case 'name':case 'name-connecting':case 'app-nudge':case 'app-offer':return join(ctx);
    case 'lobby-host':case 'guest-pick':case 'lobby-waiting':case 'lobby-joining':return garage(ctx);
    case 'lobby-race':case 'lobby-race-waiting':return racePicker(ctx);
    case 'stars':return starGuide(ctx);
    case 'settings':case 'settings-buttons':case 'settings-player':case 'settings-intro':case 'settings-unsupported':return options(ctx);
    case 'playing':case 'countdown':case 'playing-buttons':case 'playing-blocked':return drive(ctx);
    case 'finished':case 'results':case 'guest-results':case 'intermission':case 'guest-intermission':
    case 'cup-podium':case 'cup-podium-settled':case 'feedback-sent':return result(ctx);
    default: return ctx.id.startsWith('feedback-')?feedback(ctx):overlay(ctx);
  }
}
module.exports={controller};
