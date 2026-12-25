//! CSV sheet formulas: computed values are display-only; the CSV keeps the
//! formula text. Red-first tests for the shared core (see docs/table-formulas.md).

use pkm_core::sheet::{
    cell_edit_json, check_cell, recalculate_sheet, sheet_formulas_json, shown_formulas,
};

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

/// The full-tab CSV grid keeps evaluating formulas after the Markdown grid
/// gains its own spreadsheet tools. This pins the shared host path:
/// `sheet_formulas_json` is what web and desktop call for the grid's display.
#[test]
fn csv_formulas_still_evaluate_in_the_full_grid() {
    let csv = "Item,Qty,Price,Total\r\nŘepa,2,3,=B2*C2\r\nDesk,10,2,=B3*C3\r\n";
    let output: serde_json::Value = serde_json::from_str(&sheet_formulas_json(csv)).unwrap();
    assert_eq!(output["values"][1][3], "6");
    assert_eq!(
        output["values"][2][3], "20",
        "formula values use CRLF rows and diacritics"
    );
    assert!(output.get("error").is_none());

    // A grid cell edit changes only that cell; the formulas are still live.
    let patch: serde_json::Value = serde_json::from_str(&cell_edit_json(csv, 1, 1, "7")).unwrap();
    let start = patch["start_byte"].as_u64().unwrap() as usize;
    let end = patch["end_byte"].as_u64().unwrap() as usize;
    let mut edited = String::new();
    edited.push_str(&csv[..start]);
    edited.push_str(patch["replacement"].as_str().unwrap());
    edited.push_str(&csv[end..]);
    assert_eq!(
        edited,
        "Item,Qty,Price,Total\r\nŘepa,7,3,=B2*C2\r\nDesk,10,2,=B3*C3\r\n"
    );
    let after: serde_json::Value = serde_json::from_str(&sheet_formulas_json(&edited)).unwrap();
    assert_eq!(after["values"][1][3], "21");
    assert_eq!(after["values"][2][3], "20");
    assert!(
        edited.contains("=B2*C2") && edited.contains("=B3*C3"),
        "formula text was never overwritten"
    );
}

#[test]
fn formula_cells_are_read_with_their_value_and_what_an_error_means() {
    let sheet =
        "Item,Qty,Price,Total\nTea,2,3.5,=[@Qty]*[@Price]\nMilk,0,2,=C3/B3\nAll,,,=SUM(D2:D2)\n";
    let shown = shown_formulas(sheet, None, Vec::new()).unwrap();
    let facts: Vec<(&str, &str, &str)> = shown
        .iter()
        .map(|cell| (&*cell.cell, &*cell.formula, &*cell.value))
        .collect();
    assert_eq!(
        facts,
        [
            ("D2", "=[@Qty]*[@Price]", "7"),
            ("D3", "=C3/B3", "#DIV/0!"),
            ("D4", "=SUM(D2:D2)", "7"),
        ]
    );
    assert_eq!(shown[0].problem, None);
    assert!(shown[1].problem.unwrap().contains("divides by zero"));
    let wide = format!("{}Z\n{}=1+1\n", ",".repeat(27), ",".repeat(27));
    assert_eq!(
        shown_formulas(&wide, None, Vec::new()).unwrap()[0].cell,
        "AB2"
    );
    let other = shown_formulas("A\n='Costs'!B2\n", None, Vec::new()).unwrap();
    assert!(
        other[0]
            .problem
            .unwrap()
            .contains("sheet that is not there")
    );
}

#[test]
fn a_cell_text_that_cannot_be_a_formula_is_explained() {
    assert_eq!(check_cell("plain"), Ok(()));
    assert_eq!(check_cell("= SUM(B2:B4)"), Ok(()));
    let said = check_cell("=SUMIFF(A:A, \"x\", B:B)").unwrap_err();
    assert!(said.starts_with("=SUMIFF("), "{said}");
    assert!(said.contains("There is no function SUMIFF"), "{said}");
}

#[test]
fn a_csv_file_reads_the_files_beside_it() {
    use pkm_core::sheet::{files_read, values_among};
    let own = "What,Sum\nAll,=SUM('Costs'!B2:B3)\nGone,=Nowhere!B2\n";
    let file = |name: &str| match name {
        "Costs" => Some("Item,Price\nTea,3\nMilk,=Rates!A2*2\n".to_owned()),
        "Rates" => Some("Rate\n5\n".to_owned()),
        _ => None,
    };
    let others = files_read(own, file);
    assert_eq!(others.len(), 2);
    let values = values_among(own, None, others).unwrap();
    assert_eq!(values[1][1].as_deref(), Some("13"));
    assert_eq!(values[2][1].as_deref(), Some("#REF!"));
}
