//! Byte-based frontmatter block and top-level entry splitting.
//!
//! One definition of where frontmatter starts and ends and where its
//! top-level entries are, shared by the three-way merge (`pkm-core`) and the
//! metadata layer (`pkm-retrieval`). Nothing here parses YAML or changes
//! bytes: every result is a byte range into the source, and the ranges cover
//! what they describe exactly. What a key or a value *means* stays with the
//! caller; the merge treats entries as opaque text.
//!
//! This is separate from the syntax tree's own frontmatter projection
//! (`FrontmatterEntry` nodes with key, value, and comment ranges), which
//! stays in the tree.

use std::ops::Range;

/// A frontmatter block: the opening `---` line, the body, and the closing
/// `---` or `...` line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    /// First byte of the opening line (after a UTF-8 BOM, which is not part
    /// of the block).
    pub start: usize,
    /// The lines between the fences, line terminators included.
    pub body: Range<usize>,
    /// The closing line, with its terminator when it has one.
    pub close: Range<usize>,
}

impl Block {
    /// One byte past the closing line.
    pub fn end(&self) -> usize {
        self.close.end
    }
}

/// What starts a top-level entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    /// A line that starts in column 0 and is not a comment or a continuation.
    Key,
    /// A `#` comment line in column 0.
    Comment,
    /// Continuation lines (indented, `-`, or blank) before any other entry.
    Leading,
}

/// A top-level entry: its first line plus every line up to the next entry.
/// Continuation lines (starting with a space, a tab, `-`, or a line ending),
/// including blank lines at the end, belong to the entry before them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub kind: EntryKind,
    /// The whole entry, line terminators included.
    pub range: Range<usize>,
    /// The first line without its terminator.
    pub head: Range<usize>,
    /// For a [`EntryKind::Key`] entry, the text before the first `:` of its
    /// first line, as written (not trimmed or unquoted); `None` when the line
    /// has no colon.
    pub key: Option<Range<usize>>,
}

/// Finds the frontmatter block at the start of `source`, after an optional
/// BOM. The opening line is `---`, the closing line `---` or `...`, with
/// blanks after them allowed; a line ending is `\n` or `\r\n`. A block that is
/// never closed is not frontmatter.
pub fn block(source: &str) -> Option<Block> {
    let start = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let mut lines = line_ranges(source, start..source.len());
    let open = lines.next()?;
    fn mark<'a>(source: &'a str, line: &Range<usize>) -> &'a str {
        content(source, line).trim_end_matches([' ', '\t'])
    }
    if mark(source, &open) != "---" {
        return None;
    }
    let body_start = open.end;
    let close = lines.find(|line| matches!(mark(source, line), "---" | "..."))?;
    Some(Block {
        start,
        body: body_start..close.start,
        close,
    })
}

/// Splits a block body (see [`Block::body`]) into top-level entries. The
/// ranges are contiguous, in order, and together cover `body` exactly.
pub fn entries(source: &str, body: Range<usize>) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    for line in line_ranges(source, body) {
        let text = &source[line.clone()];
        let head = line.start..line.start + content(source, &line).len();
        let kind = if text.starts_with('#') {
            Some(EntryKind::Comment)
        } else if text.starts_with([' ', '\t', '-', '\r', '\n']) {
            None
        } else {
            Some(EntryKind::Key)
        };
        match (kind, entries.last_mut()) {
            (None, Some(last)) => last.range.end = line.end,
            (kind, _) => {
                let kind = kind.unwrap_or(EntryKind::Leading);
                let key = (kind == EntryKind::Key)
                    .then(|| source[head.clone()].find(':'))
                    .flatten()
                    .map(|colon| head.start..head.start + colon);
                entries.push(Entry {
                    kind,
                    range: line.clone(),
                    head,
                    key,
                });
            }
        }
    }
    entries
}

/// The lines of `range`, each with its terminator (`\n` or `\r\n`), so the
/// pieces join back to the exact input. A missing final newline is allowed.
pub fn line_ranges(source: &str, range: Range<usize>) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut start = range.start;
    std::iter::from_fn(move || {
        if start >= range.end {
            return None;
        }
        let end = source[start..range.end]
            .find('\n')
            .map_or(range.end, |newline| start + newline + 1);
        let line = start..end;
        start = end;
        Some(line)
    })
}

