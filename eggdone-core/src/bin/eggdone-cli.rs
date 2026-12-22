#[path = "eggdone-cli/catalog.rs"]
mod catalog;
#[path = "eggdone-cli/http.rs"]
mod http;
#[path = "eggdone-cli/mcp.rs"]
mod mcp;
#[path = "eggdone-cli/store.rs"]
mod store;

use serde_json::{json, Value};
use std::{env, process::ExitCode};

type Output = Result<Value, String>;

pub(crate) fn run(name: &str, args: Value) -> Output {
    run_at(&store::directory()?, name, args)
}

pub(crate) fn run_at(directory: &std::path::Path, name: &str, args: Value) -> Output {
    let spec = catalog::find(name)?;
    spec.validate(&args)?;
    store::execute_at(directory, name, &args, spec.write)
}

fn cli(args: Vec<String>) -> Output {
    let mut iter = args.into_iter();
    let mut name = iter.next().unwrap_or_default();
    if name == "group" {
        name = format!("group-{}", iter.next().unwrap_or_else(|| "list".into()));
    }
    if matches!(name.as_str(), "" | "schema" | "help" | "--help" | "-h") {
        return Ok(
            json!({"usage":"eggdone-cli <command> [positional ...] [--field value] | mcp", "quick_examples":eggdone_core::quick::syntax(),"tools":catalog::tools()}),
        );
    }
    let spec = catalog::find(&name)?;
    let mut values = json!({});
    while let Some(arg) = iter.next() {
        if arg == "--help" {
            return Ok(spec.tool());
        }
        if arg == "--json" {
            continue;
        }
        let (key, raw) = if let Some(option) = arg.strip_prefix("--") {
            let (field, value) = match option.split_once('=') {
                Some((key, value)) => (key, value.to_owned()),
                None => (option, iter.next().ok_or("选项缺少值")?),
            };
            (field.replace('-', "_"), value)
        } else {
            let key = spec
                .fields()
                .find(|k| values.get(k).is_none())
                .ok_or("位置参数过多")?;
            (key.to_string(), arg)
        };
        if values.get(&key).is_some() {
            return Err("参数重复".into());
        }
        values[&key] = catalog::convert(&key, raw)?;
    }
    run(&name, values)
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    if args == ["mcp"] || args == ["mcp", "--stdio"] {
        return if mcp::serve().is_ok() {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        };
    }
    if args.first().is_some_and(|arg| arg == "http") {
        return match http::serve(&args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("HTTP 服务失败：{error}");
                ExitCode::FAILURE
            }
        };
    }
    match cli(args) {
        Ok(value) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            println!("{}", json!({"error":error}));
            ExitCode::FAILURE
        }
    }
}
