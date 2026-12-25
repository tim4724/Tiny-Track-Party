// start-d out of its two filmed shots: node scratch/studio/crew-slip/build.mjs
import fs from 'node:fs'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
const D='scratch/studio/clips/start-d',OUT='scratch/studio/crew-slip/full',run=(x,a)=>execFileSync(x,a,{stdio:['ignore','inherit','inherit']});fs.mkdirSync(D,{recursive:true});
const F=['start-d1','start-d2'].flatMap(s=>{const d=path.join(OUT,s);return fs.readdirSync(d).filter(f=>f.endsWith('.jpg')).sort().map(f=>path.resolve(d,f))}),sec=F.length/60;
const list='scratch/studio/crew-slip/start-d.txt',POSTER=Number(process.argv[2]||227);fs.writeFileSync(list,F.map(f=>`file '${f}'\nduration ${1/60}`).join('\n'));
run('ffmpeg',['-v','error','-y','-r','60','-f','concat','-safe','0','-i',list,'-vf','scale=1280:720:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setpts=N/60/TB','-r','60','-frames:v',String(F.length),'-c:v','libx264','-preset','slow','-crf','20','-g','15','-keyint_min','15','-sc_threshold','0','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv','-movflags','+faststart',D+'/v.mp4']);
run('ffmpeg',['-v','error','-y','-i',F[POSTER],'-vf','scale=640:360:flags=lanczos','-q:v','3','-update','1',D+'/poster.jpg']);
const snd=`gamesound.mjs --track ribbon --seed 63018 --at 111.65 --seconds ${sec.toFixed(4)} --seats 0,2`;
run('node',['scratch/studio/gamesound.mjs',...snd.split(' ').slice(1),'--out',D+'/a.wav']);
fs.writeFileSync(D+'/clip.json',JSON.stringify({id:'start-d',slot:'start',name:'The banana trap',what:'Mia drives alone in the sun and drops a banana; Ava slips on it, and Theo and Leo drive past her.',by:'Astra',seconds:+sec.toFixed(4),
 in:.8,want:4.8,min:4.3,max:6.2,hit:3.817,gain:Number(process.argv[3]||2),titles:[],
 source:`node scratch/studio/crew-ends/film.mjs scratch/studio/astra/fix/start-d.mjs --scale 2 --out scratch/studio/crew-slip/full (ribbon, seed 63018, from 111.65), then node scratch/studio/crew-slip/build.mjs; sound: ${snd}`,
 weak:'No item box comes before the banana: she already carries it. Ava is hit at the side of her wheel, not head on. After 5.6 s a lap bell rings and older bananas lie on the road, small.'},null,1)+'\n');
console.log(F.length,'frames',sec);
