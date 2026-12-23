use chrono::Datelike;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use uuid::Uuid;

use crate::db::{device_id, now_millis};
use crate::schedule::{
    local_date_from_timestamp, next_repeat_due_date, parse_date, timestamp_for_local_date,
};

const TODO_NOTE_MAX_CHARS: usize = 1000;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Todo {
    id: i64,
    uuid: String,
    title: String,
    note: Option<String>,
    group_uuid: Option<String>,
    completed: bool,
    pinned: bool,
    priority: i64,
    sort_order: i64,
    created_at: i64,
    updated_at: i64,
    completed_at: Option<i64>,
    deleted_at: Option<i64>,
    archived_at: Option<i64>,
    due_date: Option<String>,
    due_at: Option<i64>,
    reminder_at: Option<i64>,
    repeat_rule: Option<String>,
    repeat_next_due_date: Option<String>,
    repeat_series_uuid: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TodoCompletion {
    updated_todo: Todo,
    created_todo: Option<Todo>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TodoDeletion {
    deleted_todos: Vec<Todo>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TodoEdit {
    updated_todos: Vec<Todo>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TodoGroup {
    id: i64,
    uuid: String,
    name: String,
    color: String,
    sort_order: i64,
    created_at: i64,
    updated_at: i64,
    deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RepeatEditScope {
    Single,
    Future,
}

pub fn list_todos_from_connection(connection: &Connection) -> Result<Vec<Todo>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT
                id, uuid, title, note, group_uuid, completed, pinned, priority, sort_order,
                created_at, updated_at, completed_at, deleted_at, archived_at,
                due_date, due_at, reminder_at,
                repeat_rule, repeat_next_due_date, repeat_series_uuid
            FROM todos
            WHERE deleted_at IS NULL AND archived_at IS NULL
            ORDER BY completed ASC, pinned DESC, sort_order ASC, created_at DESC, uuid DESC
            ",
        )
        .map_err(database_error)?;

    let rows = statement.query_map([], map_todo).map_err(database_error)?;

    rows.collect::<Result<Vec<_>, _>>().map_err(database_error)
}

pub fn list_groups_from_connection(connection: &Connection) -> Result<Vec<TodoGroup>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT id, uuid, name, color, sort_order, created_at, updated_at, deleted_at
            FROM groups
            WHERE deleted_at IS NULL
            ORDER BY sort_order ASC, created_at ASC, id ASC
            ",
        )
        .map_err(database_error)?;

    let rows = statement.query_map([], map_group).map_err(database_error)?;

    rows.collect::<Result<Vec<_>, _>>().map_err(database_error)
}

pub fn create_todo_in_connection(
    connection: &Connection,
    title: &str,
    group_uuid: Option<String>,
) -> Result<Todo, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("任务内容不能为空".to_string());
    }
    let group_uuid = normalize_group_uuid(connection, group_uuid)?;

    let now = now_millis();
    let uuid = Uuid::new_v4().to_string();
    let updated_by = device_id(connection).map_err(database_error)?;
    let sort_order: i64 = connection
        .query_row(
            "
            SELECT COALESCE(MIN(sort_order), 1024) - 1024
            FROM todos
            WHERE deleted_at IS NULL AND archived_at IS NULL
            ",
            [],
            |row| row.get(0),
        )
        .map_err(database_error)?;

    connection
        .execute(
            "
            INSERT INTO todos (
                uuid, title, note, group_uuid, completed, pinned, priority, sort_order,
                created_at, updated_at, completed_at, deleted_at, archived_at,
                due_date, due_at, reminder_at,
                repeat_rule, repeat_next_due_date, repeat_series_uuid, updated_by
            )
            VALUES (?1, ?2, NULL, ?3, 0, 0, 0, ?4, ?5, ?5, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?6)
            ",
            params![uuid, title, group_uuid, sort_order, now, updated_by],
        )
        .map_err(database_error)?;

    find_todo(connection, connection.last_insert_rowid())?
        .ok_or_else(|| "新建任务后未能读取记录".to_string())
}

pub fn create_group_in_connection(
    connection: &Connection,
    name: &str,
) -> Result<TodoGroup, String> {
    let name = normalize_group_name(name)?;
    let now = now_millis();
    let uuid = Uuid::new_v4().to_string();
    let sort_order: i64 = connection
        .query_row(
            "
            SELECT COALESCE(MAX(sort_order), -1024) + 1024
            FROM groups
            WHERE deleted_at IS NULL
            ",
            [],
            |row| row.get(0),
        )
        .map_err(database_error)?;

    connection
        .execute(
            "
            INSERT INTO groups (
                uuid, name, color, sort_order, created_at, updated_at, deleted_at, updated_by
            )
            VALUES (?1, ?2, 'yellow', ?3, ?4, ?4, NULL, ?5)
            ",
            params![
                uuid,
                name,
                sort_order,
                now,
                device_id(connection).map_err(database_error)?,
            ],
        )
        .map_err(database_error)?;

    find_group(connection, connection.last_insert_rowid())?
        .ok_or_else(|| "新建分组后未能读取记录".to_string())
}

pub fn update_group_name_in_connection(
    connection: &Connection,
    uuid: &str,
    name: &str,
) -> Result<TodoGroup, String> {
    let uuid = normalize_existing_group_uuid(connection, uuid)?;
    let name = normalize_group_name(name)?;
    let changed = connection
        .execute(
            "
            UPDATE groups
            SET name = ?1, updated_at = ?2, updated_by = ?3
            WHERE uuid = ?4 AND deleted_at IS NULL
            ",
            params![
                name,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                uuid,
            ],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("分组不存在".to_string());
    }

    find_group_by_uuid(connection, &uuid)?.ok_or_else(|| "重命名后未能读取分组".to_string())
}

pub fn update_group_color_in_connection(
    connection: &Connection,
    uuid: &str,
    color: &str,
) -> Result<TodoGroup, String> {
    let uuid = normalize_existing_group_uuid(connection, uuid)?;
    let color = normalize_group_color(color)?;
    let changed = connection
        .execute(
            "
            UPDATE groups
            SET color = ?1, updated_at = ?2, updated_by = ?3
            WHERE uuid = ?4 AND deleted_at IS NULL
            ",
            params![
                color,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                uuid,
            ],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("分组不存在".to_string());
    }

    find_group_by_uuid(connection, &uuid)?.ok_or_else(|| "改色后未能读取分组".to_string())
}

