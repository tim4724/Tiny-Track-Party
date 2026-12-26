#!/bin/bash
# The three game shots and the two TV pictures in 4K, one headless browser after the other. From the repo root.
M=scratch/studio/master2/work; L="scratch/studio/lock.sh captureA"; set -x
$L node $M/steer-g/plates/src/race.mjs steer-g --scale 2 --from 30 --to 361 --minutes 60
$L node $M/together-d/plates/src/tv.mjs td --scale 2 --out tv-4k --to 326 --lanes 1
$L node scratch/studio/crew-race/film.mjs scratch/studio/crew-race/shots.mjs --scale 2 --only xh --out $M/trouble-f/frames
$L node scratch/studio/crew-more/film.mjs scratch/studio/crew-jwe/shots.mjs --scale 2 --only ee --out $M/end-e/frames
$L node scratch/studio/crew-ends/film.mjs scratch/studio/astra/ends/start-ab.mjs --scale 2 --only start-a --out $M/start-a/frames
echo ALL-FILMED
