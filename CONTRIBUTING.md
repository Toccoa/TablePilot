# 参与 TablePilot

欢迎用中文或英文提交问题和改进。涉及数据丢失、权限绕过或凭据的内容，请先阅读 [安全报告流程](SECURITY.md)。

## 开发和验证

安装 go.mod 指定的版本、Node.js 24、npm 和平台构建工具。macOS 使用 Xcode Command Line Tools。Windows 安装器构建需要 NSIS 3 和 zip、unzip，可在 macOS 或 Linux 交叉构建。

```bash
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
go vet ./...
go test -race -timeout 3m ./...
```

Go 桌面入口需要生成后的前端资源。仅测试数据库和服务层时可运行 go test ./internal/...。有 Docker 的开发环境可运行 ./scripts/test-databases.sh，脚本使用临时实例和本地回环端口。不要指向真实业务库。./scripts/smoke.sh 在 macOS 执行原生 UI 冒烟场景。持续压测需要显式启动，常规 CI 不执行长测。

## 提交 Pull Request

1. 写清楚预期行为、实际行为，以及影响的操作和数据库方言。UI 变更可以附无敏感信息的截图。
2. 给行为修复附最小复现和回归测试，说明已测平台。关注取消、清理、只读边界和错库写入风险。
3. 提交范围保持集中。不要提交本地配置、测试数据库、原始日志、编译产物或私钥。
4. 镜像、依赖或资源升级时，更新锁文件和第三方声明，并注明许可证变化。

## 维护者打包

在干净源码树执行 ./scripts/package-candidate.sh 后核对 SHA-256 文件。单独保留测试候选的附件和来源提交。GitHub 工作流只接受与应用版本匹配、同时包含发布说明的 vX.Y.Z-rc.N 标签，将附件校验完成后发布为 prerelease。正式签名、公证、Windows 实机和长稳验收应分别记录。
