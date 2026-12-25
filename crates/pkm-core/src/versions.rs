//! Note version history: the shared shape every source reports.
//!
//! A sync server and a mesh both keep a note's earlier versions. This
//! module only names what a version listing carries; each source fills it
//! in from its own store (sealed sync metadata, mesh log entries). The
//! `revision` is always the SHA-256 of the version's plaintext bytes, the
//! same revision `read_note` reports for the current file, so a listing
//! entry names its bytes exactly. History is newest first; order inside
//! one source is that source's own (server sequence, mesh topology), which
//! is deterministic on every device holding the same history.

use std::ops::Range;

use serde::{Deserialize, Serialize};
use similar::{Algorithm, DiffOp, capture_diff_slices};

/// One earlier (or current) version of a note, as listed by
/// `list_note_versions`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteVersion {
    /// SHA-256 hex of this version's bytes; pass it to `read_note_version`.
    pub revision: String,
    /// When the version was written, for display only: an ISO-like
    /// `YYYY-MM-DD HH.MM` clock reading, or empty when the source keeps
    /// no clock (mesh log entries carry none). Never used for ordering.
    pub time: String,
    /// The writing device's name when the source records one (sync
    /// metadata does; mesh entries name their author by device key, and
    /// hosts resolve the roster name or leave this empty).
    pub device: String,
    /// The version's byte length.
    pub size: u64,
}

/// More changed lines than this on both sides (as a product) are one change.
const MOST_CELLS: usize = 400_000;

/// The places of `old` that `new` no longer has, in order, found line by line
/// and without what both ends of a change share. Where several places of one
/// line changed, one range covers all of them, so it says rather too much than
/// too little.
fn removed(old: &[u8], new: &[u8]) -> Vec<Range<usize>> {
    let lines =
        |text| -> Vec<&[u8]> { <[u8]>::split_inclusive(text, |byte| *byte == b'\n').collect() };
    let (old_lines, new_lines) = (lines(old), lines(new));
    let same = old_lines
        .iter()
        .zip(&new_lines)
        .take_while(|(a, b)| a == b)
        .count();
    let tail = old_lines[same..]
        .iter()
        .rev()
        .zip(new_lines[same..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let start: usize = old_lines[..same].iter().map(|line| line.len()).sum();
    let (old_lines, new_lines) = (
        &old_lines[same..old_lines.len() - tail],
        &new_lines[same..new_lines.len() - tail],
    );
    let at = |index: usize| -> usize {
        start
            + old_lines[..index]
                .iter()
                .map(|line| line.len())
                .sum::<usize>()
    };
    let trimmed = |from: usize, to: usize, new: &[u8]| -> Range<usize> {
        let whole = at(from)..at(to);
        let old = &old[whole.clone()];
        let most = old.len().min(new.len());
        let start = (0..most).take_while(|at| old[*at] == new[*at]).count();
        let end = (0..most - start)
            .take_while(|at| old[old.len() - 1 - at] == new[new.len() - 1 - at])
            .count();
        whole.start + start..whole.end - end
    };
    let mut ranges = Vec::new();
    if old_lines.len().saturating_mul(new_lines.len()) > MOST_CELLS {
        ranges.push(trimmed(0, old_lines.len(), &new_lines.concat()));
    } else {
        for op in capture_diff_slices(Algorithm::Myers, old_lines, new_lines) {
            let (from, to) = (op.old_range(), op.new_range());
            if !matches!(op, DiffOp::Equal { .. }) {
                ranges.push(trimmed(from.start, from.end, &new_lines[to].concat()));
            }
        }
    }
    ranges.retain(|range| !range.is_empty());
    ranges
}

/// What the ends of a change share with the older text is chance below this
/// many bytes: a letter typed last is often the one the older text ends in.
const CHANCE: usize = 16;

/// How many bytes of `now` are in neither the text `kept` before it nor the
/// one `next` after it: written since `kept`, and gone again without a trace.
/// Rather too many than too few.
pub fn lost_between(kept: &[u8], now: &[u8], next: &[u8]) -> usize {
    let gone = removed(now, next);
    if gone.is_empty() {
        return 0;
    }
    let written = removed(now, kept).into_iter().map(|range| {
        let line = now[..range.start]
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |at| at + 1);
        let rest = if now[..range.end].ends_with(b"\n") {
            0
        } else {
            let rest = &now[range.end..];
            let end = rest.iter().position(|byte| *byte == b'\n');
            end.unwrap_or(rest.len())
        };
        let start = if range.start - line < CHANCE {
            line
        } else {
            range.start
        };
        start..if rest < CHANCE {
            range.end + rest
        } else {
            range.end
        }
    });
    let mut fresh = written.peekable();
    let mut lost = 0;
    for gone in gone {
        while let Some(written) = fresh.peek() {
            let both = gone.start.max(written.start)..gone.end.min(written.end);
            lost += both.len();
            if written.end > gone.end {
                break;
            }
            fresh.next();
        }
    }
    lost
}

#[cfg(test)]
mod tests {
    use super::{lost_between, removed};

    #[test]
    fn removed_names_what_is_gone() {
        let runs = |old: &str, new: &str| -> Vec<String> {
            removed(old.as_bytes(), new.as_bytes())
                .into_iter()
                .map(|run| old[run].to_owned())
                .collect()
        };
        let none: [&str; 0] = [];
        assert_eq!(runs("One.\nTwo.\n", "One.\nTwo.\n"), none);
        assert_eq!(runs("One.\nTwo.\n", "One more.\nNew.\nTwo.\n"), none);
        assert_eq!(runs("One.\nTwo.\nSix.\n", "One.\nSix.\n"), ["Two.\n"]);
        assert_eq!(
            runs("a one b\nx\nc two d\n", "a b\nx\nc d\n"),
            ["one ", "two "]
        );
        assert_eq!(runs("All of it", ""), ["All of it"]);
        assert_eq!(runs("", "All of it"), none);
    }

    #[test]
    fn lost_is_what_was_written_and_deleted_in_between() {
        let lost = |kept: &str, now: &str, next: &str| {
            lost_between(kept.as_bytes(), now.as_bytes(), next.as_bytes())
        };
        assert_eq!(lost("One.\n", "One. Two.\n", "One. Two. Six.\n"), 0);
        assert_eq!(lost("One.\n", "One. Two.\n", "One. Tw\n"), 2);
        // The older text still has what goes now.
        let long = "A sentence of the older text that is long enough. ";
        assert_eq!(lost(long, &format!("{long}More."), " More."), 0);
        // Its letters are elsewhere in the older text; it is gone all the same.
        assert_eq!(lost("no on o n\n", "no on o n\non\n", "no on o n\n"), 3);
        assert_eq!(lost("a\nb\nc\n", "a1\nb\nc22\nd\n", "a\nb\nc\nd\n"), 3);
        assert_eq!(lost("a\nb", "x\ny\nz", ""), 5);
        // The older text happens to end in the same letters.
        assert_eq!(
            lost("Go on. teh", "Go on. the cat. teh", "Go on. the cat. t"),
            2
        );
    }
}
