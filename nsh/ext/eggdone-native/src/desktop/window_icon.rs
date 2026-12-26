use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use windows_sys::core::BOOL;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    System::Threading::GetCurrentProcessId,
    UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, EnumWindows, GetSystemMetrics, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible, LoadImageW, SendMessageW, SetClassLongPtrW,
        GCLP_HICON, GCLP_HICONSM, HICON, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTCOLOR,
        LR_LOADFROMFILE, SM_CXICON, SM_CXSMICON, SM_CYICON, SM_CYSMICON, WM_SETICON,
    },
};

const APP_ICON_ICO: &[u8] = include_bytes!("../../../../../assets/icon.ico");
const NOTES_TITLE_SUFFIX: &str = "EggDone 笔记";

static CACHED_ICONS: OnceLock<Option<(usize, usize)>> = OnceLock::new();

struct IconEntry {
    width: i32,
    height: i32,
    bpp: u16,
    offset: usize,
    size: usize,
}

fn parse_ico_entries(data: &[u8]) -> Vec<IconEntry> {
    if data.len() < 6 {
        return Vec::new();
    }
    let ico_type = u16::from_le_bytes([data[2], data[3]]);
    if ico_type != 1 {
        return Vec::new();
    }
    let count = u16::from_le_bytes([data[4], data[5]]) as usize;
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let base = 6 + i * 16;
        if base + 16 > data.len() {
            break;
        }
        let width = if data[base] == 0 { 256 } else { data[base] as i32 };
        let height = if data[base + 1] == 0 { 256 } else { data[base + 1] as i32 };
        let bpp = u16::from_le_bytes([data[base + 6], data[base + 7]]);
        let size = u32::from_le_bytes([data[base + 8], data[base + 9], data[base + 10], data[base + 11]]) as usize;
        let offset = u32::from_le_bytes([data[base + 12], data[base + 13], data[base + 14], data[base + 15]]) as usize;
        if size > 0 && offset.checked_add(size).is_some_and(|end| end <= data.len()) {
            entries.push(IconEntry { width, height, bpp, offset, size });
        }
    }
    entries
}

fn pick_entry<'a>(entries: &'a [IconEntry], target_w: i32, target_h: i32) -> Option<&'a IconEntry> {
    entries.iter().min_by_key(|entry| {
        let undersized = i32::from(entry.width < target_w || entry.height < target_h);
        let diff = (entry.width - target_w).abs() + (entry.height - target_h).abs();
        (undersized, diff, std::cmp::Reverse(entry.bpp))
    })
}

fn ensure_cached_ico_file() -> Option<PathBuf> {
    let path = std::env::temp_dir().join("eggdone-app-icon.ico");
    if fs::read(&path).as_deref().ok() != Some(APP_ICON_ICO) {
        fs::write(&path, APP_ICON_ICO).ok()?;
    }
    Some(path)
}

fn load_hicon_from_file(path: &PathBuf, target_w: i32, target_h: i32) -> HICON {
    let wide: Vec<u16> = path
        .as_os_str()
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 path to a valid `.ico` file on disk.
    unsafe {
        LoadImageW(
            std::ptr::null_mut(),
            wide.as_ptr(),
            IMAGE_ICON,
            target_w,
            target_h,
            LR_LOADFROMFILE,
        ) as HICON
    }
}

fn create_hicon_fallback(data: &[u8], target_w: i32, target_h: i32) -> HICON {
    let entries = parse_ico_entries(data);
    let Some(entry) = pick_entry(&entries, target_w, target_h) else {
        return std::ptr::null_mut();
    };
    let slice = &data[entry.offset..entry.offset + entry.size];
    // SAFETY: `slice` is a valid ICO image payload and `0x00030000` is the Win32 icon format version.
    unsafe {
        CreateIconFromResourceEx(
            slice.as_ptr(),
            slice.len() as u32,
            1,
            0x0003_0000,
            target_w,
            target_h,
            LR_DEFAULTCOLOR,
        )
    }
}

