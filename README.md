# EggDone（蛋定 Todo）

EggDone 是一个轻量级、托盘常驻的 Todo 桌面应用。启动后不显示主窗口；点击系统托盘或菜单栏图标，会在图标附近打开面板，面板失去焦点后自动隐藏。

应用使用 [NSH](https://github.com/longbridge/nsh) 的原生 TSX 界面和 Rust 扩展构建，不需要 WebView2。数据保存在平台数据目录下的 `com.eggdone.desktop.nsh/eggdone.sqlite3`，可用 `EGGDONE_NSH_DATA_DIR` 指定其他目录；访问同一数据库的独立命令行见 [NSH_CLI.md](docs/NSH_CLI.md)。

## 当前发布

当前公开稳定版本是 [EggDone NSH 1.0.15](https://github.com/Raing5Days/EggDone/releases/tag/nsh-1.0.15)，基于 NSH 0.11.0。Windows x64 提供目录 ZIP、可选择安装路径的安装器和设置页手动更新。CLI、MCP、HTTP 入口继续通过独立工具 ZIP 发布。

本版本已通过 `pnpm release:check`，其中 NSH 测试为 `90/90`。更新归档的 SHA-256 和大小记录在签名更新清单 `latest.json` 中，CLI 工具包另含逐文件校验清单。

## 功能

- 托盘显隐、全局快捷键（默认 `Ctrl + Shift + E`）、拖动窗口和窗口布局持久化
- 任务新增、编辑、完成、取消完成、置顶、删除与撤销、搜索和状态筛选
- 分组筛选、新建、改名、改色、排序、删除；新增任务自动归入当前分组。删除分组后，原有任务和笔记会移到未分组，撤销删除时也不会恢复已删除的分组
- 到期日期和时间、提醒、每天/工作日/每周/每月重复任务。重复任务按目标日期的本地时间换算；每月重复在短月临时取月底，例如 1 月 31 日 → 2 月 28 日 → 3 月 31 日
- 批量选择、归档和清理已完成任务、拖动任务左侧手柄调整排序（带跟随指针的标题预览、有效目标行高亮和插入位置提示；原位置不显示无效落点）
- 任务备注支持 Markdown 链接点击打开；快捷输入（例如 `! #工作 明天 10:30 提前30分钟提醒 开会`）会预览解析结果
- 「笔记」视图：与任务共享分组，支持折叠列表、Markdown 编辑、粘贴图片、自动保存，以及「超展开」独立笔记窗口（左列表右画布、可折叠侧边栏、独立窗口位置记忆与关闭前自动保存保护）。切换笔记、分组或标签页需要收起编辑器时，会先保存草稿；保存失败会保留编辑器并提示重试。网页预览仅接受公网 HTTP(S) 的 HTML 或 XHTML 页面，重定向也遵循此限制
- 外观：蛋黄、苔绿、雾蓝三种主题，各自支持浅色、深色和跟随系统；偏好保存在本机
- 设置页：字号、默认筛选、快捷键、窗口行为、JSON 导入导出（仅任务和分组）、SQLite 快照备份（含笔记）
- 独立 `eggdone-cli`、本地 MCP 服务和可选的 loopback HTTP API，可在托盘进程退出时读写同一数据库。HTTP 服务默认关闭，需显式启动并使用 Bearer token
- 鸿蒙移动版可通过[华为应用市场](https://appgallery.huawei.com/app/detail?id=com.eggdone.todo&channelId=SHARE&source=appshare)获取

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

需要 Node.js 20+、pnpm 10+ 和 Rust stable。Windows x64 首次运行会自动下载并校验 NSH 0.11.0 与 huacnlee cargo 到 `node_modules/.eggdone-cargo/`；其他平台需自行将对应版本的 `nsh` 和 `cargo` 加入 PATH。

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
pnpm release:package # 构建 NSH 桌面目录包、安装器、更新归档和独立 CLI ZIP
```

`pnpm nsh:exe` 仍用于开发期生成单文件 `package/nsh/EggDone.exe`，不作为后续桌面版唯一发行物。首次启动会在 `%LOCALAPPDATA%\com.eggdone.desktop.nsh\images` 缓存图标。请先从托盘退出开发版，以免同时占用快捷键。

`pnpm release:package` 在 `release:check` 前先比较版本。请先同步标签（`git fetch --tags`）：基线取本地版本号最高的稳定标签 `nsh-X.Y.Z` 中的 `nsh/nsh.json`，不含预发布标签。无 `.git` 的导出目录必须通过 `EGGDONE_RELEASE_BASE` 指向从上一稳定标签导出的同一文件（UTF-8）。`package.json` 与 `nsh/nsh.json` 的版本须相同且高于基线，`build` 须为递增的正安全整数。缺少有效基线或未递增会直接停止，不自动改版本。重打未发布候选仍与上一稳定版比较；仅重试上传时复用已验证的产物。

预检通过后，脚本执行 `release:check`，再构建 NSH 官方 Windows 目录包、安装器、桌面更新归档和 CLI 工具 ZIP。运行前需要仓库外的 updater 私钥。私钥默认位于 `%LOCALAPPDATA%\EggDone\release-keys\update.secret`，也可通过 `EGGDONE_UPDATE_KEY` 指定。可用 `EGGDONE_RELEASE_NOTES` 提供本次发布说明。安装器 EXE 需要 Inno Setup 6 的 `ISCC.exe`。若未安装，脚本会输出完整桌面 ZIP、updater 归档和 CLI ZIP，并跳过安装器 EXE。输出包括：

```text
package/EggDone-<版本>-windows-x64/
├─ EggDone.exe
├─ latest.json
├─ latest.json.sig
└─ nsh/
   ├─ app.json
   ├─ bundle.nshc
   ├─ assets/
   └─ runtime/ 等 NSH 资源
package/EggDone-<版本>-windows-x64.zip
package/EggDone-<版本>-windows-x64-setup.exe
package/EggDone-<版本>-windows-x86_64.zip
package/EggDone-CLI-<版本>-windows-x64.zip
package/latest.json
package/latest.json.sig
```

安装器会显示目标目录页，首次安装可以选择路径。升级时会预填现有安装目录，用户仍可调整。NSH updater 会在应用现有目录中更新。请使用独立的应用目录，例如 `D:\EggDone\App`，避免把源码仓库、备份或其他个人文件放在安装目录内，更新时该目录的应用内容会被替换。目录 ZIP 可自行解压运行。

签名生成后，脚本用 `nsh/nsh.json` 中受信任的 Ed25519 公钥验签，再核对应用 ID、版本、`windows-x86_64` 固定下载 URL、归档字节数和 SHA-256。NSH 0.11.0 的签名输入是 ASCII `nsh-updater-manifest`、一个 NUL 字节及 `latest.json` 原始字节（升级已验证兼容）；升级 NSH 时需复核协议。验证失败时脚本返回非零，保留临时文件并打印复验命令，不复制正式产物。

在对应版本的源码根目录运行 `node scripts/release-package.mjs --verify <清单目录> [更新归档路径]` 可离线复验，无需私钥或重编。默认读取同目录下的 `latest.json`、`latest.json.sig` 和 `EggDone-<版本>-windows-x86_64.zip`。例如本地打包后运行 `node scripts/release-package.mjs --verify package`。离线测试使用 `node --test scripts/release-checks.test.mjs`。

`release:package` 完成本地打包后，仍需发布 GitHub Release 才能提供在线更新。先创建 `nsh-<版本>` 草稿 Release，将 `latest.json`、`latest.json.sig`、桌面更新归档、桌面 ZIP 和 CLI ZIP 分别上传为顶层附件，安装器生成后也一并上传。核对附件齐全后再公开发布，并将该稳定版本设为 GitHub Latest。

应用从 `https://github.com/Raing5Days/EggDone/releases/latest/download/latest.json` 及同目录的签名读取更新信息，清单内的归档 URL 固定指向 `releases/download/nsh-<版本>/`。发布后需验证清单和签名返回 HTTP 200，并把这两个文件和清单指定的更新归档下载到独立目录，对该目录执行同一 `--verify` 命令。只有本地清单或 ZIP 内含有清单时，线上更新入口仍不可用。

设置页检查更新时，按钮显示“正在检查…”并禁用，离开设置后再进入也保留该状态。已是最新版本时在卡片内显示当前版本，不再弹出系统提示；发现新版本时显示版本号并打开 NSH 原生更新窗口。Windows 上已有官方更新窗口时，再次点击会尝试聚焦该窗口，下载和安装继续在原窗口进行。

桌面应用和本地服务是两个独立进程，共享同一应用数据目录和 SQLite 数据库。需要命令行、MCP 或 HTTP 控制时分发独立的 CLI 工具 ZIP。HTTP 服务默认关闭，第三方程序需要显式执行 `eggdone-cli.exe http` 并使用 Bearer token。工具 ZIP 中的 `NSH_CLI.md` 包含三种入口的调用说明。

### 代码结构

- `nsh/`：NSH 应用界面与测试，主入口 `nsh/App.tsx`、`nsh/Panel.tsx`
- `nsh/ext/eggdone-native/`：NSH 原生扩展（SQLite 任务接口、桌面集成、导入导出、备份）
- `eggdone-core/`：界面无关的 Rust 核心和 `eggdone-cli`
- `scripts/`：NSH 工具链包装、单文件构建、CLI 构建与多发行物打包脚本
- `docs/NSH_CLI.md`：命令行与 MCP 协议说明

项目当前只维护 NSH 原生 TSX + Rust 扩展架构；旧的 Svelte/Tauri 桌面壳已从当前主线移除。

## 许可

MIT
