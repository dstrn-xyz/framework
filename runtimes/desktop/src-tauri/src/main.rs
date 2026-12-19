/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * desktop tauri host dispatcher.
 * receives the native_call command from the webview via __TAURI__.core.invoke,
 * validates the window's origin against ALLOWED_ORIGINS, routes to plugins::dispatch,
 * injects the storage path on startup via storage::set_storage_path(app_data_dir),
 * and echoes the per-call token in every response to defeat response spoofing.
 */

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

pub mod auth;
pub mod storage;
mod bridge;
mod plugins;

use serde::Serialize;
use tauri::{Manager, State, WebviewWindow};

#[derive(Serialize)]
struct NativeResponse {
    id: String,
    token: String,
    success: bool,
    result: serde_json::Value,
}

#[derive(Clone)]
struct AppState {
    allowed_origins: std::collections::HashSet<String>,
}

fn main() {
    let mut allowed = std::collections::HashSet::new();
    let embedded_origins: &[&str] = &[/* @dstrn-allowed-origins */ "http://localhost:8250" /* @end-dstrn-allowed-origins */];
    for o in embedded_origins {
        let trimmed = o.trim();
        if !trimmed.is_empty() {
            allowed.insert(trimmed.to_string());
        }
    }
    let env_origins = std::env::var("DSTRN_ALLOWED_ORIGINS").unwrap_or_default();
    for o in env_origins.split(',') {
        let trimmed = o.trim();
        if !trimmed.is_empty() {
            allowed.insert(trimmed.to_string());
        }
    }

    let state = AppState { allowed_origins: allowed };

    tauri::Builder::default()
        .manage(state.clone())
        .setup(|app| {
            let path = app.path().app_data_dir()
                .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default());
            std::fs::create_dir_all(&path).ok();
            let storage_file = path.join("dstrn_storage.json");
            storage::set_storage_path(storage_file);

            let polyfill_src = bridge::source();
            let reg = plugins::native_methods_mapping();
            let json = serde_json::to_string(&reg).unwrap_or_else(|_| "{}".to_string());
            let init_script = format!("{}\nwindow.__dstrn_register_native_methods({});", polyfill_src, json);

            if let Some(window) = app.get_webview_window("main") {
                window.eval(&init_script).ok();
            } else if let Some(win_cfg) = app.config().app.windows.first() {
                let _ = tauri::WebviewWindowBuilder::from_config(app, win_cfg)?
                    .initialization_script(&init_script)
                    .build();
            } else {
                let _ = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                    .initialization_script(&init_script)
                    .build();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![native_call])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn native_call(id: String, token: String, module: String, method: String, params: serde_json::Value, frame_origin: Option<String>, window: WebviewWindow, state: State<AppState>) -> NativeResponse {
    let window_origin = window.url().ok().map(|u| {
        let scheme = u.scheme();
        let host = u.host_str().unwrap_or("");
        match u.port() {
            Some(port) => format!("{}://{}:{}", scheme, host, port),
            None => format!("{}://{}", scheme, host),
        }
    }).unwrap_or_default();
    let origin = match frame_origin {
        Some(ref o) if !o.is_empty() && o == &window_origin => o.clone(),
        _ => {
            return NativeResponse {
                id,
                token,
                success: false,
                result: serde_json::json!("origin rejected"),
            };
        }
    };
    let is_internal = origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin == "https://tauri.localhost"
        || origin == "ipc://localhost"
        || origin == "http://ipc.localhost"
        || origin == "https://ipc.localhost";
    if !is_internal && !state.allowed_origins.contains(&origin) {
        return NativeResponse {
            id,
            token,
            success: false,
            result: serde_json::json!("origin rejected"),
        };
    }

    let (success, result, err) = plugins::dispatch(&module, &method, &params);
    NativeResponse {
        id,
        token,
        success,
        result: if success { result } else { err },
    }
}
