use nsh_core::prelude::*;
use std::{path::PathBuf, sync::OnceLock};

mod desktop;
mod exchange;
mod sync;
mod web;

use eggdone_core::{db, schedule};

pub(crate) fn worker() -> Result<&'static tokio::runtime::Runtime, String> {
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

#[native_module("eggdone-native")]
fn native(registry: &mut Registry) {
    registry.module::<Todos>();
}

/// Local tasks backed by the shared `eggdone-core` schema.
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
        return Ok(serde_json::json!({"version":version}).to_string());
    }
    eggdone_core::dispatch_on(connection, request)
}

#[module]
impl Todos {
    /// Prevent the headless UI suite from editing a user's preview database.
    pub fn isolated() -> bool {
        std::env::var_os("EGGDONE_NSH_TEST_DIR").is_some_and(|dir| !dir.is_empty())
    }

    /// Check local Windows reminders or read and update login startup.
    pub fn desktop(request: String) -> String {
        desktop::run(&request)
            .unwrap_or_else(|error| serde_json::json!({"error":error}).to_string())
    }

    /// Run file exports, backups and imports outside the UI thread.
    pub async fn exchange(request: String) -> Result<String, String> {
        worker()?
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
