// What the phones show: the real controller page (844x390 at dpr 2), one 1688x780 PNG per film frame; the camera's picture before it comes from viewfinder.py.
//   node phones.mjs <id,id..>     also rewrites plates/telemetry.json and plates/taps.json, which the hands in the room follow
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser} from '../../../../../scripts/lib/capture.mjs';
import {LEN,RACES,JOIN,LOBBY,SEATS,steps,steer,raw,holds,taps} from './plan.mjs';
const ROOT=path.resolve('scratch/studio/crew-steer-g/plates'),want=process.argv[2]?.split(',')||[],COL=[0,4,2,3],CAR=[1,3,0,2],NAME=['Mia','Theo','Ava','Leo'];
const rnd=x=>+x.toFixed(4),tel={},bar={},tap=Object.fromEntries(Object.keys(RACES).map(id=>[id,taps(id)]));
for(const id of Object.keys(RACES)){const pl=steps(id),i=RACES[id].seat;tel[id]=pl.map(n=>rnd(steer(id,i,n)));let x=0;for(let k=12;k;k--)x+=(raw(id,i,pl[0]-4*k)-x)/3;bar[id]=pl.map(n=>rnd(x+=(raw(id,i,n)-x)/3))}
fs.writeFileSync(path.join(ROOT,'telemetry.json'),JSON.stringify(tel));fs.writeFileSync(path.join(ROOT,'taps.json'),JSON.stringify(tap));
function state(id,i,f){
 if(RACES[id]){const n=steps(id)[f],used=Array.from({length:9},(_,k)=>n-4*(k+1)).some(m=>holds(id,i,m)&&!holds(id,i,n));return{k:'play',v:bar[id][f],item:used||holds(id,i,n),down:used,brake:!!tap[id]?.some(t=>f>=t.down&&f<t.up)}}
 const J=JOIN[id];if(i!==J.seat)return i?{k:'guest',ready:i<3}:{k:'host'};
 if(f<J.page)return null; if(f<J.in)return{k:'name',text:NAME[i],down:f>=J.press&&f<J.up}; return i?{k:'guest',ready:false}:{k:'host'}}
async function open(b,port,i){const p=await b.page({viewport:{width:844,height:390},deviceScaleFactor:2,hasTouch:true,isMobile:true});
 await p.route('**/controller/TestHarness.js*',async r=>{const x=await r.fetch();let t=await x.text();const rep=(a,c)=>{if(!t.includes(a))throw new Error('harness moved: '+a);t=t.replaceAll(a,c)};
  rep("['Mia', 'Theo', 'Ava', 'Leo', 'Zoe',","['Mia', 'Max', 'Ava', 'Leo', 'Theo',");
  rep('let carSel = color % window.CAR_MODELS.length;',`let carSel = ${CAR[i]};`); rep('renderCarPicker(color)',`renderCarPicker(${CAR[i]})`);
  rep('amHost: true, liveryOf',`amHost: ${i===0}, liveryOf`); rep('hostPeerIndex: ME, amHost',`hostPeerIndex: ${i===0?'ME':'101'}, amHost`);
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
 const kind=s.k; if(kind!=='off'&&(first||window.__kind!==kind)){window.__kind=kind;const go=(await import('/controller/TestHarness.js')).runControllerScenario,c=new URLSearchParams(location.search).get('color')|0;
  if(kind==='play')go({scenario:'playing',color:c}); if(kind==='name')go({scenario:'name',color:c}); if(kind==='host')go({scenario:'lobby-host',color:c}); if(kind==='guest')go({scenario:'lobby-waiting',color:c});
  
  const seen=()=>[...document.images].filter(m=>m.offsetParent);
  for(let n=0;n<4;n++){window.__pump(40);await new Promise(r=>setTimeout(r,60));for(const m of seen())m.loading='eager';await Promise.all(seen().map(m=>m.decode().catch(()=>{})))}
  if(seen().some(m=>!m.naturalWidth))throw new Error('a picture is missing on '+kind)}
 if(kind==='play'){$('steer-fill').style.transform=`translateX(${s.v*50}%)`;$('action-btn').disabled=!s.item;held($('action-btn'),s.down);held($('brake-btn'),s.brake)}
 if(kind==='name'){const e=$('name-input');if(e.value!==s.text){e.value=s.text;e.dispatchEvent(new Event('input'))}e.blur();held($('join-btn'),s.down)}
 if(kind==='guest'){window.__h.renderReadyPreview(false,s.ready,{name:'Mia',color:window.__h.COLORS[0]},[{name:'x',color:'#000',ready:s.ready}]);held($('ready-btn'),s.down)}
 if(kind==='guest'||kind==='host')await Promise.all([...document.images].filter(m=>m.offsetParent).map(m=>{m.loading='eager';return m.decode().catch(()=>{})}));
 window.__ms=(window.__ms||0)+1000/60;window.__spin?.();window.__pump(1000/60)};   // one film frame for the picked car's turntable
const LAST=id=>RACES[id]?LEN[id]:LOBBY[id].frames,app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
const jobs=want.flatMap(id=>(RACES[id]?[RACES[id].seat]:id==='join-b'?[3,0,1,2]:[JOIN[id].seat]).map(i=>[id,i]));
await Promise.all([0,1].map(async()=>{for(let j;(j=jobs.shift());){const [id,i]=j,p=await open(b,app.port,i);let first=true;
  const dir=path.join(ROOT,'phone-'+SEATS[i],id);fs.mkdirSync(dir,{recursive:true});
  // the three who are in already: one still, their picked car does not need to turn
  const n=id==='join-b'&&i<3?1:LAST(id);let last=null,was='';for(let f=0;f<n;f++){const s=state(id,i,f);if(!s)continue;const key=JSON.stringify(s),file=path.join(dir,String(f).padStart(5,'0')+'.png');
   if(key===was&&s.k!=='host'&&s.k!=='guest'){fs.copyFileSync(last,file);continue} await p.evaluate(PAINT,{s,i,first});first=false;await p.screenshot({path:file});was=key;last=file}
 console.log(id,SEATS[i],((Date.now()-t0)/1000).toFixed(0)+'s');await p.context().close()}}));
await b.close();app.close();
