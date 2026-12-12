# EggDone 开发约定

本文件记录后续 Codex 和开发者在本仓库中的协作规则。

## 项目目标

EggDone 是轻量级托盘 Todo，不是完整任务管理平台。修改应优先保持启动快、界面小、依赖少、离线可用。

MVP 核心链路必须保持可用：

1. 启动后托盘常驻且面板隐藏。
2. 左键托盘图标打开或隐藏面板。
3. 面板失焦或关闭时隐藏，只有托盘“退出”结束进程。
4. Todo 可以新增、完成、取消完成、删除并持久化。

## 开发与构建

需要 Node.js 20+、pnpm 10+、Rust stable 和对应平台的 Tauri 2 系统依赖。Windows 需要 WebView2。以下命令从仓库根目录执行。

- 首次运行 `pnpm install`，再用 `pnpm tauri dev` 启动桌面应用。Tauri 会自动启动 Vite，启动后从托盘打开面板。
- `pnpm dev` 仅启动前端，`pnpm check:watch` 持续检查 Svelte 和 TypeScript。验证原生命令、SQLite 或窗口行为时使用桌面应用。
- `pnpm build` 生成前端静态文件到 `build/`。`pnpm tauri build` 自动构建前端并打包桌面应用，安装包位于 `src-tauri/target/release/bundle/`。仅构建 Windows NSIS 安装包用 `pnpm build:windows`。

## 共享核心与 NSH

