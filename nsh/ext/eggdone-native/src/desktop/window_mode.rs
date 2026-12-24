use serde::{Deserialize, Serialize};
use serde_json::json;
use windows_sys::core::BOOL;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    System::Threading::GetCurrentProcessId,
    UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetWindowTextW, GetWindowThreadProcessId,
        SetWindowLongPtrW, SetWindowPos, GWLP_HWNDPARENT, HWND_BOTTOM, HWND_NOTOPMOST,
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    },
};

const MAIN_WINDOW_TITLE: &str = "EggDone";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum WindowModeKind {
    Popup,
    Pinned,
    Widget,
}

impl WindowModeKind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Popup => "popup",
            Self::Pinned => "pinned",
            Self::Widget => "widget",
        }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn is_main_window(process: u32, current_process: u32, title: &str) -> bool {
    process == current_process && title == MAIN_WINDOW_TITLE
}

unsafe extern "system" fn find_main_window_proc(window: HWND, target: LPARAM) -> BOOL {
    let mut process = 0;
    // SAFETY: EnumWindows supplies a live HWND and target points to the caller's HWND slot.
    unsafe {
        GetWindowThreadProcessId(window, &mut process);
        let current = GetCurrentProcessId();
        if process != current {
            return 1;
        }
        let mut title = [0u16; 64];
        let len = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
        if len > 0
            && is_main_window(
                process,
                current,
                &String::from_utf16_lossy(&title[..len as usize]),
            )
        {
            *(target as *mut HWND) = window;
            return 0;
        }
    }
    1
}

fn find_main_window() -> Option<HWND> {
    let mut window: HWND = std::ptr::null_mut();
    // SAFETY: EnumWindows invokes the callback synchronously while `window` is alive.
    unsafe {
        EnumWindows(Some(find_main_window_proc), &mut window as *mut HWND as LPARAM);
    }
    (!window.is_null()).then_some(window)
}

unsafe extern "system" fn find_worker_with_defview(window: HWND, target: LPARAM) -> BOOL {
    let defview_class = wide("SHELLDLL_DefView");
    // SAFETY: EnumWindows supplies a live HWND and defview_class is NUL-terminated.
    unsafe {
        let defview = FindWindowExW(
            window,
            std::ptr::null_mut(),
            defview_class.as_ptr(),
            std::ptr::null(),
        );
        if !defview.is_null() {
            *(target as *mut HWND) = window;
            return 0;
        }
    }
    1
}

fn find_desktop_host() -> Option<HWND> {
    let progman_class = wide("Progman");
    let defview_class = wide("SHELLDLL_DefView");
    // SAFETY: Class names are NUL-terminated; FindWindowW/FindWindowExW tolerate null parents.
    unsafe {
        let progman = FindWindowW(progman_class.as_ptr(), std::ptr::null());
        if !progman.is_null() {
            let defview = FindWindowExW(
                progman,
                std::ptr::null_mut(),
                defview_class.as_ptr(),
                std::ptr::null(),
            );
            if !defview.is_null() {
                return Some(progman);
            }
        }
        // Classic Windows 10/11 desktop places SHELLDLL_DefView under a top-level WorkerW.
        let mut host: HWND = std::ptr::null_mut();
        EnumWindows(
            Some(find_worker_with_defview),
            &mut host as *mut HWND as LPARAM,
        );
        if !host.is_null() {
            return Some(host);
        }
        (!progman.is_null()).then_some(progman)
    }
}

fn apply_mode_to_window(window: HWND, mode: WindowModeKind, desktop_host: Option<HWND>) -> Result<(), String> {
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
    // SAFETY: Caller supplies a valid top-level window HWND; SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE
    // preserves window bounds and focus while adjusting only owner and Z-order.
    unsafe {
        match mode {
            WindowModeKind::Widget => {
                let host = desktop_host
                    .ok_or_else(|| "未找到桌面图标宿主窗口，无法启用桌面小组件模式".to_string())?;
                // Setting the desktop host as owner keeps the window above desktop icons
                // and prevents Win+D from minimizing it while allowing normal windows above it.
                SetWindowLongPtrW(window, GWLP_HWNDPARENT, host as isize);
                SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
                SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, flags);
            }
            WindowModeKind::Popup | WindowModeKind::Pinned => {
                SetWindowLongPtrW(window, GWLP_HWNDPARENT, 0);
                SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, flags);
            }
        }
    }
    Ok(())
}

