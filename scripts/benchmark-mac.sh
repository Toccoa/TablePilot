#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
trap 'npm --prefix frontend run build >build/restore.log 2>&1' EXIT
npm --prefix frontend run build -- --mode smoke >build/gui-build045.log 2>&1
go build -tags 'smoke production' -o build/native-benchmark .
out=build/machine045.csv
echo 'epoch_ms,app_rss_kib,app_cpu_pct,all_webkit_rss_kib,free_pages,active_pages,inactive_pages,wired_pages,compressed_pages,file_pages' > "$out"
vm_stat|head -1
sysctl -n hw.memsize
sample(){
 local proc vm stamp
 stamp="$(node -p 'Date.now()')"
 proc="$(ps -axo pid=,rss=,pcpu=,comm= |awk -v app="$1" '$1==app {mem=$2;cpu=$3} /com.apple.WebKit\./ {web+=$2} END{printf "%d,%.1f,%d",mem,cpu,web}')"
 vm="$(vm_stat|awk -F: '/Pages free:/{a=$2}/Pages active:/{b=$2}/Pages inactive:/{c=$2}/Pages wired down:/{d=$2}/Pages occupied by compressor:/{e=$2}/File-backed pages:/{f=$2} END{printf "%d,%d,%d,%d,%d,%d",a,b,c,d,e,f}')"
 echo "$stamp,$proc,$vm" >> "$out"
}
sample 0
export TP_MACHINE_OUT="$(mktemp -d "$PWD/build/machine.XXXXXX")"
trap 'if [[ -f "$TP_MACHINE_OUT/export.csv" ]]; then unlink "$TP_MACHINE_OUT/export.csv";fi; rmdir "$TP_MACHINE_OUT";npm --prefix frontend run build >build/restore.log 2>&1' EXIT
TABLEPILOT_SMOKE_STAGE=machine ./build/native-benchmark >build/machine045.log 2>&1 &
app=$!
while kill -0 "$app" 2>/dev/null;do sample "$app"; sleep .35;done
wait "$app" || { tail -15 build/machine045.log;exit 1; }
[[ $(wc -l < "$TP_MACHINE_OUT/export.csv") -eq 10000001 ]]
grep 'metric\|passed' build/machine045.log
