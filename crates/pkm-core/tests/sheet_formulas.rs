//! CSV sheet formulas: computed values are display-only; the CSV keeps the
//! formula text. Red-first tests for the shared core (see docs/table-formulas.md).

use pkm_core::sheet::{cell_edit_json, recalculate_sheet, sheet_formulas_json};

#[test]
fn sheet_formula_values_are_computed_without_writing_the_csv() {
    let source = "Qty,Price,Total\n2,3,=A2*B2\n4,5,=A3*B3\n";
    let values = recalculate_sheet(source).unwrap();
    assert_eq!(values[1][2].as_deref(), Some("6"));
    assert_eq!(values[2][2].as_deref(), Some("20"));
    // Plain cells never get a computed value.
    assert_eq!(values[0][0], None);

    let output: serde_json::Value = serde_json::from_str(&sheet_formulas_json(source)).unwrap();
    assert_eq!(output["values"][1][2], "6");
    assert!(output.get("error").is_none());
    // The CSV itself is untouched by evaluation.
    assert_eq!(source, "Qty,Price,Total\n2,3,=A2*B2\n4,5,=A3*B3\n");
}

#[test]
fn editing_a_sheet_cell_keeps_other_formula_text_bytes() {
    let source = "Qty,Price,Total\n2,3,=A2*B2\n4,5,=A3*B3\n";
    let patch: serde_json::Value =
        serde_json::from_str(&cell_edit_json(source, 1, 0, "7")).unwrap();
    let start = patch["start_byte"].as_u64().unwrap() as usize;
    let end = patch["end_byte"].as_u64().unwrap() as usize;
    let replacement = patch["replacement"].as_str().unwrap();
    let mut new = String::new();
    new.push_str(&source[..start]);
    new.push_str(replacement);
    new.push_str(&source[end..]);
    assert_eq!(new, "Qty,Price,Total\n7,3,=A2*B2\n4,5,=A3*B3\n");
    // The formula cell is still the formula text, never the number 21.
    assert_eq!(
        recalculate_sheet(&new).unwrap()[1][2].as_deref(),
        Some("21")
    );
    // Typing the formula again is a no-op: the value is not written over it.
    assert_eq!(cell_edit_json(source, 1, 2, "=A2*B2"), "null");
}

#[test]
fn sheet_formula_errors_are_shown_as_error_text() {
    let source = "Value,Result\n5,=1/0\n";
    let values = recalculate_sheet(source).unwrap();
    assert_eq!(values[1][1].as_deref(), Some("#DIV/0!"));
}

#[test]
fn invalid_csv_reports_an_error_instead_of_values() {
    let output: serde_json::Value =
        serde_json::from_str(&sheet_formulas_json("a,b\n\"unclosed,1\n")).unwrap();
    assert!(output.get("error").is_some());
    assert!(output.get("values").is_none());
}
