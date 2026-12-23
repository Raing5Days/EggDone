use std::{
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use crate::{
    cloud::{self, Request as CloudRequest},
    s3_sync,
    sync::{build_document, SyncDocument},
};
use eggdone_core::{db, todos};

#[test]
fn read_only_cloud_requests_do_not_acquire_sync_lock() {
    let runtime = s3_sync::SyncRuntime::default();
    let _guard = runtime.acquire().unwrap();
    let mut connection = db::open(Path::new(":memory:")).unwrap();
    let current_thread = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let settings = current_thread
        .block_on(cloud::execute(
            &mut connection,
            CloudRequest::Settings,
            &runtime,
        ))
        .unwrap();
    let head = current_thread.block_on(cloud::execute(
        &mut connection,
        CloudRequest::Head,
        &runtime,
    ));

    assert!(settings.is_object());
    assert_ne!(head.unwrap_err(), "同步正在进行，请稍候");
    for request in [CloudRequest::Delete, CloudRequest::Test, CloudRequest::Sync] {
        let error = current_thread
            .block_on(cloud::execute(&mut connection, request, &runtime))
            .unwrap_err();
        assert_eq!(error, "同步正在进行，请稍候");
    }
}

fn device(group: &str, task: &str) -> rusqlite::Connection {
    let db = db::open(Path::new(":memory:")).unwrap();
    todos::create_group_in_connection(&db, group).unwrap();
    let uuid = build_document(&db, db::now_millis())
        .unwrap()
        .groups
        .remove(0)
        .uuid;
    todos::create_todo_in_connection(&db, task, Some(uuid)).unwrap();
    db
}

#[test]
fn task_sync_creates_then_reloads_and_merges_after_a_conditional_write_conflict() {
    let mut first = device("Work", "Draft");
    let mut second = device("Home", "Shop");
    let mut expected = build_document(&first, db::now_millis()).unwrap();
    let other = build_document(&second, db::now_millis()).unwrap();
    expected.todos[0].title = "Revised draft".into();
    expected.todos[0].updated_at += 1;
    expected.todos.extend(other.todos);
    expected.groups.extend(other.groups);

    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let (stop, stopped) = mpsc::channel::<()>();
    let server = thread::spawn(move || serve(listener, stopped));
    let result = runtime.block_on(async {
        let prepared = s3_sync::prepared_for_test(&endpoint);
        tokio::time::timeout(Duration::from_secs(10), async {
            let created = cloud::sync_tasks(&mut first, &prepared).await?;
            assert_eq!(created["etag"], "\"v1\"");
            let merged = cloud::sync_tasks(&mut second, &prepared).await?;
            assert_eq!(merged["retried"], true);
            assert_eq!(merged["etag"], "\"v3\"");
            cloud::sync_tasks(&mut first, &prepared).await?;
            Ok::<_, String>(())
        })
        .await
    });
    drop(stop);
    let (steps, remote) = server.join().unwrap();
    result
        .expect("task sync timed out")
        .expect("task sync failed");
    assert!(
        matches!(steps, 7 | 8),
        "incomplete S3 exchange after {steps} requests"
    );
    for doc in [
        remote.unwrap(),
        build_document(&first, db::now_millis()).unwrap(),
        build_document(&second, db::now_millis()).unwrap(),
    ] {
        assert_eq!(doc.todos.len(), 2);
        assert_eq!(doc.groups.len(), 2);
        for todo in &expected.todos {
            assert!(
                doc.todos.contains(todo),
                "missing task or changed membership: {todo:?} in {:?}",
                doc.todos
            );
        }
        for group in &expected.groups {
            assert!(
                doc.groups.contains(group),
                "missing group: {group:?} in {:?}",
                doc.groups
            );
        }
    }
}

fn serve(listener: TcpListener, stopped: mpsc::Receiver<()>) -> (usize, Option<SyncDocument>) {
    let deadline = Instant::now() + Duration::from_secs(12);
    let mut step = 0;
    let mut remote: Option<SyncDocument> = None;
    loop {
        assert!(
            Instant::now() < deadline,
            "mock S3 timed out at step {step}"
        );
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                match stopped.recv_timeout(Duration::from_millis(2)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    _ => return (step, remote),
                }
            }
            Err(error) => panic!("mock S3 accept failed: {error}"),
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let request = read_request(&stream);
        let mut body = Vec::new();
        let (status, etag) = match (step, request.method.as_str()) {
            (0, "GET") => ("404 Not Found", None),
            (1, "PUT") => {
                assert_eq!(request.conditions, ["if-none-match: *"]);
                remote = Some(serde_json::from_slice(&request.body).unwrap());
                ("200 OK", Some("v1"))
            }
            (2 | 4 | 6, "GET") => {
                body = serde_json::to_vec(remote.as_ref().unwrap()).unwrap();
                (
                    "200 OK",
                    Some(match step {
                        2 => "v1",
                        4 => "v2",
                        _ => "v3",
                    }),
                )
            }
            (3, "PUT") => {
                assert_eq!(request.conditions, ["if-match: \"v1\""]);
                // Another writer commits between the second device's GET and PUT.
                let task = &mut remote.as_mut().unwrap().todos[0];
                task.title = "Revised draft".into();
                task.updated_at += 1;
                ("412 Precondition Failed", None)
            }
            // The last read may be followed by a write even if nothing changed.
            (5 | 7, "PUT") => {
                let (previous, next) = if step == 5 {
                    ("v2", "v3")
                } else {
                    ("v3", "v4")
                };
                assert_eq!(request.conditions, [format!("if-match: \"{previous}\"")]);
                remote = Some(serde_json::from_slice(&request.body).unwrap());
                ("200 OK", Some(next))
            }
            _ => panic!("unexpected {} at S3 step {step}", request.method),
        };
        let header = etag
            .map(|tag| format!("ETag: \"{tag}\"\r\n"))
            .unwrap_or_default();
        write!(
            stream,
            "HTTP/1.1 {status}\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .unwrap();
        stream.write_all(&body).unwrap();
        step += 1;
    }
}

struct Request {
    method: String,
    conditions: Vec<String>,
    body: Vec<u8>,
}

fn read_request(stream: &TcpStream) -> Request {
    let mut reader = BufReader::new(stream).take(128 * 1024);
    let mut lines = (&mut reader).lines();
    let start = lines.next().unwrap().unwrap();
    let mut parts = start.split_whitespace();
    let method = parts.next().unwrap().to_owned();
    assert_eq!(
        parts.next(),
        Some("/test/todos.json"),
        "unexpected S3 endpoint: {start}"
    );
    let mut conditions = Vec::new();
    let mut length = 0;
    loop {
        let line = lines.next().unwrap().unwrap();
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':').unwrap();
        let name = name.to_ascii_lowercase();
        match name.as_str() {
            "content-length" => length = value.trim().parse::<usize>().unwrap(),
            "if-match" | "if-none-match" => conditions.push(format!("{name}: {}", value.trim())),
            _ => {}
        }
    }
    assert!(length as u64 <= reader.limit());
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    Request {
        method,
        conditions,
        body,
    }
}
