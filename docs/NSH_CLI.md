# EggDone NSH 本地命令行、MCP 与 HTTP

`eggdone-cli.exe` 是一个独立的 Rust 程序，包含普通 CLI、MCP stdio 和可选 HTTP 服务三种入口。三种入口共用任务操作、快速输入语法和 NSH 的 `eggdone.sqlite3`。无需启动桌面程序即可读写本地任务。程序不访问网络、系统凭据或云端配置。成功写入后，它会在数据库旁写入 `sync-request`，由运行中的 NSH 处理同步。标记写入失败时本地更改仍然有效，诊断信息输出到 stderr。

## 构建和试用

在仓库根目录用 PowerShell 执行。`pnpm cli:build` 会从 Cargo 报告的实际输出位置更新 `eggdone-core/target/release/eggdone-cli.exe`。CLI、MCP 和 HTTP 服务都在这个文件中，通过命令参数选择入口。`pnpm release:package` 会在 Windows x64 上先完成完整检查，分别生成 NSH 官方桌面发行物和 `package/EggDone-CLI-<版本>-windows-x64.zip`。该 CLI ZIP 包含 `eggdone-cli.exe`、README、许可证、本文档、SHA-256 校验和及发布清单。使用 Inno Setup 6 构建的桌面安装器支持选择安装目录，桌面目录 ZIP 可直接解压运行。以下示例使用临时目录，便于独立试用。

```powershell
pnpm cli:build
$egg = (Resolve-Path .\eggdone-core\target\release\eggdone-cli.exe).Path
$env:EGGDONE_NSH_TEST_DIR = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
& $egg help
& $egg reschedule --help
& $egg parse '! 明天 10:30 提前30分钟提醒 开会'
$group = & $egg group create 工作 | ConvertFrom-Json
$task = & $egg add '! #工作 明天 10:30 提前30分钟提醒 开会' --request-id ([guid]::NewGuid()) | ConvertFrom-Json
$id = $task.uuid
& $egg update $id '主持例会' --expected-updated-at $task.updated_at
& $egg list --group-uuid $group.uuid --completed false
```

完成试用后在同一个 PowerShell 中执行 `Remove-Item Env:EGGDONE_NSH_TEST_DIR` 恢复常规目录。默认目录为 `dirs::data_dir()` 下的 `com.eggdone.desktop.nsh`，Windows 通常为 `%APPDATA%\com.eggdone.desktop.nsh`。`EGGDONE_NSH_DATA_DIR` 可覆盖目录，`EGGDONE_NSH_TEST_DIR` 优先级最高。与 NSH 共享数据时请确保两个进程的目录设置一致。

CLI 工具 ZIP 与桌面发行物分开发布。CLI、MCP、HTTP 三种入口仍共用一个 `eggdone-cli.exe`。桌面端使用 NSH 官方目录结构和 updater 发布资产，首次安装可以在 Windows 安装向导更改目标路径，升级会默认使用当前安装路径。

## 命令

默认输出一行 UTF-8 JSON，支持 `--json`。成功退出码为 0，失败返回非零退出码和 `{"error":"…"}`。`schema` 与 `help` 输出完整工具目录及快速输入示例。`命令 --help` 输出单个工具的 JSON Schema。必填参数可以按下表顺序传递，也可使用 `--uuid 值` 等选项。包含空格的快速输入请作为一个参数传入。所有操作都用 `uuid` 标识任务或分组。

