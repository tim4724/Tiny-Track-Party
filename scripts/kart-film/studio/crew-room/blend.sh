#!/bin/bash
# blend.sh <shots.py args>: one Blender turn, behind the studio's lock
cd "$(dirname "$0")/../../.."; scratch/studio/lock.sh blender blender -b --factory-startup --python-exit-code 1 -P scratch/studio/crew-room/room/shots.py -- "$@" 2>&1 | grep -E "\[moves\]|\[shot\]|\[room\]|Error|error|Traceback|line " | awk '/\[room\] [a-z]/{c++; l=$0; next} {print} END{print c" frames, last: "l}'
