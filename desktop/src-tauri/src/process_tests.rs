use crate::process::ProcessSlot;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn spawn_sleep(seconds: u64) -> Child {
    Command::new("sleep")
        .arg(seconds.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep")
}

fn process_status(pid: u32) -> Option<String> {
    let out = Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "stat="])
        .output()
        .expect("run ps");
    if !out.status.success() {
        return None;
    }
    let stat = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if stat.is_empty() {
        None
    } else {
        Some(stat)
    }
}

fn assert_reaped(pid: u32) {
    // Reaping happens on a background thread now (SIGTERM, grace, SIGKILL),
    // so a short-lived zombie is expected; one that outlives the deadline is not.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match process_status(pid) {
            None => return,
            Some(stat) => {
                if Instant::now() >= deadline {
                    panic!("child {pid} not reaped after stop (ps stat {stat:?})");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

#[test]
fn take_reclaims_only_matching_request_child() {
    let slot = ProcessSlot::new();
    let child_a = spawn_sleep(5);
    let pid_a = child_a.id();
    slot.install("req-a", child_a);

    let child_b = spawn_sleep(5);
    let pid_b = child_b.id();
    slot.install("req-b", child_b);

    let wrong = slot.take("req-a");
    assert!(
        wrong.is_none(),
        "old request reclaimed the new request's child"
    );

    let mut taken = slot
        .take("req-b")
        .expect("new child available for its request");
    assert_eq!(taken.id(), pid_b);
    let _ = taken.kill();
    let _ = taken.wait();
    assert_reaped(pid_a);
}

#[test]
fn stop_kills_and_reaps_active_child() {
    let slot = ProcessSlot::new();
    let child = spawn_sleep(5);
    let pid = child.id();
    slot.install("req", child);
    slot.stop();
    assert_reaped(pid);
}

#[test]
fn stop_kills_a_child_that_ignores_sigterm() {
    let slot = ProcessSlot::new();
    let child = Command::new("/bin/bash")
        .args(["-c", "trap '' TERM; sleep 30"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn bash");
    let pid = child.id();
    // Give bash a moment to install the trap.
    std::thread::sleep(Duration::from_millis(200));
    slot.install("req", child);
    slot.stop();
    assert_reaped(pid);
}
