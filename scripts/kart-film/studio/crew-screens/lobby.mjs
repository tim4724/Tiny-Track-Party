// The real lobby, frame by frame: node lobby.mjs <plate id> [--every n] [--dsf 2] [--lay 960]   -> plates/<id>/00000.jpg (60 a second)
// still: the attract race keeps its cars; re-dressing one makes its camera cut, and the picture should stay calm under the seats
// QR and address: https://paperballoon.games. A join does what the live lobby does (the seat, and the attract race's car re-dressed in place); the new seat eases in over .3 s, which is the film's.
import fs from 'node:fs'; import path from 'node:path'; import {serveApp,launchBrowser,displayURL,hideChrome,args} from '../../../scripts/lib/capture.mjs';
const A=args(process.argv.slice(3)),HOST='paperballoon.games',D='scratch/studio/crew-screens/plates';
const CAST=[{id:0,name:'Mia',colorIndex:0,carIndex:1},{id:1,name:'Theo',colorIndex:4,carIndex:3},{id:2,name:'Ava',colorIndex:2,carIndex:0},{id:3,name:'Leo',colorIndex:3,carIndex:2}];
// at: seconds of attract race before frame 0; joins: [frame, seats so far]
const P={ 'join-d':{track:'ribbon',at:4,n:420,joins:[90,150,210,270],still:1}, 'join-c':{track:'riptide',at:4,n:420,joins:[222]}, 'scout-ribbon':{track:'ribbon',at:.5,n:1500,joins:[]}, 'scout-riptide':{track:'riptide',at:.5,n:1500,joins:[]} };
const id=process.argv[2],s={...P[id],...(A.at&&{at:+A.at})},dsf=+(A.dsf||1),every=+(A.every||1),dir=path.join(D,id);
const TICK=async({n,und})=>{const s=window.__scene;for(let i=0;i<n;i++){s.setUndrawn(und||i<n-1);s.start();s.pauseAfterFrame();window.__pump(1000/120);if(!s.sceneBuilt())await s._rebuilding}};
const app=await serveApp(),b=await launchBrowser({fixedFrames:true}),p=await b.page({viewport:{width:1920,height:1080},deviceScaleFactor:dsf});
const now=Date.now();await p.clock.install({time:now});await p.goto(displayURL(app.port,{scenario:'lobby-empty',players:4,track:s.track,fixedstep:120,dpr:dsf}));
await p.waitForFunction(()=>window.__scene?.sceneBuilt()&&window.__pump&&window.__lobbyDemo?.active,null,{timeout:90000,polling:150});await p.evaluate(()=>document.fonts.ready);await hideChrome(p);await p.clock.pauseAt(now+120000);
let clockMs=0,ran=0;const tick=async(n=2,und=false)=>{clockMs+=n*1000/120;const ms=Math.round(clockMs)-ran;ran+=ms;await p.clock.runFor(ms);await p.evaluate(TICK,{n,und})};
const seats=k=>p.evaluate(async({CAST,k,still})=>{const {renderSeats}=await import('/display/lobbySeats.js');renderSeats(document.getElementById('players'),CAST.slice(0,k).map((c,i)=>({...c,host:i===0,connected:true,ready:false})));
 if(k&&!still){const c=CAST[k-1];window.__lobbyDemo.swapCar(c.id,{colorIndex:c.colorIndex,carIndex:c.carIndex,name:c.name,stats:window.carStats(c.carIndex),player:true});await window.__scene._rebuilding}
 await Promise.all([...document.querySelectorAll('#players img')].map(m=>{m.loading='eager';return m.decode().catch(()=>{})}))},{CAST,k,still:s.still});
await p.evaluate(async HOST=>{const N=await import('/display/Net.js'),{buildQRMatrix}=await import('/shared/qr.js');N.renderQR(document.getElementById('qr'),buildQRMatrix('https://'+HOST),960);N.renderJoinUrl(document.getElementById('joinurl'),HOST,null)},HOST);
await seats(0);const W=Math.round(s.at*60);for(let i=0;i<W;i++)await tick(2,i<W-30);await p.waitForTimeout(300);
fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir,{recursive:true});
for(let f=0;f<s.n;f++){const j=s.joins.indexOf(f);if(j>=0)await seats(j+1);
 const shoot=f%every===0;await tick(2,!shoot);if(!shoot)continue;
 await p.evaluate(({f,joins})=>{const S=document.getElementById('players').children;joins.forEach((a,i)=>{const x=Math.min(1,Math.max(0,(f-a+1)/18)),e=1-(1-x)**3;for(const c of S[i]?.children||[]){c.style.opacity=f<a?1:e;c.style.transform=f<a||x>=1?'':`translateY(${(1-e)*1.2}em) scale(${.8+.2*e})`}})},{f,joins:s.joins});
 await p.screenshot({path:path.join(dir,String(f).padStart(5,'0')+'.jpg'),type:'jpeg',quality:92})}
const txt=await p.evaluate(()=>document.getElementById('lobby').innerText);if(/127\.0|localhost/.test(txt))throw new Error('host leaked');console.log(id,txt.replace(/\n+/g,' / ').slice(0,200));
await b.close();app.close();
