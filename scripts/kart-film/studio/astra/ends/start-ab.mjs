import {cam, real} from '../../crew-ends/lib.mjs';

export default [
  {
    ...real, id:'start-a', track:'tidepool', seed:3298, at:39.6, frames:391,
    cam:cam(C=>{
      // Keep the original spline intact so its tangents through both passes stay fixed.
      const pass=K([
        [  0,[ 97, .18,2.38, .92,.49,42]],
        [ 48,[ 65, .12,2.46,1.00,.49,42]],
        [ 84,[ 39, .12,2.53,1.10,.51,43]],
        [125,[ 20, .20,2.60,1.22,.55,44]],
        [155,[ 12, .29,2.67,1.32,.56,44]],
        [183,[  9,-.04,2.72,1.32,.56,44]],
        [216,[  6,-.65,2.90,1.30,.58,42]],
        [246,[ -5,-.69,3.54,1.20,.69,36]],
        [264,[-13,-.59,4.12,1.44,.68,32]],
        [282,[-19,-.60,4.64,1.97,.60,28]],
        [300,[-24,-.71,5.04,2.18,.56,26]],
        [324,[-30,-.90,5.27,2.25,.56,25]],
        [345,[-36,-1.0,5.32,2.02,.58,25]],
        [365,[-42,-1.08,5.34,1.48,.61,25]]
      ]);
      // Float over the crest, then settle low with the bend running up to the left.
      const bend=K([
        [230,[  1,-.72,3.18,1.24,.63,39]],
        [249,[ -5,-.70,3.41,1.19,.69,38]],
        [270,[-10,-.66,3.26,1.39,.76,41]],
        [288,[-15,-.65,3.10,1.65,.86,43]],
        [306,[-22,-.64,3.12,1.49,.79,42]],
        [324,[-30,-.62,3.17,1.32,.68,40]],
        [345,[-39,-.61,3.20,1.16,.65,38]],
        [366,[-48,-.61,3.22,1.09,.64,37]],
        [390,[-58,-.61,3.22,1.09,.64,37]]
      ]);
      const [yaw,side,back,height,aim,fov]=M(pass,bend,k01(230,260));
      const a=yaw*Math.PI/180,s=Math.sin(a),c=Math.cos(a);
      const [x,y,z]=S(0,.38).pos;
      const at=[x+side*c,y+aim,z+side*s];
      return {eye:[at[0]-back*s,y+height,at[2]+back*c],at,fov};
    })
  },
  {
    ...real, id:'start-b', track:'tidepool', seed:3298, at:35.1, frames:405,
    cam:cam(C=>{
      // Follow her through the boxes. Ease to a stop on the rear bumper's
      // drop point, just to the right of the oncoming pack.
      const [yaw,side,back,height,aim,fov]=K([
        [  0,[ 59,.14,2.54,.95,.46,39]],
        [ 60,[ 82,.10,3.15,1.18,.54,32]],
        [120,[ 91,.06,3.04,1.22,.55,34]],
        [174,[ 95,.02,2.42,1.12,.52,43]],
        [207,[ 90,.04,2.28, .83,.46,43]],
        [235,[ 79,.02,2.06, .55,.40,42]],
        [258,[ 74,  0,1.74, .51,.46,41]],
        [271,[ 74,  0,1.74, .51,.46,41]],
        [285,[ 74,  0,1.74, .51,.46,41]]
      ]);
      const a=yaw*Math.PI/180,s=Math.sin(a),c=Math.cos(a);
      const [x,y,z]=S(0,.32).pos;
      const blend=k01(214,248);
      const anchor=[36.80-.56*Math.log1p(Math.exp((36.80-x)/.56)),M(y,.02,blend),M(z,.31,blend)];
      const at=V.add(anchor,[side*c,aim,side*s]);
      return {eye:V.add(at,[-back*s,height-aim,back*c]),at,fov};
    })
  }
];
