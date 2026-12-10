//! A line-by-line comparison of two versions of a file, for reviewing a
//! conflict copy beside its note. Line endings are not compared, so a copy
//! that differs only in CRLF shows as the same text.

use similar::{Algorithm, DiffOp, capture_diff_slices};

/// More lines than this on both sides together are not compared (the
/// comparison's time grows with length times differences).
pub const MAX_COMPARE_LINES: usize = 20_000;

/// Which version a line belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// In both.
    Same,
    /// Only in the first (the note).
    Note,
    /// Only in the second (the copy).
    Copy,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub side: Side,
    pub text: String,
}

/// The lines of `note` and `copy` in order, each marked as in both or in
/// one; `None` when they are too long to compare.
pub fn compare_lines(note: &str, copy: &str) -> Option<Vec<Line>> {
    let split = |text: &str| -> Vec<String> {
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        if text.is_empty() {
            return Vec::new();
        }
        text.strip_suffix('\n')
            .unwrap_or(text)
            .split('\n')
            .map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned())
            .collect()
    };
    let (ours, theirs) = (split(note), split(copy));
    if ours.len() + theirs.len() > MAX_COMPARE_LINES {
        return None;
    }
    let mut lines = Vec::with_capacity(ours.len().max(theirs.len()));
    let mut push = |side, text: &String| {
        lines.push(Line {
            side,
            text: text.clone(),
        })
    };
    for op in capture_diff_slices(Algorithm::Myers, &ours, &theirs) {
        match op {
            DiffOp::Equal { old_index, len, .. } => {
                ours[old_index..old_index + len]
                    .iter()
                    .for_each(|text| push(Side::Same, text));
            }
            DiffOp::Delete {
                old_index, old_len, ..
            } => ours[old_index..old_index + old_len]
                .iter()
                .for_each(|text| push(Side::Note, text)),
            DiffOp::Insert {
                new_index, new_len, ..
            } => theirs[new_index..new_index + new_len]
                .iter()
                .for_each(|text| push(Side::Copy, text)),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => {
                ours[old_index..old_index + old_len]
                    .iter()
                    .for_each(|text| push(Side::Note, text));
                theirs[new_index..new_index + new_len]
                    .iter()
                    .for_each(|text| push(Side::Copy, text));
            }
        }
    }
    Some(lines)
}

/// A file with fewer non-blank lines than this is too short to tell
/// whether it is the same note as another.
pub const KIN_MIN_LINES: usize = 3;
/// The share of non-blank lines two versions of one note have in common at
/// least; below it, they are taken for different notes.
pub const KIN_SHARED: f64 = 0.25;

/// Whether two files look like versions of one note, judged by the
/// non-blank lines they share (in any order, line endings and surrounding
/// spaces not counted).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kinship {
    /// Too short, or not text, to tell (identical bytes are always
    /// [`Kinship::Related`]).
    Unknown,
    /// This share of lines in common, at least [`KIN_SHARED`].
    Related(f64),
    /// Too little in common: probably different notes.
    Unrelated(f64),
}

/// How alike `a` and `b` are; see [`Kinship`].
pub fn kinship(a: &[u8], b: &[u8]) -> Kinship {
    if a == b {
        return Kinship::Related(1.0);
    }
    let (Ok(a), Ok(b)) = (std::str::from_utf8(a), std::str::from_utf8(b)) else {
        return Kinship::Unknown;
    };
    let lines = |text: &str| -> std::collections::HashMap<String, usize> {
        let mut counts = std::collections::HashMap::new();
        for line in text.trim_start_matches('\u{feff}').lines() {
            let line = line.trim();
            if !line.is_empty() {
                *counts.entry(line.to_owned()).or_insert(0) += 1;
            }
        }
        counts
    };
    let (ours, theirs) = (lines(a), lines(b));
    let (count_a, count_b): (usize, usize) = (ours.values().sum(), theirs.values().sum());
    if count_a.min(count_b) < KIN_MIN_LINES {
        return Kinship::Unknown;
    }
    let shared: usize = ours
        .iter()
        .map(|(line, count)| (*count).min(theirs.get(line).copied().unwrap_or(0)))
        .sum();
    let ratio = shared as f64 / count_a.max(count_b) as f64;
    if ratio >= KIN_SHARED {
        Kinship::Related(ratio)
    } else {
        Kinship::Unrelated(ratio)
    }
}

