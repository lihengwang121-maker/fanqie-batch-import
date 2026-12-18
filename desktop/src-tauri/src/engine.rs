// 内置 Node 引擎进程管理：定位引擎目录、启动隐藏子进程、等待端口、关闭时优雅退出。

use std::fs::{self, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use tauri::Manager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn is_engine_dir(path: &Path) -> bool {
    path.join("server.js").is_file()
        && path.join("node.exe").is_file()
        && path.join("public").join("index.html").is_file()
}

/// 查找内置引擎目录：环境变量 → 程序同目录 / 资源目录 → 开发目录。
pub fn find_engine_dir(app: &tauri::App) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(value) = std::env::var("FQ_ENGINE_DIR") {
        if !value.trim().is_empty() {
            candidates.push(PathBuf::from(value));
        }
    }

    let exe_dir = crate::paths::executable_dir();
    candidates.push(exe_dir.join("engine"));
    candidates.push(exe_dir.join("resources").join("engine"));
    candidates.push(exe_dir.join("resources").join("_up_").join("engine"));
    candidates.push(exe_dir.join("resources").join("_up_").join("engine").join("engine"));
    if let Some(parent) = exe_dir.parent() {
        candidates.push(parent.join("engine"));
        candidates.push(parent.join("resources").join("engine"));
    }

    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("engine"));
        candidates.push(resource_dir.join("resources").join("engine"));
        candidates.push(resource_dir.join("_up_").join("engine"));
        candidates.push(resource_dir.join("_up_").join("engine").join("engine"));
        candidates.push(resource_dir.clone());
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("engine"));
    candidates.push(manifest_dir.join("..").join("engine"));
    candidates.push(manifest_dir.join("..").join("..").join("engine"));

    candidates.into_iter().find(|path| is_engine_dir(path))
}

pub enum Readiness {
    Ready,
    TimedOut,
    Exited(String),
}

pub struct EngineProcess {
    child: Child,
}

impl EngineProcess {
    pub fn spawn(engine_dir: &Path, data_dir: &Path, port: u16) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|error| format!("无法创建数据目录 {}：{error}", data_dir.display()))?;

        let node_binary = engine_dir.join("node.exe");
        let server_script = engine_dir.join("server.js");
        let engine_log = data_dir.join("engine.log");

        let oversized = fs::metadata(&engine_log)
            .map(|meta| meta.len() > 2 * 1024 * 1024)
            .unwrap_or(false);

        let mut options = OpenOptions::new();
        options.create(true).write(true);
        if oversized {
            options.truncate(true);
        } else {
            options.append(true);
        }
        let log_file = options.open(&engine_log).ok();

        let mut command = Command::new(&node_binary);
        command
            .arg(&server_script)
            .current_dir(engine_dir)
            .env("FQ_DATA_DIR", data_dir)
            .env("PORT", port.to_string())
            .env("NO_OPEN", "1")
            .env("FQ_EXIT_ON_STDIN_EOF", "1")
            .stdin(Stdio::piped());

        match log_file {
            Some(file) => {
                if let Ok(stderr_file) = file.try_clone() {
                    command.stdout(Stdio::from(file)).stderr(Stdio::from(stderr_file));
                } else {
                    command.stdout(Stdio::null()).stderr(Stdio::null());
                }
            }
            None => {
                command.stdout(Stdio::null()).stderr(Stdio::null());
            }
        }

        #[cfg(windows)]
        {
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let child = command
            .spawn()
            .map_err(|error| format!("引擎进程启动失败：{error}"))?;
        Ok(Self { child })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn wait_ready(&mut self, port: u16, timeout: Duration) -> Readiness {
        let address = SocketAddr::from(([127, 0, 0, 1], port));
        let started = Instant::now();
        while started.elapsed() < timeout {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Readiness::Exited(status.to_string());
            }
            if TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok() {
                return Readiness::Ready;
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        Readiness::TimedOut
    }

    /// 关闭 stdin 管道通知 server.js 优雅退出；最多等待 3 秒，超时强制结束。
    pub fn terminate(mut self) {
        drop(self.child.stdin.take());
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(3) {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
