use super::*;

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
use eggdone_core::{db, quick, schedule, todos::*};
use rusqlite::{params, Connection, OptionalExtension};
use std::{fs, path::PathBuf};

pub fn directory() -> Result<PathBuf, String> {
    env::var_os("EGGDONE_NSH_TEST_DIR")
        .or_else(|| env::var_os("EGGDONE_NSH_DATA_DIR"))
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::data_dir().map(|dir| dir.join("com.eggdone.desktop.nsh")))
        .ok_or_else(|| "无法定位数据目录".into())
}
fn sql(e: rusqlite::Error) -> String {
    format!("数据库操作失败：{e}")
}
fn value(v: impl serde::Serialize) -> Output {
    serde_json::to_value(v).map_err(|e| e.to_string())
}
fn text<'a>(args: &'a Value, key: &str) -> &'a str {
    args[key].as_str().unwrap_or_default()
}
fn optional(args: &Value, key: &str) -> Option<String> {
    args[key].as_str().map(str::to_owned)
}

pub fn execute(name: &str, args: &Value, write: bool) -> Output {
    execute_at(&directory()?, name, args, write)
}

pub fn execute_at(dir: &std::path::Path, name: &str, args: &Value, write: bool) -> Output {
    fs::create_dir_all(dir).map_err(|error| format!("无法创建数据目录：{error}"))?;
    // A fresh connection scopes temporary guards to exactly one invocation.
    let mut c = db::open(&dir.join("eggdone.sqlite3")).map_err(sql)?;
    if !write {
        return read(&c, name, args);
    }
    let result = write_once(&mut c, name, args)?;
    if fs::write(dir.join("sync-request"), uuid::Uuid::new_v4().to_string()).is_err() {
        eprintln!("本地写入已成功，但无法通知 NSH 同步");
    }
    Ok(result)
}

fn read(c: &Connection, name: &str, a: &Value) -> Output {
    match name {
        "parse" => quick::parse(c, text(a, "input")),
        "group-list" => value(list_groups_from_connection(c)?),
        _ => {
            let query = text(a, "query").to_lowercase();
            let mut offset = a["offset"].as_u64().unwrap_or(0);
            let limit = a["limit"].as_u64().unwrap_or(u64::MAX);
            let mut result = vec![];
            for todo in list_todos_from_connection(c)? {
                if result.len() as u64 >= limit {
                    break;
                }
                let t = value(todo)?;
                if ["uuid", "group_uuid", "completed", "pinned", "priority"]
                    .iter()
                    .any(|k| a.get(*k).is_some_and(|v| v != &t[*k]))
                {
                    continue;
                }
                if !query.is_empty()
                    && !["title", "note"]
                        .iter()
                        .any(|k| text(&t, k).to_lowercase().contains(&query))
                {
                    continue;
                }
                if let Some(filter) = a.get("due_date") {
                    let date = match t["due_at"].as_i64() {
                        Some(ms) => Value::String(schedule::local_date_from_timestamp(ms)?),
                        None => t["due_date"].clone(),
                    };
                    if filter != &date {
                        continue;
                    }
                }
                if offset > 0 {
                    offset -= 1;
                    continue;
                }
                result.push(t);
            }
            Ok(Value::Array(result))
        }
    }
}

