use std::path::Path;

use serde::Deserialize;

pub mod db;
pub mod schedule;
pub mod todos;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    List,
    Add {
        title: String,
        group_uuid: Option<String>,
    },
    Move {
        id: i64,
        group_uuid: Option<String>,
    },
    Groups,
    CreateGroup {
        name: String,
    },
    RenameGroup {
        uuid: String,
        name: String,
    },
    ColorGroup {
        uuid: String,
        color: String,
    },
    ReorderGroups {
        uuids: Vec<String>,
    },
    DeleteGroup {
        uuid: String,
    },
    Toggle {
        id: i64,
        completed: bool,
    },
    Delete {
        id: i64,
    },
    Restore {
        id: i64,
    },
    Edit {
        id: i64,
        title: String,
    },
    Due {
        id: i64,
        due_at: Option<i64>,
    },
    Pin {
        id: i64,
        pinned: bool,
    },
}

/// Return the ordered group list for group commands and visible tasks otherwise.
pub fn dispatch(path: &Path, request: &str) -> Result<String, String> {
    let request = parse_request(request)?;
    let mut connection = db::open(path).map_err(|error| error.to_string())?;
    apply(&mut connection, request)
}

/// Reuse a connection initialized by [`db::open`] without running migrations again.
pub fn dispatch_on(connection: &mut rusqlite::Connection, request: &str) -> Result<String, String> {
    apply(connection, parse_request(request)?)
}

fn parse_request(request: &str) -> Result<Request, String> {
    serde_json::from_str(request).map_err(|error| error.to_string())
}

fn apply(connection: &mut rusqlite::Connection, request: Request) -> Result<String, String> {
    match request {
        Request::List => {}
        Request::Add { title, group_uuid } => {
            todos::create_todo_in_connection(connection, &title, group_uuid)?;
        }
        Request::Move { id, group_uuid } => {
            todos::set_todo_group_in_connection(connection, id, group_uuid, None)?;
        }
        Request::Groups => return groups(connection),
        Request::CreateGroup { name } => {
            todos::create_group_in_connection(connection, &name)?;
            return groups(connection);
        }
        Request::RenameGroup { uuid, name } => {
            todos::update_group_name_in_connection(connection, &uuid, &name)?;
            return groups(connection);
        }
        Request::ColorGroup { uuid, color } => {
            todos::update_group_color_in_connection(connection, &uuid, &color)?;
            return groups(connection);
        }
        Request::ReorderGroups { uuids } => {
            let ordered = todos::reorder_groups_in_connection(connection, &uuids)?;
            return serde_json::to_string(&ordered).map_err(|error| error.to_string());
        }
        Request::DeleteGroup { uuid } => {
            todos::delete_group_in_connection(connection, &uuid)?;
            return groups(connection);
        }
        Request::Toggle { id, completed } => {
            todos::set_todo_completed_in_connection(connection, id, completed)?;
        }
        Request::Delete { id } => {
            todos::soft_delete_todo_in_connection(connection, id, None)?;
        }
        Request::Restore { id } => {
            todos::restore_todo_in_connection(connection, id)?;
        }
        Request::Edit { id, title } => {
            todos::update_todo_title_in_connection(connection, id, &title, None)?;
        }
        Request::Due { id, due_at } => {
            todos::set_due_time_in_connection(connection, id, due_at)?;
        }
        Request::Pin { id, pinned } => {
            todos::set_todo_pinned_in_connection(connection, id, pinned)?;
        }
    }
    let visible = todos::list_todos_from_connection(connection)?;
    serde_json::to_string(&visible).map_err(|error| error.to_string())
}

