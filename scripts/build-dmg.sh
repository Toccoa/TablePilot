#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(node -p "require('./frontend/package.json').version")"
base="TablePilot-$version-macOS-$(uname -m)"
archive="build/$base.zip"
[[ -f "$archive" ]] || { echo "Run ./scripts/build-macos.sh first" >&2; exit 1; }
work="$(mktemp -d "$PWD/build/dmg.XXXXXX")"
mount="$work/verify"
cleanup() {
  if [[ -n "${attached:-}" ]]; then
    hdiutil detach "$mount" >/dev/null || return 1
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$work/root" "$mount"
unzip -q "$archive" -d "$work/root"
app="$work/root/TablePilot.app"
[[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == "$version" ]]
codesign --verify --deep --strict "$app"
ln -s /Applications "$work/root/Applications"
disk="$work/$base.dmg"
hdiutil create -quiet -format UDZO -fs HFS+ -volname "TablePilot $version" -srcfolder "$work/root" "$disk"
hdiutil verify -quiet "$disk"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$disk" >/dev/null
attached=1
codesign --verify --deep --strict "$mount/TablePilot.app"
cmp "$mount/TablePilot.app/Contents/MacOS/TablePilot" "$app/Contents/MacOS/TablePilot"
[[ "$(readlink "$mount/Applications")" == /Applications ]]
hdiutil detach "$mount" >/dev/null
attached=
mv "$disk" "build/$base.dmg"
echo "Verified build/$base.dmg"
