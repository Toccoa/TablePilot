#!/bin/bash
# Fixed-count macOS test using isolated SQLite fixtures and native WebViews.
set -euo pipefail
cd "$(dirname "$0")/.."
phase_enabled=0
case ${1:-} in
  ""|--cpu|--resume|--priority) ;;
  --phases) phase_enabled=1; phases=(normal low low normal normal low) ;;
  --phase-low) phase_enabled=1; phases=(low) ;;
  *) echo "Usage: bash scripts/test-workload.sh [--cpu|--resume|--priority|--phases|--phase-low]" >&2; exit 2 ;;
esac
dir="$(mktemp -d "$PWD/build/mixed051.XXXXXX")"
mkdir "$dir/tmp"
trap 'npm --prefix frontend run build >"$dir/restore.log" 2>&1' EXIT
npm --prefix frontend run build -- --mode smoke >"$dir/build.log" 2>&1
go_build=(go build)
if [[ $phase_enabled == 1 && "${TP_WORKLOAD_DETAIL:-}" == 1 ]]; then
  module_dir="$(go list -m -f '{{.Dir}}' github.com/wailsapp/wails/v3)"
  probe_dir="$dir/wails-probe-local"
  cp -R "$module_dir" "$probe_dir"
  node scripts/wails-pull-probe.mjs "$probe_dir" >>"$dir/build.log" 2>&1
  cp go.mod "$dir/probe.mod"
  cp go.sum "$dir/probe.sum"
  go mod edit -modfile "$dir/probe.mod" -replace "github.com/wailsapp/wails/v3=$probe_dir"
  go_build+=(-modfile "$dir/probe.mod")
fi
"${go_build[@]}" -tags 'smoke production' -o "$dir/app" . >>"$dir/build.log" 2>&1
if [[ "${1:-}" == "--cpu" || "${1:-}" == "--priority" || $phase_enabled == 1 ]]; then
  go test -c -tags tailprobe -o "$dir/cpu" ./internal/desktop >>"$dir/build.log" 2>&1
  export TP_MIXED_CPU_TEST="$dir/cpu"
else
  unset TP_MIXED_CPU_TEST
fi
unset TP_MIXED_PHASES
if [[ "${1:-}" == "--priority" || $phase_enabled == 1 ]]; then
  export TP_MIXED_PRIORITY=1
else
  unset TP_MIXED_PRIORITY
fi
printf '%s\n' "$dir"
if [[ "${1:-}" == "--resume" ]]; then
  TMPDIR="$dir/tmp" TABLEPILOT_SMOKE_STAGE=delivery "$dir/app" >"$dir/native.log" 2>&1
  node --input-type=module - "$dir/native.log" <<'JS'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const log = fs.readFileSync(process.argv[2], 'utf8')
assert.match(log, /^Native smoke passed$/m)
const at = event => Number(log.match(new RegExp(event + ' (\\d+)'))?.[1])
const hidden = at('Background delivery minimized true')
const other = at('primary ok')
const wake = at('Wake delayed reader')
const ready = at('secondary final 150')
assert.ok(hidden < other && other < wake && wake <= ready && wake-hidden >= 35000)
assert.match(log, /restored query ms=\d+/)
assert.match(log, /application restored result ms=\d+/)
assert.ok(at('Application unhidden') - at('Application hidden') >= 4900)
JS
  tail -12 "$dir/native.log"
  exit 0
fi
run_mixed() (
app="$dir/app"
dir="$1"
mkdir -p "$dir/tmp"
TMPDIR="$dir/tmp" TABLEPILOT_SMOKE_STAGE=mixed TP_MIXED_DIR="$dir" \
  "$app" >"$dir/native.log" 2>&1
node --input-type=module - "$dir/native.log" <<'JS'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const log = fs.readFileSync(process.argv[2], 'utf8')
assert.match(log, /^Native smoke passed$/m)
assert.match(log, /Mixed backup verified rows=50000/)
if (!process.env.TP_MIXED_PHASES) assert.match(log, /withTwoQueries=[1-9]\d*/)
for (const side of ['A', 'B']) {
  const rounds = [...log.matchAll(new RegExp(`mixed-query,${side},([1-8]),`, 'g'))]
  const size = process.env.TP_MIXED_PHASES ? 4 : 8
  assert.deepEqual(rounds.map((m) => Number(m[1])), Array.from({ length: size }, (_, i) => i + 1))
}
if (process.env.TP_MIXED_CPU_TEST) assert.match(log, /Mixed system pressure load=cpu/)
if (process.env.TP_MIXED_PHASES) {
  const policy = process.env.TP_MIXED_PHASES === 'low' ? 1 : 0
  assert.match(log, new RegExp(`Priority lowered \\d+ value=${policy}\\b`))
  assert.match(log, new RegExp(`Priority restored under background policy \\d+ value=${policy}\\b`))
  assert.doesNotMatch(log, /Priority cleared/)
  assert.match(log, /Priority cancelled export absent/)
} else if (process.env.TP_MIXED_PRIORITY) {
  assert.match(log, /Priority lowered \d+ value=1/)
  assert.match(log, /Priority restored under background policy \d+ value=1/)
  assert.match(log, /Priority cleared \d+ value=0/)
  assert.match(log, /Priority cancelled export absent/)
  const restored = log.indexOf('Priority restored under background')
  const cleared = log.indexOf('Priority cleared')
  const helpers = [...log.matchAll(/Mixed system pressure load=cpu[^\n]+startedAt=(\d+) endedAt=(\d+)/g)]
  assert.equal(helpers.length, 2)
  const overlapStart = Math.max(...helpers.map((m) => +m[1]))
  const overlapEnd = Math.min(...helpers.map((m) => +m[2]))
  for (const side of ['A', 'B']) {
    for (const round of [1, 2]) {
      const observed = log.indexOf(`mixed-query,${side},${round},`)
      assert.ok(restored < observed && observed < cleared)
    }
    const first = log.match(new RegExp(`mixed-query,${side},1,\\d+,(\\d+),(\\d+)`))
    assert.ok(first && +first[2] >= overlapStart && +first[2] < overlapEnd)
    console.log(`Window ${side}: first low-priority result ${+first[1] < overlapEnd ? 'within' : 'after'} full CPU overlap`)
  }
  assert.match(log, /Priority low first result after restore ms=\d+/)
  assert.match(log, /Priority first result after clear ms=\d+/)
}
JS
read -r digest _ < <(shasum -a 256 "$dir/export.csv")
[[ "$digest" == "479cf346d6d99e6807ed824605bcf45c1fde399128a0908bf8557ba4e129530a" ]]
[[ "$(wc -l <"$dir/export.csv")" -eq 10000001 ]]
printf '%s\n' "$digest" >"$dir/export.sha256"
# The output and input are disposable fixtures. Preserve the measurements.
unlink "$dir/export.csv"
unlink "$dir/rehearsal.sqlite"
unlink "$dir/backup.sqlite"
tail -6 "$dir/native.log"
)

if [[ $phase_enabled == 1 ]]; then
  round=0
  for mode in "${phases[@]}"; do
    round=$((round + 1))
    printf 'Round %s %s\n' "$round" "$mode"
    (export TP_MIXED_PHASES="$mode"; run_mixed "$dir/round-$round-$mode")
  done
  node scripts/workload-phases.mjs "$dir" "${1:-}" >"$dir/phases.json"
else
  run_mixed "$dir"
fi
