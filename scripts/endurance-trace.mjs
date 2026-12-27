// Data from the isolated synthetic workload only. Keep rolling maxima bounded.
export function traces(data, rows) {
  const stats = { CSV: [], JSON: [] },
    worst = [];
  let n = 0,
    valid = true,
    pauses = 0,
    alloc = 0,
    stall = 0,
    prior = 0,
    builds = 0,
    detailed = 0;
  const re =
    /^trace=(\d+) wall=(\d+) format=(CSV|JSON) cacheMS=(\d+) sortMS=(\d+) exportUS=(\d+) cpuUS=(-?\d+) reads=(-?\d+) writes=(-?\d+) alloc=(\d+) gc=(\d+) pauseUS=(\d+) waitMS=(\d+) open=(\d+) busy=(\d+) frame=(\S+)(?: heartUS=(\d+) diskRead=(-?\d+) diskWrite=(-?\d+) runnableUS=(-?\d+) pageWaitUS=(-?\d+) pCoreUS=(-?\d+) readCalls=(\d+) logicalRead=(\d+) readUS=(\d+) maxReadUS=(\d+))?$/gm;
  for (const x of data.matchAll(re)) {
    const [
      ,
      seq,
      wall,
      f,
      cache,
      sort,
      us,
      cpu,
      r,
      w,
      bytes,
      gc,
      pause,
      wait,
      open,
      busy,
      frame,
      heart,
      diskRead,
      diskWrite,
      runnable,
      pageWait,
      pCore,
      calls,
      logical,
      readUS,
      maxReadUS,
    ] = x;
    if (heart != null) {
      detailed++;
      if (
        +maxReadUS > +readUS ||
        +calls <= 0 ||
        +logical <= 0 ||
        [diskRead, diskWrite, runnable, pageWait, pCore].some((v) => +v < -1)
      )
        valid = false;
    }
    if (
      +seq !== n + 1 ||
      +wall < prior ||
      +us <= 0 ||
      +cpu < 0 ||
      +busy > +open ||
      +open > 8
    )
      valid = false;
    prior = +wall;
    if (+cache || +sort) builds++;
    n++;
    const t = {
      seq: +seq,
      wall: +wall,
      f,
      ms: us / 1000,
      cpu: cpu / 1000,
      r,
      w,
      gc,
      pause,
      wait,
      open,
      busy,
      frame,
      heart,
      diskRead,
      diskWrite,
      runnable,
      pageWait,
      pCore,
      calls,
      logical,
      readUS,
      maxReadUS,
    };
    stats[f].push(t.ms);
    alloc += +bytes;
    pauses += +pause;
    if (t.ms >= (f === "CSV" ? 3000 : 1000)) stall++;
    if (worst.length < 8 || t.ms > worst.at(-1).ms) {
      worst.push(t);
      worst.sort((a, b) => b.ms - a.ms);
      worst.length = Math.min(8, worst.length);
    }
  }
  const lines = [
    "## 分阶段计时",
    "",
    "以下导出阶段不含查询、建索引和跳页。CPU 为进程有效用时，读写为系统块操作计数，操作系统缓存命中时可能为零。CPU 低于总耗时的差额包含调度与阻塞，不能直接当作磁盘等待。",
    "",
    "| 格式 | 轮数 | 中位 ms | P95 ms | P99 ms | 最慢 ms |",
    "|---|---:|---:|---:|---:|---:|",
  ];
  for (const [f, times] of Object.entries(stats)) {
    if (!times.length) continue;
    times.sort((a, b) => a - b);
    const q = (p) => times[Math.ceil(times.length * p) - 1].toFixed(2);
    lines.push(
      "| " +
        [f, times.length, q(0.5), q(0.95), q(0.99), q(1)].join(" | ") +
        " |",
    );
  }
  lines.push(
    "",
    "缓存构建 " +
      builds +
      " 轮。每轮平均分配 " +
      (alloc / Math.max(1, n) / 1048576).toFixed(2) +
      " MiB。GC 暂停累计 " +
      (pauses / 1e6).toFixed(3) +
      " 秒。CSV ≥ 3 秒、JSON ≥ 1 秒共 " +
      stall +
      " 轮。",
    "",
    "| 轮次 | 格式 | 开始时间 UTC+8 | 总耗时 / CPU ms | 块读 / 写 | GC 次数 / 暂停 µs | 池等待 ms |",
    "|---|---|---|---:|---:|---:|---:|",
  );
  for (const t of worst)
    lines.push(
      "| " +
        [
          t.seq,
          t.f,
          new Date(t.wall).toLocaleString("zh-CN", {
            timeZone: "Asia/Shanghai",
            hour12: false,
          }),
          t.ms.toFixed(1) + " / " + t.cpu.toFixed(1),
          t.r + " / " + t.w,
          t.gc + " / " + t.pause,
          t.wait,
        ].join(" | ") +
        " |",
    );
  lines.push("", "超时采样的调用栈函数名保留在逐轮日志的 frame 字段。", "");

  if (detailed) {
    const ms = (v) => (+v < 0 ? "—" : (+v / 1000).toFixed(2));
    const mib = (v) => (+v < 0 ? "—" : (+v / 1048576).toFixed(2));
    lines.push(
      "### 慢轮调度与读取",
      "",
      "独立心跳周期 25 ms。心跳缺口可提示进程级停顿，单次读取用时也可能包含调度等待。可运行时间含运行时间，进程磁盘字节与应用请求字节分别统计。系统不提供的计数显示横线。",
      "",
      "| 轮次 | 最大心跳间隔 ms | 可运行 / 性能核 ms | 页面等待 ms | 读取次数 | 请求 MiB | 进程磁盘读 / 写 MiB | 累计 / 最慢读取 ms |",
      "|---:|---:|---:|---:|---:|---:|---:|---:|",
    );
    for (const t of worst.filter((t) => t.heart != null)) {
      lines.push(
        "| " +
          [
            t.seq,
            ms(t.heart),
            ms(t.runnable) + " / " + ms(t.pCore),
            ms(t.pageWait),
            t.calls,
            mib(t.logical),
            mib(t.diskRead) + " / " + mib(t.diskWrite),
            ms(t.readUS) + " / " + ms(t.maxReadUS),
          ].join(" | ") +
          " |",
      );
    }
    lines.push("");
  }
  return { valid: valid && n === rows && (!detailed || detailed === n), lines };
}
