use super::*;
use eggdone_core::todos;

#[test]
fn preview_confirm_and_reimport() {
    let source = db::open(Path::new(":memory:")).unwrap();
    let group = todos::create_group_in_connection(&source, "Work").unwrap();
    let group = serde_json::to_value(group).unwrap();
    let uuid = group["uuid"].as_str().unwrap().to_owned();
    todos::create_todo_in_connection(&source, "Review", Some(uuid)).unwrap();
    let mut file = serde_json::to_value(sync::build_document(&source, 1).unwrap()).unwrap();
    file["exported_at"] = json!(1);
    file.as_object_mut().unwrap().remove("device_id");
    for key in ["groups", "todos"] {
        file[key][0].as_object_mut().unwrap().remove("updated_by");
    }
    let content = file.to_string();
    let mut target = db::open(Path::new(":memory:")).unwrap();
    let preview = import(&mut target, &content, None).unwrap();
    assert_eq!(preview["todos"]["added"], 1);
    assert_eq!(preview["groups"]["added"], 1);
    let token = preview["token"].as_str();
    assert!(import(&mut target, &format!("{content} "), token).is_err());
    assert!(sync::build_document(&target, 0).unwrap().groups.is_empty());
    todos::create_todo_in_connection(&target, "Local", None).unwrap();
    assert!(import(&mut target, &content, token).is_err());
    let preview = import(&mut target, &content, None).unwrap();
    import(&mut target, &content, preview["token"].as_str()).unwrap();
    assert_eq!(sync::build_document(&target, 0).unwrap().todos.len(), 2);
    let again = import(&mut target, &content, None).unwrap();
    assert_eq!(again["todos"], json!({"added":0,"updated":0,"deleted":0}));
    let updated = file["todos"][0]["updated_at"].as_i64().unwrap() + 1;
    file["todos"][0]["updated_at"] = json!(updated);
    file["todos"][0]["deleted_at"] = json!(updated);
    let deletion = file.to_string();
    let preview = import(&mut target, &deletion, None).unwrap();
    assert_eq!(preview["todos"]["deleted"], 1);
    import(&mut target, &deletion, preview["token"].as_str()).unwrap();
    assert_eq!(
        import(&mut target, &content, None).unwrap()["todos"],
        again["todos"]
    );
    file["todos"][0]["uuid"] = json!("invalid");
    assert!(import(&mut target, &file.to_string(), None).is_err());
}

#[test]
fn concurrent_write_invalidates_confirmation_before_upsert() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let path = dir.join("test.sqlite3");
    let mut target = db::open(&path).unwrap();
    let panel = db::open(&path).unwrap();
    let source = db::open(Path::new(":memory:")).unwrap();
    todos::create_todo_in_connection(&source, "Incoming", None).unwrap();
    let remote = sync::build_document(&source, 1).unwrap();
    let tx = target.transaction().unwrap();
    sync::build_document(&tx, 0).unwrap();
    todos::create_todo_in_connection(&panel, "Concurrent", None).unwrap();
    guard_snapshot(&tx).unwrap();
    tx.commit().unwrap();
    let error = sync::merge_remote_document(&mut target, &remote, 2).unwrap_err();
    assert!(error.contains("重新预览"), "{error}");
    let local = sync::build_document(&target, 0).unwrap();
    assert_eq!(local.todos.len(), 1);
    assert_eq!(local.todos[0].title, "Concurrent");
    drop(panel);
    drop(target);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn snapshot_and_export_do_not_overwrite() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let mut source = db::open(&dir.join("live.sqlite3")).unwrap();
    todos::create_todo_in_connection(&source, "Snapshot", None).unwrap();
    let export = dir.join("tasks.json");
    let backup = dir.join("snapshot.sqlite3");
    save(&mut source, &export, false).unwrap();
    save(&mut source, &backup, true).unwrap();
    assert!(save(&mut source, &export, true).is_err());
    assert!(save(&mut source, &backup, false).is_err());
    let doc = parse(&fs::read_to_string(export).unwrap()).unwrap();
    let snapshot = Connection::open(backup).unwrap();
    assert_eq!(
        doc,
        sync::build_document(&snapshot, doc.generated_at).unwrap()
    );
    drop(snapshot);
    drop(source);
    fs::remove_dir_all(dir).unwrap();
}
