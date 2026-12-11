//! Editor transactions as byte patches (editor contract, slice 3).
//!
//! The editor speaks UTF-16 offsets in the visible text (CRLF is one
//! character) and names the unit it edits by the unit's `hash` from the
//! units payload. The core turns each step into a byte [`Patch`] in the raw
//! source and checks it: the unit still exists (`stale_unit`), the edit
//! stays inside it (`outside_unit`), the offsets are real character
//! boundaries (`invalid_offset`), and the unit or inline node is editable
//! as text (`read_only`). A transaction's patches are sorted and never
//! overlap (`overlap`), so they apply atomically in one write.
//!
//! The replacement text is adapted to where it lands, and to nothing else:
//! a line break takes the unit's line ending (CRLF in a CRLF unit), and in
//! a table cell a pipe is escaped and a line break becomes a space. No
//! Markdown is re-serialized; every byte outside the patches is kept.

use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::blocks::{Block, BlockKind, blocks, unit_hash};

/// One byte-range replacement in the raw source. Host JSON uses the
/// editor's names (`startByte`, `endByte`, `replacement`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// One editor step: replace `start_utf16..end_utf16` of the visible text,
/// inside the unit whose hash is `unit_hash`, with `text`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub unit_hash: String,
    pub start_utf16: usize,
    pub end_utf16: usize,
    pub text: String,
}

/// Why a step or transaction was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanError {
    /// No unit has this hash: the note changed elsewhere; reload.
    StaleUnit,
    /// The range is not inside the named unit.
    OutsideUnit,
    /// An offset splits a surrogate pair or a CRLF, is past the end, or the
    /// range is reversed.
    InvalidOffset,
    /// The unit (BOM, frontmatter) or an inline node it would cut into (an
    /// embed or an image) is not edited as text.
    ReadOnly,
    /// Two steps touch the same bytes (or insert at the same position).
    Overlap,
}

impl PlanError {
    /// The error code in JSON, the same on every host.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::StaleUnit => "stale_unit",
            Self::OutsideUnit => "outside_unit",
            Self::InvalidOffset => "invalid_offset",
            Self::ReadOnly => "read_only",
            Self::Overlap => "overlap",
        }
    }
}

impl std::fmt::Display for PlanError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl std::error::Error for PlanError {}

/// Why a patch list cannot be applied to a source.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PatchError {
    /// A patch is reversed, past the end, or not on UTF-8 boundaries.
    InvalidRange,
    /// The patches are not sorted, overlap, or insert twice at one position.
    Overlap,
}

/// Plans one step: the byte patch for `start_utf16..end_utf16` of the unit
/// whose hash is `unit_hash`.
pub fn plan_unit_edit(
    source: &str,
    unit_hash: &str,
    start_utf16: usize,
    end_utf16: usize,
    text: &str,
) -> Result<Patch, PlanError> {
    let units = blocks(source);
    plan_in(source, &units, unit_hash, start_utf16, end_utf16, text).map(|(patch, _)| patch)
}

/// Plans a transaction: one patch per step, against the same source,
/// sorted and non-overlapping. Steps that change nothing are dropped.
/// Insertions at the boundary two units share (the end of one is the start
/// of the next) are one patch, the earlier unit's text first; two steps in
/// one unit that insert at one position, or any overlap, are refused.
pub fn plan_transaction(source: &str, steps: &[Step]) -> Result<Vec<Patch>, PlanError> {
    let units = blocks(source);
    let mut planned = Vec::with_capacity(steps.len());
    for step in steps {
        let (patch, unit) = plan_in(
            source,
            &units,
            &step.unit_hash,
            step.start_utf16,
            step.end_utf16,
            &step.text,
        )?;
        if patch.start_byte == patch.end_byte && patch.replacement.is_empty() {
            continue;
        }
        planned.push((patch, unit));
    }
    planned.sort_by_key(|(patch, unit)| (patch.start_byte, patch.end_byte, *unit));
    let mut patches: Vec<Patch> = Vec::with_capacity(planned.len());
    let mut last_unit = usize::MAX;
    for (patch, unit) in planned {
        if let Some(previous) = patches.last_mut() {
            let both_insert = previous.start_byte == previous.end_byte
                && patch.start_byte == patch.end_byte
                && previous.start_byte == patch.start_byte;
            if both_insert && unit != last_unit {
                previous.replacement.push_str(&patch.replacement);
                last_unit = unit;
                continue;
            }
        }
        last_unit = unit;
        patches.push(patch);
    }
    check_order(&patches).map_err(|_| PlanError::Overlap)?;
    Ok(patches)
}

