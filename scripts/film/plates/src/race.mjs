// The whole race (tidepool, seed 597, the film's cast) as numbers, stepped in the real page: src/race.json.
// rows[step-1][seat] = [steer, brake, item|0, position, spin, speed, lap]; step = race second * 240. ev = every race event.
import fs from 'node:fs'; import {serveApp,launchBrowser,displayURL} from '../../../../scripts/lib/capture.mjs';
const app=await serveApp(),b=await launchBrowser({}),p=await b.page({viewport:{width:320,height:180}});
await p.goto(displayURL(app.port,{scenario:'welcome',players:4,track:'cove'})); await p.waitForTimeout(1500);
const d=await p.evaluate(async()=>{const S=await import('/display/NativeRaceSession.js');await S.init();const R=await import('/display/NativeRaceFlow.js');await R.init();
 const f=R.benchField('tidepool',4,597),CAST=[1,3,0,2],st={};f.field.forEach(e=>st[e.carIndex]=e.stats);f.field.forEach(e=>{if(!e.ai){e.carIndex=CAST[e.peerIndex];e.stats=st[e.carIndex]||e.stats}});
 const ev=[],rows=[];let n=0;const s=new S.NativeRaceSession(f.field,{trackId:'tidepool'},{bots:f.bots,seed:597,onRaceEvent:e=>ev.push({...e,t:n/240})});s.startBare();
 const board=(await (async()=>{const U=await import('/display/NativeUiModel.js');return U.previewBoard('podium','tidepool',4,1)})());
 for(n=1;n<=240*106;n++){s.update(1000/240);const c=s.getSnapshot().cars;rows.push([0,1,2,3].map(id=>{const x=c.find(c=>c.id===id);return [+x.steerInput.toFixed(4),+!!x.brake,x.item||0,x.position,+x.spin.toFixed(2),+x.spd.toFixed(2),x.lap]}))}
 return {ev,rows,fin:s.getSnapshot().cars.map(c=>[c.id,c.position,c.finishTime]),board}});
fs.writeFileSync(new URL('race.json',import.meta.url),JSON.stringify(d)); await b.close();app.close();
console.log(d.fin,JSON.stringify(d.board));
