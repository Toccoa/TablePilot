#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
duration="${TP_DESKTOP_SECONDS:-14400}"
[[ "$duration" =~ ^[0-9]+$ ]] && ((duration>=20 && duration<=86400)) || exit 2
d=$(mktemp -d /private/tmp/desktop051.XXXXXX)
ln -s "$d" "build/$(basename "$d")"
echo "$d"
mkdir "$d/tmp"
trap 'npm --prefix frontend run build > "$d/production.log" 2>&1' EXIT
npm --prefix frontend run build -- --mode smoke > "$d/frontend.log" 2>&1
go build -tags 'smoke production' -o "$d/desktop" . > "$d/build.log" 2>&1
cat > "$d/run.sh" <<'WORK'
#!/bin/bash
set -eu
umask 077
cd "$1"
export TMPDIR="$1/tmp" TP_DESKTOP_SECONDS="$2" TABLEPILOT_SMOKE_STAGE=longevity
date +%FT%T%z > start
./desktop > desktop.log 2>&1 &
pid=$!
echo "$pid" > pid
caffeinate -is -w "$pid" &
trap 'kill -TERM "$pid" 2>/dev/null || true' TERM INT HUP
rc=0; wait "$pid" || rc=$?
date +%FT%T%z > end
echo "$rc" > exit
exit "$rc"
WORK
label=local.tablepilot.$(basename "$d")
echo "$label" > "$d/label"
p="$d/once.plist"
plutil -create xml1 "$p"
plutil -insert Label -string "$label" "$p"
plutil -insert ProgramArguments -array "$p"
plutil -insert ProgramArguments.0 -string /bin/bash "$p"
plutil -insert ProgramArguments.1 -string "$d/run.sh" "$p"
plutil -insert ProgramArguments.2 -string "$d" "$p"
plutil -insert ProgramArguments.3 -string "$duration" "$p"
plutil -insert RunAtLoad -bool true "$p"
plutil -insert KeepAlive -bool false "$p"
plutil -insert StandardErrorPath -string "$d/worker.err" "$p"
launchctl bootstrap "gui/$(id -u)" "$p"
for i in {1..40};do
 if [[ -f "$d/exit" ]];then tail -8 "$d/desktop.log";exit "$(cat "$d/exit")";fi
 if [[ -s "$d/desktop.log" ]] && grep -q '^Smoke step soak,.*,B,' "$d/desktop.log" && grep -q '^Smoke step pool,' "$d/desktop.log"; then tail -5 "$d/desktop.log"; exit 0;fi
 sleep 1
done
tail -5 "$d/desktop.log";exit 1
