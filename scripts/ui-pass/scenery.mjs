/* global window */
// Cup postcards, photographed on the actual circuits before the field
// reaches each landmark. Frame for the centre crop on short phones.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT,serveApp,launchBrowser,encode} from '../lib/capture.mjs';
import {prepareArtwork} from '../lib/artwork-capture.mjs';

const views = [
  // Cup, circuit, set piece, eye and target relative to the road, vertical FOV
  ['beach','cove','set-palm-stand',[-9,-1,4.7],[.3,8.5,2],40],
  ['snow','powder','set-snowman-field',[-7,1,2],[0,-6.8,1.5],41],
  ['backyard','ribbon','set-windmill',[8,-4,4],[0,10,3.6],35],
  ['canyon','gulch','set-headframe',[19,4,6],[0,0,3.8],46],
  ['rooftop','skysnake','set-board-teddy',[-7,3,4],[0,-6,2.4],46]
];
const app=await serveApp();
let browser;
try {
  browser=await launchBrowser({fixedFrames:true});
  const page=await browser.page({viewport:{width:1280,height:720},deviceScaleFactor:1});
  for (const [cup,track,model,eye,target,fov] of views) {
    if(process.argv.length>2 && !process.argv.includes(cup))continue;
    await prepareArtwork(page,app.port,{key:'racing',params:{track,players:1,detail:'full',seed:1,hud:0},moment:{frame:295}},1);
    await page.evaluate(({track,model,eye,target,fov})=>{
      const {display}=window.__scene;
      const piece=display.setLayout().pieces.find(p=>p.model===model);
      if(!piece)throw Error('Missing '+model+' on '+track);
      const [{pos,tangent,lateral}]=display.trackFrames(track,[piece.s]);
      const world=([a,b,h])=>({
        x:pos.x+tangent.x*a+lateral.x*b,
        y:pos.y+h,
        z:pos.z+tangent.z*a+lateral.z*b
      });
      display.cellLook(0,world(eye),world(target),fov);
      if(!display.repaint())throw Error('Missing cup frame');
    },{track,model,eye,target,fov});
    const bytes=await encode(page,await page.screenshot(),{width:896,height:504,type:'image/webp',quality:.945});
    fs.writeFileSync(path.join(ROOT,'scratch/ui-pass/captures','cup-'+cup+'.webp'),bytes);
    console.log(cup,track,bytes.length);
  }
} finally {
  await browser?.close();
  app.close();
}
