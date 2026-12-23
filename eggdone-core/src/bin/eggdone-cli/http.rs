use super::*;
use axum::{
    body::HttpBody,
    extract::{rejection::JsonRejection, ConnectInfo, DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::Semaphore};

const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_CONCURRENT_REQUESTS: usize = 16;
const MAX_REQUESTS_PER_MINUTE: u32 = 120;
const MAX_IDEMPOTENT_WRITES_PER_MINUTE: u32 = 60;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

type AppState = Arc<StateData>;

struct StateData {
    token_hash: [u8; 32],
    rate: tokio::sync::Mutex<RateState>,
    in_flight: Semaphore,
    data_dir: PathBuf,
}

#[derive(Default)]
struct RateState {
    window_started: Option<tokio::time::Instant>,
    requests: u32,
    idempotent_writes: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ToolCall {
    name: String,
    #[serde(default)]
    arguments: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    requests: Vec<Envelope>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Config {
    #[serde(default)]
    bind: Option<String>,
    #[serde(default, skip_serializing)]
    token: Option<String>,
    #[serde(default)]
    token_hash: Option<String>,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Config")
            .field("bind", &self.bind)
            .field("token", &self.token.as_ref().map(|_| "[REDACTED]"))
            .field(
                "token_hash",
                &self.token_hash.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    api_version: String,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(flatten)]
    call: ToolCall,
}

fn error_value(status: StatusCode, code: &str, message: &str) -> (StatusCode, Value) {
    (status, json!({"error":{"code":code,"message":message}}))
}

fn error_response(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({"error":{"code":code,"message":message}})),
    )
        .into_response()
}

fn hash_token(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn constant_time_eq(left: &[u8; 32], right: &[u8; 32]) -> bool {
    left.iter()
        .zip(right)
        .fold(0u8, |difference, (a, b)| difference | (a ^ b))
        == 0
}

fn random_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn encode_token_hash(hash: &[u8; 32]) -> String {
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn decode_token_hash(value: &str) -> Result<[u8; 32], String> {
    if value.len() != 64 {
        return Err("HTTP 服务配置中的 token_hash 无效".into());
    }
    let mut hash = [0u8; 32];
    for (index, chunk) in value.as_bytes().chunks_exact(2).enumerate() {
        hash[index] = u8::from_str_radix(
            std::str::from_utf8(chunk).map_err(|_| "HTTP 服务配置中的 token_hash 无效")?,
            16,
        )
        .map_err(|_| "HTTP 服务配置中的 token_hash 无效")?;
    }
    Ok(hash)
}

fn parse_bind(value: Option<&str>) -> Result<SocketAddr, String> {
    let address = value
        .unwrap_or("127.0.0.1:0")
        .parse::<SocketAddr>()
        .map_err(|_| "bind 必须是 IP:port 地址".to_string())?;
    if !address.ip().is_loopback() {
        return Err("HTTP 服务仅允许绑定 loopback 地址".into());
    }
    Ok(address)
}

fn authenticate(headers: &HeaderMap, expected: &[u8; 32]) -> bool {
    let Some(value) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Some((scheme, token)) = value.split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("Bearer") || token.is_empty() {
        return false;
    }
    constant_time_eq(&hash_token(token), expected)
}

fn take_rate_slots(
    rate: &mut RateState,
    now: tokio::time::Instant,
    requests: u32,
    writes: u32,
) -> bool {
    if rate
        .window_started
        .is_none_or(|started| now.duration_since(started) >= RATE_WINDOW)
    {
        rate.window_started = Some(now);
        rate.requests = 0;
        rate.idempotent_writes = 0;
    }
    if rate.requests.saturating_add(requests) > MAX_REQUESTS_PER_MINUTE
        || rate.idempotent_writes.saturating_add(writes) > MAX_IDEMPOTENT_WRITES_PER_MINUTE
    {
        return false;
    }
    rate.requests += requests;
    rate.idempotent_writes += writes;
    true
}

async fn request_guard(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
    next: Next,
) -> Response {
    if !peer.ip().is_loopback() {
        return error_response(StatusCode::FORBIDDEN, "LOOPBACK_ONLY", "仅允许本机连接");
    }
    if !authenticate(request.headers(), &state.token_hash) {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "UNAUTHORIZED",
            "缺少或无效的 Bearer token",
        );
    }
    if request
        .body()
        .size_hint()
        .upper()
        .is_some_and(|size| size > MAX_BODY_BYTES as u64)
    {
        return error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "BODY_TOO_LARGE",
            "请求体最大为 64 KiB",
        );
    }
    if request.method() != Method::GET
        && !request
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value
                    .split(';')
                    .next()
                    .is_some_and(|media| media.trim().eq_ignore_ascii_case("application/json"))
            })
    {
        return error_response(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA_TYPE",
            "请求必须使用 application/json",
        );
    }
    let _permit = match state.in_flight.try_acquire() {
        Ok(permit) => permit,
        Err(_) => {
            return error_response(StatusCode::SERVICE_UNAVAILABLE, "BUSY", "并发请求已达上限")
        }
    };
    let now = tokio::time::Instant::now();
    let mut requests = 1;
    let mut writes = u32::from(request.method() == Method::POST);
    if request.method() == Method::POST && request.uri().path() == "/v1/batch" {
        let (parts, body) = request.into_parts();
        let bytes = match axum::body::to_bytes(body, MAX_BODY_BYTES).await {
            Ok(bytes) => bytes,
            Err(_) => {
                return error_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "BODY_TOO_LARGE",
                    "请求体最大为 64 KiB",
                )
            }
        };
        if let Ok(batch) = serde_json::from_slice::<Batch>(&bytes) {
            if batch.requests.len() <= 16 {
                requests = batch.requests.len() as u32;
                writes = batch.requests.len() as u32;
            }
        }
        request = Request::from_parts(parts, axum::body::Body::from(bytes));
    }
    {
        let mut rate = state.rate.lock().await;
        if !take_rate_slots(&mut rate, now, requests, writes) {
            return error_response(
                StatusCode::TOO_MANY_REQUESTS,
                "RATE_LIMITED",
                "请求频率超过本机服务限制",
            );
        }
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn rejection_response(rejection: JsonRejection) -> Response {
    let (status, code, message) = match rejection {
        JsonRejection::JsonDataError(error) => (
            StatusCode::BAD_REQUEST,
            "INVALID_JSON",
            format!("请求字段无效：{error}"),
        ),
        JsonRejection::JsonSyntaxError(error) => (
            StatusCode::BAD_REQUEST,
            "INVALID_JSON",
            format!("请求 JSON 无法解析：{error}"),
        ),
        JsonRejection::MissingJsonContentType(error) => (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA_TYPE",
            format!("请求必须使用 application/json：{error}"),
        ),
        JsonRejection::BytesRejection(error) => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "BODY_TOO_LARGE",
            format!("请求体最大为 64 KiB：{error}"),
        ),
        _ => (
            StatusCode::BAD_REQUEST,
            "INVALID_JSON",
            "请求 JSON 无法解析或字段不符合接口定义".into(),
        ),
    };
    error_response(status, code, &message)
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({"status":"ok","api_version":"v1","server_version":SERVER_VERSION}))
}

