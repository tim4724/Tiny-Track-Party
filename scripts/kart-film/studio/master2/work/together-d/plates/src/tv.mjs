// What the TV shows, one 1920x1080 JPEG per film frame.  node scratch/studio/crew-room/plates/src/tv.mjs [id,id..] [--scale 2 --out tv-4k] [--at 41.9: a race plate from another second] [--every n: a draft] [--lanes 3]
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser,displayURL,hideChrome,args} from '../../../../../../../scripts/lib/capture.mjs';
import {LEN,RACES,BOARDS,steps,result} from './plan.mjs';
const A=args(process.argv.slice(2)),want=process.argv[2]&&!process.argv[2].startsWith('--')?process.argv[2].split(','):null,scale=Number(A.scale||1),ROOT=path.resolve('scratch/studio/master2/work/together-d/plates',A.out||'tv');
const HOST='paperballoon.games';
const CAST=[{id:0,name:'Mia',colorIndex:0,carIndex:1},{id:4,name:'Theo',colorIndex:4,carIndex:3},{id:2,name:'Ava',colorIndex:2,carIndex:0},{id:3,name:'Leo',colorIndex:3,carIndex:2}];
const dirOf=id=>{const d=path.join(ROOT,id);fs.rmSync(d,{recursive:true,force:true});fs.mkdirSync(d,{recursive:true});return d};
const shot=(p,dir,f)=>p.screenshot({path:path.join(dir,String(f).padStart(5,'0')+'.jpg'),type:'jpeg',quality:100});
// The four players in their own cars and colours, on every field and on the podium.
async function recast(p){
 await p.route('**/display/NativeRaceFlow.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function benchField(','function __bench(').replace('return P(fn.previewCupRace(trackId || \'\'));','return null;')+`
export function benchField(t,n,s){const f=__bench(t,n,s);if(n!==4)return f;const CAST=[1,3,0,2],COL=[0,4,2,3],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);const free=[1,5,6,7];f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats;e.colorIndex=COL[e.peerIndex];e.name=['Mia','Theo','Ava','Leo'][e.peerIndex]}else e.colorIndex=free.shift()??e.colorIndex});return f}`})});
 await p.route('**/display/NativeUiModel.js*',async r=>{const x=await r.fetch();await r.fulfill({response:x,body:(await x.text()).replace('export function previewBoard(','function __board(')+`
export function previewBoard(k,t,p,s,i=-1){const b=__board(k,t,p,s,i),R=window.__result;if(!R)return b;const rows=Object.fromEntries(b.order.map(r=>[r.playerId,r])),COL=[0,4,2,3],free=[1,5,6,7],any=b.order[0];
 b.order=R.map((r,n)=>({...any,...rows[r.id],playerId:r.id,name:r.name,ai:typeof r.id==='string',colorIndex:COL[r.id]??free.shift(),finished:true,time:r.time,rank:n+1,racePlace:n+1,joining:false}));b.hostPeerIndex=0;return b}`})});
}
const built=p=>p.waitForFunction(()=>window.__scene?.sceneBuilt()&&window.__pump,null,{timeout:90000,polling:150});
// one page step of 1/hz s; drawn only when it will be photographed
const STEP=async({hz,n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);await new Promise((ok,no)=>{const t=setTimeout(()=>no(new Error('no frame')),30000);s.onAfterFrame=()=>{s.onAfterFrame=null;clearTimeout(t);ok()};s.start();s.pauseAfterFrame();window.__pump(1000/hz)});if(!s.sceneBuilt())await s._rebuilding}};
const step=(p,hz,n,und=false)=>p.evaluate(STEP,{hz,n,und});
// The same under a paused page clock, where a frame that is still building is simply passed over.
const TICK=async({n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);s.start();s.pauseAfterFrame();window.__pump(1000/120);if(!s.sceneBuilt())await s._rebuilding}};

