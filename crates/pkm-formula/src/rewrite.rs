//! Reference rewriting for structural edits: given a formula's parsed
//! tree and the edit that moves cells, produce the formula text that
//! keeps every reference pointing at the same cell (spreadsheet
//! semantics). See docs/table-formulas.md, "Rows inserted, deleted,
//! moved, or sorted".
//!
//! The rewrite is a byte edit inside the formula text: only the
//! characters of rewritten references change; every other byte of the
//! formula (spacing, letter case of untouched parts, string literals,
//! header references) is kept. The parser says where each reference
//! stands. A reference to a deleted row or column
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

use crate::ast::{CellRef, Corner, Written};
use crate::parser::{column_letters, references};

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
/// would buy nothing (documented). `$` stays where it is written: a
/// deleted or moved line moves a fixed reference too.
pub fn rewrite_formula(formula: &str, edit: AxisEdit, axis: Axis) -> String {
    rewrite(formula, None, edit, axis)
}

/// [`rewrite_formula`] for a formula of another sheet: only what it reads
/// of `sheet`, where the edit was made, follows.
pub fn rewrite_elsewhere(formula: &str, sheet: &str, edit: AxisEdit, axis: Axis) -> String {
    rewrite(formula, Some(sheet), edit, axis)
}

/// Cells dragged to another place of their sheet. Rows count from 1 with the
/// names, columns from 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MovedCells {
    pub top: u32,
    pub left: u32,
    pub bottom: u32,
    pub right: u32,
    /// How far they went.
    pub down: i64,
    pub across: i64,
    /// The sheet's last row: a whole column goes along only with all its cells.
    pub last_row: u32,
}

impl MovedCells {
    fn to(&self, cell: CellRef, columns: bool) -> Option<CellRef> {
        let within = (self.left..=self.right).contains(&cell.column)
            && if columns {
                self.top <= 2 && self.bottom >= self.last_row && self.down == 0
            } else {
                (self.top..=self.bottom).contains(&cell.row)
            };
        let moved = |at: u32, by: i64| u32::try_from(i64::from(at) + by).ok();
        within.then_some(CellRef {
            column: moved(cell.column, self.across)?,
            row: if columns {
                cell.row
            } else {
                moved(cell.row, self.down)?
            },
        })
    }

    fn reference(&self, written: &Written) -> Option<String> {
        let text = |corner, new| {
            if written.columns {
                column_text(corner, new)
            } else {
                corner_text(corner, new)
            }
        };
        let first = text(written.first, self.to(written.first.cell, written.columns)?);
        Some(match written.last {
            Some(last) => {
                let new = self.to(last.cell, written.columns)?;
                format!("{first}:{}", text(last, new))
            }
            None => first,
        })
    }
}

/// A formula that reads `sheet` by name, after cells were dragged there: a
/// reference follows when all it reads went along.
pub fn rewrite_dragged(formula: &str, sheet: &str, moved: &MovedCells) -> String {
    rewrite_with(formula, Some(sheet), |written| moved.reference(written))
}

fn rewrite(formula: &str, sheet: Option<&str>, edit: AxisEdit, axis: Axis) -> String {
    let ctx = Ctx { edit, axis };
    rewrite_with(formula, sheet, |written| ctx.reference(written))
}

fn rewrite_with(
    formula: &str,
    sheet: Option<&str>,
    reference: impl Fn(&Written) -> Option<String>,
) -> String {
    let sheet = sheet.map(str::to_lowercase);
    let mut out = String::with_capacity(formula.len());
    let mut at = 0;
    for written in references(formula).unwrap_or_default() {
        if written.sheet.as_ref().map(|name| name.to_lowercase()) != sheet {
            continue;
        }
        let Some(text) = reference(&written) else {
            continue;
        };
        out.push_str(&formula[at..written.start]);
        out.push_str(&styled_like(&formula[written.start..written.end], &text));
        at = written.end;
    }
    out.push_str(&formula[at..]);
    out
}

struct Ctx<'a> {
    edit: AxisEdit<'a>,
    axis: Axis,
}

