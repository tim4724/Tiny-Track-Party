# the wall still (6400x3600) and the 57 hand keys (3840x2160); 12 minutes a turn
set -o pipefail
W=scratch/studio/master/work/steer-f; B="blender -b --factory-startup --python-exit-code 1 -P $W/room/shots.py --"
left() { [ -e $W/room/wall/steer-f-0.png ] || echo wall; for k in $(seq 55 5 335); do p=$(printf %s/room/hands/steer-f/mia-%05d $W $k); [ -e $p.png -a -e $p-glass.png ] || echo $k; done; }
$B wall wall4k steer-f --minutes 11 + hands uhd steer-f --minutes 11 | grep -E '^\[|Error|error' || exit 1
[ -z "$(left)" ] && exit 0; exit 75
