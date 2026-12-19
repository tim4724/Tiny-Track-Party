/* global createImageBitmap, OffscreenCanvas */
// Hold a TV's chrome against the web's, box by box, with the 3D picture out of
// every number. A tool for a person to judge by, not a gate: it prints what it
// finds and exits 0.
//
//   node scripts/capture-shots.mjs --out <web dir> --only <ids>
//   node scripts/capture-shots-androidtv.mjs --emu --serial <id> --out <tv dir> --only <ids>
//   node scripts/diff-chrome.mjs --web <web dir> --tv <tv dir> [--only ids]
//
// The web directory says what to compare: its boxes, and its matte, which is
// white where the page shows chrome and no 3D picture (capture-shots.mjs). A pixel
// belongs to the LAST box painted over it, so a card's fill is measured without
// the text on it, and only fully opaque pixels are counted. A box that is mostly
// see-through, a QR and a join URL are reported, never judged.
//
// Writes <tv dir>/report.html and a <id>.diff.png per card.

import fs from 'node:fs';
import path from 'node:path';
import { args as parseArgs, launchBrowser } from './lib/capture.mjs';

// Mean difference (of 255) above which a box is a finding.
const LIMIT = { flat: 2, text: 10, image: 8 };
const UNJUDGED = /qr|url/i;

const args = parseArgs();
if (typeof args.web !== 'string' || typeof args.tv !== 'string') {
  throw new Error('usage: diff-chrome.mjs --web <dir> --tv <dir> [--only ids]');
}
const [WEB, TV] = [args.web, args.tv].map((d) => path.resolve(d));
const only = typeof args.only === 'string' ? args.only.split(',') : null;
const ids = fs.readdirSync(WEB).filter((f) => f.endsWith('.boxes.json')).map((f) => f.slice(0, -11))
  .filter((id) => !only || only.includes(id));
const missing = (only || []).filter((id) => !ids.includes(id));
if (missing.length || !ids.length) throw new Error(`no web boxes in ${WEB} for: ${missing.join(', ') || 'any card'}`);

