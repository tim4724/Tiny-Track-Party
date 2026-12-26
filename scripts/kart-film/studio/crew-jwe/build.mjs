// Title times in the spec count from the start of the footage; clip.json gets them counted from `in`.
// crew-jwe's copy: builds into crew-jwe/build and takes lobby parts ({seconds, cues}) as well as races
// Frames + the game's sound -> scratch/studio/clips/<id>. node scratch/studio/crew-worlds/build.mjs <spec.mjs> [--only id] [--quiet: keep the a.wav that is there]
// spec default-exports [{ id, segs:[{dir, from, n}], sound:[{track,seed,at,seconds,seats}], poster: second, titles:[{png: path, in, out}], ...the rest of clip.json }]
// Sounds are laid end to end and must add up to the picture; joints get a 12 ms cross-dip against clicks.
import fs from 'node:fs'; import path from 'node:path'; import {pathToFileURL} from 'node:url'; import {spawnSync} from 'node:child_process'; import {gameSound} from '../gamesound.mjs'; import {args} from '../../../scripts/lib/capture.mjs';
const A=args(process.argv.slice(3)),S='scratch/studio',specs=(await import(pathToFileURL(path.resolve(process.argv[2])))).default.filter(s=>!A.only||A.only.split(',').includes(s.id));
const ff=(...a)=>{const r=spawnSync('ffmpeg',['-v','error','-y',...a],{encoding:'utf8'});if(r.status)throw new Error(r.stderr)};
for(const {segs,sound,poster,out,...c} of specs){const dir=path.join(S,'crew-jwe/build',c.id);fs.mkdirSync(dir,{recursive:true});
 const files=segs.flatMap(g=>Array.from({length:g.n},(_,i)=>path.resolve(g.dir,String((g.from||0)+i).padStart(5,'0')+'.jpg')));for(const f of files)if(!fs.existsSync(f))throw new Error('missing '+f);
 const list=path.join(dir,'.list');fs.writeFileSync(list,files.map(f=>`file '${f}'\nduration ${1/60}`).join('\n'));
 // frames are full range JPEG (bt601 matrix): to tv range bt709
 ff('-r','60','-f','concat','-safe','0','-i',list,'-vf','settb=1/60,setpts=N,scale=1280:720:flags=lanczos:in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv','-r','60','-frames:v',String(files.length),'-c:v','libx264','-preset','slow','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv','-movflags','+faststart','-an',path.join(dir,'v.mp4'));fs.rmSync(list);
 const P=Math.round(poster*60);ff('-i',files[P],'-vf','scale=640:360:flags=lanczos','-q:v','3','-update','1','-frames:v','1',path.join(dir,'poster.jpg'));
 const wavf=path.join(dir,'a.wav');
 if(!A.quiet||!fs.existsSync(wavf)){const parts=[];for(const [i,x] of sound.entries()){const f=path.join(dir,`.s${i}.wav`);const r=await gameSound({seats:[0],...x,out:f});parts.push(fs.readFileSync(f));fs.rmSync(f);console.log(c.id,i,r.clipped?'CLIPPED '+r.clipped:'',r.sounds.map(s=>s.t.toFixed(2)+' '+s.cue).join(', ').slice(0,400))}
  const pcm=parts.map(b=>Buffer.from(b.subarray(b.indexOf('data')+8))),N=12*48;pcm.forEach((b,i)=>{const n=b.length/4;for(let k=0;k<N;k++)for(const ch of [0,1]){if(i){const o=(k*2+ch)*2;b.writeInt16LE(Math.round(b.readInt16LE(o)*k/N),o)}if(i<pcm.length-1){const o=((n-1-k)*2+ch)*2;b.writeInt16LE(Math.round(b.readInt16LE(o)*k/N),o)}}});
  const d=Buffer.concat(pcm),h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+d.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(2,22);h.writeUInt32LE(48000,24);h.writeUInt32LE(192000,28);h.writeUInt16LE(4,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(d.length,40);fs.writeFileSync(wavf,Buffer.concat([h,d]))}
 c.titles=(c.titles||[]).map((t,i)=>{const n=i?`title${i+1}.png`:'title.png';fs.copyFileSync(t.png,path.join(dir,n));return{...t,png:n,in:+Math.max(0,t.in-c.in).toFixed(2),out:+Math.min(c.max,t.out-c.in).toFixed(2)}});
 const src=c.source+' Sound: '+sound.map(x=>x.at===undefined?`node scratch/studio/gamesound.mjs --seconds ${+x.seconds.toFixed(4)}${x.cues?` --cues ${x.cues.map(q=>q.name+'@'+q.t).join(',')}`:' (silence)'}`:`node scratch/studio/gamesound.mjs --track ${x.track} --seed ${x.seed} --at ${+x.at.toFixed(4)} --seconds ${+x.seconds.toFixed(4)} --seats ${(x.seats||[0]).join(',')}`).join(' ; ');
 fs.writeFileSync(path.join(dir,'clip.json'),JSON.stringify({gain:0,...c,seconds:+(files.length/60).toFixed(4),source:src},null,1));
 console.log(c.id,files.length/60)}
process.exit(0);
