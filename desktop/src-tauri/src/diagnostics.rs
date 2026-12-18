// 启动诊断日志（desktop.log）与原生错误对话框。

use std::fs::OpenOptions;
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::paths::executable_dir;

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// 轻量诊断日志：追加到程序同目录的 desktop.log，同时写到 stderr。
pub fn note(message: &str) {
    let line = format!("[{}] {message}\n", unix_seconds());
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(executable_dir().join("desktop.log"))
    {
        let _ = file.write_all(line.as_bytes());
    }
    eprintln!("{message}");
}

#[cfg(windows)]
pub fn alert(message: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut std::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            style: u32,
        ) -> i32;
    }

    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONERROR: u32 = 0x0000_0010;

    let wide_text: Vec<u16> = OsStr::new(message)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let wide_caption: Vec<u16> = OsStr::new("番茄批量导入助手")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            wide_text.as_ptr(),
            wide_caption.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
    eprintln!("startup error: {message}");
}

#[cfg(not(windows))]
pub fn alert(message: &str) {
    eprintln!("startup error: {message}");
}
