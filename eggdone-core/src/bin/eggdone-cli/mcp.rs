use super::*;
use std::io::{self, BufRead, Write};

#[derive(PartialEq, Default)]
enum Session {
    #[default]
    New,
    Starting,
    Ready,
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

impl Session {
    fn handle(&mut self, request: Value) -> Option<Value> {
        let id = &request["id"];
        let method = request["method"].as_str();
        if request["jsonrpc"] != "2.0"
            || method.is_none()
            || (request.get("id").is_some() && !id.is_string() && !id.is_number())
        {
            return Some(error(&Value::Null, -32600, "Invalid request"));
        }
        if request.get("id").is_none() {
            if method == Some("notifications/initialized") && *self == Self::Starting {
                *self = Self::Ready;
            }
            return None;
        }
        let p = &request["params"];
        let invalid = || Some(error(id, -32602, "Invalid params"));
        if request.get("params").is_some() && !p.is_object() {
            return invalid();
        }
        let result = match method? {
            "ping" => json!({}),
            "initialize" => {
                let Some(version) = p["protocolVersion"].as_str() else {
                    return invalid();
                };
                let version = match version {
                    "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" => version,
                    _ => "2025-11-25",
                };
                *self = Self::Starting;
                json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"eggdone-cli","version":env!("CARGO_PKG_VERSION")}})
            }
            _ if *self != Self::Ready => return Some(error(id, -32002, "Server not initialized")),
            "tools/list" => json!({"tools":catalog::tools()}),
            "tools/call" => {
                let Some(name) = p["name"].as_str() else {
                    return invalid();
                };
                let Ok(spec) = catalog::find(name) else {
                    return Some(error(id, -32602, "Unknown tool"));
                };
                let args = p.get("arguments").cloned().unwrap_or(json!({}));
                if let Err(msg) = spec.validate(&args) {
                    return Some(error(id, -32602, &msg));
                }
                match store::execute(name, &args, spec.write) {
                    Ok(value) => {
                        json!({"content":[{"type":"text","text":value.to_string()}],"isError":false})
                    }
                    Err(msg) => json!({"content":[{"type":"text","text":msg}],"isError":true}),
                }
            }
            _ => return Some(error(id, -32601, "Method not found")),
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}

pub fn serve() -> io::Result<()> {
    let mut state = Session::New;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().split(b'\n') {
        let response = match serde_json::from_slice(&line?) {
            Ok(req) => state.handle(req),
            Err(_) => Some(error(&Value::Null, -32700, "Parse error")),
        };
        if let Some(response) = response {
            writeln!(out, "{response}")?;
            out.flush()?;
        }
    }
    Ok(())
}
