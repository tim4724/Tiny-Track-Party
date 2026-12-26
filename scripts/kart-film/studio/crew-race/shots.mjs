/* global S, P, M, V, G, K, R, up, mid, ALL, Z, L, SM, LEAD, STAND, T */
// Rough clips, fourth round: start, tracks, trouble, finish. node scratch/studio/crew-race/film.mjs scratch/studio/crew-race/shots.mjs --only <id>
import {cam as kit,crisp} from '../../kart/shots-worlds.mjs';
// Z(id) smoothed way along the road · SM soft maximum · LEAD: the camera waits at road metre s0 and, once the kart is near, drives ahead of it looking back · T seconds since the shot opened
const cam=f=>kit(`C=>{const T=C.T,Z=(id,n=18)=>{let a=0,w=0;for(let j=-n;j<=n;j++){const g=n+1-Math.abs(j);a+=g*C.when(C.t+j/60)[id].totalS;w+=g}return a/w},SM=(a,b,k=2)=>.5*(a+b+Math.sqrt((a-b)*(a-b)+k*k)),L=C.cars,
 LEAD=(id,s0,ahead,l,y,o={})=>{const z=Z(id),s=SM(s0,z+ahead,o.k||3);return{eye:up(G(s,l,y),.45),at:M(G(z,0,o.ay??.5),S(id,.3).pos,o.on??.6),fov:o.fov||48}},
 STAND=(s,l,y,ids,o={})=>({eye:up(G(s,l,y),.45),at:V.add(mid(ids,o.sec||.5),[0,o.ay??.4,0]),fov:o.fov||48});return(${f})(C)}`);
