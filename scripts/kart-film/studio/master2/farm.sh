#!/bin/bash
# The one Blender queue for the second 4K master. Runs master2/queue/*.sh one at a time lowest first digit first, then oldest file first, behind the studio's lock, from the repo root.
# Exit 0: done, goes to queue/done. Exit 75: not finished yet, goes to the back of its priority. Anything else: queue/done/<name>.FAILED. Log: queue/log/<name>.log. Stop: touch queue/STOP
S=$(cd "$(dirname "$0")/.." && pwd); Q=$S/master2/queue; cd "$S/../.."
while [ ! -e "$Q/STOP" ]; do
  j=; for p in 0 1 2 3 4 5 6 7 8 9; do j=$(ls -tr "$Q"/$p-*.sh 2>/dev/null | head -1); [ -n "$j" ] && break; done; [ -z "$j" ] && { sleep 3; continue; }
  b=$(basename "$j" .sh); echo "$(date +%T) start $b" | tee -a "$Q/farm.log" >> "$Q/log/$b.log"; echo "$b" > "$Q/RUNNING"
  "$S/lock.sh" blender bash "$j" >> "$Q/log/$b.log" 2>&1; c=$?; rm -f "$Q/RUNNING"; echo "$(date +%T) exit $c $b" | tee -a "$Q/farm.log" >> "$Q/log/$b.log"
  if [ $c = 0 ]; then mv "$j" "$Q/done/$b.sh"
  elif [ $c = 75 ]; then touch "$j"
  else mv "$j" "$Q/done/$b.FAILED"; fi
done
