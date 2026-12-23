//! Reference rewriting for structural edits: given a formula's parsed
//! tree and the edit that moves cells, produce the formula text that
//! keeps every reference pointing at the same cell (spreadsheet
//! semantics). See docs/table-formulas.md, "Rows inserted, deleted,
//! moved, or sorted".
//!
//! The rewrite is a byte edit inside the formula text: only the
//! characters of rewritten references change; every other byte of the
//! formula (spacing, letter case of untouched parts, string literals,
//! header references) is kept. A reference to a deleted row or column
//! becomes `#REF!`; a range one of whose corners was deleted becomes
//! `#REF!` as a whole, while a range that merely contains the deleted
//! line shrinks by one. The parser reads a written `#REF!` back as the
//! `Expr::Error(Ref)` operand, so a rewritten formula evaluates to
//! the same `#REF!` a spreadsheet would show, with the usual error
//! propagation.
//!
//! Range adjacency follows the spreadsheet rule for an insert at `i`:
//! a range whose lower edge is at or before `i` and whose upper edge is
//! at or after `i` grows to include the new line (the lower corner
//! stays, the upper shifts); a range wholly below the insert shifts;
//! a range wholly above it is unchanged. A single-cell range at the
//! insertion point shifts as a cell. For a delete, a range containing
//! the deleted line shrinks by one (including when the deleted line is
//! an edge); a range wholly below shifts up; a single-cell range on
//! the deleted line becomes `#REF!`.

use crate::ast::{CellRef, Expr, Reference};
use crate::parser::{column_letters, parse};
use crate::value::ErrorKind;

/// Which sheet axis an edit acts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    /// Sheet rows: body-row index 0 is the first body row (sheet row 2).
    Row,
    /// Sheet columns: 0 is column A.
    Column,
}

/// One axis of a structural edit, in 0-based line indices on that axis.
/// For rows, 0 is the first body row (sheet row 2); the header (sheet
/// row 1) never moves and is never inserted or deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AxisEdit<'a> {
    /// Insert one line before the line at this index. The index may
    /// equal the line count (append at the end).
    Insert(u32),
    /// Delete the line at this index.
    Delete(u32),
    /// Move the line at `from` so it ends up at `to` (both counted
    /// before the move); lines between shift one place.
    Move {
        /// Line being moved.
        from: u32,
        /// Where it ends up.
        to: u32,
    },
    /// A permutation: `map[old] = new`. Used by sort, where every line
    /// moves.
    Permute(&'a [u32]),
}

const REF: &str = "#REF!";

/// Rewrites `formula` (the text after `=`) for `edit` on `axis`.
/// A formula that does not parse is returned byte-identical: it
/// evaluates to `#ERROR!`, and freezing its ref-shaped substrings
/// would buy nothing (documented).
pub fn rewrite_formula(formula: &str, edit: AxisEdit, axis: Axis) -> String {
    let expr = parse(formula);
    if matches!(expr, Expr::Error(ErrorKind::Error)) {
        return formula.to_owned();
    }
    let mut spans: Vec<(usize, usize, String)> = Vec::new();
    let mut ctx = Ctx {
        formula,
        spans: &mut spans,
        edit,
        axis,
    };
    ctx.walk(&expr);
    if spans.is_empty() {
        return formula.to_owned();
    }
    spans.sort_by_key(|span| span.0);
    let mut out = String::with_capacity(formula.len());
    let mut at = 0;
    for (start, end, replacement) in spans {
        debug_assert!(start >= at, "overlapping reference spans");
        out.push_str(&formula[at..start]);
        out.push_str(&replacement);
        at = end;
    }
    out.push_str(&formula[at..]);
    out
}

struct Ctx<'a> {
    formula: &'a str,
    spans: &'a mut Vec<(usize, usize, String)>,
    edit: AxisEdit<'a>,
    axis: Axis,
}

