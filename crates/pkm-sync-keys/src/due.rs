//! The schedule for rotations a device starts because the server reports
//! `rotation_due`: a spacing between starts and a daily cap. The caller
//! supplies the clock in milliseconds; this type never reads it.

use std::collections::VecDeque;

/// The shortest time between two rotations a device starts for
/// `rotation_due`: several session ends in that window share one rotation.
pub const DEFAULT_SPACING_MS: u64 = 5 * 60 * 1000;

/// At most this many `rotation_due` rotations per day, a guard against a
/// stream of short sessions; a due rotation over the cap waits.
pub const PER_DAY: usize = 5;

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// Recent rotation starts, kept for one day.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueRotations {
    spacing_ms: u64,
    per_day: usize,
    started: VecDeque<u64>,
}

impl DueRotations {
    pub fn new(spacing_ms: u64, per_day: usize) -> Self {
        Self {
            spacing_ms,
            per_day,
            started: VecDeque::new(),
        }
    }

    /// Records a start at `now_ms` and returns true, unless the last start
    /// is within the spacing or the day's starts reached the cap; then it
    /// records nothing and returns false. Starts older than 24 hours do not
    /// count.
    pub fn try_start(&mut self, now_ms: u64) -> bool {
        while self
            .started
            .front()
            .is_some_and(|at| now_ms.saturating_sub(*at) >= DAY_MS)
        {
            self.started.pop_front();
        }
        let spaced = self
            .started
            .back()
            .is_none_or(|at| now_ms.saturating_sub(*at) >= self.spacing_ms);
        if !spaced || self.started.len() >= self.per_day {
            return false;
        }
        self.started.push_back(now_ms);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: u64 = 60 * 1000;

    #[test]
    fn a_second_start_within_the_spacing_waits() {
        let mut due = DueRotations::new(5 * MINUTE, PER_DAY);
        assert!(due.try_start(1_000_000));
        assert!(!due.try_start(1_000_000 + 4 * MINUTE));
        // Refused starts are not recorded: the spacing counts from the
        // last start that happened.
        assert!(due.try_start(1_000_000 + 5 * MINUTE));
    }

    #[test]
    fn the_default_spacing_is_five_minutes() {
        assert_eq!(DEFAULT_SPACING_MS, 5 * MINUTE);
        let mut due = DueRotations::new(DEFAULT_SPACING_MS, PER_DAY);
        assert!(due.try_start(0));
        assert!(!due.try_start(DEFAULT_SPACING_MS - 1));
        assert!(due.try_start(DEFAULT_SPACING_MS));
    }

    #[test]
    fn the_daily_cap_holds_back_the_sixth_start() {
        let mut due = DueRotations::new(MINUTE, PER_DAY);
        let mut now = 0;
        for _ in 0..PER_DAY {
            assert!(due.try_start(now));
            now += 10 * MINUTE;
        }
        // Spaced enough, but the day has its five starts.
        assert!(!due.try_start(now));
        assert!(!due.try_start(now + MINUTE));
    }

    #[test]
    fn a_start_expires_after_24_hours_and_frees_the_cap() {
        let mut due = DueRotations::new(MINUTE, 1);
        assert!(due.try_start(0));
        assert!(!due.try_start(DAY_MS - 1));
        assert!(due.try_start(DAY_MS));
    }

    #[test]
    fn a_clock_that_stands_still_counts_as_within_the_spacing() {
        let mut due = DueRotations::new(MINUTE, PER_DAY);
        assert!(due.try_start(500));
        assert!(!due.try_start(500));
        // A clock that went backwards does not underflow.
        assert!(!due.try_start(0));
    }
}