async fn tools() -> Response {
    match tokio::task::spawn_blocking(catalog::tools).await {
        Ok(tools) => Json(json!({"api_version":"v1","tools":tools})).into_response(),
        Err(_) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "无法读取工具目录",
        ),
    }
}

async fn execute_call_value(
    data_dir: PathBuf,
    request_id: Option<String>,
    call: ToolCall,
) -> (StatusCode, serde_json::Value) {
    if call.name.is_empty() {
        return error_value(StatusCode::BAD_REQUEST, "INVALID_ARGUMENT", "name 不能为空");
    }
    let spec = match catalog::find(&call.name) {
        Ok(spec) => spec,
        Err(message) => return error_value(StatusCode::NOT_FOUND, "NOT_FOUND", &message),
    };
    let mut args = if call.arguments.is_null() {
        json!({})
    } else {
        call.arguments
    };
    if !args.is_object() {
        return error_value(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "arguments 必须是 JSON 对象",
        );
    }
    if request_id.is_none() && args.get("request_id").is_some() {
        return error_value(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "request_id 只能在外层指定",
        );
    }
    if let Some(id) = request_id {
        if !spec.write {
            return error_value(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "request_id 仅适用于写操作",
            );
        }
        if id.trim().is_empty() || id.chars().count() > 128 {
            return error_value(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "request_id 长度必须为 1 到 128 个字符",
            );
        }
        if args.get("request_id").is_some() {
            return error_value(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "request_id 只能在外层指定",
            );
        }
        args["request_id"] = json!(id);
    }
    if let Err(message) = spec.validate(&args) {
        let status =
            if message.starts_with("CONFLICT") || message.starts_with("REQUEST_ID_CONFLICT") {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            };
        let code = if message.starts_with("CONFLICT") {
            "CONFLICT"
        } else if message.starts_with("REQUEST_ID_CONFLICT") {
            "REQUEST_ID_CONFLICT"
        } else {
            "INVALID_ARGUMENT"
        };
        return error_value(status, code, &message);
    }
    let name = call.name;
    match tokio::task::spawn_blocking(move || run_at(&data_dir, &name, args)).await {
        Ok(Ok(value)) => (StatusCode::OK, json!({"api_version":"v1","data":value})),
        Ok(Err(message)) => {
            let conflict =
                message.starts_with("CONFLICT") || message.starts_with("REQUEST_ID_CONFLICT");
            let status = if conflict {
                StatusCode::CONFLICT
            } else if message.contains("不存在") || message.contains("UUID 不存在") {
                StatusCode::NOT_FOUND
            } else if message.starts_with("数据库操作失败")
                || message.starts_with("无法创建数据目录")
            {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::UNPROCESSABLE_ENTITY
            };
            let code = if message.starts_with("CONFLICT") {
                "CONFLICT"
            } else if message.starts_with("REQUEST_ID_CONFLICT") {
                "REQUEST_ID_CONFLICT"
            } else if status == StatusCode::NOT_FOUND {
                "NOT_FOUND"
            } else if status == StatusCode::SERVICE_UNAVAILABLE {
                "DATABASE_UNAVAILABLE"
            } else {
                "OPERATION_FAILED"
            };
            error_value(status, code, &message)
        }
        Err(_) => error_value(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "操作未完成",
        ),
    }
}

