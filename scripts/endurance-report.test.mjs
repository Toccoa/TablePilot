import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Synthetic clocks and fixtures only. No live run or published reports are modified.
const reference = JSON.parse(
  execFileSync(process.execPath, [
    fileURLToPath(new URL("./endurance-reference.mjs", import.meta.url)),
  ]),
);
const rows = Array.from({ length: 8640 }, (_, i) => {
  const format = i % 2 === 0 ? "CSV" : "JSON";
  return (
    "cycle=" +
    (i + 1) +
    " elapsed=" +
    (i + 1) * 10 +
    " format=" +
    format +
    " rows=10000000 heap=100 goroutines=6 digest=" +
    reference[format]
  );
});
const base = Date.parse("2026-01-01T00:00:00Z") / 1000;
const samples = Array.from({ length: 8640 }, (_, i) =>
  [base + i * 10, 20000, 100].join(","),
);
const fixture = {
  "test.log": [...rows, "PASS"].join("\n"),
  "rss.csv": ["epoch,rss_kib,cpu_pct", ...samples].join("\n"),
  start: "2026-01-01T00:00:00+0000",
  end: "2026-01-02T00:00:00+0000",
  exit: "0",
};
for (const [name, changes, expect] of [
  ["continuous samples", {}, "已通过"],
  ["power assertion stopped", { "lost-assertion": "yes" }, "采样待复核"],
  ["missing stage metrics", { awake: "123" }, "采样待复核"],
  ["missing exit record", { exit: "" }, "尚未取得完整结果"],
  [
    "sample gap",
    { "rss.csv": ["epoch,rss_kib,cpu_pct", ...samples.slice(7)].join("\n") },
    "采样待复核",
  ],
  [
    "bad digest",
    { "test.log": fixture["test.log"].replace(reference.JSON, "a".repeat(64)) },
    "未通过",
  ],
  [
    "missing cycle",
    { "test.log": fixture["test.log"].replace("cycle=2", "cycle=3") },
    "未通过",
  ],
  [
    "premature termination",
    {
      "test.log": fixture["test.log"].replace(
        "elapsed=86400 ",
        "elapsed=86399 ",
      ),
    },
    "未通过",
  ],
  [
    "stalled loop with active process",
    {
      "test.log": [
        ...rows.slice(0, -15),
        rows.at(-1).replace("cycle=8640", "cycle=8626"),
        "PASS",
      ].join("\n"),
    },
    "采样待复核",
  ],
  [
    "sustained RSS rise",
    {
      "rss.csv": [
        "epoch,rss_kib,cpu_pct",
        ...samples.map((v, i) =>
          i > 4000 ? v.replace(",20000,", ",34000,") : v,
        ),
      ].join("\n"),
    },
    "趋势待复核",
  ],
  ["worker failure", { exit: "1" }, "未通过"],
  ["stopped explicitly", { interrupted: "stop" }, "已中断"],
])
  test(name, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-report-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [f, v] of Object.entries({ ...fixture, ...changes }))
      fs.writeFileSync(path.join(dir, f), v);
    const marker = "TablePilot 0.5.1 · 等待本轮结束后生成报告\n";
    fs.writeFileSync(path.join(dir, "final.md"), marker);
    fs.linkSync(path.join(dir, "final.md"), path.join(dir, "archive.md"));
    const out = execFileSync(
      process.execPath,
      [fileURLToPath(new URL("./endurance-report.mjs", import.meta.url)), dir],
      { encoding: "utf8" },
    );
    assert.equal(out.split(" ")[0], expect);
    assert.equal(
      fs.readFileSync(path.join(dir, "archive.md"), "utf8"),
      changes.exit === ""
        ? marker
        : fs.readFileSync(path.join(dir, "report.md"), "utf8"),
    );
    assert.ok(
      fs
        .readFileSync(path.join(dir, "report.md"), "utf8")
        .includes("**" + expect + "**"),
    );
  });

