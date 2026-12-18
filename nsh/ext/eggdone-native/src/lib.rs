use nsh_core::prelude::*;
use std::path::PathBuf;

mod cloud;
#[cfg(test)]
mod cloud_test;
mod desktop;
mod exchange;
mod web;

// Compile the existing desktop protocol without linking the Tauri runtime.
use eggdone_core::{db, schedule};
#[allow(dead_code)]
#[path = "../../../../src-tauri/src/note_attachment_sync.rs"]
mod note_attachment_sync;
#[allow(dead_code)]
#[path = "../../../../src-tauri/src/note_attachments.rs"]
mod note_attachments;
#[allow(dead_code)]
#[path = "../../../../src-tauri/src/note_sync.rs"]
mod note_sync;
#[cfg(test)]
#[allow(dead_code)]
#[path = "../../../../src-tauri/src/notes.rs"]
mod notes;
#[path = "../../../../src-tauri/src/sync.rs"]
mod sync;
#[allow(dead_code)]
mod s3_sync {
    include!("../../../../src-tauri/src/s3_sync.rs");

    pub async fn task_etag(prepared: &PreparedManualSync) -> Result<Option<String>, String> {
        get_object_state(prepared, &prepared.object_key)
            .await
            .map(|(_, tag)| tag)
    }

    #[cfg(test)]
    pub fn prepared_for_test(endpoint: &str) -> PreparedManualSync {
        let bucket = Bucket::new(
            "test",
            Region::Custom {
                region: "us-east-1".into(),
                endpoint: endpoint.into(),
            },
            Credentials::new(Some("test"), Some("local-test-only"), None, None, None).unwrap(),
        )
        .unwrap()
        .with_path_style();
        PreparedManualSync {
            bucket,
            object_key: "todos.json".into(),
            note_object_key: String::new(),
            note_attachment_object_key: String::new(),
            note_asset_prefix: String::new(),
        }
    }
}

#[native_module("eggdone-native")]
fn native(registry: &mut Registry) {
    registry.module::<Todos>();
}

/// Local tasks backed by the same SQLite schema as the Tauri desktop app.
#[module]
pub struct Todos;

fn database_path() -> Result<PathBuf, String> {
    let directory = std::env::var_os("EGGDONE_NSH_TEST_DIR")
        .or_else(|| std::env::var_os("EGGDONE_NSH_DATA_DIR"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::data_dir().map(|dir| dir.join("com.eggdone.desktop.nsh")))
        .ok_or_else(|| "Cannot locate the application data directory".to_string())?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join("eggdone.sqlite3"))
}

fn execute(request: &str) -> Result<String, String> {
    // Reuse the connection across panel openings and retry failed opens on demand.
    static DB: std::sync::Mutex<Option<rusqlite::Connection>> = std::sync::Mutex::new(None);
    let mut slot = DB.lock().map_err(|error| error.to_string())?;
    let connection = match slot.as_mut() {
        Some(connection) => connection,
        None => slot.insert(eggdone_core::db::open(&database_path()?).map_err(|e| e.to_string())?),
    };
    if request == r#"{"op":"watch"}"# {
        // data_version changes only for commits from another connection.
        let version: i64 = connection
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        let flag = std::path::Path::new(connection.path().ok_or("Missing database path")?)
            .with_file_name("sync-request");
        return Ok(serde_json::json!({"version":version,"sync":flag.is_file()}).to_string());
    }
    if request == r#"{"op":"ack_sync"}"# {
        let _ = std::fs::remove_file(database_path()?.with_file_name("sync-request"));
        return Ok("null".into());
    }
    eggdone_core::dispatch_on(connection, request)
}

#[module]
impl Todos {
    /// Prevent the headless UI suite from editing a user's preview database.
    pub fn isolated() -> bool {
        std::env::var_os("EGGDONE_NSH_TEST_DIR").is_some_and(|dir| !dir.is_empty())
    }

    /// Run credential and signed S3 operations off the panel's event loop.
    pub async fn cloud(request: String) -> Result<String, String> {
        cloud::run(request).await
    }

    /// Check local Windows reminders or read and update login startup.
    pub fn desktop(request: String) -> String {
        desktop::run(&request)
            .unwrap_or_else(|error| serde_json::json!({"error":error}).to_string())
    }

    /// Run file exports, backups and imports outside the UI thread.
    pub async fn exchange(request: String) -> Result<String, String> {
        cloud::worker()?
            .spawn_blocking(move || exchange::run(&request))
            .await
            .map_err(|e| e.to_string())?
    }

    /// Apply a JSON task command and return the refreshed list or an error object.
    pub fn dispatch(request: String) -> String {
        execute(&request).unwrap_or_else(|error| serde_json::json!({ "error": error }).to_string())
    }

    /// Fetch a web page and return its title, description and final URL as JSON.
    pub async fn preview(url: String) -> Result<String, String> {
        web::preview(&url).await
    }
}
