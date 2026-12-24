use windows_sys::core::BOOL;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    System::Threading::GetCurrentProcessId,
    UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsIconic, SetForegroundWindow,
        ShowWindow, SW_RESTORE,
    },
};

// NSH 0.11.0 opens its built-in updater outside the TSX window registry.
const UPDATER_TITLE: &str = "Software Update";

fn is_updater(process: u32, current_process: u32, title: &str) -> bool {
    process == current_process && title == UPDATER_TITLE
}

unsafe extern "system" fn find_updater(window: HWND, target: LPARAM) -> BOOL {
    let mut process = 0;
    // SAFETY: EnumWindows supplies a live HWND and target points to the caller's HWND slot.
    unsafe {
        GetWindowThreadProcessId(window, &mut process);
        if process != GetCurrentProcessId() {
            return 1;
        }
        let mut title = [0u16; 64];
        let len = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
        if len > 0
            && is_updater(
                process,
                GetCurrentProcessId(),
                &String::from_utf16_lossy(&title[..len as usize]),
            )
        {
            *(target as *mut HWND) = window;
            return 0;
        }
    }
    1
}

pub(super) fn focus_existing() -> bool {
    let mut window: HWND = std::ptr::null_mut();
    // SAFETY: EnumWindows calls back synchronously while the HWND slot is alive.
    unsafe {
        EnumWindows(Some(find_updater), &mut window as *mut HWND as LPARAM);
        if window.is_null() {
            return false;
        }
        if IsIconic(window) != 0 {
            ShowWindow(window, SW_RESTORE);
        }
        // An existing window still prevents a new check if Windows denies focus.
        SetForegroundWindow(window);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_a_local_window_and_releases_it_after_close() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, SetWindowTextW,
        };

        struct TestWindow(HWND);
        impl Drop for TestWindow {
            fn drop(&mut self) {
                // SAFETY: this test owns the window and drops it on its creating thread.
                unsafe { DestroyWindow(self.0) };
            }
        }

        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "EggDone updater test\0".encode_utf16().collect();
        // SAFETY: strings are NUL-terminated and the built-in STATIC class needs no instance.
        let window = TestWindow(unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                title.as_ptr(),
                0,
                0,
                0,
                100,
                100,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        });
        assert!(!window.0.is_null());
        assert!(!focus_existing());
        let title: Vec<u16> = format!("{UPDATER_TITLE}\0").encode_utf16().collect();
        // SAFETY: the test window is alive and title is NUL-terminated.
        assert_ne!(unsafe { SetWindowTextW(window.0, title.as_ptr()) }, 0);
        assert!(focus_existing());
        drop(window);
        assert!(!focus_existing());
    }

    #[test]
    fn only_matches_the_current_process_and_exact_updater_title() {
        assert!(is_updater(42, 42, "Software Update"));
        assert!(!is_updater(43, 42, "Software Update"));
        assert!(!is_updater(42, 42, "EggDone"));
        assert!(!is_updater(42, 42, "Software Update - Other"));
    }
}
