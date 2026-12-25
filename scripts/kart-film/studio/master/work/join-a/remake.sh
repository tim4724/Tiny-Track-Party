#!/bin/bash
# join-a in 4K, from the repo root. Blender only through master/queue (render.sh, exit 75 = run it again).
set -e; W=scratch/studio/master/work/join-a
node $W/plates/src/lobby.mjs join-a --to 316          # the TV, 3840x2160
node $W/plates/src/phones.mjs join-a                  # the phone, 3376x1560
rm -f scratch/studio/master/queue/done/5-join-a-render.*; cp $W/render.sh scratch/studio/master/queue/5-join-a-render.sh; until [ -e scratch/studio/master/queue/done/5-join-a-render.sh ]; do sleep 5; done
python3 $W/plates/src/viewfinder.py join-a; python3 $W/fill.py
python3 -c "
import json; p='$W/room/wall/join-a.json'; J=json.load(open(p)); J['keys']['mia']=sorted({*J['keys']['mia'],*range(212,222)}); json.dump(J,open(p,'w'))"
python3 $W/comp.py join-a --frames $(seq -s, 4 315 | sed 's/,$//'); bash $W/encode.sh; python3 $W/check.py; python3 $W/check-png.py
