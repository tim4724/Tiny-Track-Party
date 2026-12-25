#!/bin/bash
# lock.sh <name> <command...>: runs the command alone; others with the same name wait their turn.
d=$(cd "$(dirname "$0")" && pwd)/.locks; mkdir -p "$d"; n=$d/$1; shift
until mkdir "$n" 2>/dev/null; do p=$(cat "$n/pid" 2>/dev/null); if [ -n "$p" ] && ! kill -0 "$p" 2>/dev/null; then rm -rf "$n"; else sleep 3; fi; done
echo $$ > "$n/pid"; trap 'rm -rf "$n"' EXIT; "$@"
