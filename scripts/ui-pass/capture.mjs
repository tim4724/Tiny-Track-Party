// Take the original screens through the game's preview harnesses. The new
// layouts overlay the same held race with the renderer's HUD switched off.
/* global window, document */
import {readOverlay} from './overlay.js';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launchBrowser, serveApp, encode, waitForScene, hideChrome, HOLD_SETTLE_MS, holdTimeoutMs } from '../lib/capture.mjs';
import { CAPTURED_SCENARIOS, scenarioQuery } from '../../public/shared/galleryScenarios.js';
import catalog from './catalog.js';

const out = path.join(ROOT, 'scratch/ui-pass/captures');
fs.mkdirSync(out, { recursive: true });
const put = (file, data) => fs.writeFileSync(path.join(out, file), data);
const only = process.argv.slice(2);
const wanted = id => !only.length || only.includes(id) || only.includes(id.split('-')[0]);
const wide = { width: 1920, height: 1080 }, phone = { width: 844, height: 390 };
const server = await serveApp();
const origin = 'http://127.0.0.1:' + server.port;
const chrome = await launchBrowser().catch(e => { server.close(); throw e; });

async function save(page, key, quality = 0.9) {
  const size = page.viewportSize();
  const bytes = await encode(page, await page.screenshot(), { ...size, type: 'image/webp', quality });
  put(key + '.webp', bytes);
  console.log(key, bytes.length);
}

