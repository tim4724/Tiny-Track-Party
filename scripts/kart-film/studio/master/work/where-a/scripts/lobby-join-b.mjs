// The lobby on the TV, one 1920x1080 JPEG per film frame: who is in from which frame.  node lobby.mjs <join-a,join-b> [--every n --out draft]
import fs from 'node:fs'; import path from 'node:path';
import {serveApp,launchBrowser,displayURL,hideChrome,args} from '../../../../../../scripts/lib/capture.mjs';
import {LOBBY} from '../../../../crew-join/plates/src/plan.mjs';
const A=args(process.argv.slice(3)),want=process.argv[2].split(','),every=Number(A.every||1),ROOT=path.resolve('scratch/studio/master/work/where-a/plates');
const N0=Number(A.n0||60),FROM=Number(A.from||256),TO=Number(A.to||399);
const HOST='paperballoon.games';
const CAST=[{id:0,name:'Mia',colorIndex:0,carIndex:1},{id:4,name:'Theo',colorIndex:4,carIndex:3},{id:2,name:'Ava',colorIndex:2,carIndex:0},{id:3,name:'Leo',colorIndex:3,carIndex:2}];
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
const TICK=async({n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);s.start();s.pauseAfterFrame();window.__pump(1000/120);if(!s.sceneBuilt())await s._rebuilding}};

async function clocked(p,url){await p.addInitScript(()=>{let D;window.__steps=0;Object.defineProperty(window,'__lobbyDemo',{configurable:true,get:()=>D,set(d){D=d;const st=d.step.bind(d);d.step=dt=>{if(d.active&&d.engine)window.__steps++;return st(dt)}}})});const now=Date.now();await p.clock.install({time:now});await recast(p);await p.goto(url);await built(p);await p.evaluate(()=>document.fonts.ready);await hideChrome(p);await p.clock.pauseAt(now+120000);let clockMs=0,ran=0;
 return async(n=2,und=false)=>{clockMs+=n*1000/120;const ms=Math.round(clockMs)-ran;ran+=ms;await p.clock.runFor(ms);await p.evaluate(TICK,{n,und})}}
// n players in the room, in the order of CAST: their seats, and their karts in the race behind
const room=(p,n)=>p.evaluate(async([host,CAST,n])=>{const {renderSeats}=await import('/display/lobbySeats.js'),N=await import('/display/Net.js'),{buildQRMatrix}=await import('/shared/qr.js');
  N.renderQR(document.getElementById('qr'),buildQRMatrix('https://'+host));N.renderJoinUrl(document.getElementById('joinurl'),host,null);
  renderSeats(document.getElementById('players'),CAST.slice(0,n).map((c,i)=>({...c,host:i===0,connected:true,ready:i===1||i===2})));
  await Promise.all([...document.images].filter(m=>m.offsetParent).map(m=>m.decode().catch(()=>{})));
  for(const c of CAST.slice(0,n)){if(window.__in?.has(c.id))continue;(window.__in||(window.__in=new Set)).add(c.id);window.__lobbyDemo.swapCar(c.id,{colorIndex:c.colorIndex,carIndex:c.carIndex,name:c.name,stats:window.carStats(c.carIndex),player:true})}
  await window.__scene._rebuilding},[HOST,CAST,n]);
async function lobby(p,port,id){const L=LOBBY[id],dir=path.join(ROOT,id);fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir,{recursive:true});
 const tick=await clocked(p,displayURL(port,{scenario:'lobby-empty',players:4,track:L.track,fixedstep:120,dpr:2}));
 // the attract race has run a while when the page is up, how long depends on the machine: bring it to the original take's moment first
 const steps=()=>p.evaluate(()=>window.__steps),S0=await steps();console.log('steps at boot',S0);if(S0>N0)throw new Error('booted past N0');while(await steps()<N0)await tick(1,true);console.log('steps',await steps());
 const at=f=>L.joins.filter(j=>j<=f).length+L.before;let n=at(0);await room(p,n);
 for(let i=0;i<60*L.warm;i++)await tick(2,i<60*(L.warm-1));
 for(let f=0;f<=TO;f++){const m=at(f);if(m!==n){n=m;await room(p,n)}const see=!(f%every)&&f>=FROM-8;await tick(2,!see);if(see&&f>=FROM&&f<=TO)await shot(p,dir,f)}
 const txt=await p.evaluate(()=>document.getElementById('lobby').innerText);if(/127\.0|localhost/.test(txt))throw new Error('host leaked');console.log(txt.replace(/\n+/g,' / '))}
const app=await serveApp(),b=await launchBrowser({fixedFrames:true});
await Promise.all([0,1].map(async()=>{for(let id;(id=want.shift());){const t=Date.now(),p=await b.page({viewport:{width:1920,height:1080},deviceScaleFactor:2});
 try{await lobby(p,app.port,id);console.log(id,((Date.now()-t)/1000).toFixed(0)+'s')}catch(e){console.log('FAIL',id,e.stack.slice(0,600));process.exitCode=1}await p.context().close()}}));
await b.close();app.close();
