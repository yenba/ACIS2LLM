use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use serde_json::{Value, json};
use reqwest::Client;
use tauri::{AppHandle, Manager};

static WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn legacy_models_json_path() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".pi").join("agent").join("models.json")
}

/// The sidecar's agent dir is `<app data>/sidecar/pi-agent` (see `sidecar_env`
/// and `initEnv`). Keep the app's custom provider config there instead of
/// mutating the user's global `~/.pi/agent/models.json`.
fn app_models_json_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    Ok(data_dir
        .join("sidecar")
        .join("pi-agent")
        .join("models.json"))
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {}", parent.display(), e))?;
    }
    let contents = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let counter = WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("models.json");
    let tmp = path.with_file_name(format!(
        "{}.{}.{}.tmp",
        file_name,
        std::process::id(),
        counter
    ));
    fs::write(&tmp, contents).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not write {}: {}", tmp.display(), e)
    })?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not replace {}: {}", path.display(), e)
    })
}

fn read_models_config(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(json!({}));
    }
    let content = fs::read_to_string(path)
        .map_err(|e| format!("Could not read {}: {}", path.display(), e))?;
    let data: Value = serde_json::from_str(&content)
        .map_err(|e| format!("Invalid JSON in {}: {}", path.display(), e))?;
    if !data.is_object() {
        return Err(format!(
            "Invalid models config in {}: expected a JSON object",
            path.display()
        ));
    }
    Ok(data)
}

fn ensure_providers_object(data: &mut Value) -> Result<(), String> {
    let obj = data
        .as_object_mut()
        .ok_or_else(|| "models config must be a JSON object".to_string())?;
    match obj.get("providers") {
        None => {
            obj.insert("providers".to_string(), json!({}));
            Ok(())
        }
        Some(value) if value.is_object() => Ok(()),
        Some(_) => Err("models config \"providers\" must be a JSON object".to_string()),
    }
}

/// Copy a legacy `providers.local` entry from the global pi config into the
/// app's isolated config on first run. Never modifies the global file.
fn migrate_legacy_local_provider(app_path: &Path, legacy_path: &Path) -> Result<(), String> {
    if app_path.exists() || !legacy_path.exists() {
        return Ok(());
    }
    let Ok(content) = fs::read_to_string(legacy_path) else {
        return Ok(());
    };
    let Ok(legacy) = serde_json::from_str::<Value>(&content) else {
        return Ok(());
    };
    let Some(local) = legacy
        .get("providers")
        .and_then(|p| p.get("local"))
        .filter(|v| v.is_object())
        .cloned()
    else {
        return Ok(());
    };
    let data = json!({ "providers": { "local": local } });
    write_json_atomic(app_path, &data)
}

pub(crate) fn migrate_legacy_for_app(app: &AppHandle) {
    let Ok(app_path) = app_models_json_path(app) else {
        return;
    };
    let legacy_path = legacy_models_json_path();
    if let Err(e) = migrate_legacy_local_provider(&app_path, &legacy_path) {
        log::warn!("local_provider: migration failed: {}", e);
    }
}

fn remove_local_provider_at(path: &Path) -> Result<(), String> {
    let existed = path.exists();
    let mut data = read_models_config(path)?;
    ensure_providers_object(&mut data)?;
    let removed = data
        .get_mut("providers")
        .and_then(|p| p.as_object_mut())
        .and_then(|providers| providers.remove("local"))
        .is_some();
    if !existed && !removed {
        return Ok(());
    }
    write_json_atomic(path, &data)
}

fn get_local_provider_at(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let data = read_models_config(path)?;
    Ok(data
        .get("providers")
        .and_then(|p| p.get("local"))
        .and_then(|local| local.get("baseUrl"))
        .and_then(|u| u.as_str())
        .map(|url| url.to_string()))
}

