#!/bin/bash
# contact sheet of a plate folder: sheet.sh <tv/h1> <every> <cols> <out.jpg>
cd "$(dirname "$0")/.."; e=$(ls $1 | head -1 | sed 's/.*\.//'); ffmpeg -v error -y -pattern_type glob -i "$1/*.$e" -vf "select='not(mod(n,$2))',scale=${5:-480}:-1,tile=$3" -frames:v 1 -update 1 "$4"
