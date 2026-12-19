/* global window */
// Title photographs from the browser game. Use the same fixed-step race and
// camera API as the launcher bake. The 16:9 master also supplies wider crops.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT, serveApp, launchBrowser, encode, displayURL, hideChrome} from '../lib/capture.mjs';
import {prepareArtwork} from '../lib/artwork-capture.mjs';

const photos = [
  // id, circuit, seed, frame at 60 Hz, driver, camera, look-at, vertical field of view
  ['riptide','riptide',9,2307,0,[1.47,-.735,.728],[.085,.06,.36],43],
  ['cove','cove',10,2094,0,[1.38,-1.03,.72],[.066,.136,.325],44],
  ['skyline','skyline',5,408,'ai-1',[1.42,-.8,.8],[.09,.025,.365],44],
  ['ribbon','ribbon',1,200,'ai-2',[1.37,-.42,.51],[0,.02,.35],46],
  ['powder','powder',1,200,'ai-2',[1.37,-.42,.51],[0,.02,.35],46],
  ['crag','crag',4,215,'ai-2',[1.32,-.68,.64],[-.045,.025,.365],48],
  ['bridge','riptide',1,918,'ai-2',[1.38,-1.03,.82],[.052,.035,.395],42],
];
const dir=path.join(ROOT,'scratch/ui-pass/captures');
fs.mkdirSync(dir,{recursive:true});
// Hold the lobby's own demo on a bend. In both layouts the live picture
// has to stay legible through the open area between the top and bottom UI.
async function lobbyDemo(page,track,frame) {
  await page.goto(displayURL(app.port,{scenario:'lobby',players:4,dpr:2,track,picked:'cup',detail:'full'}));
  await page.waitForFunction(()=>window.__lobbyDemo?.active&&window.__scene?.sceneBuilt()&&window.__pump,
    null,{timeout:90000,polling:150});
  await hideChrome(page);
  await page.locator('#lobby').evaluate(lobby => lobby.classList.add('hidden'));
  await page.evaluate(n=>{
    const s=window.__scene;
    s.stop();
    s.setFixedStep(1/60);
    for(let i=0;i<n;i++){
      s.setUndrawn(i!==n-1);
      s.start();
      s.pauseAfterFrame();
      window.__pump(1000/60);
    }
  },frame);
  const bytes=await encode(page,await page.screenshot(),{width:2560,height:1440,type:'image/webp',quality:.92});
  fs.writeFileSync(path.join(dir,'demo-'+track+'.webp'),bytes);
  console.log('lobby',track,frame,bytes.length);
}
const app=await serveApp();
let browser;
try {
  browser=await launchBrowser({fixedFrames:true});
  const page=await browser.page({viewport:{width:1920,height:1080},deviceScaleFactor:2});
  const requested=process.argv.slice(2);
  if (!requested.length||requested.includes('lobby')) {
    for(const [track,frame] of [['tidepool',480],['powder',660],['ribbon',540],['wash',660]]) {
      await lobbyDemo(page,track,frame);
    }
  }
  for (const [name,track,seed,frame,id,eye,aim,fov] of photos){
    if(requested.length&&!requested.includes(name))continue;
    await prepareArtwork(page,app.port,{key:'racing',params:{track,players:1,detail:'full',seed,hud:0},moment:{frame}},2);
    await page.evaluate(({id,eye,aim,fov})=>{
      const {pos,forward,up}=window.__engine.getSnapshot().cars.find(c=>c.id===id).pose;
      const at=([along,right,rise])=>({
        x:pos.x+forward.x*along-forward.z*right+up.x*rise,
        y:pos.y+forward.y*along+up.y*rise,
        z:pos.z+forward.z*along+forward.x*right+up.z*rise
      });
      const stage=window.__scene;
      if (stage.showHud || stage.detail!=='full') throw Error('Expected the clean full-detail renderer');
      stage.display.cellLook(0,at(eye),at(aim),fov);
      if(!stage.display.repaint()) throw Error('No race frame');
    },{id,eye,aim,fov});
    const bytes=await encode(page,await page.screenshot(),{width:3200,height:1800,type:'image/webp',quality:.945});
    fs.writeFileSync(path.join(dir,'welcome-'+name+'.webp'),bytes);
    console.log(name,track,frame,bytes.length);
  }
} finally {
  await browser?.close();
  app.close();
}
