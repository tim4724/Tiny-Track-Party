import {cam, real} from './lib.mjs';

// Riptide. Lead the pack past the pickups, then settle between the two pier lamps.
export default [{
  ...real, id:'end-a', track:'riptide', seed:3113, at:48.5, frames:345,
  cam:cam(C=>{
    C.mem.t||(C.mem.t=window.__scene.display.cells([2])||1);
    // Road distance, lateral offset, absolute eye height, bearing, lens, horizon.
    // (producer: 42 frames more in front, so that the address stands for four and a half seconds; Astra's keys start at 0)
    const Q=C.k-42, move=kf([
      [-42,[169.1,1.78, 1.76, 4, 56, 0.545]],
      [-20,[172.95,1.78,1.95, 14, 56, 0.545]],
      [0,  [176.4, 1.78, 2.04, 23, 56, 0.545]],
      [18, [179.5, 1.78, 2.04, 31, 55, 0.55]],
      [33, [182.2, 1.78, 1.95, 37, 55, 0.55]],
      [48, [184.9, 1.78, 1.82, 41, 55, 0.55]],
      [78, [190.1, 1.78, 1.37, 46, 55, 0.55]],
      [108,[195.6, 1.78, 1.08, 49, 54, 0.55]],
      [123,[198.6, 1.86, 1.09, 49, 54, 0.553]],
      [138,[201.7, 2, 1.16, 48, 55, 0.56]],
      [153,[205.1, 2.09, 1.29, 46, 56, 0.566]],
      [168,[208.2, 2.12, 1.2, 45, 55, 0.569]],
      [183,[211.25,2.1, 1.01, 45.5, 51, 0.57]],
      [198,[214.5, 2.02, 0.95, 49, 48, 0.57]],
      [213,[218.2, 1.8, 1.05, 56, 46, 0.57]],
      [228,[222.5, 1.15, 1.15, 64, 42, 0.57]],
      [243,[227.5, 0, 1.12, 69, 34, 0.57]],
      [258,[231.65,-1.23, 0.93, 74, 26, 0.57]],
      [273,[233.72,-1.84, 0.71, 77.5, 21.3, 0.57]],
      [285,[233.95,-1.92, 0.64, 78.3, 20.5, 0.56]]
    ],Q);
    const [s,l,y,pan,fov,horizon]=M(move,[233.95,-1.92,0.64,78.3,20.5,0.56],k01(306,326));
    const eye=G(s,l,0),b=pan*Math.PI/180;
    eye[1]=y;
    const rise=(2*horizon-1)*Math.tan(fov*Math.PI/360);
    return {eye,at:V.add(eye,[Math.cos(b),rise,Math.sin(b)]),fov};
  })
}];
