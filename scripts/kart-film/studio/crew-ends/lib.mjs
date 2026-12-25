/* Camera helpers for shots modules. In scope in the page in every camera function (C) => ({eye,at,fov,roll?}):
 S(id,sec) pose of a car averaged over +-sec · P(car,[right,up,fwd]) world point beside a car (world up) · mid(ids,sec) middle of some cars · R = the cars now
 G(s,lat,y) point on the road: s along the lap, lat to the right of its middle, y above it (smoothed bends) · up(p,h) keep p at least h above the ground
 K([[frame,v],...]) smooth key frames by shot frame (60 a second), v number or vector, natural cubic spline · k01(a,b) 0..1 between two frames with soft ends · M(a,b,x) mix · V {add,sub,mul,len,norm} · chase(id) the game's own chase camera */
const HELP=`const R=C.cars,V=C.V,S=C.smooth,P=C.relY,M=C.mix,
 kf=(p,x)=>{const n=p.length,A=v=>Array.isArray(v)?v:[v],q=p.map(([t,v])=>[t,A(v)]);let i=0;while(i<n-2&&x>q[i+1][0])i++;const a=q[i],b=q[i+1],h=b[0]-a[0],z=Math.min(1,Math.max(0,(x-a[0])/h));
  const m=C.mem.sp||(C.mem.sp=new Map()),id=JSON.stringify(p);let D=m.get(id);
  if(!D){D=q[0][1].map((_,j)=>{const N=n-1,H=i=>q[i+1][0]-q[i][0],Y=i=>q[i][1][j],s=Array(n).fill(0),c=[0],d=[0];for(let i=1;i<N;i++){const w=2*(H(i-1)+H(i))-H(i-1)*c[i-1];c[i]=H(i)/w;d[i]=(6*((Y(i+1)-Y(i))/H(i)-(Y(i)-Y(i-1))/H(i-1))-H(i-1)*d[i-1])/w}for(let i=N-1;i>0;i--)s[i]=d[i]-c[i]*s[i+1];return s});m.set(id,D)}
  const o=a[1].map((v,j)=>{const w=b[1][j],s=D[j][i],t=D[j][i+1],y=1-z;return y*v+z*w+h*h/6*((y*y*y-y)*s+(z*z*z-z)*t)});return Array.isArray(p[0][1])?o:o[0]},
 K=p=>kf(p,C.k), k01=(a,b)=>{const z=Math.min(1,Math.max(0,(C.k-a)/(b-a)));return z*z*z*(z*(6*z-15)+10)}, up=(p,h)=>[p[0],Math.max(p[1],C.groundY(p[0],p[2])+h),p[2]],
 mid=(ids,sec=.2)=>V.mul(ids.reduce((a,i)=>V.add(a,S(i,sec).pos),[0,0,0]),1/ids.length),
 G=(s,l,y)=>{const W=window.__sweep,n=W.length-1,o=[0,0,0];for(let j=-8;j<=8;j++){let x=(s*4+j*3)%n;if(x<0)x+=n;const i=Math.floor(x),f=x-i,A=W[i],B=W[i+1],w=(9-Math.abs(j))/81;['x','y','z'].forEach((q,k)=>{o[k]+=w*(A.pos[q]+(B.pos[q]-A.pos[q])*f+l*(A.lateral[q]+(B.lateral[q]-A.lateral[q])*f))})}o[1]+=y;return o},
 chase=id=>{const dt=1/60,N=80;let e,g,ew,gw,f=55;for(let i=-N;i<=0;i++){const c=C.when(C.t+i*dt)[id],s=c.spd,r=Math.min(s,1.6),w=V.add(c.pos,V.add(V.mul(c.fwd,-(1.15+.06*s)),V.mul(c.up,.69))),q=V.add(c.pos,V.add(V.mul(c.fwd,1.7),V.mul(c.up,.11))),
   tr=(x,was,want,k)=>{const d=Math.exp(-k*dt),l=dt/(Math.exp(k*dt)-1);return x.map((v,j)=>want[j]-(want[j]-was[j])*(l*(1-d)/dt)-(was[j]-v)*d)};
   if(!e){e=w;g=q;f=55+4*s}else{e=tr(e,ew,w,32+13*r*r);g=tr(g,gw,q,13);const F=55+4*s+Math.max(0,r-1)*12;f+=(F-f)*(1-Math.exp(-(F>f?9:3)*dt))}ew=w;gw=q}return{eye:e,at:g,fov:f}};`;
export const cam=f=>({toString:()=>`((C)=>{${HELP}return(${f})(C)})`});
export const real={fine:1,sub:1,shutter:.05};   // real time, no motion blur
