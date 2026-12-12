use std::path::Path;
use std::process::Command;

use eggdone_core::todos::*;
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, State, WebviewWindow};
use uuid::Uuid;

use crate::{
    db::{now_millis, Database},
    i18n::{AppLocale, I18nState},
    note_asset_store::{validate_safe_file_metadata, NoteAssetStore, NoteAttachmentCacheStats},
    note_attachment_sync, note_attachments, note_sync,
    notes::{self, Note},
    reminders,
    s3_sync::{
        self, AssetUploadOutcome, ConnectionTestResult, ManualSyncResult, SaveSyncSettings,
        SyncRuntime, SyncSettings, UploadOutcome,
    },
    sync::{self, SyncDocument},
    tray::{self, PanelState},
};

const FOCUS_WINDOW_WIDTH: f64 = 320.0;
const FOCUS_WINDOW_HEIGHT: f64 = 430.0;
const FOCUS_WINDOW_MIN_WIDTH: f64 = 300.0;
const FOCUS_WINDOW_MIN_HEIGHT: f64 = 390.0;
const FOCUS_COMPACT_WIDTH: f64 = 288.0;
const FOCUS_COMPACT_HEIGHT: f64 = 86.0;
const FOCUS_COMPACT_MIN_WIDTH: f64 = 260.0;
const FOCUS_COMPACT_MIN_HEIGHT: f64 = 80.0;

#[tauri::command]
pub fn list_todos(database: State<'_, Database>) -> Result<Vec<Todo>, String> {
    let connection = lock_database(&database)?;
    list_todos_from_connection(&connection)
}

#[tauri::command]
pub fn list_groups(database: State<'_, Database>) -> Result<Vec<TodoGroup>, String> {
    let connection = lock_database(&database)?;
    list_groups_from_connection(&connection)
}

#[tauri::command]
pub fn list_notes(database: State<'_, Database>) -> Result<Vec<Note>, String> {
    let connection = lock_database(&database)?;
    notes::list_active(&connection)
}

