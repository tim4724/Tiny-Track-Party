// What race second every frame of a race plate shows, and the numbers phones and hands are driven by. 60 film frames a second, 4 race steps (1/240 s) a frame.
import fs from 'node:fs';
export const SEATS=['mia','theo','ava','leo'];
// at: race second of frame 0; seat: whose picture the TV shows, whose phone is in the shot
export const RACES={
 'steer-f':{track:'gulch',seed:229,at:2.0,frames:390,seat:0}};          // the used part starts at frame 60 = race second 3.0
export const LEN=Object.fromEntries(Object.entries(RACES).map(([k,r])=>[k,r.frames]));
export const steps=id=>Array.from({length:LEN[id]},(_,f)=>Math.round(RACES[id].at*240)+4*f);
const got={},row=(id,n)=>{const r=RACES[id],k=r.track+'-'+r.seed,R=got[k]||(got[k]=JSON.parse(fs.readFileSync(new URL(`races/${k}.json`,import.meta.url))).rows);return R[Math.max(0,Math.min(R.length-1,n-1))]};
// raw: the race's own number, for the bar on the glass; steer: what the hands do, a bell of .14 s either way
export const raw=(id,seat,n)=>row(id,n)[seat][0];
export const steer=(id,seat,n)=>{let s=0,w=0;for(let k=-110;k<=110;k+=2){const g=Math.exp(-k*k/(2*34*34));s+=raw(id,seat,n+k)*g;w+=g}return s/w};
export const holds=(id,seat,n)=>!!row(id,n)[seat][2];
// THE DRIFT TAP. A player taps BRAKE for less than DRIFT_TAP_MS (200 ms, public/shared/protocol.js, controller/TiltInput.js) and the kart slides as the thumb comes up.
// The autopilot slides by its own rule, so the tap is put where the engine's slide starts (column 10 of a race row): down TAP frames, up LAG frames before the first frame that slides.
export const TAP=11,LAG=2;
export const slides=id=>{const p=steps(id),s=RACES[id].seat,on=n=>!!row(id,n)[s][10],o=[];for(let f=1;f<p.length;f++)for(let n=p[f-1]+1;n<=p[f];n++)if(on(n)&&!on(n-1))o.push(f);return o};
export const taps=id=>slides(id).map(f=>({down:f-LAG-TAP,up:f-LAG,slide:f}));
