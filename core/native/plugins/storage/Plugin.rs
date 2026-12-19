/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * storage plugin: desktop rust implementation
 * key/value store persisted to dstrn_storage.json under the tauri app_data_dir
 * (resolved at host startup via storage::set_storage_path, never cwd-relative)
 * matches core/native/plugins/storage/index.js method names
 */

use std::collections::HashMap;
use std::io::Write;
use std::sync::{Mutex, OnceLock};

pub static STORAGE: std::sync::LazyLock<Mutex<HashMap<String, String>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

static STORAGE_PATH: OnceLock<std::path::PathBuf> = OnceLock::new();

pub fn set_storage_path(p: std::path::PathBuf) {
    let _ = STORAGE_PATH.set(p);
    let mut map = STORAGE.lock().unwrap();
    if let Some(path) = STORAGE_PATH.get() {
        match std::fs::read_to_string(path) {
            Ok(data) => match serde_json::from_str::<HashMap<String, String>>(&data) {
                Ok(json) => *map = json,
                Err(_) => backup_corrupt(path),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => backup_corrupt(path),
        }
    }
}

// rename aside instead of starting empty in place so the next save cannot destroy the recoverable bytes
fn backup_corrupt(path: &std::path::Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = std::path::PathBuf::from(format!("{}.corrupt-{}-{}", path.display(), std::process::id(), stamp));
    if std::fs::rename(path, &backup).is_err() {
        if std::fs::copy(path, &backup).is_ok() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn storage_path() -> &'static std::path::Path {
    STORAGE_PATH.get().map(|p| p.as_path()).unwrap_or_else(|| {
        let path = std::env::var("DSTRN_STORAGE_FILE")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| {
                let mut p = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
                p.push("dstrn_storage.json");
                p
            });
        let _ = STORAGE_PATH.set(path);
        STORAGE_PATH.get().unwrap().as_path()
    })
}

pub fn save_storage(map: &HashMap<String, String>) {
    if let Ok(json) = serde_json::to_string(map) {
        let path = storage_path();
        let tmp = std::path::PathBuf::from(format!("{}.tmp", path.display()));
        // write beside the target and rename over it so a crash during the write leaves the previous file intact
        let result = (|| -> std::io::Result<()> {
            let mut file = std::fs::File::create(&tmp)?;
            file.write_all(json.as_bytes())?;
            file.sync_all()?;
            std::fs::rename(&tmp, path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp);
        } else {
            sync_parent(path);
        }
    }
}

#[cfg(unix)]
fn sync_parent(path: &std::path::Path) {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| std::path::Path::new("."));
    if let Ok(dir) = std::fs::File::open(parent) {
        let _ = dir.sync_all();
    }
}

#[cfg(not(unix))]
fn sync_parent(_path: &std::path::Path) {
}

pub fn handle(method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {
    let raw_key = params["key"].as_str().unwrap_or("");
    let key = format!("dstrn_storage_{}", raw_key);
    match method {
        "set" => {
            let value = params["value"].as_str().unwrap_or("");
            let mut map = STORAGE.lock().unwrap();
            map.insert(key, value.to_string());
            save_storage(&map);
            (true, serde_json::json!(true), serde_json::json!(null))
        }
        "get" => {
            let val = STORAGE.lock().unwrap().get(&key).cloned();
            match val {
                Some(v) => (true, serde_json::json!(v), serde_json::json!(null)),
                None => (true, serde_json::json!(null), serde_json::json!(null)),
            }
        }
        "remove" => {
            let mut map = STORAGE.lock().unwrap();
            map.remove(&key);
            save_storage(&map);
            (true, serde_json::json!(true), serde_json::json!(null))
        }
        _ => make_error(&format!("storage: unknown method {}", method)),
    }
}

fn make_error(msg: &str) -> (bool, serde_json::Value, serde_json::Value) {
    (false, serde_json::json!(null), serde_json::json!(msg))
}
