/* global R, V, S, P, M, K, G, ALL, up, mid -- in scope in the page, see HELP */
// THE PARTY: k1 h2 y1 s0 p1 o1. node scratch/kart/film.mjs scratch/kart/shots-worlds.mjs [--only k1]
// 60 fps, real time, one simulation step a sample (fine 1: the race stays the one in races.jsonl), no blur. Key times are shot frames (60 a second).
// The kart camera: behind or ahead, above, wide; karts whole and toy-sized in a big world; slow in, slow out.
// In scope in every camera: R cars now · S(id,sec) smoothed pose · P(car,[right,up,fwd]) world point · G(s,lat,y) the road as a rail: s along the lap, lat to the right of its middle, y over it, its bends smoothed over +-6 units
//   K([[frame,v],...]) smooth key frames (v a number or a vector) · M mix · up(p,h) keep p at least h over the ground · mid(ids) the middle of some cars
const HELP=`const R=C.cars,V=C.V,S=C.smooth,P=C.relY,M=C.mix,
 kf=(p,x)=>{const n=p.length,A=v=>Array.isArray(v)?v:[v],q=p.map(([t,v])=>[t,A(v)]);let i=0;while(i<n-2&&x>q[i+1][0])i++;const a=q[i],b=q[i+1],h=b[0]-a[0],z=Math.min(1,Math.max(0,(x-a[0])/h));
  const m=C.mem.sp||(C.mem.sp=new Map()),id=JSON.stringify(p);let D=m.get(id); // natural cubic spline: the camera's acceleration has no steps either
  if(!D){D=q[0][1].map((_,j)=>{const N=n-1,H=i=>q[i+1][0]-q[i][0],Y=i=>q[i][1][j],s=Array(n).fill(0),c=[0],d=[0];for(let i=1;i<N;i++){const w=2*(H(i-1)+H(i))-H(i-1)*c[i-1];c[i]=H(i)/w;d[i]=(6*((Y(i+1)-Y(i))/H(i)-(Y(i)-Y(i-1))/H(i-1))-H(i-1)*d[i-1])/w}for(let i=N-1;i>0;i--)s[i]=d[i]-c[i]*s[i+1];return s});m.set(id,D)}
  const o=a[1].map((v,j)=>{const w=b[1][j],s=D[j][i],t=D[j][i+1],y=1-z;return y*v+z*w+h*h/6*((y*y*y-y)*s+(z*z*z-z)*t)});return Array.isArray(p[0][1])?o:o[0]},
 K=p=>kf(p,C.k), up=(p,h)=>[p[0],Math.max(p[1],C.groundY(p[0],p[2])+h),p[2]],
 mid=(ids,sec=.2)=>V.mul(ids.reduce((a,i)=>V.add(a,S(i,sec).pos),[0,0,0]),1/ids.length),
 ALL=[0,1,2,3,'ai-0','ai-1','ai-2','ai-3'],
 G=(s,l,y)=>{const W=window.__sweep,n=W.length-1,o=[0,0,0];for(let j=-8;j<=8;j++){let x=(s*4+j*3)%n;if(x<0)x+=n;const i=Math.floor(x),f=x-i,A=W[i],B=W[i+1],w=(9-Math.abs(j))/81;['x','y','z'].forEach((q,k)=>{o[k]+=w*(A.pos[q]+(B.pos[q]-A.pos[q])*f+l*(A.lateral[q]+(B.lateral[q]-A.lateral[q])*f))})}o[1]+=y;return o};`;
