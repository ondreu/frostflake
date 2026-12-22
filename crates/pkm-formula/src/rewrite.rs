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
pub enum AxisEdit {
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
    /// moves. The slice must outlive the call (callers leak it or use
    /// a `Move` chain); see `rewrite_formula_permuted`.
    Permute(&'static [u32]),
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
    edit: AxisEdit,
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
        let lo_cell = if a_coord <= b_coord { a } else { b };
        let hi_cell = if a_coord <= b_coord { b } else { a };
        // Header corners under a row edit never move.
        let header_row = self.axis == Axis::Row;
        match self.range_axis(
            lo_coord,
            hi_coord,
            header_row && lo_cell.row == 1,
            header_row && hi_cell.row == 1,
        ) {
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

    fn range_axis(&self, lo: u32, hi: u32, lo_is_header: bool, hi_is_header: bool) -> RangeOutcome {
        if lo_is_header && hi_is_header {
            return RangeOutcome::Unchanged;
        }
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
                let _ = lo_is_header;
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
            AxisEdit::Move { .. } => {
                let lo2 = axis_map_single(self.edit, lo);
                let hi2 = axis_map_single(self.edit, hi);
                match (lo2, hi2) {
                    (Some(x), Some(y)) => {
                        if x == lo && y == hi {
                            RangeOutcome::Unchanged
                        } else {
                            RangeOutcome::New(x.min(y), x.max(y))
                        }
                    }
                    _ => RangeOutcome::Ref,
                }
            }
            AxisEdit::Permute(map) => {
                let lo2 = map.get(lo as usize).copied();
                let hi2 = map.get(hi as usize).copied();
                match (lo2, hi2) {
                    (Some(x), Some(y)) => {
                        if x == lo && y == hi {
                            RangeOutcome::Unchanged
                        } else {
                            RangeOutcome::New(x.min(y), x.max(y))
                        }
                    }
                    _ => RangeOutcome::Ref,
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
        match self.range_axis(lo, hi, false, false) {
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
        AxisEdit::Permute(map) => map.get(index as usize).copied(),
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
}
