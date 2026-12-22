// What the TV shows, one 1920x1080 JPEG per film frame.  node scripts/film/plates/src/tv.mjs [id,id..] [--scale 2 --out tv-4k]
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser,displayURL,hideChrome,args} from '../../../../scripts/lib/capture.mjs';
import {LEN,RACES,steps} from './plan.mjs'; import {engine} from '../../dusk/engine.mjs';
const DUSK=['a3','a5','d2','d3'];   // the last lap's golden hour, as in the film shots around them
const A=args(process.argv.slice(2)),want=process.argv[2]&&!process.argv[2].startsWith('--')?process.argv[2].split(','):null,scale=Number(A.scale||1),ROOT=path.resolve('scripts/film/plates',A.out||'tv');
const HOST='tinytrack.paperballoon.games';
const CAST=[{id:0,name:'Mia',colorIndex:0,carIndex:1},{id:4,name:'Theo',colorIndex:4,carIndex:3},{id:2,name:'Ava',colorIndex:2,carIndex:0},{id:3,name:'Leo',colorIndex:3,carIndex:2}];
const dirOf=id=>{const d=path.join(ROOT,id);fs.rmSync(d,{recursive:true,force:true});fs.mkdirSync(d,{recursive:true});return d};
const shot=(p,dir,f)=>p.screenshot({path:path.join(dir,String(f).padStart(5,'0')+'.jpg'),type:'jpeg',quality:95});
// The four players in their own cars and colours, on every field and on the podium.
async function recast(p){
 await p.route('**/display/NativeRaceFlow.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function benchField(','function __bench(').replace('return P(fn.previewCupRace(trackId || \'\'));','return null;')+`
export function benchField(t,n,s){const f=__bench(t,n,s);if(n!==4)return f;const CAST=[1,3,0,2],COL=[0,4,2,3],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);const free=[1,5,6,7];f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats;e.colorIndex=COL[e.peerIndex];e.name=['Mia','Theo','Ava','Leo'][e.peerIndex]}else e.colorIndex=free.shift()??e.colorIndex});return f}`})});
 await p.route('**/display/NativeUiModel.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function previewBoard(','function __board(')+`
export function previewBoard(k,t,p,s,i=-1){const b=__board(k,t,p,s,i);if(k!=='podium')return b;const rows=Object.fromEntries(b.order.map(r=>[r.playerId,r])),free=[1,5,6,7];
 const WHO=[[0,'Mia',0,61,15,1,101.39],[1,'Theo',4,57,12,2,101.57],[3,'Leo',3,49,10,3,102.3],[2,'Ava',2,44,8,4,104.25]];
 b.order=[...WHO.map(([id,name,colorIndex,points,gained,racePlace,time])=>({...rows[id],name,colorIndex,points,gained,racePlace,time})),...b.order.filter(r=>r.ai).map(r=>({...r,colorIndex:free.shift()}))];b.hostPeerIndex=1;return b}`})});
}
const built=p=>p.waitForFunction(()=>window.__scene?.sceneBuilt()&&window.__pump,null,{timeout:90000,polling:150});
// one page step of 1/hz s; drawn only when it will be photographed
const STEP=async({hz,n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);await new Promise((ok,no)=>{const t=setTimeout(()=>no(new Error('no frame')),30000);s.onAfterFrame=()=>{s.onAfterFrame=null;clearTimeout(t);ok()};s.start();s.pauseAfterFrame();window.__pump(1000/hz)});if(!s.sceneBuilt())await s._rebuilding}};
const step=(p,hz,n,und=false)=>p.evaluate(STEP,{hz,n,und});
// The same under a paused page clock, where a frame that is still building is simply passed over.
const TICK=async({n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);s.start();s.pauseAfterFrame();window.__pump(1000/120);if(!s.sceneBuilt())await s._rebuilding}};

async function race(p,port,id){
 const s=RACES[id],pl=steps(id),dir=dirOf(id); await recast(p); await engine(p,{dusk:DUSK.includes(id)});
 await p.goto(displayURL(port,{scenario:'racing',players:4,cells:s.cells,track:'tidepool',seed:597,countdown:0,fixedstep:240,dpr:scale})); await built(p);
 await p.waitForFunction(()=>window.__preview&&window.__scene.cars.size>=4); await p.evaluate(()=>document.fonts.ready); await hideChrome(p);
 let at=0; const lead=pl[0]-60; // draw the last quarter second before the shot, so the camera and the HUD have settled
 for(;at<lead;at+=Math.min(1200,lead-at))await step(p,240,Math.min(1200,lead-at),true);
 for(let f=0;f<pl.length;f++){if(pl[f]>at)await step(p,240,pl[f]-at);at=pl[f];await shot(p,dir,f)}
}
async function countdown(p,port){ // 3, 2, 1 a beat per 13 1/3 frames; the frame after the last one is GO
 const dir=dirOf('b5'),n=LEN.b5; await recast(p);
 await p.goto(displayURL(port,{scenario:'chain',intro:0,players:4,cells:4,track:'tidepool',seed:597,fixedstep:240,dpr:scale})); await built(p);
 await p.waitForFunction(()=>window.__preview); await p.evaluate(()=>document.fonts.ready); await hideChrome(p);
 for(let i=0;i<400&&!await p.evaluate(()=>!!document.querySelector('.cd-step.is-now'));i++)await step(p,240,1);
 const total=await p.evaluate(()=>3*240); await step(p,240,8); // let the 3 land
 let at=8;for(let f=0;f<n;f++){const to=8+Math.round((total-14)*f/(n-1));if(to>at)await step(p,240,to-at);at=to;await shot(p,dir,f)}
 console.log('b5 beat at the end:',await p.evaluate(()=>[...document.querySelectorAll('.cd-view:first-child .cd-step')].map(e=>e.textContent+(e.classList.contains('is-now')?'*':'')).join(' ')));
}
async function clocked(p,url){const now=Date.now();await p.clock.install({time:now});await recast(p);await p.goto(url);await built(p);await p.evaluate(()=>document.fonts.ready);await hideChrome(p);await p.clock.pauseAt(now+120000);let clockMs=0,ran=0;
 return async(n=5,und=false)=>{clockMs+=n*1000/120;const ms=Math.round(clockMs)-ran;ran+=ms;await p.clock.runFor(ms);await p.evaluate(TICK,{n,und})}}