pub(super) fn capability() -> String {
    let desktop_host = find_desktop_host();
    json!({
        "supported": true,
        "widgetSupported": desktop_host.is_some(),
        "reason": if desktop_host.is_some() {
            serde_json::Value::Null
        } else {
            json!("当前环境未检测到桌面图标层，桌面小组件模式可能受限")
        }
    })
    .to_string()
}

pub(super) fn apply_mode(mode: WindowModeKind) -> Result<String, String> {
    let desktop_host = find_desktop_host();
    let Some(window) = find_main_window() else {
        return Ok(json!({
            "supported": true,
            "widgetSupported": desktop_host.is_some(),
            "mode": mode.as_str(),
            "applied": false
        })
        .to_string());
    };
    apply_mode_to_window(window, mode, desktop_host)?;
    Ok(json!({
        "supported": true,
        "widgetSupported": desktop_host.is_some(),
        "mode": mode.as_str(),
        "applied": true
    })
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetWindow, GetWindowRect, GW_OWNER, WS_POPUP,
        },
    };

    struct TestWindow(HWND);
    impl Drop for TestWindow {
        fn drop(&mut self) {
            // SAFETY: this test owns the window and drops it on its creating thread.
            unsafe { DestroyWindow(self.0) };
        }
    }

    fn create_hidden_window(title: &str) -> TestWindow {
        let class = wide("STATIC");
        let text = wide(title);
        // SAFETY: strings are NUL-terminated and WS_POPUP without WS_VISIBLE never shows on screen.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                text.as_ptr(),
                WS_POPUP,
                120,
                140,
                320,
                240,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null());
        TestWindow(hwnd)
    }

    #[test]
    fn only_matches_current_process_and_exact_main_title() {
        assert!(is_main_window(42, 42, "EggDone"));
        assert!(!is_main_window(43, 42, "EggDone"));
        assert!(!is_main_window(42, 42, "关于 EggDone"));
        assert!(!is_main_window(42, 42, "Software Update"));
    }

    #[test]
    fn sets_and_clears_owner_without_changing_bounds() {
        let host = create_hidden_window("EggDone test host");
        let panel = create_hidden_window("EggDone test panel");
        let mut before = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        let mut after_widget = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        let mut after_pinned = RECT { left: 0, top: 0, right: 0, bottom: 0 };

        // SAFETY: both windows are valid hidden test windows created on this thread.
        unsafe {
            assert_ne!(GetWindowRect(panel.0, &mut before), 0);
            apply_mode_to_window(panel.0, WindowModeKind::Widget, Some(host.0)).unwrap();
            assert_eq!(GetWindow(panel.0, GW_OWNER), host.0);
            assert_ne!(GetWindowRect(panel.0, &mut after_widget), 0);

            apply_mode_to_window(panel.0, WindowModeKind::Pinned, Some(host.0)).unwrap();
            assert!(GetWindow(panel.0, GW_OWNER).is_null());
            assert_ne!(GetWindowRect(panel.0, &mut after_pinned), 0);
        }

        assert_eq!(
            (before.left, before.top, before.right, before.bottom),
            (after_widget.left, after_widget.top, after_widget.right, after_widget.bottom)
        );
        assert_eq!(
            (before.left, before.top, before.right, before.bottom),
            (after_pinned.left, after_pinned.top, after_pinned.right, after_pinned.bottom)
        );
        assert!(apply_mode_to_window(panel.0, WindowModeKind::Widget, None).is_err());
    }
}
