#!/bin/bash
# the room, frames 91 to 324 at 3840x2160; renders what is missing for 12 minutes, 75 = run me again
W=scratch/studio/master2/work/together-d
blender -b --factory-startup --python-exit-code 1 -P $W/room/shots.py -- uhd td:91:325 --skip --minutes 12 || exit 1
[ $(ls $W/room/out/td/*.png | wc -l) -ge 234 ] || exit 75
