# TablePilot

[中文](README.md) · [Test candidate](https://github.com/Toccoa/TablePilot/releases/tag/v0.5.1-rc.3) · [Contributing](CONTRIBUTING.md)

TablePilot is a local desktop workbench for MySQL, PostgreSQL, and SQLite. It combines a multi-window SQL editor, editable result grids, schema comparison, database lineage, and a task center for migration, export, and recovery. New builds open an empty workspace. Add a database connection or open an existing SQLite file to get started.

![TablePilot query workspace](docs/images/workbench.png)

The current candidate offers a DMG and ZIP for Apple Silicon and a Windows x64 installer with a separate verification kit. Check the SHA-256 manifest before running a package. The macOS package is ad hoc signed and has no notarization. The Windows package requires WebView2 and is unsigned. Windows 10/11 testing on real hardware is still pending. Use test databases for evaluation. The interface and long-form guides are primarily in Chinese.

Build on macOS with the Go version in go.mod, Node.js 24, npm, and Xcode Command Line Tools. Run npm --prefix frontend ci, then ./scripts/build-macos.sh. NSIS 3 is required to build the Windows installer.

[Release notes](docs/releases/v0.5.1-rc.3.md) · [Security policy](SECURITY.md) · [MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
