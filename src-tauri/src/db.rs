use std::{fs, path::PathBuf, sync::Mutex};

use rusqlite::Connection;
use tauri::{AppHandle, Manager};

#[cfg(test)]
pub(crate) use eggdone_core::db::{configure_connection, migrate};
pub(crate) use eggdone_core::db::{device_id, now_millis};

pub struct Database {
    pub(crate) connection: Mutex<Connection>,
}

impl Database {
    pub fn open(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let connection = eggdone_core::db::open(&database_path(app)?)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }
}

fn database_path(app: &AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    // Use the platform-specific app data directory on Windows, macOS, and Linux.
    let directory = app.path().app_data_dir()?;
    fs::create_dir_all(&directory)?;
    Ok(directory.join("eggdone.sqlite3"))
}
