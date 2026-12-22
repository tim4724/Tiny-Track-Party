import fs from 'node:fs'; import {serveApp,launchBrowser,displayURL} from '../../scripts/lib/capture.mjs'; import {TRACK_LIST} from '../../public/shared/tracks.js';
const [lo,hi]=(process.argv[2]||'1-6').split('-').map(Number); const only=process.argv[3]?.split(',');
const jobs=[];for(let s=lo;s<=hi;s++)for(const t of TRACK_LIST)if(!only||only.includes(t.id))jobs.push([t.id,s*37+5]);
const total=jobs.length,app=await serveApp(),b=await launchBrowser({});const out=[];const t0=Date.now();
await Promise.all(Array.from({length:8},async()=>{const p=await b.page({viewport:{width:320,height:180}});await p.goto(displayURL(app.port,{scenario:'welcome',players:4,track:'cove'}));await p.waitForTimeout(1500);
 await p.evaluate(async()=>{const S=await import('/display/NativeRaceSession.js');await S.init();const R=await import('/display/NativeRaceFlow.js');if(R.init)await R.init();
  window.__race=(track,seed)=>{const f=R.benchField(track,4,seed);const CAST=[1,3,0,2],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats}});
   const ev=[];let n=0;const pos=()=>{const o={};for(const c of s.getSnapshot().cars)o[c.id]=[c.position,+c.totalS.toFixed(2)];return o};
   const s=new S.NativeRaceSession(f.field,{trackId:track},{bots:f.bots,seed,onRaceEvent:e=>{if(e.type==='item_ready')return;const x={...e,n};if(e.type==='item_use'||e.type==='spin'||e.type==='finish')x.want=1;ev.push(x)}});s.startBare();
   let fin=0;for(;n<240*150;n++){s.update(1000/240);for(let i=ev.length-1;i>=0&&ev[i].want;i--){delete ev[i].want;ev[i].pos=pos();if(ev[i].type==='finish'&&typeof ev[i].id==='number')fin++}if(fin>=4)break}
   s.dispose();return{track,seed,n,size:f.field.length,stats:f.field[0].stats,ev}}});
 for(let j;(j=jobs.shift());)try{out.push(await p.evaluate(([t,s])=>window.__race(t,s),j))}catch(e){console.log(j,e.message.slice(0,150))}}));
await b.close();app.close();fs.appendFileSync('scripts/film/races.jsonl',out.map(x=>JSON.stringify(x)).join('\n')+'\n');console.log(out.length,'/',total,(Date.now()-t0)/1000+'s',out[0]?.size,JSON.stringify(out[0]?.stats));
