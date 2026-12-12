use eggdone_core::db;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;
use std::sync::{
    atomic::{AtomicBool, AtomicI64, Ordering},
    Mutex,
};
use tauri_winrt_notification::Toast;
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const APP_ID: &str = "com.eggdone.desktop.nsh";
static LOCATE: AtomicI64 = AtomicI64::new(0);
static CHANGED: AtomicBool = AtomicBool::new(false);

struct Reminder {
    id: i64,
    uuid: String,
    title: String,
    at: i64,
}

fn snooze(conn: &Connection, item: &Reminder, now: i64, minutes: i64) -> rusqlite::Result<bool> {
    let device = db::device_id(conn)?;
    // A notification can outlive an edit or a sync from another device.
    conn.execute(
        "UPDATE todos SET reminder_at = ?1, updated_at = ?2, updated_by = ?3
         WHERE uuid = ?4 AND reminder_at = ?5 AND completed = 0
           AND archived_at IS NULL AND deleted_at IS NULL",
        params![now + minutes * 60_000, now, device, item.uuid, item.at],
    )
    .map(|rows| rows != 0)
}

fn activate(item: &Reminder, action: Option<&str>) -> Result<(), String> {
    let minutes = match action {
        Some("10") => 10,
        Some("60") => 60,
        _ => {
            LOCATE.store(item.id, Ordering::Release);
            return Ok(());
        }
    };
    // Persist on the WinRT callback thread even if the next UI tick is delayed.
    let conn = db::open(&crate::database_path()?).map_err(|e| e.to_string())?;
    if snooze(&conn, item, db::now_millis(), minutes).map_err(|e| e.to_string())? {
        CHANGED.store(true, Ordering::Release);
    }
    Ok(())
}

fn show(item: Reminder) -> Result<(), String> {
    let title: String = item
        .title
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect();
    Toast::new(APP_ID)
        .title("EggDone 任务提醒")
        .text1(&title)
        .add_button("10 分钟后提醒", "10")
        .add_button("1 小时后提醒", "60")
        .on_activated(move |action| {
            if let Err(error) = activate(&item, action.as_deref()) {
                eprintln!("EggDone reminder action failed: {error}");
            }
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

fn deliver(
    conn: &mut Connection,
    now: i64,
    mut notify: impl FnMut(Reminder) -> Result<(), String>,
) -> Result<(), String> {
    let device = db::device_id(conn).map_err(|e| e.to_string())?;
    for _ in 0..5 {
        let due = conn.query_row(
            "SELECT id, uuid, title, reminder_at FROM todos
             WHERE completed = 0 AND deleted_at IS NULL AND archived_at IS NULL AND reminder_at <= ?1
               AND NOT EXISTS (SELECT 1 FROM reminder_deliveries d
                 WHERE d.todo_uuid = todos.uuid AND d.device_id = ?2 AND d.reminder_at = todos.reminder_at)
             ORDER BY reminder_at, sort_order, created_at LIMIT 1",
            params![now, device],
            |row| Ok(Reminder { id: row.get(0)?, uuid: row.get(1)?, title: row.get(2)?, at: row.get(3)? }),
        ).optional().map_err(|e| e.to_string())?;
        let Some(item) = due else { break };
        // Claim before posting so two running hosts cannot both send the same toast.
        // Dropping the transaction on failure makes it eligible for retry.
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let claimed = tx.execute(
            "INSERT OR IGNORE INTO reminder_deliveries(todo_uuid, device_id, reminder_at, fired_at)
             SELECT uuid, ?1, reminder_at, ?2 FROM todos WHERE uuid = ?3 AND reminder_at = ?4
               AND completed = 0 AND deleted_at IS NULL AND archived_at IS NULL",
            params![device, now, item.uuid, item.at],
        ).map_err(|e| e.to_string())?;
        if claimed != 0 {
            notify(item)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn tick() -> Result<String, String> {
    static DB: Mutex<Option<Connection>> = Mutex::new(None);
    let mut slot = DB.lock().map_err(|e| e.to_string())?;
    if slot.is_none() {
        // Unpackaged Windows applications need a per-user toast identity.
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(format!(r"Software\Classes\AppUserModelId\{APP_ID}"))
            .map_err(|e| e.to_string())?;
        key.set_value("DisplayName", &"EggDone")
            .map_err(|e| e.to_string())?;
        *slot = Some(db::open(&crate::database_path()?).map_err(|e| e.to_string())?);
    }
    if let Some(conn) = slot.as_mut() {
        let result = deliver(conn, db::now_millis(), show);
        if let Some(reply) = take_actions() {
            return Ok(reply);
        }
        result?;
    }
    Ok("{}".into())
}

pub(super) fn take_actions() -> Option<String> {
    let locate = LOCATE.swap(0, Ordering::Acquire);
    let changed = CHANGED.swap(false, Ordering::Acquire);
    if locate == 0 && !changed {
        return None;
    }
    let mut reply = json!({"changed": changed});
    if locate != 0 {
        reply["locate"] = json!(locate);
    }
    Some(reply.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_and_refresh_are_consumed_once() {
        let item = Reminder {
            id: 42,
            uuid: "example".into(),
            title: "example".into(),
            at: 1000,
        };
        activate(&item, None).unwrap();
        CHANGED.store(true, Ordering::Release);
        let reply: serde_json::Value = serde_json::from_str(&take_actions().unwrap()).unwrap();
        assert_eq!(reply, json!({"locate": 42, "changed": true}));
        assert_eq!(take_actions(), None);
    }

    #[test]
    fn retry_deduplicate_and_reschedule() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        eggdone_core::dispatch_on(&mut conn, r#"{"op":"add","title":"example"}"#).unwrap();
        conn.execute("UPDATE todos SET reminder_at = 1000", [])
            .unwrap();
        deliver(&mut conn, 999, |_| panic!("early toast")).unwrap();
        assert!(deliver(&mut conn, 1000, |_| Err("failed".into())).is_err());
        let mut posted = None;
        deliver(&mut conn, 1001, |item| {
            posted = Some(item);
            Ok(())
        })
        .unwrap();
        let item = posted.unwrap();
        deliver(&mut conn, 1002, |_| panic!("duplicate toast")).unwrap();
        assert!(snooze(&conn, &item, 2000, 10).unwrap());
        assert!(!snooze(&conn, &item, 3000, 60).unwrap());
        deliver(&mut conn, 601999, |_| panic!("early snooze")).unwrap();
        let mut count = 0;
        deliver(&mut conn, 602000, |next| {
            assert_eq!(next.id, item.id);
            count += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(count, 1);
        conn.execute("UPDATE todos SET completed = 1, reminder_at = 700000", [])
            .unwrap();
        deliver(&mut conn, 700000, |_| panic!("completed task")).unwrap();
    }
}
