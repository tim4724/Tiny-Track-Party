// What race second every frame of a race plate shows, and the numbers the phones are driven by.
import fs from 'node:fs';
const here=new URL('.',import.meta.url);
export const EDIT=JSON.parse(fs.readFileSync(new URL('../../edit.json',here))), LEN=Object.fromEntries(EDIT.shots.filter(s=>s.kind==='room').map(s=>[s.id,s.frames]));
export const SEATS=['mia','theo','ava','leo'];
const RACE=JSON.parse(fs.readFileSync(new URL('race.json',here)));
// open: race second of frame 0; rate: film-frame -> race speed (1 = real time). a3, a5 and d2 all hover over the
// same 0.9 s before the rocket fires (89.667), so time stretches in them: at full speed it would fire on the TV.
const ramp=(f,pts)=>{if(f<=pts[0][0])return pts[0][1];for(let i=1;i<pts.length;i++)if(f<=pts[i][0]){const [a,x]=pts[i-1],[b,y]=pts[i];return x+(y-x)*(f-a)/(b-a)}return pts.at(-1)[1]};
export const RACES={
 a3:{open:88.5542,rate:[[0,1],[9,1],[18,.22]],cells:1},   // pickup (88.763) lands on frame 5
 a5:{open:89.45,rate:[[0,.24]],cells:1},
 d2:{open:89.0,rate:[[0,.27]],cells:1},
 d3:{open:89.6667-8/24,rate:[[0,1]],cells:1},             // the rocket leaves on frame 8
 c2:{open:21.1,rate:[[0,1]],cells:1},
 c4:{open:8.70,rate:[[0,.45]],cells:1},
 c8:{open:42.35,rate:[[0,1]],cells:4}};
export const steps=id=>{const s=RACES[id],n=LEN[id],o=[];let t=s.open;for(let f=0;f<n;f++){o.push(Math.round(t*240));t+=ramp(f,s.rate)/24}return o};
const row=n=>RACE.rows[Math.max(0,Math.min(RACE.rows.length-1,n-1))];
// The bots steer in jumps no wrist makes: the phone shows, and the hand follows, the steering averaged over ~a tenth of a second.
export const steer=(seat,n)=>{let s=0,w=0;for(let k=-60;k<=60;k+=2){const g=Math.exp(-k*k/(2*18*18));s+=row(n+k)[seat][0]*g;w+=g}return s/w};
export const holds=(seat,n)=>!!row(n)[seat][2], brakes=(seat,n)=>!!row(n)[seat][1];
