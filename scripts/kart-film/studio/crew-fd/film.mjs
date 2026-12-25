/* global S, P, M, V, G, K, up, R */
// finish-d "One rocket, one winner": Tangle, race 14033, one unbroken race in real time. Ava takes the line at F, Leo .94 s later.
//   node scratch/kart/film.mjs scratch/studio/crew-fd/film.mjs --scale 2 --out scratch/studio/crew-fd/out/final
import {cam,crisp} from '../../kart/shots-worlds.mjs';
const r={...crisp,track:'tangle',seed:14033};export const F=114.7792;
export const T0=110.5; // clip second 0 = this race second; every shot starts on a frame of the clip
const s=(id,a,b,f)=>({...r,id,at:T0+a/60,frames:b-a,cam:cam({toString:()=>f.toString().replaceAll('A0',a)})});
// clip frames (60 a second): box 76, rocket leaves 130, hit 208, Ava on the line 257, Leo 313
export default [
 // behind Ava: the boxes, Leo ahead of her, the arch at the end of the road; then the rocket's way to him, he is hit, and she is past him while he spins. At the boxes it stands left of her, the box she takes bursts on her right and not in the lens. The camera falls back as she gets near him, so that both are in the picture with the whole arch (Theo drives 3 m behind her until his banana at 143: no camera further back before that)
 ...[['ca',0,112],['cb',136,244]].map(([id,a,b])=>s(id,a,b,C=>{const n=C.k+A0,m=S(2,.35),k=p=>kf(p,n);
  return{eye:up(P(m,[A0<9?k([[0,.1],[45,-.2],[85,-.75],[112,-.7]]):k([[0,.4],[139,.4],[190,.75],[243,1.12]]),A0<9?k([[0,1.2],[45,1.25],[85,1.5],[112,1.45]]):k([[0,1.2],[139,1.2],[190,1.3],[243,1.56]]),k([[0,-2.85],[136,-2.9],[165,-3.4],[243,-4.4]])]),.6),
   at:P(m,[k([[0,-.15],[139,-.2],[190,-.45],[243,-.42]]),k([[0,.35],[190,.35],[243,.45]]),2.0]),fov:k([[0,38],[136,38],[165,39],[200,43],[243,51.5]])}})),
 // past the line, on the left, the whole arch in the picture: she comes through it towards us, he still turns behind it; the camera stands and, once she is through, turns a little after her
 s('d',230,300,C=>{const n=C.k+A0,w=C.ease((n-250)/38);return{eye:G(7.5,-4,2.1),at:G(M(.22,.72,w),M(-.68,.24,w),M(1.1,.45,w)),fov:34}}),
];