// globalThis.FPS: film.mjs reads its Node constant FPS inside the page, where it does not exist
export const cam=f=>({toString:()=>`(globalThis.FPS=60,(C)=>{${HELP}return(${f})(C)})`});
export const crisp={fine:1,sub:1,shutter:.2};
export default [
 // THE DROP: Leo swells into a truck and goes through the whole pack; the camera hangs back so the hit karts stay in the picture
 {...crisp,id:'k1',track:'riptide',seed:2521,at:1844/240,frames:304,cam:cam(C=>{const l=S(3,.4);
  C.mem.leo||(C.mem.leo=window.__scene.display.cells([3])||1); // Leo's own view: in anybody else's the game makes the truck see-through while it hides their kart
  return{eye:up(P(l,K([[0,[.4,1.95,-3.4]],[40,[.45,2.2,-3.8]],[90,[.8,2.5,-3.9]],[150,[1.3,2.75,-3.9]],[190,[1.6,2.6,-3.9]],[225,[2.4,2.0,-2.9]],[262,[2.55,1.35,-1.5]],[303,[1.7,.9,-1.1]]])),.6),
   at:P(l,K([[0,[0,.5,3.2]],[70,[-.15,.4,3]],[136,[-.15,.6,2.7]],[190,[0,.6,2.7]],[225,[0,.55,1.2]],[262,[-.2,.5,-.1]],[303,[-.1,.3,-.1]]])),fov:K([[0,52],[220,52],[262,46],[303,40]])}})},
 // THE BANANA AND THE ROCKET, one take. The camera looks back down the road the whole time and backs away along it: Theo drops his banana in front of us and drives on past us,
 // Mia and Leo find it, Mia fires at the lens, we run ahead of her rocket, past Theo, and he is back in front of us long before it gets him: who shot, what, and at whom in one picture
 {...crisp,id:'h2',track:'cove',seed:2262,at:82.95,frames:304,cam:cam(C=>{
  const s=K([[0,194.1],[45,194.6],[80,196.8],[105,200.6],[126,205.6],[150,215.6],[172,223.2],[200,229.4],[240,236.8],[276,243.0],[303,246.3]]);
  return{eye:up(G(s,K([[0,2.3],[60,2.2],[105,1.9],[150,1.4],[240,.9],[303,.6]]),K([[0,1.7],[95,1.65],[140,2.1],[180,2.2],[246,1.9],[303,1.6]])),.8),
   at:G(s-K([[0,5.4],[100,5],[150,6.2],[205,5.6],[246,4.9],[303,4.2]]),K([[0,1.1],[126,.6],[170,-.1],[246,-.3],[303,-.5]]),K([[0,.35],[205,.3],[303,.4]])),fov:K([[0,46],[80,46],[126,36],[165,43],[230,47],[303,46]])}})},
 // low at the kerb: all eight come down the hill at us, and we run beside the leaders through the bend, the windmill turning behind them
 {...crisp,id:'y1',track:'ribbon',seed:1448,at:23.4,frames:203,cam:cam(C=>({
  eye:up(K([[0,[3.0,.9,-3.4]],[55,[3.5,.8,-3.5]],[85,[5.2,.75,-3.7]],[120,[8.9,.8,-4.5]],[160,[15.8,.95,-4.9]],[202,[24.0,1.1,-4.8]]]),.55),
  at:M([4.6,1.6,14],V.add(M(mid(['ai-0',0,'ai-2',1],.4),mid(ALL,.4),K([[0,0],[90,0],[150,1],[202,1]])),[.4,.45,0]),K([[0,.1],[50,.4],[90,.85],[130,1],[202,1]])),fov:K([[0,38],[60,44],[110,56],[202,56]])}))},
 // low on the bend under the crest: they come over it against the sky, land in front of us and slide past
 {...crisp,id:'s0',track:'powder',seed:856,at:3.75,frames:203,cam:cam(C=>{ // it turns at its own calm pace: ahead of them, with them, behind them
  const e=up(K([[0,[76.8,.95,5.2]],[70,[77.1,1.0,5.8]],[110,[77.7,1.4,9.0]],[202,[77.4,2.1,24]]]),.5),a=K([[0,199],[22,196],[45,184],[65,162],[85,137],[110,114],[140,106],[202,113]])*Math.PI/180;
  return{eye:e,at:V.add(e,[8*Math.cos(a),K([[0,.15],[60,-.75],[120,-.8],[202,-.7]]),8*Math.sin(a)]),fov:K([[0,42],[60,54],[202,54]])}})},
 // the loop: in at the bottom, over the top on their heads, and out
 {...crisp,id:'p1',track:'helix',seed:301,at:39.2,frames:202,cam:cam(C=>({
  eye:K([[0,[17.6,2.6,-22.6]],[45,[18.6,3.9,-19.6]],[88,[19.6,6.0,-15.9]],[122,[19.6,6.1,-15.7]],[165,[18.6,4.2,-18.2]],[201,[18.0,3.2,-19.4]]]),
  at:K([[0,[18.2,2.9,-12]],[45,[18.4,5.0,-11.6]],[88,[18.3,7.5,-11.1]],[122,[18.1,7.5,-10.9]],[165,[18.0,4.2,-9.8]],[201,[17.8,2.5,-9.2]]]),fov:K([[0,54],[69,51],[104,50],[201,49]])}))},
 // one puddle, seven karts: the camera stands and watches
 {...crisp,id:'o1',track:'gulch',seed:3335,at:11.08,frames:203,cam:cam(C=>({
  eye:G(140,3.1,2.9),at:G(K([[0,130.8],[117,131.2],[202,133.3]]),K([[0,-.1],[111,-.2],[202,-1.0]]),.3),fov:36}))},
];