fn groups(connection: &rusqlite::Connection) -> Result<String, String> {
    let groups = todos::list_groups_from_connection(connection)?;
    serde_json::to_string(&groups).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn dispatch_persists_changes_and_returns_the_visible_list() {
        let path = std::env::temp_dir().join(format!("eggdone-{}.sqlite3", uuid::Uuid::new_v4()));
        let run = |request: Value| -> Value {
            serde_json::from_str(&dispatch(&path, &request.to_string()).unwrap()).unwrap()
        };
        assert_eq!(run(json!({"op":"list"})), json!([]));
        let first = run(json!({"op":"add", "title":" first "}));
        assert_eq!(first[0]["title"], "first");
        let id = &first[0]["id"];
        run(json!({"op":"add", "title":"second"}));
        let pinned = run(json!({"op":"pin", "id":id, "pinned":true}));
        assert_eq!(pinned[0]["id"], *id);
        assert_eq!(pinned[0]["pinned"], true);
        run(json!({"op":"due", "id":id, "due_at":1893456000000_i64}));
        assert_eq!(run(json!({"op":"list"}))[0]["due_at"], 1893456000000_i64);
        let cleared = run(json!({"op":"due", "id":id, "due_at":null}));
        assert!(cleared[0]["due_at"].is_null());
        let edited = run(json!({"op":"edit", "id":id, "title":"updated"}));
        assert_eq!(edited[0]["title"], "updated");
        let completed = run(json!({"op":"toggle", "id":id, "completed":true}));
        assert_eq!(completed[1]["completed"], true);
        let remaining = run(json!({"op":"delete", "id":id}));
        assert_eq!(remaining, json!([completed[0]]));
        let restored = run(json!({"op":"restore", "id":id}));
        assert_eq!(restored[1]["id"], *id);
        assert_eq!(run(json!({"op":"list"})), restored);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn dispatch_on_reuses_the_connection_without_migrating() {
        let mut connection = db::open(Path::new(":memory:")).unwrap();
        // A second migration would try to recreate tables that already exist.
        connection
            .execute("DELETE FROM schema_migrations", [])
            .unwrap();
        let added = dispatch_on(&mut connection, r#"{"op":"add","title":"first"}"#).unwrap();
        assert_eq!(
            dispatch_on(&mut connection, r#"{"op":"list"}"#).unwrap(),
            added
        );
    }

    #[test]
    fn dispatch_groups_and_move_tasks_without_deleting_them() {
        let mut connection = db::open(Path::new(":memory:")).unwrap();
        let mut run = |request: Value| -> Value {
            serde_json::from_str(&dispatch_on(&mut connection, &request.to_string()).unwrap())
                .unwrap()
        };
        assert_eq!(run(json!({"op":"groups"})), json!([]));
        let a = &run(json!({"op":"create_group","name":"Work"}))[0]["uuid"];
        let b = &run(json!({"op":"create_group","name":"Home"}))[1]["uuid"];
        run(json!({"op":"rename_group","uuid":a,"name":"Office"}));
        run(json!({"op":"color_group","uuid":a,"color":"blue"}));
        let ordered = run(json!({"op":"reorder_groups","uuids":[b,a]}));
        assert_eq!(ordered[1]["name"], "Office");
        assert_eq!(ordered[1]["color"], "blue");
        assert_eq!(run(json!({"op":"groups"})), ordered);
        let added = run(json!({"op":"add","title":"Tea","group_uuid":a}));
        assert_eq!(added[0]["group_uuid"], *a);
        let id = &added[0]["id"];
        let moved = run(json!({"op":"move","id":id,"group_uuid":b}));
        assert_eq!(moved[0]["group_uuid"], *b);
        assert_eq!(
            run(json!({"op":"delete_group","uuid":b})),
            json!([ordered[1]])
        );
        let remaining = run(json!({"op":"list"}));
        assert_eq!(remaining[0]["id"], *id);
        assert!(remaining[0]["group_uuid"].is_null());
    }

    #[test]
    fn rejects_invalid_requests() {
        let path = Path::new(":memory:");
        assert!(dispatch(path, r#"{"op":"unknown"}"#).is_err());
        assert!(dispatch(path, r#"{"op":"delete"}"#).is_err());
        assert!(dispatch(path, r#"{"op":"add","title":" "}"#).is_err());
    }
}
