/* global window, document */
// One synchronized comparison. Capture the web game twice with the same
// fixed-step sim, then put both frames into one video to keep seeks exact.
import path from 'node:path';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {displayURL, ROOT, serveApp, launchBrowser, hideChrome, encode} from '../lib/capture.mjs';
import {readOverlay} from './overlay.js';

const fps=60, seconds=22, width=1440, height=810;
const dir=path.join(ROOT,'scratch/ui-pass/captures');
const tmp=path.join(ROOT,'scratch/ui-check/frames');
fs.mkdirSync(tmp,{recursive:true});
fs.mkdirSync(dir,{recursive:true});
const steps=seconds*fps;
const frames=[];
const server=await serveApp();
const chrome=await launchBrowser({fixedFrames:true}).catch(e=>{server.close();throw e;});
function advance(n) {
  const stage=window.__scene;
  for(let i=0;i<n;i++) {
    stage.setUndrawn(i!==n-1);
    stage.start();
    stage.pauseAfterFrame();
    window.__pump(1000/60);
  }
  return window.__engine.getSnapshot().cars.map(c=>[c.id,c.totalS,c.position,c.item]);
}
const traces=[];
try {
  for(const hud of [1,0]) {
    const page=await chrome.page({viewport:{width,height},deviceScaleFactor:1});
    await page.goto(displayURL(server.port,{scenario:'racing',players:4,dpr:1,track:'riptide',seed:8,hud}));
    await page.waitForFunction(()=>window.__scene?.sceneBuilt() && window.__pump && window.__engine && window.__scene.cars.size>=4,null,{timeout:120000,polling:150});
    await hideChrome(page);
    await page.evaluate(async()=>{await document.fonts.ready;window.__scene.setFixedStep(1/60);});
    // Let the actual scene finish fading in before filming.
    for(let i=0;i<60;i++)await page.evaluate(advance,1);
    for(let i=0;i<steps;i++){
      const trace=await page.evaluate(advance,60/fps);
      if (hud) {
        traces.push(trace);
        const frame=await page.evaluate(readOverlay,true);
        assert.equal(frame.cells.length,4);
        frames.push(frame);
      } else assert.deepEqual(trace,traces[i],'Race traces diverged on frame '+i);
      const jpeg=await page.screenshot({path:path.join(tmp,hud+'-'+String(i).padStart(4,'0')+'.jpg'),quality:96,type:'jpeg'});
      if (i===0) {
        const first=await encode(page,jpeg,{width,height,type:'image/webp',quality:.91,inputType:'image/jpeg'});
        fs.writeFileSync(path.join(dir,(hud?'tv':'race')+'-replay.webp'),first);
      }
      if(i%90===0)console.log(hud?'Current':'Clean',i,trace[0]);
    }
    await page.context().close();
  }
} finally {
  await chrome.close();
  server.close();
}
const json=JSON.stringify({frames,fps,width,height},(_,v)=>typeof v==='number'?Math.round(v*1000)/1000:v);
fs.writeFileSync(path.join(dir,'replay.json'),json);
const args=['-y','-loglevel','error', ...[1,0].flatMap(hud=>['-framerate',String(fps),'-i',path.join(tmp,hud+'-%04d.jpg')]),
  '-filter_complex','[0:v][1:v]vstack=inputs=2,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
  '-frames:v',String(steps),'-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709'];
const encodeFilm=(codec,file)=>{
  const result=spawnSync('ffmpeg',[...args,...codec,path.join(dir,file)],{stdio:'inherit'});
  assert.equal(result.status,0);
};
encodeFilm(['-c:v','libx264','-preset','medium','-crf','22','-maxrate','11M','-bufsize','18M','-g',String(fps),'-movflags','+faststart'],'race.mp4');
console.log(steps+' frames per pass, matched positions, picks and placings.');
