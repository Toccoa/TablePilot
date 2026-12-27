# TablePilot v0.5.1 · 后台恢复与发布验证

## macOS 原生短测

所有短测都在隔离样例库中运行。测试控制器让子窗口先领取 250 行，在领取剩余 150 行前最小化子窗口。主窗口在其后台期间完成独立查询。子窗恢复后核对 400 行及结果标记，然后更改 SQL 并提交带新标记的查询。自动化轮询和系统窗口恢复都计入所测时间。

最终子窗口最小化后约 36.5 秒恢复。应用发出恢复动作后约 1.07 秒显示完整结果，新查询 75 ms 显示。主窗口在子窗后台期间正常返回。

整应用隐藏用 macOS 的 ApplicationDidHide 和 ApplicationDidUnhide 通知确认。应用恢复后继续领取同一次查询的剩余批次。首次复验使用 WebView 可见性事件作为条件，应用隐藏时该事件没有按预期发出。原生通知替代了这一条件，保留第一次记录。最终实测隐藏约 5.005 秒，收到原生恢复通知后 138 ms 显示原查询的完整 400 行。

首轮子窗口恢复日志（本地 `build/resume051-native.log`） · 整应用首轮记录（本地 `build/resume051-background-attempt.log`） · 最终恢复日志（本地 `build/resume051-final-native.log`）

## 极端 CPU 竞争与混合任务

采用普通优先级运行 TablePilot。从独立进程发起 15 路 CPU 计算，共 12.02 秒。两个原生窗口各自执行 8 次 SQL，并核对 400 行结果和各自标记。与此同时，批量任务将 1,000 万行排序缓存实际写入 CSV，维护任务创建 SQLite 备份。备份回读 50,000 行，`quick_check` 通过。CSV 共有 10,000,001 行，含表头，摘要与既有参考一致。

| 指标 | 实测 |
|---|---:|
| 双窗查询中位数 / 最大值 | 78 / 113 ms |
| 两查询与导出、备份同时占用资源的采样点 | 366 |
| 备份及回读校验 | 643 ms |

查询读数从点击执行到表格出现，包含约 35 ms 的自动化轮询。采样证明任务重叠。此前让系统压低整个 TablePilot 进程优先级并叠加 CPU 竞争时曾出现十余秒延迟，该极端调度条件仍需独立看待。

混合短测日志（本地 `build/mixed051.rpRQVI/native.log`） · 导出摘要（本地 `build/mixed051.rpRQVI/export.sha256`）

## 取消与恢复

- 缓存导出在取消请求发出后显示「正在取消…」。已关闭的传输令牌在退出后回收，重新导出使用新令牌和文件选择。
- 原生任务和迁移在收到取消请求后显示「停止中」。实际结束再进入终态。排队取消且无断点的迁移不显示「续传」。存在已登记断点的分批迁移仍需确认表名与连接名，核对源和目标后续传。
- 任务面板在窗口恢复焦点或回到可见时立即刷新，合并正在执行的刷新请求。重启后仍仅展示并核对任务历史与已有断点。
- SQLite 文件备份和恢复到新文件进入现有维护名额。备份在临时目录完成后原子发布并拒绝覆盖已有文件。

## 发布检查

| 检查 | 当前结果 |
|---|---|
| SQLite、MySQL、PostgreSQL 的 Go 竞态回归 | 通过，含排队取消、目标无写入、导出令牌回收和断点续传 |
| 前端单测及 TypeScript | 54 项通过 |
| macOS 窗口和后台恢复、CPU 混合短测 | 通过 |
| Windows 验证脚本 | PowerShell 语法、窗口互操作声明编译及非 Windows 入口守卫已核验 |
| Windows 实机安装、缩放和查询恢复 | 待实机验收 |
| 正式分发签名 | macOS 候选仅 ad hoc 签名，尚无公证。Windows 候选未签名 |

Windows 验证包新增 `-ShortCheck`，记录三轮最小化和恢复耗时以及 WebView2 进程。交互模式分别登记恢复后查询、查询与导出和备份同时运行、取消和断点续传。正式验收使用 `-Release -Run -ShortCheck -Interactive`，要求两份 Authenticode 签名有效，并通过短测、人工验收和安全卸载。候选包可用 `-Run -ShortCheck -Interactive` 做兼容性检查。

[Windows 实机清单](../scripts/windows/validation.txt) · Go 竞态回归（本地 `build/resume051-databases.log`） · 前端测试（本地 `build/resume051-frontend.log`） · PowerShell 核验（本地 `build/resume051-powershell.log`）

候选包构建与校验记录（本地 `build/resume051-package.log`） · SHA-256（本地 `build/TablePilot-0.5.1-SHA256.txt`）

两项长测保持停止。v0.5.1 仍为发布候选。
