# EggDone（蛋定 Todo）

EggDone 是一个轻量级、托盘常驻的 Todo 桌面应用。启动后不显示主窗口；点击系统托盘或菜单栏图标，会在图标附近打开面板，面板失去焦点后自动隐藏。

应用使用 [NSH](https://github.com/longbridge/nsh) 的原生 TSX 界面和 Rust 扩展构建，不需要 WebView2。数据保存在平台数据目录下的 `com.eggdone.desktop.nsh/eggdone.sqlite3`，可用 `EGGDONE_NSH_DATA_DIR` 指定其他目录；访问同一数据库的独立命令行见 [NSH_CLI.md](docs/NSH_CLI.md)。

## 当前发布

当前稳定版本是 [EggDone NSH 1.0.10](https://github.com/Raing5Days/EggDone/releases/tag/nsh-1.0.10)，基于 NSH 0.10.1，面向 Windows x64 提供单文件下载：[EggDone.exe](https://github.com/Raing5Days/EggDone/releases/download/nsh-1.0.10/EggDone.exe)。

本版本已完成 `pnpm release:check`、`90/90` NSH 测试和真实 Windows 拖拽验收。拖拽预览已移出虚拟化列表单元，原位置无效插入点和跨任务闪烁均已修复。Release 资产 SHA-256：`F4DD5BEB67B3316251276D9B5EE6E5986BD4AEB355FB93C5F52FD3CE1411AD40`。

## 功能

- 托盘显隐、全局快捷键（默认 `Ctrl + Shift + E`）、拖动窗口和窗口布局持久化
- 任务新增、编辑、完成、取消完成、置顶、删除与撤销、搜索和状态筛选
- 分组筛选、新建、改名、改色、排序、删除；新增任务自动归入当前分组
- 到期日期和时间、提醒、每天/工作日/每周/每月重复任务
- 批量选择、归档和清理已完成任务、拖动任务左侧手柄调整排序（带跟随指针的标题预览、有效目标行高亮和插入位置提示；原位置不显示无效落点）
- 任务备注支持 Markdown 链接点击打开；快捷输入（例如 `! #工作 明天 10:30 提前30分钟提醒 开会`）会预览解析结果
- 「笔记」视图：与任务共享分组，支持折叠列表、Markdown 编辑、粘贴图片和自动保存
- 外观：蛋黄、苔绿、雾蓝三种主题，各自支持浅色、深色和跟随系统；偏好保存在本机
- 设置页：字号、默认筛选、快捷键、窗口行为、JSON 导入导出、SQLite 快照备份，以及 AWS S3 / MinIO 任务与分组同步（密钥存入系统凭据库）
- 独立 `eggdone-cli`、本地 MCP 服务和可选的 loopback HTTP API，可在托盘进程退出时读写同一数据库。HTTP 服务默认关闭，需显式启动并使用 Bearer token
- 鸿蒙移动版可通过[华为应用市场](https://appgallery.huawei.com/app/detail?id=com.eggdone.todo&channelId=SHARE&source=appshare)获取，数据可与桌面端通过 S3 / MinIO 同步

## 任务与协作

需求、缺陷和后续工作统一在 [GitHub Issues](https://github.com/Raing5Days/EggDone/issues) 中跟踪。Kanban 不再纳入日常工作流。开始工作前先搜索现有 Issue，并结合最新评论、关联 PR 和当前实现确认范围。

- Issue 记录目标、范围、验收标准、依赖和待确认事项，大任务可拆为相互关联的子 Issue。
- 进度使用 GitHub 原生 Status，常规流程为 `Backlog → Todo → In progress → In review → Done`。标签用于分类，负责人和交付版本分别使用 Assignee 与 Milestone。
- 开发和交接进度记录在对应 Issue 中，包含关联提交或 PR、实际检查结果、剩余事项和阻塞原因。
- 完整解决目标的 PR 使用 `Closes #编号`，部分实现使用 `Refs #编号`。验收完成且改动进入目标分支后关闭 Issue，发布后补充 Release 链接。
- 决定不实施或确认为重复的任务，说明原因后使用 `Not planned` 或 `Duplicate`，重复任务需关联保留的 Issue。暂缓任务保留在 `Backlog`。

可从仓库根目录查询任务，随后用具体编号替换 `$issueNumber` 的值。

```powershell
gh issue list --repo Raing5Days/EggDone --state open
$issueNumber = 9
gh issue view $issueNumber --repo Raing5Days/EggDone --comments
```

完整的协作规则和开发约定见 [AGENTS.md](AGENTS.md#任务管理与-issue-工作流)。任务状态以 GitHub Issue 为准，文档维护长期约定和使用说明。

## 开发

需要 Node.js 20+、pnpm 10+ 和 Rust stable。Windows x64 首次运行会自动下载并校验 NSH 0.10.1 与 huacnlee cargo 到 `node_modules/.eggdone-cargo/`；其他平台需自行将对应版本的 `nsh` 和 `cargo` 加入 PATH。

```powershell
pnpm nsh:dev
```

常用命令：

```powershell
pnpm nsh:check      # 检查原生扩展和 TSX
pnpm nsh:test       # 在临时数据库运行无界面测试
pnpm nsh:build      # 构建 QuickJS 应用包
pnpm nsh:exe         # 生成单文件 package/nsh/EggDone.exe（需 Windows SDK）
pnpm core:check      # 检查 eggdone-core 的格式和测试
pnpm cli:build       # 构建 eggdone-cli.exe，包含 CLI、MCP 和 HTTP 三种入口
pnpm release:check   # 发布前检查核心、CLI 和 NSH
pnpm release:package # Windows x64 构建并打包 EggDone.exe 与 eggdone-cli.exe
```

`pnpm nsh:exe` 生成单文件 `package/nsh/EggDone.exe`，只需分发这个文件。首次启动会在 `%LOCALAPPDATA%\com.eggdone.desktop.nsh\images` 缓存图标。请先从托盘退出开发版，以免同时占用快捷键。

`pnpm release:package` 会先执行 `release:check`，然后构建 `EggDone.exe` 和包含 CLI、MCP、HTTP 入口的 `eggdone-cli.exe`，生成以下发布产物：

```text
package/EggDone-1.0.10-windows-x64/
├─ EggDone.exe
├─ eggdone-cli.exe
├─ NSH_CLI.md
├─ README.md
├─ LICENSE
├─ SHA256SUMS.txt
└─ RELEASE-MANIFEST.json
package/EggDone-1.0.10-windows-x64.zip
```

桌面应用和本地服务是两个独立进程，共享同一应用数据目录和 SQLite 数据库。只使用桌面应用时分发 `EggDone.exe` 即可，需要命令行、MCP 或 HTTP 控制时同时分发 `eggdone-cli.exe`。HTTP 服务默认关闭，第三方程序需要显式执行 `eggdone-cli.exe http` 并使用 Bearer token。发布包中的 `NSH_CLI.md` 包含 CLI、MCP 和 HTTP 的调用说明。

### 代码结构

- `nsh/`：NSH 应用界面与测试，主入口 `nsh/App.tsx`、`nsh/Panel.tsx`
- `nsh/ext/eggdone-native/`：NSH 原生扩展（SQLite 任务接口、桌面集成、同步、备份）
- `eggdone-core/`：界面无关的 Rust 核心和 `eggdone-cli`
- `scripts/`：NSH 工具链包装、单文件构建与 CLI 构建脚本
- `docs/NSH_CLI.md`：命令行与 MCP 协议说明

项目当前只维护 NSH 原生 TSX + Rust 扩展架构；旧的 Svelte/Tauri 桌面壳已从当前主线移除。

## 许可

MIT
