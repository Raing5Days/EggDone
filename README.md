# EggDone（蛋定 Todo）

![Screenshot](./docs/Screenshot.png)

EggDone 是一个轻量级、跨平台、托盘常驻的 Todo 桌面应用。应用启动后不显示普通主窗口；点击系统托盘或菜单栏图标，会在图标附近打开 Todo 面板。面板失去焦点后自动隐藏。

项目中的「拖拖蛋」是原创吉祥物：慵懒蛋黄角色配合任务勾选牌。

## NSH 桌面预览版

`nsh/` 使用 [NSH](https://github.com/longbridge/nsh) 的原生 TSX 界面和 Rust 扩展。它与 Tauri 版共用 `eggdone-core/` 的 SQLite 迁移、日期换算和任务操作。主入口 `pnpm tauri dev` 保留完整功能。

NSH 支持托盘显隐、创建、编辑、完成与取消完成、置顶、删除与撤销、搜索和状态筛选。点击分组栏展开局部下拉菜单，可切换或新建分组。点击组名旁的「•••」，下拉菜单顶部会显示当前管理的分组，可改名、改色、调整顺序或删除。点击「完成」返回分组筛选。选中分组后新增的任务自动归入该组。点击任务行的分组标签即可就地选择目标分组。点击菜单外或按 Esc 收起菜单。删除分组会保留任务并将其移至未分组。

任务行右侧的三个图标依次为时钟、图钉和垃圾桶。点击时钟展开本地日历，金色描边标出今天，黄色底标出所选日期。可直接选择日期或点击「今天」「明天」，按 24 小时制分别输入小时和分钟，保存后预计完成时间显示在任务标题下方。普通任务可清除时间，重复任务须保留到期时间。可选择系统提醒、稍后提醒及每天、工作日、每周或每月重复。Windows 下托盘进程运行时每 15 秒检查提醒，通知支持定位任务、延后 10 分钟或 1 小时。点击图钉切换置顶，点击垃圾桶删除后可撤销。

在任务备注中按 Enter 换行，点击「保存」后可在列表直接点击 `[文字](https://example.org)` 或 HTTP(S) 网址，用默认浏览器打开。点击标题可继续编辑原文。长备注可在卡片内展开或收起。

「今天」包含今天到期和已经逾期的未完成任务，托盘菜单最多预览 3 条。点击标题编辑备注和重要程度，拖动标题可在置顶和完成状态相同的任务间排序。按 `Ctrl+F` 搜索标题和备注，在非输入状态用上下方向键选择、空格切换完成、回车编辑。筛选栏右侧的「⋯」可进入批量选择模式，支持完成、移动和删除，也可确认归档或清空所有分组的已完成任务。

快捷输入示例 `! #工作 明天 10:30 提前30分钟提醒 开会`。输入时会预览识别结果，点击「用原文」可跳过解析。`#工作` 匹配已有分组，未知分组保留在标题中。只写日期时按本地时间 18:00 到期。设置底部列出示例。运行 `pnpm cli:build` 可生成独立的 [eggdone-cli 和本地 MCP 服务](docs/NSH_CLI.md)，即使托盘进程退出也能读写同一数据库。同步和系统通知需要托盘运行。

拖动顶部标题可移动窗口，拖动边缘或四角可调整大小。快捷键、托盘和重启后均使用上次布局，设置中可恢复默认。Windows 登录启动需使用本地可执行程序及持久的应用包，开发服务器模式不可开启。设置中的「数据与备份」支持预览后按 UUID 合并任务与分组 JSON、导出 JSON 和生成 SQLite 快照，输出到下载目录，不可用时使用文档目录。备份文件可能包含隐私数据，请妥善保管。

NSH 启动后，按 `Ctrl + Shift + E` 显示面板，再按一次隐藏。在「设置 → 显示 / 隐藏面板快捷键」可关闭或启用快捷键。点击当前快捷键，直接按下新组合键后点击「应用」。按 Esc 可取消录入，也可点击「恢复默认」。支持 Ctrl、Shift、Alt 搭配字母、数字或 F1–F12。修改立即生效并保存在本机，新组合注册失败时保留原快捷键。

设置页还提供字号、默认筛选（全部、待办、已完成、上次）和 AWS S3 / MinIO 同步。AWS 可留空 Endpoint，MinIO 填完整服务地址并按服务端配置选择路径式访问。HTTP 需显式确认风险。填入区域、存储桶、对象路径和两项密钥后保存配置，再测试连接。密钥保存在系统凭据库，删除凭据会同时禁用同步。

启用同步后，托盘启动时会合并任务和分组，本地变更在最后一次操作 4 秒后同步，面板重新获得焦点及保持前台期间每 60 秒检查远端 ETag。也可点击「立即同步」。NSH 仅访问指定的任务对象（新数据库默认 `eggdone/todos.json`），使用与 Tauri 相同的 UUID 合并和条件写入规则，不读写便签及附件对象。使用与正式版相同的存储桶和对象路径会双向合并两端的任务与分组。

预览版默认在平台数据目录下的 `com.eggdone.desktop.nsh/eggdone.sqlite3` 保存数据，与正式版本地数据库隔离。可用 `EGGDONE_NSH_DATA_DIR` 指定测试目录。

在 Windows x64 安装下文的开发依赖后，从仓库根目录执行以下命令。

```powershell
rustup toolchain install 1.100.1 --profile minimal
pnpm install
pnpm nsh:dev
```

首次执行会下载 NSH 0.8.1 和 [huacnlee/cargo](https://huacnlee.github.io/cargo/) 0.103.0-2，校验 SHA-256 后解压到 `node_modules/.eggdone-cargo/`。脚本仅修改子进程环境，关闭分支自动更新，保留系统 Cargo。其他平台需自行将对应版本的 `nsh` 和 `cargo` 加入 PATH。

- `pnpm nsh:check` 检查原生扩展和 TSX，`pnpm nsh:test` 在临时数据库中运行无界面交互测试，`pnpm nsh:build` 构建 QuickJS 应用包。
- Windows x64 安装 Windows SDK 后，运行 `pnpm nsh:exe` 生成单文件 `package/nsh/EggDone.exe`。只需分发这个文件。首次启动会在 `%LOCALAPPDATA%\com.eggdone.desktop.nsh\images` 缓存图标，任务继续使用本机 NSH 数据库。请先从托盘退出开发版，以免同时占用快捷键。双击后从托盘或用 `Ctrl+Shift+E` 打开面板。
- `pnpm cargo:fast test --manifest-path eggdone-core/Cargo.toml` 使用同一 Cargo 分支测试共享核心。将路径换成 `src-tauri/Cargo.toml` 可测试 Tauri 后端。
- 该分支把中间产物放在用户 Cargo 目录的 `targets/` 下，按依赖版本、特性与编译配置复用，并自动清理过期缓存。它会忽略 `--target-dir` 和 `CARGO_TARGET_DIR`。首次构建原生宿主仍需编译依赖，调试 TSX 时保持 `pnpm nsh:dev` 运行即可热更新。

## 鸿蒙移动版

EggDone 同时提供**纯血鸿蒙（HarmonyOS NEXT）**移动版本，支持手机和平板，数据可与桌面端通过 S3 / MinIO 同步互通。

![HarmonyOS Screenshot](./docs/screenshot-hm.jpg)

- **华为应用市场**：[点击下载](https://appgallery.huawei.com/app/detail?id=com.eggdone.todo&channelId=SHARE&source=appshare)

## MVP 功能

- 托盘常驻，启动时隐藏面板
- 左键点击托盘图标打开或隐藏面板（Linux 通过 StatusNotifierItem 协议的 Activate 实现）
- 托盘右键菜单：打开/隐藏、新增任务、今天任务、关于、退出
- 快速新增、行内编辑、完成和取消完成 Todo
- 可为任务添加简短纯文本备注
- 快速新增可识别“今天”“明天”“周五”“明天 10:00”和已有分组 `#工作` 等轻量语法
- 按标题即时搜索，可隐藏已完成任务并置顶重要任务
- 支持单层分组筛选、新建、重命名、预设色、排序、删除、任务移动和拖动到分组
- 可为任务设置具体到期时间，支持今天、明天、下周、自定义日期、常用时刻和清除
- 可为到期任务设置系统提醒：不提醒、当天 9:00、提前一天 9:00、指定时间
- Windows 下点击系统提醒会打开面板并定位任务，提醒通知提供“稍后 10 分钟”和“今天晚些时候”按钮
- 支持每天、每周、每月和工作日重复任务，完成后按原时刻生成下一次实例
- 重复任务编辑标题、备注、到期时间和分组时可选择“仅此任务”或“后续任务”
- 重复任务可在删除时选择“删除本次”或“删除整个重复”
- 可在任务菜单中将已有提醒推迟到“稍后 10 分钟”或“今天晚些时候”
- 支持“全部 / 今天”视图切换，今天视图包含今日到期和逾期未完成任务
- 可在设置中选择启动默认视图：记住上次、全部或今天
- 托盘提示显示未完成数量和今天/逾期任务数量
- 托盘右键菜单可预览最多 3 条今天/逾期未完成任务
- 拖动排序、清除已完成、软删除及 5 秒撤销
- 支持简单键盘导航：上下选择任务、空格完成、Enter 编辑
- 支持批量选择任务后完成、移动分组和删除
- 支持归档已完成任务，减少日常列表长度且保留同步/导出记录
- 包含分组、任务和便签的 JSON 导入导出、UUID 合并和 SQLite 手动备份
- 可配置 AWS S3、MinIO 和其他 S3 兼容存储
- Access Key 和 Secret Key 保存到系统凭据库
- 支持分别下载、合并并上传任务与便签，同步写入使用 ETag 冲突保护
- 启动和窗口回到前台时自动同步，前台每 60 秒检查 ETag，本地修改后 4 秒防抖同步
- 可配置全局快捷键，默认 `Ctrl + Shift + Space`
- 可选开机自动运行，并静默进入托盘
- 显示未完成任务数量和空状态
- 亮色和暗色主题切换，首次启动跟随系统并记住选择
- 界面字号支持标准、大（1.15×）、特大（1.3×）三档，选择持久化保存（`eggdone-font-scale`），主面板与专注窗口同步生效
- 界面支持简体中文、English 和跟随系统语言，切换语言不重载当前编辑内容
- 面板无边框、置顶、跳过任务栏，失焦自动隐藏
- 面板按托盘所在显示器定位，并限制在显示器工作区内
- 区分托盘点击与普通失焦，避免弹层和原生下拉操作误隐藏
- SQLite 本地持久化
- 数据库顺序迁移，旧版数据可自动升级
- 单实例运行，重复启动时唤醒已有面板
- Windows 优先，同时保留 macOS 和 Linux 结构

## 技术栈

- Tauri 2
- Svelte 5 + SvelteKit + TypeScript
- Rust + rusqlite（bundled SQLite）
- pnpm

## 开发环境

请先安装：

- Node.js 20 或更高版本
- pnpm 10 或更高版本
- Rust stable 工具链
- 对应平台的 Tauri 系统依赖

Windows 需要 WebView2。Windows 10/11 通常已安装。

## 开发命令

```bash
pnpm install
pnpm tauri dev
```

应用启动后默认隐藏，请在系统托盘中找到 EggDone 图标并左键点击。

常用检查命令：

```bash
pnpm check
pnpm i18n:check
pnpm build
pnpm test
cd src-tauri
cargo check
cargo test
cargo fmt -- --check
```

## 构建

```bash
pnpm tauri build
```

默认构建产物位于 `src-tauri/target/release/bundle/`。如果自定义了 Cargo 的 `build.target-dir` 或 `CARGO_TARGET_DIR`，可在 `src-tauri` 下执行 `cargo metadata --no-deps --format-version 1` 查看 `target_directory`，在该目录的 `release/bundle/` 下查找本机安装包。

Windows NSIS 安装包：

```bash
pnpm build:windows
```

默认输出目录为 `src-tauri/target/release/bundle/nsis/`。安装器使用当前用户模式，无需管理员权限；正式公开发布前仍需配置 Windows 代码签名。

仓库提供 `scripts/verify-windows-installer.ps1`，用于使用两个相邻版本的安装包自动验证安装、覆盖升级、降级拦截和卸载。具体命令见 Windows 发布流程。

发布前完整检查：

```bash
pnpm release:check
```

`pnpm i18n:check` 会检查中英文字典键、占位符以及 Svelte 模板中的用户可见中文硬编码。超长伪本地化文案由测试生成，不会打包为可选语言。

手动回归和 Windows 发布流程见：

- [docs/MANUAL_REGRESSION.md](docs/MANUAL_REGRESSION.md)
- [docs/RELEASING_WINDOWS.md](docs/RELEASING_WINDOWS.md)

## 数据存储

应用首次启动时会在平台应用数据目录创建 `eggdone.sqlite3`。数据库包含 `todos` 表：

| 字段 | 说明 |
| --- | --- |
| `id` | 自增主键 |
| `uuid` | 跨设备唯一标识 |
| `title` | 任务内容 |
| `note` | 简短纯文本备注（可空） |
| `group_uuid` | 所属分组 UUID（可空，空表示未分组） |
| `completed` | 完成状态 |
| `pinned` | 是否置顶 |
| `sort_order` | 任务排序值 |
| `created_at` | UTC 创建时间（毫秒时间戳） |
| `updated_at` | UTC 更新时间（毫秒时间戳） |
| `updated_by` | 最后修改该任务的设备 UUID |
| `completed_at` | UTC 完成时间（毫秒时间戳，可空） |
| `deleted_at` | UTC 软删除时间（毫秒时间戳，可空） |
| `archived_at` | UTC 归档时间（毫秒时间戳，可空） |
| `due_date` | 纯日期到期日，本地日历语义，格式 `YYYY-MM-DD`（可空） |
| `due_at` | 具体到期时间，UTC 毫秒时间戳（可空） |
| `reminder_at` | 提醒时间，UTC 毫秒时间戳（可空） |
| `repeat_rule` | 重复规则：`daily`、`weekly`、`monthly`、`weekdays`（可空） |
| `repeat_next_due_date` | 完成当前实例后生成的下一次日期，格式 `YYYY-MM-DD`（可空） |
| `repeat_series_uuid` | 重复系列 UUID，用于整组删除和跨设备同步（可空） |

`groups` 表保存单层分组，`notes` 表保存便签正文、颜色、置顶状态和删除墓碑。`schema_migrations` 表记录已执行的数据库版本，`app_metadata` 保存本机 `device_id`，`sync_settings` 只保存 Endpoint、Region、Bucket、Object Key 等非敏感配置，`reminder_deliveries` 记录本机已触发提醒以避免重复通知。Access Key 和 Secret Key 保存到操作系统凭据库，不写入 SQLite。开发时可以删除数据库以重置数据，具体根目录由 Tauri 的 `app_data_dir` 按平台决定。

项目已包含版本化同步文档和本地合并核心：按 Todo UUID 合并，优先采用较新的 `updated_at`；时间相同时优先保留删除记录，再通过 `updated_by` 稳定决胜。两台设备离线同时完成同一重复任务时，同一重复系列、同一到期日只保留一个未完成的下一实例，重复生成的实例会被软删除。设置页可配置 AWS S3 或自定义 S3 Endpoint，支持 MinIO 常用的 Path Style 和 HTTP。HTTP 必须显式确认明文传输风险。

“测试连接”会向配置的 Bucket 和 Object Key 发起签名请求，验证 Endpoint、凭据和访问权限；返回 404 时会提示同步文件尚未创建，此时仍需确认 Bucket 已提前创建。

“立即同步”依次处理任务对象和便签对象。默认任务使用 `todos.json`，便签 Object Key 自动推导为 `notes.json`；自定义任务路径时，设置页会显示对应的只读便签路径。两个对象分别按 UUID 合并并使用 ETag 保护，旧客户端继续操作 `todos.json` 不会改写或删除便签。

启用同步且系统凭据可用时，应用启动或窗口重新获得焦点时会检查远端 ETag；窗口保持前台期间每 60 秒重复检查，ETag 未变化时不会下载完整同步文件。新增、编辑标题或备注、设置到期时间、完成、排序、删除和恢复任务后，会在最后一次修改的 4 秒后同步。“立即同步”始终执行完整下载、合并和上传。网络类错误使用 1.5 秒、3 秒两次有限退避；权限、配置和持续冲突错误不会自动重试。本地 Todo 操作不等待网络结果，窗口隐藏后停止轮询，退出时也不会阻塞等待同步。

面板右上角的“数据管理”可导出包含分组、任务和便签的版本化 JSON、预览并合并导入文件，或创建一致的 SQLite 快照。旧备份缺少 `notes` 时按空数组处理；新备份中的便签使用与 S3 同步相同的冲突决胜规则，不会直接覆盖较新的本地数据。

面板右上角的“设置”可管理全局快捷键、启动默认视图、界面字号、系统开机启动和 S3 / MinIO 同步连接。删除系统凭据时会同时禁用同步。快捷键冲突时会保留之前的有效配置并显示错误。

## 目录结构

```text
EggDone/
├─ src/
│  ├─ lib/
│  │  ├─ api/todoApi.ts          # Tauri command 调用
│  │  ├─ api/syncApi.ts          # 同步配置和连接测试调用
│  │  ├─ components/             # Todo 面板和列表项
│  │  ├─ stores/todoStore.ts     # Todo 状态与操作
│  │  └─ types.ts
│  ├─ routes/+page.svelte        # SvelteKit 页面入口
│  └─ app.css
├─ src-tauri/
│  ├─ icons/                     # 图标源文件及各平台图标
│  ├─ src/
│  │  ├─ commands.rs             # 前后端命令
│  │  ├─ db.rs                   # SQLite 初始化
│  │  ├─ panel_position.rs       # 多显示器面板定位计算
│  │  ├─ s3_sync.rs              # S3 配置、系统凭据和连接测试
│  │  ├─ sync.rs                 # 同步文档、冲突决胜和 UUID 合并
│  │  ├─ tray.rs                 # 托盘菜单、事件和窗口定位
│  │  ├─ lib.rs                  # Tauri 应用装配
│  │  └─ main.rs
│  └─ tauri.conf.json
├─ docs/                         # 手动回归和发布流程
├─ scripts/                      # Windows 安装包自动验证脚本
├─ LICENSE
└─ AGENTS.md
```

## 当前限制

- 托盘附近定位使用平台提供的图标坐标；不可用时回退到主屏幕右下角。
- Windows 混合 DPI 多显示器仍需在 125%、150% 和 200% 缩放下进行实机验收。
- 到期时间支持日期和分钟级时刻；旧的日期级任务首次编辑时默认使用 18:00。系统提醒已支持基础发送、指定提醒时间、面板内稍后提醒，以及 Windows 通知点击定位和通知按钮。macOS / Linux 暂使用普通系统通知回退，不保证通知按钮能力。重复任务会保留原到期时刻生成下一实例，编辑时可选择“仅此任务”或“后续任务”。
- 快捷新增语法只做确定性关键词解析，不支持复杂自然语言；`#分组` 只匹配已有分组，不会自动创建分组；无法识别时会按完整标题创建任务。
- 批量删除重复任务时按单条实例删除，不会删除整个重复系列。
- 同步状态仅保存在当前运行会话中，尚未持久化最后成功时间。

后续优化和版本规划见 [OPTIMIZATION_TODO.md](OPTIMIZATION_TODO.md)。

面向个人使用的搜索、提醒、今天视图、分组和重复任务规划见 [FUNCTION_OPTIMIZATION_TODO.md](FUNCTION_OPTIMIZATION_TODO.md)。