async fn execute_call(data_dir: PathBuf, request_id: Option<String>, call: ToolCall) -> Response {
    let (status, value) = execute_call_value(data_dir, request_id, call).await;
    (status, Json(value)).into_response()
}

async fn invoke(
    State(state): State<AppState>,
    request: Result<Json<Envelope>, JsonRejection>,
) -> Response {
    let Json(request) = match request {
        Ok(request) => request,
        Err(rejection) => return rejection_response(rejection),
    };
    if request.api_version != "v1" {
        return error_response(
            StatusCode::BAD_REQUEST,
            "UNSUPPORTED_VERSION",
            "当前 API 版本为 v1",
        );
    }
    execute_call(state.data_dir.clone(), request.request_id, request.call).await
}

async fn batch(
    State(state): State<AppState>,
    request: Result<Json<Batch>, JsonRejection>,
) -> Response {
    let Json(batch) = match request {
        Ok(batch) => batch,
        Err(rejection) => return rejection_response(rejection),
    };
    if batch.requests.len() > 16 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "INVALID_ARGUMENT",
            "单个批次最多 16 个请求",
        );
    }
    let mut results = Vec::with_capacity(batch.requests.len());
    for request in batch.requests {
        if request.api_version != "v1" {
            results.push(json!({"status":400,"response":{"error":{"code":"UNSUPPORTED_VERSION","message":"当前 API 版本为 v1"}}}));
            continue;
        }
        let (status, value) =
            execute_call_value(state.data_dir.clone(), request.request_id, request.call).await;
        results.push(json!({"status":status.as_u16(),"response":value}));
    }
    Json(json!({"api_version":"v1","results":results})).into_response()
}

