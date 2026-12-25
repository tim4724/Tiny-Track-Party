import {cam,crisp} from '../../kart/shots-worlds.mjs';

const race = {...crisp, track:'riptide', seed:2521};
const leo = {...race, hud:true, cells:1, seat:3};

export default [
  // The slot settles on the truck at f122. Keep it for nine frames.
  {...leo, id:'b1', at:5.5, frames:131},

  // Grow at f4. Round the bend in front of Leo as green and purple split.
  {...race, id:'b2', at:461/60, frames:94, cam:cam(C=>{
    if (!C.mem.leo) { window.__scene.display.cells([3]); C.mem.leo = true; }
    const s = K([[0,67.43],[13,69.86],[49,77.37],[79,83.7],[103,88.9]]);
    const [lead,lat,h] = K([[0,[1.16,3.98,.9]],[25,[3.18,2.65,1.02]],[55,[4.04,.58,1.07]],[94,[3.00,.72,1.54]]]);
    const pan = C.ease((C.k-41)/15) * C.ease((85-C.k)/29);
    return {
      eye:up(G(s+lead,lat-.24*pan,h+.22*pan),.45),
      at:G(
        s+K([[0,1.18],[28,.33],[60,.24],[94,.26]]),
        K([[0,-.52],[28,-.6],[68,-1.06],[103,-1.55]])-.51*pan,
        K([[0,.47],[23,.49],[51,.27],[72,.44],[94,.71]])+.075*pan
      ),
      fov:38+6*pan,
    };
  })},

  // Stay on the right. Fall behind to see red slide by and the leader pull clear.
  {...race, id:'b3', at:9.25, frames:87, cam:cam(C=>{
    if (!C.mem.leo) { window.__scene.display.cells([3]); C.mem.leo = true; }
    const s = K([[0,86.85],[39,95.67],[63,101.23],[87,106.93]]);
    const [lead,lat,h] = K([[0,[-1.72,2.72,1.46]],[39,[-1.40,2.73,1.47]],[70,[-2.15,2.6,1.55]],[87,[-3.05,2.38,1.58]]]);
    const close = C.ease((70-C.k)/49);
    return {
      eye:up(G(s+lead-.57*close,lat-.92*close,h),.45),
      at:G(s+K([[0,1.66],[40,1.34],[72,.98],[87,.88]]),-1.34-.18*close,.42),
      fov:43-5*close,
    };
  })},

  // Cut on 2nd at race 12.00. Keep the shrink as a spare ending.
  {...leo, id:'b4', at:10.7, frames:144},
];