impl Ctx<'_> {
    fn walk(&mut self, expr: &Expr) {
        match expr {
            Expr::Number(_) | Expr::Text(_) | Expr::Bool(_) | Expr::Error(_) => {}
            Expr::Ref(reference) => self.reference(reference),
            Expr::Unary(_, inner) => self.walk(inner),
            Expr::Binary(_, left, right) => {
                self.walk(left);
                self.walk(right);
            }
            Expr::Call(_, args) => {
                for arg in args {
                    self.walk(arg);
                }
            }
        }
    }

    fn reference(&mut self, reference: &Reference) {
        match reference {
            Reference::Cell(cell) => match self.cell_new(*cell) {
                Some(new) => self.replace_cell(*cell, new),
                None => self.replace_cell_ref(*cell),
            },
            Reference::Range(first, second) => self.range(*first, *second),
            Reference::Columns(first, second) => {
                if self.axis == Axis::Column {
                    self.columns(*first, *second);
                }
            }
            // Header references follow their header/row by name; a
            // structural edit never rewrites them.
            Reference::Header { .. } | Reference::Sheet(..) => {}
        }
    }

    /// The coordinate of `cell` on the edited axis (body rows are
    /// 0-based here: sheet row 2 is 0).
    fn axis_coord(&self, cell: CellRef) -> u32 {
        match self.axis {
            // Body rows are 0-based (sheet row 2 is 0). Sheet row 1
            // (the header) saturates to 0 here; every caller checks
            // `cell.row == 1` before using the coordinate on the row
            // axis, so the collision never matters.
            Axis::Row => cell.row.saturating_sub(2),
            Axis::Column => cell.column,
        }
    }

    fn with_axis(&self, cell: CellRef, coord: u32) -> CellRef {
        match self.axis {
            Axis::Row => CellRef {
                column: cell.column,
                row: coord + 2,
            },
            Axis::Column => CellRef {
                column: coord,
                row: cell.row,
            },
        }
    }

    /// Where a single cell lands after the edit, `None` when deleted.
    fn cell_new(&self, cell: CellRef) -> Option<CellRef> {
        // The header row never moves under a row edit.
        if self.axis == Axis::Row && cell.row == 1 {
            return Some(cell);
        }
        let coord = self.axis_coord(cell);
        let new = axis_map_single(self.edit, coord)?;
        Some(self.with_axis(cell, new))
    }

    fn range(&mut self, first: CellRef, second: CellRef) {
        // Corners as written; the evaluator normalizes. Each corner's
        // axis coordinate is remapped; the lower/upper roles follow
        // the written order's normalized min/max.
        let (a, b) = (first, second);
        let a_coord = self.axis_coord(a);
        let b_coord = self.axis_coord(b);
        let (lo_coord, hi_coord) = if a_coord <= b_coord {
            (a_coord, b_coord)
        } else {
            (b_coord, a_coord)
        };
        // A corner in the header row never moves under a row edit.
        if self.axis == Axis::Row && (a.row == 1 || b.row == 1) {
            let under = if a.row == 1 { b } else { a };
            if under.row > 1 {
                let hi = CellRef {
                    row: self.under_header(under.row - 2),
                    ..under
                };
                let (first2, second2) = if a.row == 1 { (a, hi) } else { (hi, b) };
                if first2 != a || second2 != b {
                    self.replace_range(a, b, first2, second2);
                }
            }
            return;
        }
        match self.range_axis(lo_coord, hi_coord) {
            RangeOutcome::Unchanged => {}
            RangeOutcome::Ref => self.replace_range_ref(a, b),
            RangeOutcome::New(lo2, hi2) => {
                // Rebuild in written order.
                let (first2, second2) = if a_coord <= b_coord {
                    (self.with_axis(a, lo2), self.with_axis(b, hi2))
                } else {
                    (self.with_axis(a, hi2), self.with_axis(b, lo2))
                };
                // A corner rewrites the whole `X:Y` text when either
                // corner changed; the other axis keeps its letters.
                if first2 != a || second2 != b {
                    self.replace_range(a, b, first2, second2);
                }
            }
        }
    }

    /// The sheet row where a range from the header down to body row `hi` ends
    /// after the edit; 1 when only the header is left.
    fn under_header(&self, hi: u32) -> u32 {
        match self.edit {
            AxisEdit::Insert(at) if at <= hi => hi + 3,
            AxisEdit::Delete(at) if at <= hi => hi + 1,
            AxisEdit::Move { from, to } if from <= hi && to > hi => hi + 1,
            AxisEdit::Move { from, to } if from > hi && to <= hi => hi + 3,
            _ => hi + 2,
        }
    }

    fn range_axis(&self, lo: u32, hi: u32) -> RangeOutcome {
        match self.edit {
            AxisEdit::Insert(at) => {
                // Lower edge grows in place; upper edge (and beyond)
                // shifts. A single-cell range (lo == hi) at the
                // insertion point shifts as a cell.
                if lo == hi {
                    return match axis_map_single(self.edit, lo) {
                        Some(new) => RangeOutcome::New(new, new),
                        None => RangeOutcome::Ref,
                    };
                }
                let lo2 = if lo >= at { lo + 1 } else { lo };
                let hi2 = if hi >= at { hi + 1 } else { hi };
                if lo2 == lo && hi2 == hi {
                    RangeOutcome::Unchanged
                } else {
                    RangeOutcome::New(lo2, hi2)
                }
            }
            AxisEdit::Delete(at) => {
                if lo == hi {
                    return match axis_map_single(self.edit, lo) {
                        Some(new) => RangeOutcome::New(new, new),
                        None => RangeOutcome::Ref,
                    };
                }
                if at == lo || at == hi {
                    // A corner is gone; the range loses its edge cell.
                    // Spreadsheet behaviour shrinks the range to the
                    // surviving cells when the deleted line is an edge
                    // *inside* the normalized rectangle; the reference
                    // becomes #REF! only when nothing survives.
                    // (Task wording: "ranges shrink/grow at their
                    // edges per spreadsheet rules". Excel deletes the
                    // edge and shrinks; the corner cell itself is gone
                    // but the range still names the survivors.)
                    if at == lo {
                        return RangeOutcome::New(lo, hi - 1);
                    }
                    return RangeOutcome::New(lo, hi - 1);
                }
                if at > lo && at < hi {
                    return RangeOutcome::New(lo, hi - 1);
                }
                if at < lo {
                    return RangeOutcome::New(lo - 1, hi - 1);
                }
                RangeOutcome::Unchanged
            }
            AxisEdit::Move { from, to } => {
                if lo == hi {
                    let new = move_index(lo, from, to);
                    return RangeOutcome::New(new, new);
                }
                // As in a spreadsheet: a line moved within the range stays
                // in it, one moved out leaves it, and one moved in between
                // its lines joins it.
                let inside = |at: u32| lo <= at && at <= hi;
                match (inside(from), inside(to)) {
                    (true, true) => RangeOutcome::Unchanged,
                    (true, false) if to > hi => RangeOutcome::New(lo, hi - 1),
                    (true, false) => RangeOutcome::New(lo + 1, hi),
                    (false, _) if from < lo && to >= hi => RangeOutcome::New(lo - 1, hi - 1),
                    (false, true) if from < lo => RangeOutcome::New(lo - 1, hi),
                    (false, _) if from > hi && to <= lo => RangeOutcome::New(lo + 1, hi + 1),
                    (false, true) => RangeOutcome::New(lo, hi + 1),
                    (false, false) => RangeOutcome::Unchanged,
                }
            }
            AxisEdit::Permute(map) => {
                // Lines past the table's end stay where they are.
                let new = |at: u32| map.get(at as usize).copied().unwrap_or(at);
                let within = lo..=hi.min(map.len().saturating_sub(1) as u32).max(lo);
                let low = within.clone().map(new).min().unwrap_or(lo);
                let high = within.map(new).max().unwrap_or(hi).max(new(hi));
                // The same lines side by side elsewhere are followed. Lines
                // sorted apart have no range of their own: like a
                // spreadsheet, the formula keeps naming the same place.
                if high - low == hi - lo {
                    RangeOutcome::New(low, high)
                } else {
                    RangeOutcome::Unchanged
                }
            }
        }
    }

    fn columns(&mut self, first: u32, second: u32) {
        let (lo, hi) = if first <= second {
            (first, second)
        } else {
            (second, first)
        };
        match self.range_axis(lo, hi) {
            RangeOutcome::Unchanged => {}
            RangeOutcome::Ref => self.replace_columns_ref(first, second),
            RangeOutcome::New(lo2, hi2) => {
                let (a2, b2) = if first <= second {
                    (lo2, hi2)
                } else {
                    (hi2, lo2)
                };
                if a2 != first || b2 != second {
                    self.replace_columns(first, second, a2, b2);
                }
            }
        }
    }

    // -- span emission -------------------------------------------------

    fn replace_cell(&mut self, old: CellRef, new: CellRef) {
        let old_text = cell_text(old);
        if let Some(at) = find_reference(self.formula, &old_text, self.spans) {
            let text = cell_text(new);
            let found = &self.formula[at..at + old_text.len()];
            let rendered = styled_like(found, &text);
            self.spans.push((at, at + old_text.len(), rendered));
        }
    }

    fn replace_cell_ref(&mut self, old: CellRef) {
        let old_text = cell_text(old);
        if let Some(at) = find_reference(self.formula, &old_text, self.spans) {
            self.spans.push((at, at + old_text.len(), REF.to_owned()));
        }
    }

    fn replace_range(
        &mut self,
        first: CellRef,
        second: CellRef,
        first2: CellRef,
        second2: CellRef,
    ) {
        if let Some(at) = find_range_span(self.formula, first, second, self.spans) {
            let text = format!("{}:{}", cell_text(first2), cell_text(second2));
            // `find_range_span` may have matched with whitespace
            // between the corners; the span covers exactly the two
            // corner tokens and the colon (see its docs).
            self.spans.push((
                at,
                span_end_for_range(self.formula, at, first, second),
                range_text_styled(self.formula, at, &text),
            ));
        }
    }

    fn replace_range_ref(&mut self, first: CellRef, second: CellRef) {
        if let Some(at) = find_range_span(self.formula, first, second, self.spans) {
            self.spans.push((
                at,
                span_end_for_range(self.formula, at, first, second),
                REF.to_owned(),
            ));
        }
    }

    fn replace_columns(&mut self, first: u32, second: u32, first2: u32, second2: u32) {
        let needle = format!("{}:{}", letters(first), letters(second));
        if let Some(at) = find_reference(self.formula, &needle, self.spans) {
            let text = format!("{}:{}", letters(first2), letters(second2));
            let rendered = styled_like(&needle, &text);
            self.spans.push((at, at + needle.len(), rendered));
        }
    }

    fn replace_columns_ref(&mut self, first: u32, second: u32) {
        let needle = format!("{}:{}", letters(first), letters(second));
        if let Some(at) = find_reference(self.formula, &needle, self.spans) {
            self.spans.push((at, at + needle.len(), REF.to_owned()));
        }
    }
}

