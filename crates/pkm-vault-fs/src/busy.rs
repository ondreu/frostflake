//! Bounded retries for files another process holds for a moment.
//!
//! On Windows an antivirus scanner, the search indexer, a backup agent, or a
//! sync client can open a note without `FILE_SHARE_DELETE` (or lock a byte
//! range) just as a save replaces it; the replace then fails with a sharing
//! violation that clears within milliseconds. Saves retry such failures a
//! few times with growing pauses and then give up with the last error, so a
//! file held for good is reported instead of waited on. Unix has no such
//! failures, so nothing there retries.

use std::{io, thread, time::Duration};

/// Pauses between attempts, in milliseconds: ten attempts over about 1.6 s.
pub(crate) const DELAYS_MS: [u64; 9] = [5, 10, 20, 40, 80, 160, 320, 500, 500];

/// Runs `operation` until it succeeds, fails with an error `busy` does not
/// accept, or the pauses in `delays` run out; returns the last result.
pub(crate) fn retry<T>(
    delays: &[u64],
    busy: impl Fn(&io::Error) -> bool,
    mut operation: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    let mut pauses = delays.iter();
    loop {
        match operation() {
            Err(error) if busy(&error) => match pauses.next() {
                Some(&pause) => thread::sleep(Duration::from_millis(pause)),
                None => return Err(error),
            },
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    fn busy(error: &io::Error) -> bool {
        error.kind() == io::ErrorKind::ResourceBusy
    }

    #[test]
    fn retries_a_busy_file_until_it_is_free() {
        let attempts = Cell::new(0);
        let result = retry(&[0, 0, 0], busy, || {
            attempts.set(attempts.get() + 1);
            if attempts.get() < 3 {
                Err(io::Error::from(io::ErrorKind::ResourceBusy))
            } else {
                Ok(7)
            }
        });
        assert_eq!(result.unwrap(), 7);
        assert_eq!(attempts.get(), 3);
    }

    #[test]
    fn gives_up_after_the_last_pause_with_the_last_error() {
        let attempts = Cell::new(0);
        let error = retry(&[0, 0], busy, || -> io::Result<()> {
            attempts.set(attempts.get() + 1);
            Err(io::Error::new(io::ErrorKind::ResourceBusy, "held"))
        })
        .unwrap_err();
        assert_eq!(attempts.get(), 3);
        assert_eq!(error.to_string(), "held");
    }

    #[test]
    fn other_errors_are_not_retried() {
        let attempts = Cell::new(0);
        let error = retry(&[0, 0, 0], busy, || -> io::Result<()> {
            attempts.set(attempts.get() + 1);
            Err(io::Error::from(io::ErrorKind::AlreadyExists))
        })
        .unwrap_err();
        assert_eq!(attempts.get(), 1);
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn the_default_pauses_stay_under_two_seconds() {
        assert!(DELAYS_MS.iter().sum::<u64>() < 2_000);
    }
}
