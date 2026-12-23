use crate::{database_path, db, s3_sync as s3, sync};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(super) enum Request {
    Settings,
    Save { config: s3::SaveSyncSettings },
    Delete,
    Test,
    Head,
    Sync,
}

pub(super) fn worker() -> Result<&'static tokio::runtime::Runtime, String> {
    static WORKER: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();
    WORKER
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub async fn run(request: String) -> Result<String, String> {
    let worker = worker()?;
    let request = serde_json::from_str(&request).map_err(|_| "同步请求格式无效")?;
    worker
        .spawn(async move {
            static SYNC: OnceLock<s3::SyncRuntime> = OnceLock::new();
            let mut connection = db::open(&database_path()?).map_err(|error| error.to_string())?;
            let result = tokio::time::timeout(
                Duration::from_secs(60),
                execute(&mut connection, request, SYNC.get_or_init(Default::default)),
            )
            .await
            .map_err(|_| "同步请求超时，请检查网络后重试")??;
            Ok(result.to_string())
        })
        .await
        .map_err(|_| "同步任务意外中断".to_string())?
}

pub(super) async fn execute(
    connection: &mut Connection,
    request: Request,
    runtime: &s3::SyncRuntime,
) -> Result<Value, String> {
    match request {
        Request::Settings => Ok(json!(s3::get_settings(connection)?)),
        Request::Save { config } => {
            let _guard = runtime.acquire()?;
            if config.enabled
                && config.access_key.is_none()
                && !s3::get_settings(connection)?.credentials_configured
            {
                return Err("请先填写 Access Key 和 Secret Key".into());
            }
            Ok(json!(s3::save_settings(connection, config)?))
        }
        Request::Delete => {
            let _guard = runtime.acquire()?;
            s3::delete_credentials(connection)?;
            Ok(json!(s3::get_settings(connection)?))
        }
        Request::Test => {
            let _guard = runtime.acquire()?;
            let prepared = s3::prepare_connection_test(connection)?;
            Ok(json!(s3::test_connection(prepared).await?))
        }
        Request::Head => {
            let prepared = s3::prepare_manual_sync(connection)?;
            Ok(json!({"etag":s3::task_etag(&prepared).await?}))
        }
        Request::Sync => {
            let _guard = runtime.acquire()?;
            let prepared = s3::prepare_manual_sync(connection)?;
            sync_tasks(connection, &prepared).await
        }
    }
}

pub(super) async fn sync_tasks(
    connection: &mut Connection,
    prepared: &s3::PreparedManualSync,
) -> Result<Value, String> {
    for attempt in 0..2 {
        let remote = s3::download_remote(prepared).await?;
        let merged = match &remote.document {
            Some(document) => sync::merge_remote_document(connection, document, db::now_millis())?,
            None => sync::build_document(connection, db::now_millis())?,
        };
        let (outcome, etag) = s3::upload_document_with_etag(prepared, &merged, &remote).await?;
        if outcome == s3::UploadOutcome::Success {
            return Ok(json!({"etag":etag, "retried":attempt > 0,
                "tasks":merged.todos.iter().filter(|t| t.deleted_at.is_none()).count(),
                "groups":merged.groups.iter().filter(|g| g.deleted_at.is_none()).count()}));
        }
    }
    Err("远端文件持续发生变化，已停止上传并保留本地数据".into())
}
