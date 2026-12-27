#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
app="$PWD/build/TablePilot.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
npm --prefix frontend run build
cp scripts/macos/Info.plist "$app/Contents/"
cp scripts/macos/backup-agent.sh "$app/Contents/Resources/"
cp scripts/macos/TablePilot.icns "$app/Contents/Resources/"
cp LICENSE THIRD-PARTY-NOTICES.txt "$app/Contents/Resources/"
export MACOSX_DEPLOYMENT_TARGET=13.0
go build -tags production -trimpath -ldflags="-s -w -extldflags=-mmacosx-version-min=13.0" -o "$app/Contents/MacOS/TablePilot" .
codesign --force --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$app"
# AppleDouble files inside the bundle break strict verification with unzip.
version="$(node -p "require('./frontend/package.json').version")"
out="TablePilot-$version-macOS-$(uname -m).zip"
(
  cd build
  tmp="$(mktemp -d mac-kit.XXXXXX)"
  trap 'rm -rf -- "$tmp"' EXIT
  zip -Xqr "$tmp/$out" TablePilot.app -x '*/._*' '*/.DS_Store'
  unzip -q "$tmp/$out" -d "$tmp/check"
  codesign --verify --deep --strict "$tmp/check/TablePilot.app"
  mv "$tmp/$out" "$out"
  printf '%s\n' "$out"
)
