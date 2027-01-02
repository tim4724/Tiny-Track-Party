/* global document, window, NodeFilter */
import {ROOT, launchBrowser} from '../lib/capture.mjs';
import {webkit} from 'playwright';
import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import catalog from './catalog.js';
const {screens}=catalog;
const flags=process.argv.slice(2);
const safari=flags.includes('--webkit');
const portable=flags.includes('--portable');
const base=portable?'tiny-track-ui':'index';
const shots=path.join(ROOT,'scratch/ui-check',safari?'webkit':'chrome');
fs.mkdirSync(shots,{recursive:true});
const chrome=safari?await webkit.launch():await launchBrowser();
const browser=chrome.browser||chrome;
const defaultSize={width:1440,height:910};
const page=await browser.newPage({viewport:defaultSize,reducedMotion:'reduce'});
await page.addInitScript(()=>{
  // Don't play sound into the room while exercising the trailer's real controls.
  document.addEventListener('play',e=>{ e.target.muted=true; },true);
});
const errors=[];
page.on('pageerror',err=>errors.push(err.message));
page.on('console',msg=>{ if(msg.type()==='error') errors.push(msg.text().slice(0,200)); });
page.on('requestfailed',r=>{if(r.resourceType()!=='media')errors.push(r.url().slice(0,160));});
page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('External resource '+r.url());});
const url=pathToFileURL(path.join(ROOT,'scratch/ui-pass',base+'.html')).href;
const names=flags.filter(a=>!a.startsWith('--'));
const inspect=names.length?screens.filter(s=>names.includes(s.key)||names.includes(s.device)):screens;
const settle=async()=>{
  await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all([...document.images].filter(el=>el.offsetWidth).map(el=>el.decode()));
    await new Promise(resolve=>window.requestAnimationFrame(()=>window.requestAnimationFrame(resolve)));
  });
  assert.equal(errors.length,0,errors.join('\n'));
};
const clean=async()=>{
  const ready=await page.evaluate(()=>document.fonts.check('700 12px Nunito')&&document.fonts.check('600 12px Fredoka'));
  assert.ok(ready,'Unresolved font');
};
const cmd=key=>page.locator(`[data-ui="${key}"]`).first().click();
const click=key=>page.locator(`.board [data-do="${key}"]`).first().click();
const keyOf=()=>page.locator('.board .screen').first().getAttribute('data-key');
const snap=async(name)=>{await settle();await page.screenshot({path:path.join(shots,name+'.png')});};
async function navigate(key) {
  // Use the same entry points as a reviewer, without re-parsing the entire portable bundle.
  if(await keyOf()===key) return;
  const index=screens.findIndex(s=>s.key===key);
  assert.notEqual(index,-1,key);
  await page.evaluate(([to,ids])=>{
    let pos=ids.indexOf(document.querySelector('.board .screen').dataset.key);
    const step=(to-pos+ids.length)%ids.length < ids.length/2 ? 1 : -1;
    while(pos!==to) {
      document.querySelector(step>0?'[data-ui=next]':'[data-ui=prev]').click();
      pos=(pos+step+ids.length)%ids.length;
    }
  },[index,screens.map(s=>s.key)]);
  assert.equal(await keyOf(),key);
}
// Measure the screen's contents in authored units, including short phones
// with browser chrome. Intentional scroll panes can extend past their viewport.
function layout(sizes) {
  const frame=document.querySelector('.board .screen');
  const root=frame.querySelector('.game');
  const issues=[];
  const old=frame.style.cssText;
  const describe=el=>el.dataset.do||el.className||el.tagName;
  for (const [width,height] of sizes) {
    frame.style.width=width+'px';
    frame.style.height=height+'px';
    const bounds=frame.getBoundingClientRect();
    const problem=(issue)=>issues.push([width,height,issue]);
    const outside=(r,box,eps=1.5)=>r.left<box.left-eps||r.right>box.right+eps||r.top<box.top-eps||r.bottom>box.bottom+eps;
    const visible=el=>el.getBoundingClientRect().width>0;
    const check=[...root.querySelectorAll('button,a,input,textarea,.qr,.mark,.headline,.player-name,.toy,.launch-note,.island,.instruments,.timing,.feedback-foot,.demo-phone')].filter(visible);
    const controls=[];
    for (const el of check) {
      const r=el.getBoundingClientRect();
      if(el.closest('.license-board'))continue;
      if(outside(r,bounds)) problem('off screen · '+describe(el));
      if(el.matches('a,button,input,textarea')){
        for(const [prev,b] of controls) {
          if(Math.min(b.right,r.right)-Math.max(b.left,r.left)>2 && Math.min(b.bottom,r.bottom)-Math.max(b.top,r.top)>2) {
            problem('overlap · '+describe(el)+' / '+describe(prev));
          }
        }
        controls.push([el,r]);
      }
    }
    for (const art of root.querySelectorAll('.round-cups .mode-art .island')) {
      const card=art.closest('button');
      const label=card.querySelector('.mode-info strong').getBoundingClientRect();
      const rect=art.getBoundingClientRect();
      const scale=Math.min(rect.width/art.naturalWidth, rect.height/art.naturalHeight);
      // The WebPs have the same baseline, with a transparent margin below it.
      const foot=rect.top+rect.height/2+(678-art.naturalHeight/2)*scale;
      if (foot>label.top+1)problem('Platform overlaps name · '+art.alt);
    }
    const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while(walk.nextNode()){
      const node=walk.currentNode;
      if(!node.nodeValue.trim())continue;
      const el=node.parentElement;
      if(el.closest('svg,.license-board,.terms,video,textarea')||!visible(el))continue;
      const range=document.createRange();
      range.selectNodeContents(node);
      const text=range.getBoundingClientRect();
      const clipped=el.closest('button');
      if(outside(text,bounds)) problem('text off screen · '+node.nodeValue);
      if(clipped && outside(text,clipped.getBoundingClientRect(),2.75))problem('label exceeds button · '+node.nodeValue);
    }
  }
  frame.style.cssText=old;
  return issues;
}
// Look at the final styles rather than the declarations shared with the
// previous studies. Checkerboards, stripes and small areas of ink are fine.
function checkLight() {
  const game=document.querySelector('.board .platforms .game');
  const issues=new Set();
  const {media,cars,cups}=window.catalogue;
  const luminance=color=>{
    const [r,g,b,a=1]=color.match(/[\d.]+/g)?.map(Number)||[];
    // color-mix(in srgb, ...) serializes with channels in [0,1].
    if (a<.5) return null;
    const linear=value=>{
      const v=color.startsWith('color(srgb ')?value:value/255;
      return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
    };
    return linear(r)*.2126+linear(g)*.7152+linear(b)*.0722;
  };
  if (window.getComputedStyle(game).backgroundColor!=='rgb(244, 248, 255)') issues.add('Unexpected page colour');
  for (const img of game.querySelectorAll('.toy img,.island,.track-view,.prize-cup,.personal-trophy')) {
    let asset='flat-trophy';
    const index=cups.findIndex(c=>c.name===img.alt);
    if(img.closest('.toy'))asset='grid-car'+cars.indexOf(img.alt)+(img.closest('.finish-2')?'-right':'');
    if(img.matches('.island'))asset=(img.closest('.choose-race:not(.round-cups)')?'cup':'platform')+index;
    if(asset.startsWith('platform') && (img.naturalWidth!==800 || img.naturalHeight!==708)) issues.add('Unexpected platform size for '+asset);
    if(img.matches('.track-view'))asset='cup-'+cups[index]?.id;
    if (!img.naturalWidth || img.getAttribute('src')!==media[asset]) issues.add('Unexpected artwork for '+asset);
  }
  if (game.querySelector('.presentation')) issues.add('Rendered stand on podium');
  for (const el of [game,...game.querySelectorAll('*:not(svg,svg *)')]) {
    if(!el.getClientRects().length)continue;
    for (const pseudo of [null,'::before','::after']) {
      const style=window.getComputedStyle(el,pseudo);
      if (pseudo && (style.content==='none'||style.content==='normal'||style.display==='none'))continue;
      const name=(el.className || el.nodeName)+(pseudo||'');
      if (/(^|, )(radial|linear)-gradient/.test(style.backgroundImage) ||
          style.boxShadow!=='none' || style.textShadow!=='none' || style.filter.includes('drop-shadow')) {
        issues.add('Lighting on '+name);
      }
      if(pseudo) continue;
      let bg=luminance(style.backgroundColor);
      if(bg!==null && bg<.12 && el.offsetWidth*el.offsetHeight>game.offsetWidth*game.offsetHeight*.001) {
        issues.add('Dark fill on '+name+' '+style.backgroundColor);
      }
      if([...el.childNodes].some(n=>n.nodeType===3 && n.nodeValue.trim())) {
        for(let parent=el.parentElement;bg===null && parent;parent=parent.parentElement) {
          bg=luminance(window.getComputedStyle(parent).backgroundColor);
        }
        const fg=luminance(style.color);
        const contrast=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
        if(contrast<3)issues.add('Low contrast on '+name+' '+style.color+' '+contrast.toFixed(1));
      }
    }
  }
  return [...issues];
}
async function scan(){
  const failures=[];
  const tvSizes=[[1280,720],[1920,1080]];
  const phoneSizes=[[844,390],[568,272],[667,280],[932,354],[812,375]];
  let tested=0;
  for (const design of (flags.includes('--pit')?['pit']:['pit','prior'])){
    await cmd(design);
    for(const s of inspect){
      await navigate(s.key);
      await settle();
      const frame=page.locator('.board .screen');
      assert.ok(await frame.locator('.game > *').count(),s.key);
      if(flags.includes('--audit')){
        if(design==='pit') for(const issue of await page.evaluate(checkLight))failures.push([design,s.key,issue]);
        const sizes=s.device==='tv'?tvSizes:s.portrait?[[390,844],[375,667],[320,568]]:phoneSizes;
        for(const [w,h,issue] of await page.evaluate(layout,sizes))failures.push([design,s.key,w,h,issue]);
        tested+=sizes.length;
      }
      if (!flags.includes('--quiet')){
        const file=path.join(shots,design+'-'+s.key+'.png');
        if(flags.includes('--full')) await page.screenshot({path:file});
        else await frame.screenshot({path:file});
      }
      if (design==='pit' && flags.includes('--variants')){
        const dropdown=page.locator('.review-setting select');
        if (await dropdown.count()) {
          const setting=await dropdown.getAttribute('data-variant');
          const values=await dropdown.locator('option').evaluateAll(list=>list.map(x=>x.value));
          for (const value of values) {
            await dropdown.selectOption(value);
            await settle();
            const progress=frame.locator('.progress-total');
            for(const view of (await progress.count()?['','-progress']:[''])){
              if(view)await progress.click();
              await settle();
              if(flags.includes('--audit')){
                for(const issue of await page.evaluate(checkLight))failures.push([design,s.key,value,view,issue]);
                const sizes=s.device==='tv'?tvSizes:phoneSizes;
                for(const [w,h,issue] of await page.evaluate(layout,sizes))failures.push([design,s.key,value,view,w,h,issue]);
                tested+=sizes.length;
              }
              if(!flags.includes('--quiet')) await frame.screenshot({path:path.join(shots,design+'-'+s.key+'-'+value+view+'.png')});
              if(view)await progress.click();
            }
          }
          await dropdown.selectOption(values[0]);
          console.log(s.key,setting,values.length);
        }
      }
    }
    console.log(design,inspect.length,'screens');
  }
  if(flags.includes('--audit')){
    console.log('Checked',tested,'layouts');
    fs.writeFileSync(path.join(shots,'geometry.json'),JSON.stringify(failures,null,2));
    if(failures.length) console.log(failures.slice(0,15));
    assert.equal(failures.length,0,'Unexpected lighting, overflow or overlapping targets');
  }
}
try {
  assert.ok(inspect.length);
  await page.goto(url);
  await settle();
  await clean();
  if(flags.includes('--hud')) await checkHud();
  if (!flags.includes('--interact') || flags.includes('--audit')) await scan();
  if (flags.includes('--interact')){
    await page.goto(url+'#screen=tv-welcome&design=pit');
    await page.reload();
    await settle();
    await interact();
  }
  assert.equal(errors.length,0,errors.join('\n'));
} finally {
  if(errors.length)console.error(errors);
  await chrome.close();
}
async function checkHud() {
  // Test the geometry of the actual markup on every logged video frame.
  // Use a detached copy of the active view, with the same container units.
  const bundle=await build({entryPoints:[path.join(ROOT,'scripts/ui-pass/race.js')],bundle:true,
    format:'iife',globalName:'reviewRace',write:false,target:'es2022'});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const result=await page.evaluate(()=>{
    const root=document.createElement('div');
    root.className='screen tv pit refined flat grid-art platforms';
    root.style.cssText='position:absolute;top:0;left:0;visibility:hidden;width:1280px;height:720px';
    root.innerHTML='<div class="game"><div class="race-shot"></div></div>';
    document.body.append(root);
    const layer=root.querySelector('.race-shot');
    const {frames}=window.catalogue.replay;
    const {hud,tags}=window.reviewRace;
    const ctx={refined:true,flat:true,art:'platform'};
    const conflicts=[],picks=new Set();
    let tagCount=0, smallest=Infinity;
    for (let i=0;i<frames.length;i++) {
      const frame=frames[i];
      layer.innerHTML=tags(frame,false,true)+frame.cells.map(c=>hud(ctx,frame,c)).join('');
      const zones=[...layer.querySelectorAll('.driver, .timing, .pickup')].map(e=>[e.className,e.getBoundingClientRect()]);
      for(const cell of layer.querySelectorAll('.cell')){
        const plate=cell.querySelector('.driver').getBoundingClientRect();
        const slot=cell.querySelector('.pickup').getBoundingClientRect();
        if(slot.top<=plate.bottom)conflicts.push([i,'plate']);
        smallest=Math.min(smallest,slot.height);
        const item=cell.querySelector('.pickup.loaded');
        if(item)picks.add(item.getAttribute('aria-label'));
      }
      for(const tag of layer.querySelectorAll('.rival')){
        const t=tag.getBoundingClientRect();
        for(const [name,r] of zones) {
          if (r.left<t.right&&r.right>t.left&&r.bottom>t.top&&r.top<t.bottom) conflicts.push([i,name,tag.innerText]);
        }
        tagCount++;
        zones.push(['another tag',t]);
      }
    }
    root.remove();
    return {frames:frames.length,tagCount,smallest,picks:[...picks],collisions:conflicts.length,sample:conflicts.slice(0,6)};
  });
  console.log('Pit Pass HUD',result);
  assert.equal(result.collisions,0);
  assert.ok(result.smallest>=85);
  assert.ok(result.tagCount>result.frames);
  assert.equal(result.picks.length,4);
}