// Whose cells the TV shows: ?cells= only ever takes the first seats of the grid.
async function views(p,seats){await p.route('**/display/TestHarness.js*',async r=>{const x=await r.fetch(),t=await x.text(),a='filter((f) => !f.ai).slice(0, cells)';if(!t.includes(a))throw new Error('harness moved: '+a);await r.fulfill({response:x,body:t.replace(a,`filter((f) => ${JSON.stringify(seats)}.includes(f.peerIndex))`)})})}
// r2: the reel is over before the shot starts, so the slot says rocket until the thumb comes down
async function loaded(p){await p.route('**/display/Stage.js*',async r=>{const x=await r.fetch(),t=await x.text(),a="c._spin = { item, n: 0, due: this._clockMs };\n    this._spinChip(c);";if(!t.includes(a))throw new Error('Stage moved: '+a);await r.fulfill({response:x,body:t.replace(a,'c._spin=null;this._landChip(c.itemEl,item);')})})}
async function race(p,port,id){
 const s=RACES[id];if(A.at)s.at=Number(A.at);const pl=steps(id),dir=dirOf(id); await recast(p); await views(p,s.view);if(id==='press')await loaded(p);
 await p.goto(displayURL(port,{scenario:'racing',players:4,cells:s.view.length,track:s.track,seed:s.seed,countdown:0,fixedstep:240,dpr:scale})); await built(p);
 await p.waitForFunction(()=>window.__preview&&window.__scene.cars.size>=4,null,{polling:150}); await p.evaluate(()=>document.fonts.ready); await hideChrome(p);
 let at=0; const lead=pl[0]-60; // draw the last quarter second before the shot, so the camera and the HUD have settled
 for(;at<lead;at+=Math.min(1200,lead-at))await step(p,240,Math.min(1200,lead-at),true);
 for(let k=5;k;k--){await step(p,240,10);at+=10;await p.screenshot();await p.waitForTimeout(120)} // thrown away: the HUD's pictures arrive on the wall's clock and show a frame later
 for(let f=0;f<Math.min(pl.length,Number(A.to||1e9));f+=Number(A.every||1)){if(pl[f]>at)await step(p,240,pl[f]-at);at=pl[f];await shot(p,dir,f)}
}
async function clocked(p,url){const now=Date.now();await p.clock.install({time:now});await recast(p);await p.goto(url);await built(p);await p.evaluate(()=>document.fonts.ready);await hideChrome(p);await p.clock.pauseAt(now+120000);let clockMs=0,ran=0;
 return async(n=2,und=false)=>{clockMs+=n*1000/120;const ms=Math.round(clockMs)-ran;ran+=ms;await p.clock.runFor(ms);await p.evaluate(TICK,{n,und})}}
const dress=p=>p.evaluate(async CAST=>{for(const c of CAST)window.__lobbyDemo.swapCar(c.id,{colorIndex:c.colorIndex,carIndex:c.carIndex,name:c.name,stats:window.carStats(c.carIndex),player:true});await window.__scene._rebuilding},CAST);
// The single race's own result, from the moment the board comes up.
async function board(p,port,id){const [track]=BOARDS[id],dir=dirOf(id);await p.addInitScript(r=>{window.__result=r},result(id));
 const tick=await clocked(p,displayURL(port,{scenario:'results',players:4,track,fixedstep:120,dpr:scale}));
 for(let i=0;i<60*30&&!await p.evaluate(()=>!document.getElementById('results').classList.contains('hidden')&&document.querySelectorAll('#results-list li').length===8);i++)await tick(2,true);
 for(let f=0;f<LEN[id];f++){await tick();await shot(p,dir,f)}
 console.log(id,(await p.evaluate(()=>document.getElementById('results').innerText)).replace(/\n+/g,' / '))}
const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),t0=Date.now();
const JOBS=[...Object.keys(BOARDS).map(id=>[id,board]),...Object.keys(RACES).map(id=>[id])].filter(([id])=>!want||want.includes(id));
await Promise.all([...Array(Number(A.lanes||2))].map(async()=>{for(let j;(j=JOBS.shift());){const [ids,fn]=j,t=Date.now(),p=await b.page({viewport:{width:1920,height:1080},deviceScaleFactor:scale});
 try{await (fn?fn(p,app.port,ids):race(p,app.port,ids));console.log(ids,((Date.now()-t)/1000).toFixed(0)+'s')}catch(e){console.log('FAIL',ids,e.stack.slice(0,600));process.exitCode=1}await p.context().close()}}));
await b.close();app.close();console.log('all',((Date.now()-t0)/1000).toFixed(0)+'s');