pub fn delete_group_in_connection(
    connection: &mut Connection,
    uuid: &str,
) -> Result<TodoGroup, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let uuid = normalize_existing_group_uuid(&transaction, uuid)?;
    let now = now_millis();
    let updated_by = device_id(&transaction).map_err(database_error)?;
    let deleted_group = transaction
        .query_row(
            "
            UPDATE groups
            SET deleted_at = ?1, updated_at = ?1, updated_by = ?2
            WHERE uuid = ?3 AND deleted_at IS NULL
            RETURNING id, uuid, name, color, sort_order, created_at, updated_at, deleted_at
            ",
            params![now, updated_by, uuid],
            map_group,
        )
        .optional()
        .map_err(database_error)?
        .ok_or_else(|| "分组不存在".to_string())?;

    transaction
        .execute(
            "
            UPDATE todos
            SET group_uuid = NULL, updated_at = ?1, updated_by = ?2
            WHERE group_uuid = ?3
            ",
            params![now, updated_by, uuid],
        )
        .map_err(database_error)?;
    transaction
        .execute(
            "
            UPDATE memos
            SET group_uuid = NULL, updated_at = ?1, updated_by = ?2
            WHERE group_uuid = ?3
            ",
            params![now, updated_by, uuid],
        )
        .map_err(database_error)?;

    transaction.commit().map_err(database_error)?;
    Ok(deleted_group)
}

pub fn reorder_groups_in_connection(
    connection: &mut Connection,
    ordered_uuids: &[String],
) -> Result<Vec<TodoGroup>, String> {
    if ordered_uuids.is_empty() {
        return Ok(list_groups_from_connection(connection)?);
    }

    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;
    let transaction = connection.transaction().map_err(database_error)?;
    for (index, uuid) in ordered_uuids.iter().enumerate() {
        let uuid = normalize_group_uuid_format(uuid)?;
        let changed = transaction
            .execute(
                "
                UPDATE groups
                SET sort_order = ?1, updated_at = ?2, updated_by = ?3
                WHERE uuid = ?4 AND deleted_at IS NULL
                ",
                params![index as i64 * 1024, now, updated_by, uuid],
            )
            .map_err(database_error)?;
        if changed == 0 {
            return Err("排序中包含不存在的分组".to_string());
        }
    }
    transaction.commit().map_err(database_error)?;

    list_groups_from_connection(connection)
}

pub fn set_todo_completed_in_connection(
    connection: &mut Connection,
    id: i64,
    completed: bool,
) -> Result<TodoCompletion, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let before = find_todo(&transaction, id)?.ok_or_else(|| "任务不存在".to_string())?;
    let now = now_millis();
    let updated_by = device_id(&transaction).map_err(database_error)?;
    let changed = transaction
        .execute(
            "
            UPDATE todos
            SET
                completed = ?1,
                completed_at = CASE WHEN ?1 = 1 THEN ?2 ELSE NULL END,
                updated_at = ?2,
                updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
            params![completed, now, updated_by, id],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    let created_id = if completed && !before.completed {
        create_next_repeat_instance(&transaction, &before, now, &updated_by)?
    } else {
        None
    };

    let updated_todo =
        find_todo(&transaction, id)?.ok_or_else(|| "更新后未能读取任务".to_string())?;
    let created_todo = created_id
        .map(|id| find_todo(&transaction, id))
        .transpose()?
        .flatten();
    transaction.commit().map_err(database_error)?;
    Ok(TodoCompletion {
        updated_todo,
        created_todo,
    })
}