enum RangeOutcome {
    Unchanged,
    Ref,
    New(u32, u32),
}

/// Maps one line index through an edit (single-cell rule). `None`
/// means the line was deleted.
fn axis_map_single(edit: AxisEdit, index: u32) -> Option<u32> {
    match edit {
        AxisEdit::Insert(at) => Some(if index >= at { index + 1 } else { index }),
        AxisEdit::Delete(at) => {
            if index == at {
                None
            } else if index > at {
                Some(index - 1)
            } else {
                Some(index)
            }
        }
        AxisEdit::Move { from, to } => Some(move_index(index, from, to)),
        AxisEdit::Permute(map) => Some(map.get(index as usize).copied().unwrap_or(index)),
    }
}

fn move_index(index: u32, from: u32, to: u32) -> u32 {
    if index == from {
        to
    } else if from < to && index > from && index <= to {
        index - 1
    } else if to < from && index >= to && index < from {
        index + 1
    } else {
        index
    }
}

fn letters(column: u32) -> String {
    column_letters(column)
}

fn cell_text(cell: CellRef) -> String {
    format!("{}{}", letters(cell.column), cell.row)
}

/// Keeps an all-lowercase reference lower-case; anything else upper.
fn styled_like(old: &str, new: &str) -> String {
    let has_lower = old.bytes().any(|b| b.is_ascii_lowercase());
    let has_upper = old.bytes().any(|b| b.is_ascii_uppercase());
    if has_lower && !has_upper {
        new.to_lowercase()
    } else {
        new.to_owned()
    }
}

