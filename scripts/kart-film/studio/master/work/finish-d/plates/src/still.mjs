// Stills for the TVs: the game's own wordmark board (cover), and the lobby's ticket with a code to paperballoon.games to lay over the TV apps' own.
import fs from 'node:fs'; import path from 'node:path'; import {serveApp,launchBrowser,displayURL,hideChrome} from '../../../../../../../scripts/lib/capture.mjs';
const O=path.resolve('scratch/studio/master/work/finish-d/plates/still');fs.mkdirSync(O,{recursive:true});const app=await serveApp(),b=await launchBrowser({fixedFrames:true});
for(const [id,sc,vw,vh,d] of [['cover','cover',1920,1080,1],['ticket','lobby-empty',1280,720,1],['ticket2','lobby-empty',1920,1080,1]]){const p=await b.page({viewport:{width:vw,height:vh},deviceScaleFactor:d});
 await p.goto(displayURL(app.port,{scenario:sc,players:4,track:'tidepool',fixedstep:120,dpr:1}));await p.waitForFunction(()=>window.__scene?.sceneBuilt()&&window.__pump,null,{timeout:90000,polling:150});await p.evaluate(()=>document.fonts.ready);await hideChrome(p);
 if(sc==='lobby-empty')await p.evaluate(async()=>{const N=await import('/display/Net.js'),{buildQRMatrix}=await import('/shared/qr.js');N.renderQR(document.getElementById('qr'),buildQRMatrix('https://paperballoon.games'));N.renderJoinUrl(document.getElementById('joinurl'),'paperballoon.games',null)});
 for(let i=0;i<40;i++){await p.evaluate(()=>{const s=window.__scene;s.start();s.pauseAfterFrame();window.__pump(1000/60)});await p.waitForTimeout(15)}
 await p.screenshot({path:path.join(O,id+'.png')});await p.context().close()}
await b.close();app.close();
