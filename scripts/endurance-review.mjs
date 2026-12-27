// Offline verification. Consumes a finished archive without rewriting observations.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = process.argv[2];
assert.ok(dir, "请传入已完成的压测归档目录");
const read = (file) => fs.readFileSync(path.join(dir, file), "utf8").trim();
const reference = JSON.parse(
  execFileSync(process.execPath, [
    fileURLToPath(new URL("./endurance-reference.mjs", import.meta.url)),
  ]),
);
assert.deepEqual(JSON.parse(read("reference051.json")), reference);
const lines = read("test.log")
  .split("\n")
  .filter((l) => !l.startsWith("trace="));
assert.equal(lines.shift(), "=== RUN   TestEndurance");
assert.equal(lines.pop(), "PASS");
assert.match(lines.pop(), /^--- PASS: TestEndurance /);
assert.equal(read("exit"), "0");
const start = Date.parse(read("start")) / 1000;
const end = Date.parse(read("end")) / 1000;
assert.ok(end - start >= 86400);
let elapsed = 0,
  since = -Infinity,
  builds = 0;
const rows = lines.map((line, i) => {
  const x = Object.fromEntries(line.split(" ").map((p) => p.split("=")));
  assert.equal(+x.cycle, i + 1);
  assert.equal(+x.rows, reference.rows);
  assert.equal(x.format, i % 2 ? "JSON" : "CSV");
  assert.equal(x.digest, reference[x.format]);
  assert.ok(+x.elapsed > elapsed && +x.heap > 0 && +x.goroutines > 0);
  const rebuild = elapsed - since >= 3600;
  if (rebuild) {
    builds++;
    since = elapsed;
  }
  const dt = x.elapsed - elapsed;
  elapsed = +x.elapsed;
  return {
    n: i + 1,
    t: elapsed,
    dt,
    f: x.format,
    h: +x.heap / 1048576,
    rebuild,
  };
});
assert.ok(elapsed >= 86400);
const samples = read("rss.csv")
  .split("\n")
  .slice(1)
  .map((l) => l.split(",").map(Number))
  .filter((v) => v[1] > 100);
assert.ok(samples.length);
const times = [start, ...samples.map((s) => s[0]), end];
const gaps = times
  .slice(1)
  .map((t, i) => t - times[i])
  .filter((dt) => dt < 0 || dt > 60);
function stats(a) {
  assert.ok(a.length);
  a.sort((a, b) => a - b);
  const q = (p) => a[Math.ceil(p * a.length) - 1];
  return {
    count: a.length,
    p10: q(0.1),
    median: (a[a.length >> 1] + a[(a.length - 1) >> 1]) / 2,
    p95: q(0.95),
    p99: q(0.99),
    max: q(1),
  };
}
const compare = (list, time, value, lo, hi) => ({
  all: stats(list.map(value)),
  first6h: stats(list.filter((x) => time(x) <= lo + 21600).map(value)),
  last6h: stats(list.filter((x) => time(x) > hi - 21600).map(value)),
});
const peak = rows.reduce((a, b) => (a.h >= b.h ? a : b));
const result = {
  wallSeconds: end - start,
  elapsed,
  cycles: rows.length,
  builds,
  gaps,
  peakHeapCycle: peak.n,
  heapNextFour: rows.slice(peak.n, peak.n + 4).map((x) => x.h),
  rssMiB: compare(
    samples,
    (x) => x[0],
    (x) => x[1] / 1024,
    start,
    end,
  ),
  heapMiB: compare(
    rows,
    (x) => x.t,
    (x) => x.h,
    0,
    elapsed,
  ),
};
for (const f of ["CSV", "JSON"])
  result[f] = compare(
    rows.filter((x) => x.f === f && !x.rebuild),
    (x) => x.t,
    (x) => x.dt,
    0,
    elapsed,
  );
console.log(
  JSON.stringify(
    result,
    (_, v) => (typeof v === "number" ? +v.toFixed(4) : v),
    2,
  ),
);
