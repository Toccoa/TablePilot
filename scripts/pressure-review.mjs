// Compare fixed samples only. Reads log files, never starts the test helpers.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const base = process.argv[2] ?? "build";
const parse = (line) =>
  Object.fromEntries(
    line.split(" ").map((t) => {
      const [key, value] = t.split("=");
      return [key, /^-?\d+$/.test(value) ? Number(value) : value];
    }),
  );
function read(name, focus) {
  const input = fs.readFileSync(
    path.join(base, "pressure051-" + name + ".log"),
    "utf8",
  );
  assert.match(input, /^--- PASS: TestTailPressure /m);
  const groups = {};
  let uncached = false,
    last;
  for (const line of input.split("\n")) {
    if (line === "uncached-start") uncached = true;
    if (line.startsWith("load=")) {
      const x = parse(line);
      assert.equal(x.load, last.pressure);
      if (x.load !== "disk") assert.ok(x.blocks > 0 && x.cores > 0);
      if (x.load !== "cpu")
        assert.ok(x.reads > 0 && x.readers > 0 && x.diskRead > 0);
      assert.ok(!last.load);
      last.load = x;
    }
    if (!line.startsWith("pressure=")) continue;
    const x = parse(line);
    assert.equal(x.logicalRead, 587946682);
    assert.ok(x.wallUS > 0 && x.cpuUS > 0 && x.heartUS > 0);
    if (uncached) assert.ok(x.diskRead > 0, "missing uncached IO");
    const key = [
      uncached ? "direct" : "hot",
      x.bg === "true" ? "bg" : "normal",
      x.pressure,
    ].join("-");
    (groups[key] ??= []).push(x);
    last = x;
  }
  assert.equal(Object.keys(groups).length, focus ? 6 : 8);
  for (const [key, values] of Object.entries(groups)) {
    const count = focus && key !== "hot-normal-none" ? 1 : 2;
    assert.equal(values.length, count, key);
    assert.equal(new Set(values.map((x) => x.rep)).size, count);
    for (const x of values) if (x.pressure !== "none") assert.ok(x.load, key);
  }
  return groups;
}
function compare(before, after) {
  const result = {};
  for (const key of Object.keys(before).sort()) {
    const summarize = (rows) => {
      const mean = (k) => rows.reduce((sum, r) => sum + r[k], 0) / rows.length;
      const wallMS = mean("wallUS") / 1000,
        cpuMS = mean("cpuUS") / 1000;
      return {
        samples: rows.length,
        wallMS,
        cpuMS,
        cpuPercent: (cpuMS / wallMS) * 100,
        readMS: mean("readUS") / 1000,
        physicalBytes: mean("diskRead"),
        maxHeartbeatMS: Math.max(...rows.map((r) => r.heartUS)) / 1000,
        maxProgressGapMS: Math.max(...rows.map((r) => r.progressUS)) / 1000,
        performanceCoreMS: mean("pCoreUS") / 1000,
        cpuLoadMS:
          rows.reduce((s, r) => s + (r.load?.cpuUS ?? 0), 0) /
          1000 /
          rows.length,
      };
    };
    const a = summarize(before[key]),
      b = summarize(after[key]);
    result[key] = {
      before: a,
      after: b,
      wallReductionPercent: 100 * (1 - b.wallMS / a.wallMS),
    };
  }
  return result;
}
function fixed() {
  const log = fs.readFileSync(path.join(base, "pressure051-fixed.log"), "utf8");
  assert.match(log, /^--- PASS: TestTailPressure /m);
  const entries = log
    .split("\n")
    .filter((l) => /^(pressure|load)=/.test(l))
    .map(parse);
  assert.equal(entries.length, 16);
  const old = [],
    current = [];
  for (let i = 0; i < 8; i++) {
    const row = entries[2 * i],
      load = entries[2 * i + 1];
    assert.equal(row.rep, i + 1);
    assert.equal(row.pressure, "both");
    assert.equal(row.bg, "true");
    assert.equal(row.logicalRead, 587946682);
    assert.equal(load.load, "both");
    assert.equal(load.blocks, 2250000);
    assert.equal(load.reads, 8192);
    assert.equal(load.diskRead, 1073741824);
    row.load = load;
    if ([1, 4, 6, 7].includes(row.rep)) old.push(row);
    else current.push(row);
  }
  return compare({ mixed: old }, { mixed: current }).mixed;
}
const result = {
  fixed: fixed(),
  matrix: compare(read("first", false), read("second", false)),
  focus: compare(read("focus", true), read("focus-after", true)),
};
console.log(
  JSON.stringify(
    result,
    (_, v) => (typeof v === "number" ? +v.toFixed(3) : v),
    2,
  ),
);
