use super::*;

#[test]
fn persisted_requests_and_version_checks() {
    let dir = env::temp_dir().join(format!("eggdone-cli-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("eggdone.sqlite3");
    let write = |name: &str, args: Value| {
        catalog::find(name)?.validate(&args)?;
        write_once(&mut db::open(&path).unwrap(), name, &args)
    };
    let add = json!({"request_id":"create","input":"! 明天 10:30 开会"});
    let todo = write("add", add.clone()).unwrap();
    assert_eq!(todo, write("add", add).unwrap());
    assert_eq!(todo["priority"], 1);
    assert!(write("add", json!({"request_id":"create","input":"other"}))
        .unwrap_err()
        .contains("REQUEST_ID_CONFLICT"));
    let uuid = &todo["uuid"];
    let mut args = json!({"uuid":uuid,"pinned":true,"expected_updated_at":0,"request_id":"pin"});
    assert!(write("pin", args.clone()).unwrap_err().contains("CONFLICT"));
    args["expected_updated_at"] = todo["updated_at"].clone();
    assert_eq!(write("pin", args).unwrap()["pinned"], true);
    write("repeat", json!({"uuid":uuid,"repeat_rule":"daily"})).unwrap();
    let complete = json!({"uuid":uuid,"request_id":"done"});
    let done = write("complete", complete.clone()).unwrap();
    assert!(done["created_todo"]["uuid"].is_string());
    assert_eq!(done, write("complete", complete).unwrap());
    write("archive", json!({"uuid":uuid})).unwrap();
    assert_eq!(
        list_todos_from_connection(&db::open(&path).unwrap())
            .unwrap()
            .len(),
        1
    );
    write("restore", json!({"uuid":uuid})).unwrap();
    let rows = read(
        &db::open(&path).unwrap(),
        "search",
        &json!({"query":"开会","completed":true}),
    )
    .unwrap();
    assert_eq!(rows[0]["uuid"], *uuid);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn invalid_arguments_fail_before_database_access() {
    for (name, args) in [
        ("delete", json!({})),
        ("list", json!({"sql":"x"})),
        ("reschedule", json!({"uuid":"id"})),
        ("priority", json!({"uuid":"id","priority":2})),
        ("pin", json!({"uuid":"id","pinned":"false"})),
    ] {
        assert!(catalog::find(name).unwrap().validate(&args).is_err());
    }
}
