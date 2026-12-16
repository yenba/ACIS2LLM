use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::{AppHandle, Manager};

const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

/// The file signature must match the extension, so a renamed file of another
/// type is not handed to the webview as an image.
fn signature_matches(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

/// Open without following a link in the last component, then ask the kernel
/// where the open file really is. Model-run commands can write in the
/// workspace, so a path checked a moment ago may have been swapped for a link.
fn open_confined(path: &Path, root: &Path) -> Result<File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|e| format!("image not accessible: {}", e))?;
    let opened = fd_path(&file)?;
    if !opened.starts_with(root) {
        return Err("image path is outside the workspace".to_string());
    }
    Ok(file)
}

#[cfg(target_os = "macos")]
fn fd_path(file: &File) -> Result<PathBuf, String> {
    use std::ffi::CStr;
    use std::os::fd::AsRawFd;
    let mut buf = vec![0 as libc::c_char; libc::PATH_MAX as usize];
    // SAFETY: F_GETPATH writes a NUL-terminated path of at most PATH_MAX bytes.
    let rc = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) };
    if rc == -1 {
        return Err("could not resolve the opened image".to_string());
    }
    // SAFETY: buf is NUL-terminated after a successful F_GETPATH.
    let path = unsafe { CStr::from_ptr(buf.as_ptr()) };
    Ok(PathBuf::from(path.to_string_lossy().into_owned()))
}

#[cfg(not(target_os = "macos"))]
fn fd_path(file: &File) -> Result<PathBuf, String> {
    use std::os::fd::AsRawFd;
    fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
        .map_err(|_| "could not resolve the opened image".to_string())
}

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
    let file = open_confined(&canonical, &canonical_workspace)?;
    // Metadata and bytes come from the one open handle, not from the path.
    let metadata = file
        .metadata()
        .map_err(|e| format!("image not accessible: {}", e))?;
    if !metadata.is_file() {
        return Err("image path is not a file".to_string());
    }
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err("image is too large".to_string());
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("could not read image: {}", e))?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("image is too large".to_string());
    }
    if !signature_matches(mime, &bytes) {
        return Err("file content is not a supported image".to_string());
    }
    Ok(format!("data:{};base64,{}", mime, STANDARD.encode(bytes)))
}

/// Runs off the main thread: a read and base64 encode of a large image must
/// not freeze the window.
#[tauri::command]
pub async fn load_workspace_image(app: AppHandle, path: String) -> Result<String, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    tauri::async_runtime::spawn_blocking(move || {
        load_workspace_image_at(&data_dir.join("workspace"), &path)
    })
    .await
    .map_err(|e| format!("image load failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\npng-bytes";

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
        fs::write(&image_path, PNG).unwrap();

        assert_eq!(
            load_workspace_image_at(&workspace, "charts/chart.png").unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(PNG))
        );
        assert_eq!(
            load_workspace_image_at(&workspace, image_path.to_str().unwrap()).unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(PNG))
        );
        assert_eq!(
            load_workspace_image_at(&workspace, " \"charts/chart.png\" ").unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(PNG))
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

    #[test]
    fn rejects_links_and_wrong_signatures() {
        let dir = temp_dir("links");
        let workspace = dir.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let outside = dir.join("outside.png");
        fs::write(&outside, PNG).unwrap();
        std::os::unix::fs::symlink(&outside, workspace.join("link.png")).unwrap();
        fs::write(workspace.join("fake.png"), b"not an image").unwrap();

        assert!(load_workspace_image_at(&workspace, "link.png").is_err());
        assert!(load_workspace_image_at(&workspace, "fake.png").is_err());
        // The opened handle is checked too, not just the path string.
        let ws = fs::canonicalize(&workspace).unwrap();
        assert!(open_confined(&fs::canonicalize(&outside).unwrap(), &ws).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
