# EggDone 开发约定

本文件记录后续 Codex 和开发者在本仓库中的协作规则。应用只使用 NSH（原生 TSX 界面 + Rust 扩展），不再包含 Tauri 或 Svelte 桌面壳。

## 项目目标

EggDone 是轻量级托盘 Todo，不是完整任务管理平台。修改应优先保持启动快、界面小、依赖少、离线可用。

MVP 核心链路必须保持可用：

1. 启动后托盘常驻且面板隐藏。
2. 左键托盘图标或全局快捷键打开/隐藏面板。
3. 面板失焦或关闭时隐藏，只有托盘“退出”结束进程。
4. Todo 可以新增、完成、取消完成、删除并持久化。

## 任务管理与 Issue 工作流

项目任务统一记录在 [Raing5Days/EggDone Issues](https://github.com/Raing5Days/EggDone/issues)，以 Issue 正文、评论和 GitHub 原生 Status 为准。Kanban 不再纳入日常工作流。仓库文档记录架构、使用方法和长期约定，具体待办、进度和验收结果保留在对应 Issue 中。

### 任务记录

- 开始任务前先搜索已有 Issue，阅读正文、最新评论、关联 PR，并核对当前代码和测试，避免重复立项或按过期描述实施。
- 一个 Issue 对应一个可验收目标，记录目标或问题、范围、验收标准，以及必要的复现环境、依赖和待确认事项。大任务可用子 Issue 拆分并相互链接。
- 用户已经明确的小改动可直接处理，需要持续跟踪或跨会话交接时补充 Issue。缺少 Issue 编号不阻塞已授权的工作。
- 标签用于分类，优先复用 `bug`、`enhancement`、`documentation` 等现有标签。进度统一使用 Status，负责人使用 Assignee，确定交付版本后再设置 Milestone。
- 用户只要求查看或评估 Issue 时保持远程只读。在已授权的任务范围内更新相关 Issue，状态变更、关闭和重新打开均需有实际进展或验证依据。

### 状态流转

常规流程为 `Backlog → Todo → In progress → In review → Done`，按任务实际阶段使用。

| Status | 使用时机 |
| --- | --- |
| `Backlog` | 已记录的需求或问题，尚未安排实施。 |
| `Todo` | 范围和验收标准已明确，已安排待执行。 |
| `In progress` | 正在调查、实现或修复。 |
| `In review` | 已提交可检查的改动，等待代码审查或验收。 |
| `Done` | 验收完成，改动已进入目标分支，关闭为 completed。 |
| `Not planned` | 明确决定不实施，说明原因后关闭为 not planned。 |
| `Duplicate` | 确认为重复任务，关联保留的 Issue 后关闭。 |

阻塞时保留真实阶段，在评论中记录阻塞原因、依赖和恢复条件。GitHub 的分配、PR 关联和合并可能自动调整状态，更新后核对实际结果。发现代码已实现但 Issue 仍打开时，先核对验收覆盖和剩余事项。

### 开发、验收与交接

1. 确认对应 Issue 的范围、验收标准和依赖，保留用户当前工作区改动。仅检查任务列表时继续保持只读。
2. 实施时关联 Issue 编号，独立分支可使用 `fix/6-drag-feedback` 或 `feat/12-local-http-api`。沿用用户选择的分支和提交方式。
3. 完成改动后运行最小相关检查。Issue 或 PR 中记录实现摘要、提交或 PR 链接、实际执行的检查及结果、剩余风险和待验收项。
4. PR 完整解决目标时使用 `Closes #编号`，部分实现使用 `Refs #编号` 并列明剩余工作。直接提交的改动在 Issue 中记录提交链接和验收结果。
5. 完成验收并进入目标分支后关闭 Issue。发布后补充相关 Release 链接，区分已合入与已发布。验证不完整的任务保留待办，回归问题通过原 Issue 重新打开或关联新的缺陷 Issue 跟踪。
6. 交接时在对应 Issue 中更新已完成内容、当前分支或提交、下一步和阻塞项。文档同步更新稳定规则，避免另建重复的任务状态清单。

## 架构

- `eggdone-core/` 是与界面无关的 Rust 核心：SQLite 迁移、任务与分组、快捷输入语法、日程换算和便签（memo）操作。命令行 `eggdone-cli` 与 NSH 原生扩展共用它。
- `nsh/ext/eggdone-native/` 是 NSH 原生扩展。它调用 `eggdone_core`，并保留 NSH 所需的桌面协议模块：`sync.rs`、`note_sync.rs`、`note_attachments.rs`、`note_attachment_sync.rs`、`s3_sync.rs`（云端任务/分组同步与凭证）以及 `notes.rs`（仅测试）。这些模块直接位于扩展源码目录，测试夹具在 `nsh/ext/eggdone-native/fixtures/`。
- `nsh/App.tsx` 管理原生窗口、托盘和生命周期；`nsh/Panel.tsx` 管理主面板的筛选、任务、分组和笔记视图；`nsh/runtime.ts` 维护状态、检测 SQLite 外部变更、同步请求和通知。
- `nsh/Memos.tsx` 与 `nsh/MemoEditor.tsx` 是笔记列表和富文本/markdown 编辑器；`nsh/MemoContent.ts` 负责文档格式和预览。自动保存期间编辑器必须保持挂载，不能重建输入组件，否则会丢字或重置光标。
- `nsh/Groups.tsx`、`nsh/Settings.tsx`、`nsh/WindowSettings.tsx`、`nsh/Shortcut.tsx` 分别处理分组、设置页、窗口布局和全局快捷键。
- `nsh/ext/eggdone-native/src/desktop/` 处理 Windows 提醒与登录启动；`exchange.rs` 处理 JSON 导入导出与 SQLite 备份；`cloud.rs` 异步执行签名 S3 请求。Windows 通知使用 `tauri-winrt-notification` crate 的 WinRT Toast 封装，不包含 Tauri 应用运行时。
- 数据目录：默认 `%APPDATA%\com.eggdone.desktop.nsh`（`eggdone.sqlite3`），可用 `EGGDONE_NSH_DATA_DIR` 覆盖。测试使用 `EGGDONE_NSH_TEST_DIR`，绝不触碰真实任务库或登录启动项。
- 快捷新增与 CLI/MCP 约定见 [NSH_CLI.md](docs/NSH_CLI.md)。

## 开发与验证

长构建、测试和发布只由一个执行实例推进。保留任务句柄和日志，优先长等待原任务；等待超时不表示任务失败。只在取得新结果、发现阻塞、需要决策或用户询问时汇报；同一状态不换说法重复发送。用户催进度时，直接说明已完成项、实际耗时步骤和下一步。仅在确认失败、进程失联或有停滞证据时定向排查；重试前核对已有结果和在途操作，只续跑未完成的步骤。不得为赶进度跳过验签、备份或发布后核验。

需要 Node.js 20+、pnpm 10+、Rust stable。Windows x64 首次执行 `pnpm nsh:dev` 时，脚本会校验并下载 NSH 0.11.0 与 huacnlee cargo 到 `node_modules/.eggdone-cargo/`；不需要 WebView2。

从仓库根目录执行：

- `pnpm nsh:dev` 启动热更新开发宿主（Windows 默认 Win32 宿主）。
- `pnpm nsh:check` 先检查原生扩展（含 cargo check），再检查 TSX。
- `pnpm nsh:test` 在临时数据库上运行无界面测试（原生扩展测试 + NSH 测试文件）。
- `pnpm nsh:build` 构建 QuickJS 字节码应用包。
- `pnpm nsh:exe` 生成单文件 `package/nsh/EggDone.exe`（需 Windows SDK `rc.exe`）。
- `pnpm core:check` 对 `eggdone-core` 运行 `cargo fmt -- --check` 与测试。
- `pnpm cli:build` 构建独立 `eggdone-cli`。
- `pnpm release:check` 依次运行 core 检查、NSH 检查、测试和构建。

改完代码至少运行相关检查；发布前运行 `pnpm release:check`。`nsh/.nsh/` 与 `node_modules/` 是生成或依赖目录，不要提交。测试不要直接运行 `nsh test`，通过 `scripts/nsh.mjs` 包装器隔离测试数据库。

## 编码规范

- TypeScript 开启严格类型检查，不使用无说明的 `any`。共享类型在 `nsh/types.ts`。
- Rust 错误返回可理解的信息，正常业务路径不使用 `unwrap()`。
- SQL 使用参数绑定，禁止拼接用户输入。
- 新增数据库字段追加迁移，保持旧 JSON 导入和同步文档兼容。跨设备合并使用 `uuid`，保留 `deleted_at`，防止旧记录合并后复现。
- `due_date` 表示本地日历日期（`YYYY-MM-DD`），`due_at`/`reminder_at` 使用 UTC 毫秒时间戳。
- 本地变更不等待网络；任务与便签分别使用独立对象和 ETag。S3 密钥只存系统凭据库。
- 保持组件小而明确；注释说明原因和平台差异，不复述代码。
- UI 文案以简体中文为主，标识符和代码注释使用英文。

## 视觉与 IP

- 使用蛋黄、checkbox、圆角卡片等原创通用元素。
- 分组、筛选和任务操作优先使用锚定触发控件的局部下拉或菜单，背景模糊限于菜单范围，避免全局遮罩。设置等独立页面可以整页切换。
- 不得加入 Gudetama、蛋黄哥、Sanrio 或其他现有 IP 的名称、图像、轮廓复刻和素材。
- 不引入大型 UI 框架；优先使用 NSH 组件和原生样式。
- 不提交 `target/`、本地数据库、SQLite 快照或编辑器临时文件。

## 跨平台要求

- Windows 是第一验证平台。
- 平台特定实现必须有通用回退，必要时用条件编译隔离。
- 路径通过 `dirs::data_dir()` 或应用数据目录解析，不写死用户目录。

## 变更原则

- 保持改动聚焦，不顺带重构无关模块。
- 更新用户可见行为时同步更新 README。
- 云同步已实现；不加入账户系统、遥测或自动更新，除非需求明确提出。
- 笔记自动保存测试要覆盖“保存中继续输入不丢字”；笔记视图切换不得改变顶部进度条导致的布局高度。