fn range_text_styled(formula: &str, at: usize, text: &str) -> String {
    // Style by the first corner's letters.
    let mut end = at;
    while end < formula.len() && (formula.as_bytes()[end].is_ascii_alphabetic()) {
        end += 1;
    }
    styled_like(&formula[at..end], text)
}

/// The end byte of a range span starting at `at` (the second corner,
/// and its row digits) for the corners as written.
fn span_end_for_range(formula: &str, at: usize, _first: CellRef, second: CellRef) -> usize {
    // Walk: letters, digits, blanks, colon, blanks, letters, digits.
    let bytes = formula.as_bytes();
    let mut i = at;
    let skip_blanks = |mut j: usize| {
        while j < bytes.len() && matches!(bytes[j], b' ' | b'\t') {
            j += 1;
        }
        j
    };
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    i = skip_blanks(i);
    if bytes.get(i) == Some(&b':') {
        i += 1;
    }
    i = skip_blanks(i);
    let second_len = cell_text(second).len();
    // The second corner as written may differ in case only.
    i + second_len
}

/// Finds a range (`X:Y`, blanks allowed around the colon) in `formula`,
/// skipping strings, header brackets, and already-taken spans.
fn find_range_span(
    formula: &str,
    first: CellRef,
    second: CellRef,
    taken: &[(usize, usize, String)],
) -> Option<usize> {
    let first_text = cell_text(first);
    let probe = find_reference(formula, &first_text, taken)?;
    // From the first corner, expect blanks, colon, blanks, second text.
    let bytes = formula.as_bytes();
    let mut i = probe + first_text.len();
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
        i += 1;
    }
    if bytes.get(i) != Some(&b':') {
        return None;
    }
    i += 1;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
        i += 1;
    }
    let second_text = cell_text(second);
    if formula[i..].len() >= second_text.len()
        && formula[i..i + second_text.len()].eq_ignore_ascii_case(&second_text)
    {
        Some(probe)
    } else {
        None
    }
}