fn plan_in(
    source: &str,
    units: &[Block],
    hash: &str,
    start_utf16: usize,
    end_utf16: usize,
    text: &str,
) -> Result<(Patch, usize), PlanError> {
    // A unit may repeat (two identical paragraphs): the one that holds the
    // range is meant. Only units that hold it are hashed on the happy path.
    // The end is counted from the start (the start never splits a CRLF or
    // a character, so the counts add up): one pass over the note, not two.
    let offsets = pkm_syntax::offset::byte_at(source, start_utf16).and_then(|start| {
        let rest = end_utf16
            .checked_sub(start_utf16)
            .ok_or(pkm_syntax::offset::OffsetError::InvalidOffset)?;
        Ok(start..start + pkm_syntax::offset::byte_at(&source[start..], rest)?)
    });
    let range = match offsets {
        Ok(range) if range.start <= range.end => Some(range),
        _ => None,
    };
    let unit = range.as_ref().and_then(|range| {
        units.iter().find(|unit| {
            unit.start <= range.start && range.end <= unit.end && unit_hash(source, unit) == hash
        })
    });
    let (Some(range), Some(unit)) = (range.clone(), unit) else {
        if !units.iter().any(|unit| unit_hash(source, unit) == hash) {
            return Err(PlanError::StaleUnit);
        }
        return Err(if range.is_none() {
            PlanError::InvalidOffset
        } else {
            PlanError::OutsideUnit
        });
    };
    if matches!(unit.kind, BlockKind::Bom | BlockKind::Frontmatter) {
        return Err(PlanError::ReadOnly);
    }
    let unit_range = unit.start..unit.end;
    let mut replacement = with_line_ending(text, line_ending(source, &unit_range));
    let needs_tree = source[unit_range.clone()].contains("![") || unit.kind == BlockKind::Table;
    if needs_tree {
        let tree = pkm_syntax::parse(source);
        let data = pkm_syntax::unit::unit_data(source, &tree, unit.content_start..unit.content_end);
        if cuts_read_only(&data, &range) {
            return Err(PlanError::ReadOnly);
        }
        let in_cell = data
            .cells
            .iter()
            .flatten()
            .any(|cell| cell.start <= range.start && range.end <= cell.end);
        if in_cell {
            replacement = cell_text(&replacement);
        }
    }
    Ok((
        Patch {
            start_byte: range.start,
            end_byte: range.end,
            replacement,
        },
        unit.start,
    ))
}

