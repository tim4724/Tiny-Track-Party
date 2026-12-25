// What the four phones show: the real controller page (844x390 at dpr 2), one 1688x780 PNG per film frame.
//   node scratch/studio/master/work/finish-d/plates/src/phones.mjs [shot,shot..]     also rewrites plates/telemetry.json for every shot
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser} from '../../../../../../../scripts/lib/capture.mjs';
import {LEN,SHOTS,RACES,BOARDS,SEATS,steps,steer,raw,holds,result} from './plan.mjs';
const ROOT=path.resolve('scratch/studio/master/work/finish-d/plates'),want=process.argv[2]?.split(','),COL=[0,4,2,3],CAR=[1,3,0,2],NAME=['Mia','Theo','Ava','Leo'];
const on=id=>!want||want.includes(id), rnd=x=>+x.toFixed(4);
// ---- the steering, per shot, per film frame. <shot>: what the hands do; raw.<shot>: the race's own number; the bar shows raw through the page's own .05 s easing
const tel={raw:{}},bar={};
for(const id of Object.keys(LEN)){const n=LEN[id],each=fn=>Object.fromEntries(SEATS.map((s,i)=>[s,Array.from({length:n},(_,f)=>rnd(fn(i,f)))]));
 if(RACES[id]){const pl=steps(id);tel[id]=each((i,f)=>steer(id,i,pl[f]));tel.raw[id]=each((i,f)=>raw(id,i,pl[f]));let x=0;
  bar[id]=each((i,f)=>{if(!f){x=0;for(let k=12;k;k--)x+=(raw(id,i,pl[0]-4*k)-x)/3}return x+=(raw(id,i,pl[f])-x)/3})}
 else bar[id]=tel.raw[id]=tel[id]=each(()=>0)}
fs.writeFileSync(path.join(ROOT,'telemetry.json'),JSON.stringify(tel));
fs.writeFileSync(path.join(ROOT,'racetime.json'),JSON.stringify(Object.fromEntries(Object.keys(RACES).filter(i=>LEN[i]).map(i=>[i,steps(i).map(s=>rnd(s/240))]))));
// ---- what each phone does in each shot: frame -> state
function state(id,i,f){const s=SEATS[i],v=bar[id][s][f];
 if(RACES[id]){const pl=steps(id),n=pl[f],used=Array.from({length:9},(_,k)=>n-4*(k+1)).some(m=>holds(id,i,m)&&!holds(id,i,n));   // the pad stays down a moment after the item left
  return{k:'play',v,item:used||holds(id,i,n),down:used,brake:false}}   // the bots tap the brake all the time; no thumb in the room does
 return{k:'result',id}}
