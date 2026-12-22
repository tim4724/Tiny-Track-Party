/* global R, u, V, S, P, M, K, kf, E, hand, up, aim -- in scope in the page, see HELP */
// HERO RACE: tidepool, seed 597. node scripts/film/film.mjs scripts/film/shots-hero.mjs [--only a1,d6] [--scale 2]
// Every camera is written in the page with these helpers in scope (shoot() glues them on):
//   R cars now · S(id,sec) steadicam pose · P(car,[right,up,fwd]) world point · kf([[u,v],...]) smooth key frames over the shot
//   (v a number or a vector) · K([[k,v],...]) the same, keyed on shot frames · hand(amp) a breath of handheld · up(p,h) keep p at least h over the ground · aim(eye,p,sx,sy,fov) the point to look at so that p lands at sx,sy of the picture
const HELP=`const R=C.cars,u=C.u,V=C.V,S=C.smooth,P=C.relY,E=(a,b)=>C.ease((u-a)/(b-a)),M=C.mix,
 kf=(p,x=u)=>{const n=p.length,A=v=>Array.isArray(v)?v:[v],q=p.map(([t,v])=>[t,A(v)]);let i=0;while(i<n-2&&x>q[i+1][0])i++;const a=q[i],b=q[i+1],h=b[0]-a[0],z=Math.min(1,Math.max(0,(x-a[0])/h));
  const d=(k,j)=>{const g=m=>(q[m+1][1][j]-q[m][1][j])/(q[m+1][0]-q[m][0]);if(k===0)return g(0);if(k===n-1)return g(n-2);const l=g(k-1),r=g(k);return l*r<=0?0:2*l*r/(l+r)};
  const o=a[1].map((v,j)=>{const z2=z*z,z3=z2*z;return(2*z3-3*z2+1)*v+(z3-2*z2+z)*h*d(i,j)+(3*z2-2*z3)*b[1][j]+(z3-z2)*h*d(i+1,j)});return Array.isArray(p[0][1])?o:o[0]},
 K=p=>kf(p,C.k), hand=a=>[0,1,2].map(j=>a*(Math.sin(C.T*(5.1+j*1.7)+j*2)+.6*Math.sin(C.T*(11.3+j*2.3)+j))),
 up=(p,h)=>[p[0],Math.max(p[1],C.groundY(p[0],p[2])+h),p[2]],
 aim=(eye,p,sx,sy,fov)=>{const d=V.sub(p,eye),t=Math.tan(fov*Math.PI/360),a=Math.atan2(d[2],d[0])-Math.atan((sx-.5)*2*t*16/9),b=Math.atan2(d[1],Math.hypot(d[0],d[2]))+Math.atan((sy-.5)*2*t);return V.add(eye,[Math.cos(b)*Math.cos(a)*5,Math.sin(b)*5,Math.cos(b)*Math.sin(a)*5])};`;