async fn set_local_provider_at(path: &Path, url: &str) -> Result<(), String> {
    if url.trim().is_empty() {
        return remove_local_provider_at(path);
    }

    let mut data = read_models_config(path)?;
    ensure_providers_object(&mut data)?;

    let base_url = url.trim().trim_end_matches('/').to_string();

    // Fetch models from the OpenAI-compatible endpoint
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
    let models_url = format!("{}/models", base_url);

    let response = client.get(&models_url)
        .send()
        .await
        .map_err(|e| format!("Failed to connect to local provider: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("Server returned error: {}", response.status()));
    }

    let models_data: Value = response.json()
        .await
        .map_err(|e| format!("Invalid JSON response: {}", e))?;

    let mut models_arr = Vec::new();
    if let Some(data_arr) = models_data.get("data").and_then(|d| d.as_array()) {
        for item in data_arr {
            if let Some(id) = item.get("id").and_then(|i| i.as_str()) {
                models_arr.push(json!({ "id": id }));
            }
        }
    }

    if models_arr.is_empty() {
        return Err("Connected successfully, but no models found.".to_string());
    }

    let local = json!({
        "baseUrl": base_url,
        "api": "openai-completions",
        "apiKey": "dummy",
        "models": models_arr
    });

    data["providers"]["local"] = local;
    write_json_atomic(path, &data)
}

#[tauri::command]
pub async fn set_local_provider(app: AppHandle, url: String) -> Result<(), String> {
    let path = app_models_json_path(&app)?;
    if let Err(e) = migrate_legacy_local_provider(&path, &legacy_models_json_path()) {
        log::warn!("local_provider: migration failed: {}", e);
    }
    set_local_provider_at(&path, &url).await
}

#[tauri::command]
pub async fn get_local_provider(app: AppHandle) -> Result<Option<String>, String> {
    let path = app_models_json_path(&app)?;
    if let Err(e) = migrate_legacy_local_provider(&path, &legacy_models_json_path()) {
        log::warn!("local_provider: migration failed: {}", e);
    }
    get_local_provider_at(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let id = WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "acis-local-provider-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn migrates_only_local_provider_from_legacy_without_touching_it() {
        let dir = temp_dir("migrate");
        let app_path = dir.join("app").join("pi-agent").join("models.json");
        let legacy_path = dir.join("legacy").join("models.json");
        fs::create_dir_all(legacy_path.parent().unwrap()).unwrap();
        let legacy_local = json!({
            "baseUrl": "http://localhost:11434/v1",
            "api": "openai-completions",
            "apiKey": "dummy",
            "models": [{ "id": "llama" }]
        });
        let legacy_contents = serde_json::to_string_pretty(&json!({
            "providers": {
                "local": legacy_local,
                "other": { "baseUrl": "https://example.invalid" }
            }
        }))
        .unwrap();
        fs::write(&legacy_path, &legacy_contents).unwrap();

        migrate_legacy_local_provider(&app_path, &legacy_path).unwrap();

        let migrated: Value =
            serde_json::from_str(&fs::read_to_string(&app_path).unwrap()).unwrap();
        assert_eq!(migrated, json!({ "providers": { "local": legacy_local } }));
        assert_eq!(fs::read_to_string(&legacy_path).unwrap(), legacy_contents);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn does_not_overwrite_existing_app_config() {
        let dir = temp_dir("no-overwrite");
        let app_path = dir.join("app").join("models.json");
        let legacy_path = dir.join("legacy").join("models.json");
        fs::create_dir_all(app_path.parent().unwrap()).unwrap();
        fs::create_dir_all(legacy_path.parent().unwrap()).unwrap();
        fs::write(&app_path, r#"{"providers":{}}"#).unwrap();
        fs::write(
            &legacy_path,
            r#"{"providers":{"local":{"baseUrl":"http://localhost:11434/v1"}}}"#,
        )
        .unwrap();

        migrate_legacy_local_provider(&app_path, &legacy_path).unwrap();

        assert_eq!(
            fs::read_to_string(&app_path).unwrap(),
            r#"{"providers":{}}"#
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn removes_local_provider_and_keeps_other_config() {
        let dir = temp_dir("remove");
        let path = dir.join("models.json");
        fs::write(
            &path,
            serde_json::to_string(&json!({
                "providers": {
                    "local": { "baseUrl": "http://localhost:11434/v1" },
                    "other": { "baseUrl": "https://example.invalid" }
                },
                "extra": true
            }))
            .unwrap(),
        )
        .unwrap();

        remove_local_provider_at(&path).unwrap();

        let data: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert!(data["providers"].get("local").is_none());
        assert_eq!(data["providers"]["other"]["baseUrl"], "https://example.invalid");
        assert_eq!(data["extra"], true);
        assert_eq!(get_local_provider_at(&path).unwrap(), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn malformed_providers_are_rejected_without_overwriting() {
        let dir = temp_dir("malformed");
        let path = dir.join("models.json");
        let original = r#"{"providers":[]}"#;
        fs::write(&path, original).unwrap();

        let err = remove_local_provider_at(&path).unwrap_err();
        assert!(err.contains("providers"));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        fs::remove_dir_all(dir).unwrap();
    }
}
