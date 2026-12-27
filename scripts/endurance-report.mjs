import { traces } from "./endurance-trace.mjs";
import fs from "node:fs";
import { analyze } from "./endurance-analysis.mjs";
// Derived independently from the fixture using node scripts/endurance-reference.mjs.
const reference = {
  rows: 10000000,
  CSV: "479cf346d6d99e6807ed824605bcf45c1fde399128a0908bf8557ba4e129530a",
  JSON: "2fed14a631a60630f8f251e9d63ae5cedeede8b44e11bca6ac7003b2ab18545f",
};
const dir = process.argv[2];
const read = (f) =>
  fs.existsSync(dir + "/" + f)
    ? fs.readFileSync(dir + "/" + f, "utf8").trim()
    : "";
const data = read("test.log");
const rows = [
  ...data.matchAll(
    /cycle=(\d+) elapsed=([\d.]+) format=(CSV|JSON) rows=(\d+) heap=(\d+) goroutines=(\d+) digest=([0-9a-f]{64})/g,
  ),
];
const samples = read("rss.csv")
  .split("\n")
  .slice(1)
  .map((v) => v.split(",").map(Number))
  .filter((v) => v.length === 3 && v[1] > 100);
const rss = samples.map((v) => v[1] / 1024);
function stats(list) {
  if (!list.length) return "—";
  const values = list.slice().sort((a, b) => a - b);
  return [
    (values[values.length >> 1] + values[(values.length - 1) >> 1]) / 2,
    values[Math.ceil(values.length * 0.95) - 1],
    values.at(-1),
  ]
    .map((x) => x.toFixed(2))
    .join(" / ");
}
const last = rows.at(-1),
  seconds = Number(last?.[2] || 0);
const stable =
  rows.length >= 2 &&
  rows.every(
    (v, i) =>
      +v[1] === i + 1 &&
      +v[4] === reference.rows &&
      v[3] === (i % 2 === 0 ? "CSV" : "JSON") &&
      v[7] === reference[v[3]] &&
      +v[2] > (i === 0 ? 0 : +rows[i - 1][2]),
  );
const exit = read("exit"),
  end = read("end");
const startEpoch = Date.parse(read("start")) / 1000;
const endEpoch = Date.parse(end) / 1000;
const times = [startEpoch, ...samples.map((v) => v[0])];
if (end) times.push(endEpoch);
const gaps = times.slice(1).map((x, i) => x - times[i]);
const maxGap = Math.max(0, ...gaps);
const lastEpoch = times.at(-1);
const clockDiff = lastEpoch - startEpoch - seconds;
const localTime = (epoch) =>
  new Date(epoch * 1000).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
const interruptions = gaps.flatMap((gap, i) =>
  gap > 20 || gap < 0
    ? [
        "- " +
          localTime(times[i]) +
          " 至 " +
          localTime(times[i + 1]) +
          "，间隔 " +
          gap +
          " 秒" +
          (gap > 60 || gap < 0 ? "（需复核）" : ""),
      ]
    : [],
);
const analysis = analyze(rows, samples, startEpoch);
const trace = traces(data, rows.length);
const needsTrace = fs.existsSync(dir + "/awake") || data.includes("trace=");
const maxCycle = analysis.cycles.reduce((a, c) => Math.max(a, c.dt), 0);
const continuous =
  (!needsTrace || trace.valid) &&
  !read("lost-assertion") &&
  samples.length > 0 &&
  analysis.ready &&
  maxCycle <= 120 &&
  gaps.every((x) => x >= 0 && x <= 60) &&
  endEpoch - startEpoch >= 86400 &&
  Math.abs(endEpoch - startEpoch - seconds) <= 60;
const passed =
  exit === "0" &&
  end &&
  seconds >= 86400 &&
  stable &&
  data.endsWith("\nPASS") &&
  !data.includes("FAIL") &&
  data.split("\n").filter((l) => l.startsWith("cycle=")).length === rows.length;
const state = read("interrupted")
  ? "已中断"
  : passed
    ? continuous
      ? analysis.warnings.length
        ? "趋势待复核"
        : "已通过"
      : "采样待复核"
    : exit || data.includes("FAIL")
      ? "未通过"
      : "尚未取得完整结果";
