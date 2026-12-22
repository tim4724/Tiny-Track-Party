// The title sprites, shaped by Chromium: white-on-nothing coverage at 3840 scale, cropped by conform.py.
//   node scripts/film/cut/type.mjs      -> cut/type/*.png (conform.py runs it when one is missing)
import fs from 'node:fs'; import path from 'node:path';
import {servePages,launchBrowser,ROOT} from '../../../scripts/lib/capture.mjs';
const OUT=path.join(ROOT,'scripts/film/cut/type'); fs.mkdirSync(OUT,{recursive:true});
const svg=fs.readFileSync(path.join(ROOT,'public/assets/pit-pass/wordmark.svg'),'utf8');
// sizes are px at 3840x2160; the brand wordmark (brand/wordmark.png) sits 4 degrees up from the flat svg
const T=[['b3a','YOUR PHONE IS THE',196,.045],['b3b','CONTROLLER',352,.012],['c8a','1 TO 4',344,.01],['c8b','PLAYERS',344,.012],['url','tinytrack.paperballoon.games',130,.03]];
const css='<style>@font-face{font-family:N;src:url(/assets/fonts/nunito-variable.woff2);font-weight:200 1000}*{margin:0}body{width:3840px;height:2160px;display:grid;place-items:center;background:transparent}p{font-family:N;font-weight:1000;color:#fff;white-space:nowrap;transform:skewX(-11deg);font-kerning:normal}svg{width:2900px;overflow:visible;transform:rotate(-4deg)}</style>';
const pages={}; for(const [id,s,px,tr] of T) pages['/'+id]=`<!doctype html>${css}<p style="font-size:${px}px;letter-spacing:${tr}em">${s}</p>`;
for(const k of ['ink','red']) pages['/logo-'+k]=`<!doctype html>${css}<style>.logo-${k==='ink'?'red':'ink'}{visibility:hidden}.logo-${k}{fill:#fff;stroke:#fff}</style>${svg}`;
const s=await servePages(pages), b=await launchBrowser();
try{const p=await b.page({viewport:{width:3840,height:2160}});
for(const u of Object.keys(pages)){await p.goto(`http://127.0.0.1:${s.port}${u}`);await p.evaluate(()=>document.fonts.load('1000 40px N').then(()=>document.fonts.ready));await p.screenshot({path:path.join(OUT,u.slice(1)+'.png'),omitBackground:true});console.log(u)}
}finally{await b.close();s.close()}
