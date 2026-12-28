#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
trap 'npm --prefix frontend run build >build/restore.log 2>&1' EXIT
mkdir -p build
npm --prefix frontend run build -- --mode smoke > build/smoke-build.log 2>&1 || { tail -15 build/smoke-build.log; exit 1; }
go build -tags 'smoke production' -o build/native-smoke .
run_stage() {
  echo "Native smoke: $1"
  TABLEPILOT_SMOKE_STAGE="$1" ./build/native-smoke
}
run_stage blank
run_stage welcome
run_stage save
run_stage recover
run_stage wingSave
run_stage wingRestore
run_stage aurora
run_stage harbor
run_stage prism
run_stage spark
run_stage orbit
run_stage storage
run_stage atelier
run_stage panes
run_stage objects
run_stage explorer
run_stage snippets
run_stage chunk
run_stage sync
run_stage scripts
run_stage relations
run_stage studio
run_stage console
run_stage grid
run_stage edit
if [[ "${TABLEPILOT_ISOLATED_WRITE_TEST:-}" == 1 ]]; then
  run_stage MySQL
  run_stage PostgreSQL
fi
