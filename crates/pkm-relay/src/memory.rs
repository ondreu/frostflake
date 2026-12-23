//! How much memory the program holds now.

use std::{
    alloc::{GlobalAlloc, Layout, System},
    sync::atomic::{AtomicUsize, Ordering},
};

static HELD: AtomicUsize = AtomicUsize::new(0);

/// The system's allocator, counting what is held. A program that runs an open
/// relay declares it as its `#[global_allocator]`.
pub struct Counted;

impl Counted {
    /// The bytes held now; 0 in a program with another allocator.
    pub fn held() -> usize {
        held()
    }
}

pub(crate) fn held() -> usize {
    HELD.load(Ordering::Relaxed)
}

// SAFETY: every call goes to `System` unchanged; only a number is kept beside.
unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller keeps `GlobalAlloc`'s contract, which is `System`'s.
        let place = unsafe { System.alloc(layout) };
        if !place.is_null() {
            HELD.fetch_add(layout.size(), Ordering::Relaxed);
        }
        place
    }

    unsafe fn dealloc(&self, place: *mut u8, layout: Layout) {
        // SAFETY: as above; `place` came from `System`.
        unsafe { System.dealloc(place, layout) };
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
    }
}
