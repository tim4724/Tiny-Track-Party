#!/bin/bash
set -o pipefail
blender -b --factory-startup --python-exit-code 1 -P scratch/studio/master/work/where-a/crew/room/shots.py -- k5 --out scratch/studio/master/work/where-a/room wa2 2>&1 | grep -E "\[room\]|\[shot\]|rror|line |Mem|Saved"
