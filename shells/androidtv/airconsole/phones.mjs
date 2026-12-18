// Headless phones for a live AirConsole session on the TV.
//   node shells/androidtv/airconsole/phones.mjs <phones> <seconds of driving> [--hold]
// Reads the join code off the TV's own page (WebView devtools over adb), joins,
// starts the game and a race, then steers: --hold = right held 2 s, left held 2 s.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
const S = process.env.TTP_SERIAL || '192.168.1.150:5555';
const N = Number(process.argv[2] || 1), SECS = Number(process.argv[3] || 10);
const adb = (...a) => execFileSync('adb', ['-s', S, ...a], { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tvCode() {
  let pid = ''; for (let i = 0; i < 60 && !pid; i++) { try { pid = adb('shell', 'pidof', 'games.paperballoon.tinytrack').trim(); } catch { await sleep(500); } }
  const port = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`).trim();
  try {
    for (let i = 0; i < 60; i++) {
      const pages = await fetch(`http://localhost:${port}/json`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => []);
      const pg = pages.find((p) => p.type === 'page' && p.url.includes('airconsole.com'));
      if (pg) {
        const ws = new WebSocket(pg.webSocketDebuggerUrl.replace(/\/\/[^/]*/, `//localhost:${port}`));
        await new Promise((r) => { ws.onopen = r; ws.onerror = r; setTimeout(r, 3000); }); if (ws.readyState !== 1) { await sleep(500); continue; }
        const text = await new Promise((r) => {
          setTimeout(() => r(''), 3000);
          ws.onmessage = (e) => r(JSON.parse(e.data).result?.result?.value || '');
          ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.body.innerText' } }));
        });
        ws.close();
        const m = text.match(/^\s*(\d{2,3}(?: \d{1,3}){1,2})\s*$/m);
        if (m) return m[1].replace(/ /g, '');
      }
      await sleep(1000);
    }
  } finally { adb('forward', '--remove', `tcp:${port}`); }
  throw new Error('no join code on the TV page');
}
const code = await tvCode(); console.log('code', code);
const browser = await chromium.launch();
const phones = [];
for (let i = 0; i < N; i++) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const p = await ctx.newPage();
  await p.goto(`https://www.airconsole.com/?role=controller#!code=${code}`);
  phones.push(p);
}
// The first element matching in ANY frame: AirConsole's own screens are in one.
async function anywhere(p, pick, what, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    for (const f of p.frames()) { const l = pick(f).first(); if (await l.isVisible().catch(() => false)) return l; }
  }
  await p.screenshot({ path: 'scratch/phone-stuck.png' });
  throw new Error('never appeared: ' + what);
}
const button = (re) => (f) => f.getByRole('button', { name: re });
// Guests give a nickname; no account.
await Promise.all(phones.map(async (p, i) => {
  const name = await anywhere(p, (f) => f.locator('input[type=text]'), 'nickname');
  await name.fill('Probe' + (i + 1));
  await (await anywhere(p, button(/^Continue$/), 'Continue')).evaluate((e) => e.click());
  await name.waitFor({ state: 'hidden', timeout: 15000 });
}));
for (const [i, p] of phones.entries()) await p.screenshot({ path: `scratch/phone${i}.png` });
if (process.argv.includes('--look')) { await browser.close(); process.exit(0); }
const game = async (p) => { for (let i = 0; i < 60; i++) { const f = p.frames().find((x) => x.url().includes('game-static') || x.url().includes('controller.html')); if (f && await f.locator('#ready-btn').count().catch(() => 0)) return f; await sleep(500); } throw new Error('no game frame: ' + p.frames().map((x) => x.url().slice(0, 80))); };
await (await anywhere(phones[0], button(/^(Ja|Yes)\b/), 'everyone here: yes')).evaluate((e) => e.click());
if (process.argv.includes('--join')) { console.log('joined'); await sleep(600000); }
const g = []; for (const p of phones) g.push(await game(p));
for (const f of g) {
  await f.locator('#settings-done').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  await f.locator('#input-buttons').click().catch(() => {});
  await f.locator('#settings-done').click().catch(() => {});
}
await sleep(500);
for (const f of g.slice(1)) await f.locator('#ready-btn').click();
await g[0].locator('#ready-btn').click(); await sleep(700); await g[0].locator('#ready-btn').click();
await g[0].locator('#steer-right').waitFor({ state: 'visible', timeout: 30000 });
console.log('racing', new Date().toISOString());
for (const [i, p] of phones.entries()) await p.screenshot({ path: `scratch/phone${i}.png` });
const end = Date.now() + SECS * 1000;
const hold = process.argv.includes('--hold') ? 2000 : 500;
await Promise.all(phones.map(async (p, i) => {
  const at = async (id) => { const b = await g[i].locator(id).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const pads = [await at('#steer-right'), await at('#steer-left')];
  for (let n = i; Date.now() < end; n++) {
    await p.mouse.move(...pads[n % 2]); await p.mouse.down(); await sleep(hold); await p.mouse.up();
  }
}));
await browser.close(); console.log('done');
