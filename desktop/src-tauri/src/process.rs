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

fn kill_and_reap(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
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
            log::info!("stop_omp: killing active omp process");
            kill_and_reap(old.child);
        }
    }
}