async fn status_codes() -> Json<serde_json::Value> {
    Json(
        json!({"api_version":"v1","errors":{"UNAUTHORIZED":401,"LOOPBACK_ONLY":403,"NOT_FOUND":404,"CONFLICT":409,"REQUEST_ID_CONFLICT":409,"INVALID_ARGUMENT":400,"INVALID_JSON":400,"UNSUPPORTED_VERSION":400,"OPERATION_FAILED":422,"DATABASE_UNAVAILABLE":503,"BODY_TOO_LARGE":413,"UNSUPPORTED_MEDIA_TYPE":415,"RATE_LIMITED":429,"BUSY":503,"INTERNAL_ERROR":500}}),
    )
}

fn routes(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/v1/tools", get(tools))
        .route("/v1/tools/call", post(invoke))
        .route("/v1/batch", post(batch))
        .route("/v1/errors", get(status_codes))
        .fallback(|| async {
            error_response(StatusCode::NOT_FOUND, "NOT_FOUND", "API 路径不存在")
        })
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(middleware::from_fn_with_state(state.clone(), request_guard))
        .with_state(state)
}

async fn serve_async(args: Vec<String>) -> Result<(), String> {
    let data_dir = store::directory()?;
    std::fs::create_dir_all(&data_dir).map_err(|error| format!("无法创建数据目录：{error}"))?;
    let config_path = data_dir.join("http-api.json");
    let config: Config = if config_path.exists() {
        let text = std::fs::read_to_string(&config_path)
            .map_err(|error| format!("无法读取服务配置：{error}"))?;
        serde_json::from_str(&text).map_err(|error| format!("HTTP 服务配置无效：{error}"))?
    } else {
        Config {
            bind: None,
            token: None,
            token_hash: None,
        }
    };
    let mut bind = config.bind.clone();
    let mut token = config.token.clone();
    let token_hash = config
        .token_hash
        .as_deref()
        .map(decode_token_hash)
        .transpose()?;
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--bind" => bind = Some(iter.next().ok_or("--bind 缺少 IP:port")?),
            "--token" => token = Some(iter.next().ok_or("--token 缺少值")?),
            "--help" | "-h" => {
                println!("用法：eggdone-cli http [--bind 127.0.0.1:8765] [--token TOKEN]\n默认监听 127.0.0.1:0 并生成专用令牌。令牌仅写入应用数据目录的 http-api.json，配置权限限于当前用户。");
                return Ok(());
            }
            _ => return Err(format!("未知 HTTP 服务选项：{arg}")),
        }
    }
    let address = parse_bind(bind.as_deref())?;
    let ephemeral_port = address.port() == 0;
    let (expected_hash, generated_token) = match token.as_deref() {
        Some(token) => {
            if token.len() < 32 {
                return Err("Bearer token 至少需要 32 字节".into());
            }
            (hash_token(token), None)
        }
        None => match token_hash {
            Some(hash) => (hash, None),
            None => {
                let token = random_token();
                (hash_token(&token), Some(token))
            }
        },
    };
    let listener = TcpListener::bind(address)
        .await
        .map_err(|error| format!("无法监听 {address}：{error}"))?;
    let actual_address = listener.local_addr().map_err(|error| error.to_string())?;
    let mut payload = config;
    if !ephemeral_port {
        payload.bind = Some(actual_address.to_string());
    } else {
        payload.bind = None;
    }
    payload.token = None;
    payload.token_hash = Some(encode_token_hash(&expected_hash));
    let encoded = serde_json::to_vec_pretty(&payload).map_err(|error| error.to_string())?;
    write_config(&config_path, &encoded)?;
    if let Some(token) = generated_token {
        eprintln!("HTTP token（仅显示一次，请保存在安全位置）：{token}");
    }
    eprintln!("HTTP API 已启动，地址 http://{actual_address}，进程结束时服务停止");
    let state = Arc::new(StateData {
        token_hash: expected_hash,
        rate: tokio::sync::Mutex::new(RateState::default()),
        in_flight: Semaphore::new(MAX_CONCURRENT_REQUESTS),
        data_dir,
    });
    axum::serve(
        listener,
        routes(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await
    .map_err(|error| format!("HTTP 服务结束：{error}"))
}

#[cfg(unix)]
fn write_config(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
    use std::os::unix::fs::OpenOptionsExt;
    let temp = path.with_extension("json.tmp");
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .mode(0o600)
        .open(&temp)
        .and_then(|mut file| {
            use std::io::Write;
            file.write_all(content)?;
            file.sync_all()
        })
        .map_err(|error| format!("无法安全写入服务配置：{error}"))?;
    std::fs::rename(temp, path).map_err(|error| format!("无法保存服务配置：{error}"))
}

#[cfg(windows)]
fn write_config(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
    use std::{io::Write, process::Command};
    let temp = path.with_extension("json.tmp");
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&temp)
        .map_err(|error| format!("无法创建服务配置：{error}"))?;
    file.write_all(content)
        .and_then(|_| file.sync_all())
        .map_err(|error| format!("无法写入服务配置：{error}"))?;
    let username = std::env::var("USERNAME").map_err(|_| "无法判断当前 Windows 用户")?;
    let output = Command::new("icacls.exe")
        .arg(&temp)
        .args(["/inheritance:r", "/grant:r"])
        .arg(format!("{username}:(F)"))
        .output()
        .map_err(|error| format!("无法设置服务配置 ACL：{error}"))?;
    if !output.status.success() {
        return Err("无法限制 HTTP 配置文件访问权限".into());
    }
    let backup = path.with_extension("json.bak");
    let had_old = path.exists();
    if had_old {
        let _ = std::fs::remove_file(&backup);
        std::fs::rename(path, &backup).map_err(|error| format!("无法替换旧服务配置：{error}"))?;
    }
    match std::fs::rename(&temp, path) {
        Ok(()) => {
            if had_old {
                let _ = std::fs::remove_file(&backup);
            }
            Ok(())
        }
        Err(error) => {
            if had_old {
                let _ = std::fs::rename(&backup, path);
            }
            Err(format!("无法保存服务配置：{error}"))
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn write_config(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
    std::fs::write(path, content).map_err(|error| format!("无法保存服务配置：{error}"))
}

pub fn serve(args: &[String]) -> Result<(), String> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(serve_async(args.to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        extract::connect_info::MockConnectInfo,
        http::Request,
    };
    use tower::util::ServiceExt;

    fn test_state(token: &str, data_dir: &std::path::Path) -> AppState {
        Arc::new(StateData {
            token_hash: hash_token(token),
            rate: tokio::sync::Mutex::new(RateState::default()),
            in_flight: Semaphore::new(MAX_CONCURRENT_REQUESTS),
            data_dir: data_dir.to_path_buf(),
        })
    }
    async fn request(
        app: Router,
        token: Option<&str>,
        method: Method,
        path: &str,
        body: &str,
    ) -> Response {
        let mut builder = Request::builder()
            .method(method)
            .uri(path)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        app.layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 12345))))
            .oneshot(builder.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap()
    }

    #[test]
    fn bind_rejects_non_loopback_and_defaults_to_ephemeral_loopback() {
        assert_eq!(
            parse_bind(None).unwrap(),
            "127.0.0.1:0".parse::<SocketAddr>().unwrap()
        );
        for bind in ["0.0.0.0:1234", "192.168.1.2:1234", "[::]:1234"] {
            assert!(parse_bind(Some(bind)).is_err());
        }
        assert!(parse_bind(Some("127.0.0.1:0")).unwrap().ip().is_loopback());
        assert!(parse_bind(Some("[::1]:0")).unwrap().ip().is_loopback());
    }
    #[test]
    fn bearer_tokens_are_compared_without_content_timing() {
        let expected = hash_token("this-is-a-long-local-development-token");
        assert!(constant_time_eq(
            &expected,
            &hash_token("this-is-a-long-local-development-token")
        ));
        assert!(!constant_time_eq(
            &expected,
            &hash_token("different-local-development-token")
        ));
    }
    #[test]
    fn request_rate_limits_count_reads_and_writes_separately() {
        let start = tokio::time::Instant::now();
        let mut rate = RateState::default();
        for _ in 0..MAX_IDEMPOTENT_WRITES_PER_MINUTE {
            assert!(take_rate_slots(&mut rate, start, 1, 1));
        }
        assert!(!take_rate_slots(&mut rate, start, 1, 1));
        for _ in MAX_IDEMPOTENT_WRITES_PER_MINUTE..MAX_REQUESTS_PER_MINUTE {
            assert!(take_rate_slots(&mut rate, start, 1, 0));
        }
        assert!(!take_rate_slots(&mut rate, start, 1, 0));
        assert!(take_rate_slots(&mut rate, start + RATE_WINDOW, 1, 1));
    }
    #[tokio::test]
    async fn auth_version_errors_and_tool_validation_are_structured() {
        let token = "this-is-a-long-local-development-token";
        let app = routes(test_state(token, &std::env::temp_dir()));
        let missing = request(app.clone(), None, Method::GET, "/health", "").await;
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
        let invalid = request(
            app.clone(),
            Some("wrong-local-development-token"),
            Method::GET,
            "/health",
            "",
        )
        .await;
        assert_eq!(invalid.status(), StatusCode::UNAUTHORIZED);
        let ready = request(app.clone(), Some(token), Method::GET, "/health", "").await;
        assert_eq!(ready.status(), StatusCode::OK);
        let unsupported = request(
            app.clone(),
            Some(token),
            Method::POST,
            "/v1/tools/call",
            r#"{"api_version":"v2","name":"list"}"#,
        )
        .await;
        assert_eq!(unsupported.status(), StatusCode::BAD_REQUEST);
        let invalid_args = request(
            app,
            Some(token),
            Method::POST,
            "/v1/tools/call",
            r#"{"api_version":"v1","name":"priority","arguments":{"uuid":"x","priority":2}}"#,
        )
        .await;
        assert_eq!(invalid_args.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(invalid_args.into_body(), 4096).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap()["error"]["code"],
            "INVALID_ARGUMENT"
        );
    }
    #[tokio::test]
    async fn invalid_json_and_media_type_have_stable_errors() {
        let token = "this-is-a-long-local-development-token";
        let app = routes(test_state(token, &std::env::temp_dir()));
        let malformed = app
            .clone()
            .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 12345))))
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/v1/tools/call")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
        let malformed_body = to_bytes(malformed.into_body(), 4096).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&malformed_body).unwrap()["error"]["code"],
            "INVALID_JSON"
        );

        let missing_content_type = app
            .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 12345))))
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/v1/tools/call")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(r#"{"api_version":"v1","name":"list"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            missing_content_type.status(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );
    }

    #[tokio::test]
    async fn unavailable_database_returns_structured_operation_error() {
        let token = "this-is-a-long-local-development-token";
        let path = std::env::temp_dir().join(format!("eggdone-http-file-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"not a directory").unwrap();
        let app = routes(test_state(token, &path));
        let response = request(
            app,
            Some(token),
            Method::POST,
            "/v1/tools/call",
            r#"{"api_version":"v1","name":"add","arguments":{"input":"from http"}}"#,
        )
        .await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap()["error"]["code"],
            "DATABASE_UNAVAILABLE"
        );
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn writes_replay_by_request_id_and_reject_conflicts() {
        let token = "this-is-a-long-local-development-token";
        let dir = std::env::temp_dir().join(format!("eggdone-http-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let app = routes(test_state(token, &dir));
        let create = r#"{"api_version":"v1","name":"add","request_id":"request-1","arguments":{"input":"from http"}}"#;
        let first = request(
            app.clone(),
            Some(token),
            Method::POST,
            "/v1/tools/call",
            create,
        )
        .await;
        assert_eq!(first.status(), StatusCode::OK);
        let first_body = to_bytes(first.into_body(), 8192).await.unwrap();
        let first_value: Value = serde_json::from_slice(&first_body).unwrap();
        let replay = request(
            app.clone(),
            Some(token),
            Method::POST,
            "/v1/tools/call",
            create,
        )
        .await;
        let replay_body = to_bytes(replay.into_body(), 8192).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&replay_body).unwrap(),
            first_value
        );
        let conflict = r#"{"api_version":"v1","name":"add","request_id":"request-1","arguments":{"input":"different"}}"#;
        let conflict = request(app, Some(token), Method::POST, "/v1/tools/call", conflict).await;
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        let list = store::execute_at(&dir, "list", &json!({}), false).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn batch_large_list_preserves_response_and_item_errors() {
        let token = "this-is-a-long-local-development-token";
        let dir = std::env::temp_dir().join(format!("eggdone-http-large-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for index in 0..80 {
            store::execute_at(
                &dir,
                "add",
                &json!({"input":format!("large-{index} {}", "x".repeat(900))}),
                true,
            )
            .unwrap();
        }
        let app = routes(test_state(token, &dir));
        let single = request(
            app.clone(),
            Some(token),
            Method::POST,
            "/v1/tools/call",
            r#"{"api_version":"v1","name":"list"}"#,
        )
        .await;
        let single_body = to_bytes(single.into_body(), usize::MAX).await.unwrap();
        assert!(single_body.len() > MAX_BODY_BYTES);
        let expected: Value = serde_json::from_slice(&single_body).unwrap();
        let response = request(app, Some(token), Method::POST, "/v1/batch",
            r#"{"requests":[{"api_version":"v1","name":"list"},{"api_version":"v1","name":"unknown"},{"api_version":"v2","name":"list"}]}"#).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let value: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["results"][0]["status"], 200);
        assert_eq!(value["results"][0]["response"], expected);
        assert_eq!(
            value["results"][1]["response"]["error"]["code"],
            "NOT_FOUND"
        );
        assert_eq!(value["results"][2]["status"], 400);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn batch_reserves_all_rate_slots_before_executing() {
        let token = "this-is-a-long-local-development-token";
        let dir = std::env::temp_dir().join(format!("eggdone-http-rate-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(token, &dir);
        let app = routes(state.clone());
        let body = r#"{"requests":[{"api_version":"v1","name":"add","arguments":{"input":"first"}},{"api_version":"v1","name":"add","arguments":{"input":"second"}}]}"#;
        for (requests, writes) in [
            (0, MAX_IDEMPOTENT_WRITES_PER_MINUTE - 1),
            (MAX_REQUESTS_PER_MINUTE - 1, 0),
        ] {
            *state.rate.lock().await = RateState {
                window_started: Some(tokio::time::Instant::now()),
                requests,
                idempotent_writes: writes,
            };
            let response = request(app.clone(), Some(token), Method::POST, "/v1/batch", body).await;
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            let rows = store::execute_at(&dir, "list", &json!({}), false).unwrap();
            assert!(rows.as_array().unwrap().is_empty());
            let rate = state.rate.lock().await;
            assert_eq!((rate.requests, rate.idempotent_writes), (requests, writes));
        }
        *state.rate.lock().await = RateState::default();
        let response = request(app, Some(token), Method::POST, "/v1/batch", body).await;
        assert_eq!(response.status(), StatusCode::OK);
        let rate = state.rate.lock().await;
        assert_eq!((rate.requests, rate.idempotent_writes), (2, 2));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn batch_body_limit_and_error_catalog_remain_available() {
        let token = "this-is-a-long-local-development-token";
        let dir = std::env::temp_dir().join(format!("eggdone-http-limit-{}", uuid::Uuid::new_v4()));
        let state = test_state(token, &dir);
        let app = routes(state.clone());
        let large = json!({"requests":[{"api_version":"v1","name":"add","arguments":{"input":"x".repeat(MAX_BODY_BYTES)}}]}).to_string();
        for path in ["/v1/batch", "/v1/tools/call"] {
            let response = request(app.clone(), Some(token), Method::POST, path, &large).await;
            assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        }
        assert!(!dir.exists());
        let empty = request(
            app.clone(),
            Some(token),
            Method::POST,
            "/v1/batch",
            r#"{"requests":[]}"#,
        )
        .await;
        assert_eq!(empty.status(), StatusCode::OK);
        assert_eq!(state.rate.lock().await.requests, 0);
        let oversized_batch = json!({"requests":(0..17).map(|_| json!({"api_version":"v1","name":"list"})).collect::<Vec<_>>()}).to_string();
        assert_eq!(
            request(
                app.clone(),
                Some(token),
                Method::POST,
                "/v1/batch",
                &oversized_batch
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST
        );
        let catalog = request(app, Some(token), Method::GET, "/v1/errors", "").await;
        let bytes = to_bytes(catalog.into_body(), usize::MAX).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap()["errors"]["UNSUPPORTED_MEDIA_TYPE"],
            415
        );
    }
}