export const shoot=f=>({toString:()=>`(C)=>{${HELP}return(${f})(C)}`});
export const race={fine:4,sub:10}, dusk={...race,dusk:true};   // dusk: cold open and last lap, the golden hour
export default [
 // ---- cold open -------------------------------------------------------------------------------------------------
 // slow motion on Mia's front wheel, then the world catches up and Theo is there to be caught
 // the film's first image: Theo rips past the lens, Mia right behind him tears it round and drags it after her into the sun
 {...dusk,id:'a1',at:86.0,frames:60,fine:32,sub:128,speed:[[0,1],[.051,.9],[.085,1.7],[.102,2],[.153,2],[.186,.4],[.237,.22],[.339,.22],[.458,.95],[.525,.9],[.746,.62],[1,.64]],cam:shoot(C=>{const m=S(0,.12),e=P(C.when(86.27)[1],[.75,.09,0]);
  return{eye:up(V.add(M(e,P(m,K([[0,[.66,.11,-.85]],[36,[.6,.16,-1.0]],[59,[.64,.25,-1.5]]])),K([[0,0],[13,0],[25,.95],[32,1],[59,1]])),hand(.012)),.05),
   at:M(M(P(R[1],[0,.25,0]),P(R[0],[0,.28,0]),K([[0,0],[2.5,.1],[5,1],[59,1]])),M(P(m,[.1,.2,.35]),V.add(R[1].pos,[0,.2,0]),.62),K([[0,0],[13,0],[28,1],[59,1]])),
   fov:K([[0,22],[3,32],[5,17],[7,18],[9,26],[12,60],[26,60],[59,42]]),roll:K([[0,-3],[6,-8],[13,6],[34,0],[59,0]])}})},
 // through the item boxes at bumper height, up and over into the arch
 // at her front wheel, bumper height, through the item boxes: one bursts over the lens and leaves Theo in the arch
 {...dusk,id:'a2',at:87.92,frames:40,fine:32,sub:64,cam:shoot(C=>{const m=S(0,.15);
  return{eye:V.add(P(m,K([[0,[.6,.13,-.5]],[20,[.58,.12,-.25]],[39,[.6,.12,.08]]])),hand(.01)),at:M(P(m,[-.1,.34,2.2]),V.add(R[1].pos,[0,.35,0]),K([[0,.35],[39,.55]])),fov:K([[0,56],[20,72],[39,60]])}})},
 {...dusk,id:'a4',at:89.17,frames:30,speed:.36,cam:shoot(C=>{const t=S(1,.3);
  return{eye:V.add(P(t,kf([[0,[.62,.3,4.6]],[1,[.5,.24,3.3]]])),hand(.004)),at:M(P(t,[-.1,.27,0]),P(S(0,.3),[0,.27,0]),.1),fov:18}})},
 // ---- the grid --------------------------------------------------------------------------------------------------
 // held breath: a tyre, a headlight, her nose, and the two of them side by side
 {...race,id:'b4',at:0,frames:50,speed:.01,sub:24,cam:shoot(C=>{const m=R[0],t=R[1];
  return{eye:K([[0,P(t,[1.0,.12,.72])],[16,P(t,[.42,.19,1.0])],[32,P(m,[.2,.12,1.02])],[49,P(m,[-.6,.13,1.0])]]),at:K([[0,P(t,[.2,.14,.3])],[16,P(t,[.1,.27,.38])],[32,P(m,[.06,.21,.35])],[49,P(m,[.3,.3,-.1])]]),fov:K([[0,24],[16,31],[32,40],[49,54]])}})},
 // GO: the front rows explode past the lens on both sides; Mia and Theo push it before them
 {...race,id:'b6',at:0,frames:40,fine:32,sub:64,cam:shoot(C=>{const g=C.mem.g||(C.mem.g=JSON.parse(JSON.stringify(R[0]))),m=S(0,.12),t=S(1,.12),q={...m,pos:M(m.pos,t.pos,.5)};
  return{eye:up(V.add(M(P(g,[.5,.09,4.75]),P(q,K([[0,[0,.1,1.9]],[24,[.06,.12,1.45]],[39,[-.12,.13,1.25]]])),K([[0,0],[7,0],[19,1],[39,1]])),hand(.014)),.07),at:M(P(g,[.5,.4,0]),P(q,[0,.36,0]),K([[0,0],[8,0],[19,1],[39,1]])),fov:K([[0,60],[14,72],[39,62]]),roll:K([[0,0],[16,-3],[39,4]])}})},
 // ---- the race goes wrong ---------------------------------------------------------------------------------------
 {...race,id:'c1',at:3.3,frames:40,fine:8,sub:32,cam:shoot(C=>{const m=S(0,.35);
  return{eye:up(M([10.5,8.5,10.5],P(m,[.85,.17,-1.3]),K([[0,.36],[8,.62],[20,.955],[28,1],[39,1]])),.11),at:P(m,[0,K([[0,.2],[39,.42]]),K([[0,.2],[39,2.4]])]),fov:K([[0,40],[20,62],[39,64]]),roll:K([[0,-9],[18,6],[39,0]])}})},
 // from the road beside her rear wheel: the truck fills the sky, near-freeze on the hit, then she is thrown round the lens
 {...race,id:'c3',at:8.335,frames:50,fine:16,sub:32,speed:[[0,.6],[.2,.5],[.27,.14],[.3,.08],[.45,.08],[.53,.6],[.8,.7],[1,.4]],cam:shoot(C=>{const b={...C.when(8.617)[0],pos:S(0,.1).pos};
  return{eye:up(V.add(P(b,K([[0,[.95,.08,.15]],[14,[.8,.07,-.2]],[24,[.82,.07,-.15]],[49,[.4,.08,.82]]])),hand(.01)),.06),at:M(P(b,K([[0,[-.05,.42,-.35]],[24,[-.05,.55,-.4]],[49,[.05,.38,0]]])),V.add(R['ai-2'].pos,[0,.6,0]),K([[0,.4],[14,.6],[28,.5],[49,.25]])),fov:K([[0,58],[14,72],[49,70]]),roll:K([[0,-4],[14,-10],[49,4]])}})},
 {...race,id:'c5',at:23.72,frames:30,fine:8,sub:32,speed:[[0,.6],[.25,.6],[.42,1],[1,1]],shutter:.8,cam:shoot(C=>{const m=S(0,.12);
  return{eye:up(V.add(P(m,K([[0,[.34,.1,-.95]],[9,[.36,.09,-.92]],[15,[.3,.09,-1.25]],[29,[-.4,.09,-.72]]])),hand(.018)),.075),at:P(m,[0,.42,2.5]),fov:K([[0,50],[9,52],[15,82],[29,84]]),roll:K([[0,0],[15,-4],[29,5]])}})},
 // between the two at wheel height: Leo on the right, Mia's boost goes through on the left and he drops back
 {...race,id:'c6',at:24.25,frames:40,fine:16,sub:32,speed:[[0,.95],[.25,.95],[.32,.35],[.55,.33],[.7,.85],[1,.85]],cam:shoot(C=>{const l=S(3,.15),m=S(0,.15);
  return{eye:up(V.add(M(P(l,K([[0,[.72,.12,1.25]],[20,[.95,.11,.95]],[39,[.95,.12,.9]]])),P(m,[-.62,.12,1.1]),K([[0,0],[17,0],[32,.95],[39,1]])),hand(.01)),.07),at:M(P(l,[.3,.34,-.1]),P(m,[0,.36,0]),K([[0,.3],[11,.42],[17,.48],[28,.93],[39,1]])),fov:K([[0,44],[14,66],[24,66],[39,43]]),roll:K([[0,0],[18,5],[39,-3]])}})},
 // she slides off the oil at the lens, the signs fly; cut: she has stopped, and Theo rips past her
 {...race,id:'c7',at:41.47,frames:40,fine:8,sub:32,speed:[[0,1],[.13,.9],[.16,.3],[.36,.34],[.46,1.8],[.7,2.4],[.88,1],[1,.6]],cam:shoot(C=>{const m=S(0,.15),o=C.when(41.6)[0],q=S(0,.3);
  return C.k<17?{eye:up(P(o,K([[0,[-1.45,.12,2.9]],[8,[-1.35,.1,3.05]],[17,[-1.15,.08,3.35]]])),.08),at:P(m,[0,K([[0,.2],[17,.34]]),0]),fov:K([[0,30],[17,58]]),roll:-4}
   :{eye:up(V.add(P(q,K([[17,[1.15,.32,-1.75]],[39,[1.15,.17,-1.35]]])),hand(.01)),.08),at:P(q,K([[17,[.4,.24,1]],[39,[.7,.36,2]]])),fov:K([[17,48],[39,58]])}})},
 // ---- the last lap ----------------------------------------------------------------------------------------------
 // the last lap in one breath: red after purple down to the boxes, the arch and the light
 {...dusk,id:'c9',at:85.3,frames:60,fine:4,sub:24,cam:shoot(C=>{const m=S(0,.5);
  return{eye:V.add(P(m,K([[0,[-1.0,.24,-1.45]],[30,[-1.1,.55,-2.2]],[59,[-.9,.92,-3.1]]])),hand(.008)),at:M(P(S(0,.4),K([[0,[0,.62,3]],[30,[0,.85,3.5]],[59,[.1,.1,4]]])),V.add(S(1,.4).pos,[0,.5,0]),K([[0,.4],[59,.55]])),fov:K([[0,54],[59,33]])}})},
 {...dusk,id:'d1',at:87.9,frames:40,cam:shoot(C=>{const m=S(0,.2);
  return{eye:V.add(P(m,kf([[0,[-.62,.24,-1.0]],[.5,[-.7,.3,-2.0]],[1,[-.75,.36,-3.1]]])),hand(.01)),at:M(P(m,[-.1,.28,0]),V.add(R[1].pos,[0,.28,0]),kf([[0,.3],[.5,.42],[1,.44]])),fov:kf([[0,60],[.5,36],[1,23]])}})},
 // the white nose leaves over Mia's bonnet; the camera swings after it to Theo in the arch
 {...dusk,fx:'plate',id:'d4',at:89.625,frames:60,fine:16,sub:24,speed:[[0,.6],[.05,.1],[.2,.09],[.45,.12],[.75,.19],[1,.42]],cam:shoot(C=>{const m=S(0,.12);
  return{eye:V.add(P(m,K([[0,[.66,.12,1.62]],[20,[.95,.17,1.4]],[36,[.95,.25,.4]],[59,[.66,.32,-.05]]])),hand(.004)),at:M(P(m,K([[0,[-.1,.3,.45]],[20,[0,.4,.55]],[59,[0,.4,1.5]]])),V.add(R[1].pos,[0,.4,0]),K([[0,0],[15,0],[29,.4],[44,.68],[59,.84]])),fov:K([[0,46],[20,44],[59,33]])}})},
 // beside the rocket, from above down to the road; the gap from its white nose to Theo's spare wheel closes right up to the cut
 {...dusk,fx:'plate',id:'d5',at:90.075,frames:50,fine:16,shutter:1,sub:32,speed:[[0,.19],[.3,.125],[.6,.13],[1,.3]],cam:shoot(C=>{const r=C.rockets[0]||C.when(90.6).rockets[0],f=K([[0,56],[25,60],[49,62]]),
  e=up(V.add(P(r,K([[0,[.6,.32,-1.0]],[25,[1.02,.05,-.6]],[49,[1.05,-.13,-.52]]])),hand(K([[0,.006],[49,.016]]))),.05);
  return{eye:e,at:aim(e,P(r,[0,0,.35]),K([[0,.36],[25,.35],[49,.43]]),.5,f),fov:f,roll:K([[0,8],[49,-4]])}})},
 // round Theo from his face to the rocket at his back, slower and slower; the hit cuts to a wide lens under his bumper
 {...dusk,fx:'plate',id:'d6',at:90.436,frames:50,fine:16,sub:24,speed:[[0,.42],[.2,.34],[.33,.12],[.404,.08],[.41,.2],[.55,.24],[1,.62]],cam:shoot(C=>{const b=C.when(90.6)[1],t={...b,pos:S(1,.12).pos};
  return C.k<20?{eye:V.add(P(t,K([[0,[1.9,.4,3.0]],[9,[2.05,.3,1.1]],[19.6,[1.6,.1,-1.05]]])),hand(.003)),at:P(t,K([[0,[.1,.4,-.4]],[10,[0,.42,-.55]],[19.6,[0,.42,-.38]]])),fov:K([[0,21],[10,33],[19.6,38]])}
   :{eye:V.add(P(t,K([[20,[.8,.06,-.04]],[34,[.76,.07,.2]],[49,[.7,.1,1.3]]])),hand(.008)),at:P(t,K([[20,[0,.35,-.3]],[34,[0,.36,-.18]],[49,[0,.32,-.1]]])),fov:K([[20,74],[49,62]]),roll:K([[20,11],[34,8],[49,2]])}})},
 // Theo still spinning; Mia bursts by on the left and tears the camera round into the open road
 {...dusk,fx:'plate',id:'d7',at:91.15,frames:30,fine:32,sub:64,speed:[[0,.7],[.35,.5],[.6,.5],[1,1]],cam:shoot(C=>{const b=C.when(90.6)[1],t={...b,pos:S(1,.12).pos};
  return{eye:V.add(M(P(t,K([[0,[.42,.11,1.5]],[8,[.32,.1,1.55]],[20,[-.16,.09,1.65]],[29,[-.16,.09,1.7]]])),P(S(0,.1),[-.42,.22,-1.15]),K([[0,0],[20,0],[27,.9],[29,1]])),hand(.01)),
   at:M(M(P(t,[.2,.34,0]),R[0].pos,.1),P(R[0],K([[0,[0,.3,0]],[20,[0,.3,0]],[29,[-.2,.5,2]]])),K([[0,0],[10,0],[17,.85],[20,1],[29,1]])),fov:K([[0,48],[20,62],[29,58]])}})},
 // her rear wheel holds the left of the picture: Theo's boost brings him back, and both leave the crest into the gold
 {...dusk,id:'d8',at:95.45,frames:40,fine:8,sub:24,speed:[[0,1.1],[.7,1.1],[.82,.42],[1,.38]],cam:shoot(C=>{const m=S(0,.15),f=K([[0,34],[14,24],[24,25],[39,30]]),
  e=up(V.add(P(m,K([[0,[-.62,.16,1.0]],[20,[-.58,.15,1.05]],[39,[-.64,.12,.85]]])),hand(.008)),.07),
  a=aim(e,P(m,[-.25,.2,-.3]),.2,K([[0,.6],[12,.66],[22,.7]]),f),b=M(P(m,K([[0,[-.32,.24,0]],[39,[-.26,.34,-.3]]])),V.add(R[1].pos,[0,.3,0]),K([[0,.35],[12,.64],[39,.6]]));
  return{eye:e,at:V.add(e,M(V.norm(V.sub(a,e)),V.norm(V.sub(b,e)),K([[0,0],[21,0],[31,1],[39,1]]))),fov:f}})},
 {...dusk,id:'d9',at:100.634,frames:60,fine:16,sub:24,speed:[[0,1],[.22,1],[.32,.182],[.764,.182],[.86,.06],[1,.06]],cam:shoot(C=>{const l=C.when(101.3875)[0]; // the eye never leaves the plane of the line: noses meet the pillar when they meet the line
  return{eye:P(l,K([[0,[1.05,.06,0]],[24,[1.05,.035,0]],[46,[.32,.035,0]],[59,[.26,.035,0]]])),at:M(V.add(M(R[0].pos,R[1].pos,.42),[0,K([[0,.46],[14,.36]]),0]),P(l,K([[0,[-1,.6,-.95]],[20,[-1,.6,-.95]],[30,[-1,.6,-.7]],[46,[-1.5,.58,-.55]],[59,[-1.5,.56,-.12]]])),K([[0,0],[7,0],[19,1],[59,1]])),fov:K([[0,11],[8,18],[18,54],[59,56]])}})},
];