pub(crate) fn update_details(
    connection: &mut Connection,
    id: i64,
    title: String,
    note: Option<String>,
    priority: i64,
    scope: String,
    expected_updated_at: i64,
) -> Result<(), String> {
    // Lock before checking the version, including when a CLI writer is active.
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let old = find_todo(&tx, id)?
        .filter(|t| {
            t.deleted_at.is_none() && t.archived_at.is_none() && t.updated_at == expected_updated_at
        })
        .ok_or("任务已被修改或删除，请保留草稿后重新打开")?;
    if old.title != title {
        write_title(&tx, id, &title, Some(&scope))?;
    }
    if old.note != note {
        write_note(&tx, id, note, Some(&scope))?;
    }
    if old.priority != priority {
        set_todo_priority_in_connection(&tx, id, priority)?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn update_todo_title_in_connection(
    connection: &mut Connection,
    id: i64,
    title: &str,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let tx = connection.transaction().map_err(database_error)?;
    let result = write_title(&tx, id, title, repeat_scope)?;
    tx.commit().map_err(database_error)?;
    Ok(result)
}

fn write_title(
    connection: &Connection,
    id: i64,
    title: &str,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("任务内容不能为空".to_string());
    }
    let target = find_todo(connection, id)?
        .filter(|todo| todo.deleted_at.is_none() && todo.archived_at.is_none())
        .ok_or_else(|| "任务不存在".to_string())?;
    let scope = normalize_repeat_edit_scope(repeat_scope)?;
    let ids = repeat_edit_ids(connection, &target, scope)?;
    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;

    let mut changed = 0;
    for todo_id in &ids {
        changed += connection
            .execute(
                "
            UPDATE todos
            SET title = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
                params![title, now, updated_by, todo_id],
            )
            .map_err(database_error)?;
    }

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    Ok(TodoEdit {
        updated_todos: find_todos_by_ids(connection, &ids)?,
    })
}

pub fn update_todo_note_in_connection(
    connection: &mut Connection,
    id: i64,
    note: Option<String>,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let tx = connection.transaction().map_err(database_error)?;
    let result = write_note(&tx, id, note, repeat_scope)?;
    tx.commit().map_err(database_error)?;
    Ok(result)
}

fn write_note(
    connection: &Connection,
    id: i64,
    note: Option<String>,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let note = normalize_todo_note(note)?;
    let target = find_todo(connection, id)?
        .filter(|todo| todo.deleted_at.is_none() && todo.archived_at.is_none())
        .ok_or_else(|| "任务不存在".to_string())?;
    let scope = normalize_repeat_edit_scope(repeat_scope)?;
    let ids = repeat_edit_ids(connection, &target, scope)?;
    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;

    let mut changed = 0;
    for todo_id in &ids {
        changed += connection
            .execute(
                "
            UPDATE todos
            SET note = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
                params![note, now, updated_by, todo_id],
            )
            .map_err(database_error)?;
    }

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    Ok(TodoEdit {
        updated_todos: find_todos_by_ids(connection, &ids)?,
    })
}

pub fn set_todo_pinned_in_connection(
    connection: &Connection,
    id: i64,
    pinned: bool,
) -> Result<Todo, String> {
    let changed = connection
        .execute(
            "
            UPDATE todos
            SET pinned = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
            params![
                pinned,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id
            ],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    find_todo(connection, id)?.ok_or_else(|| "置顶后未能读取任务".to_string())
}

pub fn set_todo_priority_in_connection(
    connection: &Connection,
    id: i64,
    priority: i64,
) -> Result<Todo, String> {
    let priority = normalize_todo_priority(priority)?;
    let changed = connection
        .execute(
            "
            UPDATE todos
            SET priority = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
            params![
                priority,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id
            ],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    find_todo(connection, id)?.ok_or_else(|| "更新重要级别后未能读取任务".to_string())
}

pub fn set_due_time_in_connection(
    connection: &mut Connection,
    id: i64,
    due_at: Option<i64>,
) -> Result<TodoEdit, String> {
    // Keep schedule fields that the compact picker doesn't edit.
    let current = find_todo(connection, id)?.ok_or_else(|| "任务不存在".to_string())?;
    set_todo_schedule_in_connection(
        connection,
        id,
        None,
        due_at,
        current.reminder_at,
        current.repeat_rule,
        None,
    )
}

pub fn set_todo_schedule_in_connection(
    connection: &mut Connection,
    id: i64,
    due_date: Option<String>,
    due_at: Option<i64>,
    reminder_at: Option<i64>,
    repeat_rule: Option<String>,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let due_date = normalize_due_date(due_date)?;
    let repeat_rule = normalize_repeat_rule(repeat_rule)?;
    if due_at.is_some_and(|value| value < 0) || reminder_at.is_some_and(|value| value < 0) {
        return Err("到期或提醒时间无效".to_string());
    }
    if due_date.is_some() && due_at.is_some() {
        return Err("纯日期任务不能同时设置具体到期时间".to_string());
    }
    if repeat_rule.is_some() && due_date.is_none() && due_at.is_none() {
        return Err("重复任务需要先设置到期时间".to_string());
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let current = find_todo(&transaction, id)?
        .filter(|todo| todo.deleted_at.is_none() && todo.archived_at.is_none())
        .ok_or_else(|| "任务不存在".to_string())?;
    let scope = normalize_repeat_edit_scope(repeat_scope)?;
    let ids = repeat_edit_ids(&transaction, &current, scope)?;
    let repeat_due_date = match (&repeat_rule, &due_date, due_at) {
        (Some(_), Some(date), _) => Some(date.clone()),
        (Some(_), None, Some(timestamp)) => Some(local_date_from_timestamp(timestamp)?),
        _ => None,
    };
    let repeat_next_due_date = match (&repeat_due_date, repeat_rule.as_deref()) {
        (Some(date), Some("monthly"))
            if current.repeat_rule.as_deref() == Some("monthly")
                && current.repeat_next_due_date.is_some()
                && todo_date(&current)?.as_deref() == Some(date) =>
        {
            // A time or reminder edit must not reset a short month's anchor.
            current.repeat_next_due_date.clone()
        }
        (Some(date), Some(rule)) => Some(next_repeat_due_date(date, rule)?),
        _ => None,
    };
    let repeat_series_uuid = repeat_rule.as_ref().map(|_| {
        current
            .repeat_series_uuid
            .clone()
            .unwrap_or(current.uuid.clone())
    });
    let now = now_millis();
    let updated_by = device_id(&transaction).map_err(database_error)?;

    let mut changed = 0;
    for todo_id in &ids {
        changed += transaction
            .execute(
                "
            UPDATE todos
            SET due_date = ?1, due_at = ?2, reminder_at = ?3,
                repeat_rule = ?4, repeat_next_due_date = ?5,
                repeat_series_uuid = ?6,
                updated_at = ?7, updated_by = ?8
            WHERE id = ?9 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
                params![
                    due_date,
                    due_at,
                    reminder_at,
                    repeat_rule,
                    repeat_next_due_date,
                    repeat_series_uuid,
                    now,
                    updated_by,
                    todo_id
                ],
            )
            .map_err(database_error)?;
    }

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    let updated_todos = find_todos_by_ids(&transaction, &ids)?;
    transaction.commit().map_err(database_error)?;
    Ok(TodoEdit { updated_todos })
}

pub fn set_todo_group_in_connection(
    connection: &mut Connection,
    id: i64,
    group_uuid: Option<String>,
    repeat_scope: Option<&str>,
) -> Result<TodoEdit, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let group_uuid = normalize_group_uuid(&transaction, group_uuid)?;
    let target = find_todo(&transaction, id)?
        .filter(|todo| todo.deleted_at.is_none() && todo.archived_at.is_none())
        .ok_or_else(|| "任务不存在".to_string())?;
    let scope = normalize_repeat_edit_scope(repeat_scope)?;
    let ids = repeat_edit_ids(&transaction, &target, scope)?;
    let now = now_millis();
    let updated_by = device_id(&transaction).map_err(database_error)?;

    let mut changed = 0;
    for todo_id in &ids {
        changed += transaction
            .execute(
                "
            UPDATE todos
            SET group_uuid = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
                params![group_uuid, now, updated_by, todo_id],
            )
            .map_err(database_error)?;
    }

    if changed == 0 {
        return Err("任务不存在".to_string());
    }

    let updated_todos = find_todos_by_ids(&transaction, &ids)?;
    transaction.commit().map_err(database_error)?;
    Ok(TodoEdit { updated_todos })
}

pub fn reorder_todos_in_connection(
    connection: &mut Connection,
    ordered_ids: &[i64],
) -> Result<Vec<Todo>, String> {
    if ordered_ids.is_empty() {
        return Ok(list_todos_from_connection(connection)?);
    }

    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;
    let transaction = connection.transaction().map_err(database_error)?;
    for (index, id) in ordered_ids.iter().enumerate() {
        let changed = transaction
            .execute(
                "
                UPDATE todos
                SET sort_order = ?1, updated_at = ?2, updated_by = ?3
                WHERE id = ?4 AND deleted_at IS NULL
                  AND archived_at IS NULL
                ",
                params![index as i64 * 1024, now, updated_by, id],
            )
            .map_err(database_error)?;
        if changed == 0 {
            return Err("排序中包含不存在的任务".to_string());
        }
    }
    transaction.commit().map_err(database_error)?;

    list_todos_from_connection(connection)
}

pub fn soft_delete_todo_in_connection(
    connection: &mut Connection,
    id: i64,
    repeat_scope: Option<&str>,
) -> Result<TodoDeletion, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let target = find_todo(&transaction, id)?
        .filter(|todo| todo.deleted_at.is_none() && todo.archived_at.is_none())
        .ok_or_else(|| "任务不存在".to_string())?;
    let scope = match repeat_scope.unwrap_or("single") {
        "single" => "single",
        "series" => "series",
        _ => return Err("删除范围无效".to_string()),
    };
    let now = now_millis();
    let updated_by = device_id(&transaction).map_err(database_error)?;

    let ids = if scope == "series" {
        let series_uuid = target
            .repeat_series_uuid
            .as_deref()
            .unwrap_or(target.uuid.as_str());
        let mut statement = transaction
            .prepare(
                "
                SELECT id
                FROM todos
                WHERE deleted_at IS NULL
                    AND archived_at IS NULL
                    AND (repeat_series_uuid = ?1 OR uuid = ?1)
                ORDER BY created_at ASC, id ASC
                ",
            )
            .map_err(database_error)?;
        let ids = statement
            .query_map(params![series_uuid], |row| row.get::<_, i64>(0))
            .map_err(database_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database_error)?;
        ids
    } else {
        vec![id]
    };

    if ids.is_empty() {
        return Err("任务不存在".to_string());
    }

    let mut changed = 0;
    for todo_id in &ids {
        changed += transaction
            .execute(
                "
                UPDATE todos
                SET deleted_at = ?1, updated_at = ?1, updated_by = ?2
                WHERE id = ?3 AND deleted_at IS NULL
                  AND archived_at IS NULL
                ",
                params![now, updated_by, todo_id],
            )
            .map_err(database_error)?;
    }

    if changed != ids.len() {
        return Err("任务不存在".to_string());
    }

    let deleted_todos = find_todos_by_ids(&transaction, &ids)?;
    transaction.commit().map_err(database_error)?;
    Ok(TodoDeletion { deleted_todos })
}

pub fn restore_todo_in_connection(connection: &Connection, id: i64) -> Result<Todo, String> {
    let changed = connection
        .execute(
            "
            UPDATE todos
            SET deleted_at = NULL, updated_at = ?1, updated_by = ?2,
                group_uuid = (SELECT uuid FROM groups WHERE uuid = todos.group_uuid AND deleted_at IS NULL)
            WHERE id = ?3 AND deleted_at IS NOT NULL
            ",
            params![
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id
            ],
        )
        .map_err(database_error)?;

    if changed == 0 {
        return Err("任务未删除或不存在".to_string());
    }

    find_todo(connection, id)?.ok_or_else(|| "恢复后未能读取任务".to_string())
}

pub fn clear_completed_todos_in_connection(connection: &Connection) -> Result<usize, String> {
    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;
    connection
        .execute(
            "
            UPDATE todos
            SET deleted_at = ?1, updated_at = ?1, updated_by = ?2
            WHERE completed = 1 AND deleted_at IS NULL AND archived_at IS NULL
            ",
            params![now, updated_by],
        )
        .map_err(database_error)
}

pub fn archive_completed_todos_in_connection(connection: &Connection) -> Result<usize, String> {
    let now = now_millis();
    let updated_by = device_id(connection).map_err(database_error)?;
    connection
        .execute(
            "
            UPDATE todos
            SET archived_at = ?1, updated_at = ?1, updated_by = ?2
            WHERE completed = 1 AND deleted_at IS NULL AND archived_at IS NULL
            ",
            params![now, updated_by],
        )
        .map_err(database_error)
}

fn find_todo(connection: &Connection, id: i64) -> Result<Option<Todo>, String> {
    connection
        .query_row(
            "
            SELECT
                id, uuid, title, note, group_uuid, completed, pinned, priority, sort_order,
                created_at, updated_at, completed_at, deleted_at, archived_at,
                due_date, due_at, reminder_at,
                repeat_rule, repeat_next_due_date, repeat_series_uuid
            FROM todos
            WHERE id = ?1
            ",
            params![id],
            map_todo,
        )
        .optional()
        .map_err(database_error)
}

pub fn find_todo_id_by_uuid(connection: &Connection, uuid: &str) -> Result<Option<i64>, String> {
    connection
        .query_row(
            "
            SELECT id
            FROM todos
            WHERE uuid = ?1
              AND deleted_at IS NULL
              AND archived_at IS NULL
            ",
            params![uuid],
            |row| row.get(0),
        )
        .optional()
        .map_err(database_error)
}

fn find_todos_by_ids(connection: &Connection, ids: &[i64]) -> Result<Vec<Todo>, String> {
    ids.iter()
        .map(|id| find_todo(connection, *id)?.ok_or_else(|| "更新后未能读取任务".to_string()))
        .collect()
}

fn repeat_edit_ids(
    connection: &Connection,
    target: &Todo,
    scope: RepeatEditScope,
) -> Result<Vec<i64>, String> {
    if scope == RepeatEditScope::Single {
        return Ok(vec![target.id]);
    }

    let Some(boundary_due_date) = todo_date(target)? else {
        return Ok(vec![target.id]);
    };
    let Some(series_uuid) = target.repeat_series_uuid.as_deref().or_else(|| {
        if target.repeat_rule.is_some() {
            Some(target.uuid.as_str())
        } else {
            None
        }
    }) else {
        return Ok(vec![target.id]);
    };

    let mut statement = connection
        .prepare(
            "
            SELECT DISTINCT id
            FROM todos
            WHERE deleted_at IS NULL
              AND archived_at IS NULL
              AND (
                id = ?1
                OR (
                  completed = 0
                  AND COALESCE(
                    due_date,
                    strftime('%Y-%m-%d', due_at / 1000, 'unixepoch', 'localtime')
                  ) >= ?2
                  AND (repeat_series_uuid = ?3 OR uuid = ?3)
                )
              )
            ORDER BY COALESCE(
              due_date,
              strftime('%Y-%m-%d', due_at / 1000, 'unixepoch', 'localtime')
            ) ASC, created_at ASC, id ASC
            ",
        )
        .map_err(database_error)?;
    let ids = statement
        .query_map(params![target.id, boundary_due_date, series_uuid], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(database_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database_error)?;

    if ids.is_empty() {
        Ok(vec![target.id])
    } else {
        Ok(ids)
    }
}

fn map_todo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Todo> {
    Ok(Todo {
        id: row.get(0)?,
        uuid: row.get(1)?,
        title: row.get(2)?,
        note: row.get(3)?,
        group_uuid: row.get(4)?,
        completed: row.get::<_, i64>(5)? != 0,
        pinned: row.get::<_, i64>(6)? != 0,
        priority: row.get(7)?,
        sort_order: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        completed_at: row.get(11)?,
        deleted_at: row.get(12)?,
        archived_at: row.get(13)?,
        due_date: row.get(14)?,
        due_at: row.get(15)?,
        reminder_at: row.get(16)?,
        repeat_rule: row.get(17)?,
        repeat_next_due_date: row.get(18)?,
        repeat_series_uuid: row.get(19)?,
    })
}

fn find_group(connection: &Connection, id: i64) -> Result<Option<TodoGroup>, String> {
    connection
        .query_row(
            "
            SELECT id, uuid, name, color, sort_order, created_at, updated_at, deleted_at
            FROM groups
            WHERE id = ?1
            ",
            params![id],
            map_group,
        )
        .optional()
        .map_err(database_error)
}

fn find_group_by_uuid(connection: &Connection, uuid: &str) -> Result<Option<TodoGroup>, String> {
    connection
        .query_row(
            "
            SELECT id, uuid, name, color, sort_order, created_at, updated_at, deleted_at
            FROM groups
            WHERE uuid = ?1
            ",
            params![uuid],
            map_group,
        )
        .optional()
        .map_err(database_error)
}

fn map_group(row: &rusqlite::Row<'_>) -> rusqlite::Result<TodoGroup> {
    Ok(TodoGroup {
        id: row.get(0)?,
        uuid: row.get(1)?,
        name: row.get(2)?,
        color: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        deleted_at: row.get(7)?,
    })
}

pub(crate) fn normalize_group_uuid(
    connection: &Connection,
    group_uuid: Option<String>,
) -> Result<Option<String>, String> {
    let Some(value) = group_uuid else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let trimmed = normalize_group_uuid_format(trimmed)?;
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM groups WHERE uuid = ?1 AND deleted_at IS NULL)",
            params![trimmed],
            |row| row.get(0),
        )
        .map_err(database_error)?;
    if !exists {
        return Err("分组不存在".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

pub(crate) fn normalize_existing_group_uuid(
    connection: &Connection,
    uuid: &str,
) -> Result<String, String> {
    let uuid = normalize_group_uuid_format(uuid.trim())?;
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM groups WHERE uuid = ?1 AND deleted_at IS NULL)",
            params![uuid],
            |row| row.get(0),
        )
        .map_err(database_error)?;
    if !exists {
        return Err("分组不存在".to_string());
    }
    Ok(uuid)
}

pub(crate) fn normalize_group_uuid_format(uuid: &str) -> Result<String, String> {
    if Uuid::parse_str(uuid).is_err() {
        return Err("分组 UUID 无效".to_string());
    }
    Ok(uuid.to_string())
}

fn normalize_group_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("分组名称不能为空".to_string());
    }
    if name.chars().count() > 30 {
        return Err("分组名称不能超过 30 个字符".to_string());
    }
    Ok(name.to_string())
}

