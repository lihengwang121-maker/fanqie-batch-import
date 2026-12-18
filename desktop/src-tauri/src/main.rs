// 番茄批量导入助手桌面版：Tauri 2 外壳入口。
// 负责启动内置 Node 引擎、打开本地控制界面窗口、单实例聚焦与退出时清理子进程。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod diagnostics;
mod engine;
mod paths;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use engine::{EngineProcess, Readiness};

fn main() {
    let process_slot: Arc<Mutex<Option<EngineProcess>>> = Arc::new(Mutex::new(None));
    let slot_for_setup = Arc::clone(&process_slot);
    let slot_for_run = Arc::clone(&process_slot);

    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(move |app| {
            diagnostics::note("setup: start");

            let engine_dir = match engine::find_engine_dir(app) {
                Some(path) => path,
                None => {
                    let message = "找不到内置引擎目录 engine。请使用完整安装包，或把 engine 文件夹放在程序同目录后重试。";
                    diagnostics::note("setup: engine dir NOT found");
                    diagnostics::alert(message);
                    return Err(message.to_string().into());
                }
            };
            diagnostics::note(&format!("setup: engine dir = {}", engine_dir.display()));

            let data_dir = paths::resolve_data_dir();
            diagnostics::note(&format!("setup: data dir = {}", data_dir.display()));

            let port = paths::pick_listen_port();
            diagnostics::note(&format!("setup: picked port = {port}"));

            let mut process = match EngineProcess::spawn(&engine_dir, &data_dir, port) {
                Ok(child) => child,
                Err(error) => {
                    diagnostics::note(&format!("setup: spawn failed: {error}"));
                    diagnostics::alert(&error);
                    return Err(error.into());
                }
            };
            diagnostics::note(&format!("setup: spawned engine pid = {}", process.pid()));

            match process.wait_ready(port, Duration::from_secs(20)) {
                Readiness::Ready => {}
                Readiness::Exited(status) => {
                    diagnostics::note(&format!("setup: engine exited early: {status}"));
                    let message = format!(
                        "本地引擎提前退出（{status}）。请查看 {} 里的 engine.log。",
                        data_dir.display()
                    );
                    diagnostics::alert(&message);
                    return Err(message.into());
                }
                Readiness::TimedOut => {
                    process.terminate();
                    diagnostics::note("setup: engine port wait timeout");
                    let message = format!(
                        "本地引擎启动超时（20 秒）。请查看 {} 里的 engine.log。",
                        data_dir.display()
                    );
                    diagnostics::alert(&message);
                    return Err(message.into());
                }
            }
            diagnostics::note("setup: engine port ready");

            let url: tauri::Url = match format!("http://127.0.0.1:{port}/").parse() {
                Ok(value) => value,
                Err(error) => {
                    process.terminate();
                    let message = format!("无法生成界面地址：{error}");
                    diagnostics::note(&format!("setup: bad url: {message}"));
                    diagnostics::alert(&message);
                    return Err(message.into());
                }
            };

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("番茄批量导入助手")
                .inner_size(1360.0, 900.0)
                .min_inner_size(1100.0, 720.0)
                .center()
                .build();
            match &window {
                Ok(_) => diagnostics::note("setup: window created"),
                Err(error) => diagnostics::note(&format!("setup: window create failed: {error}")),
            }
            if let Err(error) = window {
                process.terminate();
                let message = format!("无法创建程序窗口：{error}");
                diagnostics::alert(&message);
                return Err(message.into());
            }

            if let Ok(mut guard) = slot_for_setup.lock() {
                *guard = Some(process);
            }
            diagnostics::note("setup: done");
            Ok(())
        })
        .build(tauri::generate_context!());

    match built {
        Ok(app) => {
            diagnostics::note("event loop: starting");
            app.run(move |_app_handle, event| {
                if let tauri::RunEvent::Exit = event {
                    diagnostics::note("event loop: exit, shutting down engine");
                    if let Ok(mut guard) = slot_for_run.lock() {
                        if let Some(process) = guard.take() {
                            process.terminate();
                        }
                    }
                }
            });
        }
        Err(error) => {
            diagnostics::note(&format!("startup failed: {error}"));
            diagnostics::alert(&format!("番茄批量导入助手启动失败：{error}"));
            std::process::exit(1);
        }
    }
}
