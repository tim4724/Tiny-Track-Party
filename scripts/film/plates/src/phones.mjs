// What the four phones show: the real controller page (844x390 at dpr 2), one 1688x780 PNG per film frame.
//   node scripts/film/plates/src/phones.mjs [shot,shot..]     also rewrites plates/telemetry.json for every shot
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser} from '../../../../scripts/lib/capture.mjs';
import {LEN,RACES,SEATS,steps,steer,holds,brakes} from './plan.mjs';
const ROOT=path.resolve('scripts/film/plates'),want=process.argv[2]?.split(','),COL=[0,4,2,3],CAR=[1,3,0,2],NAME=['Mia','Theo','Ava','Leo'];
const on=id=>!want||want.includes(id), rnd=x=>+x.toFixed(4);
// ---- the steering, per shot, per film frame: the bar on the glass and the tilt of the hand are the same number
const tel={};
for(const id of Object.keys(LEN)){const n=LEN[id];
 if(RACES[id]){const pl=steps(id);tel[id]=Object.fromEntries(SEATS.map((s,i)=>[s,pl.map(k=>rnd(steer(i,k)))]));}
 else tel[id]=Object.fromEntries(SEATS.map((s,i)=>[s,Array.from({length:n},(_,f)=>id==='b5'?rnd(.05*Math.sin(f/7+i*1.9)+.025*Math.sin(f/3.1+i)):0)]));}  // on the grid: hands that are not quite still
fs.writeFileSync(path.join(ROOT,'telemetry.json'),JSON.stringify(tel));
fs.writeFileSync(path.join(ROOT,'racetime.json'),JSON.stringify(Object.fromEntries(Object.keys(RACES).filter(i=>LEN[i]).map(i=>[i,steps(i).map(s=>rnd(s/240))]))));
// ---- what each phone does in each shot: frame -> state
const ITEM={d3:{press:[8,13]}};                       // the tap: down on 8, up on 14, and by then the slot is empty
const JOIN={b2:{mia:38},b3:{theo:8,ava:22,leo:36}},READY={theo:18,ava:32,leo:46};
function state(id,i,f){const s=SEATS[i],v=tel[id][s][f];
 if(RACES[id]){const n=steps(id)[f],p=i===0&&ITEM[id]?.press,used=!p&&[1,2,3,4].some(k=>f>=k&&holds(i,steps(id)[f-k])&&!holds(i,n));
  const down=p?f>=p[0]&&f<=p[1]:used;return{k:'play',v,item:down||holds(i,n),down,brake:brakes(i,n)}}
 if(id==='b5')return{k:'play',v,item:false,down:false,brake:false};
 if(id==='b1')return{k:'off'};
 if(id==='b2'){if(i)return{k:'off'};if(f<4)return{k:'off'};const w=Math.min(1,(f-3)/5);
  return f<38?{k:'name',text:'Mia'.slice(0,f<14?0:f<19?1:f<24?2:3),down:f>=34,lit:w}:{k:'host'}}
 if(id==='b3'){if(!i)return{k:'host'};const j=JOIN.b3[s];return f<j?{k:'name',text:NAME[i],down:f>=j-4,lit:1}:{k:'guest',ready:f>=READY[s],down:f>=READY[s]-1&&f<READY[s]+2}}
 if(id==='e1')return{k:'result'}; if(id==='e2')return{k:'result',down:i===1&&f>=26&&f<=32};
 return i===1?{k:'host'}:{k:'result'}}                // e3, e4: Theo asked for a new game; his phone is back on the cars
async function open(b,port,i){const p=await b.page({viewport:{width:844,height:390},deviceScaleFactor:2,hasTouch:true,isMobile:true});
 await p.route('**/controller/TestHarness.js*',async r=>{const x=await r.fetch();let t=await x.text();const rep=(a,c)=>{if(!t.includes(a))throw new Error('harness moved: '+a);t=t.replaceAll(a,c)};
  rep("['Mia', 'Theo', 'Ava', 'Leo', 'Zoe',","['Mia', 'Max', 'Ava', 'Leo', 'Theo',");
  rep('let carSel = color % window.CAR_MODELS.length;',`let carSel = ${CAR[i]};`); rep('renderCarPicker(color)',`renderCarPicker(${CAR[i]})`);
  rep('amHost: true, liveryOf',`amHost: ${i===1}, liveryOf`); rep('hostPeerIndex: ME, amHost',`hostPeerIndex: ${i===1?'ME':'101'}, amHost`);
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
  if(kind==='result'){go({scenario:'results',color:c});const R=[['Mia',0,101.39],['Theo',4,101.57],['Leo',3,102.3],['Ava',2,104.25]],me=['Mia','Theo','Ava','Leo'][i];
   const rows=R.map(([name,colorIndex,time],n)=>({name,colorIndex,time,racePlace:n+1,me:name===me}));
   // the board gives this phone id 1 and everyone else 100 + place; the others wait on Theo (101)
   window.__h.showBoard(rows,{over:true})}
  const seen=()=>[...document.images].filter(m=>m.offsetParent);
  for(let n=0;n<4;n++){window.__pump(40);await new Promise(r=>setTimeout(r,60));for(const m of seen())m.loading='eager';await Promise.all(seen().map(m=>m.decode().catch(()=>{})))}
  if(seen().some(m=>!m.naturalWidth))throw new Error('a picture is missing on '+kind)}
 if(kind==='play'){$('steer-fill').style.transform=`translateX(${s.v*50}%)`;$('action-btn').disabled=!s.item;held($('action-btn'),s.down);held($('brake-btn'),s.brake)}
 if(kind==='name'){const e=$('name-input');if(e.value!==s.text){e.value=s.text;e.dispatchEvent(new Event('input'))}e.focus();held($('join-btn'),s.down)}
 if(kind==='guest'){window.__h.renderReadyPreview(false,s.ready,{name:'Mia',color:window.__h.COLORS[0]},[{name:'x',color:'#000',ready:s.ready}]);held($('ready-btn'),s.down)}
 if(kind==='guest'||kind==='host')await Promise.all([...document.images].filter(m=>m.offsetParent).map(m=>{m.loading='eager';return m.decode().catch(()=>{})}));
 if(kind==='result')held($('newgame-btn'),s.down);
 window.__ms=(window.__ms||0)+1000/24;window.__spin?.();window.__pump(1000/24)};   // one film frame for the picked car's turntable
const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
await Promise.all([0,1].map(async lane=>{for(let i=lane;i<4;i+=2){const p=await open(b,app.port,i);let first=true;
 for(const id of ['a3','b1','b3','c8','d3','a5','b2','b5','c2','c4','d2','e1','e2','e3','e4'].filter(on)){const dir=path.join(ROOT,'phone-'+SEATS[i],id);fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir,{recursive:true});
  let last=null,was='';for(let f=0;f<LEN[id];f++){const s=state(id,i,f),key=JSON.stringify(s),file=path.join(dir,String(f).padStart(5,'0')+'.png');
   if(key===was&&s.k!=='host'&&s.k!=='guest'){fs.copyFileSync(last,file);continue} await p.evaluate(PAINT,{s,i,first});first=false;await p.screenshot({path:file});was=key;last=file}}
 await p.context().close()}}));
await b.close();app.close();console.log('phones',((Date.now()-t0)/1000).toFixed(0)+'s');
