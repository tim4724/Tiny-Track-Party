#!/bin/bash
# From the rendered rooms to the finished film. From the repo root; stops at the first thing that is wrong.
set -e -o pipefail
M=scratch/studio/master2; D=$M/queue/done
wait_for() { until [ -e $D/$1.sh ]; do [ -e $D/$1.FAILED ] && { echo "$1 FAILED"; exit 1; }; kill -0 $(cat $M/farm.pid) || { echo "farm gone"; exit 1; }; sleep 15; done; }
wait_for 5-steer-g-room; echo "$(date +%T) steer-g rendered"
rm -rf $M/work/steer-g/out; python3 $M/work/steer-g/comp.py steer-g --range 32:359 --lanes 2; bash $M/work/steer-g/deliver.sh; python3 $M/work/steer-g/check.py; echo "$(date +%T) steer-g done"
wait_for 5-together-d-room; echo "$(date +%T) together-d rendered"
(cd $M/work/together-d && python3 assemble.py && python3 check.py); echo "$(date +%T) together-d done"
node $M/master.mjs 2>&1 | grep -v '^frame='; echo "$(date +%T) film cut"
(cd $M/work/film && python3 check.py && python3 check.py tiny-track-party-trailer-1080p.mp4 | head -3 && python3 sound.py && python3 poster.py)
ffmpeg -v error -y -i $M/tiny-track-party-trailer-1080p.mp4 -c:v libx264 -preset slow -crf 21 -threads 4 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart $M/tiny-track-party-trailer-1080p-small.mp4
python3 $M/work/film/sheet.py $M/tiny-track-party-trailer-4k.mp4 $M/sheets/film.jpg 7 340 0:2535:52
ls -la $M/*.mp4 $M/*.wav $M/*.jpg; echo "$(date +%T) FINISHED"
