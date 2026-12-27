#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(node -p "require('./frontend/package.json').version")"
if ! command -v makensis >/dev/null; then
 for root in "$PWD"/build/installer-tools/makensis/*; do
  if [[ -x "$root/bin/makensis" ]]; then
   export NSISDIR="$root/share/nsis" PATH="$root/bin:$PATH"
   break
  fi
 done
fi
command -v makensis >/dev/null || { echo 'Install NSIS 3 (makensis) first'; exit 1; }
mkdir -p build/windows
npm --prefix frontend run build
node scripts/windows/icon.mjs
resource=tablepilot_windows_amd64.syso
[[ ! -e "$resource" ]] || { echo "$resource already exists"; exit 1; }
trap 'unlink "$resource" 2>/dev/null || true' EXIT
go run github.com/akavel/rsrc@v0.10.2 -arch amd64 -manifest scripts/windows/app.manifest -ico build/windows/TablePilot.ico -o "$resource"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -tags production -ldflags="-s -w -H=windowsgui" -o build/windows/TablePilot.exe .
makensis -INPUTCHARSET UTF8 -DVERSION="$version" scripts/windows/installer.nsi
file build/windows/TablePilot.exe "build/TablePilot-$version-Windows-x64-Setup.exe"
node scripts/windows/validation-kit.mjs
