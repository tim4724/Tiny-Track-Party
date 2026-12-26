#!/bin/bash
# the three wall stills (4320x2430) and the hand keys (3840x2160); 12 minutes a turn
set -o pipefail
W=scratch/studio/master2/work/steer-g; B="blender -b --factory-startup --python-exit-code 1 -P $W/room/shots.py --"
$B wall wall4k steer-g --minutes 11 + hands uhd steer-g --minutes 11 2>&1 | grep -E '^\[|Error|error' || exit 1
want=$(python3 -c "import json;print(len(json.load(open('$W/room/wall/steer-g.json'))['keys']['mia']))")
[ $(ls $W/room/hands/steer-g/mia-*-glass.png | wc -l) -ge $want ] && exit 0; exit 75
