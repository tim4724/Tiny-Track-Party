// The studio's titles: lettering shaped by Chromium at 3840, then titles.py adds the navy edge and lays each on 1920x1080.
//   node scratch/studio/crew-screens/titles.mjs     -> scratch/studio/titles/*.png
import fs from 'node:fs'; import path from 'node:path'; import {spawnSync} from 'node:child_process';
import {servePages,launchBrowser,ROOT} from '../../../scripts/lib/capture.mjs';
const D=path.join(ROOT,'scratch/studio/crew-screens'),RAW=path.join(D,'type');fs.mkdirSync(RAW,{recursive:true});
// id, words, px at 1920x1080, centre y at 1080
const T=[['scan-play','Scan the QR code to play',104,150],['scan-join','Scan to join',112,150],['tilt','Tilt to steer',120,150],['tilt-phone','Tilt your phone to steer',104,150],['players','1 to 4 players',120,150],['tracks','20 tracks',124,150],['where','Web · Android TV · Apple TV',96,150],['web','Web',120,150],['android-tv','Android TV',120,150],['apple-tv','Apple TV',120,150],['url','paperballoon.games',112,520]];
const css='<style>@font-face{font-family:N;src:url(/assets/fonts/nunito-variable.woff2);font-weight:200 1000}*{margin:0}body{width:3840px;height:2160px;display:grid;place-items:center;background:transparent}p{font-family:N;font-weight:900;color:#fff;white-space:nowrap}</style>';
const pages={'/wordmark':`<!doctype html><meta charset=utf-8>${css}<img src="/assets/pit-pass/wordmark.svg" style="width:1560px;rotate:-4deg">`};
for(const [id,s,px] of T)pages['/'+id]=`<!doctype html><meta charset=utf-8>${css}<p style="font-size:${px*2}px;letter-spacing:.005em">${s}</p>`;
const s=await servePages(pages),b=await launchBrowser();
try{const p=await b.page({viewport:{width:3840,height:2160}});for(const u of Object.keys(pages)){await p.goto(`http://127.0.0.1:${s.port}${u}`);await p.evaluate(()=>document.fonts.load('900 40px N').then(()=>document.fonts.ready));await p.screenshot({path:path.join(RAW,u.slice(1)+'.png'),omitBackground:true})}}finally{await b.close();s.close()}
fs.writeFileSync(path.join(RAW,'place.json'),JSON.stringify(Object.fromEntries([...T.map(t=>[t[0],[960,t[3]]]),['wordmark',[960,265]]])));
process.exit(spawnSync('python3',[path.join(D,'titles.py')],{stdio:'inherit'}).status);
