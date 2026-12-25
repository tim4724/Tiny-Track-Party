#!/bin/bash
# farm.sh <turn>...: each argument is one or more shots ("fa fb:0:90"), rendered in Blender turns of about five minutes until all their key frames exist
cd "$(dirname "$0")"
for x in "$@"; do for t in $(seq 40); do
  o=$(./blend.sh hd $x --skip --minutes 4.8 | grep -E "Error|TOO FAST|frames,|line "); echo "$(date +%H:%M) $x: $o"; [[ "$o" == " frames"* || "$o" == *Error* ]] && break
done; done
