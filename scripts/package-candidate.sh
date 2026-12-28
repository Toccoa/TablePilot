#!/bin/bash
# Build local test packages without changing an installed app or uploading files.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s):$(uname -m)" == Darwin:arm64 ]] || { echo 'Apple Silicon macOS is required.' >&2; exit 1; }
version=$(node -p "require('./frontend/package.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
base="TablePilot-$version"
mac="$base-macOS-arm64"
win="$base-Windows-x64"
./scripts/build-macos.sh
./scripts/build-dmg.sh
./scripts/build-windows.sh
node scripts/check-release-fixtures.mjs build/TablePilot.app/Contents/MacOS/TablePilot build/windows/TablePilot.exe
files=("$mac.dmg" "$mac.zip" "$win-Setup.exe" "$win-Validation.zip")
(
 cd build
 shasum -a 256 "${files[@]}" > "$base-SHA256.txt"
 shasum -a 256 -c "$base-SHA256.txt"
)