fn app_icons() -> Option<(HICON, HICON)> {
    let cached = *CACHED_ICONS.get_or_init(|| {
        // SAFETY: GetSystemMetrics takes fixed system metric constants.
        let (big_w, big_h, small_w, small_h) = unsafe {
            (
                GetSystemMetrics(SM_CXICON).max(32),
                GetSystemMetrics(SM_CYICON).max(32),
                GetSystemMetrics(SM_CXSMICON).max(16),
                GetSystemMetrics(SM_CYSMICON).max(16),
            )
        };
        let (mut big, mut small) = if let Some(path) = ensure_cached_ico_file() {
            (
                load_hicon_from_file(&path, big_w, big_h),
                load_hicon_from_file(&path, small_w, small_h),
            )
        } else {
            (std::ptr::null_mut(), std::ptr::null_mut())
        };
        if big.is_null() {
            big = create_hicon_fallback(APP_ICON_ICO, big_w, big_h);
        }
        if small.is_null() {
            small = create_hicon_fallback(APP_ICON_ICO, small_w, small_h);
        }
        if big.is_null() && small.is_null() {
            None
        } else {
            let big = if big.is_null() { small } else { big };
            let small = if small.is_null() { big } else { small };
            Some((big as usize, small as usize))
        }
    });
    cached.map(|(big, small)| (big as HICON, small as HICON))
}

struct FindContext<'a> {
    target_title: &'a str,
    found: HWND,
}

unsafe extern "system" fn find_window_proc(window: HWND, param: LPARAM) -> BOOL {
    let mut process = 0;
    // SAFETY: EnumWindows supplies a live HWND and `param` points to a valid `FindContext`.
    unsafe {
        GetWindowThreadProcessId(window, &mut process);
        if process != GetCurrentProcessId() {
            return 1;
        }
        if IsWindowVisible(window) == 0 {
            return 1;
        }
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(window, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]);
        let ctx = &mut *(param as *mut FindContext<'_>);
        if title == ctx.target_title || title.ends_with(NOTES_TITLE_SUFFIX) {
            ctx.found = window;
            return 0;
        }
    }
    1
}

fn find_target_window(target_title: &str) -> Option<HWND> {
    let mut ctx = FindContext {
        target_title,
        found: std::ptr::null_mut(),
    };
    // SAFETY: EnumWindows invokes `find_window_proc` synchronously while `ctx` is alive.
    unsafe {
        EnumWindows(Some(find_window_proc), &mut ctx as *mut FindContext<'_> as LPARAM);
    }
    (!ctx.found.is_null()).then_some(ctx.found)
}

pub(super) fn apply_icon(title: &str) -> Result<String, String> {
    let Some((big, small)) = app_icons() else {
        return Ok(json!({ "supported": true, "applied": false, "reason": "无法加载应用图标" }).to_string());
    };
    let Some(hwnd) = find_target_window(title) else {
        return Ok(json!({ "supported": true, "applied": false }).to_string());
    };
    // SAFETY: `hwnd` is a visible top-level window of the current process and `big`/`small` are process-lifetime HICONs.
    unsafe {
        SetClassLongPtrW(hwnd, GCLP_HICON, big as isize);
        SetClassLongPtrW(hwnd, GCLP_HICONSM, small as isize);
        SendMessageW(hwnd, WM_SETICON, ICON_BIG as WPARAM, big as LPARAM);
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL as WPARAM, small as LPARAM);
    }
    Ok(json!({ "supported": true, "applied": true }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_ico_has_expected_entries() {
        let entries = parse_ico_entries(APP_ICON_ICO);
        assert!(!entries.is_empty());
        assert!(pick_entry(&entries, 32, 32).is_some());
        assert!(pick_entry(&entries, 16, 16).is_some());
    }
}
