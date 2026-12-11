//! Block handle planners (T8): move, transform, duplicate and delete of
//! edit units as `Step[]` for the existing transaction planner.
//!
//! Units are named exactly as the editor names them: the unit's byte range
//! plus its content hash (`blocks::unit_hash`). A stale id is refused with
//! a typed error. Every planner only emits steps; the host writes them
//! through `plan_transaction` + the revision-checked edit, so hosts need no
//! new commands.
//!
//! Byte preservation is the contract: bytes outside the touched blocks are
//! kept exactly. Moves and deletes keep exactly one blank line between
//! blocks, in the note's own line ending; frontmatter is never moved and
//! nothing moves above it; CRLF notes stay CRLF.

use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::blocks::{Block, BlockKind, blocks, unit_hash};
use crate::transaction::Step;

/// One block a host asks about: its exact byte range and content hash, the
/// way the editor already identifies a unit. A stale id is refused.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlockId {
    pub start: usize,
    pub end: usize,
    pub hash: String,
}

impl BlockId {
    /// The id of `block` in `source`.
    pub fn of(source: &str, block: &Block) -> Self {
        Self {
            start: block.start,
            end: block.end,
            hash: unit_hash(source, block),
        }
    }
}

/// What a block becomes. Heading levels are 1..=6.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum BlockKindTarget {
    Heading(u8),
    Paragraph,
    /// A `- ` bullet item.
    BulletList,
    /// A `1. ` numbered item.
    NumberedList,
    /// A `- [ ] ` task item (unchecked).
    Task,
    Quote,
    /// A fenced code block; the original fence line of a fence is kept,
    /// other sources open a plain fence.
    CodeFence,
}

/// Why a block plan was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockPlanError {
    /// No unit has this id (its range or hash changed): reload.
    StaleUnit,
    /// The unit is the BOM or frontmatter: never moved, deleted or
    /// transformed, and nothing moves above the frontmatter.
    ReadOnly,
    /// The target cannot be represented for this unit (for example a
    /// table to a heading, or a move into the middle of the selection).
    Unsupported,
    /// The selection is empty, or only blank units were named.
    Empty,
    /// A heading level outside 1..=6.
    InvalidLevel,
}

impl BlockPlanError {
    /// The error code in JSON, the same on every host.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::StaleUnit => "stale_unit",
            Self::ReadOnly => "read_only",
            Self::Unsupported => "unsupported",
            Self::Empty => "empty_selection",
            Self::InvalidLevel => "invalid_level",
        }
    }
}

impl std::fmt::Display for BlockPlanError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl std::error::Error for BlockPlanError {}

/// Where a move lands: before the unit with this id, or at the end.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub enum MoveTarget {
    /// Before `before_id`. JSON: the id object itself.
    Before(BlockId),
    End,
}

impl MoveTarget {
    pub fn before(id: BlockId) -> Self {
        Self::Before(id)
    }

    pub fn end() -> Self {
        Self::End
    }
}

fn find_unit<'a>(
    source: &str,
    units: &'a [Block],
    id: &BlockId,
) -> Result<&'a Block, BlockPlanError> {
    units
        .iter()
        .find(|unit| {
            unit.start == id.start && unit.end == id.end && unit_hash(source, unit) == id.hash
        })
        .ok_or(BlockPlanError::StaleUnit)
}

fn index_of(units: &[Block], unit: &Block) -> usize {
    units
        .iter()
        .position(|u| u.start == unit.start)
        .expect("unit from units")
}

fn is_read_only(unit: &Block) -> bool {
    matches!(unit.kind, BlockKind::Bom | BlockKind::Frontmatter)
}

fn is_blank(unit: &Block) -> bool {
    unit.kind == BlockKind::Blank
}

