use super::*;
use std::io::{self, BufRead, Write};

const MAX_LINE_BYTES: usize = 64 * 1024;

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

fn serve_stream(mut input: impl BufRead, mut out: impl Write) -> io::Result<()> {
    let mut state = Session::New;
    // Allocate once so extending a partial line never grows beyond the byte limit.
    let mut line = Vec::with_capacity(MAX_LINE_BYTES);
    loop {
        line.clear();
        let mut oversized = false;
        loop {
            let available = input.fill_buf()?;
            if available.is_empty() {
                if line.is_empty() && !oversized {
                    return Ok(());
                }
                break;
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let count = newline.map_or(available.len(), |index| index + 1);
            let content_len = newline.map_or(count, |index| index);
            if !oversized {
                if line.len().saturating_add(content_len) > MAX_LINE_BYTES {
                    oversized = true;
                    line.clear();
                } else {
                    line.extend_from_slice(&available[..content_len]);
                }
            }
            input.consume(count);
            if newline.is_some() {
                break;
            }
        }
        if oversized {
            writeln!(out, "{}", error(&Value::Null, -32700, "Parse error"))?;
            out.flush()?;
            continue;
        }
        while line.last().is_some_and(|byte| byte.is_ascii_whitespace()) {
            line.pop();
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let response = match serde_json::from_slice(&line) {
            Ok(req) => state.handle(req),
            Err(_) => Some(error(&Value::Null, -32700, "Parse error")),
        };
        if let Some(response) = response {
            writeln!(out, "{response}")?;
            out.flush()?;
        }
    }
}

pub fn serve() -> io::Result<()> {
    serve_stream(io::stdin().lock(), io::stdout().lock())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn responses(input: &[u8]) -> Vec<Value> {
        let mut output = Vec::new();
        serve_stream(input, &mut output).unwrap();
        output
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).unwrap())
            .collect()
    }

    #[test]
    fn blank_lines_are_ignored() {
        let output = responses(b"\n \t\r\n{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n\n");
        assert_eq!(output.len(), 1);
        assert_eq!(output[0]["id"], 1);
    }

    #[test]
    fn oversized_line_is_rejected_and_next_line_recovers() {
        let mut input = vec![b'x'; MAX_LINE_BYTES + 1];
        input.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}\n");
        let output = responses(&input);
        assert_eq!(output.len(), 3);
        assert_eq!(output[0]["error"]["code"], -32700);
        assert_eq!(output[1]["id"], 1);
        assert_eq!(output[2]["id"], 2);
    }

    #[test]
    fn line_limit_handles_exact_boundary_eof_and_invalid_utf8() {
        let ping = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        let mut input = vec![b' '; MAX_LINE_BYTES - ping.len()];
        input.extend_from_slice(ping);
        assert_eq!(responses(&input)[0]["id"], 1);
        input.insert(0, b' ');
        assert_eq!(responses(&input)[0]["error"]["code"], -32700);
        assert_eq!(responses(&[0xff, b'\n'])[0]["error"]["code"], -32700);
        assert!(responses(b" \t\r").is_empty());
    }

    #[test]
    fn chunked_oversized_input_recovers_without_resetting_session() {
        let mut input = br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
"#.to_vec();
        input.extend(std::iter::repeat_n(b'x', MAX_LINE_BYTES * 8));
        input.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n");
        let mut output = Vec::new();
        serve_stream(
            io::BufReader::with_capacity(7, input.as_slice()),
            &mut output,
        )
        .unwrap();
        let values: Vec<Value> = output
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).unwrap())
            .collect();
        assert_eq!(values.len(), 3);
        assert_eq!(values[1]["error"]["code"], -32700);
        assert!(values[2]["result"]["tools"].is_array());
    }
}
