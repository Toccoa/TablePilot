#!/bin/bash
# Optional login-session agent. No credentials or connection settings in launchd.
set -euo pipefail
umask 077
label=local.tablepilot.backup
domain="gui/$(id -u)"
folder="$HOME/Library/LaunchAgents"
plist="$folder/$label.plist"
case "${1:-}" in
  status) launchctl print "$domain/$label";;
  install)
    binary="${2:-/Applications/TablePilot.app/Contents/MacOS/TablePilot}"
    [[ "$binary" = /*/TablePilot.app/Contents/MacOS/TablePilot && -x "$binary" && ! -e "$plist" ]] || { echo 'Check installed app location and existing agent';exit 1; }
    mkdir -p "$folder"
    tmp=$(mktemp "$folder/.tablepilot.XXXXXX")
    trap 'unlink "$tmp"' EXIT
    plutil -create xml1 "$tmp"
    plutil -insert Label -string "$label" "$tmp"
    plutil -insert ProgramArguments -array "$tmp"
    plutil -insert ProgramArguments.0 -string "$binary" "$tmp"
    plutil -insert ProgramArguments.1 -string "--backup-tick" "$tmp"
    plutil -insert StartInterval -integer 60 "$tmp"
    plutil -lint "$tmp"
    ln "$tmp" "$plist"
    launchctl bootstrap "$domain" "$plist";;
  remove)
    [[ -f "$plist" && ! -L "$plist" && "$(plutil -extract Label raw "$plist")" = "$label" && "$(plutil -extract ProgramArguments.1 raw "$plist")" = "--backup-tick" ]] || exit 1
    if launchctl print "$domain/$label" >/dev/null 2>&1; then launchctl bootout "$domain/$label";fi
    unlink "$plist";;
  *) echo 'Usage: backup-agent.sh install [absolute app executable] | status | remove';exit 2;;
esac