async function open(b,port,i){const p=await b.page({viewport:{width:844,height:390},deviceScaleFactor:2,hasTouch:true,isMobile:true});
 await p.route('**/controller/TestHarness.js*',async r=>{const x=await r.fetch();let t=await x.text();const rep=(a,c)=>{if(!t.includes(a))throw new Error('harness moved: '+a);t=t.replaceAll(a,c)};
  rep("['Mia', 'Theo', 'Ava', 'Leo', 'Zoe',","['Mia', 'Max', 'Ava', 'Leo', 'Theo',");
  rep('let carSel = color % window.CAR_MODELS.length;',`let carSel = ${CAR[i]};`); rep('renderCarPicker(color)',`renderCarPicker(${CAR[i]})`);
  rep('amHost: true, liveryOf',`amHost: ${i===0}, liveryOf`); rep('hostPeerIndex: ME, amHost',`hostPeerIndex: ${i===0?'ME':'(window.__hostIdx||101)'}, amHost`);
  rep('syncFeedbackAsk(board, roomState, ME,','((...a) => a)(board, roomState, ME,');   // no survey in the film
  rep('switch (scenario) {','window.__h={showBoard,renderReadyPreview,showDriveHud,setHudName,setUse,setLatency,show,COLORS};switch (scenario) {');
  await r.fulfill({response:x,body:t})});
 // the picked car turns on film time, not on the wall's
 await p.route('**/shared/carThumbs.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replaceAll('performance.now()','(window.__ms||0)').replaceAll('setTimeout(_tick,','(()=>0)(_tick,')+';window.__spin=_tick;'})});
 await p.goto(`http://127.0.0.1:${port}/TEST?scenario=playing&color=${COL[i]}`); await p.waitForFunction(()=>window.__h,null,{polling:50}); await p.evaluate(()=>document.fonts.ready);
 await p.addStyleTag({content:'#name-input{color:#162745!important;-webkit-text-fill-color:#162745!important;opacity:1!important;font-weight:900!important}#steer-fill{transition:none!important}*,*::before,*::after{animation-duration:.001s!important;animation-delay:0s!important;transition:none!important}#latency{display:none!important}#__dark{position:fixed;inset:0;background:#000;z-index:99999;pointer-events:none}'});
 await p.evaluate(()=>{const d=document.createElement('div');d.id='__dark';document.documentElement.append(d)});
 return p}
const PAINT=async({s,i,first})=>{const $=q=>document.getElementById(q),H=window.__h,held=(e,v)=>e.classList.toggle('held',!!v);$('__dark').style.opacity=s.k==='off'?1:1-(s.lit??1);
 const kind=s.k; if(kind!=='off'&&(first||window.__kind!==kind+(s.id||''))){window.__kind=kind+(s.id||'');const go=(await import('/controller/TestHarness.js')).runControllerScenario,c=new URLSearchParams(location.search).get('color')|0;
  if(kind==='play')go({scenario:'playing',color:c}); if(kind==='name')go({scenario:'name',color:c}); if(kind==='host')go({scenario:'lobby-host',color:c}); if(kind==='guest')go({scenario:'lobby-waiting',color:c});
  if(kind==='result'){go({scenario:'results',color:c});const R=s.rows;window.__hostIdx=100+R.findIndex(r=>r.id===0);const COL=[0,4,2,3],free=[1,5,6,7];
   window.__h.showBoard(R.map((r,n)=>({name:r.name,colorIndex:COL[r.id]??free.shift(),ai:typeof r.id==='string',time:r.time,finished:true,racePlace:n+1,me:r.id===i})),{over:true})}
  const seen=()=>[...document.images].filter(m=>m.offsetParent);
  for(let n=0;n<4;n++){window.__pump(40);await new Promise(r=>setTimeout(r,60));for(const m of seen())m.loading='eager';await Promise.all(seen().map(m=>m.decode().catch(()=>{})))}
  if(seen().some(m=>!m.naturalWidth))throw new Error('a picture is missing on '+kind)}
 if(kind==='play'){$('steer-fill').style.transform=`translateX(${s.v*50}%)`;$('action-btn').disabled=!s.item;held($('action-btn'),s.down);held($('brake-btn'),s.brake)}
 if(kind==='name'){const e=$('name-input');if(e.value!==s.text){e.value=s.text;e.dispatchEvent(new Event('input'))}e.focus();held($('join-btn'),s.down)}
 if(kind==='guest'){window.__h.renderReadyPreview(false,s.ready,{name:'Mia',color:window.__h.COLORS[0]},[{name:'x',color:'#000',ready:s.ready}]);held($('ready-btn'),s.down)}
 if(kind==='guest'||kind==='host')await Promise.all([...document.images].filter(m=>m.offsetParent).map(m=>{m.loading='eager';return m.decode().catch(()=>{})}));
 if(kind==='result')held($('newgame-btn'),s.down);
 window.__ms=(window.__ms||0)+1000/60;window.__spin?.();window.__pump(1000/60)};   // one film frame for the picked car's turntable
const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
await Promise.all([0,1].map(async lane=>{for(let i=lane;i<4;i+=2){const p=await open(b,app.port,i);let first=true;
 for(const id of Object.keys(LEN).filter(on).filter(id=>!SHOTS.find(s=>s.id===id).nophones)){const dir=path.join(ROOT,'phone-'+SEATS[i],id);fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir,{recursive:true});
  let last=null,was='';for(let f=0;f<LEN[id];f++){const s=state(id,i,f);if(s.k==='result')s.rows=result(id);const key=JSON.stringify(s),file=path.join(dir,String(f).padStart(5,'0')+'.png');
   if(key===was&&s.k!=='host'&&s.k!=='guest'){fs.copyFileSync(last,file);continue} await p.evaluate(PAINT,{s,i,first});first=false;await p.screenshot({path:file});was=key;last=file}}
 await p.context().close()}}));
await b.close();app.close();console.log('phones',((Date.now()-t0)/1000).toFixed(0)+'s');