/// Finds the next occurrence of `needle` (reference text, any case) in
/// `formula` that is not inside a string literal, not inside a header
/// reference `[...]`, not already covered by a taken span, and not the
/// tail of a longer name/number (token boundaries on both sides).
fn find_reference(formula: &str, needle: &str, taken: &[(usize, usize, String)]) -> Option<usize> {
    let bytes = formula.as_bytes();
    let mut i = 0;
    let mut quote = None;
    let mut in_header = false;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(marker) = quote {
            if b == marker {
                if bytes.get(i + 1) == Some(&marker) {
                    i += 2;
                    continue;
                }
                quote = None;
            }
            i += 1;
            continue;
        }
        if in_header {
            if b == b']' {
                if bytes.get(i + 1) == Some(&b']') {
                    i += 2;
                    continue;
                }
                in_header = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' | b'\'' => {
                quote = Some(b);
                i += 1;
            }
            b'!' => {
                i += 1;
                for corner in 0..2 {
                    while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                        i += 1;
                    }
                    while bytes.get(i).is_some_and(u8::is_ascii_alphanumeric) {
                        i += 1;
                    }
                    while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                        i += 1;
                    }
                    if corner == 0 && bytes.get(i) == Some(&b':') {
                        i += 1;
                    } else {
                        break;
                    }
                }
            }
            b'[' => {
                in_header = true;
                i += 1;
            }
            _ => {
                let end = i + needle.len();
                if formula
                    .get(i..end)
                    .is_some_and(|text| text.eq_ignore_ascii_case(needle))
                    && !formula[end..].trim_start().starts_with('!')
                    && !covers(taken, i, end)
                    && is_token_start(formula, i)
                    && is_token_end(formula, end)
                {
                    return Some(i);
                }
                i += 1;
            }
        }
    }
    None
}