/// The note's line ending: its first one (LF or CRLF), LF when it has none.
fn note_eol(source: &str) -> &'static str {
    match source.find('\n') {
        Some(at) if at > 0 && source.as_bytes()[at - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

fn utf16(source: &str, byte: usize) -> usize {
    pkm_syntax::offset::utf16_at(source, byte).expect("byte from blocks() is a boundary")
}

fn step_for(source: &str, unit: &Block, range: Range<usize>, text: String) -> Step {
    Step {
        unit_hash: unit_hash(source, unit),
        start_utf16: utf16(source, range.start),
        end_utf16: utf16(source, range.end),
        text,
    }
}

/// The inclusive index range of the selection group: the named units, the
/// blanks between them, and nested list children of named items (a list
/// item moves with its children). Blank ids are separators, not blocks.
fn closure_range(
    source: &str,
    units: &[Block],
    ids: &[BlockId],
) -> Result<(usize, usize), BlockPlanError> {
    if ids.is_empty() {
        return Err(BlockPlanError::Empty);
    }
    let mut named = Vec::with_capacity(ids.len());
    for id in ids {
        let unit = find_unit(source, units, id)?;
        if is_read_only(unit) {
            return Err(BlockPlanError::ReadOnly);
        }
        named.push(index_of(units, unit));
    }
    named.sort_unstable();
    named.dedup();
    let content: Vec<usize> = named
        .into_iter()
        .filter(|&i| !is_blank(&units[i]))
        .collect();
    if content.is_empty() {
        return Err(BlockPlanError::Empty);
    }
    let first = content[0];
    let mut last = *content.last().unwrap();
    for &index in &content {
        if units[index].kind != BlockKind::ListItem {
            continue;
        }
        let level = units[index].level;
        let mut j = index + 1;
        while j < units.len() {
            let unit = &units[j];
            if is_blank(unit) {
                let deeper = units
                    .get(j + 1)
                    .is_some_and(|n| n.kind == BlockKind::ListItem && n.level > level);
                if deeper {
                    j += 1;
                    continue;
                }
                break;
            }
            if unit.kind == BlockKind::ListItem && unit.level > level {
                last = last.max(j);
                j += 1;
                continue;
            }
            break;
        }
    }
    Ok((first, last))
}

/// Whether the note separates blocks with blank lines anywhere.
fn note_separates(units: &[Block]) -> bool {
    units
        .windows(2)
        .any(|p| !is_blank(&p[0]) && is_blank(&p[1]))
}

/// The content unit before index `i` (skipping blanks), if any.
fn prev_content(units: &[Block], i: usize) -> Option<usize> {
    (0..i).rev().find(|&k| !is_blank(&units[k]))
}

/// The content unit after index `i` (skipping blanks), if any.
fn next_content(units: &[Block], i: usize) -> Option<usize> {
    ((i + 1)..units.len()).find(|&k| !is_blank(&units[k]))
}

/// The unit index that contains byte `at` (units tile the source).
fn unit_at(units: &[Block], at: usize) -> usize {
    units
        .iter()
        .position(|u| u.start <= at && at < u.end)
        .expect("units tile the source")
}

/// Plans a deletion of the group `first..=last` (plus one adjacent blank
/// unit) that keeps exactly one blank line between the surviving
/// neighbours when the note separates blocks there. Every step stays
/// inside its unit: the first unit of the range carries the replacement
/// text, each following unit is emptied.
fn deletion_steps(source: &str, units: &[Block], first: usize, last: usize) -> Vec<Step> {
    let eol = note_eol(source);
    let prev = prev_content(units, first);
    let next = next_content(units, last);
    // Range of units to remove: the group, plus the blank before it when
    // there is a previous block (that blank is the separator we may need
    // to keep), or the blank after it when the group is first.
    let (lo, hi, keep_blank) = match (prev, next) {
        (Some(_), Some(_)) => {
            let blank_before = first > 0 && is_blank(&units[first - 1]);
            let blank_after = last + 1 < units.len() && is_blank(&units[last + 1]);
            let separated = blank_before || blank_after || note_separates(units);
            if !separated {
                (first, last, false)
            } else if blank_before && blank_after {
                // Both blank neighbours survive; empty the following one.
                // Returned as steps below via `hi = last + 1` with text
                // carried on the first removed unit.
                (first, last + 1, false)
            } else if blank_before {
                // The preceding blank is consumed and becomes the kept
                // blank line.
                (first - 1, last, true)
            } else if blank_after {
                // The following blank survives as the separator.
                (first, last, false)
            } else {
                (first, last, true)
            }
        }
        (Some(_), None) => {
            if first > 0 && is_blank(&units[first - 1]) {
                (first - 1, last, false)
            } else {
                (first, last, false)
            }
        }
        (None, Some(_)) => {
            if last + 1 < units.len() && is_blank(&units[last + 1]) {
                (first, last + 1, false)
            } else {
                (first, last, false)
            }
        }
        (None, None) => (first, last, false),
    };
    if std::env::var_os("PKM_DEBUG_STEPS").is_some() {
        eprintln!(
            "DEL first={first} last={last} units={}",
            units
                .iter()
                .enumerate()
                .map(|(k, u)| format!(
                    "{k}:{:?}[{}..{}]={:?}",
                    u.kind,
                    u.start,
                    u.end,
                    &source[u.start..u.end]
                ))
                .collect::<Vec<_>>()
                .join(" | ")
        );
    }
    let mut steps = Vec::with_capacity(hi - lo + 1);
    for index in lo..=hi {
        let text = if index == lo && keep_blank {
            eol.to_owned()
        } else {
            String::new()
        };
        steps.push(step_for(
            source,
            &units[index],
            units[index].start..units[index].end,
            text,
        ));
    }
    steps
}

/// Plans moving the named blocks (with nested list children) to before
/// `target`, or to the end of the note. Moved bytes are preserved exactly;
/// the seams keep exactly one blank line, as the surrounding style has it.
pub fn plan_block_move(
    source: &str,
    unit_ids: &[BlockId],
    target: &MoveTarget,
) -> Result<Vec<Step>, BlockPlanError> {
    let units = blocks(source);
    let (first, last) = closure_range(source, &units, unit_ids)?;
    let eol = note_eol(source);
    let moved = source[units[first].start..units[last].end].to_owned();
    let separated_note = note_separates(&units);

    let dest: Option<usize> = match target {
        MoveTarget::Before(id) => {
            let unit = find_unit(source, &units, id)?;
            if is_read_only(unit) {
                return Err(BlockPlanError::ReadOnly);
            }
            if is_blank(unit) {
                return Err(BlockPlanError::Unsupported);
            }
            let d = index_of(&units, unit);
            if (first..=last).contains(&d) {
                return Err(BlockPlanError::Unsupported);
            }
            Some(d)
        }
        MoveTarget::End => None,
    };

    if let Some(d) = dest {
        if d == last + 1 || (d == last + 2 && is_blank(&units[last + 1])) {
            return Ok(Vec::new());
        }
    } else if next_content(&units, last).is_none() {
        return Ok(Vec::new());
    }

    // Anchors for the transaction steps. Patches apply at once against the
    // original text, so the removal and insertion compose freely.
    //
    // Removal (per-unit steps from deletion_steps): the first removed unit
    // carries one blank line when the hole stays separated. This is exact
    // when a blank between the surviving neighbours… the surviving blank
    // is either the consumed adjacent blank (now replaced by one eol on
    // the first removed unit) — correct — or, when no adjacent blank was
    // consumed (adjacent-blocks note), separated_note decides.
    //
    // Insertion at d (before d): anchored at d.start. Existing blank
    // before d (if any) already separates what precedes from the moved
    // text, because the patches are disjoint: the deletion may empty the
    // blank before the group (above the group) but never the blank before
    // d unless d directly follows the group (the no-op case). So the
    // leading blank is needed only with no blank before d, and a trailing
    // blank is needed exactly when the note separates blocks — except
    // when d is the first unit (inserting at the very top), where no
    // trailing blank is wanted… d.start==0 means d is first: after the
    // moved text the d block must still be separated (note separator).
    let mut steps = Vec::new();
    match dest {
        Some(d) => {
            let blank_before_d = d > 0 && is_blank(&units[d - 1]);
            let preceded = prev_content(&units, d).is_some_and(|p| p < first || p > last);
            let mut text = String::new();
            if !blank_before_d && preceded && separated_note {
                text.push_str(eol);
            }
            text.push_str(&moved);
            if separated_note {
                text.push_str(eol);
            }
            steps.push(step_for(
                source,
                &units[d],
                units[d].start..units[d].start,
                text,
            ));
        }
        None => {
            let anchor = units.len() - 1;
            let trailing_blank = is_blank(&units[anchor]);
            let mut text = String::new();
            if !trailing_blank && separated_note {
                text.push_str(eol);
            }
            text.push_str(&moved);
            steps.push(step_for(
                source,
                &units[anchor],
                units[anchor].end..units[anchor].end,
                text,
            ));
        }
    }
    steps.extend(deletion_steps(source, &units, first, last));
    Ok(steps)
}

/// Plans deleting the named blocks (with nested list children).
pub fn plan_block_delete(source: &str, unit_ids: &[BlockId]) -> Result<Vec<Step>, BlockPlanError> {
    let units = blocks(source);
    let (first, last) = closure_range(source, &units, unit_ids)?;
    Ok(deletion_steps(source, &units, first, last))
}

/// Plans duplicating the named blocks directly after themselves, keeping
/// exactly one blank line at each seam when the note separates blocks.
pub fn plan_block_duplicate(
    source: &str,
    unit_ids: &[BlockId],
) -> Result<Vec<Step>, BlockPlanError> {
    let units = blocks(source);
    let (first, last) = closure_range(source, &units, unit_ids)?;
    let eol = note_eol(source);
    let moved = &source[units[first].start..units[last].end];
    let blank_after = last + 1 < units.len() && is_blank(&units[last + 1]);
    let separated = blank_after || note_separates(&units);
    if blank_after {
        // Replace the following blank unit: blank + copy (+ blank when a
        // further block follows and the note separates).
        let blank = &units[last + 1];
        let blank_text = &source[blank.start..blank.end];
        let more_after = last + 2 < units.len();
        let tail = if more_after && separated { eol } else { "" };
        let text = format!("{blank_text}{moved}{tail}");
        return Ok(vec![step_for(source, blank, blank.start..blank.end, text)]);
    }
    // Insert at the group end (start of the next unit or end of source).
    let anchor_unit = unit_at(
        &units,
        units[last]
            .end
            .min(source.len().saturating_sub(1))
            .max(units[last].start),
    );
    let _ = anchor_unit;
    let anchor = &units[last];
    let text = if separated {
        // At the end of the note, or before an adjacent next block.
        format!("{eol}{moved}")
    } else {
        moved.to_owned()
    };
    let at = units[last].end;
    Ok(vec![step_for(source, anchor, at..at, text)])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SourceKind {
    Heading(u8),
    Paragraph,
    Bullet,
    Numbered,
    Task(bool),
    Quote,
    Fence,
    Other,
}

fn source_kind(unit: &Block) -> SourceKind {
    match unit.kind {
        BlockKind::Heading => SourceKind::Heading(unit.level),
        BlockKind::Paragraph | BlockKind::ListParagraph => SourceKind::Paragraph,
        BlockKind::Quote => SourceKind::Quote,
        BlockKind::Fence => SourceKind::Fence,
        BlockKind::ListItem => {
            if let Some(task) = unit.task {
                SourceKind::Task(task.checked)
            } else if unit.ordered {
                SourceKind::Numbered
            } else {
                SourceKind::Bullet
            }
        }
        _ => SourceKind::Other,
    }
}

/// Splits a unit's bytes (without its final line ending) into raw lines.
fn unit_lines<'a>(source: &'a str, unit: &Block) -> Vec<&'a str> {
    let text = &source[unit.start..unit.end];
    let body = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    body.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

/// The inline content lines of a unit: line 1 without its structural
/// prefix (via the unit's `content_start`), later lines without a quote
/// marker for quotes, otherwise verbatim (list continuation indent kept,
/// then normalised by the target renderers).
fn content_lines(source: &str, unit: &Block) -> Vec<String> {
    let lines = unit_lines(source, unit);
    let mut out = Vec::with_capacity(lines.len());
    for (index, line) in lines.iter().enumerate() {
        if index == 0 {
            // content_start is absolute; slice the first line from it.
            let at = unit.content_start - unit.start;
            out.push((*line).get(at..).unwrap_or(line).to_owned());
        } else if unit.kind == BlockKind::Quote {
            out.push(strip_quote_prefix(line).to_owned());
        } else {
            out.push((*line).to_owned());
        }
    }
    // A setext heading's second line is the underline, not content.
    if unit.kind == BlockKind::Heading && lines.len() > 1 && is_setext_underline(lines[1]) {
        out.truncate(1);
    }
    out
}

fn is_setext_underline(line: &str) -> bool {
    let t = line.trim_end_matches([' ', '\t']);
    !t.is_empty() && (t.bytes().all(|b| b == b'=') || t.bytes().all(|b| b == b'-'))
}

fn strip_quote_prefix(line: &str) -> &str {
    let trimmed = line.trim_start_matches([' ', '\t']);
    let stripped = trimmed.strip_prefix('>').unwrap_or(trimmed);
    stripped.strip_prefix(' ').unwrap_or(stripped)
}

/// Dedents a continuation line by up to `n` spaces (list content column).
fn dedent(line: &str, n: usize) -> &str {
    let mut used = 0;
    let mut out = line;
    while used < n {
        match out.strip_prefix(' ') {
            Some(rest) => {
                out = rest;
                used += 1;
            }
            None => break,
        }
    }
    out
}

/// Plans transforming one unit to another kind. Inline content (marks,
/// links, %%comments%%) is preserved verbatim: only structural prefixes
/// change. What cannot be represented is refused.
pub fn plan_block_transform(
    source: &str,
    unit_id: &BlockId,
    kind: BlockKindTarget,
) -> Result<Vec<Step>, BlockPlanError> {
    if let BlockKindTarget::Heading(level) = kind {
        if !(1..=6).contains(&level) {
            return Err(BlockPlanError::InvalidLevel);
        }
    }
    let units = blocks(source);
    let unit = find_unit(source, &units, unit_id)?;
    if is_read_only(unit) {
        return Err(BlockPlanError::ReadOnly);
    }
    let from = source_kind(unit);
    if from == SourceKind::Other || unit.kind == BlockKind::Blank {
        return Err(BlockPlanError::Unsupported);
    }
    if from == SourceKind::Fence && kind != BlockKindTarget::CodeFence {
        return Err(BlockPlanError::Unsupported);
    }
    let eol = note_eol(source);
    let raw = content_lines(source, unit);
    // For list sources, continuation lines carry the content indent;
    // dedent by the marker width so target renderers re-indent cleanly.
    // For a quote source, line 1 still carries its `>` marker
    // (content_start only skips leading spaces): strip it like the rest.
    let contents: Vec<String> = match from {
        SourceKind::Bullet | SourceKind::Numbered | SourceKind::Task(_) => {
            let width = content_indent(source, unit);
            raw.iter()
                .enumerate()
                .map(|(i, l)| {
                    if i == 0 {
                        l.clone()
                    } else {
                        dedent(l, width).to_owned()
                    }
                })
                .collect()
        }
        SourceKind::Quote => raw
            .iter()
            .map(|l| strip_quote_prefix(l).to_owned())
            .collect(),
        _ => raw,
    };
    let ends_with_eol = source[unit.start..unit.end].ends_with('\n');
    let finish = |mut text: String| -> String {
        if !ends_with_eol {
            if let Some(stripped) = text
                .strip_suffix("\r\n")
                .or_else(|| text.strip_suffix('\n'))
            {
                text = stripped.to_owned();
            }
        }
        text
    };
    let new_text: String = match kind {
        BlockKindTarget::Heading(level) => {
            if contents.len() != 1 {
                return Err(BlockPlanError::Unsupported);
            }
            finish(format!(
                "{} {}{}",
                "#".repeat(level as usize),
                contents[0],
                eol
            ))
        }
        BlockKindTarget::Paragraph => finish(contents.join(eol) + eol),
        BlockKindTarget::BulletList => finish(render_list(&contents, "- ", "  ", eol)),
        BlockKindTarget::NumberedList => finish(render_list(&contents, "1. ", "   ", eol)),
        BlockKindTarget::Task => finish(render_list(&contents, "- [ ] ", "      ", eol)),
        BlockKindTarget::Quote => {
            let mut s = String::new();
            for (i, line) in contents.iter().enumerate() {
                if i > 0 {
                    s.push_str(eol);
                }
                s.push_str("> ");
                s.push_str(line);
            }
            s.push_str(eol);
            finish(s)
        }
        BlockKindTarget::CodeFence => {
            if from == SourceKind::Fence {
                return Ok(Vec::new());
            }
            finish(render_fence(&contents, eol))
        }
    };
    if matches!(from, SourceKind::Task(true)) && kind == BlockKindTarget::Task {
        return Ok(Vec::new());
    }
    if new_text == source[unit.start..unit.end] {
        return Ok(Vec::new());
    }
    Ok(vec![step_for(source, unit, unit.start..unit.end, new_text)])
}

/// The content column (in spaces) of a list item's first line, used to
/// dedent its continuation lines.
fn content_indent(source: &str, unit: &Block) -> usize {
    let first = unit_lines(source, unit)[0];
    let at = unit.content_start - unit.start;
    // Bytes before content on line 1, minus any task checkbox is already
    // excluded by content_start; continuation lines indent to this column.
    let prefix = &first[..at.min(first.len())];
    prefix.chars().map(|c| if c == '\t' { 4 } else { 1 }).sum()
}

fn render_list(contents: &[String], marker: &str, cont_indent: &str, eol: &str) -> String {
    let mut s = String::new();
    for (i, line) in contents.iter().enumerate() {
        if i > 0 {
            s.push_str(eol);
        }
        if i == 0 {
            s.push_str(marker);
            s.push_str(line);
        } else {
            if !line.trim().is_empty() {
                s.push_str(cont_indent);
            }
            s.push_str(line);
        }
    }
    s.push_str(eol);
    s
}

fn render_fence(contents: &[String], eol: &str) -> String {
    let max_run = contents
        .iter()
        .map(|line| line.trim_start().bytes().take_while(|&b| b == b'`').count())
        .max()
        .unwrap_or(0);
    let fence = "`".repeat((max_run + 1).max(3));
    let mut s = String::new();
    s.push_str(&fence);
    s.push_str(eol);
    for line in contents {
        s.push_str(line);
        s.push_str(eol);
    }
    s.push_str(&fence);
    s.push_str(eol);
    s
}

/// The JSON shape shared by WASM and the desktop for block planners: each
/// request plans `Step[]` for `plan_transaction` (or `{"error": code}`).
/// Requests:
/// - move: `{"op":"move","units":[BlockId...],"before":BlockId|null}`
/// - duplicate: `{"op":"duplicate","units":[BlockId...]}`
/// - delete: `{"op":"delete","units":[BlockId...]}`
/// - transform: `{"op":"transform","unit":BlockId,"kind":BlockKindTarget}`
pub fn plan_block_json(source: &str, request: &str) -> String {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields, tag = "op", rename_all = "camelCase")]
    enum Op {
        #[serde(rename_all = "camelCase")]
        Move {
            units: Vec<BlockId>,
            before: Option<BlockId>,
        },
        #[serde(rename_all = "camelCase")]
        Duplicate { units: Vec<BlockId> },
        #[serde(rename_all = "camelCase")]
        Delete { units: Vec<BlockId> },
        #[serde(rename_all = "camelCase")]
        Transform {
            unit: BlockId,
            kind: BlockKindTarget,
        },
    }
    let op: Op = match serde_json::from_str(request) {
        Ok(op) => op,
        Err(_) => return "{\"error\":\"invalid_request\"}".to_owned(),
    };
    let result = match &op {
        Op::Move { units, before } => {
            let target = match before {
                Some(id) => MoveTarget::Before(id.clone()),
                None => MoveTarget::End,
            };
            plan_block_move(source, units, &target)
        }
        Op::Duplicate { units } => plan_block_duplicate(source, units),
        Op::Delete { units } => plan_block_delete(source, units),
        Op::Transform { unit, kind } => plan_block_transform(source, unit, *kind),
    };
    match result {
        Ok(steps) => {
            #[derive(Serialize)]
            struct Answer<'a> {
                steps: &'a [Step],
            }
            serde_json::to_string(&Answer { steps: &steps })
                .unwrap_or_else(|_| "{\"error\":\"invalid_request\"}".to_owned())
        }
        Err(error) => format!("{{\"error\":\"{}\"}}", error.as_str()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blocks::blocks;
    use crate::transaction::{apply_patches, plan_transaction};

    fn id_of(source: &str, start: usize) -> BlockId {
        let unit = blocks(source)
            .into_iter()
            .find(|u| u.start == start)
            .expect("unit at start");
        BlockId::of(source, &unit)
    }

    fn at(source: &str, needle: &str) -> usize {
        source.find(needle).unwrap()
    }

    fn apply(source: &str, steps: &[Step]) -> String {
        let patches =
            plan_transaction(source, steps).unwrap_or_else(|e| panic!("plan refused: {e:?}"));
        apply_patches(source, &patches).unwrap()
    }

    fn move_to(source: &str, ids: &[BlockId], before: Option<&BlockId>) -> String {
        let target = match before {
            Some(id) => MoveTarget::Before(id.clone()),
            None => MoveTarget::End,
        };
        let steps = plan_block_move(source, ids, &target).unwrap();
        apply(source, &steps)
    }

    #[test]
    fn move_middle_block_to_top_and_bottom() {
        let source = "# Top\n\nFirst.\n\nMiddle **bold**.\n\nLast.\n";
        let mid = id_of(source, at(source, "Middle"));
        let title = id_of(source, 0);
        assert_eq!(
            move_to(source, &[mid.clone()], Some(&title)),
            "Middle **bold**.\n\n# Top\n\nFirst.\n\nLast.\n"
        );
        assert_eq!(
            move_to(source, &[mid.clone()], None),
            "# Top\n\nFirst.\n\nLast.\n\nMiddle **bold**.\n"
        );
    }

    #[test]
    fn move_a_multi_selection() {
        let source = "Alpha.\n\nBravo.\n\nCharlie.\n\nDelta.\n";
        let bravo = id_of(source, at(source, "Bravo"));
        let charlie = id_of(source, at(source, "Charlie"));
        assert_eq!(
            move_to(source, &[bravo, charlie], None),
            "Alpha.\n\nDelta.\n\nBravo.\n\nCharlie.\n"
        );
    }

    #[test]
    fn move_a_nested_list_item_with_children() {
        let source = "- one\n  - child a\n  - child b\n- two\n\nAfter.\n";
        let one = id_of(source, 0);
        assert_eq!(
            move_to(source, &[one], None),
            "- two\n\nAfter.\n\n- one\n  - child a\n  - child b\n"
        );
    }

    #[test]
    fn delete_first_and_last_block() {
        let source = "First.\n\nMiddle.\n\nLast.\n";
        let first = id_of(source, 0);
        assert_eq!(
            apply(source, &plan_block_delete(source, &[first]).unwrap()),
            "Middle.\n\nLast.\n"
        );
        let last = id_of(source, at(source, "Last"));
        assert_eq!(
            apply(source, &plan_block_delete(source, &[last]).unwrap()),
            "First.\n\nMiddle.\n"
        );
    }

    #[test]
    fn duplicate_first_and_last_block() {
        let source = "First.\n\nMiddle.\n\nLast.\n";
        let first = id_of(source, 0);
        assert_eq!(
            apply(source, &plan_block_duplicate(source, &[first]).unwrap()),
            "First.\n\nFirst.\n\nMiddle.\n\nLast.\n"
        );
        let last = id_of(source, at(source, "Last"));
        assert_eq!(
            apply(source, &plan_block_duplicate(source, &[last]).unwrap()),
            "First.\n\nMiddle.\n\nLast.\n\nLast.\n"
        );
    }

    #[test]
    fn a_stale_id_is_refused() {
        let source = "One.\n\nTwo.\n";
        let mut stale = id_of(source, 0);
        stale.hash = "0000000000000000".into();
        assert_eq!(
            plan_block_delete(source, &[stale]),
            Err(BlockPlanError::StaleUnit)
        );
        let mut wrong_range = id_of(source, 0);
        wrong_range.end += 1;
        assert_eq!(
            plan_block_delete(source, &[wrong_range]),
            Err(BlockPlanError::StaleUnit)
        );
    }

    #[test]
    fn frontmatter_is_never_moved_and_nothing_moves_above_it() {
        let source = "---\ntitle: T\n---\n\nBody one.\n\nBody two.\n";
        let body_two = id_of(source, at(source, "Body two"));
        let fm = id_of(source, 0);
        assert_eq!(
            plan_block_move(source, &[body_two.clone()], &MoveTarget::Before(fm.clone())),
            Err(BlockPlanError::ReadOnly)
        );
        assert_eq!(
            plan_block_move(source, &[fm.clone()], &MoveTarget::End),
            Err(BlockPlanError::ReadOnly)
        );
        assert_eq!(
            plan_block_delete(source, &[fm]),
            Err(BlockPlanError::ReadOnly)
        );
        let body_one = id_of(source, at(source, "Body one"));
        assert_eq!(
            move_to(source, &[body_one], None),
            "---\ntitle: T\n---\n\nBody two.\n\nBody one.\n"
        );
    }

    #[test]
    fn crlf_stays_crlf() {
        let source = "First.\r\n\r\nSecond.\r\n\r\nThird.\r\n";
        let second = id_of(source, at(source, "Second"));
        let out = move_to(source, &[second], None);
        assert_eq!(out, "First.\r\n\r\nThird.\r\n\r\nSecond.\r\n");
        assert!(!out.replace("\r\n", "").contains('\n'));
    }

    #[test]
    fn transform_each_kind_both_ways_keeps_inline_marks() {
        let content = "With **bold** and [[Link|label]] and %%note%% here.";
        let para = format!("{content}\n");
        let pid = id_of(&para, 0);
        let cases: Vec<(BlockKindTarget, String)> = vec![
            (BlockKindTarget::Heading(2), format!("## {content}\n")),
            (BlockKindTarget::BulletList, format!("- {content}\n")),
            (BlockKindTarget::NumberedList, format!("1. {content}\n")),
            (BlockKindTarget::Task, format!("- [ ] {content}\n")),
            (BlockKindTarget::Quote, format!("> {content}\n")),
            (BlockKindTarget::CodeFence, format!("```\n{content}\n```\n")),
        ];
        for (target, expected) in cases {
            let steps = plan_block_transform(&para, &pid, target).unwrap();
            let out = apply(&para, &steps);
            assert_eq!(out, expected, "target {target:?}");
            // Back to paragraph. A fence unwraps to its literal lines:
            // the fenced source is not expected to return to a paragraph
            // (its body would gain Markdown meaning), so skip it there.
            if target == BlockKindTarget::CodeFence {
                continue;
            }
            let nid = id_of(&out, 0);
            let back = plan_block_transform(&out, &nid, BlockKindTarget::Paragraph).unwrap();
            assert_eq!(apply(&out, &back), para, "back from {target:?}");
        }
    }

    #[test]
    fn transform_refuses_what_it_cannot_represent() {
        let table = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
        let tid = id_of(table, 0);
        assert_eq!(
            plan_block_transform(table, &tid, BlockKindTarget::Heading(1)),
            Err(BlockPlanError::Unsupported)
        );
        let para = "Text.\n";
        let pid = id_of(para, 0);
        assert_eq!(
            plan_block_transform(para, &pid, BlockKindTarget::Heading(7)),
            Err(BlockPlanError::InvalidLevel)
        );
        assert_eq!(
            plan_block_transform(para, &pid, BlockKindTarget::Heading(0)),
            Err(BlockPlanError::InvalidLevel)
        );
        let fence = "```rust\ncode\n```\n";
        let fid = id_of(fence, 0);
        assert_eq!(
            plan_block_transform(fence, &fid, BlockKindTarget::Heading(1)),
            Err(BlockPlanError::Unsupported)
        );
    }

    #[test]
    fn transform_task_keeps_checked_state_when_kind_unchanged() {
        let source = "- [x] Done **now**.\n";
        let id = id_of(source, 0);
        let steps = plan_block_transform(source, &id, BlockKindTarget::Paragraph).unwrap();
        assert_eq!(apply(source, &steps), "Done **now**.\n");
        let steps = plan_block_transform(source, &id, BlockKindTarget::Task).unwrap();
        assert!(steps.is_empty());
    }

    #[test]
    fn table_and_fence_move_as_whole_units() {
        let source = "Before.\n\n| A |\n| --- |\n| 1 |\n\nMiddle.\n";
        let table = id_of(source, at(source, "| A"));
        assert_eq!(
            move_to(source, &[table], None),
            "Before.\n\nMiddle.\n\n| A |\n| --- |\n| 1 |\n"
        );
        let fence = "Before.\n\n```rust\nfn f() {}\n```\n\nAfter.\n";
        let fid = id_of(fence, at(fence, "```rust"));
        assert_eq!(
            move_to(fence, &[fid], None),
            "Before.\n\nAfter.\n\n```rust\nfn f() {}\n```\n"
        );
    }

    #[test]
    fn bytes_outside_touched_blocks_are_unchanged_and_noop_moves_are_empty() {
        // Byte preservation outside the touched blocks, asserted byte for byte.
        let source = "# Head \u{feff}tail\n\nAlpha 😀 line.\n\nBravo.\n\nCharlie.\n";
        let bravo = id_of(source, at(source, "Bravo"));
        let patches_steps = plan_block_move(source, &[bravo.clone()], &MoveTarget::End).unwrap();
        let edited = apply(source, &patches_steps);
        let before = "# Head \u{feff}tail\n\nAlpha 😀 line.\n\n";
        assert!(edited.starts_with(before), "prefix changed: {edited:?}");
        assert!(edited.ends_with("Bravo.\n"), "suffix: {edited:?}");
        // No-op: already at the end, already before the next block.
        let charlie = id_of(source, at(source, "Charlie"));
        assert!(
            plan_block_move(source, &[charlie.clone()], &MoveTarget::End)
                .unwrap()
                .is_empty()
        );
        let alpha = id_of(source, at(source, "Alpha"));
        assert!(
            plan_block_move(source, &[alpha], &MoveTarget::Before(bravo.clone()))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn json_shape() {
        let source = "One.\n\nTwo.\n";
        let one = id_of(source, 0);
        let req = format!(
            "{{\"op\":\"delete\",\"units\":[{{\"start\":{},\"end\":{},\"hash\":\"{}\"}}]}}",
            one.start, one.end, one.hash
        );
        let out = plan_block_json(source, &req);
        assert!(out.starts_with("{\"steps\":["), "got {out}");
        assert_eq!(
            plan_block_json(source, "{\"op\":\"delete\",\"units\":[]}"),
            "{\"error\":\"empty_selection\"}"
        );
        assert_eq!(
            plan_block_json(source, "{}"),
            "{\"error\":\"invalid_request\"}"
        );
    }
}
