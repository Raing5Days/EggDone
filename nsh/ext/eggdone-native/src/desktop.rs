use serde::Deserialize;
use serde_json::json;

#[cfg(windows)]
mod reminders;
#[cfg(windows)]
mod startup;
#[cfg(windows)]
mod updater;
#[cfg(windows)]
mod window_icon;
#[cfg(windows)]
mod window_mode;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum WindowModeKind {
    Popup,
    Pinned,
    Widget,
}

impl WindowModeKind {
    #[cfg(windows)]
    fn to_native(self) -> window_mode::WindowModeKind {
        match self {
            Self::Popup => window_mode::WindowModeKind::Popup,
            Self::Pinned => window_mode::WindowModeKind::Pinned,
            Self::Widget => window_mode::WindowModeKind::Widget,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Popup => "popup",
            Self::Pinned => "pinned",
            Self::Widget => "widget",
        }
    }
}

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
    WindowMode,
    SetWindowMode {
        mode: WindowModeKind,
    },
    SetWindowIcon {
        #[cfg_attr(not(windows), allow(dead_code))]
        title: String,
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
            Request::WindowMode => Ok(window_mode::capability()),
            Request::SetWindowMode { mode } => window_mode::apply_mode(mode.to_native()),
            Request::SetWindowIcon { title } => window_icon::apply_icon(&title),
        };
    }
    Ok(match request {
        Request::Tick | Request::Actions => json!({}),
        Request::FocusUpdate => json!({"open": false}),
        Request::Startup | Request::SetStartup { .. } => {
            json!({"supported": false, "enabled": false})
        }
        Request::WindowMode => json!({"supported": false, "widgetSupported": false}),
        Request::SetWindowMode { mode } => {
            json!({"supported": false, "widgetSupported": false, "mode": mode.as_str(), "applied": false})
        }
        Request::SetWindowIcon { .. } => json!({"supported": false, "applied": false}),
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
    let mode_cap: serde_json::Value =
        serde_json::from_str(&run(r#"{"op":"windowMode"}"#).unwrap()).unwrap();
    assert_eq!(mode_cap, json!({"supported":false,"widgetSupported":false}));
    let applied: serde_json::Value =
        serde_json::from_str(&run(r#"{"op":"setWindowMode","mode":"widget"}"#).unwrap()).unwrap();
    assert_eq!(
        applied,
        json!({"supported":false,"widgetSupported":false,"mode":"widget","applied":false})
    );
    assert!(run(r#"{"op":"setWindowMode","mode":"invalid"}"#).is_err());
    let icon: serde_json::Value =
        serde_json::from_str(&run(r#"{"op":"setWindowIcon","title":"EggDone 笔记"}"#).unwrap()).unwrap();
    assert_eq!(icon, json!({"supported":false,"applied":false}));
}