impl Ctx<'_> {
    /// The reference's text after the edit; None when it stays as written.
    fn reference(&self, written: &Written) -> Option<String> {
        let first = written.first;
        let Some(last) = written.last else {
            return match self.cell_new(first.cell) {
                Some(new) if new == first.cell => None,
                Some(new) => Some(corner_text(first, new)),
                None => Some(REF.to_owned()),
            };
        };
        let moved = if written.columns {
            if self.axis == Axis::Row {
                return None;
            }
            self.columns(first.cell, last.cell)
        } else {
            self.range(first.cell, last.cell)
        };
        let (a, b) = match moved {
            Moved::Stays => return None,
            Moved::Gone => return Some(REF.to_owned()),
            Moved::To(a, b) if (a, b) == (first.cell, last.cell) => return None,
            Moved::To(a, b) => (a, b),
        };
        Some(if written.columns {
            format!("{}:{}", column_text(first, a), column_text(last, b))
        } else {
            format!("{}:{}", corner_text(first, a), corner_text(last, b))
        })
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

    fn range(&self, a: CellRef, b: CellRef) -> Moved {
        // Corners as written; the evaluator normalizes. Each corner's
        // axis coordinate is remapped; the lower/upper roles follow
        // the written order's normalized min/max.
        let (a_coord, b_coord) = (self.axis_coord(a), self.axis_coord(b));
        // A corner in the header row never moves under a row edit.
        if self.axis == Axis::Row && (a.row == 1 || b.row == 1) {
            let under = if a.row == 1 { b } else { a };
            if under.row == 1 {
                return Moved::Stays;
            }
            let hi = CellRef {
                row: self.under_header(under.row - 2),
                ..under
            };
            return if a.row == 1 {
                Moved::To(a, hi)
            } else {
                Moved::To(hi, b)
            };
        }
        match self.range_axis(a_coord.min(b_coord), a_coord.max(b_coord)) {
            RangeOutcome::Unchanged => Moved::Stays,
            RangeOutcome::Ref => Moved::Gone,
            // Rebuilt in the order written.
            RangeOutcome::New(lo, hi) if a_coord <= b_coord => {
                Moved::To(self.with_axis(a, lo), self.with_axis(b, hi))
            }
            RangeOutcome::New(lo, hi) => Moved::To(self.with_axis(a, hi), self.with_axis(b, lo)),
        }
    }

    fn columns(&self, a: CellRef, b: CellRef) -> Moved {
        match self.range_axis(a.column.min(b.column), a.column.max(b.column)) {
            RangeOutcome::Unchanged => Moved::Stays,
            RangeOutcome::Ref => Moved::Gone,
            RangeOutcome::New(lo, hi) if a.column <= b.column => {
                Moved::To(self.with_axis(a, lo), self.with_axis(b, hi))
            }
            RangeOutcome::New(lo, hi) => Moved::To(self.with_axis(a, hi), self.with_axis(b, lo)),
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
}

/// Where the corners of a range land.
enum Moved {
    Stays,
    Gone,
    To(CellRef, CellRef),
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

fn dollar(fixed: bool) -> &'static str {
    if fixed { "$" } else { "" }
}

/// `$B$2` for the corner's new place, with `$` where it was written.
fn corner_text(corner: Corner, new: CellRef) -> String {
    let row = dollar(corner.fixed_row);
    format!("{}{row}{}", column_text(corner, new), new.row)
}

fn column_text(corner: Corner, new: CellRef) -> String {
    let fixed = dollar(corner.fixed_column);
    format!("{fixed}{}", column_letters(new.column))
}

/// Keeps an all-lowercase reference lower-case; anything else upper.
fn styled_like(old: &str, new: &str) -> String {
    let has_lower = old.bytes().any(|b| b.is_ascii_lowercase());
    let has_upper = old.bytes().any(|b| b.is_ascii_uppercase());
    if has_lower && !has_upper && new != REF {
        new.to_lowercase()
    } else {
        new.to_owned()
    }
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
    fn dollars_stay_and_still_follow_their_cell() {
        let row = |edit, text: &str| rewrite_formula(text, edit, Axis::Row);
        assert_eq!(row(AxisEdit::Insert(0), "$A$2*B$2+$C2"), "$A$3*B$3+$C3");
        assert_eq!(row(AxisEdit::Insert(1), "SUM(B$2:B$4)"), "SUM(B$2:B$5)");
        assert_eq!(row(AxisEdit::Delete(0), "$A$2"), "#REF!");
        assert_eq!(
            rewrite_formula("SUM($B:$D)+$a1", AxisEdit::Insert(0), Axis::Column),
            "SUM($C:$E)+$b1"
        );
        // The same cell twice, once in a range.
        assert_eq!(
            row(AxisEdit::Insert(0), "SUM(A2:A3)+A2+A3"),
            "SUM(A3:A4)+A3+A4"
        );
    }

    #[test]
    fn another_sheets_formulas_follow_only_that_sheet() {
        let follow =
            |text: &str| rewrite_elsewhere(text, "My costs", AxisEdit::Insert(0), Axis::Row);
        assert_eq!(
            follow("SUM('My costs'!B2:B$3)+B2+'my costs'!C4"),
            "SUM('My costs'!B3:B$4)+B2+'my costs'!C5"
        );
        assert_eq!(follow("Other!B2+[@Qty]"), "Other!B2+[@Qty]");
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