/// Files larger than this are not considered when looking for a note
/// that was renamed since its conflict copy was made.
pub const MOVED_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Whether the file at `path` could be the note of the conflict copy
/// `copy` under a new name, by its name: the same extension, and not
/// itself a conflict copy or resolved.
pub fn moved_candidate_path(copy: &str, path: &str) -> bool {
    let extension = |path: &str| {
        let name = path.rsplit('/').next().unwrap_or(path);
        name.rfind('.')
            .map(|dot| name[dot..].to_lowercase())
            .unwrap_or_default()
    };
    path != copy
        && extension(path) == extension(copy)
        && crate::paths::conflict_note(path).is_none()
        && !crate::paths::is_resolved(path)
}

/// [`moved_candidate_path`], and of a like size: `len` bytes against the
/// copy's `copy_len`.
pub fn moved_candidate(copy: &str, copy_len: u64, path: &str, len: u64) -> bool {
    moved_candidate_path(copy, path)
        && len <= MOVED_MAX_BYTES
        && len <= copy_len.saturating_mul(4).saturating_add(4096)
        && copy_len <= len.saturating_mul(4).saturating_add(4096)
}

/// Among `candidates`, the one file that looks most like `copy` (a note
/// renamed or moved since the copy was made), when exactly one is the
/// closest [`Kinship::Related`] match; `None` when there is none or a tie.
pub fn moved_note<'a>(
    copy: &[u8],
    candidates: impl IntoIterator<Item = (&'a str, &'a [u8])>,
) -> Option<&'a str> {
    let mut best: Option<(&str, f64)> = None;
    let mut tied = false;
    for (path, bytes) in candidates {
        if let Kinship::Related(ratio) = kinship(copy, bytes) {
            match best {
                Some((_, top)) if ratio < top => {}
                Some((_, top)) if ratio == top => tied = true,
                _ => {
                    best = Some((path, ratio));
                    tied = false;
                }
            }
        }
    }
    if tied {
        None
    } else {
        best.map(|(path, _)| path)
    }
}

