#!/bin/bash
set -euo pipefail
umask 077
cd "$1"
dir="$PWD"
node_bin="$2"
[[ -x "$dir/runner" && -x "$node_bin" && ! -e "$dir/start" ]] || exit 2
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
render(){ "$node_bin" scripts/endurance-view.mjs "$dir" || echo 'Report rendering failed' >&2; }
echo 'epoch,rss_kib,cpu_pct' > rss.csv
date +%FT%T%z > start
TMPDIR="$dir/tmp" TP_ENDURANCE_SECONDS=86400 ./runner -test.run '^TestEndurance$' -test.timeout=36h -test.v >test.log 2>&1 &
pid=$!
caffeinate -is -w "$pid" &
awake=$!
echo "$awake" > awake
echo "$pid" > pid
trap 'kill -TERM "$pid" 2>/dev/null || true' TERM INT HUP
sample=0
while kill -0 "$pid" 2>/dev/null;do
  if ! kill -0 "$awake" 2>/dev/null; then date +%FT%T%z >> lost-assertion;fi
  if ((sample % 30 == 0));then pmset -g assertions | awk -v id="$awake" 'index($0,"pid " id "(caffeinate)") {print}' >> power.log || echo "power sample unavailable" >>worker.err;fi
  ps -p "$pid" -o rss=,pcpu= | awk -v t="$(date +%s)" 'NF==2 {print t "," $1 "," $2}' >>rss.csv || true
  if (( sample % 30 == 0 || sample == 3 || sample == 6 ));then render;fi
  sample=$((sample+1))
  sleep 10 || true
done
rc=0;wait "$pid" || rc=$?
date +%FT%T%z > end
echo "$rc" > exit
render
exit "$rc"
