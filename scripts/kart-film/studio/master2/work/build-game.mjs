// The 4K masters of the pure game clips, from their 3840x2160 frames: node scratch/studio/master2/work/build-game.mjs [clip id ...]   (how the frames are filmed: film-game.sh)
import fs from 'node:fs'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
const M='scratch/studio/master2/',plan=JSON.parse(fs.readFileSync(M+'review-plan.json')).plan;
const SRC={'start-a':[M+'work/start-a/frames/',['start-a']],'trouble-f':[M+'work/trouble-f/frames/',['xh']],'end-e':[M+'work/end-e/frames/',['ee']]};
for(const id of process.argv.length>2?process.argv.slice(2):Object.keys(SRC)){
 const [dir,shots]=SRC[id],s=plan.segs.find(x=>x.clip===id);
 const all=shots.flatMap(x=>fs.readdirSync(dir+x).filter(f=>f.endsWith('.jpg')).sort().map(f=>path.resolve(dir+x,f)));
 all.length=Math.min(all.length,s.clipFrames);if(all.length!==s.clipFrames)throw new Error(`${id}: ${all.length} frames, not ${s.clipFrames}`);
 const first=Math.max(0,s.src-12),F=all.slice(first,Math.min(all.length,s.src+s.n+12));
 const list=`${M}work/${id}/list.txt`,D=`${M}clips/${id}/`;fs.mkdirSync(D,{recursive:true});fs.writeFileSync(list,F.map(f=>`file '${f}'\nduration ${1/60}`).join('\n'));
 execFileSync('ffmpeg',['-v','error','-y','-r','60','-f','concat','-safe','0','-i',list,'-vf','scale=3840:2160:flags=lanczos+accurate_rnd:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setpts=N/60/TB','-r','60','-frames:v',String(F.length),'-c:v','libx264','-preset','medium','-crf','10','-threads','4','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv','-movflags','+faststart',D+'v.mp4'],{stdio:'inherit'});
 fs.writeFileSync(D+'clip.json',JSON.stringify({id,first,frames:F.length})+'\n');console.log(id,first,F.length);
}
