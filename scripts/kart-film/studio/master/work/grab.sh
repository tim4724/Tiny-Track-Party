# grab.sh <clip> <first> <frame>...: full 4K frames of the master as png
M=scratch/studio/master; c=$1; f=$2; shift 2
for n in "$@"; do ffmpeg -v error -y -ss $(python3 -c "print(max(0,($n-$f)/60-.004))") -i $M/clips/$c/v.mp4 -frames:v 1 -update 1 $M/work/look4k/$c-$n.png; done
