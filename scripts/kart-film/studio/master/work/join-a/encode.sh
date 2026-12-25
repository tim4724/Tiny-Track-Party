#!/bin/bash
# room/out/join-a frames 4..315 -> master/clips/join-a/v.mp4 + clip.json
set -e; S=scratch/studio; O=$S/master/clips/join-a; mkdir -p $O
ffmpeg -v error -y -framerate 60 -start_number 4 -i $S/master/work/join-a/room/out/join-a/%05d.png -frames:v 312 -vf 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv' \
  -c:v libx264 -preset medium -crf 10 -threads 4 -x264-params colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -an -movflags +faststart $O/v.mp4
echo '{"id": "join-a", "first": 4, "frames": 312}' > $O/clip.json
