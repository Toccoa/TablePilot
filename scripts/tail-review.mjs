// Offline reanalysis only. No database or workload is started.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { traces } from "./endurance-trace.mjs";
const [dir, pairedFile] = process.argv.slice(2);
const read = (file) => fs.readFileSync(file, "utf8");
const history = read(path.join(dir, "test.log"));
const parse = (log, key) =>
  log
    .split("\n")
    .filter((line) => line.startsWith(key + "="))
    .map((line) =>
      Object.fromEntries(
        line.split(" ").map((kv) => {
          const [k, v] = kv.split("=");
          return [k, /^-?\d+$/.test(v) ? Number(v) : v];
        }),
      ),
    );
const all = parse(history, "trace");
assert.ok(all.length >= 170 && traces(history, all.length).valid);
const rss = read(path.join(dir, "rss.csv"))
  .trim()
  .split("\n")
  .slice(1)
  .map((x) => x.split(",").map(Number));
const q = (arr, p = 0.5) => {
  const a = [...arr].sort((x, y) => x - y);
  if (!a.length) return null;
  return p === 0.5
    ? (a[a.length >> 1] + a[(a.length - 1) >> 1]) / 2
    : a[Math.ceil(p * a.length) - 1];
};
function segment(rows) {
  const samples = rss.filter(
    ([sec]) =>
      sec * 1000 >= rows[0].wall &&
      sec * 1000 <= rows.at(-1).wall + rows.at(-1).exportUS / 1000,
  );
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const slow = rows.filter(
    (r) => r.exportUS >= (r.format === "CSV" ? 3000000 : 1000000),
  );
  return {
    first: rows[0].trace,
    last: rows.at(-1).trace,
    slow: slow.length,
    readFrames: slow.filter((r) => r.frame.includes(".ReadAt")).length,
    wallS: sum("exportUS") / 1e6,
    cpuS: sum("cpuUS") / 1e6,
    wallMinusCpuS: (sum("exportUS") - sum("cpuUS")) / 1e6,
    cpuWall: sum("cpuUS") / sum("exportUS"),
    pauseMS: sum("pauseUS") / 1000,
    poolMS: sum("waitMS"),
    samples: samples.length,
    psCpuMedian: q(samples.map((a) => a[2])),
    psCpuBelow10: samples.filter((a) => a[2] < 10).length,
    ...Object.fromEntries(
      ["CSV", "JSON"].map((f) => {
        const a = rows.filter((r) => r.format === f);
        return [
          f,
          {
            n: a.length,
            wallMedianMS: q(a.map((r) => r.exportUS / 1000)),
            cpuMedianMS: q(a.map((r) => r.cpuUS / 1000)),
            p95MS: q(
              a.map((r) => r.exportUS / 1000),
              0.95,
            ),
          },
        ];
      }),
    ),
  };
}
const result = {
  prior: segment(all.slice(0, -85)),
  previous85: segment(all.slice(-170, -85)),
  last85: segment(all.slice(-85)),
};
if (pairedFile) {
  const log = read(pairedFile);
  assert.match(log, /^--- PASS: TestShortTail/m);
  const samples = parse(log, "sample");
  assert.equal(samples.length, 24);
  for (const [i, r] of samples.entries()) {
    assert.equal(r.sample, i + 1);
    assert.equal(r.single, String([0, 3].includes(Math.floor(i / 2) % 4)));
    assert.equal(r.format, i % 2 ? "JSON" : "CSV");
    assert.equal(r.logicalRead, samples[0].logicalRead);
  }
  for (const f of ["CSV", "JSON"]) {
    const z = {};
    for (const mode of ["true", "false"]) {
      const rows = samples.filter((r) => r.format === f && r.single === mode);
      assert.equal(rows.length, 6);
      z[mode === "true" ? "single" : "window"] = Object.fromEntries(
        [
          "wallUS",
          "cpuUS",
          "readUS",
          "readCalls",
          "logicalRead",
          "diskRead",
          "diskWrite",
          "alloc",
          "heartUS",
        ].map((k) => [k, q(rows.map((r) => r[k]))]),
      );
    }
    for (const key of ["wallUS", "cpuUS", "readCalls", "readUS"])
      z[key + "ReductionPct"] = 100 * (1 - z.window[key] / z.single[key]);
    result[f] = z;
  }
}
console.log(
  JSON.stringify(
    result,
    (_, v) => (typeof v === "number" ? +v.toFixed(5) : v),
    2,
  ),
);