#[tauri::command]
pub fn create_note(
    title: String,
    content: String,
    color: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::create(&connection, &title, &content, &color)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn update_note(
    uuid: String,
    title: String,
    content: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::update(&connection, &uuid, &title, &content)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_note_pinned(
    uuid: String,
    pinned: bool,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::set_pinned(&connection, &uuid, pinned)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_note_color(
    uuid: String,
    color: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::set_color(&connection, &uuid, &color)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn delete_note(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::soft_delete(&connection, &uuid)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn restore_note(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Note, String> {
    let result = {
        let connection = lock_database(&database)?;
        notes::restore(&connection, &uuid)
    };
    emit_notes_changed_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn list_note_attachments(
    note_uuid: String,
    database: State<'_, Database>,
) -> Result<Vec<note_attachments::NoteAttachment>, String> {
    let connection = lock_database(&database)?;
    note_attachments::list_active_by_note(&connection, &note_uuid)
}

#[tauri::command]
pub fn reorder_note_attachments(
    note_uuid: String,
    ordered_uuids: Vec<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Vec<note_attachments::NoteAttachment>, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        note_attachments::reorder_active_by_note(&mut connection, &note_uuid, &ordered_uuids)
    };
    if result.is_ok() {
        let _ = app.emit_to("main", "note-attachments-changed", note_uuid);
    }
    result
}

#[tauri::command]
pub fn create_note_image_attachment(
    note_uuid: String,
    display_name: String,
    bytes: Vec<u8>,
    app: AppHandle,
    database: State<'_, Database>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<note_attachments::NoteAttachment, String> {
    let attachment_uuid = Uuid::new_v4().to_string();
    let prepared = asset_store.import_image_bytes(&bytes, &display_name, &attachment_uuid)?;
    let result = {
        let connection = lock_database(&database)?;
        let sort_order = note_attachments::list_active_by_note(&connection, &note_uuid)?
            .last()
            .map(|attachment| attachment.sort_order + 1_000)
            .unwrap_or(0);
        note_attachments::create_pending(
            &connection,
            &note_attachments::NewNoteAttachment {
                uuid: attachment_uuid.clone(),
                note_uuid: note_uuid.clone(),
                kind: "image".to_string(),
                display_name: prepared.display_name,
                mime_type: prepared.mime_type,
                byte_size: prepared.byte_size,
                sha256: prepared.sha256,
                preview_mime_type: Some(prepared.preview_mime_type),
                preview_byte_size: Some(prepared.preview_byte_size),
                preview_sha256: Some(prepared.preview_sha256),
                width: Some(prepared.width),
                height: Some(prepared.height),
                sort_order,
                local_original_path: prepared.local_original_path,
                local_preview_path: Some(prepared.local_preview_path),
            },
        )
    };
    if result.is_err() {
        let _ = asset_store.delete_asset(&attachment_uuid);
    } else {
        let _ = app.emit_to("main", "note-attachments-changed", note_uuid);
    }
    result
}

#[tauri::command]
pub fn create_note_file_attachment(
    note_uuid: String,
    display_name: String,
    bytes: Vec<u8>,
    app: AppHandle,
    database: State<'_, Database>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<note_attachments::NoteAttachment, String> {
    let attachment_uuid = Uuid::new_v4().to_string();
    let prepared = asset_store.import_file_bytes(&bytes, &display_name, &attachment_uuid)?;
    let result = {
        let connection = lock_database(&database)?;
        let sort_order = note_attachments::list_active_by_note(&connection, &note_uuid)?
            .last()
            .map(|attachment| attachment.sort_order + 1_000)
            .unwrap_or(0);
        note_attachments::create_pending(
            &connection,
            &note_attachments::NewNoteAttachment {
                uuid: attachment_uuid.clone(),
                note_uuid: note_uuid.clone(),
                kind: "file".to_string(),
                display_name: prepared.display_name,
                mime_type: prepared.mime_type,
                byte_size: prepared.byte_size,
                sha256: prepared.sha256,
                preview_mime_type: None,
                preview_byte_size: None,
                preview_sha256: None,
                width: None,
                height: None,
                sort_order,
                local_original_path: prepared.local_original_path,
                local_preview_path: None,
            },
        )
    };
    if result.is_err() {
        let _ = asset_store.delete_asset(&attachment_uuid);
    } else {
        let _ = app.emit_to("main", "note-attachments-changed", note_uuid);
    }
    result
}

#[tauri::command]
pub async fn read_note_attachment_preview(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<Vec<u8>, String> {
    let attachment = {
        let connection = lock_database(&database)?;
        note_attachments::require_by_uuid(&connection, &uuid)?
    };
    let expected_size = attachment
        .preview_byte_size
        .ok_or_else(|| "附件没有图片预览".to_string())?;
    let expected_sha256 = attachment
        .preview_sha256
        .as_deref()
        .ok_or_else(|| "附件没有图片预览".to_string())?;
    read_or_download_note_asset(
        &attachment,
        "preview.jpg",
        expected_size,
        expected_sha256,
        &app,
        &database,
        &runtime,
        &asset_store,
    )
    .await
}

#[tauri::command]
pub async fn read_note_attachment_original(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<Vec<u8>, String> {
    let attachment = {
        let connection = lock_database(&database)?;
        note_attachments::require_by_uuid(&connection, &uuid)?
    };
    read_or_download_note_asset(
        &attachment,
        "original",
        attachment.byte_size,
        &attachment.sha256,
        &app,
        &database,
        &runtime,
        &asset_store,
    )
    .await
}

#[tauri::command]
pub async fn open_note_file_attachment(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<(), String> {
    let attachment = {
        let connection = lock_database(&database)?;
        note_attachments::require_by_uuid(&connection, &uuid)?
    };
    if attachment.kind != "file" {
        return Err("只有普通附件可以使用系统默认程序打开".to_string());
    }
    validate_safe_file_metadata(&attachment.display_name, &attachment.mime_type)?;
    read_or_download_note_asset(
        &attachment,
        "original",
        attachment.byte_size,
        &attachment.sha256,
        &app,
        &database,
        &runtime,
        &asset_store,
    )
    .await?;
    let path = asset_store.prepare_file_for_open(&attachment.uuid, &attachment.display_name)?;
    open_with_default_application(&path)
}

fn open_with_default_application(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("附件文件不存在".to_string());
    }
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("explorer.exe");
        command.arg(path);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(path);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(path);
        command
    };
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法使用系统默认程序打开附件：{error}"))
}

#[tauri::command]
pub fn get_note_attachment_cache_stats(
    database: State<'_, Database>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<NoteAttachmentCacheStats, String> {
    let (attachments, pending_count) = {
        let connection = lock_database(&database)?;
        (
            note_attachments::list_for_local_cache(&connection)?,
            note_attachments::list_pending_transfers(&connection)?.len() as u64,
        )
    };
    let mut stats = asset_store.cache_stats(&attachments)?;
    stats.pending_count = pending_count;
    Ok(stats)
}

#[tauri::command]
pub fn clear_note_attachment_cache(
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<NoteAttachmentCacheStats, String> {
    let _sync_guard = runtime.acquire()?;
    let attachments = {
        let connection = lock_database(&database)?;
        note_attachments::list_for_local_cache(&connection)?
    };
    asset_store.clear_reclaimable_cache(&attachments)?;
    let (remaining, pending_count) = {
        let connection = lock_database(&database)?;
        note_attachments::clear_uploaded_local_cache_paths(&connection)?;
        (
            note_attachments::list_for_local_cache(&connection)?,
            note_attachments::list_pending_transfers(&connection)?.len() as u64,
        )
    };
    let mut stats = asset_store.cache_stats(&remaining)?;
    stats.pending_count = pending_count;
    let _ = app.emit_to("main", "note-attachment-cache-cleared", ());
    Ok(stats)
}

async fn read_or_download_note_asset(
    attachment: &note_attachments::NoteAttachment,
    file_name: &str,
    expected_size: i64,
    expected_sha256: &str,
    app: &AppHandle,
    database: &State<'_, Database>,
    runtime: &State<'_, SyncRuntime>,
    asset_store: &State<'_, NoteAssetStore>,
) -> Result<Vec<u8>, String> {
    if let Ok(bytes) =
        asset_store.read_asset_file(&attachment.uuid, file_name, expected_size, expected_sha256)
    {
        return Ok(bytes);
    }
    if !attachment.remote_uploaded {
        return Err("本地附件缺失或校验失败，请重新选择文件".to_string());
    }
    let _sync_guard = runtime.acquire()?;

    {
        let connection = lock_database(database)?;
        note_attachments::set_transfer_state(
            &connection,
            &attachment.uuid,
            "downloading",
            None,
            true,
        )?;
    }
    let _ = app.emit_to(
        "main",
        "note-attachments-changed",
        attachment.note_uuid.clone(),
    );

    let result: Result<Vec<u8>, String> = async {
        let prepared = {
            let connection = lock_database(database)?;
            s3_sync::prepare_manual_sync(&connection)?
        };
        let bytes = s3_sync::download_asset_bytes(
            runtime,
            &prepared,
            &attachment.uuid,
            file_name,
            expected_size,
            expected_sha256,
        )
        .await?;
        let relative_path = asset_store.write_downloaded_asset(
            &attachment.uuid,
            file_name,
            &bytes,
            expected_size,
            expected_sha256,
        )?;
        let connection = lock_database(database)?;
        note_attachments::set_cached_file(
            &connection,
            &attachment.uuid,
            file_name,
            &relative_path,
        )?;
        Ok(bytes)
    }
    .await;

    if let Err(error) = &result {
        if let Ok(connection) = lock_database(database) {
            let _ = note_attachments::set_download_failed(
                &connection,
                &attachment.uuid,
                file_name,
                error,
            );
        }
    }
    let _ = app.emit_to(
        "main",
        "note-attachments-changed",
        attachment.note_uuid.clone(),
    );
    result
}

#[tauri::command]
pub fn delete_note_attachment(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<note_attachments::NoteAttachment, String> {
    let result = {
        let connection = lock_database(&database)?;
        note_attachments::soft_delete(&connection, &uuid)
    };
    if let Ok(attachment) = &result {
        let _ = app.emit_to(
            "main",
            "note-attachments-changed",
            attachment.note_uuid.clone(),
        );
    }
    result
}

#[tauri::command]
pub fn restore_note_attachment(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<note_attachments::NoteAttachment, String> {
    let result = {
        let connection = lock_database(&database)?;
        note_attachments::restore(&connection, &uuid)
    };
    if let Ok(attachment) = &result {
        let _ = app.emit_to(
            "main",
            "note-attachments-changed",
            attachment.note_uuid.clone(),
        );
    }
    result
}

#[tauri::command]
pub fn retry_note_attachment(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<note_attachments::NoteAttachment, String> {
    let result = {
        let connection = lock_database(&database)?;
        let current = note_attachments::require_by_uuid(&connection, &uuid)?;
        if current.remote_uploaded {
            let state = if current.local_original_path.is_some() {
                "cached"
            } else {
                "remote_only"
            };
            note_attachments::set_transfer_state(&connection, &uuid, state, None, true)
        } else {
            note_attachments::set_transfer_state(&connection, &uuid, "pending_upload", None, false)
        }
    };
    if let Ok(attachment) = &result {
        let _ = app.emit_to(
            "main",
            "note-attachments-changed",
            attachment.note_uuid.clone(),
        );
    }
    result
}

#[tauri::command]
pub fn create_todo(
    title: String,
    group_uuid: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Todo, String> {
    let result = {
        let connection = lock_database(&database)?;
        create_todo_in_connection(&connection, &title, group_uuid)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn create_group(
    name: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoGroup, String> {
    let result = {
        let connection = lock_database(&database)?;
        create_group_in_connection(&connection, &name)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn update_group_name(
    uuid: String,
    name: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoGroup, String> {
    let result = {
        let connection = lock_database(&database)?;
        update_group_name_in_connection(&connection, &uuid, &name)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn update_group_color(
    uuid: String,
    color: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoGroup, String> {
    let result = {
        let connection = lock_database(&database)?;
        update_group_color_in_connection(&connection, &uuid, &color)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn delete_group(
    uuid: String,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoGroup, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        delete_group_in_connection(&mut connection, &uuid)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn reorder_groups(
    ordered_uuids: Vec<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Vec<TodoGroup>, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        reorder_groups_in_connection(&mut connection, &ordered_uuids)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_completed(
    id: i64,
    completed: bool,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoCompletion, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        set_todo_completed_in_connection(&mut connection, id, completed)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_completed_by_uuid(
    uuid: String,
    completed: bool,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoCompletion, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        let id =
            find_todo_id_by_uuid(&connection, &uuid)?.ok_or_else(|| "任务不存在".to_string())?;
        set_todo_completed_in_connection(&mut connection, id, completed)
    };
    refresh_badge_after_success(&app, &result);
    app.emit_to("main", "todos-changed", ())
        .map_err(|error| error.to_string())?;
    result
}

#[tauri::command]
pub fn update_todo_title(
    id: i64,
    title: String,
    repeat_scope: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoEdit, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        update_todo_title_in_connection(&mut connection, id, &title, repeat_scope.as_deref())
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn update_todo_note(
    id: i64,
    note: Option<String>,
    repeat_scope: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoEdit, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        update_todo_note_in_connection(&mut connection, id, note, repeat_scope.as_deref())
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_pinned(
    id: i64,
    pinned: bool,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Todo, String> {
    let result = {
        let connection = lock_database(&database)?;
        set_todo_pinned_in_connection(&connection, id, pinned)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_priority(
    id: i64,
    priority: i64,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Todo, String> {
    let result = {
        let connection = lock_database(&database)?;
        set_todo_priority_in_connection(&connection, id, priority)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_schedule(
    id: i64,
    due_date: Option<String>,
    due_at: Option<i64>,
    reminder_at: Option<i64>,
    repeat_rule: Option<String>,
    repeat_scope: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoEdit, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        set_todo_schedule_in_connection(
            &mut connection,
            id,
            due_date,
            due_at,
            reminder_at,
            repeat_rule,
            repeat_scope.as_deref(),
        )
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn set_todo_group(
    id: i64,
    group_uuid: Option<String>,
    repeat_scope: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoEdit, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        set_todo_group_in_connection(&mut connection, id, group_uuid, repeat_scope.as_deref())
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn reorder_todos(
    ordered_ids: Vec<i64>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Vec<Todo>, String> {
    let result = {
        let mut connection = lock_database(&database)?;
        reorder_todos_in_connection(&mut connection, &ordered_ids)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn delete_todo(
    id: i64,
    repeat_scope: Option<String>,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<TodoDeletion, String> {
    let result = {
        let connection = lock_database(&database)?;
        soft_delete_todo_in_connection(&connection, id, repeat_scope.as_deref())
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn restore_todo(
    id: i64,
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<Todo, String> {
    let result = {
        let connection = lock_database(&database)?;
        restore_todo_in_connection(&connection, id)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn clear_completed_todos(
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<usize, String> {
    let result = {
        let connection = lock_database(&database)?;
        clear_completed_todos_in_connection(&connection)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn archive_completed_todos(
    app: AppHandle,
    database: State<'_, Database>,
) -> Result<usize, String> {
    let result = {
        let connection = lock_database(&database)?;
        archive_completed_todos_in_connection(&connection)
    };
    refresh_badge_after_success(&app, &result);
    result
}

#[tauri::command]
pub fn hide_panel(window: WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_focus_window(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("focus") else {
        return Err(crate::error_codes::coded(
            crate::error_codes::FOCUS_UNAVAILABLE,
            "focus window is not initialized",
        ));
    };
    window.show().map_err(|error| {
        crate::error_codes::coded(crate::error_codes::FOCUS_UNAVAILABLE, error.to_string())
    })?;
    window.set_focus().map_err(|error| {
        crate::error_codes::coded(crate::error_codes::FOCUS_UNAVAILABLE, error.to_string())
    })
}

#[tauri::command]
pub fn hide_focus_window(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("focus") else {
        return Ok(());
    };
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_focus_window_compact(app: AppHandle, compact: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window("focus") else {
        return Ok(());
    };

    let min_size = if compact {
        LogicalSize::new(FOCUS_COMPACT_MIN_WIDTH, FOCUS_COMPACT_MIN_HEIGHT)
    } else {
        LogicalSize::new(FOCUS_WINDOW_MIN_WIDTH, FOCUS_WINDOW_MIN_HEIGHT)
    };
    let size = if compact {
        LogicalSize::new(FOCUS_COMPACT_WIDTH, FOCUS_COMPACT_HEIGHT)
    } else {
        LogicalSize::new(FOCUS_WINDOW_WIDTH, FOCUS_WINDOW_HEIGHT)
    };

    if compact {
        window
            .set_min_size(Some(Size::Logical(min_size)))
            .map_err(|error| error.to_string())?;
        window
            .set_size(Size::Logical(size))
            .map_err(|error| error.to_string())?;
    } else {
        window
            .set_size(Size::Logical(size))
            .map_err(|error| error.to_string())?;
        window
            .set_min_size(Some(Size::Logical(min_size)))
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub fn publish_focus_notification(app: AppHandle, completed_phase: String) -> Result<(), String> {
    reminders::deliver_focus_notification(&app, &completed_phase)
        .map_err(|error| crate::error_codes::coded(crate::error_codes::REMINDER_FAILED, error))
}

#[tauri::command]
pub fn update_focus_tray_tooltip(
    app: AppHandle,
    phase: String,
    remaining_ms: u64,
    title: Option<String>,
) -> Result<(), String> {
    tray::update_focus_tooltip(&app, &phase, remaining_ms, title.as_deref());
    Ok(())
}

#[tauri::command]
pub fn restore_tray_task_tooltip(app: AppHandle) -> Result<(), String> {
    app.state::<I18nState>().clear_focus_tooltip();
    tray::update_task_badge(&app);
    Ok(())
}

#[tauri::command]
pub fn set_runtime_locale(
    locale: String,
    app: AppHandle,
    i18n_state: State<'_, I18nState>,
) -> Result<(), String> {
    let locale = AppLocale::from_code(&locale)?;
    i18n_state.set_locale(locale);
    if let Some(window) = app.get_webview_window("main") {
        window
            .set_title(locale.app_title())
            .map_err(|error| error.to_string())?;
    }
    if let Some(window) = app.get_webview_window("focus") {
        window
            .set_title(locale.focus_window_title())
            .map_err(|error| error.to_string())?;
    }
    tray::update_task_badge(&app);
    Ok(())
}

#[tauri::command]
pub fn mark_panel_interaction(panel_state: State<'_, PanelState>) {
    panel_state.mark_internal_interaction();
}

#[tauri::command]
pub fn toggle_panel_from_shortcut(app: AppHandle) {
    if crate::tray::toggle_panel(&app, None) {
        let _ = app.emit_to("main", "focus-new-todo", ());
    }
}

#[tauri::command]
pub fn prepare_sync_document(database: State<'_, Database>) -> Result<SyncDocument, String> {
    let connection = lock_database(&database)?;
    sync::build_document(&connection, now_millis())
}

#[tauri::command]
pub fn apply_remote_sync_document(
    remote: SyncDocument,
    database: State<'_, Database>,
) -> Result<SyncDocument, String> {
    let mut connection = lock_database(&database)?;
    sync::merge_remote_document(&mut connection, &remote, now_millis())
}

#[tauri::command]
pub fn get_sync_settings(database: State<'_, Database>) -> Result<SyncSettings, String> {
    let connection = lock_database(&database)?;
    s3_sync::get_settings(&connection)
}

#[tauri::command]
pub fn save_sync_settings(
    settings: SaveSyncSettings,
    database: State<'_, Database>,
) -> Result<SyncSettings, String> {
    let connection = lock_database(&database)?;
    s3_sync::save_settings(&connection, settings)
}

#[tauri::command]
pub fn delete_sync_credentials(database: State<'_, Database>) -> Result<(), String> {
    let connection = lock_database(&database)?;
    s3_sync::delete_credentials(&connection)
}

#[tauri::command]
pub async fn test_sync_connection(
    database: State<'_, Database>,
) -> Result<ConnectionTestResult, String> {
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_connection_test(&connection)?
    };
    s3_sync::test_connection(prepared)
        .await
        .map_err(crate::error_codes::sync)
}

#[tauri::command]
pub async fn get_remote_sync_state(
    database: State<'_, Database>,
) -> Result<s3_sync::RemoteSyncState, String> {
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_manual_sync(&connection)?
    };
    s3_sync::get_remote_state(&prepared)
        .await
        .map_err(crate::error_codes::sync)
}

#[tauri::command]
pub async fn upload_note_asset(
    attachment_uuid: String,
    file_name: String,
    content_type: String,
    expected_size: i64,
    expected_sha256: String,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<AssetUploadOutcome, String> {
    let bytes = asset_store.read_asset_file(
        &attachment_uuid,
        &file_name,
        expected_size,
        &expected_sha256,
    )?;
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_manual_sync(&connection)?
    };
    s3_sync::upload_immutable_asset(
        &runtime,
        &prepared,
        &attachment_uuid,
        &file_name,
        &bytes,
        &content_type,
        &expected_sha256,
    )
    .await
}

#[tauri::command]
pub async fn download_note_asset(
    attachment_uuid: String,
    file_name: String,
    expected_size: i64,
    expected_sha256: String,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<String, String> {
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_manual_sync(&connection)?
    };
    let bytes = s3_sync::download_asset_bytes(
        &runtime,
        &prepared,
        &attachment_uuid,
        &file_name,
        expected_size,
        &expected_sha256,
    )
    .await?;
    asset_store.write_downloaded_asset(
        &attachment_uuid,
        &file_name,
        &bytes,
        expected_size,
        &expected_sha256,
    )
}

#[tauri::command]
pub async fn delete_remote_note_asset(
    attachment_uuid: String,
    file_name: String,
    expected_size: i64,
    expected_sha256: String,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
) -> Result<bool, String> {
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_manual_sync(&connection)?
    };
    s3_sync::delete_asset_if_matches(
        &runtime,
        &prepared,
        &attachment_uuid,
        &file_name,
        expected_size,
        &expected_sha256,
    )
    .await
}

#[tauri::command]
pub async fn sync_now(
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<ManualSyncResult, String> {
    sync_now_inner(app, database, runtime, asset_store)
        .await
        .map_err(crate::error_codes::sync)
}

async fn sync_now_inner(
    app: AppHandle,
    database: State<'_, Database>,
    runtime: State<'_, SyncRuntime>,
    asset_store: State<'_, NoteAssetStore>,
) -> Result<ManualSyncResult, String> {
    let _guard = runtime.acquire()?;
    let prepared = {
        let connection = lock_database(&database)?;
        s3_sync::prepare_manual_sync(&connection)?
    };
    let mut todo_remote = s3_sync::download_remote(&prepared).await?;
    let mut todo_conflict_retried = false;
    let todo_count = loop {
        let merged = {
            let mut connection = lock_database(&database)?;
            match &todo_remote.document {
                Some(document) => {
                    sync::merge_remote_document(&mut connection, document, now_millis())?
                }
                None => sync::build_document(&connection, now_millis())?,
            }
        };
        tray::update_task_badge(&app);
        let _ = app.emit_to("main", "todos-changed", ());

        match s3_sync::upload_document(&prepared, &merged, &todo_remote).await? {
            UploadOutcome::Success => break merged.todos.len(),
            UploadOutcome::Conflict if !todo_conflict_retried => {
                todo_conflict_retried = true;
                todo_remote = s3_sync::download_remote(&prepared).await?;
            }
            UploadOutcome::Conflict => {
                return Err("远端文件持续发生变化，已停止上传并保留本地数据".to_string());
            }
        }
    };

    let mut note_remote = s3_sync::download_note_remote(&prepared)
        .await
        .map_err(|error| format!("便签同步失败：{error}"))?;
    let mut note_conflict_retried = false;
    let note_count = loop {
        let merged = {
            let mut connection = lock_database(&database)?;
            match &note_remote.document {
                Some(document) => {
                    note_sync::merge_remote_document(&mut connection, document, now_millis())?
                }
                None => note_sync::build_document(&connection, now_millis())?,
            }
        };
        match s3_sync::upload_note_document(&prepared, &merged, &note_remote)
            .await
            .map_err(|error| format!("便签同步失败：{error}"))?
        {
            UploadOutcome::Success => {
                let _ = app.emit_to("main", "notes-changed", ());
                break merged.notes.len();
            }
            UploadOutcome::Conflict if !note_conflict_retried => {
                note_conflict_retried = true;
                note_remote = s3_sync::download_note_remote(&prepared)
                    .await
                    .map_err(|error| format!("便签同步失败：{error}"))?;
            }
            UploadOutcome::Conflict => {
                return Err("便签远端文件持续发生变化，已停止上传并保留本地数据".to_string());
            }
        }
    };

    let pending_attachments = {
        let connection = lock_database(&database)?;
        note_attachments::list_pending_transfers(&connection)?
    };
    let pending_attachment_count_before = pending_attachments.len();
    for attachment in pending_attachments {
        {
            let connection = lock_database(&database)?;
            note_attachments::set_transfer_state(
                &connection,
                &attachment.uuid,
                "uploading",
                None,
                false,
            )?;
        }
        let upload_result: Result<(), String> = async {
            let original = asset_store.read_asset_file(
                &attachment.uuid,
                "original",
                attachment.byte_size,
                &attachment.sha256,
            )?;
            s3_sync::upload_immutable_asset(
                &runtime,
                &prepared,
                &attachment.uuid,
                "original",
                &original,
                &attachment.mime_type,
                &attachment.sha256,
            )
            .await?;
            if attachment.kind == "image" {
                let preview_size = attachment
                    .preview_byte_size
                    .ok_or_else(|| "图片附件缺少预览大小".to_string())?;
                let preview_sha256 = attachment
                    .preview_sha256
                    .as_deref()
                    .ok_or_else(|| "图片附件缺少预览摘要".to_string())?;
                let preview = asset_store.read_asset_file(
                    &attachment.uuid,
                    "preview.jpg",
                    preview_size,
                    preview_sha256,
                )?;
                s3_sync::upload_immutable_asset(
                    &runtime,
                    &prepared,
                    &attachment.uuid,
                    "preview.jpg",
                    &preview,
                    "image/jpeg",
                    preview_sha256,
                )
                .await?;
            }
            Ok(())
        }
        .await;
        let connection = lock_database(&database)?;
        match upload_result {
            Ok(()) => {
                note_attachments::set_transfer_state(
                    &connection,
                    &attachment.uuid,
                    "uploaded",
                    None,
                    true,
                )?;
            }
            Err(error) => {
                note_attachments::set_transfer_state(
                    &connection,
                    &attachment.uuid,
                    "failed",
                    Some(&error),
                    false,
                )?;
                return Err(format!(
                    "附件二进制同步失败（待同步 {pending_attachment_count_before} 个）：{error}"
                ));
            }
        }
    }

    let mut attachment_remote = s3_sync::download_note_attachment_remote(&prepared)
        .await
        .map_err(|error| format!("附件元数据同步失败：{error}"))?;
    let mut attachment_conflict_retried = false;
    let (note_attachment_count, synced_attachment_document) = loop {
        let merged = {
            let mut connection = lock_database(&database)?;
            match &attachment_remote.document {
                Some(document) => note_attachment_sync::merge_remote_document(
                    &mut connection,
                    document,
                    now_millis(),
                )?,
                None => note_attachment_sync::build_document(&connection, now_millis())?,
            }
        };
        match s3_sync::upload_note_attachment_document(&prepared, &merged, &attachment_remote)
            .await
            .map_err(|error| format!("附件元数据同步失败：{error}"))?
        {
            UploadOutcome::Success => break (merged.attachments.len(), merged),
            UploadOutcome::Conflict if !attachment_conflict_retried => {
                attachment_conflict_retried = true;
                attachment_remote = s3_sync::download_note_attachment_remote(&prepared)
                    .await
                    .map_err(|error| format!("附件元数据同步失败：{error}"))?;
            }
            UploadOutcome::Conflict => {
                return Err("附件元数据持续发生变化，已停止上传并保留本地数据".to_string());
            }
        }
    };
    let pending_attachment_count = {
        let connection = lock_database(&database)?;
        note_attachment_sync::mark_document_synced(&connection, &synced_attachment_document)?;
        note_attachments::list_pending_transfers(&connection)?.len()
    };
    let cleanup_summary = cleanup_remote_note_assets(
        &runtime,
        &prepared,
        &synced_attachment_document,
        now_millis(),
    )
    .await;
    let _ = app.emit_to("main", "notes-changed", ());

    let state = s3_sync::get_remote_state(&prepared).await.ok();
    let conflict_retried =
        todo_conflict_retried || note_conflict_retried || attachment_conflict_retried;
    let sync_message = if conflict_retried {
        "检测到远端更新，重新合并后同步完成".to_string()
    } else {
        "任务、便签和附件同步完成".to_string()
    };
    Ok(ManualSyncResult {
        message: cleanup_summary.append_to(sync_message),
        todo_count,
        note_count,
        note_attachment_count,
        pending_attachment_count,
        conflict_retried,
        todo_remote_etag: state.as_ref().and_then(|value| value.todo_etag.clone()),
        note_remote_etag: state.as_ref().and_then(|value| value.note_etag.clone()),
        note_attachment_remote_etag: state.and_then(|value| value.note_attachment_etag),
    })
}

#[derive(Default)]
struct RemoteAssetCleanupSummary {
    deleted_object_count: usize,
    error: Option<String>,
}

impl RemoteAssetCleanupSummary {
    fn append_to(&self, message: String) -> String {
        if let Some(error) = &self.error {
            return format!("{message}；远端附件清理未完成：{error}");
        }
        if self.deleted_object_count > 0 {
            return format!(
                "{message}，已清理远端附件 {} 个文件",
                self.deleted_object_count
            );
        }
        message
    }
}

async fn cleanup_remote_note_assets(
    runtime: &SyncRuntime,
    prepared: &s3_sync::PreparedManualSync,
    document: &note_attachment_sync::NoteAttachmentSyncDocument,
    now: i64,
) -> RemoteAssetCleanupSummary {
    let mut summary = RemoteAssetCleanupSummary::default();
    for attachment in note_attachment_sync::remote_cleanup_candidates(document, now) {
        let original = s3_sync::delete_asset_if_matches(
            runtime,
            prepared,
            &attachment.uuid,
            "original",
            attachment.byte_size,
            &attachment.sha256,
        )
        .await;
        match original {
            Ok(true) => summary.deleted_object_count += 1,
            Ok(false) => {}
            Err(error) => {
                summary.error = Some(error);
                return summary;
            }
        }

        if attachment.kind != "image" {
            continue;
        }
        let (Some(preview_size), Some(preview_sha256)) = (
            attachment.preview_byte_size,
            attachment.preview_sha256.as_deref(),
        ) else {
            summary.error = Some("图片附件墓碑缺少预览校验信息".to_string());
            return summary;
        };
        let preview = s3_sync::delete_asset_if_matches(
            runtime,
            prepared,
            &attachment.uuid,
            "preview.jpg",
            preview_size,
            preview_sha256,
        )
        .await;
        match preview {
            Ok(true) => summary.deleted_object_count += 1,
            Ok(false) => {}
            Err(error) => {
                summary.error = Some(error);
                return summary;
            }
        }
    }
    summary
}

fn refresh_badge_after_success<T>(app: &AppHandle, result: &Result<T, String>) {
    if result.is_ok() {
        tray::update_task_badge(app);
    }
}

fn emit_notes_changed_after_success<T>(app: &AppHandle, result: &Result<T, String>) {
    if result.is_ok() {
        let _ = app.emit_to("main", "notes-changed", ());
    }
}

fn lock_database<'a>(
    database: &'a State<'_, Database>,
) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    database
        .connection
        .lock()
        .map_err(|_| "数据库锁不可用".to_string())
}
