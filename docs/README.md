# TablePilot 文档

[0.5.1 性能诊断、长测与兼容性说明](22-stability-051.md) · [双窗口超时修复与短测](23-delivery-051.md) · [后端尾延迟与读取优化](24-tail-051.md) · [资源竞争短测与导出优化](25-pressure-051.md) · [前台查询与后台调度](26-workload-051.md) · [后台恢复与发布验证](27-resume-051.md) · [后台优先级与极端 CPU 复测](28-priority-051.md) · [前台查询让步与发布剩余项](29-foreground-051.md) · [macOS 查询阶段对照短测](30-query-phases-051.md) · [结果拉取延迟复测](31-result-pull-051.md) · [原生回传与备份阶段复测](32-native-reply-backup-051.md) · [结果重取与备份长尾复测](33-query-replay-051.md)

[v0.5.1-rc.3 发布说明](releases/v0.5.1-rc.3.md) · [正式发布前验收清单](releases/v0.5.1-release-checklist.md) · [正式发布剩余事项总表](releases/v0.5.1-remaining-work.md) · [正式发布前已知问题](releases/v0.5.1-known-issues.md) · [Windows 实机验收手册](releases/v0.5.1-windows-acceptance.md) · [结果记录模板](../scripts/windows/acceptance-record.template.md) · [使用速查](quick-reference.md) · [Windows 实机验证](../scripts/windows/validation.txt)

[0.5.0 最终压测报告与发布评估](21-release-050.md)

**功能规划与历史报告保留编写时的版本范围。当前交付见[项目首页](../README.md)。

[0.5.0 数据库血缘、任务与恢复演练](19-workbench-050.md) · [24 小时负载测试说明](20-endurance-050.md)

[0.4.5 血缘图、重构回滚、导出与后台备份](17-workbench-045.md) · [持续负载及桌面实测](18-stability-045.md)

[0.4.4 递归血缘、批量另存、外部排序与定时备份](15-workbench-044.md) · [千万行整机报告](16-machine-044.md) · [0.4.3 跨文件重构、迁移任务、原生备份和千万行实测](13-workbench-043.md) · [千万行压测报告](14-ten-million-043.md) · [0.4.2 重构、数据保护、迁移审计与实测](12-workbench-042.md) · [0.4.1 编辑器、项目、迁移和缓存](11-workbench-041.md) · [0.4.0 项目、编辑、计划、结构版本与缓存](10-workbench-040.md) · [0.3.2 脚本、结果、依赖与发布](09-atelier-032.md) · [0.3.1 多窗口、布局、编辑器与实测](08-workspace-031.md) · [0.3.0 关系图、对象、分块与监控](07-workbench-030.md) · [0.2.3 脚本、结构、同步与分析](06-workbench.md) · [0.2.2 补全、设计、隧道与传输](05-studio.md) · [0.2.1 控制台、分页与批量录入](04-console-and-import.md) · [0.2 已实现的表格编辑与事务](03-editing.md) · [本机构建与测试](../README.md)

TablePilot 是一款本地优先的跨平台数据库桌面客户端。希望开发者能在同一个工作台里找到对象、写查询、检查结果、修改数据，并随时清楚自己正在操作哪套环境。