const line = [
  "# TablePilot 0.5.1 · 24 小时持续负载" +
    (exit && end ? "最终报告" : "阶段记录"),
  "",
  "**" + state + "**",
  "",
  "开始 " +
    read("start") +
    "　结束 " +
    (end || read("interrupted") || "待确认") +
    "　最近汇总 " +
    new Date().toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    }) +
    " UTC+8",
  "",
  "本轮进度 " +
    Math.min(100, seconds / 864).toFixed(2) +
    "%。进程退出码 " +
    (exit || "待确认") +
    "。测试程序输出 PASS " +
    (data.endsWith("\nPASS") ? "已确认" : "待确认") +
    "。",
  "",
  "| 观测项 | 实测 |",
  "|---|---|",
  ...Object.entries({
    已完成循环耗时: seconds.toFixed(3) + " 秒",
    千万行全量编码次数: rows.length,
    累计处理行数: (rows.length * 10000000).toLocaleString("en-US"),
    "全部轮次顺序、行数及两种格式的独立参考摘要匹配": stable ? "是" : "待核对",
    进程采样点: samples.length,
    "RSS 中位 / P95 / 峰值 (MiB)": stats(rss),
    "循环末 Go 堆中位 / P95 / 峰值 (MiB)": stats(
      rows.map((x) => +x[5] / 1048576),
    ),
    "首尾各 60 个采样点 RSS 中位 (MiB)":
      rss.length < 120
        ? "等待两组完整样本"
        : stats(rss.slice(0, 60)).split(" / ")[0] +
          " → " +
          stats(rss.slice(-60)).split(" / ")[0],
    "协程中位 / P95 / 最大": stats(rows.map((x) => +x[6])),
    "CPU 中位 / P95 / 峰值 (%)": stats(samples.map((x) => x[2])),
    阶段记录: needsTrace ? (trace.valid ? "齐全" : "需复核") : "无",
    防空闲睡眠进程: read("lost-assertion")
      ? "曾中断"
      : read("awake")
        ? "运行期未见中断"
        : "未监测",
    "最大采样间隔 (秒)": maxGap,
    "系统时间跨度减已完成轮次计时 (秒)": clockDiff.toFixed(1),
    "最长单轮含缓存构建 (秒)": maxCycle.toFixed(3),
  }).map(([k, v]) => "| " + k + " | " + v + " |"),
  "",
  ...(interruptions.length
    ? ["## 采样间隔异常（UTC+8）", "", ...interruptions, ""]
    : []),
  ...(maxGap > 60 || Math.abs(clockDiff) > 60
    ? [
        "**连续性需复核。** 系统计时和程序计时独立保留。即使全部轮次的输出均正确，也不能凭此确认连续 24 小时无间断负载。",
        "",
      ]
    : []),
  ...(read("observations.md") ? [read("observations.md"), ""] : []),
  ...(needsTrace ? trace.lines : []),
  ...analysis.lines,
  "## 运行条件和判定",
  "",
  "每轮使用千万行五列混合样本，CSV 重新格式化字段，JSON 按索引写出原始行片段。每轮对照独立参考程序生成的摘要。覆盖后端测试进程，未覆盖整机、桌面 WebView 和网络数据库。采样缺失、末段趋势样本不足或单轮超过 120 秒时需复核。趋势提醒与测试程序本身的成功退出分别记录。",
  "",
  "仅覆盖独立 SQLite 后端。每小时重新建立加密缓存与磁盘排序，循环跳页检查首行，交替执行全量 CSV / JSON 编码并比较 SHA-256。摘要流不保存完整导出文件。每 10 秒采集一次进程 RSS 和 CPU。通过需累计至少 86,400 秒、行数及摘要一致、释放缓存检查通过且进程正常退出。采样中断超过 60 秒、时钟倒退或计时不一致时须复核。未完成时请核对最新日志和进程状态。",
  "",
  "[原始日志](test.log) · [采样](rss.csv) · [所测版本指纹](input.sha256)",
  "",
].join("\n");
fs.writeFileSync(dir + "/report.tmp", line);
fs.renameSync(dir + "/report.tmp", dir + "/report.md");
// Only fill an explicitly prepared receipt once, retaining its hard link
// in the workspace even after the private temporary directory expires.
if (exit && end && fs.existsSync(dir + "/final.md")) {
  const fd = fs.openSync(
    dir + "/final.md",
    fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
  );
  try {
    const marker = "TablePilot 0.5.1 · 等待本轮结束后生成报告\n";
    if (
      fs.fstatSync(fd).isFile() &&
      fs.fstatSync(fd).size === Buffer.byteLength(marker) &&
      fs.readFileSync(fd, "utf8") === marker
    ) {
      const bytes = Buffer.from(line);
      let pos = 0;
      while (pos < bytes.length)
        pos += fs.writeSync(fd, bytes, pos, bytes.length - pos, pos);
      fs.fsyncSync(fd);
    }
  } finally {
    fs.closeSync(fd);
  }
}
console.log(state, seconds, rows.length);
