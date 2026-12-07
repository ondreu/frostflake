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

/// [`compare_lines`] as JSON: `{"lines": [{"side", "text"}]}`, or
/// `{"too_long": true}`.
pub fn compare_json(note: &str, copy: &str) -> String {
    let Some(lines) = compare_lines(note, copy) else {
        return r#"{"too_long":true}"#.to_owned();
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
    format!(r#"{{"lines":[{}]}}"#, items.join(","))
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
}
