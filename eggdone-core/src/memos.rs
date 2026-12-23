use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use uuid::Uuid;

use crate::db::{device_id, now_millis};
use crate::todos::normalize_group_uuid;

const MEMO_TITLE_MAX_CHARS: usize = 200;
const MEMO_CONTENT_MAX_CHARS: usize = 8_000_000;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Memo {
    id: i64,
    uuid: String,
    title: String,
    content: String,
    group_uuid: Option<String>,
    pinned: bool,
    created_at: i64,
    updated_at: i64,
    deleted_at: Option<i64>,
}

pub fn list_memos_from_connection(connection: &Connection) -> Result<Vec<Memo>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT id, uuid, title, content, group_uuid, pinned, created_at, updated_at, deleted_at
            FROM memos
            WHERE deleted_at IS NULL
            ORDER BY pinned DESC, created_at DESC, id DESC
            ",
        )
        .map_err(database_error)?;
    let rows = statement.query_map([], map_memo).map_err(database_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(database_error)
}

pub fn create_memo_in_connection(
    connection: &Connection,
    title: &str,
    content: &str,
    group_uuid: Option<String>,
) -> Result<Memo, String> {
    let title = normalize_title(title)?;
    let content = normalize_content(content)?;
    let group_uuid = normalize_group_uuid(connection, group_uuid)?;
    let now = now_millis();
    let uuid = Uuid::new_v4().to_string();
    let updated_by = device_id(connection).map_err(database_error)?;
    connection
        .execute(
            "
            INSERT INTO memos (
                uuid, title, content, group_uuid, pinned, created_at, updated_at, deleted_at, updated_by
            )
            VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5, NULL, ?6)
            ",
            params![uuid, title, content, group_uuid, now, updated_by],
        )
        .map_err(database_error)?;
    find_memo(connection, connection.last_insert_rowid())?
        .ok_or_else(|| "新建笔记后未能读取记录".to_string())
}

pub fn update_memo_in_connection(
    connection: &Connection,
    id: i64,
    title: &str,
    content: &str,
) -> Result<Memo, String> {
    let title = normalize_title(title)?;
    let content = normalize_content(content)?;
    let changed = connection
        .execute(
            "
            UPDATE memos
            SET title = ?1, content = ?2, updated_at = ?3, updated_by = ?4
            WHERE id = ?5 AND deleted_at IS NULL
            ",
            params![
                title,
                content,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id,
            ],
        )
        .map_err(database_error)?;
    if changed == 0 {
        return Err("笔记不存在".to_string());
    }
    find_memo(connection, id)?.ok_or_else(|| "更新后未能读取笔记".to_string())
}

pub fn delete_memo_in_connection(connection: &Connection, id: i64) -> Result<(), String> {
    let now = now_millis();
    let changed = connection
        .execute(
            "
            UPDATE memos
            SET deleted_at = ?1, updated_at = ?1, updated_by = ?2
            WHERE id = ?3 AND deleted_at IS NULL
            ",
            params![now, device_id(connection).map_err(database_error)?, id],
        )
        .map_err(database_error)?;
    if changed == 0 {
        return Err("笔记不存在".to_string());
    }
    Ok(())
}

pub fn restore_memo_in_connection(connection: &Connection, id: i64) -> Result<Memo, String> {
    let changed = connection
        .execute(
            "
            UPDATE memos
            SET deleted_at = NULL, updated_at = ?1, updated_by = ?2,
                group_uuid = (SELECT uuid FROM groups WHERE uuid = memos.group_uuid AND deleted_at IS NULL)
            WHERE id = ?3 AND deleted_at IS NOT NULL
            ",
            params![
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id,
            ],
        )
        .map_err(database_error)?;
    if changed == 0 {
        return Err("笔记不存在或未删除".to_string());
    }
    find_memo(connection, id)?.ok_or_else(|| "恢复后未能读取笔记".to_string())
}

pub fn move_memo_in_connection(
    connection: &Connection,
    id: i64,
    group_uuid: Option<String>,
) -> Result<Memo, String> {
    let group_uuid = normalize_group_uuid(connection, group_uuid)?;
    let changed = connection
        .execute(
            "
            UPDATE memos
            SET group_uuid = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
            ",
            params![
                group_uuid,
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id,
            ],
        )
        .map_err(database_error)?;
    if changed == 0 {
        return Err("笔记不存在".to_string());
    }
    find_memo(connection, id)?.ok_or_else(|| "移动后未能读取笔记".to_string())
}

pub fn set_memo_pinned_in_connection(
    connection: &Connection,
    id: i64,
    pinned: bool,
) -> Result<Memo, String> {
    let changed = connection
        .execute(
            "
            UPDATE memos
            SET pinned = ?1, updated_at = ?2, updated_by = ?3
            WHERE id = ?4 AND deleted_at IS NULL
            ",
            params![
                if pinned { 1 } else { 0 },
                now_millis(),
                device_id(connection).map_err(database_error)?,
                id,
            ],
        )
        .map_err(database_error)?;
    if changed == 0 {
        return Err("笔记不存在".to_string());
    }
    find_memo(connection, id)?.ok_or_else(|| "更新后未能读取笔记".to_string())
}

