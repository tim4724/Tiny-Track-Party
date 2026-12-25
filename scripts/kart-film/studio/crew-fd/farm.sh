#!/bin/bash
# farm.sh: press and fd until their key frames exist, in turns of six minutes
cd "$(dirname "$0")"
for t in 1 2 3 4 5 6; do o=$(./blend.sh hd press:2:36 fd --skip --minutes 6); echo "$(date +%H:%M) $o"; [ $(ls room/out/press/*.png room/out/fd/*.png | wc -l) -ge 101 ] && break; done
