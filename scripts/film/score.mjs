import fs from 'node:fs';
const R=fs.readFileSync('scripts/film/races.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l)); const o=[];
for(const r of R){const fin=r.ev.find(e=>e.type==='finish'&&e.id===0); if(!fin)continue;
 for(const h of r.ev.filter(e=>e.type==='spin'&&e.cause==='rocket'&&typeof e.id==='number'&&e.id!==0)){
  const u=r.ev.filter(e=>e.type==='item_use'&&e.item==='rocket'&&e.n<h.n&&e.n>h.n-240*3).at(-1); if(!u||u.id!==0)continue; u.pos??=h.pos; h.pos??=u.pos; if(!h.pos)continue;
  const pf=u.pos[0][0],pv=u.pos[h.id][0]; const left=(fin.n-h.n)/240; if(left>14||pf<=pv)continue;
  const spunAfter=r.ev.some(e=>e.type==='spin'&&e.id===0&&e.n>u.n&&e.n<fin.n);
  const b0=r.ev.filter(e=>e.type==='spin'&&e.id===0).map(e=>e.cause+'@'+(e.n/240).toFixed(1)); const mon=r.ev.filter(e=>e.type==='item_use'&&e.item==='monster'&&e.id===0).map(e=>(e.n/240).toFixed(1));
  o.push({track:r.track,seed:r.seed,rank:fin.rank,victim:h.id,pf,pv,fly:+((h.n-u.n)/240).toFixed(2),left:+left.toFixed(1),use:+(u.n/240).toFixed(1),fin:+(fin.n/240).toFixed(1),gap:+(h.pos[h.id][1]-h.pos[0][1]).toFixed(1),spins:b0.join(','),mon:mon.join(','),spunAfter,score:(fin.rank===1?10:0)+(pv===1&&pf===2?4:pv===1?2:0)+(h.id===2?1.5:0)-(left/4)+(b0.length?1:0)+(mon.length?1.5:0)-(spunAfter?3:0)+Math.min(1.5,(h.n-u.n)/240)});}}
o.sort((a,b)=>b.score-a.score);console.log(R.length,'races',o.length,'candidates');for(const x of o.slice(0,28))console.log(JSON.stringify(x));
