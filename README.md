# TablePilot

**面向开发者和数据库专业用户的本地桌面工作台。**

[English](README.en.md) · [下载测试候选](https://github.com/Toccoa/TablePilot/releases/tag/v0.5.1-rc.3) · [使用指南](docs/19-workbench-050.md) · [路线与设计](docs/README.md) · [参与贡献](CONTRIBUTING.md)

TablePilot 支持 MySQL、PostgreSQL 和 SQLite。用同一个工作台写 SQL、查看对象和执行计划、编辑表数据、迁移结构，并检查导出和备份任务。应用基于 Go、Wails v3、React 和 CodeMirror，新构建首次启动进入空工作区，添加连接后即可使用。

![TablePilot 数据工作台与 SQL 查询结果](docs/images/workbench.png)

## 主要能力

| 工作 | 可以做什么 |
| --- | --- |
| 查询与编辑 | 多窗口、分屏、项目 SQL 文件、方言检查、字段跳转、跨文件重构、结果区域复制 |
| 表数据 | 分页、高级筛选、多列排序、批量编辑、SQL 预览与手动事务 |
| 库结构 | 对象浏览、ER 图、数据库级血缘、结构快照、跨实例比较和迁移预览 |
| 分析与大结果 | 执行计划历史、磁盘缓存、全局排序筛选和流式导出 |
| 数据保护 | 后台任务、分块迁移续传、备份保留和恢复演练 |

## 下载 v0.5.1-rc.3

在 [GitHub 预发布页](https://github.com/Toccoa/TablePilot/releases/tag/v0.5.1-rc.3) 选择与你的系统匹配的附件，并核对随包提供的 SHA-256。

| 平台 | 附件 | 验证范围 |
| --- | --- | --- |
| macOS Apple Silicon | DMG 或 ZIP | 包校验与本地临时签名。未做 Developer ID 签名和公证，旧版 macOS 兼容性待核实。 |
| Windows 10 / 11 x64 | Setup.exe，或包含同一安装器和实机脚本的 Validation.zip | 需预装 WebView2。已做交叉编译和静态校验，待 Windows 实机验证。 |

当前为测试候选。请先连接可丢弃的测试库。保持系统安全策略开启。Intel Mac、Windows ARM64 和 Linux 暂无经验证的附件。完整说明见 [候选版发布说明](docs/releases/v0.5.1-rc.3.md)、[正式发布前已知问题](docs/releases/v0.5.1-known-issues.md)、[Windows 实机验收手册](docs/releases/v0.5.1-windows-acceptance.md) 和 [结果记录模板](scripts/windows/acceptance-record.template.md)。

## 从源码构建

需要 go.mod 指定的 Go 版本、Node.js 24 和 npm。macOS 另需 Xcode Command Line Tools。运行构建前先安装锁定的前端依赖。

```bash
npm --prefix frontend ci
./scripts/build-macos.sh
```

在 Apple Silicon Mac 安装 NSIS 3 后运行 ./scripts/package-candidate.sh，可生成两平台的候选安装包和校验文件。只生成 Windows x64 安装器和实机验证包可用 ./scripts/build-windows.sh。输出位于 build/。详见[贡献指南](CONTRIBUTING.md)。

## 数据保护与项目维护

- 普通查询默认只读。写入、迁移和恢复会显示目标和确认步骤。操作生产数据前，使用最小权限连接并在隔离库演练。
- 连接密码使用系统凭据库。公开问题前请移除连接信息、查询返回值、路径、备份和业务数据。
- [更新日志](CHANGELOG.md) · [安全报告](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [MIT 许可证](LICENSE) · [第三方声明](THIRD-PARTY-NOTICES.txt)