/// [`compare_lines`] as JSON: `{"lines": [{"side", "text"}]}`, or
/// `{"too_long": true}`.
///
/// `"unrelated": true` is added when the two share too little to be one
/// note ([`Kinship::Unrelated`]).
pub fn compare_json(note: &str, copy: &str) -> String {
    let unrelated = matches!(
        kinship(note.as_bytes(), copy.as_bytes()),
        Kinship::Unrelated(_)
    );
    let Some(lines) = compare_lines(note, copy) else {
        return if unrelated {
            r#"{"too_long":true,"unrelated":true}"#.to_owned()
        } else {
            r#"{"too_long":true}"#.to_owned()
        };
    };
    let items: Vec<String> = lines
        .iter()
        .map(|line| {
            let side = match line.side {
                Side::Same => "same",
                Side::Note => "note",
                Side::Copy => "copy",
            };
            format!(
                r#"{{"side":"{side}","text":{}}}"#,
                crate::sheet::json_string(&line.text)
            )
        })
        .collect();
    let unrelated = if unrelated {
        r#","unrelated":true"#
    } else {
        ""
    };
    format!(r#"{{"lines":[{}]{unrelated}}}"#, items.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sides(lines: &[Line]) -> Vec<(Side, &str)> {
        lines
            .iter()
            .map(|line| (line.side, line.text.as_str()))
            .collect()
    }

    #[test]
    fn changed_lines_are_marked_by_version() {
        let note = "\u{feff}# Plan\r\n\r\nCheck the pump.\r\nOrder filters\r\n";
        let copy = "# Plan\n\nCheck the valve.\nOrder filters\nCall Ana\n";
        let lines = compare_lines(note, copy).unwrap();
        assert_eq!(
            sides(&lines),
            [
                (Side::Same, "# Plan"),
                (Side::Same, ""),
                (Side::Note, "Check the pump."),
                (Side::Copy, "Check the valve."),
                (Side::Same, "Order filters"),
                (Side::Copy, "Call Ana"),
            ]
        );
        assert!(compare_lines("", "").unwrap().is_empty());
        assert_eq!(sides(&compare_lines("a", "").unwrap()), [(Side::Note, "a")]);
        let long = "x\n".repeat(MAX_COMPARE_LINES);
        assert!(compare_lines(&long, "y").is_none());
        assert_eq!(compare_json(&long, "y"), r#"{"too_long":true}"#);
        assert!(compare_json("a", "b").contains(r#"{"side":"note","text":"a"}"#));
    }

    #[test]
    fn kinship_tells_versions_of_a_note_from_other_notes() {
        let note = "# Pump\n\nCheck the seal.\nOrder filters.\nCall Ana.\n";
        let edited = "# Pump\r\n\r\nCheck the seal and valve.\r\nOrder filters.\r\nCall Ana.\r\n";
        let other = "# Garden\n\nWater the beans.\nCut the hedge.\nBuy seeds.\n";
        assert!(
            matches!(kinship(note.as_bytes(), edited.as_bytes()), Kinship::Related(r) if r == 0.75)
        );
        assert!(
            matches!(kinship(note.as_bytes(), other.as_bytes()), Kinship::Unrelated(r) if r == 0.0)
        );
        // Too short or not text: no judgment, unless the bytes are equal.
        assert_eq!(kinship(b"a\nb\n", b"c\nd\n"), Kinship::Unknown);
        assert_eq!(kinship(&[0xff, 1], &[0xff, 2]), Kinship::Unknown);
        assert_eq!(kinship(&[0xff, 1], &[0xff, 1]), Kinship::Related(1.0));
        assert!(compare_json(note, other).ends_with(r#","unrelated":true}"#));
        assert!(!compare_json(note, edited).contains("unrelated"));

        let renamed = "# Pump\n\nCheck the seal.\nOrder filters.\nCall Ana today.\n";
        let candidates = [
            ("Garden.md", other.as_bytes()),
            ("Work/Pump service.md", renamed.as_bytes()),
            ("Short.md", b"# Pump".as_slice()),
        ];
        assert_eq!(
            moved_note(edited.as_bytes(), candidates),
            Some("Work/Pump service.md")
        );
        // Two equally close candidates: no guess.
        let tie = [("A.md", renamed.as_bytes()), ("B.md", renamed.as_bytes())];
        assert_eq!(moved_note(edited.as_bytes(), tie), None);
        assert_eq!(
            moved_note(edited.as_bytes(), [("Garden.md", other.as_bytes())]),
            None
        );
        let copy = "Pump (conflict 3f9edc47).md";
        assert!(moved_candidate(copy, 100, "Work/Pump service.MD", 120));
        assert!(!moved_candidate(copy, 100, copy, 100));
        assert!(!moved_candidate(copy, 100, "Pump.canvas", 100));
        assert!(!moved_candidate(
            copy,
            100,
            "Old (conflict 1a2b3c4d).md",
            100
        ));
        assert!(!moved_candidate(
            copy,
            100,
            "Conflicts/Resolved/Pump.md",
            100
        ));
        assert!(!moved_candidate(copy, 100, "Big.md", 10_000));
        assert!(!moved_candidate(copy, 100_000, "Small.md", 100));
    }
}