fn normalize_todo_note(note: Option<String>) -> Result<Option<String>, String> {
    let Some(note) = note else {
        return Ok(None);
    };
    if note.trim().is_empty() {
        return Ok(None);
    }
    // Preserve blank lines and indentation in multiline notes.
    let note = if note.contains(['\n', '\r']) {
        note.as_str()
    } else {
        note.trim()
    };
    if note.chars().count() > TODO_NOTE_MAX_CHARS {
        return Err(format!("备注不能超过 {TODO_NOTE_MAX_CHARS} 个字符"));
    }
    Ok(Some(note.to_string()))
}

fn normalize_group_color(color: &str) -> Result<&str, String> {
    let color = color.trim();
    match color {
        "yellow" | "green" | "blue" | "peach" | "lavender" | "gray" => Ok(color),
        _ => Err("分组颜色不在预设范围内".to_string()),
    }
}

fn normalize_todo_priority(priority: i64) -> Result<i64, String> {
    match priority {
        0 | 1 => Ok(priority),
        _ => Err("任务重要级别无效".to_string()),
    }
}

fn normalize_due_date(due_date: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = due_date else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    parse_date(trimmed)?;
    Ok(Some(trimmed.to_string()))
}

fn normalize_repeat_rule(repeat_rule: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = repeat_rule else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed {
        "daily" | "weekly" | "monthly" | "weekdays" => Ok(Some(trimmed.to_string())),
        _ => Err("重复规则无效".to_string()),
    }
}