async function interact() {
  page.setDefaultTimeout(7000);
  const pressed=async key=>assert.equal(await page.locator(`.board [data-do="${key}"]`).first().getAttribute('aria-pressed'),'true',key);
  const expectKey=key=>page.locator(`.board .screen[data-key="${key}"]`).first().waitFor();
  const testName='Wagon <&> López';
  const variant=key=>page.locator(`[data-variant="${key}"]`);
  const ratio=async(name)=>page.locator(name).evaluate(el=>el.offsetWidth/el.closest('.screen').offsetWidth);
  await snap('pit-start');
  await variant('photo').selectOption('skyline');
  const selectedPhoto=await page.locator('.race-photo img').getAttribute('alt');
  assert.equal(selectedPhoto,'Skyline race');
  await cmd('compare');
  assert.equal(await page.locator('[data-side=First]').inputValue(),'prior');
  await snap('title-compare');
  await cmd('tv-hud-rocket');
  await snap('items-compare');
  assert.equal(await ratio('.prior .pickup.loaded >> nth=0'),await ratio('.platforms .pickup.loaded >> nth=0'));
  await page.locator('[data-side=First]').selectOption('first');
  const old=await ratio('.first .pickup.loaded >> nth=0');
  const bigger=await ratio('.platforms .pickup.loaded >> nth=0');
  assert.ok(bigger>1.65*old);
  await page.locator('[data-side=First]').selectOption('night');
  assert.equal(await page.locator('.night .cell').count(),4);
  await page.locator('[data-side=First]').selectOption('prior');
  await cmd('compare');
  await cmd('tv-welcome');
  await variant('photo').selectOption('riptide');
  await cmd('tv-lobby-cup');
  for(const name of ['lineup','paddock']) {
    await variant('lobby').selectOption(name);
    await snap('lobby-'+name);
    assert.ok(await page.locator('.seat').evaluateAll(seats=>seats.length===4 &&
      seats.every(s=>parseFloat(window.getComputedStyle(s).borderTopWidth)<=1.6 &&
        window.getComputedStyle(s).backgroundColor==='rgba(0, 0, 0, 0)')));
    await click('progress');
    assert.equal(await page.locator('.tally').count(),5);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.tally').count(),0);
    assert.equal(await page.locator('.ticket .qr').count(),1);
  }
  await variant('lobby').selectOption('lineup');
  await cmd('phone-lobby-race');
  assert.equal(await variant('artwork').inputValue(),'platforms');
  assert.equal(await page.locator('.round-cups .island').count(),5);
  await cmd('compare');
  assert.equal(await page.locator('.prior .track-view').count(),5);
  assert.equal(await page.locator('.platforms .round-cups .island').count(),5);
  await cmd('compare');
  await click('cup:2');
  await variant('artwork').selectOption('models');
  await pressed('cup:2');
  assert.equal(await page.locator('.mode-art .island').count(),5);
  await variant('artwork').selectOption('tracks');
  await pressed('cup:2');
  assert.equal(await page.locator('.track-view').count(),5);
  await variant('artwork').selectOption('platforms');
  await pressed('cup:2');
  await click('cup:0');
  const tiles=await page.locator('.mode-tile').evaluateAll(items=>items.map(el=>el.offsetTop));
  assert.equal(tiles.length,8);
  assert.equal(new Set(tiles.slice(0,5)).size,1);
  assert.equal(new Set(tiles.slice(5)).size,1);
  assert.ok(tiles[0]<tiles[5]);
  await cmd('phone-settings');
  const gaps=await page.locator('.settings-main').evaluate(e=>{
    const [head,options,done]=[e.firstElementChild,e.querySelector('.settings-stack'),e.lastElementChild];
    return [options.firstElementChild.getBoundingClientRect().top-head.getBoundingClientRect().bottom,
      done.getBoundingClientRect().top-options.lastElementChild.getBoundingClientRect().bottom];
  });
  assert.ok(Math.min(...gaps)>0&&Math.abs(gaps[1]-gaps[0])<2);
  await cmd('tv-podium');
  await settle();
  assert.equal(await page.locator('.platform .place-label').count(),3);
  assert.equal(await page.locator('.remaining li').count(),5);
  assert.equal(await page.locator('.platform .toy').count(),3);
  assert.ok(await page.locator('.platform .place-label').evaluateAll(steps=>steps.every(step=>{
    const top=step.getBoundingClientRect().top;
    const car=step.querySelector('.toy').getBoundingClientRect();
    return car.top<top && car.bottom>top && car.bottom<step.querySelector('b').getBoundingClientRect().top;
  })),'Podium cars must sit on their steps above the rank');
  await snap('light-podium');
  await cmd('tv-welcome');
  console.log('Photographs, comparison, layout options, settings, cups, item scale and podium OK');
  await cmd('all');
  await snap('index-tv');
  assert.equal(await page.locator('.tiles .tile').count(),screens.filter(s=>s.device==='tv').length);
  await cmd('list-phone');
  assert.equal(await page.locator('.tiles .tile').count(),screens.filter(s=>s.device==='phone').length);
  await snap('index-phone');
  await page.locator('.tiles [data-ui=phone-name]').click();
  await expectKey('phone-name');
  await page.locator('.board input').fill(testName);
  await click('join');
  await expectKey('phone-settings-intro');
  await click('option:buttons:on');
  await click('settings-back');
  await expectKey('phone-lobby-host');
  assert.equal(await page.locator('.player-name b').innerText(),testName);
  await click('car:3');
  await pressed('car:3');
  await cmd('prior');
  await pressed('car:3');
  await cmd('pit');
  await pressed('car:3');
  await snap('custom-garage');
  await click('phone-lobby-race');
  await click('cup:2');
  await click('phone-stars');
  await expectKey('phone-stars');
  await click('phone-lobby-race');
  await pressed('cup:2');
  await click('settings');
  await click('option:quality:on');
  await pressed('option:quality:on');
  await click('settings-back');
  await pressed('cup:2');
  await click('launch');
  await expectKey('phone-playing-buttons');
  await snap('custom-buttons');
  const pad=page.locator('[data-do=left]');
  const rect=await pad.boundingBox();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  assert.ok(await pad.evaluate(e=>e.classList.contains('held')));
  await page.mouse.up();
  await click('item');
  assert.ok(await page.locator('[data-do=item]').isDisabled());
  await click('phone-paused');
  await click('confirm');
  await click('cancel');
  await expectKey('phone-paused');
  await click('resume');
  await expectKey('phone-playing-buttons');
  console.log('Join, selection, steering controls and pause OK');
  await cmd('phone-cup-podium-settled');
  await click('rating:3');
  await click('answer:controls:Okay');
  await click('answer:bots:Just right');
  await click('write:liked');
  await page.fill('textarea',testName+' '+('w'.repeat(300)));
  assert.equal(await page.locator('.characters').textContent(),'300 / 300');
  await click('form');
  await pressed('answer:bots:Just right');
  await click('stats');
  await click('details');
  await expectKey('phone-feedback-off');
  await click('form');
  await click('dismiss');
  await click('rating:4');
  await pressed('answer:controls:Okay');
  await snap('custom-feedback');
  assert.ok(await page.locator('.feedback').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'Comment widened the feedback form');
  await click('thanks');
  await click('done');
  await expectKey('phone-feedback-sent');
  await cmd('tv-lobby-cup');
  await click('tv-info');
  await click('tv-licenses');
  await click('category:3');
  await click('license:0');
  await expectKey('tv-notice');
  assert.ok((await page.locator('.terms').textContent()).includes('OFL'));
  await click('credit-list');
  await click('return');
  await expectKey('tv-info');
  await cmd('tv-welcome');
  await click('tv-trailer');
  await page.waitForFunction(()=>document.querySelector('.board video')?.readyState>=1);
  await click('return');
  await expectKey('tv-welcome');
  console.log('Feedback, credits and trailer metadata OK');
  await cmd('tv-replay');
  await cmd('compare');
  await page.locator('[data-side=First]').selectOption('base');
  await cmd('play');
  await page.waitForFunction(()=>+document.getElementById('scrub').value>18);
  await cmd('play');
  await page.locator('#scrub').evaluate(el=>{el.value='350';el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.waitForFunction(()=>document.getElementById('clock').textContent==='5.8 s');
  await snap('replay-base');
  await page.locator('[data-side=First]').selectOption('prior');
  assert.equal(await page.locator('#boards .movie').count(),2);
  assert.equal(await page.locator('#boards .cell').count(),8);
  await snap('replay-compare');
  await cmd('play');
  await page.waitForFunction(()=>+document.getElementById('scrub').value>370);
  await cmd('restart');
  await page.waitForFunction(()=>document.getElementById('clock').textContent==='0.0 s');
  await cmd('compare');
  await page.keyboard.press('1');
  await page.waitForSelector('#boards .screen.base');
  await page.keyboard.press('2');
  await cmd('tv-welcome');
  await cmd('focus');
  await page.waitForSelector('body.focus');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await expectKey('tv-lobby-empty');
  await cmd('together');
  await expectKey('phone-name');
  await cmd('phone-lobby-host');
  await click('car:2');
  assert.equal(await page.locator('.board .seat:first-child img').getAttribute('alt'),'Carve');
  await snap('paired-setup');
  await click('phone-lobby-race');
  for(const [i,title] of ['Beach Cup','Snow Cup','Backyard Cup','Canyon Cup','locked','World Tour','Random','Endless Run'].entries()){
    if(i===4) continue;
    await click('cup:'+i);
    await settle();
    assert.equal(await page.locator('.board .series h2').innerText(),title);
    if(i===2) await snap('paired-pick');
  }
  await click('cup:3');
  await variant('lobby').selectOption('paddock');
  await variant('artwork').selectOption('models');
  assert.equal(await page.locator('.board .paddock .series h2').innerText(),'Canyon Cup');
  await pressed('cup:3');
  await variant('artwork').selectOption('platforms');
  await variant('lobby').selectOption('lineup');
  await snap('paired-canyon');
  await click('launch');
  await page.waitForFunction(()=>+document.getElementById('scrub').value>15);
  await cmd('play');
  await page.locator('#scrub').evaluate(el=>{el.value='350';el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.waitForFunction(()=>document.getElementById('clock').textContent==='5.8 s');
  await snap('paired-race');
  assert.equal(await page.locator('.board .pad.item').isDisabled(),false);
  await cmd('phone-cup-podium-settled');
  await snap('paired-end');
  await cmd('together');
  await cmd('pit');
  console.log('Linked car, cup, replay and podium OK');
  await cmd('phone-lobby-race');
  console.log('Playback, seeking, comparison and keyboard OK');
  for(const [width,height] of [[1440,900],[1080,768],[992,700],[860,580],[750,420],[653,281],[568,272],[430,926],[390,844],[320,568]]){
    await page.setViewportSize({width,height});
    await snap('controller-'+width);
    await cmd('compare');
    await snap('compare-'+width);
    const fit=await page.evaluate(()=>{
      const view=document.querySelector('#review');
      return [...view.querySelectorAll('.screen, #bar button, #bar select, #controls button')].every(el=>{
        const r=el.getBoundingClientRect();
        return r.left>=-1&&r.right<=window.innerWidth+1&&r.top>=-1&&r.bottom<=window.innerHeight+1;
      });
    });
    assert.ok(fit,'Review chrome outside '+width+'×'+height);
    await cmd('compare');
  }
  await page.setViewportSize(defaultSize);
  console.log('Review viewport sweep OK');
}
