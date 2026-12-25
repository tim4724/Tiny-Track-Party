#!/bin/bash
# the room, frames 0 to 159 at 3840x2160; renders what is missing for 12 minutes, 75 = run me again
W=scratch/studio/master/work/together-b
blender -b --factory-startup --python-exit-code 1 -P $W/room/shots.py -- uhd tb:0:160 --skip --minutes 12 || exit 1
[ $(ls $W/room/out/tb/*.png | wc -l) -ge 160 ] || exit 75