| 阅读入口 | 关注的问题 |
| --- | --- |
| [产品设计方案](01-product-design.md) | 用户怎样完成任务，页面怎么组织，哪些操作要保护，怎样验收 |
| [技术架构方案](02-technical-architecture.md) | 会话和事务如何隔离，大结果如何传输，怎样增加驱动，如何测试和发布 |
| [版本范围与验收索引](#roadmap) | 哪个版本交付什么，需求落在哪个模块，什么条件下可以进入下一阶段 |

### 按评审主题阅读

| 评审主题 | 产品视角 | 技术视角 |
| --- | --- | --- |
| 界面是否足够简洁，专业用户操作要几步 | [工作台线框与交互](01-product-design.md#workbench) · [任务流程](01-product-design.md#flows) | [组件选型和架构图](02-technical-architecture.md#decisions) |
| 查询、修改和回滚是否可靠 | [功能规格 P01–P10](01-product-design.md#features) | [会话状态](02-technical-architecture.md#sessions) · [查询时序](02-technical-architecture.md#query) · [变更提交](02-technical-architecture.md#editing) |
| 如何覆盖更多数据库并保留商业化空间 | [免费个人版边界](01-product-design.md#personal) | [驱动接口](02-technical-architecture.md#drivers) · [JDBC 扩展](02-technical-architecture.md#jdbc) |
| 首个版本如何验收 | [验收用例 A01–A14](01-product-design.md#acceptance) | [原型与性能预算](02-technical-architecture.md#spikes) · [测试和发布](02-technical-architecture.md#testing) |

## 决策记录

| 状态 | 决策 | 影响 |
| --- | --- | --- |
| 已确定 | 先做免费个人版，保留后续商业化空间 | 不先建订阅、计费和团队后台。免费与源码授权分别决策 |
| 已确定 | 使用 Go + Wails + React，预留 JDBC | 主程序通过 Go 驱动直连，JVM 不成为个人版安装前提 |
| 已确定 | 兼顾简洁美观与专业操作效率 | 常用动作可见，快捷键、命令面板与菜单调用同一操作，复杂参数按需展开 |
| 已确定 | 跨平台，覆盖 MySQL 和其他常见数据源 | 保持统一工作台，SQL、键值、文档和搜索分别设计操作方式 |
| 评审建议 | 产品暂名 TablePilot，无需登录，本地保存工作空间 | 名称、开源策略、付费边界和发布时间均未定案 |
| 待原型验证 | Wails 具体版本、编辑器、表格、驱动版本及资源预算 | 先用真实数据库和原生窗口测量，再冻结依赖和兼容范围 |

<a id="roadmap"></a>
## 版本范围与验收索引

两份方案共用此表。版本号表示交付顺序，不代表工期。**v0.1 是可试用的查询版，v1.0 是首个正式个人版**。每版包含前一版已验收的能力，后续版本只列新增内容。需求编号用于串联页面、代码和测试。

| 版本 | 新增范围 | 退出条件 |
| --- | --- | --- |
| 原型验证 | 原生窗口、一个真实 MySQL 库、SQL 编辑器、结果表格、驱动接口 | 三端跑通输入、查询、取消、复制；拿到首屏、内存、滚动和打包记录。详见[验证计划](02-technical-architecture.md#spikes) |
| v0.1 查询版 | P01–P04、P06、P07 的基础能力。MySQL、PostgreSQL、SQLite | 无账号完成连接、找表、查询、复制与受限导出。只开放受支持的查询，无法确认只读时阻止执行。通过 A01–A05、A10 的基础用例 |
| v0.2 编辑版 | P01–P07 的进阶能力。SSH、脚本、写 SQL、事务、表格变更、CSV 导入 | 同一窗口可独立操作两套环境，写入冲突、回滚、异常断连可验证。补齐 A01–A10 |
| v0.3 多数据源版 | P08。MariaDB、Redis、MongoDB、Elasticsearch、OpenSearch | 每种新增数据源完成一条专属工作流，记录实测版本和功能差异。通过 A11 |
| v0.5 管理版 | P09。表设计、索引、DDL 差异、执行计划、会话查看 | MySQL 与 PostgreSQL 各跑通一次结构变更预览和计划分析。通过 A12 |
| v0.8 智能辅助候选 | P10。用户主动配置模型后可用 | 通过 A13 的数据范围和写入隔离测试才可发布。未通过则整体延后，不阻塞核心版 |
| v1.0 正式个人版 | 三端安装、升级、恢复、兼容性与性能收敛 | A01–A12、A14 全部通过；如发布 P10 则 A13 也必须通过。发布已验证的数据库与系统清单 |
| 后续候选 | 企业及分析型数据库、JDBC 扩展、结构同步、跨源任务模板、协作 | 根据真实需求和驱动验证逐项立项，不预设收费方式 |

### 范围变更规则

- 改变版本或验收门槛时先改本表，再同步两份方案中的需求编号、驱动能力和测试用例。
- 新增数据库必须写明实测版本、支持的认证方式、查询与写入范围、取消语义和已知限制。“能建立连接”只算连通性验证。
- 评审时优先确认三件事：查询版的只读范围是否合适、首批平台与数据库版本是否覆盖使用场景、专业表格是否达到日常替代要求。