async function controller(page) {
  const source = fs.readFileSync(path.join(ROOT, 'public/gallery-controller.js'), 'utf8');
  const keys = [...source.matchAll(/\{ key: '([\w-]+)',\s*title:/g)].map(m => m[1]);
  if (!keys.includes('playing')) throw Error('Controller gallery changed');
  put('controller.json', JSON.stringify(keys));
  const extra = {
    'rotate':'playing', 'portrait-offer':'app-offer', 'guest-pick':'lobby-waiting',
    'motion-request':'motion-blocked', 'settings-unsupported':'settings-buttons', 'playing-blocked':'playing',
    'conn-retrying':'playing', 'conn-full':'playing', 'conn-closed':'playing',
    'guest-results':'results', 'guest-intermission':'intermission', 'feedback-off':'feedback-whats-sent'
  };
  for (const id of [...keys, ...Object.keys(extra)]) {
    const file = 'phone-' + id;
    if (!wanted(file)) continue;
    const landing = id === 'device-choice', upright = id === 'rotate' || id === 'portrait-offer';
    await page.setViewportSize(landing || upright ? {width: 390, height: 844} : phone);
    const target = landing ? '/display/index.html' : '/controller/index.html';
    await page.goto(origin + target + '?color=0&scenario=' + (extra[id] || id));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(140);
    if (extra[id]) await page.evaluate(async key => {
      const el = id => document.getElementById(id);
      if (key === 'guest-pick') el('ready-btn').click();
      if (key.startsWith('conn-')) {
        const { linkCopy, showConn } = await import('/controller/linkStatus.js');
        const args = { 'conn-retrying': ['reconnecting', {attempt:3,max:5}],
          'conn-full':['error','Room is full'], 'conn-closed':['room_closed'] };
        showConn(linkCopy(...args[key]).conn);
      }
      if (key === 'motion-request') {
        const {motionHelpCopy} = await import('/controller/ui.js');
        const copy = motionHelpCopy('unknown');
        el('motion-title').textContent = copy.title;
        el('motion-status').textContent = copy.status;
        el('motion-allow').textContent = copy.allowText;
        el('motion-fix').classList.add('hidden');
      }
      if (key === 'settings-unsupported') {
        el('input-tilt').disabled = true;
        el('steer-note').textContent = 'not available';
      }
      if (key === 'playing-blocked') el('motion-tip').classList.remove('hidden');
      if (key === 'feedback-off') {
        el('fb-back').click();
        el('fb-stats').click();
        el('fb-whats').click();
      }
      if (key.startsWith('guest-') && key !== 'guest-pick') {
        const {renderResultsBoard} = await import('/controller/resultsBoard.js');
        const series = key === 'guest-intermission' ? {raceIndex:1,raceCount:4,nextTrackName:'Driftwood'} : null;
        renderResultsBoard({over:true,series,order:[
          {playerId:0, name:'Mia', finished:true, racePlace:2, time:31.2},
          {playerId:1, name:'Theo',colorIndex:1, finished:true, racePlace:1,time:28.4}
        ]}, {meId:0, hostPeerIndex:1, amHost:false, liveryOf:i=>window.CAR_COLORS[i],roomState:window.ROOM_STATE.RESULTS});
      }
    }, id);
    await page.evaluate(() => Promise.all(Array.from(document.images).filter(i => i.clientWidth > 0).map(i => i.decode())));
    if (id === 'lobby-host') {
      const stats = await page.locator('.car-opt__stats').evaluateAll(list => list.map(el =>
        [...el.querySelectorAll('.stat__pips')].map(e => [e.previousElementSibling.textContent, e.querySelectorAll('.is-on').length])
      ));
      if (!stats.length) throw Error('Car ratings were not loaded');
      put('ratings.json', JSON.stringify(stats));
    }
    await save(page, file, 0.96);
  }
}

async function display(page) {
  const extra = [
    ['riptide', 4, 9400], ['powder', 2, 9600], ['ribbon', 3, 14000], ['crag', 1, 15000],
    ['skyline', 4, 12350],
  ].map(([track, players, simMs]) => ({
    id: 'new-' + track, key: 'racing', params: {track, players, seed: 1}, hold: {simMs}
  }));
  const states = [
    {id:'notice',page:'/assets/fonts/OFL-Fredoka.txt'},
    {id:'tally',key:'intermission',params:{track:'tidepool',seed:1},settleMs:150},
    {id:'lobby-duo',key:'lobby',params:{players:2,track:'powder',picked:'cup',host:1},animated:true},
    {id:'race-tools',key:'racing',params:{track:'riptide',seed:1,players:4},hold:{simMs:6500}}
  ];
  // Extra attract views for changing the host's pick in the paired layout.
  for (const track of ['powder','ribbon','wash']) {
    if (!wanted('pair-'+track)) continue;
    await page.goto(origin+'/?scenario=lobby&players=4&track='+track+'&picked=cup&dpr=1',{waitUntil:'networkidle'});
    await waitForScene(page);
    await hideChrome(page);
    await page.locator('#lobby').evaluate(lobby => lobby.classList.add('hidden'));
    await page.waitForTimeout(2000);
    await save(page,'view-'+track);
  }
  // The catalog is a chosen comparison; the gallery has cards it leaves out.
  const compared = new Set(catalog.screens.map(s => s.key));
  for (const s of [...states, ...CAPTURED_SCENARIOS.filter(s => compared.has('tv-' + s.id)), ...extra]) {
    const file = 'tv-' + s.id;
    if (!wanted(file)) continue;
    if (s.tvOnly) {
      fs.copyFileSync(path.join(ROOT, 'public/assets/shots/tvos/info.webp'), path.join(out, file + '.webp'));
      continue;
    }
    await page.goto(origin + (s.page || '/?dpr=1&' + scenarioQuery(s)), {waitUntil:'networkidle'});
    await waitForScene(page);
    if (s.id !== 'race-tools') await hideChrome(page);
    if (s.id === 'tally') {
      const tables = await page.evaluate(async () => {
        const {previewBoard,catalogue} = await import('/display/NativeUiModel.js');
        return { progress:catalogue(), ...Object.fromEntries(['results','intermission','podium'].map(k=>[k,previewBoard(k,'tidepool',4,1)])) };
      });
      put('boards.json',JSON.stringify(tables));
    }
    if (s.hold) {
      await page.waitForFunction(() => window.__engine?.shotHeld, null, {timeout:holdTimeoutMs(s.hold), polling:100});
      await page.waitForFunction(() => !document.querySelector('.cell-label__item.rolling'));
      await page.waitForTimeout(HOLD_SETTLE_MS);
    } else await page.waitForTimeout(s.settleMs || (s.animated ? 2000 : 500));
    if (s.id === 'race-tools') {
      await page.evaluate(()=>document.documentElement.classList.remove('chrome-idle'));
      await page.mouse.move(1500,100);
    }
    await save(page, file);
    if (s.id === 'race-tools') await hideChrome(page);
    if (s.hold) {
      const meta = await page.evaluate(readOverlay,s.key==='racing');
      if (!meta.cells.length) throw Error('No race cells on ' + file);
      put(file + '.json', JSON.stringify(meta));
      await page.evaluate(() => { window.__scene.showHud = false; });
      await page.addStyleTag({ content: '#race, #link-overlay { display:none !important }' });
      await page.waitForFunction(() => window.__scene._hudHidden);
      await save(page, 'race-' + s.id, 0.94);
    } else if (s.id.startsWith('lobby-') && s.id !== 'lobby-loading') {
      await page.locator('#lobby').evaluate(lobby => lobby.classList.add('hidden'));
      await save(page, 'view-' + s.id);
    }
    if (s.id === 'welcome') {
      await page.evaluate(() => document.getElementById('cover').classList.remove('hidden'));
      await save(page, 'tv-cover');
      await page.evaluate(() => {document.getElementById('cover').classList.add('hidden');document.getElementById('trailer-btn').click();});
      await page.evaluate(async () => {
        const video = document.querySelector('video');
        video.pause();
        await new Promise(resolve => {
          video.onseeked = resolve;
          video.currentTime = 3;
          setTimeout(resolve, 2000);
        });
      });
      await save(page, 'tv-trailer');
    }
  }
}

try {
  const page = await chrome.page({viewport: phone, reducedMotion:'reduce'});
  await controller(page);
  await page.close();
  await display(await chrome.page({viewport: wide, reducedMotion:'reduce'}));
} finally {
  await chrome.close();
  server.close();
}
