// Work only from the append-only observations. The test binary is unchanged.
const num = (v, digits = 2) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
function q(values, p = 0.5) {
  if (!values.length) return NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (p === 0.5) return (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
const change = (a, b) => (a > 0 ? 100 * (b / a - 1) : NaN);
const pair = (a, b, n = 2) => num(a, n) + " → " + num(b, n);
function metrics(points, cycles) {
  const rss = points.map((p) => p.rss),
    heaps = cycles.map((c) => c.heap);
  const m = {
    rss: q(rss),
    rss10: q(rss, 0.1),
    peak: q(rss, 1),
    heap: q(heaps),
    heap10: q(heaps, 0.1),
    g: q(cycles.map((c) => c.g)),
    cpu: q(points.map((p) => p.cpu)),
    n: cycles.length,
    points: points.length,
  };
  for (const f of ["CSV", "JSON"]) {
    const durations = cycles
      .filter((c) => !c.build && c.f === f)
      .map((c) => c.dt);
    m[f] = q(durations);
    m[f + "95"] = q(durations, 0.95);
    m[f + "N"] = durations.length;
  }
  return m;
}
export function analyze(rows, samples, start) {
  const points = samples.map(([epoch, kib, cpu]) => ({
    t: epoch - start,
    rss: kib / 1024,
    cpu,
  }));
  let previous = 0,
    since = -Infinity;
  const cycles = rows.map((r, i) => {
    const t = +r[2],
      dt = t - previous;
    // The Go loop starts its one-hour clock before cache construction.
    const build = previous - since >= 3600;
    if (build) since = previous;
    const c = {
      id: +r[1],
      t,
      dt,
      f: r[3],
      heap: +r[5] / 1048576,
      g: +r[6],
      build,
    };
    previous = t;
    return c;
  });
  const end = previous;
  const sampleEnd = points.at(-1)?.t ?? 0;
  // Sleep can pause the Go elapsed clock while the wall clock keeps advancing.
  // Compare windows on each series' own time axis. Never invent missing samples.
  const splitClock =
    Math.abs(sampleEnd - end) > 15 ||
    points.some((p, i) => i && p.t - points[i - 1].t > 20);
  function window(from, to, offset = 0) {
    return metrics(
      points.filter((p) => p.t > from + offset && p.t <= to + offset),
      cycles.filter((c) => c.t > from && c.t <= to),
    );
  }
  const all = metrics(points, cycles);
  const baseline = window(0, 900),
    latest = window(end - 900, end, sampleEnd - end);
  const complete = (m) => m.points >= 80 && m.CSVN >= 30 && m.JSONN >= 30;
  const comparable = end >= 1800 && complete(baseline) && complete(latest);
  const recent = [2, 1, 0].map((i) =>
    window(end - (i + 1) * 900, end - i * 900, sampleEnd - end),
  );
  const ready = end >= 3600 && complete(baseline) && recent.every(complete);
  // Preserve previously sustained regressions even if the last three windows recover.
  const history = Array.from(
    { length: Math.min(144, Math.floor(Math.max(end, sampleEnd) / 900)) },
    (_, i) => window(i * 900, (i + 1) * 900),
  );
  const warnings = [],
    historyLines = [];
  for (const [key, limit, label, percentage] of [
    ["rss10", 8, "RSS 低位抬升", false],
    ["heap10", 1, "Go 堆低位抬升", false],
    ["g", 2, "协程数增多", false],
    ["CSV", 10, "CSV 中位耗时升高", true],
    ["CSV95", 20, "CSV P95 耗时升高", true],
    ["JSON", 10, "JSON 中位耗时升高", true],
    ["JSON95", 20, "JSON P95 耗时升高", true],
  ]) {
    const valid = (w) =>
      key === "rss10" ? w.points >= 80 : w.CSVN >= 30 && w.JSONN >= 30;
    const delta = (w) =>
      percentage ? change(baseline[key], w[key]) : w[key] - baseline[key];
    const high = (w) => valid(baseline) && valid(w) && delta(w) >= limit;
    const clock = key === "rss10" ? sampleEnd : end;
    let streak = 0,
      longest = 0,
      peak = -Infinity,
      at = 0,
      validCount = 0;
    history.forEach((w, i) => {
      if (!i || clock < (i + 1) * 900) return;
      streak = high(w) ? streak + 1 : 0;
      longest = Math.max(streak, longest);
      if (valid(w) && valid(baseline)) {
        validCount++;
        if (delta(w) > peak) {
          peak = delta(w);
          at = i;
        }
      }
    });
    if (longest >= 3 || (ready && recent.every(high))) warnings.push(label);
    if (validCount)
      historyLines.push(
        "| " +
          label +
          " | " +
          validCount +
          " | " +
          num(peak) +
          (percentage ? "%" : key === "g" ? " 个" : " MiB") +
          " | " +
          at * 15 +
          "–" +
          (at + 1) * 15 +
          " | " +
          longest +
          " |",
      );
  }
  const lines = [
    "## 内存与性能趋势",
    "",
    ...(splitClock
      ? [
          "系统采样时间和程序计时可能错位。首尾窗口按各自序列的起止时间计算。逐小时的 RSS 和 CPU 使用系统时间，堆、轮次和耗时使用程序计时，不能逐轮对应。已停止将 CPU 样本匹配到具体慢轮次。",
          "",
        ]
      : []),
    !ready && !warnings.length
      ? "最近窗口有效样本不足，暂不判定末段趋势。"
      : warnings.length
        ? "**需要复核**　" + warnings.join("、") + "。请结合分时数据检查。"
        : "全程及末段均未发现同一指标连续三个有效窗口超过复核阈值。",
    "",
    "用开头 15 分钟作基准，检查全程每段连续三个完整的 15 分钟窗口，并补查末尾 45 分钟。三个窗口均出现 RSS P10 上升 ≥ 8 MiB、堆 P10 上升 ≥ 1 MiB、协程中位增加 ≥ 2、同一格式中位耗时上升 ≥ 10% 或 P95 上升 ≥ 20% 时，分别提示复核。全程按各自时间轴检查，RSS 每窗需 80 个采样，程序数据每窗每种格式需 30 轮。缺失会打断连续计数。这些是排查线索，不能证明或排除内存泄漏。Go 堆取轮末值，未强制 GC。",
    "",
  ];
  if (historyLines.length)
    lines.push(
      "### 全程分段检查",
      "",
      "基准之后固定每 15 分钟统计一次。区间以对应时间轴起点计，单位为分钟。列出最大变化和最长连续超限窗口数，末段恢复不会消除历史告警。",
      "",
      "| 指标 | 有效窗口 | 最大变化 | 所在区间 | 连续超限 |",
      "|---|---:|---:|---:|---:|",
      ...historyLines,
      "",
    );
  if (comparable) {
    lines.push("| 首尾各 15 分钟 | 开始 → 最近 | 变化 |", "|---|---:|---:|");
    for (const [key, label] of [
      ["rss10", "RSS P10"],
      ["rss", "RSS 中位"],
      ["heap10", "Go 堆 P10"],
      ["heap", "Go 堆中位"],
      ["g", "协程中位"],
    ]) {
      lines.push(
        "| " +
          label +
          " | " +
          pair(baseline[key], latest[key]) +
          " | " +
          num(latest[key] - baseline[key]) +
          (key === "g" ? " 个" : " MiB") +
          " |",
      );
    }
    for (const key of ["CSV", "JSON"]) {
      for (const p of ["", "95"]) {
        const k = key + p;
        lines.push(
          "| " +
            key +
            (p ? " P95" : " 中位") +
            " | " +
            pair(baseline[k], latest[k], 3) +
            " 秒 | " +
            num(change(baseline[k], latest[k])) +
            "% |",
        );
      }
    }
    lines.push("");
  }
  lines.push(
    "## 每小时观测",
    "",
    "| 起点 | 轮数 | RSS P10 / 中位 / 峰值 | 堆 P10 / 中位 | CPU 中位 | CSV 中位 / P95 | JSON 中位 / P95 |",
    "|---|---:|---:|---:|---:|---:|---:|",
  );
  const limit = Math.min(36, Math.ceil(Math.max(sampleEnd, end) / 3600));
  for (let i = 0; i < limit; i++) {
    const stop = (i + 1) * 3600;
    const w = window(i * 3600, stop);
    lines.push(
      "| " +
        i +
        " h" +
        (stop > Math.min(end, sampleEnd) ? "（未满）" : "") +
        " | " +
        w.n +
        " | " +
        [w.rss10, w.rss, w.peak].map((v) => num(v)).join(" / ") +
        " | " +
        num(w.heap10) +
        " / " +
        num(w.heap) +
        " | " +
        num(w.cpu) +
        "% | " +
        num(w.CSV, 3) +
        " / " +
        num(w.CSV95, 3) +
        " | " +
        num(w.JSON, 3) +
        " / " +
        num(w.JSON95, 3) +
        " |",
    );
  }
  const builds = cycles.filter((c) => c.build);
  lines.push(
    "",
    "内存单位为 MiB，耗时单位为秒。按相邻轮完成时间求差，含跳页、编码、输出摘要与调度等待。依照测试程序的小时计时推算，共 " +
      builds.length +
      " 次含缓存建立或重排的轮次，耗时中位 / 最大为 " +
      num(q(builds.map((c) => c.dt)), 3) +
      " / " +
      num(
        q(
          builds.map((c) => c.dt),
          1,
        ),
        3,
      ) +
      " 秒。这些轮次计入总轮数和吞吐，单独从两种格式的耗时统计中剔除。推算受日志计时精度影响。",
    "",
  );
  if (end > 0)
    lines.push(
      "计入建缓存和排序的平均处理速度为 " +
        num((cycles.length * 10) / end) +
        " 百万行/秒。CSV 与 JSON 交替，包含重复处理同一样本。",
      "",
    );
  lines.push(
    "## 各格式最慢轮次",
    "",
    "| 格式 | 轮次 | 完成秒数 | 单轮秒数 | 轮内最低 CPU 采样 |",
    "|---|---:|---:|---:|---:|",
  );
  for (const f of ["CSV", "JSON"]) {
    const top = cycles
      .filter((c) => !c.build && c.f === f)
      .sort((a, b) => b.dt - a.dt)
      .slice(0, 3);
    for (const c of top) {
      const cpus = splitClock
        ? []
        : points
            .filter((p) => p.t >= c.t - c.dt && p.t <= c.t)
            .map((p) => p.cpu);
      lines.push(
        "| " +
          f +
          " | " +
          c.id +
          " | " +
          num(c.t, 3) +
          " | " +
          num(c.dt, 3) +
          " | " +
          (cpus.length ? num(Math.min(...cpus)) + "%" : "—") +
          " |",
      );
    }
  }
  lines.push(
    "",
    "CPU 每 10 秒采样一次，横线表示没有可匹配的采样。并发出现的 CPU 波动不能单独说明慢轮次原因。",
    "",
  );
  return { lines, all, warnings, ready, builds, cycles };
}
