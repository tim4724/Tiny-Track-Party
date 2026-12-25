# where-a 4K, from the repo root. W=scratch/studio/master/work/where-a
node $W/scripts/lobby-join-b.mjs join-b --n0 19     # Apple TV lobby 3840x2160; n0 = the steps the attract race had run when the first take began
node $W/scripts/chrome.mjs     # browser window 6400x3600
# through the queue: $W/scripts/5-where-a-wa2.sh and 5-where-a-wa3.sh (5120x2880, 256 samples)
python3 $W/scripts/assemble.py && python3 $W/scripts/check.py
# titles: node scratch/studio/master/work/titles/type.mjs && python3 scratch/studio/master/work/titles/titles.py
