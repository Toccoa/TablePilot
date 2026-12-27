// Independent oracle for TestEndurance. No SQL, Go cache, sort or export code.
// The input is truncated in ascending order before the descending sort.
import { createHash } from "node:crypto";

const csv = createHash("sha256");
const json = createHash("sha256");
const count = 10_000_000;
const columns = ["n", "amount", "label", "flag", "stamp"];
csv.update("\uFEFF" + columns.join(",") + "\n");
json.update('{"columns":' + JSON.stringify(columns) + ',"rows":[');
const batch = 1024;
for (let top = count; top > 0; top -= batch) {
  const lines = [];
  const rows = [];
  for (let n = top; n > Math.max(top - batch, 0); --n) {
    const flag = n % 3 === 0 ? null : n % 2;
    const label = "产品-" + (n % 100);
    const amount = n / 2;
    const date = "2026-12-24";
    rows.push([n, amount, label, flag, date]);
    // These five fields never require CSV quoting for the fixed fixture.
    lines.push([n, amount, label, flag ?? "NULL", date].join(","));
  }
  csv.update(lines.join("\n") + "\n");
  if (top !== count) json.update(",");
  json.update(JSON.stringify(rows).slice(1, -1));
}
json.update("]}");
console.log(
  JSON.stringify(
    { rows: count, CSV: csv.digest("hex"), JSON: json.digest("hex") },
    null,
    2,
  ),
);
