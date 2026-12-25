const O='scratch/studio/crew-worlds/out/',T='scratch/studio/titles/';
const seg=(id,n,from=0)=>({dir:O+id,from,n}),snd=(track,seed,at,n,seats=[0])=>({track,seed,at,seconds:n/60,seats});
export default [
 {id:'tracks-b',slot:'tracks',name:'From summer to snow',what:'Red Mia and the pack fly over a beach hill and come down in the snow.',by:'Claude',
  segs:[seg('tb1',150),seg('tb2',210)],sound:[snd('riptide',856,5.35-2.5,150),snd('powder',856,4.16,210)],poster:3.05,
  in:.6,want:4.6,min:3.2,max:5.4,hit:2.5,titles:[],
  source:'node scratch/kart/film.mjs scratch/studio/crew-worlds/tb.mjs --scale 2, shots tb1 (Riptide, race 856, 2.85 to 5.35 s) and tb2 (Powder, race 856, 4.16 to 7.66 s).',weak:''},
 {id:'tracks-c',slot:'tracks',name:'A tour of the worlds',what:'Mia keeps her place in the picture while five worlds pass behind her: green hills, canyon, snow, beach and playroom with its loop.',by:'Claude',
  segs:[seg('c-hills',93,12),seg('c-canyon',57),seg('c-snow',57),seg('c-beach',57,28),seg('c-toys',96,12)],
  sound:[snd('ribbon',2854,22.45,93),snd('gulch',42,9.6,57),snd('avalanche',42,14.85,57),snd('riptide',42,11.75+28/60,57),snd('gauntlet',42,20.9,96)],poster:5.15,gain:10,
  in:.6,want:4.8,min:4.4,max:5.4,hit:1.55,titles:[{png:T+'tracks.png',in:0,out:4.3}],
  source:'node scratch/kart/film.mjs scratch/studio/crew-worlds/tc.mjs --scale 2, shots c-hills (Ribbon race 2854, from 22.45 s), c-canyon (Gulch 9.6), c-snow (Avalanche 14.85), c-beach (Riptide 12.217), c-toys (Gauntlet 20.9), the others race 42; cuts at 1.55, 2.50, 3.45 and 4.40 s of the clip.',weak:'It has the quickest cuts of all, about a second for each world, and Mia mostly drives alone.'},
 {id:'where-c',slot:'where',name:'The quiet card',what:'The four friends draw away round a bend by the sea, and the sky above them holds the three names.',by:'Claude',
  segs:[seg('where-c',360)],sound:[snd('riptide',1781,48.05,360)],poster:2.1,
  in:.3,want:4.1,min:3.2,max:5.4,hit:null,titles:[{png:'scratch/studio/crew-worlds/where-sky.png',in:.1,out:4.05}],
  source:'node scratch/kart/film.mjs scratch/studio/crew-worlds/wc.mjs --scale 2, shot where-c (Riptide, race 1781, 48.05 to 54.05 s).',weak:'Without the title it is only a pretty road; it needs its text.'},
 {id:'tracks-a',slot:'tracks',name:'Upside down through the loop',what:'Playroom: the karts race over the green boost into the big orange loop, across the ceiling upside down, then the camera dives through the ring with Mia and Theo and shows the whole loop behind them.',by:'Astra',
  segs:[seg('tracks-a',330)],sound:[snd('helix',856,38.75,330)],poster:2.65,in:.2,want:4.9,min:3.6,max:5.2,hit:2.6,titles:[],source:'Helix, race 856, 38.75 to 44.25 s; cameras by Astra: scratch/studio/crew-worlds/ta-final.mjs (its worlds-shots.mjs, the lens at the exit calmed by the producer)',weak:'The leaders are computer drivers in the friends\' car models, so two green karts come before red Mia; she leads the picture only from second 2.4.'},
];