fn normalize_repeat_edit_scope(repeat_scope: Option<&str>) -> Result<RepeatEditScope, String> {
    match repeat_scope.unwrap_or("single") {
        "single" => Ok(RepeatEditScope::Single),
        "future" => Ok(RepeatEditScope::Future),
        _ => Err("编辑范围无效".to_string()),
    }
}

fn todo_date(todo: &Todo) -> Result<Option<String>, String> {
    match todo.due_at {
        Some(ms) => local_date_from_timestamp(ms).map(Some),
        None => Ok(todo.due_date.clone()),
    }
}

// Older clients scheduled the next month from the clamped day. Recover only
// when the exact completion that created this unedited instance is available.
fn legacy_monthly_anchor(
    connection: &Connection,
    source: &Todo,
    current: chrono::NaiveDate,
) -> Result<Option<u32>, String> {
    let Some(series) = source.repeat_series_uuid.as_deref() else {
        return Ok(None);
    };
    let parent_id: Option<i64> = connection
        .query_row(
            "SELECT MIN(id) FROM todos
         WHERE repeat_series_uuid = ?1 AND repeat_rule = 'monthly' AND completed = 1
           AND completed_at = ?2 AND repeat_next_due_date = ?3 AND id != ?4
         HAVING COUNT(*) = 1",
            params![series, source.created_at, current.to_string(), source.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(database_error)?;
    let Some(id) = parent_id else { return Ok(None) };
    let Some(parent) = find_todo(connection, id)? else {
        return Ok(None);
    };
    let date = todo_date(&parent)
        .ok()
        .flatten()
        .and_then(|s| parse_date(&s).ok());
    Ok(date
        .filter(|d| d.checked_add_months(chrono::Months::new(1)) == Some(current))
        .map(|d| d.day()))
}

fn create_next_repeat_instance(
    connection: &Connection,
    source: &Todo,
    now: i64,
    updated_by: &str,
) -> Result<Option<i64>, String> {
    let Some(rule) = source.repeat_rule.as_deref() else {
        return Ok(None);
    };
    let Some(mut next_due_date) = source.repeat_next_due_date.clone() else {
        return Ok(None);
    };
    let next_repeat_next_due_date = if rule == "monthly" {
        // Two successive Gregorian months always include a 31-day month. The
        // current and already scheduled dates together retain the intended day.
        let current = parse_date(&todo_date(source)?.ok_or("重复任务缺少到期日期")?)?;
        let next = parse_date(&next_due_date)?;
        let mut anchor = current.day().max(next.day());
        if source.created_at == source.updated_at
            && current.day() < 31
            && current.succ_opt().is_some_and(|d| d.day() == 1)
            && current.checked_add_months(chrono::Months::new(1)) == Some(next)
        {
            if let Some(day) = legacy_monthly_anchor(connection, source, current)? {
                anchor = day;
                next_due_date = next.with_day(day).unwrap_or(next).to_string();
            }
        }
        let following = parse_date(&next_repeat_due_date(&next_due_date, rule)?)?;
        following.with_day(anchor).unwrap_or(following).to_string()
    } else {
        next_repeat_due_date(&next_due_date, rule)?
    };
    let (due_date, due_at) = if source.due_at.is_some() {
        (
            None,
            Some(timestamp_for_local_date(&next_due_date, source.due_at)?),
        )
    } else {
        (Some(next_due_date), None)
    };
    let repeat_series_uuid = source
        .repeat_series_uuid
        .as_deref()
        .unwrap_or(source.uuid.as_str());
    let uuid = Uuid::new_v4().to_string();
    let sort_order: i64 = connection
        .query_row(
            "
            SELECT COALESCE(MIN(sort_order), 1024) - 1024
            FROM todos
            WHERE deleted_at IS NULL AND archived_at IS NULL
            ",
            [],
            |row| row.get(0),
        )
        .map_err(database_error)?;

    connection
        .execute(
            "
            INSERT INTO todos (
                uuid, title, note, group_uuid, completed, pinned, priority, sort_order,
                created_at, updated_at, completed_at, deleted_at,
                archived_at, due_date, due_at, reminder_at,
                repeat_rule, repeat_next_due_date, repeat_series_uuid, updated_by
            )
            VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?8, NULL, NULL, NULL, ?9, ?10, NULL, ?11, ?12, ?13, ?14)
            ",
            params![
                uuid,
                source.title,
                source.note,
                source.group_uuid,
                source.pinned,
                source.priority,
                sort_order,
                now,
                due_date,
                due_at,
                rule,
                next_repeat_next_due_date,
                repeat_series_uuid,
                updated_by,
            ],
        )
        .map_err(database_error)?;

    Ok(Some(connection.last_insert_rowid()))
}

fn database_error(error: rusqlite::Error) -> String {
    format!("数据库操作失败：{error}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{configure_connection, migrate};

    fn connection() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        configure_connection(&connection).unwrap();
        migrate(&mut connection).unwrap();
        connection
    }

    fn only_updated(mut edit: TodoEdit) -> Todo {
        assert_eq!(edit.updated_todos.len(), 1);
        edit.updated_todos.remove(0)
    }

    #[test]
    fn todo_lifecycle_uses_sync_ready_fields() {
        let mut connection = connection();

        let created = create_todo_in_connection(&connection, "  新任务  ", None).unwrap();
        assert_eq!(created.title, "新任务");
        assert_eq!(created.group_uuid, None);
        assert!(!created.completed);
        assert!(!created.pinned);
        assert!(Uuid::parse_str(&created.uuid).is_ok());
        assert_eq!(created.completed_at, None);
        assert_eq!(created.deleted_at, None);
        assert_eq!(created.due_date, None);
        assert_eq!(created.due_at, None);
        assert_eq!(created.reminder_at, None);
        assert_eq!(created.repeat_rule, None);
        assert_eq!(created.repeat_next_due_date, None);
        assert_eq!(created.repeat_series_uuid, None);
        assert_eq!(list_todos_from_connection(&connection).unwrap().len(), 1);

        let completed = set_todo_completed_in_connection(&mut connection, created.id, true)
            .unwrap()
            .updated_todo;
        assert!(completed.completed);
        assert!(completed.completed_at.is_some());
        assert!(completed.updated_at >= created.updated_at);

        let reopened = set_todo_completed_in_connection(&mut connection, created.id, false)
            .unwrap()
            .updated_todo;
        assert!(!reopened.completed);
        assert_eq!(reopened.completed_at, None);

        let deleted = soft_delete_todo_in_connection(&mut connection, created.id, None)
            .unwrap()
            .deleted_todos
            .remove(0);
        assert!(deleted.deleted_at.is_some());
        assert!(list_todos_from_connection(&connection).unwrap().is_empty());

        let restored = restore_todo_in_connection(&connection, created.id).unwrap();
        assert_eq!(restored.deleted_at, None);
        assert_eq!(list_todos_from_connection(&connection).unwrap().len(), 1);
    }

    #[test]
    fn updates_todo_note_with_normalization() {
        let mut connection = connection();
        let created = create_todo_in_connection(&connection, "task", None).unwrap();

        let with_note = only_updated(
            update_todo_note_in_connection(
                &mut connection,
                created.id,
                Some("  detail  ".to_string()),
                None,
            )
            .unwrap(),
        );
        assert_eq!(with_note.note.as_deref(), Some("detail"));

        let lines = "\n  [Doc](https://example.org)\n\n  Next\n";
        update_todo_note_in_connection(&mut connection, created.id, Some(lines.into()), None)
            .unwrap();
        let saved = find_todo(&connection, created.id).unwrap().unwrap();
        assert_eq!(saved.note.as_deref(), Some(lines));

        let cleared = only_updated(
            update_todo_note_in_connection(
                &mut connection,
                created.id,
                Some("   ".to_string()),
                None,
            )
            .unwrap(),
        );
        assert_eq!(cleared.note, None);

        let long_note = "x".repeat(TODO_NOTE_MAX_CHARS + 1);
        let error =
            update_todo_note_in_connection(&mut connection, created.id, Some(long_note), None)
                .unwrap_err();
        assert!(error.contains("备注不能超过"));
    }

    #[test]
    fn newer_todos_are_inserted_before_existing_todos() {
        let connection = connection();
        let first = create_todo_in_connection(&connection, "first", None).unwrap();
        let second = create_todo_in_connection(&connection, "second", None).unwrap();

        let todos = list_todos_from_connection(&connection).unwrap();
        assert_eq!(todos[0].id, second.id);
        assert_eq!(todos[1].id, first.id);
        assert!(second.sort_order < first.sort_order);
    }

    #[test]
    fn edits_reorders_and_clears_completed_todos() {
        let mut connection = connection();
        let first = create_todo_in_connection(&connection, "first", None).unwrap();
        let second = create_todo_in_connection(&connection, "second", None).unwrap();

        let edited = only_updated(
            update_todo_title_in_connection(&mut connection, first.id, "  edited  ", None).unwrap(),
        );
        assert_eq!(edited.title, "edited");
        assert!(update_todo_title_in_connection(&mut connection, first.id, " ", None).is_err());

        let pinned = set_todo_pinned_in_connection(&connection, first.id, true).unwrap();
        assert!(pinned.pinned);
        assert_eq!(
            list_todos_from_connection(&connection).unwrap()[0].id,
            first.id
        );

        let scheduled = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                first.id,
                Some("2026-06-10".to_string()),
                None,
                None,
                None,
                None,
            )
            .unwrap(),
        );
        assert_eq!(scheduled.due_date.as_deref(), Some("2026-06-10"));
        assert!(set_todo_schedule_in_connection(
            &mut connection,
            first.id,
            Some("2026/06/10".to_string()),
            None,
            None,
            None,
            None
        )
        .is_err());
        assert!(set_todo_schedule_in_connection(
            &mut connection,
            first.id,
            Some("2026-02-31".to_string()),
            None,
            None,
            None,
            None
        )
        .is_err());
        let repeating = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                first.id,
                Some("2026-06-10".to_string()),
                None,
                None,
                Some("daily".to_string()),
                None,
            )
            .unwrap(),
        );
        assert_eq!(repeating.repeat_rule.as_deref(), Some("daily"));
        assert_eq!(
            repeating.repeat_next_due_date.as_deref(),
            Some("2026-06-11")
        );
        assert_eq!(
            repeating.repeat_series_uuid.as_deref(),
            Some(repeating.uuid.as_str())
        );

        let reordered =
            reorder_todos_in_connection(&mut connection, &[first.id, second.id]).unwrap();
        assert_eq!(reordered[0].id, first.id);
        assert_eq!(reordered[1].id, second.id);

        set_todo_completed_in_connection(&mut connection, first.id, true).unwrap();
        assert_eq!(clear_completed_todos_in_connection(&connection).unwrap(), 1);
        let remaining = list_todos_from_connection(&connection).unwrap();
        assert_eq!(remaining.len(), 2);
        assert_eq!(remaining[0].due_date.as_deref(), Some("2026-06-11"));
        assert!(remaining.iter().any(|todo| todo.id == second.id));
    }

    #[test]
    fn archives_completed_todos_without_deleting_them() {
        let mut connection = connection();
        let active = create_todo_in_connection(&connection, "active", None).unwrap();
        let completed = create_todo_in_connection(&connection, "done", None).unwrap();
        set_todo_completed_in_connection(&mut connection, completed.id, true).unwrap();

        assert_eq!(
            archive_completed_todos_in_connection(&connection).unwrap(),
            1
        );

        let visible = list_todos_from_connection(&connection).unwrap();
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].id, active.id);

        let archived = find_todo(&connection, completed.id)
            .unwrap()
            .expect("archived todo");
        assert!(archived.completed);
        assert_eq!(archived.deleted_at, None);
        assert!(archived.archived_at.is_some());
    }

    #[test]
    fn completing_repeating_todo_creates_only_the_next_instance() {
        let mut connection = connection();
        let created = create_todo_in_connection(&connection, "repeat", None).unwrap();
        let repeating = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                created.id,
                Some("2026-06-12".to_string()),
                None,
                None,
                Some("weekdays".to_string()),
                None,
            )
            .unwrap(),
        );
        assert_eq!(
            repeating.repeat_next_due_date.as_deref(),
            Some("2026-06-15")
        );

        let result = set_todo_completed_in_connection(&mut connection, created.id, true).unwrap();
        assert!(result.updated_todo.completed);
        let next = result.created_todo.expect("next repeat instance");
        assert_eq!(next.title, "repeat");
        assert!(!next.completed);
        assert_eq!(next.due_date.as_deref(), Some("2026-06-15"));
        assert_eq!(next.repeat_rule.as_deref(), Some("weekdays"));
        assert_eq!(next.repeat_next_due_date.as_deref(), Some("2026-06-16"));
        assert_eq!(
            next.repeat_series_uuid.as_deref(),
            Some(repeating.uuid.as_str())
        );
        assert_eq!(list_todos_from_connection(&connection).unwrap().len(), 2);
    }

    #[test]
    fn concurrent_completion_observes_the_other_writers_repeat() {
        use std::sync::{mpsc, OnceLock};
        use std::time::Duration;

        let path = std::env::temp_dir().join(format!("eggdone-{}.sqlite3", Uuid::new_v4()));
        let mut writer = crate::db::open(&path).unwrap();
        let mut second = crate::db::open(&path).unwrap();
        let todo = crate::quick::add(&mut writer, "daily Review", None).unwrap();
        let id = todo["id"].as_i64().unwrap();
        let tx = writer.transaction().unwrap();
        tx.execute("UPDATE todos SET completed=1 WHERE id=?1", [id])
            .unwrap();
        let source = find_todo(&tx, id).unwrap().unwrap();
        create_next_repeat_instance(&tx, &source, now_millis(), &device_id(&tx).unwrap()).unwrap();

        // Release the first writer only when the other connection tries to write.
        static WAITING: OnceLock<mpsc::Sender<()>> = OnceLock::new();
        let (send, receive) = mpsc::channel();
        WAITING.set(send).unwrap();
        second
            .busy_handler(Some(|attempt| {
                if attempt == 0 {
                    let _ = WAITING.get().unwrap().send(());
                }
                std::thread::sleep(Duration::from_millis(5));
                attempt < 1000
            }))
            .unwrap();
        let worker =
            std::thread::spawn(move || set_todo_completed_in_connection(&mut second, id, true));
        receive.recv_timeout(Duration::from_secs(5)).unwrap();
        tx.commit().unwrap();
        let result = worker.join().unwrap().unwrap();
        let todos = list_todos_from_connection(&writer).unwrap();
        drop(writer);
        std::fs::remove_file(path).unwrap();
        assert_eq!(todos.iter().filter(|todo| !todo.completed).count(), 1);
        assert!(result.created_todo.is_none());
    }

    #[test]
    fn monthly_series_recovers_the_original_day_after_short_months() {
        let mut db = connection();
        for (start, dates) in [
            (
                "2026-01-31",
                ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"],
            ),
            (
                "2028-01-30",
                ["2028-02-29", "2028-03-30", "2028-04-30", "2028-05-30"],
            ),
        ] {
            let first = create_todo_in_connection(&db, "monthly", None).unwrap();
            let mut item = only_updated(
                set_todo_schedule_in_connection(
                    &mut db,
                    first.id,
                    Some(start.into()),
                    None,
                    None,
                    Some("monthly".into()),
                    None,
                )
                .unwrap(),
            );
            for date in dates {
                item = set_todo_completed_in_connection(&mut db, item.id, true)
                    .unwrap()
                    .created_todo
                    .unwrap();
                assert_eq!(item.due_date.as_deref(), Some(date));
                archive_completed_todos_in_connection(&db).unwrap();
            }
        }
    }

    #[test]
    fn legacy_short_month_uses_its_completed_parent_only_if_unedited() {
        let mut db = connection();
        for edited in [false, true] {
            let jan = crate::quick::add(&mut db, "2026-01-31 monthly Review", None).unwrap();
            let feb = set_todo_completed_in_connection(&mut db, jan["id"].as_i64().unwrap(), true)
                .unwrap()
                .created_todo
                .unwrap();
            // Old clients used the clamped February date to schedule March.
            db.execute(
                "UPDATE todos SET repeat_next_due_date = '2026-03-28',
                updated_at = created_at + ?1 WHERE id = ?2",
                params![edited, feb.id],
            )
            .unwrap();
            archive_completed_todos_in_connection(&db).unwrap();
            let march = set_todo_completed_in_connection(&mut db, feb.id, true)
                .unwrap()
                .created_todo
                .unwrap();
            let expected = if edited { "2026-03-28" } else { "2026-03-31" };
            assert_eq!(todo_date(&march).unwrap().as_deref(), Some(expected));
            assert_eq!(
                march.repeat_next_due_date.as_deref(),
                Some(if edited { "2026-04-28" } else { "2026-04-30" })
            );
        }
    }

    #[test]
    fn timed_monthly_reminder_edit_keeps_the_anchor() {
        let mut db = connection();
        let start = crate::quick::add(&mut db, "2028-01-31 09:15 monthly Review", None).unwrap();
        let feb = set_todo_completed_in_connection(&mut db, start["id"].as_i64().unwrap(), true)
            .unwrap()
            .created_todo
            .unwrap();
        assert_eq!(feb.repeat_next_due_date.as_deref(), Some("2028-03-31"));
        set_todo_schedule_in_connection(
            &mut db,
            feb.id,
            None,
            feb.due_at,
            feb.due_at,
            feb.repeat_rule,
            None,
        )
        .unwrap();
        let march = set_todo_completed_in_connection(&mut db, feb.id, true)
            .unwrap()
            .created_todo
            .unwrap();
        assert_eq!(todo_date(&march).unwrap().as_deref(), Some("2028-03-31"));
        assert_eq!(march.repeat_next_due_date.as_deref(), Some("2028-04-30"));
    }

    #[test]
    fn completing_timed_repeating_todo_preserves_due_time() {
        let mut connection = connection();
        let created = create_todo_in_connection(&connection, "timed repeat", None).unwrap();
        let due_at = timestamp_for_local_date("2026-06-12", None).unwrap();
        let repeating = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                created.id,
                None,
                Some(due_at),
                None,
                Some("weekdays".to_string()),
                None,
            )
            .unwrap(),
        );

        assert_eq!(repeating.due_date, None);
        assert_eq!(repeating.due_at, Some(due_at));
        assert_eq!(
            repeating.repeat_next_due_date.as_deref(),
            Some("2026-06-15")
        );

        let next = set_todo_completed_in_connection(&mut connection, created.id, true)
            .unwrap()
            .created_todo
            .expect("next timed repeat instance");
        assert_eq!(next.due_date, None);
        assert_eq!(
            next.due_at,
            Some(timestamp_for_local_date("2026-06-15", Some(due_at)).unwrap())
        );
        assert_eq!(next.repeat_next_due_date.as_deref(), Some("2026-06-16"));
    }

    #[test]
    fn deleting_repeating_series_soft_deletes_all_instances() {
        let mut connection = connection();
        let created = create_todo_in_connection(&connection, "repeat", None).unwrap();
        let repeating = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                created.id,
                Some("2026-06-10".to_string()),
                None,
                None,
                Some("daily".to_string()),
                None,
            )
            .unwrap(),
        );
        let next = set_todo_completed_in_connection(&mut connection, repeating.id, true)
            .unwrap()
            .created_todo
            .expect("next repeat instance");

        connection
            .execute_batch(
                "CREATE TEMP TRIGGER reject_last_delete BEFORE UPDATE OF deleted_at ON todos
             WHEN OLD.completed = 0 BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
            )
            .unwrap();
        assert!(
            soft_delete_todo_in_connection(&mut connection, next.id, Some("series"))
                .unwrap_err()
                .contains("forced failure")
        );
        assert_eq!(list_todos_from_connection(&connection).unwrap().len(), 2);
        connection
            .execute_batch("DROP TRIGGER reject_last_delete")
            .unwrap();
        let deleted = soft_delete_todo_in_connection(&mut connection, next.id, Some("series"))
            .unwrap()
            .deleted_todos;

        assert_eq!(deleted.len(), 2);
        assert!(deleted.iter().all(|todo| todo.deleted_at.is_some()));
        assert!(list_todos_from_connection(&connection).unwrap().is_empty());
    }

    #[test]
    fn editing_future_repeating_todos_updates_active_future_instances() {
        let mut connection = connection();
        let created = create_todo_in_connection(&connection, "repeat", None).unwrap();
        let repeating = only_updated(
            set_todo_schedule_in_connection(
                &mut connection,
                created.id,
                Some("2026-06-10".to_string()),
                None,
                None,
                Some("daily".to_string()),
                None,
            )
            .unwrap(),
        );
        let next = set_todo_completed_in_connection(&mut connection, repeating.id, true)
            .unwrap()
            .created_todo
            .expect("next repeat instance");

        let edited = update_todo_title_in_connection(
            &mut connection,
            repeating.id,
            "future title",
            Some("future"),
        )
        .unwrap();

        assert_eq!(edited.updated_todos.len(), 2);
        let titles = list_todos_from_connection(&connection)
            .unwrap()
            .into_iter()
            .filter(|todo| todo.id == repeating.id || todo.id == next.id)
            .map(|todo| todo.title)
            .collect::<Vec<_>>();
        assert_eq!(titles, vec!["future title", "future title"]);
    }

    #[test]
    fn repeat_date_calculation_clamps_months_and_skips_weekends() {
        assert_eq!(
            next_repeat_due_date("2026-01-31", "monthly").unwrap(),
            "2026-02-28"
        );
        assert_eq!(
            next_repeat_due_date("2028-01-31", "monthly").unwrap(),
            "2028-02-29"
        );
        assert_eq!(
            next_repeat_due_date("2026-06-12", "weekdays").unwrap(),
            "2026-06-15"
        );
        assert_eq!(
            next_repeat_due_date("2026-12-31", "daily").unwrap(),
            "2027-01-01"
        );
        assert_eq!(
            next_repeat_due_date("2026-12-25", "weekly").unwrap(),
            "2027-01-01"
        );
        assert_eq!(
            next_repeat_due_date("2026-10-30", "weekdays").unwrap(),
            "2026-11-02"
        );
        assert_eq!(
            next_repeat_due_date("2028-02-29", "monthly").unwrap(),
            "2028-03-29"
        );
    }

    #[test]
    fn creates_groups_and_moves_todos_between_them() {
        let mut connection = connection();
        let group = create_group_in_connection(&connection, "  工作  ").unwrap();
        assert_eq!(group.name, "工作");
        assert!(Uuid::parse_str(&group.uuid).is_ok());

        let created =
            create_todo_in_connection(&connection, "grouped", Some(group.uuid.clone())).unwrap();
        assert_eq!(created.group_uuid.as_deref(), Some(group.uuid.as_str()));

        let ungrouped = only_updated(
            set_todo_group_in_connection(&mut connection, created.id, None, None).unwrap(),
        );
        assert_eq!(ungrouped.group_uuid, None);

        assert!(create_todo_in_connection(
            &connection,
            "bad group",
            Some("00000000-0000-4000-8000-00000000ffff".to_string()),
        )
        .is_err());
    }

    #[test]
    fn renames_reorders_and_deletes_groups_without_deleting_todos() {
        let mut connection = connection();
        let first = create_group_in_connection(&connection, "工作").unwrap();
        let second = create_group_in_connection(&connection, "生活").unwrap();
        let grouped =
            create_todo_in_connection(&connection, "grouped", Some(first.uuid.clone())).unwrap();

        let renamed =
            update_group_name_in_connection(&connection, &first.uuid, "  深度工作  ").unwrap();
        assert_eq!(renamed.name, "深度工作");

        let recolored =
            update_group_color_in_connection(&connection, &first.uuid, "green").unwrap();
        assert_eq!(recolored.color, "green");
        assert!(update_group_color_in_connection(&connection, &first.uuid, "neon").is_err());

        let reordered = reorder_groups_in_connection(
            &mut connection,
            &[second.uuid.clone(), first.uuid.clone()],
        )
        .unwrap();
        assert_eq!(reordered[0].uuid, second.uuid);
        assert_eq!(reordered[1].uuid, first.uuid);

        let removed =
            create_todo_in_connection(&connection, "removed", Some(first.uuid.clone())).unwrap();
        soft_delete_todo_in_connection(&mut connection, removed.id, None).unwrap();
        let archived =
            create_todo_in_connection(&connection, "archived", Some(first.uuid.clone())).unwrap();
        set_todo_completed_in_connection(&mut connection, archived.id, true).unwrap();
        archive_completed_todos_in_connection(&connection).unwrap();
        let deleted = delete_group_in_connection(&mut connection, &first.uuid).unwrap();
        assert!(find_todo(&connection, archived.id)
            .unwrap()
            .unwrap()
            .group_uuid
            .is_none());
        assert!(restore_todo_in_connection(&connection, removed.id)
            .unwrap()
            .group_uuid
            .is_none());
        assert!(deleted.deleted_at.is_some());
        assert_eq!(list_groups_from_connection(&connection).unwrap().len(), 1);
        assert_eq!(
            find_todo(&connection, grouped.id)
                .unwrap()
                .unwrap()
                .group_uuid,
            None
        );
    }
}