async function lobby(p,port){ // b1, b2, b3 are one unbroken evening
 const tick=await clocked(p,displayURL(port,{scenario:'lobby-empty',players:4,track:'tidepool',fixedstep:120,dpr:scale}));
 await p.evaluate(async([host,CAST])=>{const {renderSeats}=await import('/display/lobbySeats.js'),N=await import('/display/Net.js'),{buildQRMatrix}=await import('/shared/qr.js');
  N.renderQR(document.getElementById('qr'),buildQRMatrix('https://'+host));N.renderJoinUrl(document.getElementById('joinurl'),host,null);
  window.__seats=(n,ready)=>renderSeats(document.getElementById('players'),CAST.slice(0,n).map((c,i)=>({...c,host:false,connected:true,ready:ready.includes(i)})));
  window.__join=i=>{const c=CAST[i];window.__lobbyDemo.swapCar(c.id,{colorIndex:c.colorIndex,carIndex:c.carIndex,name:c.name,stats:window.carStats(c.carIndex),player:true})};window.__seats(0,[])},[HOST,CAST]);
 for(let i=0;i<24*9;i++)await tick(5,i<24*8);
 const J={b2:{38:[1,[],0]},b3:{8:[2,[],1],18:[2,[1]],22:[3,[1],2],32:[3,[1,2]],36:[4,[1,2],3],46:[4,[1,2,3]]}};
 for(const id of ['b1','b2','b3']){const dir=dirOf(id);for(let f=0;f<LEN[id];f++){const j=J[id]?.[f];if(j)await p.evaluate(async([n,r,who])=>{if(who!=null){window.__join(who);await window.__scene._rebuilding}window.__seats(n,r)},j);await tick();await shot(p,dir,f)}}
 const txt=await p.evaluate(()=>document.getElementById('lobby').innerText);if(/127\.0|localhost/.test(txt))throw new Error('host leaked');console.log(txt.replace(/\n+/g,' / '));
 if(scale===1)console.log('QR reads',await p.evaluate(async()=>{const c=document.getElementById('qr');try{return (await new BarcodeDetector({formats:['qr_code']}).detect(c))[0]?.rawValue}catch(e){return 'no detector: '+e.message}}));
}
async function podium(p,port){ // e1, e2 and the head of e3 are one unbroken board
 const tick=await clocked(p,displayURL(port,{scenario:'podium',players:4,track:'tidepool',fixedstep:120,dpr:scale}));
 for(let i=0;i<24*30&&!await p.evaluate(()=>!!document.querySelector('#results.is-podium'));i++)await tick(5,true);
 for(let i=0;i<Number(A.lead||4);i++)await tick();
 for(const id of ['e1','e2','e3']){const dir=dirOf(id);for(let f=0;f<LEN[id];f++){
  if(id==='e3'){if(f>26){fs.copyFileSync(path.join(dir,'00026.jpg'),path.join(dir,String(f).padStart(5,'0')+'.jpg'));continue}
   const k=Math.max(0,Math.min(1,(f-15)/11));await p.evaluate(k=>{let w=document.getElementById('__w');if(!w){w=document.createElement('div');w.id='__w';w.style.cssText='position:fixed;inset:0;z-index:99999;background:#fff';document.documentElement.append(w)}w.style.opacity=k},k*k*(3-2*k))}
  await tick();await shot(p,dir,f)}}
 console.log((await p.evaluate(()=>document.getElementById('results').innerText)).replace(/\n+/g,' / '));
}
async function attract(p,port){await engine(p,{dusk:true});const dir=dirOf('e4'),tick=await clocked(p,displayURL(port,{scenario:'lobby-empty',players:4,track:'tidepool',fixedstep:120,dpr:scale}));
 await p.evaluate(CAST=>{for(const c of CAST)window.__lobbyDemo.swapCar(c.id,{colorIndex:c.colorIndex,carIndex:c.carIndex,name:c.name,stats:window.carStats(c.carIndex),player:true})},CAST);
 await p.evaluate(()=>{document.getElementById('lobby').classList.add('hidden');window.dispatchEvent(new Event('resize'))});
 for(let i=0;i<24*16;i++)await tick(5,i<24*15);for(let f=0;f<LEN.e4;f++){await tick();await shot(p,dir,f)}}

const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
const JOBS=[['b1,b2,b3',lobby],['e1,e2,e3',podium],['c8'],['a3'],['d3'],['b5',countdown],['e4',attract],['d2'],['a5'],['c2'],['c4']].filter(([ids])=>want?ids.split(',').some(i=>want.includes(i)):ids!=='c2alt');
await Promise.all([0,1,2].map(async()=>{for(let j;(j=JOBS.shift());){const [ids,fn]=j,t=Date.now(),p=await b.page({viewport:{width:1920,height:1080},deviceScaleFactor:scale});
 try{await (fn?fn(p,app.port):race(p,app.port,ids));console.log(ids,((Date.now()-t)/1000).toFixed(0)+'s')}catch(e){console.log('FAIL',ids,e.stack.slice(0,600));process.exitCode=1}await p.context().close()}}));
await b.close();app.close();console.log('all',((Date.now()-t0)/1000).toFixed(0)+'s');
