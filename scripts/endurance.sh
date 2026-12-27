#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
case "${1:-}" in
  ""|--background) ;;
  *) echo 'Usage: bash scripts/endurance.sh [--background]' >&2;exit 2;;
esac
mkdir -p build
if [[ "${1:-}" == "--background" ]];then
  # A GUI agent cannot read Documents. Supply only test artifacts in a
  # per-run, mode 0700 directory and leave all profile data out of scope.
  dir=$(mktemp -d /private/tmp/endurance051.XXXXXX)
  ln -s "$dir" "build/$(basename "$dir")"
else
  dir=$(mktemp -d "$PWD/build/endurance051.XXXXXX")
fi
echo "$dir"
go test -c -o "$dir/runner" ./internal/desktop >"$dir/build.log" 2>&1
shasum -a 256 "$dir/runner" internal/desktop/{endurance_test,tail_metrics_test,diskusage_darwin,exportread,cache,streamcache,order,external,compactcsv,perf,usage_unix,jobs}.go > "$dir/input.sha256"
mkdir "$dir/tmp" "$dir/scripts"
cp scripts/endurance-{worker.sh,view.mjs,report.mjs,analysis.mjs,trace.mjs} "$dir/scripts/"
node_bin="$(command -v node)"
archive="$PWD/build/TablePilot-0.5.1-$(basename "$dir")"
mkdir -m 700 "$archive"
cp "$dir/input.sha256" "$archive/"
cp -R "$dir/scripts" "$archive/"
cp scripts/endurance-{reference,review}.mjs "$archive/scripts/"
"$node_bin" scripts/endurance-reference.mjs >"$archive/reference051.json"
for file in test.log rss.csv final.md power.log;do
  touch "$dir/$file";ln "$dir/$file" "$archive/$file"
done
echo 'TablePilot 0.5.1 · 等待本轮结束后生成报告' >"$dir/final.md"
echo "$archive"
if [[ "${1:-}" == "--background" ]];then
  label="local.tablepilot.$(basename "$dir")"
  echo "$label" > "$dir/label"
  plist="$dir/once.plist"
  domain="gui/$(id -u)"
  plutil -create xml1 "$plist"
  plutil -insert Label -string "$label" "$plist"
  plutil -insert ProgramArguments -array "$plist"
  plutil -insert ProgramArguments.0 -string /bin/bash "$plist"
  plutil -insert ProgramArguments.1 -string "$dir/scripts/endurance-worker.sh" "$plist"
  plutil -insert ProgramArguments.2 -string "$dir" "$plist"
  plutil -insert ProgramArguments.3 -string "$node_bin" "$plist"
  plutil -insert RunAtLoad -bool true "$plist"
  plutil -insert KeepAlive -bool false "$plist"
  plutil -insert StandardOutPath -string "$dir/worker.log" "$plist"
  plutil -insert StandardErrorPath -string "$dir/worker.err" "$plist"
  plutil -lint "$plist"
  launchctl bootstrap "$domain" "$plist"
  for i in {1..20};do
    if [[ -s "$dir/pid" && -s "$dir/test.log" ]] && kill -0 "$(cat "$dir/pid")" 2>/dev/null; then
      echo "Running $label"
      exit 0
    fi
    sleep 1
  done
  echo "Worker did not confirm startup. Check $dir/worker.err" >&2
  launchctl bootout "$domain/$label" || true
  exit 1
fi
exec /bin/bash "$dir/scripts/endurance-worker.sh" "$dir" "$node_bin"
