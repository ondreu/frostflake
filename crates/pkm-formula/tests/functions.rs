//! The list of functions is the engine's own: everything told about formulas
//! comes from it, and nothing in it goes without a description.

use pkm_formula::functions::{FUNCTIONS, check, closest, typescript};
use pkm_formula::{Cell, ErrorKind, NumberFormat, Table, Value, recalculate};

fn value(formula: &str) -> Value {
    let table = Table {
        header: vec!["Qty".into(), "Out".into()],
        rows: vec![vec![Cell::Plain("2".into()), Cell::Formula(formula.into())]],
        format: NumberFormat::default(),
    };
    recalculate(&table)[0][1].clone().unwrap()
}

#[test]
fn every_function_is_described_and_can_be_called() {
    for function in FUNCTIONS {
        assert!(
            function.about.split_whitespace().count() >= 2,
            "{} has no description",
            function.name
        );
        assert!(
            !function.args.is_empty(),
            "{} has no arguments",
            function.name
        );
        for name in [Some(function.name), function.alias].into_iter().flatten() {
            let args: Vec<&str> = function
                .args
                .iter()
                .filter(|arg| **arg != "…")
                .map(|_| "A2")
                .collect();
            let call = format!("{name}({})", args.join(","));
            assert_eq!(check(&call), Ok(()), "{call}");
            assert!(!matches!(value(&call), Value::Error(_)), "{call}");
        }
    }
}

#[test]
fn the_reference_document_lists_the_same_functions() {
    let docs = include_str!("../../../docs/table-formulas.md");
    let section = docs.split("## Functions").nth(1).unwrap();
    let table = section.split("\n**`LOOKUP` differs").next().unwrap();
    let first_cells: String = table
        .lines()
        .filter(|line| line.starts_with("| `"))
        .map(|line| line.split('|').nth(1).unwrap())
        .collect();
    let mut documented: Vec<&str> = first_cells
        .split('`')
        .skip(1)
        .step_by(2)
        .map(|code| code.split('(').next().unwrap())
        .collect();
    let mut known: Vec<&str> = FUNCTIONS
        .iter()
        .flat_map(|function| [Some(function.name), function.alias])
        .flatten()
        .collect();
    documented.sort_unstable();
    known.sort_unstable();
    assert_eq!(documented, known);
}

#[test]
fn the_apps_list_is_the_engines() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/ui/src/formula-functions.ts"
    );
    let ours = typescript();
    if std::env::var_os("UPDATE_FORMULA_FUNCTIONS").is_some() {
        std::fs::write(path, &ours).unwrap();
    }
    let kept = std::fs::read_to_string(path).unwrap().replace("\r\n", "\n");
    assert_eq!(
        kept, ours,
        "run UPDATE_FORMULA_FUNCTIONS=1 cargo test -p pkm-formula"
    );
}

#[test]
fn an_unknown_function_is_answered_with_the_closest_ones() {
    let near = |name: &str| closest(name)[0].name;
    assert_eq!(near("VLOOKUP"), "LOOKUP");
    assert_eq!(near("CONCATENATE"), "CONCAT");
    assert_eq!(near("AVERGE"), "AVERAGE");
    assert!(
        closest("SUMIF")
            .iter()
            .any(|function| function.name == "SUM")
    );
    let said = check("IF([@Qty]>1, VLOOKUP(A2, A:A, 1), 0)").unwrap_err();
    assert!(said.contains("There is no function VLOOKUP"), "{said}");
    assert!(said.contains("LOOKUP(value, search, result)"), "{said}");
    assert!(said.contains("All functions: SUM, "), "{said}");
}

#[test]
fn a_formula_that_cannot_work_says_what_to_write() {
    for (formula, expected) in [
        ("$A$2*2", "no $"),
        ("ROUND(A2; 1)", "commas"),
        ("A2 +", "does not read"),
        ("Qty*2", "[@Header]"),
        (
            "ROUND(A2, 1, 2)",
            "1 to 2 arguments: ROUND(number, [digits])",
        ),
        ("ABS()", "1 argument: ABS(number)"),
        ("LOOKUP(A2)", "3 arguments"),
    ] {
        let said = check(formula).unwrap_err();
        assert!(said.contains(expected), "{formula}: {said}");
    }
    // What depends on the cells is not a mistake in the formula.
    for formula in ["A2/0", "Z99", "[Gone]", "SUM()", "'Costs'!B2", "#REF!+1"] {
        assert_eq!(check(formula), Ok(()), "{formula}");
    }
    assert_eq!(value("ROUND(A2, 1, 2)"), Value::Error(ErrorKind::Value));
    assert_eq!(value("NOPE(A2)"), Value::Error(ErrorKind::Name));
}
