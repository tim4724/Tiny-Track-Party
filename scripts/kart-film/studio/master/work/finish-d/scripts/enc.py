"""enc(id, first, files): the 4K file out of full size jpg/png frames (bt601 full range jpg, as the game and OpenCV write them)"""
import json, os, subprocess
def enc(id, first, files):
    d = f'master/clips/{id}'; os.makedirs(d, exist_ok=True); l = f'master/work/{id}/list.txt'
    for f in files: assert os.path.exists(f), f
    open(l, 'w').write(''.join(f"file '{os.path.abspath(f)}'\nduration {1 / 60}\n" for f in files))
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-r', '60', '-f', 'concat', '-safe', '0', '-i', l, '-vf', 'settb=1/60,setpts=N,scale=3840:2160:flags=lanczos+accurate_rnd+full_chroma_int:in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
      '-r', '60', '-frames:v', str(len(files)), '-c:v', 'libx264', '-preset', 'medium', '-crf', '10', '-threads', '4', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-an', '-movflags', '+faststart', d + '/v.mp4'], check=True)
    json.dump({'id': id, 'first': first, 'frames': len(files)}, open(d + '/clip.json', 'w')); print(id, first, len(files), os.path.getsize(d + '/v.mp4') / 1e6, 'MB')
