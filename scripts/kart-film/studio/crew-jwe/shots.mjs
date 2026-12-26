/* global S, P, M, V, G, K, R, up, mid -- the page kit of scratch/kart/shots-worlds.mjs */
// The race shots of the join, where and end clips of the third round (crew-jwe).
import {cam,crisp} from '../../kart/shots-worlds.mjs';
// four friends seen from ahead, the horizon low so that the name has the sky
const ahead=(o,a,fov)=>`C=>{const m=mid([0,1,2,3],.5),l=S(1,.6);return{eye:up(V.add(m,V.sub(P(l,K(${JSON.stringify(o)})),l.pos)),.35),at:V.add(m,K(${JSON.stringify(a)})),fov:${fov}}}`;
// one kart, seen from ahead with the sky over it
const solo=(id,o=[-1.5,.5,2.9],a=[-.1,.75,-.4],f=44)=>cam(`C=>{const m=S(${id},.45),k=C.k/408;return{eye:up(P(m,${JSON.stringify(o)}.map((v,i)=>v*(1-.1*k))),.3),at:P(m,${JSON.stringify(a)}),fov:${f}}}`);
const lane=id=>solo(id,[-.95,.75,3.1],[0,.5,-.2],40);
export default [
 {...crisp,id:'wg',track:'ribbon',seed:1152,at:45.2,frames:408,cam:cam(ahead([[0,[1.9,.7,3.6]],[407,[1.4,.7,3.2]]],[[0,[0,.5,0]],[407,[0,.5,0]]],46))},
 {...crisp,id:'ee',track:'avalanche',seed:2669,at:48,frames:408,cam:cam(ahead([[0,[2.6,.6,4.6]],[407,[2.2,.6,4.2]]],[[0,[0,1.5,0]],[407,[0,1.5,0]]],50))},
 {...crisp,id:'ef1',track:'gauntlet',seed:42,at:8,frames:408,cam:cam(C=>{const a=.6+C.k/408*.35;return{eye:[30+50*Math.cos(a),35,10+50*Math.sin(a)],at:[30,11,10],fov:50}})},
 {...crisp,id:'eg',track:'crag',seed:2262,at:120.6,frames:408,cam:cam(C=>({eye:up(G(6.5,-.4,.7),.45),at:G(-1,0,M(1.5,3.9,C.ease((C.k-126)/90))),fov:52}))},
 {...crisp,id:'eh',track:'tangle',seed:745,at:43.3,frames:408,cam:cam(C=>{const m=mid([0,1,2,3],.5),l=S(1,.6);return{eye:up(V.add(m,V.sub(P(l,[1.5,1.2,4.0]),l.pos)),.5),at:V.add(m,P(l,[1.0,.3,0]).map((v,i)=>v-l.pos[i])),fov:52}})},
 // four panels, one friend and one world each
 {...crisp,id:'ei0',track:'ribbon',seed:449,at:98,frames:408,cam:lane(0)},
 {...crisp,id:'ei1',track:'crag',seed:1374,at:106,frames:408,cam:lane(1)},
 {...crisp,id:'ei2',track:'flurry',seed:560,at:86,frames:408,cam:lane(2)},
 {...crisp,id:'ei3',track:'helix',seed:1226,at:90,frames:408,cam:lane(3)},
 // one world for each name
 {...crisp,id:'we1',track:'flurry',seed:3335,at:21.2,frames:120,cam:solo(2)},
 {...crisp,id:'we2',track:'gulch',seed:634,at:66.7,frames:120,cam:solo(2)},
 {...crisp,id:'we3',track:'skysnake',seed:3705,at:15.0,frames:180,cam:solo(2)},
 // from the side, the camera a little slower than the karts: they cross the picture from left to right
 ...[['wd1','cloverleaf',3039,21.7,4.6],['wd2','powder',1485,83.2,4.6],['wd3','gulch',634,65.4,4.6],['wd4','tangle',2484,7,4.6]].map(([id,track,seed,at,d])=>({...crisp,id,track,seed,at,frames:336,cam:cam(`C=>{const l=S(1,1.2),m=mid([0,1,2,3],1),q=P(l,[${d},1.1,M(4.4,-4.4,C.k/336)]),e=V.add(m,V.sub(q,l.pos)),r=V.sub(P(l,[1,0,0]),l.pos);return{eye:up(e,.6),at:V.sub(V.sub(e,[0,.9,0]),V.mul(r,${d})),fov:46}}`)})),
 {id:'wh',track:'powder',seed:1263,at:26.8,frames:408,hud:true,cells:1,seat:0},
];
