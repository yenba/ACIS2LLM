use std::fs;
use std::path::Path;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::{AppHandle, Manager};

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

fn mime_for_extension(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        _ => None,
    }
}

pub fn load_workspace_image_at(workspace: &Path, requested: &str) -> Result<String, String> {
    let requested = requested
        .trim()
        .trim_matches(|c| matches!(c, '"' | '\'' | '`'));
    if requested.is_empty() {
        return Err("image path is empty".to_string());
    }
    if requested.contains("://") || requested.contains('\0') {
        return Err("invalid image path".to_string());
    }

    let canonical_workspace = fs::canonicalize(workspace)
        .map_err(|e| format!("workspace not available: {}", e))?;
    let requested_path = Path::new(requested);
    let candidate = if requested_path.is_absolute() {
        requested_path.to_path_buf()
    } else {
        canonical_workspace.join(requested_path)
    };

    let canonical = fs::canonicalize(&candidate)
        .map_err(|e| format!("image not found: {}", e))?;
    if !canonical.starts_with(&canonical_workspace) {
        return Err("image path is outside the workspace".to_string());
    }

    let mime = mime_for_extension(&canonical)
        .ok_or_else(|| "unsupported image type".to_string())?;
    let metadata = fs::metadata(&canonical)
        .map_err(|e| format!("image not accessible: {}", e))?;
    if !metadata.is_file() {
        return Err("image path is not a file".to_string());
    }
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err("image is too large".to_string());
    }

    let bytes = fs::read(&canonical)
        .map_err(|e| format!("could not read image: {}", e))?;
    Ok(format!("data:{};base64,{}", mime, STANDARD.encode(bytes)))
}

#[tauri::command]
pub fn load_workspace_image(app: AppHandle, path: String) -> Result<String, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    load_workspace_image_at(&data_dir.join("workspace"), &path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "acis-workspace-images-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn loads_relative_and_absolute_images() {
        let dir = temp_dir("load");
        let workspace = dir.join("workspace");
        fs::create_dir_all(workspace.join("charts")).unwrap();
        let image_path = workspace.join("charts").join("chart.png");
        fs::write(&image_path, b"png-bytes").unwrap();

        assert_eq!(
            load_workspace_image_at(&workspace, "charts/chart.png").unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(b"png-bytes"))
        );
        assert_eq!(
            load_workspace_image_at(&workspace, image_path.to_str().unwrap()).unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(b"png-bytes"))
        );
        assert_eq!(
            load_workspace_image_at(&workspace, " \"charts/chart.png\" ").unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(b"png-bytes"))
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_paths_outside_workspace() {
        let dir = temp_dir("outside");
        let workspace = dir.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let outside = dir.join("outside.png");
        fs::write(&outside, b"secret").unwrap();

        assert!(load_workspace_image_at(&workspace, "../outside.png").is_err());
        assert!(load_workspace_image_at(&workspace, outside.to_str().unwrap()).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_missing_and_unsupported_files() {
        let dir = temp_dir("invalid");
        let workspace = dir.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(workspace.join("notes.txt"), b"text").unwrap();

        assert!(load_workspace_image_at(&workspace, "missing.png").is_err());
        assert!(load_workspace_image_at(&workspace, "notes.txt").is_err());
        assert!(load_workspace_image_at(&workspace, "   ").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