import { analyze } from "./endurance-analysis.mjs";
test("hourly rebuild is separate from a slow CSV trend", () => {
  const data = [];
  let time = 0;
  for (let i = 1; time < 8000; i++) {
    const format = i % 2 === 1 ? "CSV" : "JSON";
    const slow = time > 2000;
    time += format === "JSON" ? 1 : slow ? 7 : 6;
    data.push([null, i, time, format, 10000000, 7000000, 6]);
  }
  const result = analyze(
    data,
    samples.slice(0, 800).map((s) => s.split(",").map(Number)),
    base,
  );
  assert.equal(result.builds.length, 3);
  assert.equal(result.all.JSON, 1);
  assert.deepEqual(result.warnings, ["CSV 中位耗时升高"]);
});

test("sleep preserves independent time windows and suppresses misleading CPU attribution", () => {
  const frames = Array.from({ length: 720 }, (_, i) => [
    base + i * 10 + (i >= 300 ? 180 : 0),
    i > 665 ? 40000 : 20000,
    99,
  ]);
  const cycles = frames.map((_, i) => [
    null,
    i + 1,
    (i + 1) * 10,
    i % 2 ? "JSON" : "CSV",
    10000000,
    6000000,
    5,
  ]);
  const report = analyze(cycles, frames, base).lines.join("\n");
  assert.match(report, /19\.53 → 39\.06/);
  assert.match(report, /已停止将 CPU 样本匹配/);
  assert.doesNotMatch(report, /10\.000 \| 99\.00%/);
});

test("an early persistent memory increase is not erased by later recovery", () => {
  const frames = Array.from({ length: 900 }, (_, i) => [
    base + i * 10,
    i > 90 && i <= 360 ? 38000 : 20000,
    99,
  ]);
  const cycles = frames.map((_, i) => [
    null,
    i + 1,
    (i + 1) * 10,
    i % 2 ? "JSON" : "CSV",
    10000000,
    6000000,
    5,
  ]);
  const report = analyze(cycles, frames, base);
  assert.deepEqual(report.warnings, ["RSS 低位抬升"]);
  const sparse = frames.filter((_, i) => i <= 190 || i >= 210);
  assert.deepEqual(analyze(cycles, sparse, base).warnings, []);
});

import { traces } from "./endurance-trace.mjs";
test("stage observations must be complete with bounded pool counters", () => {
  const trace =
    "trace=1 wall=1000 format=CSV cacheMS=4500 sortMS=3000 exportUS=600000 cpuUS=540000 reads=0 writes=0 alloc=4096 gc=1 pauseUS=18 waitMS=0 open=1 busy=0 frame=-";
  assert.ok(traces(trace, 1).valid);
  assert.equal(traces(trace, 2).valid, false);
  for (const bad of ["seq", "open", "cpu", "busy"]) {
    const t = {
      seq: "trace=2",
      open: "open=9",
      cpu: "cpuUS=-1",
      busy: "busy=2",
    }[bad];
    assert.equal(
      traces(trace.replace(new RegExp(t.split("=")[0] + "=\\d+"), t), 1).valid,
      false,
    );
  }
});
test("tail metrics preserve old archives and reject incomplete or inconsistent measurements", () => {
  const trace =
    "trace=1 wall=1000 format=CSV cacheMS=10 sortMS=1 exportUS=600000 cpuUS=540000 reads=0 writes=0 alloc=4096 gc=1 pauseUS=18 waitMS=0 open=1 busy=0 frame=-";
  const detail =
    " heartUS=25045 diskRead=16777216 diskWrite=0 runnableUS=555000 pageWaitUS=-1 pCoreUS=-1 readCalls=4569 logicalRead=587946682 readUS=35000 maxReadUS=400";
  const report = traces(trace + detail, 1);
  assert.ok(report.valid);
  assert.match(
    report.lines.join("\n"),
    /25.05 .*16.00 \/ 0.00 .*35.00 \/ 0.40/,
  );
  assert.equal(traces(trace + detail.replace("400", "35001"), 1).valid, false);
  assert.equal(
    traces(trace + detail.replace("diskRead=16777216", "diskRead=-2"), 1).valid,
    false,
  );
  assert.equal(
    traces(trace + detail + "\n" + trace.replace("trace=1", "trace=2"), 2)
      .valid,
    false,
  );
  assert.equal(traces(trace + detail.slice(0, -5), 1).valid, false);
});
