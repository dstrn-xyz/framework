pub fn handle(method: &str, params: &serde_json::Value) -> (bool, serde_json::Value, serde_json::Value) {
    match method {
        "hello" => {
            let msg = params["msg"].as_str().unwrap_or("");
            (true, serde_json::json!(format!("hello from desktop: {}", msg)), serde_json::json!(null))
        },
        _ => (false, serde_json::json!(null), serde_json::json!(format!("unknown method: {}", method)))
    }
}