const s=(id,track,seed,at,frames,f,x={})=>({...crisp,id,track,seed,at,frames,cam:cam(f),...x});
export default [
 // ---- start
 s('sf','gauntlet',42,-2.4,363,C=>({eye:up(P(S(0,.3),K([[0,[1.25,.5,1.5]],[100,[1.7,.75,2.2]],[190,[1.9,1.0,3.0]],[362,[1.6,1.1,3.4]]])),.4),at:P(S(0,.3),K([[0,[0,.3,0]],[110,[-.5,.35,.1]],[200,[-.4,.45,-.6]],[362,[-.3,.6,-1.2]]])),fov:K([[0,40],[120,46],[362,52]])})),
 s('sg','sidewinder',634,43.3,363,C=>{const z=Z(0);return{eye:up(G(SM(512,z+3.2,3),K([[0,-1.3],[362,-1.5]]),1.0),.45),at:M(G(z,0,.6),S(0,.3).pos,.6),fov:46}}),
 s('sh','flurry',671,47.4,363,C=>({eye:up(P(S(3,.4),K([[0,[-1.5,.6,2.3]],[200,[-1.9,.9,3.0]],[362,[-1.7,1.1,3.6]]])),.45),at:P(S(3,.3),[.4,.5,-.8]),fov:48})),
 s('si','ribbon',2595,60.3,363,C=>{const e=C.ease((C.T-.1)/3.4),c=S(1,.5);return{eye:up(P(c,M([10,9,15],[1.6,.9,3.0],e)),.6),at:P(c,M([0,1.4,0],[0,.5,-.4],e)),fov:46}}),
 s('sj','gulch',3298,50.9,363,C=>{const a=2.8*C.ease((C.T-1.7)/3.0),r=2.9,c=S(0,.4);return{eye:up(P(c,[Math.sin(a)*r+.6*Math.cos(a),1.0,-Math.cos(a)*r]),.45),at:P(c,[0,.6,1.2*Math.cos(a)]),fov:54}}),
 // ---- tracks
 s('te','gulch',2965,35.5,330,C=>{const m=mid([0,2,1,3],.6);return{eye:up(V.add(G(415,-3,0),K([[0,[0,3.4,0]],[110,[0,7,0]],[200,[0,10,0]],[330,[0,10,0]]])),.6),at:m,fov:K([[0,20],[110,32],[190,48],[329,32]])}}),
 s('tf','glacier',1374,13.4,363,C=>LEAD(1,158,3.6,1.8,1.2,{fov:54,on:.3})),
 s('th','cloverleaf',2484,42.6,330,C=>{const m=mid([0,1,2,3],.8);return{eye:V.add(m,K([[0,[3.5,4.0,5.5]],[329,[7.5,10,8.5]]])),at:m,fov:46}}),
 s('tg','ribbon',2077,56.0,330,C=>LEAD(0,658,3.4,-1.4,1.0,{fov:50})),
 s('ti','skyline',153,.35,363,C=>LEAD(0,9,3.8,-1.2,1.35,{fov:56,on:.3})),
 // ---- trouble
 s('xd','helix',1781,3.5,330,C=>{const m=S(3,.5);return{eye:up(P(m,K([[0,[.9,2.0,-3.4]],[329,[1.1,2.3,-3.9]]])),.6),at:P(m,[0,.3,3]),fov:56}}),
 s('xf','sidewinder',449,84.9,384,C=>{const t=S(1,.4);return{eye:up(P(t,[1.0,.95,3.6]),.45),at:M(t.pos,S(2,.4).pos,.4),fov:K([[0,40],[383,44]])}}),
 s('xg','powder',1337,72.7,330,C=>{const t=S(1,.4),m=S(0,.4);return{eye:up(P(t,[.7,1.3,-3.3]),.6),at:M(t.pos,m.pos,.22),fov:44}}),
 s('xh','flurry',3668,6.7,290,C=>{const m=S(1,.5);return{eye:up(P(m,K([[0,[1.0,1.9,-3.4]],[150,[1.2,2.1,-3.8]],[289,[2.4,1.5,2.6]]])),.6),at:P(m,K([[0,[0,.2,3]],[150,[0,.2,2]],[289,[0,.4,-1]]])),fov:56}}),
 s('xi','crag',708,59.8,330,C=>{const l=S(3,.4),a=S(2,.4);return{eye:up(P(l,K([[0,[1.1,1.1,-2.6]],[329,[1.2,1.3,-3.0]]])),.5),at:M(l.pos,a.pos,.35),fov:50}}),
 // ---- finish: the way to the line, then the line
 s('ff1','crag',412,114.75,200,C=>{const l=S(3,.4);return{eye:up(P(l,K([[0,[1.6,1.2,-3.0]],[199,[1.9,1.4,-3.2]]])),.5),at:P(l,[-.2,.4,2.2]),fov:52}}),
 s('ff2','crag',412,114.75+200/60,130,C=>STAND(4.8,1.4,.9,[1,3],{fov:48})),
 s('fg1','ribbon',116,114.1,196,C=>{const l=S(0,.4);return{eye:up(P(l,K([[0,[1.5,1.0,3.2]],[195,[1.6,1.0,3.0]]])),.5),at:M(l.pos,S(2,.4).pos,.4),fov:50}}),
 s('fg2','ribbon',116,114.1+196/60,112,C=>STAND(5.0,1.5,.9,[0,2],{fov:50})),
 s('fh1','flurry',2965,110.45,190,C=>{const q=S(3,.5);return{eye:up(P(q,[1.3,.95,3.4]),.5),at:M(q.pos,S(0,.4).pos,.4),fov:50}}),
 s('fh2','flurry',2965,110.45+190/60,112,C=>STAND(5.4,1.5,1.0,[0,3],{fov:52})),
 s('fi1','skyline',42,110.55,190,C=>{const m=mid([1,3],.4),q=S(1,.5);return{eye:up(V.add(m,V.sub(P(q,[1.8,.9,3.0]),q.pos)),.5),at:V.add(m,[0,.3,0]),fov:48}}),
 s('fi2','skyline',42,110.55+190/60,110,C=>STAND(4.8,1.4,.9,[1,3],{fov:48})),
 s('fj1','pretzel',3668,114.2,190,C=>{const l=S(0,.4);return{eye:up(P(l,[1.4,1.5,-3.2]),.5),at:P(l,[-.2,.5,2.4]),fov:54}}),
 s('fj2','pretzel',3668,114.2+190/60,104,C=>STAND(6.2,1.6,1.1,[0],{fov:52})),
];
