use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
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
    let (mime, bytes) = read_workspace_image_at(workspace, requested)?;
    Ok(data_url(mime, &bytes))
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{};base64,{}", mime, STANDARD.encode(bytes))
}

/// The bytes of a workspace image and its type, after every check.
fn read_workspace_image_at(workspace: &Path, requested: &str) -> Result<(&'static str, Vec<u8>), String> {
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
    Ok((mime, bytes))
}

// History keeps its own copy of each image an answer showed, so an old
// message does not show whatever file is at that path today. Copies are
// named by their SHA-256, so the same chart is stored once.

fn extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        _ => "webp",
    }
}

/// A snapshot id is `<64 hex digits>.<png|jpg|gif|webp>` and nothing else.
fn valid_snapshot_id(id: &str) -> bool {
    let Some((hash, ext)) = id.split_once('.') else { return false };
    hash.len() == 64
        && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && matches!(ext, "png" | "jpg" | "gif" | "webp")
}

/// Copy a workspace image into the snapshot store. Returns its id.
pub fn snapshot_workspace_image_at(workspace: &Path, store: &Path, requested: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let (mime, bytes) = read_workspace_image_at(workspace, requested)?;
    let hash: String = Sha256::digest(&bytes).iter().map(|b| format!("{:02x}", b)).collect();
    let id = format!("{}.{}", hash, extension_for_mime(mime));
    fs::create_dir_all(store).map_err(|e| format!("could not create the image store: {}", e))?;
    let target = store.join(&id);
    if !target.is_file() {
        // Write beside it, then rename, so a crash never leaves half a file under the final name.
        let partial = store.join(format!("{}.partial-{}", id, std::process::id()));
        fs::write(&partial, &bytes).map_err(|e| format!("could not save image copy: {}", e))?;
        fs::rename(&partial, &target).map_err(|e| {
            let _ = fs::remove_file(&partial);
            format!("could not save image copy: {}", e)
        })?;
    }
    Ok(id)
}

pub fn load_image_snapshot_at(store: &Path, id: &str) -> Result<String, String> {
    if !valid_snapshot_id(id) {
        return Err("invalid image snapshot id".to_string());
    }
    let path = store.join(id);
    let mime = mime_for_extension(&path).ok_or_else(|| "unsupported image type".to_string())?;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
        .map_err(|e| format!("image copy not found: {}", e))?;
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("could not read image copy: {}", e))?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES || !signature_matches(mime, &bytes) {
        return Err("image copy is not a supported image".to_string());
    }
    Ok(data_url(mime, &bytes))
}

/// Delete stored copies that `keep` does not name. Returns how many went.
/// Only files named like snapshots are touched; a missing store is empty.
pub fn prune_image_snapshots_at(store: &Path, keep: &[String]) -> Result<usize, String> {
    let entries = match fs::read_dir(store) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(format!("could not read the image store: {}", e)),
    };
    let keep: std::collections::HashSet<&str> = keep.iter().map(String::as_str).collect();
    let mut deleted = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let is_partial = name.contains(".partial-");
        if !(valid_snapshot_id(name) || is_partial) || keep.contains(name) {
            continue;
        }
        let Ok(meta) = entry.path().symlink_metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        match fs::remove_file(entry.path()) {
            Ok(()) => deleted += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("could not delete {}: {}", name, e)),
        }
    }
    Ok(deleted)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))
}

#[tauri::command]
pub async fn snapshot_workspace_image(app: AppHandle, path: String) -> Result<String, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        snapshot_workspace_image_at(&dir.join("workspace"), &dir.join("image-snapshots"), &path)
    })
    .await
    .map_err(|e| format!("image copy failed: {}", e))?
}

#[tauri::command]
pub async fn load_image_snapshot(app: AppHandle, id: String) -> Result<String, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || load_image_snapshot_at(&dir.join("image-snapshots"), &id))
        .await
        .map_err(|e| format!("image load failed: {}", e))?
}

#[tauri::command]
pub async fn prune_image_snapshots(app: AppHandle, keep: Vec<String>) -> Result<usize, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || prune_image_snapshots_at(&dir.join("image-snapshots"), &keep))
        .await
        .map_err(|e| format!("image prune failed: {}", e))?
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
    fn snapshots_keep_the_image_as_it_was() {
        let dir = temp_dir("snapshot");
        let workspace = dir.join("workspace");
        let store = dir.join("image-snapshots");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(workspace.join("chart.png"), PNG).unwrap();

        let id = snapshot_workspace_image_at(&workspace, &store, "chart.png").unwrap();
        assert!(valid_snapshot_id(&id) && id.ends_with(".png"), "{}", id);
        // The same bytes give the same id and one file.
        assert_eq!(snapshot_workspace_image_at(&workspace, &store, "chart.png").unwrap(), id);
        assert_eq!(fs::read_dir(&store).unwrap().count(), 1);

        // A new chart under the same name does not change the copy.
        let newer: &[u8] = b"\x89PNG\r\n\x1a\nnewer-bytes";
        fs::write(workspace.join("chart.png"), newer).unwrap();
        assert_eq!(
            load_image_snapshot_at(&store, &id).unwrap(),
            format!("data:image/png;base64,{}", STANDARD.encode(PNG))
        );
        let id2 = snapshot_workspace_image_at(&workspace, &store, "chart.png").unwrap();
        assert_ne!(id, id2);

        // Prune keeps what is named and leaves other files alone.
        fs::write(store.join("notes.txt"), b"keep me").unwrap();
        assert_eq!(prune_image_snapshots_at(&store, std::slice::from_ref(&id2)).unwrap(), 1);
        assert!(load_image_snapshot_at(&store, &id).is_err());
        assert!(load_image_snapshot_at(&store, &id2).is_ok());
        assert!(store.join("notes.txt").exists());
        assert_eq!(prune_image_snapshots_at(&dir.join("missing"), &[]).unwrap(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn snapshot_ids_are_checked() {
        let dir = temp_dir("ids");
        let store = dir.join("image-snapshots");
        fs::create_dir_all(&store).unwrap();
        fs::write(dir.join("secret.png"), PNG).unwrap();
        for bad in ["../secret.png", "secret.png", "", &format!("{}.png/..", "a".repeat(64)), &format!("{}.svg", "a".repeat(64)), &format!("{}.png", "A".repeat(64))] {
            assert!(!valid_snapshot_id(bad), "{}", bad);
            assert!(load_image_snapshot_at(&store, bad).is_err(), "{}", bad);
        }
        // A link in the store is not followed.
        let id = format!("{}.png", "a".repeat(64));
        std::os::unix::fs::symlink(dir.join("secret.png"), store.join(&id)).unwrap();
        assert!(load_image_snapshot_at(&store, &id).is_err());
        assert_eq!(prune_image_snapshots_at(&store, &[]).unwrap(), 0);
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