async function compare({ web, tv, matte, boxes }) {
  const read = async (b64) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    return { w: bmp.width, h: bmp.height, ctx, img: ctx.getImageData(0, 0, bmp.width, bmp.height) };
  };
  const [a, b, m] = [await read(web), await read(tv), await read(matte)];
  const { w, h } = a;
  if (b.w !== w || b.h !== h) throw new Error(`the web shot is ${w}x${h}, the TV's ${b.w}x${b.h}`);
  const owner = new Int32Array(w * h).fill(-1);
  boxes.forEach(({ rect: [x, y, bw, bh] }, i) => {
    const [x0, x1] = [x, x + bw].map((v) => Math.min(w, Math.max(0, Math.round(v))));
    const [y0, y1] = [y, y + bh].map((v) => Math.min(h, Math.max(0, Math.round(v))));
    for (let r = y0; r < y1; r++) owner.fill(i, r * w + x0, r * w + x1);
  });
  const stats = boxes.map(() => ({ area: 0, n: 0, sum: 0, max: 0 }));
  const [p, q, k] = [a.img.data, b.img.data, m.img.data];
  for (let i = 0, o = 0; i < owner.length; i++, o += 4) {
    const s = stats[owner[i]];
    const own = s && k[o] === 255;
    const d = own ? [0, 1, 2].map((c) => Math.abs(p[o + c] - q[o + c])) : [0, 0, 0];
    if (s) s.area++;
    if (own) {
      s.n++;
      s.sum += (d[0] + d[1] + d[2]) / 3;
      s.max = Math.max(s.max, ...d);
    }
    [p[o], p[o + 1], p[o + 2], p[o + 3]] = [...d, 255];
  }
  a.ctx.putImageData(a.img, 0, 0);
  const bytes = new Uint8Array(await (await a.ctx.canvas.convertToBlob()).arrayBuffer());
  let bin = '';
  for (const v of bytes) bin += String.fromCharCode(v);
  return { diff: btoa(bin), stats, w, h };
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const rel = (dir, f) => encodeURI(path.relative(TV, path.join(dir, f)));
const sections = [];
let findings = 0;
const chrome = await launchBrowser();
try {
  const page = await chrome.page();
  for (const id of ids) {
    if (!fs.existsSync(path.join(TV, `${id}.png`))) {
      console.log(`${id}: no TV shot`);
      continue;
    }
    const boxes = JSON.parse(fs.readFileSync(path.join(WEB, `${id}.boxes.json`), 'utf8'));
    const b64 = (dir, f) => fs.readFileSync(path.join(dir, f)).toString('base64');
    const { diff, stats, w, h } = await page.evaluate(compare, {
      web: b64(WEB, `${id}.png`), tv: b64(TV, `${id}.png`), matte: b64(WEB, `${id}.matte.png`), boxes
    });
    fs.writeFileSync(path.join(TV, `${id}.diff.png`), Buffer.from(diff, 'base64'));

    const rows = boxes.map((box, i) => {
      const { area, n, sum, max } = stats[i];
      const mean = n ? sum / n : 0;
      const judged = n >= area / 2 && !UNJUDGED.test(box.path);
      return { ...box, area, n, mean, max, judged, finding: judged && mean > LIMIT[box.kind] };
    }).filter((r) => r.area).sort((x, y) => (y.finding - x.finding) || (y.judged - x.judged) || (y.mean - x.mean));
    const found = rows.filter((r) => r.finding);
    findings += found.length;
    for (const r of found) {
      console.log(`${id}: ${r.kind} mean ${r.mean.toFixed(1)} max ${r.max}  [${r.rect.join(', ')}]  ${r.path}`);
    }
    const picture = (src, css, marks = '') =>
      `<div class="shot"><a href="${src}"><img src="${src}" style="${css}"></a>${marks}</div>`;
    const marks = found.map((r) => {
      const [x, y, bw, bh] = r.rect;
      const pct = (v, of) => `${(v / of * 100).toFixed(2)}%`;
      return `<i style="left:${pct(x, w)};top:${pct(y, h)};width:${pct(bw, w)};height:${pct(bh, h)}"></i>`;
    }).join('');
    sections.push(`<h2>${id}: ${found.length} of ${rows.length}</h2><div class="row">`
      + picture(rel(WEB, `${id}.png`), '') + picture(rel(TV, `${id}.png`), '')
      + picture(rel(TV, `${id}.diff.png`), 'filter:brightness(4)', marks)
      + '</div><table><tr><th>mean<th>max<th>kind<th>x, y, w, h<th>box</tr>'
      + rows.map((r) => `<tr class="${r.finding ? 'finding' : r.judged ? '' : 'unjudged'}">`
        + `<td>${r.n ? r.mean.toFixed(1) : '-'}<td>${r.n ? r.max : '-'}<td>${r.kind}`
        + `<td>${r.rect.join(', ')}<td>${esc(r.path)}</tr>`).join('') + '</table>');
  }
} finally {
  await chrome.close();
}

const report = path.join(TV, 'report.html');
fs.writeFileSync(report, `<!doctype html><meta charset="utf-8"><title>Chrome diff</title><style>
body { font: 14px system-ui; margin: 24px; }
.row { display: flex; gap: 8px; } .shot { position: relative; flex: 1; } .shot img { width: 100%; display: block; }
.shot i { position: absolute; outline: 2px solid red; }
td, th { text-align: left; padding: 1px 12px 1px 0; } .finding { color: #c00; font-weight: 700; } .unjudged { color: #888; }
</style><h1>Web, TV, difference (four times brighter)</h1>
<p>A finding is a mean over ${LIMIT.flat} for a fill, ${LIMIT.text} for text, ${LIMIT.image} for a picture, of 255.
Grey rows are not judged: mostly see-through, a QR or a URL.</p>
${sections.join('\n')}\n`);
console.log(`${findings ? findings : 'no'} finding${findings === 1 ? '' : 's'} -> ${report}`);
