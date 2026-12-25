/* global S, P, M, V, G, K, up, mid -- the page kit of scratch/kart/shots-worlds.mjs */
// tracks-c, A tour of the worlds: one rig in front of Mia, the same in every world, so she keeps her place in the picture and only the world changes behind her.
import {cam,crisp} from '../../kart/shots-worlds.mjs';
export const rig=cam(C=>{const m=S(0,.3);return{eye:up(P(m,[-1.45,.78,2.2]),.5),at:P(m,[.35,.68,-1]),fov:50}});
const s=(id,track,seed,at,frames)=>({...crisp,id,track,seed,at,frames,cam:rig});
export default [ s('c-beach','riptide',42,11.75,96), s('c-hills','ribbon',2854,22.25,120), s('c-canyon','gulch',42,9.6,60), s('c-snow','avalanche',42,14.85,60), s('c-toys','gauntlet',42,20.7,108) ];