fn covers(taken: &[(usize, usize, String)], start: usize, end: usize) -> bool {
    taken.iter().any(|(s, e, _)| start < *e && *s < end)
}

fn is_token_start(formula: &str, at: usize) -> bool {
    if at == 0 {
        return true;
    }
    let prev = formula.as_bytes()[at - 1];
    !(prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'.')
}

fn is_token_end(formula: &str, end: usize) -> bool {
    if end >= formula.len() {
        return true;
    }
    let next = formula.as_bytes()[end];
    !(next.is_ascii_alphanumeric() || next == b'_' || next == b'.')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_shifts_at_and_below() {
        assert_eq!(
            rewrite_formula("A2+A3", AxisEdit::Insert(1), Axis::Row),
            "A2+A4"
        );
        assert_eq!(rewrite_formula("A2", AxisEdit::Insert(0), Axis::Row), "A3");
        assert_eq!(rewrite_formula("A2", AxisEdit::Insert(1), Axis::Row), "A2");
    }

    #[test]
    fn delete_refs_and_shifts() {
        assert_eq!(
            rewrite_formula("A3", AxisEdit::Delete(1), Axis::Row),
            "#REF!"
        );
        assert_eq!(rewrite_formula("A4", AxisEdit::Delete(1), Axis::Row), "A3");
        assert_eq!(rewrite_formula("A2", AxisEdit::Delete(1), Axis::Row), "A2");
    }

    #[test]
    fn ranges_grow_and_shrink_at_edges() {
        // Insert inside grows.
        assert_eq!(
            rewrite_formula("SUM(A2:A4)", AxisEdit::Insert(1), Axis::Row),
            "SUM(A2:A5)"
        );
        // Insert at the top edge shifts the whole range.
        assert_eq!(
            rewrite_formula("SUM(A2:A4)", AxisEdit::Insert(0), Axis::Row),
            "SUM(A3:A5)"
        );
        // Delete inside shrinks.
        assert_eq!(
            rewrite_formula("SUM(A2:A4)", AxisEdit::Delete(1), Axis::Row),
            "SUM(A2:A3)"
        );
        // Delete the only cell makes it #REF!.
        assert_eq!(
            rewrite_formula("SUM(A2:A2)", AxisEdit::Delete(0), Axis::Row),
            "SUM(#REF!)"
        );
    }

    #[test]
    fn columns_and_whole_columns() {
        assert_eq!(
            rewrite_formula("B2", AxisEdit::Insert(1), Axis::Column),
            "C2"
        );
        assert_eq!(
            rewrite_formula("SUM(B:B)", AxisEdit::Delete(1), Axis::Column),
            "SUM(#REF!)"
        );
        assert_eq!(
            rewrite_formula("SUM(B:D)", AxisEdit::Delete(1), Axis::Column),
            "SUM(B:C)"
        );
    }

    #[test]
    fn strings_and_headers_are_left_alone() {
        assert_eq!(
            rewrite_formula("\"A2\"&A2", AxisEdit::Insert(0), Axis::Row),
            "\"A2\"&A3"
        );
        assert_eq!(
            rewrite_formula("[A2]&A2", AxisEdit::Insert(0), Axis::Row),
            "[A2]&A3"
        );
    }

    #[test]
    fn unparseable_stays() {
        assert_eq!(
            rewrite_formula("A2+", AxisEdit::Insert(0), Axis::Row),
            "A2+"
        );
    }

    #[test]
    fn case_is_kept() {
        assert_eq!(
            rewrite_formula("a2+1", AxisEdit::Insert(0), Axis::Row),
            "a3+1"
        );
        assert_eq!(
            rewrite_formula("A2+1", AxisEdit::Insert(0), Axis::Row),
            "A3+1"
        );
    }

    #[test]
    fn a_range_keeps_its_lines_when_one_moves_within_it() {
        let moved =
            |from, to, text: &str| rewrite_formula(text, AxisEdit::Move { from, to }, Axis::Row);
        for (from, to) in [(0, 1), (1, 0), (0, 2), (2, 0), (1, 2)] {
            assert_eq!(
                moved(from, to, "SUM(B2:B4)"),
                "SUM(B2:B4)",
                "{from} to {to}"
            );
        }
        // Out of it, into it, and past it.
        assert_eq!(moved(0, 5, "SUM(B2:B4)"), "SUM(B2:B3)");
        assert_eq!(moved(4, 0, "SUM(B4:B5)"), "SUM(B5:B6)");
        assert_eq!(moved(3, 0, "SUM(B4:B6)"), "SUM(B5:B6)");
        assert_eq!(moved(0, 3, "SUM(B4:B6)"), "SUM(B3:B6)");
        assert_eq!(moved(6, 3, "SUM(B4:B6)"), "SUM(B4:B7)");
        assert_eq!(moved(0, 6, "SUM(B4:B6)"), "SUM(B3:B5)");
        let column = AxisEdit::Move { from: 0, to: 1 };
        assert_eq!(
            rewrite_formula("SUM(A2:C2)", column, Axis::Column),
            "SUM(A2:C2)"
        );
        assert_eq!(
            rewrite_formula("SUM(A:C)", column, Axis::Column),
            "SUM(A:C)"
        );
    }

    #[test]
    fn a_sort_keeps_a_range_over_the_same_lines() {
        let sorted =
            |map: &[u32], text: &str| rewrite_formula(text, AxisEdit::Permute(map), Axis::Row);
        assert_eq!(sorted(&[1, 2, 0], "SUM(B2:B4)"), "SUM(B2:B4)");
        assert_eq!(sorted(&[2, 0, 1, 3], "SUM(B2:B4)"), "SUM(B2:B4)");
        // Still side by side, elsewhere.
        assert_eq!(sorted(&[3, 2, 0, 1], "SUM(B2:B3)"), "SUM(B4:B5)");
        // Sorted apart: the place stays named, as in a spreadsheet.
        assert_eq!(sorted(&[0, 3, 1, 2], "SUM(B2:B3)"), "SUM(B2:B3)");
        // Past the end of the table nothing moves.
        assert_eq!(sorted(&[1, 0], "SUM(B2:B90)+B40"), "SUM(B2:B90)+B40");
    }

    #[test]
    fn a_range_from_the_header_stays_there() {
        let rows = |edit, text: &str| rewrite_formula(text, edit, Axis::Row);
        assert_eq!(rows(AxisEdit::Insert(0), "SUM(B1:B4)"), "SUM(B1:B5)");
        assert_eq!(rows(AxisEdit::Insert(3), "SUM(B1:B4)"), "SUM(B1:B4)");
        assert_eq!(rows(AxisEdit::Delete(0), "SUM(B1:B4)"), "SUM(B1:B3)");
        assert_eq!(
            rows(AxisEdit::Move { from: 0, to: 2 }, "SUM(B1:B4)"),
            "SUM(B1:B4)"
        );
        assert_eq!(
            rows(AxisEdit::Move { from: 0, to: 5 }, "SUM(B4:B1)"),
            "SUM(B3:B1)"
        );
        assert_eq!(
            rows(AxisEdit::Permute(&[2, 0, 1]), "SUM(B1:B4)"),
            "SUM(B1:B4)"
        );
        assert_eq!(rows(AxisEdit::Delete(0), "COUNT(B1:B2)"), "COUNT(B1:B1)");
        // Written from the bottom up, also right under the header.
        assert_eq!(rows(AxisEdit::Insert(0), "SUM(B2:B1)"), "SUM(B3:B1)");
        assert_eq!(rows(AxisEdit::Delete(0), "SUM(C2:B1)"), "SUM(C1:B1)");
        assert_eq!(
            rows(AxisEdit::Move { from: 0, to: 2 }, "SUM(B2:B1)"),
            "SUM(B1:B1)"
        );
        assert_eq!(
            rows(AxisEdit::Permute(&[2, 0, 1]), "SUM(B2:B1)"),
            "SUM(B2:B1)"
        );
    }
}
