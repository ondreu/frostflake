//! The desktop panic log must survive a lost stderr: a panic in a worker
//! thread still leaves a bounded, private record on disk, and the worker
//! join error carries the step that failed.
use std::fs;
use std::thread;

use pkm_desktop_lib::panic_log;

#[test]
fn panic_hook_and_worker_failure_write_a_bounded_private_log() {
    let dir = tempfile::tempdir().expect("temp dir");
    panic_log::install(dir.path());

    let worker = thread::Builder::new()
        .name("create-seed".into())
        .spawn(|| panic!("synthetic worker panic in panic_log_hook.rs"))
        .expect("spawn synthetic worker");
    assert!(worker.join().is_err(), "the synthetic worker must panic");

    let log = dir.path().join("logs/panic.log");
    let text = fs::read_to_string(&log).expect("panic log exists");
    assert!(
        text.contains("synthetic worker panic in panic_log_hook.rs"),
        "{text}"
    );
    assert!(
        text.contains("create-seed"),
        "thread name is recorded: {text}"
    );
    assert!(
        text.contains("panic_log_hook.rs"),
        "panic location is recorded: {text}"
    );
    assert!(
        text.lines().all(|line| line.contains('Z')),
        "UTC timestamp per line: {text}"
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&log)
            .expect("log metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "the log is private");
    }

    panic_log::record_worker_failure(
        "create_seed",
        &std::io::Error::other("synthetic join error"),
    );
    let text = fs::read_to_string(&log).expect("panic log still exists");
    assert!(text.contains("create_seed"), "step is recorded: {text}");
    assert!(
        text.contains("synthetic join error"),
        "JoinError is recorded: {text}"
    );

    let log_dir = dir.path().join("logs");
    for _ in 0..12 {
        panic_log::append_entry(&log_dir, &"x".repeat(100_000));
    }
    let length = fs::metadata(&log).expect("log metadata").len();
    assert!(
        length <= panic_log::MAX_BYTES + 100_100,
        "log is size capped: {length}"
    );
    assert!(
        dir.path().join("logs/panic.log.1").exists(),
        "old log was rotated"
    );
}
