// The lettering at 7680x4320, as crew-screens/titles.mjs draws it at 3840.   node scratch/studio/master/work/titles/type.mjs   then titles.py
import fs from 'node:fs'; import path from 'node:path'; import {servePages,launchBrowser,ROOT} from '../../../../../scripts/lib/capture.mjs';
const RAW=path.join(ROOT,'scratch/studio/master/work/titles/type');fs.mkdirSync(RAW,{recursive:true});
// words and px (at 1920x1080) are read from the original script, so that nothing is typed twice
const src=fs.readFileSync(path.join(ROOT,'scratch/studio/crew-screens/titles.mjs'),'utf8'),T=eval(src.match(/const T=(\[\[.*\]\]);/)[1]),css=eval(src.match(/const css=('.*');/)[1]),mark=src.match(/<img src="\/assets\/pit-pass\/wordmark.svg"[^>]*>/)[0];
const pages={'/wordmark':`<!doctype html><meta charset=utf-8>${css}${mark}`};for(const [id,s,px] of T)pages['/'+id]=`<!doctype html><meta charset=utf-8>${css}<p style="font-size:${px*2}px;letter-spacing:.005em">${s}</p>`;
const s=await servePages(pages),b=await launchBrowser();
try{for(const [d,dsf] of [['',2],['1',1]]){const p=await b.page({viewport:{width:3840,height:2160},deviceScaleFactor:dsf});for(const u of ['scan-play','tilt','players','tracks','web','android-tv','apple-tv','wordmark','url']){await p.goto(`http://127.0.0.1:${s.port}/${u}`);await p.evaluate(()=>document.fonts.load('900 40px N').then(()=>document.fonts.ready));await p.screenshot({path:path.join(RAW,u+d+'.png'),omitBackground:true})}}}finally{await b.close();s.close()}
