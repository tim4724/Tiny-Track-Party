// Bundle the offline review. No routes, data or styles are installed in the game.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {CAPTURED_SCENARIOS} from '../../public/shared/galleryScenarios.js';
import {TRACK_LIST} from '../../public/shared/tracks.js';
import {TRACK_SCHEMATICS} from '../../public/shared/trackSchematics.js';
import {packSchematic, unpackSchematic} from '../../public/shared/schematicCodec.js';
import {buildQRMatrix} from '../../public/shared/qr.js';
import {creditsFor, LICENSES} from '../../public/shared/credits.js';
import {TRACK_MUSIC} from '../../public/display/audio/musicCatalogue.js';
import {NAME_MAX} from '../../public/shared/names.js';
import protocol from '../../public/shared/protocol.js';
import catalog from './catalog.js';
import {drawings} from './illustrations.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir,'../..');
const out = path.join(root,'scratch/ui-pass');
const bundled = process.argv.includes('--portable');
const read = file => fs.readFileSync(file, 'utf8');
const readData = name => JSON.parse(read(path.join(out,'captures',name+'.json')));
const pub = path.join(root,'public');
const media = {};
for (const [name,svg] of Object.entries(drawings)) {
  media['flat-'+name]='data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64');
}
function asset(file) {
  if (!fs.existsSync(file)) throw Error('Missing '+file);
  if (!bundled) return path.relative(out, file);
  const mime = { '.webp':'image/webp', '.png':'image/png', '.woff2':'font/woff2', '.mp4':'video/mp4' }[path.extname(file)];
  return 'data:'+mime+';base64,'+fs.readFileSync(file).toString('base64');
}
const { screens } = catalog;
const ids = new Set(screens.map(s=>s.key));
if (ids.size !== screens.length) throw Error('Duplicate screen');
for (const key of [...CAPTURED_SCENARIOS.map(s=>'tv-'+s.id), ...readData('controller').map(k=>'phone-'+k)]) {
  if (!ids.has(key)) throw Error('Missing '+key);
}
const races = {};
for (const screen of screens) {
  const {key, id} = screen;
  if (key.startsWith('tv-') && fs.existsSync(path.join(out,'captures',key+'.json'))) {
    races[id] = readData(key);
    media['race-'+id] = asset(path.join(out,'captures','race-'+id+'.webp'));
  }
  media[key] = asset(path.join(out,'captures',key+'.webp'));
}
for (const name of ['lobby-empty','lobby-cup','lobby-tour','lobby-random','lobby-duo','powder','ribbon','wash']) {
  media['view-'+name] = asset(path.join(out,'captures','view-'+name+'.webp'));
}
const titles={riptide:'Riptide',bridge:'Riptide · Pier',cove:'Cove',powder:'Powder',ribbon:'Ribbon',crag:'Crag',skyline:'Skyline'};
for (const id of Object.keys(titles)) media['welcome-'+id]=asset(path.join(out,'captures','welcome-'+id+'.webp'));
for (const id of ['tidepool','powder','ribbon','wash']) media['demo-'+id]=asset(path.join(out,'captures','demo-'+id+'.webp'));
for (const name of ['day','night','boulevard','trophy','rostrum','cup0','cup1','cup2','cup3','cup4','car0','car1','car2','car3']) {
  media[name] = asset(path.join(out,'art',name+'.webp'));
}
media.app = asset(path.join(pub,'controller/paperballoon-controller.webp'));
for (const i of protocol.CAR_NAMES.keys()) {
  for (const suffix of ['','-right']) {
    const name='grid-car'+i+suffix;
    media[name]=asset(path.join(out,'art',name+'.webp'));
  }
}
media.trailer = asset(path.join(pub,'assets/trailer/trailer-v3.mp4'));
media.replay = asset(path.join(out,'captures/race.mp4'));
media['race-replay'] = asset(path.join(out,'captures/race-replay.webp'));
const cups = [];
for (const {id, name, cup, cupName} of TRACK_LIST) {
  let series = cups.find(c=>c.id === cup);
  if (!series) {
    series = { id:cup, name:cupName, tracks:[] };
    cups.push(series);
  }
  series.tracks.push({id, name, ...unpackSchematic(packSchematic(TRACK_SCHEMATICS[id]))});
}
for (const [i,{id}] of cups.entries()) {
  media['cup-'+id]=asset(path.join(out,'captures','cup-'+id+'.webp'));
  media['platform'+i]=asset(path.join(out,'art','platform'+i+'.webp'));
}
const items = {};
for (const item of ['banana','rocket','boost','monster']) {
  items[item] = read(path.join(pub,'assets/items',item+'.svg')).replace(/<!--[\s\S]*?-->/g,'');
}

// The demo join codes intentionally encode labels only. No live room, network,
// install, controller permission or feedback service is part of this review.
function qr(label) {
  const {size, modules} = buildQRMatrix(label);
  const paths = modules.map((on,i)=>on ? 'M'+(i%size)+' '+Math.floor(i/size)+'h1v1h-1z' : '').join('');
  return '<svg viewBox="-2 -2 '+(size+4)+' '+(size+4)+'" shape-rendering="crispEdges" aria-hidden="true"><rect width="100%" height="100%" x="-2" y="-2" fill="white"/><path d="'+paths+'" fill="#0f182b"/></svg>';
}
const codes = { join:qr('Tiny Track Party - UI preview - TEST'), rejoin:qr('Tiny Track Party - Rejoin preview - TEST'),
  privacy:qr('https://paperballoon.games/en/privacy'), imprint:qr('https://paperballoon.games/en/imprint') };
const credits = creditsFor(TRACK_MUSIC).map(g=>({section:g.section,entries:g.entries.map(e=>({
  title:e.title, author:e.author, license:e.license, url:e.url, licenseUrl:LICENSES[e.license]?.url,
  notice:e.notice && read(fileURLToPath(e.notice))
}))}));
const terms = Object.fromEntries(['CC-BY 4.0','CC0 1.0'].map(id=>[id,read(path.join(root,'shells/licenses',id.replace(' ','-')+'.txt'))]));
const version = execFileSync('git',['describe','--always','--tags','--match','[0-9]*'],{cwd:root,encoding:'utf8'}).trim();
const data = {media, titles, races, items, cups, codes, credits, terms, version, replay:readData('replay'), ratings:readData('ratings'), boards:readData('boards'),
  cars:protocol.CAR_NAMES, colors:protocol.CAR_COLORS, random:protocol.RANDOM_RACES.DEFAULT, nameMax:NAME_MAX};
const bundle = await build({entryPoints:[path.join(dir,'app.js')],bundle:true,format:'iife',write:false,target:'es2022'});
let css = ['review','kit','display','controller','pit-pass','flat'].map(f=>read(path.join(dir,f+'.css'))).join('\n');
css = css.replace(/@(fredoka|nunito)@/g, (s,name)=>asset(path.join(pub,'assets/fonts',name+'-variable.woff2')));
const html = read(path.join(dir,'page.html')).replace('/*STYLE*/',()=>css)
  .replace('/*DATA*/',()=>JSON.stringify(data).replaceAll('<','\\u003c'))
  .replace('/*APP*/',()=>bundle.outputFiles[0].text.replaceAll('</script','<\\/script'));
const filename = path.join(out, bundled ? 'tiny-track-ui.html' : 'index.html');
fs.writeFileSync(filename, html);
console.log(screens.length+' screens · '+Object.keys(races).length+' race frames · '+filename);
