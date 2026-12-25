//! Every function against what a spreadsheet program gives for the same cells.
//! `spreadsheet.tsv` was worked out by LibreOffice Calc; its last parts, where
//! Excel differs or LibreOffice has no answer, follow Excel's documentation.

use pkm_formula::functions::FUNCTIONS;
use pkm_formula::{Cell, NumberFormat, Table, Value, recalculate_workbook, render};

fn table(rows: &[&str]) -> Table {
    let cells = |row: &str| -> Vec<String> { row.split('|').map(str::to_owned).collect() };
    Table {
        header: cells(rows[0]),
        rows: rows[1..]
            .iter()
            .map(|row| cells(row).into_iter().map(Cell::Plain).collect())
            .collect(),
        format: NumberFormat::default(),
    }
}

/// `data` with one formula far from its cells.
fn result(formula: &str) -> Value {
    let mut data = table(&[
        "Item|Qty|Price|Ok|Day|Rank|Flow",
        "Valve|2|10.5|TRUE|2026-01-05|1|-70000",
        "Pump|3|4|FALSE|2026-03-09|2|12000",
        "Hose||0.25|TRUE|2026-03-16|3|15000",
        "Pump|5|100|TRUE|2026-06-01|4|18000",
        "Tap|1|7|FALSE|2026-12-25|5|21000",
        "Pump|7|2.5|TRUE|2026-12-31|6|26000",
    ]);
    data.rows[0].resize(19, Cell::Plain(String::new()));
    data.rows[0].push(Cell::Formula(formula.to_owned()));
    let costs = table(&["Key|Cost", "a|10", "b|20", "c|30"]);
    recalculate_workbook(&[("Data", &data), ("Costs", &costs)])[0][0][19]
        .clone()
        .unwrap()
}

fn same(value: &Value, expected: &str) -> bool {
    if let (Some(number), Ok(expected)) = (value.as_number(), expected.parse::<f64>()) {
        return (number - expected).abs() <= 1e-9 * expected.abs().max(1.0);
    }
    match value {
        Value::Text(text) => format!("\"{text}\"") == expected,
        Value::Empty => expected == "\"\"",
        value => render(value, &NumberFormat::default()) == expected,
    }
}

#[test]
fn results_are_a_spreadsheets() {
    let cases = include_str!("spreadsheet.tsv").lines();
    let wrong: Vec<String> = cases
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| {
            let (formula, expected) = line.split_once('\t').unwrap();
            let value = result(formula);
            (!same(&value, expected)).then(|| format!("{formula}: {value:?}, not {expected}"))
        })
        .collect();
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

#[test]
fn every_function_is_among_them() {
    let cases = include_str!("spreadsheet.tsv");
    let missing: Vec<&str> = FUNCTIONS
        .iter()
        .map(|function| function.name)
        .filter(|name| !cases.contains(&format!("{name}(")))
        .collect();
    // No answer about the time stays true; `engine.rs` sets the clock.
    assert_eq!(missing, ["TODAY", "NOW"]);
}
