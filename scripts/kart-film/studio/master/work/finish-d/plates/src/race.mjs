// The races as numbers, stepped to their end in the real page: src/races/<track>-<seed>.json.  node race.mjs   (skips what exists)
// rows[step-1][seat] = [steer, brake, item|0, position, spin, speed, lap]; step = race second * 240. ev = every race event. results = the race's own result.
import fs from 'node:fs'; import {serveApp,launchBrowser,displayURL} from '../../../../../../../scripts/lib/capture.mjs'; import {RACES,BOARDS,file} from './plan.mjs';
const all={};for(const r of [...Object.values(RACES),...Object.values(BOARDS).map(([track,seed])=>({track,seed}))])if(!fs.existsSync(file(r)))all[r.track+r.seed]=r;
if(!Object.keys(all).length)process.exit(0);
const app=await serveApp(),b=await launchBrowser({}),p=await b.page({viewport:{width:320,height:180}});
await p.goto(displayURL(app.port,{scenario:'welcome',players:4,track:'cove'})); await p.waitForTimeout(1500); fs.mkdirSync(new URL('races/',import.meta.url),{recursive:true});
for(const r of Object.values(all)){const d=await p.evaluate(async({track,seed})=>{const S=await import('/display/NativeRaceSession.js');await S.init();const R=await import('/display/NativeRaceFlow.js');await R.init();
 const f=R.benchField(track,4,seed),CAST=[1,3,0,2],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats}});
 const ev=[],rows=[];let n=0,results=null;const s=new S.NativeRaceSession(f.field,{trackId:track},{bots:f.bots,seed,onRaceEvent:e=>ev.push({...e,t:n/240}),onRaceEnd:e=>{results=e.results}});s.startBare();
 for(n=1;n<=240*180&&!results;n++){s.update(1000/240);const c=s.getSnapshot().cars;rows.push([0,1,2,3].map(id=>{const x=c.find(c=>c.id===id);return [+x.steerInput.toFixed(4),+!!x.brake,x.item||0,x.position,+x.spin.toFixed(2),+x.spd.toFixed(2),x.lap]}))}
 const names=Object.fromEntries(f.field.map(e=>[e.peerIndex,e.name]));s.dispose();return {ev,rows,results,names}},r);
 fs.writeFileSync(file(r),JSON.stringify(d));console.log(r.track,r.seed,d.rows.length/240+' s',JSON.stringify(d.results),JSON.stringify(d.names))}
await b.close();app.close();