/// The note's own first line ending (LF or CRLF; LF when it has none).
pub(crate) fn note_line_ending(source: &str) -> &'static str {
    match source.find('\n') {
        Some(at) if at > 0 && source.as_bytes()[at - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

/// The line ending of the unit's lines (else the note's first one; LF when
/// the note has none).
fn line_ending(source: &str, unit: &Range<usize>) -> &'static str {
    let first_break = |text: &str| {
        text.find('\n')
            .map(|at| at > 0 && text.as_bytes()[at - 1] == b'\r')
    };
    match first_break(&source[unit.clone()]).or_else(|| first_break(source)) {
        Some(true) => "\r\n",
        _ => "\n",
    }
}

/// `text` with every line break (LF or CRLF) written as `ending`.
fn with_line_ending(text: &str, ending: &str) -> String {
    if !text.contains('\n') {
        return text.to_owned();
    }
    text.replace("\r\n", "\n").replace('\n', ending)
}

/// Text typed into a table cell: a line break cannot live in a GFM cell
/// and becomes a space; an unescaped pipe would split the cell and is
/// escaped (`\|`). Unlike [`crate::table`]'s whole-cell values, nothing is
/// trimmed: the step replaces part of a cell.
fn cell_text(text: &str) -> String {
    let flat = text.replace("\r\n", " ").replace(['\r', '\n'], " ");
    let mut out = String::with_capacity(flat.len());
    let mut escaped = false;
    for character in flat.chars() {
        if character == '|' && !escaped {
            out.push('\\');
        }
        escaped = character == '\\' && !escaped;
        out.push(character);
    }
    out
}

/// Whether `range` cuts into an embed or image: it overlaps the node
/// without covering it whole. Inserting at either edge, or replacing the
/// whole node, is allowed.
fn cuts_read_only(data: &pkm_syntax::unit::UnitData, range: &Range<usize>) -> bool {
    use pkm_syntax::unit::Inline;
    fn walk(nodes: &[Inline], range: &Range<usize>) -> bool {
        nodes.iter().any(|node| match node {
            Inline::Embed { start, end, .. } | Inline::Image { start, end, .. } => {
                let overlaps = range.start < *end && range.end > *start;
                let covers = range.start <= *start && *end <= range.end;
                overlaps && !covers
            }
            Inline::Strong { children, .. }
            | Inline::Em { children, .. }
            | Inline::Del { children, .. }
            | Inline::Mark { children, .. }
            | Inline::Link { children, .. } => walk(children, range),
            _ => false,
        })
    }
    walk(&data.inline, range)
        || data
            .cells
            .iter()
            .flatten()
            .any(|cell| walk(&cell.inline, range))
}

/// Checks that `patches` are sorted and never overlap. Two insertions at
/// one position overlap (their order would be a guess); a patch may start
/// where the previous one ends.
pub fn check_order(patches: &[Patch]) -> Result<(), PatchError> {
    for pair in patches.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if b.start_byte < a.end_byte
            || (b.start_byte, b.end_byte) < (a.start_byte, a.end_byte)
            || (a.start_byte == a.end_byte
                && b.start_byte == b.end_byte
                && a.start_byte == b.start_byte)
        {
            return Err(PatchError::Overlap);
        }
    }
    Ok(())
}

/// Folds sorted, non-overlapping patches into one replacement: the range
/// from the first patch's start to the last one's end, and its new text
/// (the bytes between patches copied as they are). `None` for no patches.
pub fn compose(
    source: &str,
    patches: &[Patch],
) -> Result<Option<(Range<usize>, String)>, PatchError> {
    for patch in patches {
        if patch.start_byte > patch.end_byte
            || source.get(patch.start_byte..patch.end_byte).is_none()
        {
            return Err(PatchError::InvalidRange);
        }
    }
    check_order(patches)?;
    let (Some(first), Some(last)) = (patches.first(), patches.last()) else {
        return Ok(None);
    };
    let mut text = String::new();
    let mut cursor = first.start_byte;
    for patch in patches {
        text.push_str(&source[cursor..patch.start_byte]);
        text.push_str(&patch.replacement);
        cursor = patch.end_byte;
    }
    Ok(Some((first.start_byte..last.end_byte, text)))
}

/// Applies sorted, non-overlapping patches to `source`.
pub fn apply_patches(source: &str, patches: &[Patch]) -> Result<String, PatchError> {
    let Some((range, text)) = compose(source, patches)? else {
        return Ok(source.to_owned());
    };
    let mut out = String::with_capacity(source.len() + text.len());
    out.push_str(&source[..range.start]);
    out.push_str(&text);
    out.push_str(&source[range.end..]);
    Ok(out)
}

/// The JSON shape shared by WASM and the desktop: a request is
/// `{"steps": [{"unitHash", "startUtf16", "endUtf16", "text"}]}`, the
/// answer `{"patches": [{"startByte", "endByte", "replacement"}]}` or
/// `{"error": code}`.
/// Serializes `steps` as `{"steps": [...]}` — the answer shape of
/// [`plan_transaction_json`] and of the block planners.
pub(crate) fn steps_json(steps: &[Step]) -> String {
    #[derive(Serialize)]
    struct Answer<'a> {
        steps: &'a [Step],
    }
    serde_json::to_string(&Answer { steps })
        .unwrap_or_else(|_| "{\"error\":\"invalid_request\"}".to_owned())
}