/// A line without its terminator: one `\n`, and one `\r` before it.
pub fn content<'a>(source: &'a str, line: &Range<usize>) -> &'a str {
    let text = &source[line.clone()];
    let text = text.strip_suffix('\n').unwrap_or(text);
    text.strip_suffix('\r').unwrap_or(text)
}

/// The moment an ISO date or date-time names, in nanoseconds since 1970 UTC,
/// so times written with different offsets compare. A text without an offset
/// is read as UTC, and a date alone as its midnight. Anything else is `None`:
/// an offset that is not `Z` or `+HH:MM` up to 23:59, or a fraction finer
/// than the result can hold.
pub fn instant(text: &str) -> Option<i128> {
    fn number(text: &str) -> Option<i64> {
        (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse().ok())?
    }
    let two = |text: &str| (text.len() == 2).then(|| number(text))?;
    let clock = |hours: &str, minutes: &str| {
        let (hours, minutes) = (two(hours)?, two(minutes)?);
        (hours < 24 && minutes < 60).then_some(hours * 3_600 + minutes * 60)
    };
    let (date, rest) = match text.split_once(['T', 't', ' ']) {
        Some((date, rest)) => (date, Some(rest)),
        None => (text, None),
    };
    let mut parts = date.split('-');
    let (year, month, day) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || (year.len(), month.len(), day.len()) != (4, 2, 2) {
        return None;
    }
    let (year, month, day) = (number(year)?, number(month)?, number(day)?);
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let longest = match month {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if !(1..=longest).contains(&day) {
        return None;
    }
    // Days since 1970, counting years from March so a leap day comes last.
    let (y, m) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days =
        365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + (153 * m + 2) / 5 + day
            - 1
            - 719_468;
    let mut seconds = days * 86_400;
    let mut nanos = 0;
    if let Some(rest) = rest {
        let zone = rest.find(['Z', 'z', '+', '-']).unwrap_or(rest.len());
        let (time, zone) = rest.split_at(zone);
        let (hour, rest) = time.split_once(':')?;
        let (minute, second) = match rest.split_once(':') {
            Some((minute, second)) => (minute, Some(second)),
            None => (rest, None),
        };
        seconds += clock(hour, minute)?;
        if let Some(second) = second {
            let (whole, fraction) = match second.split_once('.') {
                Some((whole, fraction)) => (whole, Some(fraction)),
                None => (second, None),
            };
            seconds += two(whole).filter(|second| *second < 60)?;
            if let Some(fraction) = fraction {
                if fraction.len() > 9 {
                    return None;
                }
                number(fraction)?;
                nanos = number(&format!("{fraction:0<9}"))?;
            }
        }
        if let Some(offset) = zone.strip_prefix(['+', '-']) {
            let (hours, minutes) = offset.split_once(':')?;
            let offset = clock(hours, minutes)?;
            seconds += if zone.starts_with('-') {
                offset
            } else {
                -offset
            };
        } else if zone.len() > 1 {
            return None;
        }
    }
    Some(i128::from(seconds) * 1_000_000_000 + i128::from(nanos))
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// Each entry's kind, text, and key text.
    type Split<'a> = Vec<(EntryKind, &'a str, Option<&'a str>)>;

    fn split(source: &str) -> (Block, Split<'_>) {
        let block = block(source).expect("a block");
        let entries = entries(source, block.body.clone())
            .into_iter()
            .map(|entry| {
                (
                    entry.kind,
                    &source[entry.range],
                    entry.key.map(|key| &source[key]),
                )
            })
            .collect();
        (block, entries)
    }

    #[test]
    fn splits_plain_entries_with_a_comment() {
        let source = "---\ntitle: A\n# note\ntags: [x]\n---\nBody\n";
        let (block, entries) = split(source);
        assert_eq!((block.start, block.end()), (0, 34));
        assert_eq!(&source[block.close.clone()], "---\n");
        assert_eq!(
            entries,
            [
                (EntryKind::Key, "title: A\n", Some("title")),
                (EntryKind::Comment, "# note\n", None),
                (EntryKind::Key, "tags: [x]\n", Some("tags")),
            ]
        );
    }

    #[test]
    fn a_bom_is_outside_the_block() {
        let source = "\u{feff}---\r\na: 1\r\n---\r\nBody";
        let (block, entries) = split(source);
        assert_eq!(block.start, 3);
        assert_eq!(&source[block.body.clone()], "a: 1\r\n");
        assert_eq!(&source[block.close.clone()], "---\r\n");
        assert_eq!(entries, [(EntryKind::Key, "a: 1\r\n", Some("a"))]);
        // The first line's content drops the CR as well.
        let all = super::entries(source, block.body);
        assert_eq!(&source[all[0].head.clone()], "a: 1");
    }

    #[test]
    fn crlf_blocks_close_on_dots_too() {
        let source = "---\r\na: 1\r\n...\r\nBody";
        let (block, _) = split(source);
        assert_eq!(&source[block.close.clone()], "...\r\n");
        assert_eq!(&source[block.end()..], "Body");
    }

    #[test]
    fn empty_frontmatter_has_no_entries() {
        let source = "---\n---\nBody";
        let (block, entries) = split(source);
        assert!(block.body.is_empty());
        assert_eq!(block.body.start, 4);
        assert!(entries.is_empty());
    }

    #[test]
    fn a_closing_line_without_a_newline_closes_the_block() {
        let source = "---\na: 1\n---";
        let (block, _) = split(source);
        assert_eq!(&source[block.close.clone()], "---");
        assert_eq!(block.end(), source.len());
    }

    #[test]
    fn unterminated_or_misplaced_fences_are_not_frontmatter() {
        for source in [
            "---\na: 1\n",
            "---\na: 1",
            "---",
            "",
            "\n---\na: 1\n---\n",
            " ---\na: 1\n---\n",
            "---x\na: 1\n---\n",
            "# Title\n---\na: 1\n---\n",
        ] {
            assert_eq!(block(source), None, "{source:?}");
        }
        // Blanks after a fence change nothing.
        assert!(block("--- \na: 1\n---\n").is_some());
        assert!(block("---\na: 1\n--- \t\r\nText\n").is_some());
        assert_eq!(block("---\na: 1\n --- \n"), None);
    }

    #[test]
    fn block_scalars_belong_to_their_key() {
        let source = "---\nsummary: |\n  one\n\n  two\nfolded: >-\n  text\nlast: 1\n---\n";
        let (_, entries) = split(source);
        assert_eq!(
            entries,
            [
                (
                    EntryKind::Key,
                    "summary: |\n  one\n\n  two\n",
                    Some("summary")
                ),
                (EntryKind::Key, "folded: >-\n  text\n", Some("folded")),
                (EntryKind::Key, "last: 1\n", Some("last")),
            ]
        );
    }

    #[test]
    fn nested_maps_and_lists_belong_to_their_key() {
        let source =
            "---\nouter:\n  inner: 1\n  list:\n    - a\n    - b\nitems:\n- x\n- y\nafter: 2\n---\n";
        let (_, entries) = split(source);
        assert_eq!(
            entries,
            [
                (
                    EntryKind::Key,
                    "outer:\n  inner: 1\n  list:\n    - a\n    - b\n",
                    Some("outer")
                ),
                (EntryKind::Key, "items:\n- x\n- y\n", Some("items")),
                (EntryKind::Key, "after: 2\n", Some("after")),
            ]
        );
    }

    #[test]
    fn comments_blank_lines_and_leading_continuations_are_covered() {
        let source = "---\n  stray\n# top\na: 1\n\n# mid\n  under comment\nb: 2\n\n---\n";
        let (_, entries) = split(source);
        assert_eq!(
            entries,
            [
                (EntryKind::Leading, "  stray\n", None),
                (EntryKind::Comment, "# top\n", None),
                (EntryKind::Key, "a: 1\n\n", Some("a")),
                (EntryKind::Comment, "# mid\n  under comment\n", None),
                (EntryKind::Key, "b: 2\n\n", Some("b")),
            ]
        );
    }

    #[test]
    fn duplicate_keys_are_separate_entries() {
        let source = "---\na: 1\nb: 2\na: 3\n---\n";
        let (_, entries) = split(source);
        assert_eq!(
            entries.iter().map(|entry| entry.2).collect::<Vec<_>>(),
            [Some("a"), Some("b"), Some("a")]
        );
    }

    #[test]
    fn keys_are_raw_text_before_the_first_colon() {
        let source = "---\n\"a:b\": 1\nplain\nurl:x\n---\n";
        let (_, entries) = split(source);
        assert_eq!(entries[0].2, Some("\"a"));
        assert_eq!(entries[1].2, None);
        assert_eq!(entries[2].2, Some("url"));
    }

    #[test]
    fn a_value_containing_fence_text_inside_a_line_does_not_close() {
        let source = "---\nnote: a --- b\nrule: '---'\n---\nBody";
        let (block, entries) = split(source);
        assert_eq!(entries.len(), 2);
        assert_eq!(&source[block.end()..], "Body");
    }

    #[test]
    fn only_valid_times_are_moments() {
        let at = |text| instant(text).unwrap_or_else(|| panic!("{text}"));
        let noon = at("2026-12-22T12:00:00Z");
        for same in [
            "2026-12-22T12:00",
            "2026-12-22 12:00:00",
            "2026-12-22T12:00:00.000000000z",
            "2026-12-22T13:00:00+01:00",
            "2026-12-22T06:30-05:30",
        ] {
            assert_eq!(at(same), noon, "{same}");
        }
        assert_eq!(at("2026-12-22T12:00:00.5Z"), noon + 500_000_000);
        assert_eq!(at("2026-12-22T12:00:00.000000001Z"), noon + 1);
        assert_eq!(at("2024-02-29"), at("2024-02-29T00:00:00Z"));
        for wrong in [
            "2026-12-22T12:00:00+99:99",
            "2026-12-22T12:00:00+24:00",
            "2026-12-22T12:00:00+01:60",
            "2026-12-22T12:00:00+1:00",
            "2026-12-22T12:00:00+001:00",
            "2026-12-22T12:00:00+0100",
            "2026-12-22T12:00:00+01",
            "2026-12-22T12:00:00Zulu",
            "2026-12-22T12:00:00.0000000001Z",
            "2026-12-22T12:00:00.Z",
            "2026-12-22T12:00:00.5é",
            "2026-12-22T12:00.5Z",
            "2026-12-22T12:0:00Z",
            "2026-12-22T1:00:00Z",
            "2026-12-22T012:00:00Z",
            "2026-12-22T12:00:60Z",
            "2026-12-22T12:00:00:00Z",
            "2026-12-22T24:00:00Z",
            "2026-12-22T12",
            "2026-12-22T",
            "2026-02-29",
            "2026-13-01",
            "",
        ] {
            assert_eq!(instant(wrong), None, "{wrong}");
        }
    }

    fn line() -> impl Strategy<Value = String> {
        prop_oneof![
            "[a-z]{1,4}: [a-z0-9 ]{0,6}",
            "# [a-z ]{0,6}",
            "[ \t]{1,3}[a-z-]{0,5}",
            "- [a-z]{1,3}",
            "[a-z]{1,5}",
            Just(String::new()),
            Just("key:".to_owned()),
            "[a-z]{1,3}: [|>]-?",
        ]
    }

    proptest! {
        #[test]
        fn entry_ranges_are_contiguous_in_order_and_cover_the_block(
            bom in any::<bool>(),
            crlf in any::<bool>(),
            close in prop_oneof![Just("---"), Just("...")],
            terminated in any::<bool>(),
            lines in proptest::collection::vec(line(), 0..12),
            tail in "[a-z \n]{0,10}",
        ) {
            let eol = if crlf { "\r\n" } else { "\n" };
            let mut source = String::new();
            if bom {
                source.push('\u{feff}');
            }
            source.push_str("---");
            source.push_str(eol);
            for line in &lines {
                source.push_str(line);
                source.push_str(eol);
            }
            source.push_str(close);
            let tail = if terminated { format!("{eol}{tail}") } else { String::new() };
            source.push_str(&tail);

            let block = block(&source).expect("a closed block");
            prop_assert_eq!(block.start, if bom { 3 } else { 0 });
            prop_assert_eq!(block.body.end, block.close.start);
            let entries = entries(&source, block.body.clone());
            let mut cursor = block.body.start;
            for entry in &entries {
                prop_assert_eq!(entry.range.start, cursor);
                prop_assert!(entry.range.start < entry.range.end);
                prop_assert!(entry.range.contains(&entry.head.start));
                prop_assert!(entry.head.end <= entry.range.end);
                prop_assert!(source.is_char_boundary(entry.range.end));
                cursor = entry.range.end;
            }
            prop_assert_eq!(cursor, block.body.end);
            let joined: String = entries.iter().map(|entry| &source[entry.range.clone()]).collect();
            prop_assert_eq!(&joined, &source[block.body.clone()]);
            prop_assert!(block.end() <= source.len());
            prop_assert_eq!(&source[block.end()..], tail.strip_prefix(eol).unwrap_or(""));
        }
    }
}
