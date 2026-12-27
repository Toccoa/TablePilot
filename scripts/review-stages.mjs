// Aggregate the isolated export phases independently of the overall cycle timer.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const dir = process.argv[2];
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8").trim();
const traces = { CSV: [], JSON: [] };
const frames = new Map();
let n = 0,
  previous = 0;
for (const line of read("test.log").split("\n")) {
  if (!line.startsWith("trace=")) continue;
  const r = Object.fromEntries(line.split(" ").map((x) => x.split("=")));
  assert.equal(+r.trace, ++n);
  assert.equal(r.format, n % 2 ? "CSV" : "JSON");
  assert.ok(+r.wall > previous);
  previous = +r.wall;
  const ms = r.exportUS / 1000,
    cpu = r.cpuUS / 1000;
  assert.ok(
    ms > 0 &&
      cpu >= 0 &&
      +r.gc >= 0 &&
      +r.pauseUS >= 0 &&
      +r.busy <= +r.open &&
      +r.open <= 8,
  );
  const slow = ms >= (r.format === "CSV" ? 3000 : 1000);
  if (slow) {
    const f = r.frame.split(">")[0];
    frames.set(f, (frames.get(f) || 0) + 1);
  }
  traces[r.format].push({
    n,
    time: +r.wall,
    ms,
    cpu,
    ratio: cpu / ms,
    wait: +r.waitMS,
    pause: r.pauseUS / 1000,
    gc: +r.gc,
    alloc: r.alloc / 1048576,
    slow,
  });
}
function stats(rows, k) {
  if (!rows.length) return null;
  const t = rows.map((r) => r[k]).sort((a, b) => a - b);
  return {
    median: (t[t.length >> 1] + t[(t.length - 1) >> 1]) / 2,
    p95: t[Math.ceil(t.length * 0.95) - 1],
    max: t.at(-1),
  };
}
function summarize(rows) {
  const slow = rows.filter((r) => r.slow);
  const metrics = Object.fromEntries(
    ["ms", "cpu", "ratio", "pause", "gc", "wait", "alloc"].map((k) => [
      k,
      stats(rows, k),
    ]),
  );
  return {
    ...metrics,
    n: rows.length,
    slow: slow.length,
    lowCpu: slow.filter((r) => r.ratio < 0.7).length,
    slowRatio: stats(slow, "ratio"),
    slowGC: stats(slow, "pause"),
    worst: rows.reduce((a, b) => (a.ms > b.ms ? a : b)),
  };
}
const out = {
  frames: Object.fromEntries(frames),
  CSV: summarize(traces.CSV),
  JSON: summarize(traces.JSON),
};
console.log(
  JSON.stringify(out, (_, v) => (typeof v === "number" ? +v.toFixed(5) : v), 2),
);
