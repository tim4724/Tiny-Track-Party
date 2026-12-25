// A clip out of filmed shots: node scratch/studio/crew-trouble/build.mjs <clip id> [--nosound]   what it is: clips.mjs
import fs from 'node:fs'; import path from 'node:path'; import {spawnSync,execFileSync} from 'node:child_process'; import clips from './clips.mjs';
const id=process.argv[2],c=clips[id],D='scratch/studio/clips/'+id,OUT='scratch/studio/crew-trouble/out',run=(x,a)=>execFileSync(x,a,{stdio:['ignore','inherit','inherit']});fs.mkdirSync(D,{recursive:true});
const F=c.shots.flatMap(s=>{const d=path.join(OUT,s);return fs.readdirSync(d).filter(f=>f.endsWith('.jpg')).sort().map(f=>path.resolve(d,f))}),sec=F.length/60;
const list=`scratch/studio/crew-trouble/${id}.txt`;fs.writeFileSync(list,F.map(f=>`file '${f}'\nduration ${1/60}`).join('\n'));
run('ffmpeg',['-v','error','-y','-r','60','-f','concat','-safe','0','-i',list,'-vf','scale=1280:720:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setpts=N/60/TB','-r','60','-frames:v',String(F.length),'-c:v','libx264','-preset','slow','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv','-movflags','+faststart',D+'/v.mp4']);
run('ffmpeg',['-v','error','-y','-i',F[Math.round(c.poster*60)],'-vf','scale=640:360:flags=lanczos','-q:v','3','-update','1',D+'/poster.jpg']);
const snd=`node scratch/studio/gamesound.mjs --track ${c.track} --seed ${c.seed} --at ${c.at} --seconds ${sec} --seats ${c.seats} --out ${D}/a.wav`;
if(!process.argv.includes('--nosound'))console.log(spawnSync('bash',['-c',snd],{encoding:'utf8'}).stdout);
const {shots,poster,at,seats,track,seed,file,...j}=c;
fs.writeFileSync(D+'/clip.json',JSON.stringify({id,slot:'trouble',by:'Astra',seconds:+sec.toFixed(4),gain:0,titles:[],...j,source:`node scratch/studio/crew-trouble/film.mjs scratch/studio/crew-trouble/${file} --only ${shots.join(',')} --scale 2 ; ${track} seed ${seed} from race second ${at}; then node scratch/studio/crew-trouble/build.mjs ${id}. Sound: ${snd}`},null,1));
console.log(id,F.length,'frames',sec);
