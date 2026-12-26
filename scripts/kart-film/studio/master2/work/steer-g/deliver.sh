#!/bin/bash
# out/00032..00359.png -> master2/clips/steer-g/v.mp4 + clip.json. From the repo root.
W=scratch/studio/master2/work/steer-g; D=scratch/studio/master2/clips/steer-g; mkdir -p $D
[ $(ls $W/out/*.png | wc -l) = 328 ] || { echo frames missing; exit 1; }
ffmpeg -v error -y -framerate 60 -start_number 32 -i $W/out/%05d.png -frames:v 328 -vf "scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,setsar=1,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv" -c:v libx264 -preset medium -crf 10 -threads 4 -x264-params colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -an -movflags +faststart $D/v.mp4 || exit 1
echo '{"id":"steer-g","first":32,"frames":328}' > $D/clip.json