pub fn plan_transaction_json(source: &str, request: &str) -> String {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        steps: Vec<Step>,
    }
    let Ok(request) = serde_json::from_str::<Request>(request) else {
        return "{\"error\":\"invalid_request\"}".to_owned();
    };
    match plan_transaction(source, &request.steps) {
        Ok(patches) => {
            #[derive(Serialize)]
            struct Answer<'a> {
                patches: &'a [Patch],
            }
            serde_json::to_string(&Answer { patches: &patches })
                .unwrap_or_else(|_| "{\"error\":\"invalid_request\"}".to_owned())
        }
        Err(error) => format!("{{\"error\":\"{}\"}}", error.as_str()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hash_of(source: &str, kind: BlockKind, nth: usize) -> String {
        let unit = blocks(source)
            .into_iter()
            .filter(|unit| unit.kind == kind)
            .nth(nth)
            .expect("unit");
        unit_hash(source, &unit)
    }

    fn utf16(source: &str, byte: usize) -> usize {
        pkm_syntax::offset::utf16_at(source, byte).unwrap()
    }

    fn step(source: &str, kind: BlockKind, nth: usize, at: Range<usize>, text: &str) -> Step {
        Step {
            unit_hash: hash_of(source, kind, nth),
            start_utf16: utf16(source, at.start),
            end_utf16: utf16(source, at.end),
            text: text.into(),
        }
    }

    #[test]
    fn a_two_unit_transaction_is_two_sorted_patches() {
        let source = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n";
        let second = source.find("Second").unwrap();
        let first = source.find("First").unwrap();
        // Steps out of order: the patches come back sorted.
        let steps = [
            step(source, BlockKind::Paragraph, 1, second..second + 6, "Last"),
            step(source, BlockKind::Paragraph, 0, first..first + 5, "Opening"),
        ];
        let patches = plan_transaction(source, &steps).unwrap();
        assert_eq!(
            patches,
            vec![
                Patch {
                    start_byte: first,
                    end_byte: first + 5,
                    replacement: "Opening".into()
                },
                Patch {
                    start_byte: second,
                    end_byte: second + 6,
                    replacement: "Last".into()
                },
            ]
        );
        assert_eq!(
            apply_patches(source, &patches).unwrap(),
            "# Title\n\nOpening paragraph.\n\nLast paragraph.\n"
        );
    }

    #[test]
    fn a_changed_unit_is_stale() {
        let source = "One.\n\nTwo.\n";
        assert_eq!(
            plan_unit_edit(source, "0000000000000000", 0, 0, "x"),
            Err(PlanError::StaleUnit)
        );
        // Stale wins over a bad offset: the editor must reload either way.
        assert_eq!(
            plan_unit_edit(source, "0000000000000000", 99, 99, "x"),
            Err(PlanError::StaleUnit)
        );
    }

    #[test]
    fn a_range_outside_its_unit_is_refused() {
        let source = "One.\n\nTwo.\n";
        let hash = hash_of(source, BlockKind::Paragraph, 0);
        let two = source.find("Two").unwrap();
        assert_eq!(
            plan_unit_edit(source, &hash, utf16(source, two), utf16(source, two), "x"),
            Err(PlanError::OutsideUnit)
        );
        // Spanning into the next unit is outside too.
        assert_eq!(
            plan_unit_edit(source, &hash, 0, utf16(source, two + 1), "x"),
            Err(PlanError::OutsideUnit)
        );
    }

    #[test]
    fn identical_units_are_told_apart_by_the_range() {
        let source = "Same.\n\nSame.\n";
        let hash = hash_of(source, BlockKind::Paragraph, 0);
        assert_eq!(hash, hash_of(source, BlockKind::Paragraph, 1));
        let second = source.rfind("Same").unwrap();
        let patch = plan_unit_edit(source, &hash, second, second, ">").unwrap();
        assert_eq!(patch.start_byte, second);
    }

    #[test]
    fn invalid_offsets_are_refused() {
        let source = "a😀b\r\nc\n";
        let hash = hash_of(source, BlockKind::Paragraph, 0);
        // Inside the surrogate pair (😀 is UTF-16 offsets 1..3).
        assert_eq!(
            plan_unit_edit(source, &hash, 2, 2, "x"),
            Err(PlanError::InvalidOffset)
        );
        // Past the end.
        assert_eq!(
            plan_unit_edit(source, &hash, 0, 99, "x"),
            Err(PlanError::InvalidOffset)
        );
        // Reversed.
        assert_eq!(
            plan_unit_edit(source, &hash, 3, 1, "x"),
            Err(PlanError::InvalidOffset)
        );
        // After the pair is fine: byte 5 is `b`.
        let patch = plan_unit_edit(source, &hash, 3, 4, "B").unwrap();
        assert_eq!((patch.start_byte, patch.end_byte), (5, 6));
    }

    #[test]
    fn bom_and_frontmatter_are_read_only() {
        let source = "\u{feff}---\ntitle: A\n---\nBody.\n";
        let front = hash_of(source, BlockKind::Frontmatter, 0);
        assert_eq!(
            plan_unit_edit(source, &front, 5, 5, "x"),
            Err(PlanError::ReadOnly)
        );
        let bom = hash_of(source, BlockKind::Bom, 0);
        assert_eq!(
            plan_unit_edit(source, &bom, 0, 1, ""),
            Err(PlanError::ReadOnly)
        );
    }

    #[test]
    fn cutting_into_an_embed_or_image_is_read_only() {
        let source = "See ![[Plan.pdf]] and ![chart](c.png) here.\n";
        let hash = hash_of(source, BlockKind::Paragraph, 0);
        let embed = source.find("![[").unwrap();
        let image = source.find("![chart").unwrap();
        let at = |byte| utf16(source, byte);
        assert_eq!(
            plan_unit_edit(source, &hash, at(embed + 4), at(embed + 4), "x"),
            Err(PlanError::ReadOnly)
        );
        assert_eq!(
            plan_unit_edit(source, &hash, at(image + 2), at(image + 7), "graph"),
            Err(PlanError::ReadOnly)
        );
        // Inserting at an edge or replacing the whole node is allowed.
        assert!(plan_unit_edit(source, &hash, at(embed), at(embed), "x").is_ok());
        let end = embed + "![[Plan.pdf]]".len();
        assert!(plan_unit_edit(source, &hash, at(embed), at(end), "").is_ok());
    }

    #[test]
    fn overlapping_steps_are_refused() {
        let source = "Hello world.\n";
        let a = step(source, BlockKind::Paragraph, 0, 0..5, "Hi");
        let b = step(source, BlockKind::Paragraph, 0, 3..8, "x");
        assert_eq!(
            plan_transaction(source, &[a.clone(), b]),
            Err(PlanError::Overlap)
        );
        let c = step(source, BlockKind::Paragraph, 0, 2..2, "x");
        let d = step(source, BlockKind::Paragraph, 0, 2..2, "y");
        assert_eq!(plan_transaction(source, &[c, d]), Err(PlanError::Overlap));
        // Touching is fine.
        let e = step(source, BlockKind::Paragraph, 0, 5..6, "_");
        assert_eq!(plan_transaction(source, &[a, e]).unwrap().len(), 2);
    }

    #[test]
    fn insertions_at_a_shared_unit_boundary_are_one_patch() {
        let source = "# One\nTwo.\n";
        let boundary = source.find("Two").unwrap();
        let first = Step {
            unit_hash: hash_of(source, BlockKind::Heading, 0),
            start_utf16: boundary,
            end_utf16: boundary,
            text: "end of one ".into(),
        };
        let second = Step {
            unit_hash: hash_of(source, BlockKind::Paragraph, 0),
            ..first.clone()
        };
        let second = Step {
            text: "start of two ".into(),
            ..second
        };
        // Either step order: the earlier unit's text comes first.
        for steps in [[first.clone(), second.clone()], [second, first]] {
            let patches = plan_transaction(source, &steps).unwrap();
            assert_eq!(
                patches,
                vec![Patch {
                    start_byte: boundary,
                    end_byte: boundary,
                    replacement: "end of one start of two ".into()
                }]
            );
        }
    }

    #[test]
    fn crlf_bom_and_astral_bytes_outside_the_patches_stay() {
        let source = "\u{feff}# Nadpis 🌱\r\n\r\nŘádek s 😀 emoji.\r\n\r\nDruhý 𝄞 řádek.\r\n";
        let first = source.find("emoji").unwrap();
        let second = source.find("řádek").unwrap();
        let steps = [
            step(
                source,
                BlockKind::Paragraph,
                0,
                first..first + 5,
                "smajlík\nnový",
            ),
            step(source, BlockKind::Paragraph, 1, second..second, "nový "),
        ];
        let patches = plan_transaction(source, &steps).unwrap();
        // A line break typed in a CRLF unit is CRLF.
        assert_eq!(patches[0].replacement, "smajlík\r\nnový");
        let edited = apply_patches(source, &patches).unwrap();
        assert_eq!(
            edited,
            "\u{feff}# Nadpis 🌱\r\n\r\nŘádek s 😀 smajlík\r\nnový.\r\n\r\nDruhý 𝄞 nový řádek.\r\n"
        );
        let (a, b) = (&patches[0], &patches[1]);
        let grown = a.replacement.len() - (a.end_byte - a.start_byte);
        assert_eq!(
            edited.as_bytes()[..a.start_byte],
            source.as_bytes()[..a.start_byte]
        );
        assert_eq!(
            edited.as_bytes()[a.start_byte + a.replacement.len()..b.start_byte + grown],
            source.as_bytes()[a.end_byte..b.start_byte]
        );
        let tail = source.len() - b.end_byte;
        assert_eq!(
            edited.as_bytes()[edited.len() - tail..],
            source.as_bytes()[b.end_byte..]
        );
    }

    #[test]
    fn a_table_cell_edit_escapes_its_pipe() {
        let source = "| Part | Note |\n| --- | --- |\n| Pump | old |\n";
        let hash = hash_of(source, BlockKind::Table, 0);
        let old = source.find("old").unwrap();
        let patch = plan_unit_edit(
            source,
            &hash,
            utf16(source, old),
            utf16(source, old + 3),
            "a|b\nc",
        )
        .unwrap();
        assert_eq!(patch.replacement, "a\\|b c");
        assert_eq!(
            apply_patches(source, &[patch]).unwrap(),
            "| Part | Note |\n| --- | --- |\n| Pump | a\\|b c |\n"
        );
        // An already escaped pipe stays one escape.
        let patch = plan_unit_edit(source, &hash, old, old + 3, "x\\|y").unwrap();
        assert_eq!(patch.replacement, "x\\|y");
        // Outside a cell (the row's pipes) the text is a structural edit.
        let row = source.rfind("| Pump").unwrap();
        let patch = plan_unit_edit(source, &hash, row, row, "| New | row |\n").unwrap();
        assert_eq!(patch.replacement, "| New | row |\n");
    }

    #[test]
    fn patch_lists_must_be_sorted_and_in_range() {
        let p = |start, end| Patch {
            start_byte: start,
            end_byte: end,
            replacement: "x".into(),
        };
        assert_eq!(
            apply_patches("abcdef", &[p(3, 4), p(0, 1)]),
            Err(PatchError::Overlap)
        );
        assert_eq!(
            apply_patches("abcdef", &[p(0, 3), p(2, 4)]),
            Err(PatchError::Overlap)
        );
        assert_eq!(
            apply_patches("abcdef", &[p(0, 9)]),
            Err(PatchError::InvalidRange)
        );
        assert_eq!(
            apply_patches("abcdef", &[p(4, 3)]),
            Err(PatchError::InvalidRange)
        );
        assert_eq!(
            apply_patches("ač", &[p(2, 2)]),
            Err(PatchError::InvalidRange)
        );
        assert_eq!(
            apply_patches("abcdef", &[p(0, 1), p(1, 2)]).unwrap(),
            "xxcdef"
        );
        assert_eq!(apply_patches("abcdef", &[]).unwrap(), "abcdef");
    }

    #[test]
    fn json_shape() {
        let source = "One.\n";
        let hash = hash_of(source, BlockKind::Paragraph, 0);
        let request = format!(
            "{{\"steps\":[{{\"unitHash\":\"{hash}\",\"startUtf16\":0,\"endUtf16\":3,\"text\":\"Two\"}}]}}"
        );
        assert_eq!(
            plan_transaction_json(source, &request),
            "{\"patches\":[{\"startByte\":0,\"endByte\":3,\"replacement\":\"Two\"}]}"
        );
        assert_eq!(
            plan_transaction_json(
                source,
                "{\"steps\":[{\"unitHash\":\"ffffffffffffffff\",\"startUtf16\":0,\"endUtf16\":0,\"text\":\"\"}]}"
            ),
            "{\"error\":\"stale_unit\"}"
        );
        assert_eq!(
            plan_transaction_json(source, "{}"),
            "{\"error\":\"invalid_request\"}"
        );
    }
}
