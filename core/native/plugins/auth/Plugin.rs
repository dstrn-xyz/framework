/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * auth plugin: desktop rust implementation
 * session id and db store persist in the same dstrn_storage.json as storage
 * known limitation: session ids persist in plaintext in this file on desktop, unlike android encrypted preferences and ios keychain
 * matches core/native/plugins/auth/index.js method names
 */

use std::collections::HashMap;

use crate::storage;

pub fn handle(method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {
    match method {
        "setSession" => {
            let id = params["id"].as_str().unwrap_or("");
            if id.is_empty() {
                return make_error("auth: invalid session id");
            }
            let mut map = storage::STORAGE.lock().unwrap();
            map.insert("dstrn.session.id".to_string(), id.to_string());
            storage::save_storage(&map);
            (true, serde_json::json!(true), serde_json::json!(null))
        }
        "getSession" => {
            let val = storage::STORAGE.lock().unwrap().get("dstrn.session.id").cloned();
            match val {
                Some(v) => (true, serde_json::json!(v), serde_json::json!(null)),
                None => (true, serde_json::json!(null), serde_json::json!(null)),
            }
        }
        "clearSession" => {
            let mut map = storage::STORAGE.lock().unwrap();
            map.remove("dstrn.session.id");
            storage::save_storage(&map);
            (true, serde_json::json!(true), serde_json::json!(null))
        }
        "db_get" => {
            let key = params["key"].as_str().unwrap_or("");
            let val = storage::STORAGE.lock().unwrap().get(&format!("dstrn.db.{}", key)).cloned();
            match val {
                Some(v) => (true, serde_json::json!(v), serde_json::json!(null)),
                None => (true, serde_json::json!(null), serde_json::json!(null)),
            }
        }
        "db_set" => {
            let key = params["key"].as_str().unwrap_or("");
            let value = params["value"].as_str().unwrap_or("");
            let mut map = storage::STORAGE.lock().unwrap();
            map.insert(format!("dstrn.db.{}", key), value.to_string());
            storage::save_storage(&map);
            (true, serde_json::json!(true), serde_json::json!(null))
        }
        _ => make_error(&format!("auth: unknown method {}", method)),
    }
}

fn make_error(msg: &str) -> (bool, serde_json::Value, serde_json::Value) {
    (false, serde_json::json!(null), serde_json::json!(msg))
}
