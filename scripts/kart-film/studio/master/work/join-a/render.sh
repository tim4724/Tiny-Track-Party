W=scratch/studio/master/work/join-a
blender -b --factory-startup --python-exit-code 1 -P $W/room/shots.py -- wall uhd finder --minutes 11 + wall uhd join-a --minutes 11 + hands uhd join-a --minutes 11 + hands uhd join-a --crop --minutes 11 || exit 1
[ $(ls $W/room/hands/join-a/mia-*-glass.png | wc -l) -ge 75 -a $(ls $W/room/crop/join-a/mia-*-glass.png | wc -l) -ge 39 ] && exit 0 || exit 75
