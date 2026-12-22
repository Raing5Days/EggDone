use serde::Deserialize;
use serde_json::json;

#[cfg(windows)]
mod reminders;
#[cfg(windows)]
mod startup;
#[cfg(windows)]
mod updater;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Tick,
    Actions,
    FocusUpdate,
    Startup,
    SetStartup {
        #[cfg_attr(not(windows), allow(dead_code))]
        enabled: bool,
    },
}

pub fn run(request: &str) -> Result<String, String> {
    let request: Request = serde_json::from_str(request).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if !cfg!(test) && std::env::var_os("EGGDONE_NSH_TEST_DIR").is_none() {
        return match request {
            Request::Tick => reminders::tick(),
            Request::Actions => Ok(reminders::take_actions().unwrap_or_else(|| "{}".into())),
            Request::FocusUpdate => Ok(json!({"open": updater::focus_existing()}).to_string()),
            Request::Startup => startup::configure(None),
            Request::SetStartup { enabled } => startup::configure(Some(enabled)),
        };
    }
    Ok(match request {
        Request::Tick | Request::Actions => json!({}),
        Request::FocusUpdate => json!({"open": false}),
        Request::Startup | Request::SetStartup { .. } => {
            json!({"supported": false, "enabled": false})
        }
    }
    .to_string())
}

#[test]
fn isolated_requests_do_not_register_or_send() {
    assert_eq!(run(r#"{"op":"tick"}"#).unwrap(), "{}");
    assert_eq!(run(r#"{"op":"focusUpdate"}"#).unwrap(), r#"{"open":false}"#);
    for request in [
        r#"{"op":"startup"}"#,
        r#"{"op":"setStartup","enabled":true}"#,
    ] {
        let response: serde_json::Value = serde_json::from_str(&run(request).unwrap()).unwrap();
        assert_eq!(response, json!({"supported":false,"enabled":false}));
    }
    assert!(run(r#"{"op":"setStartup"}"#).is_err());
}
