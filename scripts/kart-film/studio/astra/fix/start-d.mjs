import {cam,real} from '../../crew-ends/lib.mjs';

const race={...real,track:'ribbon',seed:63018};
const at=111.65, cut=177;

export default [
  {...race,id:'start-d1',at,frames:cut,cam:cam(C=>{
    // Let Mia drive away from the lens as the peel clears her bumper.
    const m=S(0,.42), z=k01(88,124);
    const [x,y,w,yaw,pitch]=K([
      [ 88,[-21.70,1.73,56.20,40,11]],
      [108,[-24.70,1.62,59.00,33,12]],
      [125,[-26.75,1.30,61.53,23,14]],
      [140,[-28.27,1.29,64.03,12.5,11]],
      [150,[-28.88,1.36,65.47, 5,10.3]],
      [157,[-29.17,1.41,66.19, 0,10.8]],
      [166,[-29.45,1.43,66.76,-5,12.2]],
      [176,[-29.57,1.43,66.99,-8,13]]
    ]);
    const a=yaw*Math.PI/180;
    const eye=M(P(m,[.32,1.02,-2.62]),[x,y,w],z);
    const aim=M(P(m,[0,.44,1.05]),[x-3.68*Math.sin(a),y-3.68*Math.tan(pitch*Math.PI/180),w+3.68*Math.cos(a)],z);
    return {eye,at:aim,fov:43};
  })},
  {...race,id:'start-d2',at:at+cut/60,frames:445-cut,cam:cam(C=>{
    // Match the peel, then move out to the kerb to line it up with
    // Ava's front right wheel just before the spin.
    const [tx,ty,tz,pan,tilt,lens]=K([
      [  0,[-30.75,1.31,70.64,41.5,  8,43]],
      [ 26,[-31.61,1.33,70.12,55.5,  8,40]],
      [ 41,[-32.19,1.36,69.82,63.5,  8,37]],
      [ 52,[-32.53,1.36,70.06,68.5,8.5,35]],
      [ 69,[-32.76,1.30,71.94,72.0, 12,36]],
      [ 89,[-32.62,1.25,73.64,71.5, 14,37]],
      [110,[-32.34,1.20,75.00,67.0, 15,38]],
      [127,[-31.97,1.18,76.26,60.7, 16,39]],
      [140,[-31.58,1.18,77.24,59.0, 16,39]],
      [155,[-30.89,1.18,78.85,59.0, 16,39]],
      [168,[-29.68,1.18,80.38,59.0, 16,39]],
      [182,[-28.18,1.18,81.19,59.0, 16,39]],
      [198,[-26.35,1.18,81.36,59.0, 16,39]]
    ]);
    // Lock the angles and focal length while tracking alongside Ava.
    const locked=M([pan,tilt,lens],[59,16,39],k01(130,140));

    // Blend in a separate rise so the spline through the hit stays intact.
    // Open out over the peels, then settle looking down the finish straight.
    const hold=[-27.10,3.92,84.86,102,13,40];
    const wide=K([
      [145,[-31.37,1.18,77.73,59.0,16.0,39.0]],
      [155,[-30.89,1.22,78.85,59.9,16.1,39.7]],
      [170,[-30.24,1.68,80.52,66.6,17.0,44.5]],
      [190,[-29.42,2.80,82.35,77.8,17.8,50.5]],
      [210,[-28.33,3.60,83.67,89.0,16.8,48.0]],
      [230,[-27.39,3.88,84.60,98.6,15.0,43.0]],
      [250,hold],[267,hold]
    ]);
    const move=M([tx,ty,tz,...locked],wide,k01(145,158));
    const [x,y,z,yaw,pitch,fov]=M(move,hold,k01(235,252));
    const a=yaw*Math.PI/180,p=pitch*Math.PI/180;
    return {eye:[x,y,z],at:[x+Math.sin(a),y-Math.tan(p),z-Math.cos(a)],fov};
  })}
];
