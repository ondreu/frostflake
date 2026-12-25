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

/// The runs of `old` that `new` no longer has, found line by line and without
/// what both ends of a change share. Where several places of one line changed,
/// the run covers all of them, so it says rather too much than too little.
pub fn removed_runs<'a>(old: &'a [u8], new: &[u8]) -> Vec<&'a [u8]> {
    fn trimmed<'a>(old: &'a [u8], new: &[u8]) -> &'a [u8] {
        let most = old.len().min(new.len());
        let start = (0..most).take_while(|at| old[*at] == new[*at]).count();
        let end = (0..most - start)
            .take_while(|at| old[old.len() - 1 - at] == new[new.len() - 1 - at])
            .count();
        &old[start..old.len() - end]
    }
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
    // The lines of one slice follow each other in the text they came from.
    let at =
        |lines: &[&[u8]], index: usize| lines[..index].iter().map(|line| line.len()).sum::<usize>();
    let run = |from: usize, to: usize| &old[start + at(old_lines, from)..start + at(old_lines, to)];
    let mut runs = Vec::new();
    if old_lines.len().saturating_mul(new_lines.len()) > MOST_CELLS {
        runs.push(trimmed(run(0, old_lines.len()), &new_lines.concat()));
    } else {
        for op in capture_diff_slices(Algorithm::Myers, old_lines, new_lines) {
            let (from, to) = (op.old_range(), op.new_range());
            if !matches!(op, DiffOp::Equal { .. }) {
                runs.push(trimmed(run(from.start, from.end), &new_lines[to].concat()));
            }
        }
    }
    runs.retain(|run| !run.is_empty());
    runs
}

#[cfg(test)]
mod tests {
    use super::removed_runs;

    #[test]
    fn removed_runs_name_what_is_gone() {
        let runs = |old: &str, new: &str| -> Vec<String> {
            removed_runs(old.as_bytes(), new.as_bytes())
                .into_iter()
                .map(|run| String::from_utf8_lossy(run).into_owned())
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
}
