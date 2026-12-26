// The room crew's shots: how long, which race on the TV from which second. 60 film frames a second, 4 race steps (1/240 s) a frame.
import fs from 'node:fs';
const here=new URL('.',import.meta.url);
export const FPS=60,SEATS=['mia','theo','ava','leo'];
export const EDIT=JSON.parse(fs.readFileSync(new URL('../../edit.json',here))),SHOTS=EDIT.shots,LEN=Object.fromEntries(SHOTS.filter(s=>!s.tv).map(s=>[s.id,s.frames]));
// at: race second of frame 0; view: whose cells the TV shows
export const RACES=Object.fromEntries(SHOTS.filter(s=>s.race).map(s=>[s.id,{track:s.race[0],seed:s.race[1],at:s.race[2],view:s.view||[0,1,2,3]}]));
// a room shot under the results of a race: [track, seed]
export const BOARDS=Object.fromEntries(SHOTS.filter(s=>s.board).map(s=>[s.id,s.board]));
export const steps=id=>Array.from({length:LEN[id]},(_,f)=>Math.round(RACES[id].at*240)+4*f);
export const file=r=>new URL(`races/${r.track}-${r.seed}.json`,here);
const all={},race=r=>all[r.track+r.seed]||(all[r.track+r.seed]=JSON.parse(fs.readFileSync(file(r)))),row=(id,n)=>{const R=race(RACES[id]).rows;return R[Math.max(0,Math.min(R.length-1,n-1))]};
// The race's own order of all eight, as they crossed the line: [{id, name, time}]
export const result=id=>{const r=race({track:BOARDS[id][0],seed:BOARDS[id][1]});return r.ev.filter(e=>e.type==='finish').map(e=>({id:e.id,name:r.names[e.id],time:e.t}))};
// The bots steer in jumps no wrist makes. raw: the race's own number, for the bar on the glass; steer: what the hands do, a bell of .14 s either way
export const raw=(id,seat,n)=>row(id,n)[seat][0];
export const steer=(id,seat,n)=>{let s=0,w=0;for(let k=-110;k<=110;k+=2){const g=Math.exp(-k*k/(2*34*34));s+=raw(id,seat,n+k)*g;w+=g}return s/w};
export const holds=(id,seat,n)=>!!row(id,n)[seat][2];
