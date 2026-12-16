use parking_lot::Mutex;
use std::process::Child;

struct ActiveProcess {
    request_id: String,
    child: Child,
}

/// Holds the active sidecar child process for the streaming request.
pub struct ProcessSlot {
    active: Mutex<Option<ActiveProcess>>,
}

/// How long the sidecar gets to kill its sandboxed commands after SIGTERM.
const TERM_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// Ask the sidecar to stop (SIGTERM), so it can kill the sandboxed commands
/// it started in their own process groups, then SIGKILL it if it is still
/// there after a short grace period. Always reaps the child.
pub(crate) fn terminate_and_reap(mut child: Child) {
    if let Ok(pid) = libc::pid_t::try_from(child.id()) {
        // SAFETY: kill(2) with a pid we own; failure (already exited) is fine.
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
        let deadline = std::time::Instant::now() + TERM_GRACE;
        while std::time::Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(25)),
                Err(_) => break,
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Stopping can take up to TERM_GRACE, so do it off the caller's thread.
fn kill_and_reap(child: Child) {
    std::thread::spawn(move || terminate_and_reap(child));
}

impl ProcessSlot {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    /// Replace the active child. Any previously active child is killed and
    /// reaped outside the lock so its streaming thread cannot mistake the new
    /// request's child for its own.
    pub fn install(&self, request_id: &str, child: Child) {
        let old = {
            let mut active = self.active.lock();
            active.replace(ActiveProcess {
                request_id: request_id.to_string(),
                child,
            })
        };
        if let Some(old) = old {
            kill_and_reap(old.child);
        }
    }

    /// Reclaim the active child only when it belongs to `request_id`.
    pub fn take(&self, request_id: &str) -> Option<Child> {
        let mut active = self.active.lock();
        let matches = active
            .as_ref()
            .map(|process| process.request_id == request_id)
            .unwrap_or(false);
        if matches {
            active.take().map(|process| process.child)
        } else {
            None
        }
    }

    pub fn stop(&self) {
        let old = self.active.lock().take();
        if let Some(old) = old {
            log::info!("stop_agent: killing the active agent process");
            kill_and_reap(old.child);
        }
    }
}