| 命令 | 用法 |
| --- | --- |
| `list`、`search "关键词"` | 列出可见任务或搜索标题和备注。支持组合 `--uuid`、`--group-uuid`、`--completed true/false`、`--pinned true/false`、`--priority 0/1`、`--due-date YYYY-MM-DD`、`--offset` 和 `--limit`。`null` 可筛选无分组、无到期日的任务。 |
| `parse "输入"`、`add "输入"` | 预览或创建。`add` 支持 `--group-uuid`，输入中的 `#分组名` 优先。 |
| `update UUID "新标题"`、`note UUID "备注"` | 修改标题或备注，`note UUID null` 清除备注。 |
| `complete UUID`、`reopen UUID` | 完成或取消完成。完成返回 `updated_todo` 与可能生成的 `created_todo`。 |
| `pin UUID true/false`、`priority UUID 0/1` | 设置置顶和重要性，1 表示重要。 |
| `move UUID 分组UUID` | 移动任务，传 `null` 移出分组。 |
| `due UUID 毫秒`、`reminder UUID 毫秒` | 设置具体到期或提醒时间，传 `null` 清除。时间戳使用 UTC 毫秒。 |
| `repeat UUID 规则` | 支持 `daily`、`weekdays`、`weekly`、`monthly` 和 `null`。重复任务必须有到期日或到期时间。 |
| `reschedule UUID --due-date 2030-01-01 --repeat-rule weekly` | 可组合修改 `--due-date`、`--due-at`、`--reminder-at`、`--repeat-rule`。本地日历日期与具体时间互斥，指定其中一项会替换原到期值。省略提醒或重复规则会保留原值。 |
| `delete UUID`、`archive UUID`、`restore UUID` | 软删除、归档单个已完成任务、恢复已删除或已归档任务。请保存 UUID，列表不包含已删除或已归档任务。 |
| `group list`、`group create 名称`、`group rename UUID 名称` | 查询、创建、重命名分组。 |
| `group color UUID 颜色`、`group delete UUID` | 颜色为 `yellow`、`green`、`blue`、`peach`、`lavender` 或 `gray`。删除分组会保留任务。 |

写命令可传 `--request-id`，建议每次新操作生成一个 UUID。重试时复用原命令、参数和请求标识。程序在同一数据库的 `cli_requests` 表中持久保存请求和结果，不自动过期。重复请求返回原结果，改动参数会报 `REQUEST_ID_CONFLICT`。若写入已经提交且完整响应尚未缓存，重试会返回 `{"applied":true,"uuid":"…"}`。请勿在请求标识、标题或备注中写入密钥。

修改已有记录时可传 `--expected-updated-at`，值取自上次读取的 `updated_at`。遇到 `CONFLICT` 应重新读取并核对变更。版本精度与核心一致，为毫秒。

## 本机 HTTP API

HTTP 服务默认关闭。只有明确执行 `eggdone-cli http` 后才会监听端口。服务仅接受 loopback 连接，不允许绑定局域网地址，也不启用 CORS。按 `Ctrl+C` 停止服务，停止后不会留下监听端口。

默认地址为 `127.0.0.1:0`，系统会为本次进程选择随机端口。固定端口时使用 `--bind 127.0.0.1:8765`。首次启动会生成 Bearer token，并在 stderr 中显示一次。配置文件保存在应用数据目录的 `http-api.json`，文件中只保存 token 的 SHA-256 哈希。遗失 token 时先停止服务，再删除该文件并重新启动以生成新的 token。配置文件由当前用户独占访问。

```powershell
pnpm cli:build
$egg = (Resolve-Path .\eggdone-core\target\release\eggdone-cli.exe).Path
$env:EGGDONE_NSH_TEST_DIR = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$token = 'replace-with-at-least-32-random-characters'

# 在一个 PowerShell 窗口保持服务运行
& $egg http --bind 127.0.0.1:8765 --token $token
```

在另一个 PowerShell 窗口调用服务。

```powershell
$headers = @{ Authorization = "Bearer $token" }
Invoke-RestMethod 'http://127.0.0.1:8765/health' -Headers $headers
Invoke-RestMethod 'http://127.0.0.1:8765/v1/tools' -Headers $headers

$body = @{
  api_version = 'v1'
  name = 'add'
  request_id = ([guid]::NewGuid().ToString())
  arguments = @{ input = '! 明天 10:30 HTTP 创建的任务' }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod 'http://127.0.0.1:8765/v1/tools/call' -Method Post -Headers $headers -ContentType 'application/json' -Body $body
```

同一个接口也可以用 `curl.exe` 调用。

```powershell
curl.exe -H "Authorization: Bearer $token" http://127.0.0.1:8765/health
curl.exe -H "Authorization: Bearer $token" http://127.0.0.1:8765/v1/tools
curl.exe -X POST http://127.0.0.1:8765/v1/tools/call `
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' `
  --data-raw '{"api_version":"v1","name":"list","arguments":{"completed":false,"limit":10}}'
