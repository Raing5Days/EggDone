use std::{
    fs::{self, File},
    io::Write,
    path::Path,
    time::Duration,
};

use crate::{
    db,
    sync::{self, SyncDocument},
};
use rusqlite::{backup::Backup, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[cfg(test)]
mod tests;

const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    Export,
    Backup,
    Preview { content: String },
    Confirm { content: String, token: String },
}

pub fn run(request: &str) -> Result<String, String> {
    let request = serde_json::from_str(request).map_err(|e| format!("数据操作请求无效：{e}"))?;
    let path = crate::database_path()?;
    let mut conn = db::open(&path).map_err(error)?;
    let result = match request {
        Request::Preview { content } => import(&mut conn, &content, None)?,
        Request::Confirm { content, token } => import(&mut conn, &content, Some(&token))?,
        Request::Export | Request::Backup => {
            let dir = if std::env::var_os("EGGDONE_NSH_TEST_DIR").is_some() {
                path.parent().map(Path::to_path_buf)
            } else {
                dirs::download_dir()
                    .filter(|p| p.is_dir())
                    .or_else(dirs::document_dir)
            }
            .ok_or("找不到下载或文档目录")?;
            let backup = matches!(request, Request::Backup);
            let ext = if backup { "sqlite3" } else { "json" };
            let output = dir.join(format!(
                "EggDone-{}-{}.{}",
                db::now_millis(),
                Uuid::new_v4(),
                ext
            ));
            save(&mut conn, &output, backup)?;
            json!({"path": output})
        }
    };
    Ok(result.to_string())
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn save(conn: &mut Connection, path: &Path, backup: bool) -> Result<(), String> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(error)?;
    let result = (|| {
        if backup {
            let mut dest = Connection::open(path).map_err(error)?;
            Backup::new(conn, &mut dest)
                .map_err(error)?
                .run_to_completion(128, Duration::from_millis(5), None)
                .map_err(error)?;
        } else {
            let tx = conn.transaction().map_err(error)?;
            let doc = sync::build_document(&tx, db::now_millis())?;
            tx.commit().map_err(error)?;
            sync::validate_document(&doc)?;
            // Keep the desktop transfer envelope and retain sync tie-breakers for NSH.
            let export = json!({
                "format_version": doc.format_version,
                "exported_at": doc.generated_at,
                "device_id": doc.device_id,
                "groups": doc.groups,
                "todos": doc.todos,
            });
            let bytes = serde_json::to_vec(&export).map_err(error)?;
            if bytes.len() > MAX_BYTES {
                return Err("JSON 超过 16 MiB，请使用数据库快照".into());
            }
            file.write_all(&bytes).map_err(error)?;
        }
        file.sync_all().map_err(error)
    })();
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

fn parse(content: &str) -> Result<SyncDocument, String> {
    if content.len() > MAX_BYTES {
        return Err("JSON 文件不能超过 16 MiB".into());
    }
    let mut doc: Value =
        serde_json::from_str(content).map_err(|e| format!("JSON 格式无效：{e}"))?;
    let fields = doc
        .as_object_mut()
        .ok_or("请选择 EggDone 导出的 JSON 文件")?;
    let timestamp = fields.remove("exported_at").ok_or("缺少导出时间")?;
    fields.insert("generated_at".into(), timestamp);
    // Exported desktop files may omit device IDs. A stable fallback makes re-import idempotent.
    let fallback = Uuid::nil().to_string();
    fields.entry("device_id").or_insert_with(|| json!(fallback));
    for key in ["groups", "todos"] {
        if let Some(items) = fields.get_mut(key).and_then(Value::as_array_mut) {
            for item in items {
                item.as_object_mut()
                    .ok_or("任务或分组格式无效")?
                    .entry("updated_by")
                    .or_insert_with(|| json!(fallback));
            }
        }
    }
    serde_json::from_value(doc).map_err(|e| format!("任务或分组格式无效：{e}"))
}

fn import(conn: &mut Connection, content: &str, token: Option<&str>) -> Result<Value, String> {
    let remote = parse(content)?;
    let tx = conn.transaction().map_err(error)?;
    let local = sync::build_document(&tx, 0)?;
    let mut hash = Sha256::new();
    hash.update(content.as_bytes());
    hash.update(serde_json::to_vec(&local).map_err(error)?);
    let fingerprint = format!("{:x}", hash.finalize());
    let now = db::now_millis();
    if let Some(token) = token {
        if token != fingerprint {
            return Err("文件或本机数据已更改，请重新预览".into());
        }
        guard_snapshot(&tx)?;
        tx.commit().map_err(error)?;
        sync::merge_remote_document(conn, &remote, now)?;
        return Ok(json!({"imported": true}));
    }
    tx.commit().map_err(error)?;
    let merged = sync::merge_documents(&local, &remote, now)?;
    Ok(json!({
        "token": fingerprint,
        "todos": changes(&local.todos, &merged.todos, |t| (&t.uuid, t.deleted_at.is_some())),
        "groups": changes(&local.groups, &merged.groups, |g| (&g.uuid, g.deleted_at.is_some())),
    }))
}

// The shared merger starts its own IMMEDIATE transaction. Catch commits by other
// connections between the fingerprint read and that write lock. Both upserts
// fire BEFORE INSERT. The guard is local to this request's connection.
fn guard_snapshot(tx: &rusqlite::Transaction<'_>) -> Result<(), String> {
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS import_version(version INTEGER);
         DELETE FROM import_version;
         INSERT INTO import_version SELECT data_version FROM pragma_data_version;
         CREATE TEMP TRIGGER IF NOT EXISTS guard_groups BEFORE INSERT ON main.groups
         WHEN (SELECT version FROM import_version) != (SELECT data_version FROM pragma_data_version)
         BEGIN SELECT RAISE(ABORT, '本机数据已更改，请重新预览'); END;
         CREATE TEMP TRIGGER IF NOT EXISTS guard_todos BEFORE INSERT ON main.todos
         WHEN (SELECT version FROM import_version) != (SELECT data_version FROM pragma_data_version)
         BEGIN SELECT RAISE(ABORT, '本机数据已更改，请重新预览'); END;",
    )
    .map_err(error)
}

// Both build_document and merge_documents return rows sorted by UUID.
fn changes<T: Eq>(local: &[T], merged: &[T], key: impl Fn(&T) -> (&str, bool)) -> Value {
    let (mut added, mut updated, mut deleted) = (0, 0, 0);
    for row in merged {
        let (id, removed) = key(row);
        match local.binary_search_by(|old| key(old).0.cmp(id)) {
            Ok(i) if row == &local[i] => continue,
            _ if removed => deleted += 1,
            Err(_) => added += 1,
            Ok(_) => updated += 1,
        }
    }
    json!({"added": added, "updated": updated, "deleted": deleted})
}
