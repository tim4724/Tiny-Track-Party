// The neutral browser window as a PNG with a hole where the game is.   node scratch/studio/master/work/where-a/scripts/chrome.mjs   (five times 1280x720)
import path from 'node:path'; import {servePages,launchBrowser} from '../../../../../../scripts/lib/capture.mjs';
// w, v: the picture's share of the frame width and its middle, as in room/shots.py
const make=(w,v)=>{const W=1280*w,H=720*w,x=(1280-W)/2,y=720*v-H/2,B=44;return `<!doctype html><meta charset=utf-8><style>@font-face{font-family:N;src:url(/assets/fonts/nunito-variable.woff2);font-weight:200 1000}*{margin:0;box-sizing:border-box}
body{width:1280px;height:720px;overflow:hidden;background:transparent;font-family:N}
#w{position:absolute;left:${x-1}px;top:${y-B}px;width:${W+2}px;height:${H+B+1}px;border-radius:14px 14px 6px 6px;overflow:hidden}
#s{position:absolute;left:${x-1}px;top:${y-B}px;width:${W+2}px;height:${H+B+1}px;border-radius:14px 14px 6px 6px;background:transparent;box-shadow:0 18px 50px #16274540,0 2px 8px #16274530}
#b{height:${B}px;background:#fff;display:flex;align-items:center;padding:0 16px;gap:14px;border-bottom:1px solid #d5e0ec}
svg{display:block}#u{flex:1;height:28px;border-radius:14px;background:#e8f1fa;color:#162745;font-weight:800;font-size:16px;display:flex;align-items:center;justify-content:center;letter-spacing:.01em}
#g{height:${H}px;border:solid #d5e0ec;border-width:0 1px 1px}</style><div id=s></div><div id=w><div id=b>
<svg width=74 height=18 fill=none stroke=#8296ad stroke-width=2.4 stroke-linecap=round stroke-linejoin=round><path d="M10 3 4 9l6 6M4 9h12"/><path d="M34 3l6 6-6 6M40 9H28" opacity=.45 /><path d="M66 5a7 7 0 1 0 2 5M67 1v5h-5"/></svg><div id=u>paperballoon.games</div>
<svg width=20 height=18 fill=#8296ad><circle cx=10 cy=3 r=2 /><circle cx=10 cy=9 r=2 /><circle cx=10 cy=15 r=2 /></svg></div><div id=g></div></div>`};
const s=await servePages({'/a':make(.66,.60),'/b':make(.62,.618)}),b=await launchBrowser(),p=await b.page({viewport:{width:1280,height:720},deviceScaleFactor:5});
for(const k of ['b']){await p.goto(`http://127.0.0.1:${s.port}/${k}`);await p.evaluate(()=>document.fonts.load('800 16px N').then(()=>document.fonts.ready));await p.screenshot({path:path.resolve(`scratch/studio/master/work/where-a/plates/browser-${k}.png`),omitBackground:true})}
await b.close();s.close();
