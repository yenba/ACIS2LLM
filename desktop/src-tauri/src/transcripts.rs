//! Saved agent transcripts in `pi-agent/sessions`.
//!
//! Versions before 0.1.55 saved one transcript per chat request, and debug
//! runs (`ACIS_DEBUG_SESSIONS=1`) still do. They hold whole conversations,
//! street addresses included, so the user can have old ones deleted.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

const SECONDS_PER_DAY: u64 = 24 * 60 * 60;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct TranscriptSummary {
    pub count: u64,
    pub bytes: u64,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct PruneReport {
    pub deleted: u64,
    pub kept: u64,
}

fn sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    Ok(data_dir.join("sidecar").join("pi-agent").join("sessions"))
}

/// Transcript files directly in `dir`: regular `.jsonl` files only. Links,
/// folders and anything else are never counted or deleted.
fn transcripts(dir: &Path) -> io::Result<Vec<(PathBuf, fs::Metadata)>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        // symlink_metadata: a link is reported as a link, not as its target
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
            found.push((path, meta));
        }
    }
    Ok(found)
}

pub fn summarize(dir: &Path) -> io::Result<TranscriptSummary> {
    let files = transcripts(dir)?;
    Ok(TranscriptSummary {
        count: files.len() as u64,
        bytes: files.iter().map(|(_, meta)| meta.len()).sum(),
    })
}

/// Delete transcripts last changed more than `max_days` days before `now`.
pub fn prune(dir: &Path, max_days: u32, now: SystemTime) -> io::Result<PruneReport> {
    let age = Duration::from_secs(u64::from(max_days) * SECONDS_PER_DAY);
    // A limit reaching back before the clock's start means nothing is that old.
    let Some(cutoff) = now.checked_sub(age) else {
        return Ok(PruneReport { deleted: 0, kept: transcripts(dir)?.len() as u64 });
    };
    let mut report = PruneReport::default();
    for (path, meta) in transcripts(dir)? {
        let modified = meta.modified()?;
        if modified < cutoff {
            match fs::remove_file(&path) {
                Ok(()) => report.deleted += 1,
                // Already gone (another prune, or the user): nothing to do
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        } else {
            report.kept += 1;
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn get_transcript_summary(app: AppHandle) -> Result<TranscriptSummary, String> {
    let dir = sessions_dir(&app)?;
    summarize(&dir).map_err(|e| format!("Could not read saved transcripts: {}", e))
}

#[tauri::command]
pub async fn prune_transcripts(app: AppHandle, max_days: u32) -> Result<PruneReport, String> {
    if max_days == 0 {
        return Err("Enter a number of days of 1 or more.".into());
    }
    let dir = sessions_dir(&app)?;
    let report = prune(&dir, max_days, SystemTime::now())
        .map_err(|e| format!("Could not delete old transcripts: {}", e))?;
    log::info!(
        "prune_transcripts: deleted {} older than {} days, kept {}",
        report.deleted, max_days, report.kept
    );
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEST_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "acis-transcripts-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_aged(path: &Path, days_old: u64, now: SystemTime) {
        fs::write(path, b"{}\n").unwrap();
        let when = now - Duration::from_secs(days_old * SECONDS_PER_DAY);
        File::options().write(true).open(path).unwrap().set_modified(when).unwrap();
    }

    #[test]
    fn deletes_only_old_jsonl_files() {
        let dir = temp_dir("prune");
        let now = SystemTime::now();
        write_aged(&dir.join("old.jsonl"), 40, now);
        write_aged(&dir.join("new.jsonl"), 5, now);
        write_aged(&dir.join("notes.txt"), 40, now);
        fs::create_dir(dir.join("old-folder.jsonl")).unwrap();

        let report = prune(&dir, 30, now).unwrap();
        assert_eq!(report, PruneReport { deleted: 1, kept: 1 });
        assert!(!dir.join("old.jsonl").exists());
        assert!(dir.join("new.jsonl").exists());
        assert!(dir.join("notes.txt").exists());
        assert!(dir.join("old-folder.jsonl").is_dir());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_links() {
        let dir = temp_dir("links");
        let outside = temp_dir("outside");
        let now = SystemTime::now();
        let target = outside.join("keep.jsonl");
        write_aged(&target, 40, now);
        std::os::unix::fs::symlink(&target, dir.join("link.jsonl")).unwrap();

        let report = prune(&dir, 1, now).unwrap();
        assert_eq!(report, PruneReport::default());
        assert!(target.exists());
        assert_eq!(summarize(&dir).unwrap(), TranscriptSummary::default());
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn a_missing_folder_is_empty() {
        let dir = temp_dir("missing").join("sessions");
        assert_eq!(summarize(&dir).unwrap(), TranscriptSummary::default());
        assert_eq!(prune(&dir, 30, SystemTime::now()).unwrap(), PruneReport::default());
    }

    #[test]
    fn summary_counts_files_and_bytes() {
        let dir = temp_dir("summary");
        fs::write(dir.join("a.jsonl"), b"12345").unwrap();
        fs::write(dir.join("b.jsonl"), b"123").unwrap();
        fs::write(dir.join("c.log"), b"ignored").unwrap();
        assert_eq!(summarize(&dir).unwrap(), TranscriptSummary { count: 2, bytes: 8 });
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_huge_limit_deletes_nothing() {
        let dir = temp_dir("huge");
        let now = SystemTime::now();
        write_aged(&dir.join("old.jsonl"), 400, now);
        let report = prune(&dir, u32::MAX, now).unwrap();
        assert_eq!(report.deleted, 0);
        assert!(dir.join("old.jsonl").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
