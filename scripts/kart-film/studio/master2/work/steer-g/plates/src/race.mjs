// The race pictures on the TV, one 1920x1080 JPEG per film frame.  node race.mjs <id,id..> [--every n --out draft]
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser,displayURL,hideChrome,args} from '../../../../../../../scripts/lib/capture.mjs';
import {RACES,steps} from './plan.mjs';
const A=args(process.argv.slice(3)),want=process.argv[2].split(','),every=Number(A.every||1),ROOT=path.resolve('scratch/studio/master2/work/steer-g/plates',A.out||'tv'),SC=Number(A.scale||2),FROM=Number(A.from||0),TO=Number(A.to||1e9);
const shot=(p,dir,f)=>p.screenshot({path:path.join(dir,String(f).padStart(5,'0')+'.jpg'),type:'jpeg',quality:97});
// The four players in their own cars and colours, on every field and on the podium.
async function recast(p){
 await p.route('**/display/NativeRaceFlow.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function benchField(','function __bench(').replace('return P(fn.previewCupRace(trackId || \'\'));','return null;')+`
export function benchField(t,n,s){const f=__bench(t,n,s);if(n!==4)return f;const CAST=[1,3,0,2],COL=[0,4,2,3],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);const free=[1,5,6,7];f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats;e.colorIndex=COL[e.peerIndex];e.name=['Mia','Theo','Ava','Leo'][e.peerIndex]}else e.colorIndex=free.shift()??e.colorIndex});return f}`})});
 await p.route('**/display/NativeUiModel.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function previewBoard(','function __board(')+`
export function previewBoard(k,t,p,s,i=-1){const b=__board(k,t,p,s,i);if(k!=='podium')return b;const rows=Object.fromEntries(b.order.map(r=>[r.playerId,r])),free=[1,5,6,7];
 const WHO=[[1,'Theo',4,52,15,1,119.75],[0,'Mia',0,51,12,2,119.79],[2,'Ava',2,43,10,3,120.3],[3,'Leo',3,34,8,4,120.71]];
 b.order=[...WHO.map(([id,name,colorIndex,points,gained,racePlace,time])=>({...rows[id],name,colorIndex,points,gained,racePlace,time})),...b.order.filter(r=>r.ai).map((r,i)=>({...r,colorIndex:free.shift(),points:[22,16,9,5][i]}))];b.hostPeerIndex=0;return b}`})});
}
const built=p=>p.waitForFunction(()=>window.__scene?.sceneBuilt()&&window.__pump,null,{timeout:90000,polling:150});
// one page step of 1/hz s; drawn only when it will be photographed
const STEP=async({hz,n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);await new Promise((ok,no)=>{const t=setTimeout(()=>no(new Error('no frame')),30000);s.onAfterFrame=()=>{s.onAfterFrame=null;clearTimeout(t);ok()};s.start();s.pauseAfterFrame();window.__pump(1000/hz)});if(!s.sceneBuilt())await s._rebuilding}};
const step=(p,hz,n,und=false)=>p.evaluate(STEP,{hz,n,und});
// The same under a paused page clock, where a frame that is still building is simply passed over.
const TICK=async({n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);s.start();s.pauseAfterFrame();window.__pump(1000/120);if(!s.sceneBuilt())await s._rebuilding}};

// Whose cells the TV shows: ?cells= only ever takes the first seats of the grid.
async function views(p,seats){await p.route('**/display/TestHarness.js*',async r=>{const x=await r.fetch(),t=await x.text(),a='filter((f) => !f.ai).slice(0, cells)';if(!t.includes(a))throw new Error('harness moved: '+a);await r.fulfill({response:x,body:t.replace(a,`filter((f) => ${JSON.stringify(seats)}.includes(f.peerIndex))`)})})}
async function race(p,port,id){
 const s=RACES[id],pl=steps(id),dir=path.join(ROOT,id);fs.mkdirSync(dir,{recursive:true}); await recast(p); await views(p,[s.seat]);
 await p.goto(displayURL(port,{scenario:'racing',players:4,cells:1,track:s.track,seed:s.seed,countdown:0,fixedstep:240,dpr:SC})); await built(p);
 await p.waitForFunction(()=>window.__preview&&window.__scene.cars.size>=4,null,{polling:150}); await p.evaluate(()=>document.fonts.ready); await hideChrome(p);
 const have=f=>fs.existsSync(path.join(dir,String(f).padStart(5,'0')+'.jpg')),need=pl.map((_,f)=>f).filter(f=>f>=FROM&&f<=TO&&f%every===0&&!have(f)); if(!need.length)return; const T0=Date.now(); let at=0; const lead=pl[0]-60;
 for(;at<lead;at+=Math.min(1200,lead-at))await step(p,240,Math.min(1200,lead-at),true);
 for(let k=5;k;k--){await step(p,240,10);at+=10;await p.screenshot();await p.waitForTimeout(120)}
 for(let f=0;f<=need.at(-1);f++){if(Date.now()-T0>Number(A.minutes||8)*6e4)return console.log('stopped before',f);if(pl[f]>at)await step(p,240,pl[f]-at);at=pl[f];if(need.includes(f))await shot(p,dir,f)}
}
const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
await Promise.all([0,1].map(async()=>{for(let id;(id=want.shift());){const t=Date.now(),p=await b.page({viewport:{width:1920,height:1080},deviceScaleFactor:SC});
 try{await race(p,app.port,id);console.log(id,((Date.now()-t)/1000).toFixed(0)+'s')}catch(e){console.log('FAIL',id,e.stack.slice(0,600));process.exitCode=1}await p.context().close()}}));
await b.close();app.close();