fn replay(c: &Connection, key: &str, request: &str) -> Result<Option<Value>, String> {
    let row = c
        .query_row(
            "SELECT request,uuid,response FROM cli_requests WHERE request_id=?1",
            [key],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(sql)?;
    match row {
        None => Ok(None),
        Some((original, _, _)) if original != request => {
            Err("REQUEST_ID_CONFLICT：请求标识已用于其他参数".into())
        }
        Some((_, _, Some(response))) => serde_json::from_str(&response)
            .map(Some)
            .map_err(|_| "无法读取已保存的结果".into()),
        // Process exited after commit but before caching the full response.
        Some((_, uuid, None)) => Ok(Some(json!({"uuid":uuid,"applied":true}))),
    }
}

fn write_once(c: &mut Connection, name: &str, a: &Value) -> Output {
    let key = a["request_id"].as_str();
    let request = json!([name, a]).to_string();
    if let Some(key) = key {
        c.execute_batch("CREATE TABLE IF NOT EXISTS cli_requests(request_id TEXT PRIMARY KEY, request TEXT NOT NULL, uuid TEXT NOT NULL, response TEXT)").map_err(sql)?;
        if let Some(result) = replay(c, key, &request)? {
            return Ok(result);
        }
    }
    let group = name.starts_with("group-");
    let uuid = text(a, "uuid");
    let creating = matches!(name, "add" | "group-create");
    let mut id = 0;
    let mut current = json!({});
    if !creating {
        let select = if group {
            "SELECT id,updated_at,NULL,NULL,NULL,NULL,NULL,NULL FROM groups WHERE uuid=?1 AND deleted_at IS NULL"
        } else {
            "SELECT id,updated_at,due_date,due_at,reminder_at,repeat_rule,deleted_at,archived_at FROM todos WHERE uuid=?1"
        };
        let row = c
            .query_row(select, [uuid], |row| {
                let state = json!({
                    "updated_at": row.get::<_,i64>(1)?,
                    "due_date": row.get::<_,Option<String>>(2)?,
                    "due_at": row.get::<_,Option<i64>>(3)?,
                    "reminder_at": row.get::<_,Option<i64>>(4)?,
                    "repeat_rule": row.get::<_,Option<String>>(5)?,
                    "deleted_at": row.get::<_,Option<i64>>(6)?,
                    "archived_at": row.get::<_,Option<i64>>(7)?
                });
                Ok((row.get(0)?, state))
            })
            .optional()
            .map_err(sql)?;
        // A concurrent retry may have committed since our first lookup.
        if let Some(key) = key {
            if let Some(saved) = replay(c, key, &request)? {
                return Ok(saved);
            }
        }
        (id, current) = row.ok_or("UUID 不存在")?;
        if a.get("expected_updated_at")
            .is_some_and(|v| v != &current["updated_at"])
        {
            return Err("CONFLICT：updated_at 已改变".into());
        }
        if name != "restore"
            && (!current["deleted_at"].is_null() || !current["archived_at"].is_null())
        {
            return Err("任务已删除或已归档".into());
        }
    }
    // Core operations own their transactions. A TEMP trigger checks the version and
    // claims the key in the same SQLite statement, even for recurring completion.
    if !creating || key.is_some() {
        c.execute_batch(
            "CREATE TEMP TABLE guard(request_id TEXT,request TEXT,target TEXT,version INTEGER)",
        )
        .map_err(sql)?;
        c.execute(
            "INSERT INTO guard VALUES(?1,?2,?3,?4)",
            params![key, request, uuid, current["updated_at"].as_i64()],
        )
        .map_err(sql)?;
        let table = if group { "groups" } else { "todos" };
        let event = if creating { "INSERT" } else { "UPDATE" };
        let check = if creating {
            ""
        } else {
            "SELECT RAISE(ABORT,'CONFLICT') WHERE OLD.uuid != (SELECT target FROM guard) OR OLD.updated_at != (SELECT version FROM guard);"
        };
        let claim = if key.is_some() {
            "INSERT INTO cli_requests(request_id,request,uuid) SELECT request_id,request,NEW.uuid FROM guard;"
        } else {
            ""
        };
        // Only static SQL fragments are interpolated. Values live in temp.guard.
        c.execute_batch(&format!("CREATE TEMP TRIGGER cli_guard BEFORE {event} ON main.{table} BEGIN {check} {claim} END;")).map_err(sql)?;
    }
    let result = apply(c, name, a, id, current);
    if let Some(key) = key {
        match &result {
            Ok(response) => {
                c.execute(
                    "UPDATE cli_requests SET response=?1 WHERE request_id=?2",
                    params![response.to_string(), key],
                )
                .map_err(sql)?;
            }
            Err(_) => {
                if let Some(saved) = replay(c, key, &request)? {
                    return Ok(saved);
                }
            }
        }
    }
    result
}

fn apply(c: &mut Connection, name: &str, a: &Value, id: i64, current: Value) -> Output {
    let uuid = text(a, "uuid");
    match name {
        "add" => quick::add(c, text(a, "input"), optional(a, "group_uuid")),
        "group-create" => value(create_group_in_connection(c, text(a, "name"))?),
        "group-rename" => value(update_group_name_in_connection(c, uuid, text(a, "name"))?),
        "group-color" => value(update_group_color_in_connection(c, uuid, text(a, "color"))?),
        "group-delete" => value(delete_group_in_connection(c, uuid)?),
        "complete" | "reopen" => {
            value(set_todo_completed_in_connection(c, id, name == "complete")?)
        }
        "update" => value(update_todo_title_in_connection(
            c,
            id,
            text(a, "title"),
            None,
        )?),
        "note" => value(update_todo_note_in_connection(
            c,
            id,
            optional(a, "note"),
            None,
        )?),
        "pin" => value(set_todo_pinned_in_connection(c, id, a["pinned"] == true)?),
        "priority" => value(set_todo_priority_in_connection(
            c,
            id,
            i64::from(a["priority"] == 1),
        )?),
        "move" => value(set_todo_group_in_connection(
            c,
            id,
            optional(a, "group_uuid"),
            None,
        )?),
        "delete" => value(soft_delete_todo_in_connection(c, id, None)?),
        "restore" if !current["deleted_at"].is_null() => value(restore_todo_in_connection(c, id)?),
        // The shared archive command operates on *all* completed todos.
        "archive" | "restore" => {
            let now = db::now_millis();
            let archived = (name == "archive").then_some(now);
            let changed=c.execute("UPDATE todos SET archived_at=?1, updated_at=?2, updated_by=?3 WHERE id=?4 AND deleted_at IS NULL AND ((?1 IS NOT NULL AND archived_at IS NULL AND completed=1) OR (?1 IS NULL AND archived_at IS NOT NULL))",params![archived,now,db::device_id(c).map_err(sql)?,id]).map_err(sql)?;
            if changed == 0 {
                return Err("仅可归档已完成任务或恢复已删除、已归档任务".into());
            }
            Ok(json!({"uuid":uuid,"updated_at":now,"archived_at":archived}))
        }
        "due" | "reschedule" | "repeat" | "reminder" => {
            let due = if a.get("due_at").is_some() || a.get("due_date").is_some() {
                a
            } else {
                &current
            };
            let reminder = a
                .get("reminder_at")
                .unwrap_or(&current["reminder_at"])
                .as_i64();
            let rule = optional(
                if a.get("repeat_rule").is_some() {
                    a
                } else {
                    &current
                },
                "repeat_rule",
            );
            value(set_todo_schedule_in_connection(
                c,
                id,
                optional(due, "due_date"),
                due["due_at"].as_i64(),
                reminder,
                rule,
                None,
            )?)
        }
        _ => Err("未知操作".into()),
    }
}
