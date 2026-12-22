// THE WORLD MONTAGE, w1..w8 (15 frames) and x1..x8 (10 frames): sixteen tracks, none twice.
// Read as one line: every shot hands a direction or a shape to the next (out of the beach race into the canyon; the snake's mouth in, the mountain out; the rocket's blast, the spinning car).
// A point is {c: car, p:[right,up,fwd] or [[..],[..]] over the shot, sm: steadicam s, rel: the car's own up, tp: planted where the car is at race second tp},
// {w:[x,y,z] or a pair} in the world, or {m:[pointA,pointB,k]} a blend. fov and roll take one number or a pair.
const J=JSON.stringify,pair=p=>Array.isArray(p[0])?p:[p,p],ends=x=>[].concat(x);
const pt=q=>q.m?`C.mix(${pt(q.m[0])},${pt(q.m[1])},${q.m[2]})`:q.w?`C.mix(${J(pair(q.w)[0])},${J(pair(q.w)[1])},k)`
  :`C.${q.rel?'rel':'relY'}(${q.tp!=null?`C.when(${q.tp})[${J(q.c)}]`:q.sm?`C.smooth(${J(q.c)},${q.sm})`:`C.cars[${J(q.c)}]`},C.mix(${J(pair(q.p)[0])},${J(pair(q.p)[1])},k))`;
const cam=(eye,at,fov,roll=0)=>`C=>{const k=C.u;return{eye:${pt(eye)},at:${pt(at)},fov:C.mix(${ends(fov)[0]},${ends(fov).at(-1)},k),roll:C.mix(${ends(roll)[0]},${ends(roll).at(-1)},k)}}`;
const S=(id,track,seed,at,speed,eye,aim,fov,roll,more)=>({id,track,seed,at,frames:id.startsWith('w')?15:10,speed,fine:16,sub:32,cam:cam(eye,aim,fov,roll),...more});

export default [
 // canyon, gold: Theo's monster truck comes down on the pack, Mia thrown round beside the lens
 S('w1','wash',3039,4.42,.8,{c:0,sm:.3,p:[[1.5,.28,2.6],[1.0,.18,1.9]]},{c:0,sm:.3,p:[-.2,.75,-.6]},[70,74],[6,-2],{fine:8,sub:32}),
 // playroom: the whole loop, cars on its ceiling, the toy city through the hole
 S('w2','skyline',634,26.05,1.3,{w:[[-70.3,1.6,-.5],[-71.4,2.6,-.6]]},{w:[-76.9,5,-1.2]},[84,88],[0,-8],{shutter:.3}),
 // snow: flying off the crest over the lens, night sky
 S('w3','avalanche',190,34.16,.72,{c:0,sm:.3,p:[[.95,-.02,1.5],[.85,.42,1.1]]},{c:0,sm:.1,p:[0,.3,-.1]},[66,70],[10,0],{fine:8,sub:24,shutter:.3}),
 // canyon: Mia as a monster truck, tearing dust, at the mine's headframe
 S('w4','gulch',42,6.85,1.05,{c:0,sm:.2,p:[[1,.25,-2.2],[.7,.15,-1.6]]},{c:0,sm:.2,p:[0,1.3,4]},[72,80],-5),
 // backyard: a monster truck wipes the frame, swats Mia, and the windmill stands there
 S('w5','ribbon',597,24.5,[[0,2.4],[.2,2.4],[.3,.9],[1,.9]],{c:0,sm:.3,p:[[-2.4,.42,.4],[-2,.38,.3]]},{m:[{c:0,sm:.12,p:[0,.35,.2]},{w:[11,4,14]},.4]},[50,47],-4,{fine:32,sub:96}),
 // playroom: INTO the snake's mouth, the loop waiting in its throat
 S('w6','skysnake',412,33.0,1.25,{c:2,sm:.2,p:[[.8,.3,-2.3],[.45,.2,-1.35]]},{c:2,sm:.2,p:[0,1.4,6]},[72,82],[0,6]),
 // canyon: OUT from under the mountain
 S('w7','sidewinder',227,5.38,1,{c:0,sm:.3,p:[[1.1,.25,2.7],[.45,.18,1.7]]},{c:0,sm:.3,p:[0,1.45,-3]},[74,78],[-6,0],{fine:8,sub:24,shutter:.3}),
 // beach: a pirate ship over two cars wheel to wheel, all going left
 S('w8','cove',42,15.83,1,{c:0,sm:.4,p:[[-2.5,.45,-.9],[-2.2,.4,.2]]},{m:[{c:0,sm:.4,p:[0,.55,0]},{w:[2.4,4,-131]},.5]},[42,40],-4,{fine:8,sub:32}),

 // snow, from above: Theo swells into a monster truck and swats a car off each side (8.12)
 S('x1','flurry',3039,8.05,.8,{c:1,sm:.3,p:[[0,2.7,-2.1],[0,2.1,-1.5]]},{c:1,p:[0,.2,.3]},[62,66],[-4,4],{fine:8,sub:24,shutter:.3}),
 // playroom: upside down, a hand's width off the jeep's flank
 S('x2','gauntlet',42,9.85,1.2,{c:2,rel:1,p:[[.9,.55,1.6],[.8,.5,1.3]]},{c:2,rel:1,p:[0,.2,-1]},78),
 // snow: a rocket past the ear, into Theo (9.65)
 S('x3','glacier',116,9.43,.78,{c:1,sm:.3,p:[[1.6,.35,1.6],[1.25,.25,1.1]]},{c:1,p:[0,.3,0]},62,-8,{fx:'plate',fine:8,sub:48}),
 // beach: four cars in the air
 S('x4','riptide',42,5.23,.85,{c:0,sm:.3,p:[[1.25,-.03,1.7],[1,.08,1.3]]},{c:0,sm:.1,p:[0,.2,.15]},70,8),
 // backyard: a monster truck erupts from the pack (22.06)
 S('x5','cloverleaf',3002,21.99,.65,{c:'ai-2',sm:.3,p:[[-1.8,.32,1.5],[-1.5,.3,1.2]]},{c:'ai-2',p:[0,.45,0]},[62,66],-6),
 // backyard: riding a rocket into Ava (14.42)
 {fx:'plate',id:'x6',track:'tangle',seed:745,at:14.2,frames:10,speed:.85,fine:8,sub:32,cam:`C=>{C.mem.hitFrom=14.3;const q=C.mem.r=C.rockets.find(r=>r.id===(C.mem.id??=C.rockets.at(-1)?.id))||C.mem.r;const p=C.mix([.25,.3,-1],[.18,.22,-.8],C.u);return{eye:C.relY(q,p),at:C.relY(q,[0,0,2]),fov:C.mix(74,84,C.u),roll:-6*C.u}}`},
 // canyon: and the pack goes round like tops (23.70, 23.78)
 S('x7','crag',1041,23.7,.8,{c:1,sm:.3,p:[[0,2.1,2],[0,1.75,1.5]]},{m:[{c:1,p:[0,.25,0]},{c:0,p:[0,.25,0]},.6]},[64,70],[14,-6]),
 // snow: Theo's monster truck runs over the lens; its tyre is the cut to black
 S('x8','powder',2484,37.42,[[0,.45],[.6,.4],[1,.02]],{c:1,tp:37.6,p:[.26,.13,.05]},{c:1,sm:.1,p:[[0,.42,0],[.34,.2,.4]]},[74,50],[-6,0],{fine:16,sub:32}),
];