```

HTTP 接口使用与 CLI、MCP 相同的工具目录和参数校验。版本化调用使用 `api_version`、`name`、`arguments`，写操作可以在外层增加 `request_id`。成功响应形如 `{"api_version":"v1","data":...}`。失败响应形如 `{"error":{"code":"INVALID_ARGUMENT","message":"…"}}`。`GET /health` 用于检查服务，`GET /v1/tools` 返回能力目录，`POST /v1/tools/call` 执行单个工具，`POST /v1/batch` 顺序执行最多 16 个调用，`GET /v1/errors` 返回稳定错误码和 HTTP 状态码映射。

单次入站请求体上限为 64 KiB，整个批次共用此上限，出站响应不受此入站限制。最多同时处理 16 个 HTTP 请求。服务每分钟最多处理 120 个调用，其中 POST 调用最多 60 个。`/v1/batch` 按子项数同时扣减总调用和 POST 配额，包括查询、失败项和幂等重试，不额外收取批次外层配额。执行前一次性预留整个批次的配额，任一配额不足则整批返回 `429 RATE_LIMITED`，不执行任何子项，也不扣减配额。空批次保持返回空结果且不扣配额。批次仍顺序执行，各子项保留自己的 `status` 和 `response`，业务失败不会回滚已经成功的其他子项。

请求体超限返回 `413 BODY_TOO_LARGE`，缺失或不支持的 Content-Type 返回 `415 UNSUPPORTED_MEDIA_TYPE`，错误目录 `/v1/errors` 包含这些映射。写入仍使用 SQLite 的忙等待设置处理跨进程并发，成功写入后会写入 `sync-request`，运行中的 NSH 会按现有同步流程刷新。数据库不可用时返回 `DATABASE_UNAVAILABLE` 和 `503`。HTTP 服务不会记录 token、标题或备注内容。

CLI 适合脚本和一次性命令，MCP stdio 适合受信任的本地 AI 客户端，HTTP 适合需要长期连接本机端口的自动化程序。三种入口共享工具目录、参数校验、SQLite 数据库、幂等 request-id 和版本冲突语义。HTTP 只在显式启动期间可用，调用方应处理服务停止和 `401`、`409`、`429`、`503` 等错误。

完成试用后执行 `Remove-Item Env:EGGDONE_NSH_TEST_DIR` 恢复常规目录。与 NSH 共享数据时请确保两个进程使用相同的数据目录。

## MCP 客户端配置

将 `command` 换成实际可执行文件的绝对路径。只向可信客户端开放，客户端可读取任务和备注，也能执行写入。试用时可以在对应服务配置的 `env` 中设置独立的 `EGGDONE_NSH_TEST_DIR`。

```json
{
  "mcpServers": {
    "eggdone": {
      "command": "D:\\EggDone\\EggDone\\eggdone-core\\target\\release\\eggdone-cli.exe",
      "args": ["mcp", "--stdio"]
    }
  }
}
```

每行一条 JSON-RPC 2.0 消息。空行与仅含空白的行会被跳过。每行最多 64 KiB，按 UTF-8 字节计数，不含换行符 LF，CRLF 中的 CR 计入上限。读取缓冲受此上限约束，超长行会被丢弃至行尾并返回一次 `-32700 Parse error`，随后继续处理下一行并保留当前初始化状态。文件末尾没有换行符的消息也会处理。客户端先发送 `initialize`，收到结果后发送 `notifications/initialized`，再调用 `tools/list` 或 `tools/call`。支持 `ping`。分组工具名用连字符，例如 `group-create`，参数键使用下划线。布尔值、整数和 `null` 使用原生 JSON 类型。业务结果位于 `result.content[0].text`，失败时 `result.isError` 为 `true`。协议错误通过 `error` 返回。下面是一次只读查询的输入示例。

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"example","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list","arguments":{"completed":false,"limit":10}}}
```

## 保留的实验设计（未实现）

以后若要让 AI 跟踪长时间运行的实验，可以用 `source` 标识来源，用 `external_id` 关联同一来源下的实验或作业。设想用同一对标识查找已有任务，运行中更新进度，成功后完成，失败时保留待人工复核的任务。验证时需覆盖多会话重试、任务被用户删除、人工改名和跨设备冲突。当前没有加入这两个字段、自动建单或自动完成逻辑。`request-id` 只用于重试同一次写入。
