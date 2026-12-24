//! Gives freed memory back to the system. glibc keeps a pool for every
//! thread and lets go of little of it, so opening a notebook left about
//! 100 MB held that nothing used any more, and the web view as much again.

use std::time::Duration;

/// What the C library reads when a program starts: two pools instead of
/// eight for each processor core, and large buffers returned when freed.
const START: [(&str, &str); 3] = [
    ("MALLOC_ARENA_MAX", "2"),
    ("MALLOC_MMAP_THRESHOLD_", "131072"),
    ("MALLOC_TRIM_THRESHOLD_", "131072"),
];

/// Pools of this program itself. Reading a large notebook on eight threads
/// with two pools took twice as long, because the threads waited for each
/// other; what the pools keep is given back below.
const POOLS: libc::c_int = 8;

/// Free memory below this is left for the next work.
const SPARE: usize = 16 * 1024 * 1024;

/// Call it first in the program: no other thread may run yet. The web view's
/// processes start later and get theirs from the environment.
pub fn keep_small() {
    for (name, value) in START {
        if std::env::var_os(name).is_none() {
            // SAFETY: the program has one thread here.
            unsafe { std::env::set_var(name, value) };
        }
    }
    // SAFETY: plain calls into the C library, with values it documents.
    unsafe {
        libc::mallopt(libc::M_ARENA_MAX, POOLS);
        libc::mallopt(libc::M_MMAP_THRESHOLD, 131_072);
        libc::mallopt(libc::M_TRIM_THRESHOLD, 131_072);
    }
    std::thread::spawn(|| {
        loop {
            std::thread::sleep(Duration::from_secs(10));
            give_back(SPARE);
        }
    });
}

/// Returns the freed memory when more than `spare` bytes of it are held.
fn give_back(spare: usize) -> bool {
    // SAFETY: both are thread-safe and touch only memory that is free.
    unsafe { libc::mallinfo2().fordblks > spare && libc::malloc_trim(0) == 1 }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resident() -> usize {
        let pages = std::fs::read_to_string("/proc/self/statm").unwrap();
        pages.split(' ').nth(1).unwrap().parse::<usize>().unwrap() * 4096
    }

    #[test]
    fn freed_memory_goes_back_to_the_system() {
        // Many small pieces with one kept at the end, so that the C library
        // cannot return them on its own.
        let mut pieces: Vec<Vec<u8>> = (0..64 * 1024).map(|_| vec![1; 1024]).collect();
        let last = pieces.pop();
        drop(pieces);
        let before = resident();
        assert!(give_back(SPARE));
        assert!(
            before.saturating_sub(resident()) > 32 * 1024 * 1024,
            "{before} {}",
            resident()
        );
        drop(last);
    }
}
