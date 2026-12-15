use parking_lot::Mutex;
use std::process::Child;

/// Holds the active sidecar child process for the streaming request.
pub struct ProcessSlot {
    active: Mutex<Option<Child>>,
}

impl ProcessSlot {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    pub fn install(&self, _request_id: &str, child: Child) {
        let mut active = self.active.lock();
        if let Some(mut old) = active.take() {
            let _ = old.kill();
        }
        *active = Some(child);
    }

    pub fn take(&self, _request_id: &str) -> Option<Child> {
        self.active.lock().take()
    }

    pub fn stop(&self) {
        let mut active = self.active.lock();
        if let Some(mut old) = active.take() {
            log::info!("stop_omp: killing active omp process");
            let _ = old.kill();
        }
    }
}