- Tauri 和 NSH 共用 `eggdone-core/`。SQLite 迁移在 `eggdone-core/src/db.rs`，任务、分组和重复逻辑在 `todos.rs`，本地日历换算在 `schedule.rs`。这里不依赖窗口框架。新增任务操作优先复用同一连接级函数。
- `nsh/App.tsx` 管理原生窗口和托盘，`Panel.tsx` 用 `Todos.dispatch` 调用 `nsh/ext/eggdone-native/` 中的 Rust 模块，再由 `eggdone_core::dispatch_on` 分派到共享逻辑。NSH 与 Tauri 默认使用独立的数据目录。
- `nsh/Groups.tsx` 管理分组，`nsh/Settings.tsx` 只展示 NSH 已迁移的设置。`nsh/sync.ts` 通过 `Todos.cloud` 调用 `cloud.rs`，复用 `src-tauri/src/s3_sync.rs` 和 `sync.rs` 的协议与合并逻辑。NSH 只同步任务和分组，测试使用临时数据库和本地模拟 S3 服务。
- `nsh/runtime.ts` 在托盘生命周期内维护任务和分组、检测 SQLite 外部变更、处理同步请求和通知。`WindowSettings.tsx` 持久化窗口布局，`Shortcut.tsx` 管理默认 `Ctrl+Shift+E` 和按键录入。`desktop.rs` 处理 Windows 提醒和登录启动，`exchange.rs` 处理任务与分组数据交换、备份。
- `eggdone-core/src/quick.rs` 是 NSH 快捷新增、CLI、MCP 的共同语法入口。`pnpm cli:build` 构建 `eggdone-cli`，命令和 MCP 约定见 [NSH_CLI.md](docs/NSH_CLI.md)。接口测试必须使用临时 `EGGDONE_NSH_TEST_DIR`，不得使用真实任务库或修改登录启动项。
- Windows x64 用 `pnpm nsh:dev` 启动，工具链及缓存策略见 [README](README.md#nsh-桌面预览版)。修改 NSH 时运行 `pnpm nsh:check`、`pnpm nsh:test` 和 `pnpm nsh:build`。通过脚本创建临时测试数据库，勿直接运行 `nsh test`。`nsh/.nsh/` 为生成目录。

## Tauri 架构边界

- `src-tauri/tauri.conf.json` 声明 `main` 和 `focus` 两个窗口。两者共用关闭 SSR 的 SvelteKit 入口 `src/routes/+page.svelte`，默认渲染 `TodoPanel`，`/?window=focus` 渲染 `FocusWindow`。语言初始化和字号事件监听也在此入口。
- `src/lib/components/` 通过 `stores/` 管理状态和业务操作，`src/lib/api/` 封装 Tauri 调用和数据传输。组件不直接操作 SQLite。
- 新增命令时，在 `src-tauri/src/commands.rs` 定义命令，在 `lib.rs` 的 `tauri::generate_handler!` 中注册，并核对前端 API 的命令名、参数和 `src/lib/types.ts` 中的返回类型。
- `lib.rs` 在 `setup` 中打开数据库、初始化便签资源存储并创建托盘。`db.rs` 的 `migrate` 按版本调用 `apply_migration`，由 `schema_migrations` 记录已执行的版本。
- `tray.rs` 管理菜单、面板显隐和定位，`panel_position.rs` 计算多显示器下的位置。主面板失焦时，`lib.rs` 延迟检查 `PanelState` 和窗口焦点，避免拖动或弹层操作误触隐藏。
- Linux 上 tray-icon 的 GTK 后端不转发左键 Activate，因此 `tray_ksni.rs` 使用 StatusNotifierItem（ksni），不可用时回退到 Tauri 托盘。
- 同步域：`src-tauri/src/s3_sync.rs` 负责 S3/MinIO 配置、系统凭据和连接测试；`sync.rs` 负责 Todo 合并与冲突决胜；`note_sync.rs`、`note_attachment_sync.rs`、`note_asset_store.rs` 负责便签和附件的同步；前端 `src/lib/sync/autoSync.ts` 编排自动同步（本地修改 4 秒防抖、前台 60 秒 ETag 轮询、网络类错误有限退避）。
- `notes.rs` 负责便签 CRUD，`note_attachments.rs` 负责附件存储；`reminders.rs` 负责系统提醒投递和去重；`schedule.rs` 只做日期与到期时间的本地日历换算，不包含业务逻辑。
- `data_exchange.rs` 负责 JSON 导入导出、合并预览和 SQLite 备份快照。
- 多语言：前端字典在 `src/lib/i18n/`（zh-CN/en-US），Rust 侧文案在 `src-tauri/src/i18n.rs`；`scripts/check-i18n-catalogs.mjs` 和 `scripts/check-i18n-hardcodes.mjs` 校验字典键、占位符和模板中的中文硬编码。
- `error_codes.rs` 定义 `EGGDONE_ERROR::CODE::detail` 错误字符串协议，前端按前缀解析分类展示。
- 不要把托盘、数据库和 command 逻辑重新堆入 `lib.rs`。

## 编码规范

- TypeScript 开启严格类型检查，不使用无说明的 `any`。
- Rust 错误应返回可理解的信息，不在正常业务路径使用 `unwrap()`。
- SQL 必须使用参数绑定，禁止拼接用户输入。
- 新增数据库字段时追加迁移，并检查旧版 JSON 导入和同步文档的兼容性。跨设备合并使用 `uuid`，本地自增 `id` 仅在本机有效。保留 `deleted_at` 删除标记，防止旧记录在合并后重新出现。
- `due_date` 表示本地日历日期（`YYYY-MM-DD`），`due_at` 和 `reminder_at` 使用 UTC 毫秒时间戳。
- `todoStore.ts` 在本地变更后通过 `onChanged` 调度 `scheduleAutoSync`，本地操作不等待网络。任务和便签分别使用独立对象和 ETag。S3 密钥仅存入系统凭据库，`sync_settings` 只存非敏感配置。
- 保持组件小而明确；只有消除实际复杂度时才增加抽象。
- 注释说明原因和平台差异，不复述代码。
- UI 文案以简体中文为主，标识符和代码注释使用英文。

## 视觉与 IP

- 使用蛋黄、checkbox、圆角卡片等原创通用元素。
- NSH 中的分组、筛选和任务操作优先使用锚定触发控件的局部下拉或菜单，背景模糊限于菜单范围，避免全局遮罩。设置等独立页面可以整页切换。
- 不得加入 Gudetama、蛋黄哥、Sanrio 或其他现有 IP 的名称、图像、轮廓复刻和素材。
- `src-tauri/icons/app-icon.png` 是透明背景的应用图标源文件，更新后使用 `pnpm tauri icon <source>` 重新生成各平台图标。
- 不引入大型 UI 框架；优先使用局部 Svelte 组件和原生 CSS。

## 跨平台要求

- Windows 是第一验证平台。
- 修改窗口或托盘逻辑时，检查 macOS 菜单栏与 Linux 托盘 API 的兼容性。
- 平台特定实现必须有通用回退，必要时使用条件编译隔离。
- 文件路径必须通过 Tauri path API 获取，不写死用户目录或路径分隔符。

## 验证要求

提交前在根目录运行 `pnpm release:check`，或按顺序分别完成以下检查。

- 根目录依次运行 `pnpm i18n:check`、`pnpm check`、`pnpm test`、`pnpm build`、`pnpm core:check`。
- 在 `src-tauri/` 下依次运行 `cargo fmt -- --check`、`cargo check`、`cargo test`。

开发时可从根目录按文件或测试名称缩小范围。

```bash
pnpm test src/lib/utils/todoDates.test.ts
pnpm test src/lib/utils/todoDates.test.ts -t "formats local calendar dates"
cargo test --manifest-path src-tauri/Cargo.toml preserves_source_hour_and_minute
```

涉及托盘或窗口行为时，还需运行 `pnpm tauri dev` 手动验证：

- 启动时不显示面板。
- 托盘左键显隐正常。
- 右键菜单可切换面板、新增任务、查看今天任务和打开关于。检查专注控制随状态变化，今天或逾期的未完成任务最多预览 3 条。
- 主面板正常失焦时隐藏，操作弹层和调整窗口大小时不误隐藏。关闭主面板或专注窗口只隐藏对应窗口。
- 退出菜单结束进程。

涉及数据库时，使用全新数据库和已有数据库各验证一次。完整手动回归见 [MANUAL_REGRESSION.md](docs/MANUAL_REGRESSION.md)，Windows 安装包验证与发布见 [RELEASING_WINDOWS.md](docs/RELEASING_WINDOWS.md)。

## 变更原则

- 保持改动聚焦，不顺带重构无关模块。
- 不提交 `node_modules/`、`target/`、本地数据库或编辑器临时文件。
- 更新用户可见行为时同步更新 README。
- 云同步（S3/MinIO）已实现；第一阶段仍不加入账户系统、遥测或自动更新，除非需求明确提出。