fn normalize_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.chars().count() > MEMO_TITLE_MAX_CHARS {
        return Err(format!("笔记标题不能超过 {MEMO_TITLE_MAX_CHARS} 个字符"));
    }
    Ok(title.to_string())
}

fn normalize_content(content: &str) -> Result<String, String> {
    if content.len() > MEMO_CONTENT_MAX_CHARS * 4
        || content.chars().count() > MEMO_CONTENT_MAX_CHARS
    {
        return Err("笔记内容过长，请精简文字或减少嵌入图片".to_string());
    }
    Ok(content.to_string())
}

fn find_memo(connection: &Connection, id: i64) -> Result<Option<Memo>, String> {
    connection
        .query_row(
            "
            SELECT id, uuid, title, content, group_uuid, pinned, created_at, updated_at, deleted_at
            FROM memos
            WHERE id = ?1
            ",
            params![id],
            map_memo,
        )
        .optional()
        .map_err(database_error)
}

fn map_memo(row: &rusqlite::Row<'_>) -> rusqlite::Result<Memo> {
    Ok(Memo {
        id: row.get(0)?,
        uuid: row.get(1)?,
        title: row.get(2)?,
        content: row.get(3)?,
        group_uuid: row.get(4)?,
        pinned: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        deleted_at: row.get(8)?,
    })
}

fn database_error(error: rusqlite::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::todos;
    use std::path::Path;

    fn connection() -> Connection {
        db::open(Path::new(":memory:")).unwrap()
    }

    #[test]
    fn create_update_pin_and_list_memos() {
        let connection = connection();
        let first =
            create_memo_in_connection(&connection, "  第一篇  ", "{\"type\":\"doc\"}", None)
                .unwrap();
        assert_eq!(first.title, "第一篇");
        assert_eq!(first.content, "{\"type\":\"doc\"}");
        let second = create_memo_in_connection(&connection, "", "", None).unwrap();
        let list = list_memos_from_connection(&connection).unwrap();
        assert_eq!(
            list.iter().map(|m| m.id).collect::<Vec<_>>(),
            vec![second.id, first.id]
        );
        let updated = update_memo_in_connection(&connection, first.id, "改名", "正文").unwrap();
        assert_eq!(updated.title, "改名");
        assert_eq!(updated.content, "正文");
        let pinned = set_memo_pinned_in_connection(&connection, first.id, true).unwrap();
        assert!(pinned.pinned);
        let list = list_memos_from_connection(&connection).unwrap();
        assert_eq!(list[0].id, first.id);
        assert!(update_memo_in_connection(&connection, 9999, "x", "y").is_err());
    }

    #[test]
    fn delete_restore_and_move_memos() {
        let mut connection = connection();
        let group = todos::create_group_in_connection(&connection, "HUST").unwrap();
        let group_uuid = serde_json::to_value(&group).unwrap()["uuid"]
            .as_str()
            .unwrap()
            .to_string();
        let memo = create_memo_in_connection(&connection, "笔记", "内容", Some(group_uuid.clone()))
            .unwrap();
        assert_eq!(memo.group_uuid.as_deref(), Some(group_uuid.as_str()));
        delete_memo_in_connection(&connection, memo.id).unwrap();
        assert!(list_memos_from_connection(&connection).unwrap().is_empty());
        assert!(update_memo_in_connection(&connection, memo.id, "x", "y").is_err());
        let restored = restore_memo_in_connection(&connection, memo.id).unwrap();
        assert!(restored.deleted_at.is_none());
        let moved = move_memo_in_connection(&connection, memo.id, None).unwrap();
        assert!(moved.group_uuid.is_none());
        let group = todos::create_group_in_connection(&connection, "Other").unwrap();
        let group_uuid = serde_json::to_value(&group).unwrap()["uuid"]
            .as_str()
            .unwrap()
            .to_string();
        move_memo_in_connection(&connection, memo.id, Some(group_uuid.clone())).unwrap();
        let deleted =
            create_memo_in_connection(&connection, "撤销", "", Some(group_uuid.clone())).unwrap();
        delete_memo_in_connection(&connection, deleted.id).unwrap();
        todos::delete_group_in_connection(&mut connection, &group_uuid).unwrap();
        assert!(restore_memo_in_connection(&connection, deleted.id)
            .unwrap()
            .group_uuid
            .is_none());
        let after = list_memos_from_connection(&connection).unwrap();
        assert!(after.iter().all(|item| item.group_uuid.is_none()));
        assert!(move_memo_in_connection(&connection, memo.id, Some("bad".into())).is_err());
    }

    #[test]
    fn reject_overlong_title_and_invalid_group() {
        let connection = connection();
        assert!(create_memo_in_connection(&connection, &"a".repeat(201), "", None).is_err());
        assert!(create_memo_in_connection(&connection, "标题", "", Some("bad".into())).is_err());
    }
}
