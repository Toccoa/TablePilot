import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const review = fileURLToPath(new URL("./desktop-review.mjs", import.meta.url));
function analyze(t, rounds, span) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tablepilot-review-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const base = Date.parse("2026-01-01T00:00:00Z");
  const lines = ["Smoke step pool," + base + ",4,4,0"];
  for (const [i, sec] of rounds.entries()) {
    const ms = base + sec * 1000;
    for (const slot of ["A", "B"])
      lines.push(
        [
          "Smoke step soak",
          ms,
          slot,
          i + 1,
          71,
          22,
          548,
          12345,
          17,
          2,
          0,
          0,
          0,
        ].join(","),
      );
    lines.push(["views", ms, 65536, 2, 101, 102400, 102, 102400].join(","));
  }
  lines.push("Smoke step settled,2,0,0", "Native smoke passed");
  for (const [k, v] of Object.entries({
    "desktop.log": lines.join("\n"),
    start: new Date(base).toISOString(),
    end: new Date(base + span * 1000).toISOString(),
    exit: "0",
  }))
    fs.writeFileSync(path.join(dir, k), v);
  const result = spawnSync(process.execPath, [review, dir]);
  return {
    status: result.status,
    report: fs.readFileSync(path.join(dir, "desktop.md"), "utf8"),
  };
}
test("desktop summary separates process lifetime from missing heartbeats", (t) => {
  const ok = analyze(t, [1, 4, 7, 10, 13, 16], 18);
  assert.equal(ok.status, 0);
  const gaps = analyze(t, [1, 3, 40, 41, 42, 43, 44, 45], 78);
  assert.equal(gaps.status, 1);
  assert.match(gaps.report, /2 \/ 70\.00/);
  assert.match(gaps.report, /末轮至结束 s \| 33\.00/);
  assert.equal(analyze(t, [1, 3, 2, 4], 5).status, 1);
  assert.equal(analyze(t, [1, 3, 5], 4).status, 1);
});
