import fs from "node:fs";
import path from "node:path";
const dir = process.argv[2];
const read = (name) =>
  fs.existsSync(path.join(dir, name))
    ? fs.readFileSync(path.join(dir, name), "utf8").trim()
    : "";
const log = read("desktop.log"),
  lines = log.split("\n").map((l) => l.replace(/^Smoke step /, "").split(","));
const data = lines
  .filter((l) => l[0] === "soak" && l.length === 13)
  .map((l) => ({
    slot: l[2],
    t: +l[1],
    seq: +l[3],
    ms: +l[4],
    rows: +l[5],
    nodes: +l[6],
    heap: +l[7] / 1048576,
    g: +l[8],
    open: +l[9],
    busy: +l[10],
    wait: +l[11],
    running: +l[12],
  }));
const pools = lines.filter((l) => l[0] === "pool").map((l) => +l[3]);
const views = lines.filter((l) => l[0] === "views").map((l) => l.map(Number));
const pair = views.filter(
  (l) => l[3] === 2 && l[4] > 0 && l[4] !== l[6] && l[5] > 0 && l[7] > 0,
);
const pids = new Set(pair.flatMap((l) => [l[4], l[6]]));
const a = data.filter((r) => r.slot === "A"),
  b = data.filter((r) => r.slot === "B");
function q(seq, k = 0.5) {
  if (!seq.length) return NaN;
  const t = [...seq].sort((a, b) => a - b);
  return k === 0.5
    ? (t[t.length >> 1] + t[(t.length - 1) >> 1]) / 2
    : t[Math.max(0, Math.ceil(k * t.length) - 1)];
}
const max = (t) => q(t, 1);
const summary = (t) =>
  [q(t), q(t, 0.95), max(t)]
    .map((n) => (Number.isFinite(n) ? n.toFixed(2) : "—"))
    .join(" / ");
const start = Date.parse(read("start")),
  end = read("end") ? Date.parse(read("end")) : data.at(-1)?.t;
const span = (end - start) / 1000;
const longest = (seq) =>
  max(
    seq.map((r, i) => (i ? (r.t - seq[i - 1].t) / 1000 : (r.t - start) / 1000)),
  );
const tailGap = (seq) => (end - seq.at(-1)?.t) / 1000;
const gapSummary = (seq) => {
  if (!seq.length) return "—";
  const gaps = seq.map((r, i) => (r.t - (seq[i - 1]?.t ?? start)) / 1000);
  if (finished) gaps.push(tailGap(seq));
  const breaks = gaps.filter((s) => s > 30);
  return breaks.length + " / " + breaks.reduce((n, s) => n + s, 0).toFixed(2);
};
const valid = (seq) =>
  seq.length > 0 &&
  seq.every(
    (r, i) =>
      r.seq === i + 1 &&
      r.t >= (seq[i - 1]?.t ?? start) &&
      r.t <= end &&
      r.rows > 0 &&
      r.rows <= 150 &&
      r.busy <= r.open &&
      r.open <= 8,
  ) &&
  end - seq.at(-1).t <= 30000 &&
  longest(seq) <= 30;
const finished = read("exit") !== "";
const ok =
  finished &&
  read("exit") === "0" &&
  log.endsWith("Native smoke passed") &&
  valid(a) &&
  valid(b) &&
  max(pools) >= 2 &&
  lines.some(
    (l) => l[0] === "settled" && +l[1] <= 2 && +l[2] === 0 && +l[3] === 0,
  ) &&
  pair.length >= Math.floor(span / 12) &&
  pids.size === 2;
const title = !finished
  ? "运行中"
  : ok
    ? "交互与资源回收检查通过"
    : "需检查日志";
const content = [
  "# TablePilot 0.5.1 · macOS 双窗口稳定性验证",
  "",
  "**" + title + "**",
  "",
  "开始 " +
    read("start") +
    "　结束 " +
    (read("end") || "待确认") +
    "　进程跨度 " +
    span.toFixed(0) +
    " 秒。",
  "",
  "两个原生窗口分别改写 CodeMirror 文档，执行 400 行递归查询，核对各自标记，滚动到末行再回首行。主窗口每 25 轮通过同一连接池并发执行 4 条校验查询。独立样例库，无用户文件。",
  "",
  "| 观测 | 主窗口 | 第二窗口 |",
  "|---|---:|---:|",
  ...Object.entries({
    完整往返轮次: (s) => s.length,
    "查询渲染耗时 ms": (s) => summary(s.map((r) => r.ms)),
    已挂载表格行数: (s) => summary(s.map((r) => r.rows)),
    "DOM 节点数": (s) => summary(s.map((r) => r.nodes)),
    "最长心跳间隔 s": (s) => longest(s).toFixed(2),
    "末轮至结束 s": (s) => (finished && s.length ? tailGap(s).toFixed(2) : "—"),
    "超过 30 秒的间隔（次数 / 总秒数）": gapSummary,
  }).map(([k, fn]) => "| " + k + " | " + fn(a) + " | " + fn(b) + " |"),
  "",
  "进程跨度包括无心跳的间隔。末轮至退出也计入间隔统计，不能据此推算连续交互时长或单条 SQL 执行时间。",
  "",
  "三项并列数值为中位 / P95 / 最大。渲染耗时包含界面自动化轮询误差。共 " +
    pools.length +
    " 次突发并发，采到的峰值占用 " +
    max(pools) +
    " 个连接，累计等待 " +
    max(data.map((x) => x.wait)) +
    " 次。关闭子窗口后检查 " +
    (lines.find((l) => l[0] === "settled")?.join(" / ") || "未返回") +
    "（打开、占用、运行任务）。",
  "",
  "## 进程内存与交互趋势",
  "",
  "采到 " +
    pair.length +
    " 组双 WebView 数据，共 " +
    pids.size +
    " 个不同内容进程。通过测试构建取得窗口对应的 WebKit PID，进程 RSS 含共享页，不作为独占内存。每段显示中位数，未采到的项留空。",
  "",
  "| 起点（分钟） | 应用 MiB | WebView 1 MiB | WebView 2 MiB | Go 堆 MiB | 协程 | 两窗耗时 P95 ms |",
  "|---|---:|---:|---:|---:|---:|",
];
const [first, second] = [...pids];
for (let m = 0; m < Math.min(span / 60, 1440); m += 15) {
  const inside = (t) => t >= start + m * 60000 && t < start + (m + 15) * 60000;
  const v = pair.filter((l) => inside(l[1])),
    s = data.filter((r) => inside(r.t));
  if (!s.length) continue;
  const rss = (pid) =>
    q(
      v
        .filter((l) => l[4] === pid || l[6] === pid)
        .map((l) => (l[4] === pid ? l[5] : l[7]) / 1024),
    );
  content.push(
    "| " +
      m +
      " | " +
      [
        q(v.map((l) => l[2] / 1024)),
        rss(first),
        rss(second),
        q(s.map((r) => r.heap)),
        q(s.map((r) => r.g)),
        q(
          s.map((r) => r.ms),
          0.95,
        ),
      ]
        .map((n) => (Number.isFinite(n) ? n.toFixed(2) : "—"))
        .join(" | ") +
      " |",
  );
}
content.push("", "[原始采样](desktop.log)", "");
fs.writeFileSync(path.join(dir, "desktop.md"), content.join("\n"));
console.log(
  title,
  span,
  a.length,
  b.length,
  pools.length,
  pair.length,
  pids.size,
);
if (finished && !ok) process.exitCode = 1;
