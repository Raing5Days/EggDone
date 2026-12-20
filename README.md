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
- 设置页：字号、默认筛选、快捷键、窗口行为、JSON 导入导出、SQLite 快照备份，以及 AWS S3 / MinIO 任务与分组同步（密钥存入系统凭据库）
- 独立 `eggdone-cli` 与本地 MCP 服务，可在托盘进程退出时读写同一数据库
- 鸿蒙移动版可通过[华为应用市场](https://appgallery.huawei.com/app/detail?id=com.eggdone.todo&channelId=SHARE&source=appshare)获取，数据可与桌面端通过 S3 / MinIO 同步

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
pnpm nsh:exe        # 生成单文件 package/nsh/EggDone.exe（需 Windows SDK）
pnpm core:check     # 检查 eggdone-core 的格式和测试
pnpm cli:build      # 构建独立命令行与本地 MCP 服务
pnpm release:check  # 发布前完整检查
```

`pnpm nsh:exe` 生成单文件 `package/nsh/EggDone.exe`，只需分发这个文件。首次启动会在 `%LOCALAPPDATA%\com.eggdone.desktop.nsh\images` 缓存图标。请先从托盘退出开发版，以免同时占用快捷键。

### 代码结构

- `nsh/`：NSH 应用界面与测试，主入口 `nsh/App.tsx`、`nsh/Panel.tsx`
- `nsh/ext/eggdone-native/`：NSH 原生扩展（SQLite 任务接口、桌面集成、同步、备份）
- `eggdone-core/`：界面无关的 Rust 核心和 `eggdone-cli`
- `scripts/`：NSH 工具链包装、单文件构建与 CLI 构建脚本
- `docs/NSH_CLI.md`：命令行与 MCP 协议说明

项目当前只维护 NSH 原生 TSX + Rust 扩展架构；旧的 Svelte/Tauri 桌面壳已从当前主线移除。

## 许可

MIT
