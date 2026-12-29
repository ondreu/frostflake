//! Counts the file work in progress, so that a restart for an update waits
//! for a save, an import or a move to end instead of cutting it off.
//! Commands that run on the window's own thread are not counted: a restart
//! starts there too, so none of them can be half way.

use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

#[derive(Default)]
struct Work(AtomicUsize);

/// One piece of work; it ends when this is dropped, also after a panic.
struct Piece<'a>(&'a Work);

impl Work {
    const fn new() -> Self {
        Self(AtomicUsize::new(0))
    }

    fn begin(&self) -> Piece<'_> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Piece(self)
    }

    fn idle(&self) -> bool {
        self.0.load(Ordering::SeqCst) == 0
    }

    /// Waits until nothing ran for `quiet`: a save is several steps with a
    /// short gap between them. False when `patience` ends first.
    fn wait(&self, quiet: Duration, patience: Duration) -> bool {
        let end = Instant::now() + patience;
        let mut since = None;
        loop {
            let now = Instant::now();
            if self.idle() {
                if now.duration_since(*since.get_or_insert(now)) >= quiet {
                    return true;
                }
            } else {
                since = None;
                if now >= end {
                    return false;
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Piece<'_> {
    fn drop(&mut self) {
        self.0.0.fetch_sub(1, Ordering::SeqCst);
    }
}

static WORK: Work = Work::new();
/// Devices being let in. They wait for people, so nobody waits for them: a
/// restart is refused meanwhile.
static PAIRING: Work = Work::new();

/// Ends the pairing it was given for when it is dropped.
pub struct Pairing(#[allow(dead_code)] Piece<'static>);

pub fn begin_pairing() -> Pairing {
    Pairing(PAIRING.begin())
}

/// This device is joining another one's notes.
pub fn pairing() -> bool {
    !PAIRING.idle()
}

/// Tauri's `spawn_blocking` for work a restart must wait for. What only waits
/// itself (a file dialog, news from other devices) uses Tauri's own.
pub fn spawn_blocking<F, T>(work: F) -> tauri::async_runtime::JoinHandle<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    // Counted from now on, not from when a thread is free for it.
    let piece = WORK.begin();
    tauri::async_runtime::spawn_blocking(move || {
        let _piece = piece;
        work()
    })
}

/// Nothing is being written at this moment.
pub fn idle() -> bool {
    WORK.idle()
}

/// See [`Work::wait`].
pub fn wait(quiet: Duration, patience: Duration) -> bool {
    WORK.wait(quiet, patience)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const QUIET: Duration = Duration::from_millis(80);

    #[test]
    fn waits_for_work_and_for_the_gap_between_two_steps() {
        let work = Arc::new(Work::new());
        let steps = Arc::clone(&work);
        let first = work.begin();
        let start = Instant::now();
        let saving = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            steps.0.fetch_sub(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(40));
            let _second = steps.begin();
            std::thread::sleep(Duration::from_millis(100));
        });
        std::mem::forget(first);
        assert!(work.wait(QUIET, Duration::from_secs(5)));
        assert!(start.elapsed() >= Duration::from_millis(300));
        saving.join().unwrap();
    }

    #[test]
    fn gives_up_while_work_goes_on() {
        let work = Work::new();
        let _import = work.begin();
        assert!(!work.wait(QUIET, Duration::from_millis(100)));
    }

    #[test]
    fn work_that_panics_is_over() {
        let work = Work::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _piece = work.begin();
            panic!("synthetic");
        }));
        assert!(work.idle());
    }
}
