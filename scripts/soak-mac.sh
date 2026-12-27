#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
go test -c ./internal/desktop -o build/load-test
echo "elapsed_s,rss_kib,cpu_pct,free_pages,compressor_pages" >build/soak045.csv
TP_SOAK_SECONDS="${TP_SOAK_SECONDS:-600}" ./build/load-test -test.timeout=45m -test.v -test.run '^Test(CachedExport|Sustained)$' >build/soak045.log 2>&1 &
pid=$!
while kill -0 "$pid" 2>/dev/null;do
 proc=$(ps -p "$pid" -o rss=,pcpu=|awk '{print $1","$2}')
 mem=$(vm_stat|awk -F: '/Pages free:/{f=$2}/Pages occupied by compressor:/{c=$2}END{printf "%d,%d",f,c}')
 if [[ -n "$proc" ]];then echo "$SECONDS,$proc,$mem" >>build/soak045.csv;fi
 sleep 1
done
wait "$pid" || { tail -8 build/soak045.log;exit 1; }
tail -4 build/soak045.log
