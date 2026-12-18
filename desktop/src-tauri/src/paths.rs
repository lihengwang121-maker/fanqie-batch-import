// 路径、数据目录与端口选择。

use std::net::TcpListener;
use std::path::PathBuf;

pub fn executable_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 数据目录：环境变量 FQ_DATA_DIR 优先，否则放在程序同目录的 data/。
pub fn resolve_data_dir() -> PathBuf {
    if let Ok(value) = std::env::var("FQ_DATA_DIR") {
        if !value.trim().is_empty() {
            return PathBuf::from(value);
        }
    }
    executable_dir().join("data")
}

/// 优先固定端口段 5178..=5190（同一端口可保留界面偏好），都被占用时交给系统分配。
pub fn pick_listen_port() -> u16 {
    for candidate in 5178u16..=5190 {
        if TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            return candidate;
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|address| address.port())
        .unwrap_or(5178)
}
