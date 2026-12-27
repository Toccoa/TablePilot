# TablePilot 使用速查

[0.5.1 性能诊断、长测与兼容性说明](22-stability-051.md) · [双窗口超时修复与短测](23-delivery-051.md) · [后端尾延迟与读取优化](24-tail-051.md) · [资源竞争短测与导出优化](25-pressure-051.md) · [前台查询与后台调度](26-workload-051.md) · [后台恢复与发布验证](27-resume-051.md) · [后台优先级与极端 CPU 复测](28-priority-051.md) · [前台查询让步与发布剩余项](29-foreground-051.md) · [macOS 查询阶段对照短测](30-query-phases-051.md) · [结果拉取延迟复测](31-result-pull-051.md) · [原生回传与备份阶段复测](32-native-reply-backup-051.md) · [结果重取与备份长尾复测](33-query-replay-051.md)

[当前候选与附件](../README.md#下载-v051-rc1)

[0.5.0 最终压测报告与发布评估](21-release-050.md)

基于 Go、Wails v3 和 React 的本地数据库桌面客户端。桌面应用代码在仓库根目录、`internal/` 和 `frontend/`。设计演进见 [产品设计方案](01-product-design.md)。

**[0.5.0 使用指南与发布检查](19-workbench-050.md)** · [24 小时负载测试说明](20-endurance-050.md)

**[0.4.5 使用指南和后台调度设置](17-workbench-045.md)** · [千万行持续负载与桌面实测](18-stability-045.md)

**[0.4.4 使用指南](15-workbench-044.md)** · [千万行桌面与整机压测](16-machine-044.md)

**[0.4.3 使用指南、迁移检查与原生工具](13-workbench-043.md)** · [千万行压测报告](14-ten-million-043.md)

**[0.4.2 使用指南、备份恢复边界和百万行宽表实测](12-workbench-042.md)**

**[0.4.1 编辑器、项目目录、跨实例结构迁移、流式缓存、计划历史与实测](11-workbench-041.md)**

**[0.4.0 项目分组、多光标与替换、计划成本、结构快照、迁移 SQL 和大结果缓存](10-workbench-040.md)**

macOS ARM64 DMG（本地 `build/TablePilot-0.5.0-macOS-arm64.dmg`） · macOS ZIP（本地 `build/TablePilot-0.5.0-macOS-arm64.zip`） · Windows x64（本地 `build/TablePilot-0.5.0-Windows-x64-Setup.exe`） · Windows 验证包（本地 `build/TablePilot-0.5.0-Windows-x64-Validation.zip`） · SHA-256（本地 `build/TablePilot-0.5.0-SHA256.txt`）

**[0.3.2 文件自动保存、窗口恢复、结果对比、依赖、ER 导出与例程发布](09-atelier-032.md)**

**[0.3.1 工作区、ER 布局、对象编辑、百万行实测和 Windows 验收](08-workspace-031.md)**

**[0.3.0 关系图、对象工具、SQL 片段、分块同步与监控](07-workbench-030.md)**

**[0.2.3 脚本、索引和外键、对比同步、查询分析与工作区恢复](06-workbench.md)**

**[0.2.2 智能补全、建表改表、SSH 与大文件传输](05-studio.md)**

**[SQL 控制台、服务端分页、粘贴和 CSV 导入指南](04-console-and-import.md)** · **[表格编辑、SQL 预览和事务操作指南](03-editing.md)**

在普通表的数据页点击「编辑数据」。双击修改，使用「新增行」或「删除行」暂存变更。按 ⌘ S / Ctrl S 查看主键、原值、新值和参数化 SQL。默认「手动事务」可先执行，再提交或回滚。只有选择「直接提交」并确认预览后，才会在同一操作中完成执行与提交。普通查询和视图保持只读。

## 从一次查询开始

在 macOS 上打开 TablePilot.app（本地 `build/TablePilot.app`）。首次启动会在本地创建商城示例库，打开订单 SQL 并执行一次只读关联查询。可以修改金额条件后按 ⌘ Enter 查看结果，或展开左侧的表，点选 orders，切换到「结构」查看字段、类型和主键。

点击「本地工作区」右侧的 **＋** 新建连接。右侧标签栏的 **＋** 用于创建查询。

| 数据库 | 连接方式 | 对象范围 |
| --- | --- | --- |
| MySQL | 填写主机、端口、用户、密码和数据库。默认端口 3306 | 当前数据库的表和视图 |
| PostgreSQL | 默认端口 5432，初始库 postgres 可修改 | 当前库有访问权限的用户 schema、表与视图 |
| SQLite | 用文件选择器选择已有数据库，或粘贴绝对路径 | main 下的表和视图 |

1. 查询建议使用只读账号，编辑只授予所需表的最小读写权限。网络连接默认启用 TLS 并验证证书和主机名。仅在可信的本地测试环境中按需关闭 TLS。当前使用系统信任链，支持 SSH Agent 跳板机连接，暂不提供自定义 CA。
2. 「测试连接」检查数据库可用性，显示版本与耗时，不保存。点「保存并连接」后打开独立查询标签。连接右侧的「…」可刷新、复制、断开或移除配置。移除配置保留数据库文件。
3. 使用工具栏的数据源菜单切换到另一个已连接的库。工作台会把 SQL 复制到新标签，保留原标签的执行目标。新标签不会自动执行复制的语句。
4. 表浏览和编辑在数据库端筛选、排序和分页，每页 10–500 行。「生成 SQL」可打开当前页查询。「导出本页」和查询面板普通导出限已返回的数据。使用「数据传输」导出全部匹配行，或在只读查询导出窗口选择重新执行并全量导出。导出支持 CSV 和 JSON，可选当前筛选结果或单个选中值。CSV 空值留空，对潜在公式前缀加保护。需保留 NULL 和数字文本时优先使用 JSON。

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 下一处语法诊断 | F8 | F8 |
| 诊断列表 | ⌘ Option M | Ctrl Alt M |
| 字段来源 | F12 | F12 |
| 选中当前 SQL | Option + Shift + S | Alt + Shift + S |
| 引用与重构 · 字段血缘图、跨文件预览与回滚 | F2 或 Shift F12 | F2 或 Shift F12 |
| 跳转到表定义 | Option F12 | Alt F12 |
| 扩展选区 | Shift 方向键或单击 | Shift 方向键或单击 |
| 追加排序字段 | Shift 单击表头 | Shift 单击表头 |
| 执行计划 | ⌘ Option E | Ctrl Alt E |
| 查找和替换 | ⌘ F | Ctrl F |
| 增加光标 | Option 单击 | Alt 单击 |
| 选中下一处 / 全部匹配 | ⌘ D / ⌘ Shift L | Ctrl D / Ctrl Shift L |
| 打开 SQL 文件 | ⌘ O | Ctrl O |
| 保存当前 SQL 文件 | ⌘ S | Ctrl S |
| 对比两个结果 | ⌘ Shift D | Ctrl Shift D |
| 在独立窗口打开 SQL 副本 | ⌘ N | Ctrl N |
| 切换双查询分屏 | ⌘ Shift S | Ctrl Shift S |
| 打开当前连接的 ER 图 | ⌘ E | Ctrl E |
| 格式化选区或全文 | ⌘ Shift F | Ctrl Shift F |
| SQL 片段与格式偏好 | ⌘ Shift J | Ctrl Shift J |
| 运行选区或光标所在语句 | ⌘ Enter | Ctrl Enter |
| 运行选区或整个脚本 | ⌘ Shift Enter | Ctrl Shift Enter |
| 快速查找表、连接、标签和命令 | ⌘ K | Ctrl K |
| 新建查询 | ⌘ T | Ctrl T |
| 切换侧栏 | ⌘ B | Ctrl B |
| 查看、复制单元格 | 双击或 Enter，⌘ C | 双击或 Enter，Ctrl C |

## 数据保护和配置

主窗口「本地工作区」菜单可进入「数据保护与迁移」及「连接与项目配置」。SQLite 整库副本只恢复到新文件。逻辑备份仅含可见表数据，恢复和表迁移要求匹配的空表。备份、配置、手动保存的执行计划和本地审计记录含明文信息。请检查保存位置。操作步骤和限制见 [0.4.2 指南](12-workbench-042.md)。

## SQL 控制台与数据边界

点击「只读」可启用手动事务或单次提交。支持带列名的 INSERT VALUES 和带 WHERE 的单表 UPDATE、DELETE。手动事务支持多语句脚本，写入前逐条核对预览。手动事务内可执行受限的单表 SELECT。完整说明见[操作指南](04-console-and-import.md)。

以下说明适用于默认只读查询。

- 支持单条 SELECT、WITH、EXPLAIN 及部分查看命令。「运行」按光标选取或执行单条选区，「脚本」按顺序执行多条语句并保留多组结果。只读模式拒绝包含写入的脚本。当前采用保守的词法检查和函数白名单，部分合法方言、变量、特殊转义和自定义函数也会被拒绝。执行计划不启用 ANALYZE。
- MySQL 和 PostgreSQL 每次查询使用独立只读事务，结束时回滚。SQLite 使用只读文件模式和 query_only。当前不保证多次执行使用同一个物理会话。只读检查不能替代服务端授权，尤其需要限制自定义函数和外部资源权限。
- 默认查询超时 30 秒，可设为 1–600 秒。每个数据源最多并发 6 个查询，每标签同时运行一个。停止会取消本地读取并向驱动发出取消信号，远端中止状态需从服务端确认。
- 普通查询每次最多读取 10,000 行、512 列或约 16 MiB 的行数据。单字段最多 64 KiB，单行序列化超过 512 KiB 会报错。分批读取，每批最多 250 行，读完再展示。超限会提示截断。对象树最多列出 5,000 个对象。
- 超出 JavaScript 安全整数范围的整型以字符串传输。MySQL 和 PostgreSQL 驱动以文本返回的定点数保留文本精度。SQLite 浮点值遵循数据库自身的存储精度。
- 应用配置保存在系统用户配置目录下的 TablePilot 文件夹。macOS 为 `~/Library/Application Support/TablePilot/`。其中 `profiles.sqlite` 存储连接参数，`orders.sqlite` 是示例库。密码默认只用于当前连接，勾选保存时通过系统凭证服务存储，失败会提示。普通查询结果保留在内存。选择大结果模式并确认后，默认最多 100 万行或约 128 MiB 数据会分块加密写入临时文件，边写边读。可为本次查询扩展至 1,000 万行或 1 GiB。缓存完成后可对全部已缓存行筛选与双列排序，点击「导出缓存」按全局顺序流式写出 CSV 或 JSON。跨文件写回前，原文会明文保存在本机配置库的回滚记录中。扩展模式采用加密外部排序，建议每份预留 3.5 GiB 临时空间。项目脚本面板中的快照由用户独立保存和删除，关联路径与快照均保存在本机。手动保存的结构快照以明文存入 profiles.sqlite，移除连接也会移除其快照。可在偏好设置开启工作区恢复，SQL 和查询历史会以明文保存在本机，默认关闭。默认不会自动连接用户添加的数据库。仅对显式授权的后台计划，独立调度进程可使用系统凭据建立连接。

通过快速查找打开「数据库血缘」「任务中心」「恢复演练」。任务终态和路径保存在本机，重启后可手动核对断点。仅分批迁移支持从已提交位置续传。

分批迁移默认关闭。分批提交会保留已写入的批次，重连后在「任务」核实断点再继续。原生工具需要本机安装可信的 MySQL 或 PostgreSQL 客户端，仅恢复本机登记的同引擎备份到独立非生产空库。续传支持整数及普通文本复合主键。定时备份需保存系统凭据。默认要求在线，退出后执行须另外授权并安装用户级调度任务。轮换采用可逆归档。原生恢复需要当前版本的结构与行数清单。详见 [0.4.5 操作与验证](17-workbench-045.md)。

## 构建和测试

本机验证使用 Go 1.27.4、Node.js 24、npm 和 macOS ARM64。使用本机桌面工具链与系统 WebView，无需单独安装 Wails CLI。

```sh
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
go test ./...
go vet ./...
```

macOS 还需 Xcode Command Line Tools。在项目根目录运行以下命令。脚本构建前端，嵌入本地资源，生成 .app 并进行本机临时签名。此包未经 Developer ID 签名和公证。

```sh
./scripts/build-macos.sh
./scripts/build-dmg.sh
open build/TablePilot.app
```

Windows x64 可使用 NSIS 安装器（本地 `build/TablePilot-0.5.0-Windows-x64-Setup.exe`），运行依赖 WebView2。安装器未签名，已在 macOS 上交叉编译并检查格式与 CRC，未在 Windows 实机验证。实机验证包（本地 `build/TablePilot-0.5.0-Windows-x64-Validation.zip`） 内附安装器、PowerShell 脚本与操作清单。重建需预先安装 NSIS 3、zip 和 unzip，运行 `./scripts/build-windows.sh`。Linux 未打包或实测。

### 测试范围

表格写入的三库集成测试可执行 `./scripts/test-databases.sh --native`，详见[测试环境和边界](03-editing.md#验证和维护)。

- 默认 Go 测试使用临时 SQLite 库，覆盖只读检查、光标分句、元数据、精度、分批、上限、取消、并发、断开重连与配置生命周期。前端测试覆盖排序、导出、重复列名和趋势聚合。
- 在有图形环境的 macOS 上可运行 `./scripts/smoke.sh`。它使用独立配置目录和带 smoke 标签的原生窗口，测试示例、表结构、新建 SQLite 连接、写入拦截与再次查询。脚本退出时恢复正常前端构建。不要和正式打包同时运行。
- 本次另外用回环地址上的独立 MySQL 8.4.13、PostgreSQL 17.12 和内嵌 SQLite 3.54.1 完成了联调。服务端使用一次性测试账号，成功路径使用本地非 TLS 连接，也测试了不受信任或未启用 TLS 的端点被拒绝。未测试受信任证书连接、系统凭证服务读写和外部生产环境。

## 代码入口

| 目录 | 职责 |
| --- | --- |
| [main.go](../main.go) | Wails 窗口、资源、服务注册与退出 |
| [internal/database](../internal/database/) | 原生驱动注册、方言、对象元数据、只读校验与结果编码 |
| [internal/desktop](../internal/desktop/) | 连接配置、凭证、异步任务、文件对话框 |
| [frontend/src](../frontend/src/) | Glacier 工作台、CodeMirror 6、分页结果表格与 Wails 绑定 |
| [docs](README.md) | 产品规划、技术架构及后续 JDBC 独立进程扩展方案 |

当前分块同步支持单列有符号整数主键。多跳 SSH 和 JDBC 运行时仍在后续计划中。
