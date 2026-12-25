//! What a CSV sheet becomes in an `.xlsx` file, and back.

use pkm_core::sheet::WorkbookSheet;
use pkm_core::sheet_exchange::{FileCell, FileSheet, Loss, export, import};

fn sheet(name: &str, rows: &[&[&str]]) -> WorkbookSheet {
    WorkbookSheet {
        name: name.to_owned(),
        rows: rows
            .iter()
            .map(|row| row.iter().map(|text| (*text).to_owned()).collect())
            .collect(),
        formulas: true,
    }
}

fn number(value: f64, code: &str, formula: Option<&str>) -> FileCell {
    FileCell {
        t: Some('n'),
        v: serde_json::json!(value),
        z: Some(code.to_owned()),
        f: formula.map(str::to_owned),
    }
}

fn text(value: &str) -> FileCell {
    FileCell {
        t: Some('s'),
        v: serde_json::json!(value),
        ..FileCell::default()
    }
}

#[test]
fn cells_get_the_type_and_the_format_they_are_written_in() {
    let one = sheet(
        "Costs",
        &[
            &["What", "2025"],
            &["12.5 %", "$1,234.50"],
            &["2026-12-25", "25.12.2026"],
            &["14:30", "007"],
            &["1.50", "TRUE"],
            &["-3 Kč", "#N/A"],
            &["12345678901234567890", " kept "],
        ],
    );
    let (file, issues) = export(vec![one]);
    let shown: Vec<(Option<char>, String, String)> = file[0].cells[1..]
        .iter()
        .flatten()
        .map(|cell| {
            (
                cell.t,
                cell.v.to_string(),
                cell.z.clone().unwrap_or_default(),
            )
        })
        .collect();
    let want = |t: char, v: &str, z: &str| (Some(t), v.to_owned(), z.to_owned());
    assert_eq!(
        shown,
        [
            want('n', "0.125", r"0.0\ %"),
            want('n', "1234.5", "[$$]#,##0.00"),
            want('n', "46381.0", r"yyyy\-mm\-dd"),
            want('n', "46381.0", r"dd\.mm\.yyyy"),
            want('n', "0.6041666666666666", "hh:mm"),
            want('n', "7.0", "000"),
            want('n', "1.5", "0.00"),
            want('b', "true", ""),
            want('n', "-3.0", r"0\ [$Kč]"),
            want('e', "\"#N/A\"", ""),
            want('s', "\"12345678901234567890\"", ""),
            want('s', "\" kept \"", ""),
        ]
    );
    assert_eq!(file[0].cells[0][1].t, Some('n'), "a year as a header");
    assert_eq!(issues.len(), 1);
    assert_eq!(
        (issues[0].kind, issues[0].cell.as_str()),
        (Loss::LongNumber, "A7")
    );
}

#[test]
fn formulas_get_the_words_of_the_file_and_their_value() {
    let sheets = vec![
        sheet(
            "Order",
            &[
                &["Item", "Qty", "Price", "Total"],
                &["Tea", "2", "$3.50", "=[@Qty]*[@Price]"],
                &[
                    "All",
                    "",
                    "=AVG([Qty])",
                    "=XLOOKUP(\"[Qty] AVG(\",A2:A2,D2:D2,'Rates'!A2)",
                ],
                &["Bad", "=NOPE(1)", "=1+", "='Gone'!A2"],
            ],
        ),
        sheet("Rates", &[&["Rate"], &["5"]]),
    ];
    let (file, issues) = export(sheets);
    let formula = |row: usize, column: usize| file[0].cells[row][column].f.clone();
    assert_eq!(formula(1, 3).as_deref(), Some("$B2*$C2"));
    assert_eq!(file[0].cells[1][3].z.as_deref(), Some("[$$]0.00"));
    assert_eq!(formula(2, 2), Some("AVERAGE(B$2:B$4)".to_owned()));
    assert_eq!(
        formula(2, 3).as_deref(),
        Some("_xlfn.XLOOKUP(\"[Qty] AVG(\",A2:A2,D2:D2,'Rates'!A2)")
    );
    // What does not work here would damage the file: it goes as text.
    assert_eq!(file[0].cells[3][1], text("=NOPE(1)"));
    assert_eq!(file[0].cells[3][2], text("=1+"));
    assert_eq!(file[0].cells[3][3], text("='Gone'!A2"));
    let texts = issues
        .iter()
        .filter(|issue| issue.kind == Loss::FormulaText);
    let cells: Vec<&str> = texts.map(|issue| issue.cell.as_str()).collect();
    assert_eq!(cells, ["B4", "C4", "D4"]);
}

#[test]
fn a_sheet_comes_back_as_it_went() {
    let rows: &[&[&str]] = &[
        &["Item", "Qty", "Price", "When", "Total"],
        &["Tea", "2", "$1,003.50", "2026-12-25", "=B2*C2"],
        &[
            "Milk",
            "10",
            "$0.90",
            "2026-01-05 09:30",
            "=IF(B3>5,\"many\",\"few\")",
        ],
        &[
            "Rate",
            "12.50%",
            "$2.00",
            "25:15",
            "=SUM(B2:B3)*$B$4+Rates!A2",
        ],
        &[
            "",
            "TRUE",
            "007",
            "05.02.2026",
            "=IFNA(MATCH(\"x\",A2:A3,0),\"none\")",
        ],
    ];
    let before = vec![
        sheet("Order", rows),
        sheet("Rates", &[&["Rate"], &["0.25"]]),
    ];
    let (file, lost) = export(before.clone());
    assert!(lost.is_empty(), "{lost:?}");
    let (after, lost) = import(&file);
    assert_eq!(after, before);
    assert!(lost.is_empty(), "{lost:?}");
}

#[test]
fn a_formula_that_differs_gives_way_to_its_value_alone() {
    let mut known = number(6.0, "General", Some("A2*2"));
    known.z = None;
    let file = [FileSheet {
        name: "S".to_owned(),
        cells: vec![
            vec![text("N"), number(9.0, "General", Some("4+5"))],
            vec![number(3.0, "General", None), known],
            // Not known here, and one that reads it.
            vec![
                number(7.0, "0.00", Some("OFFSET(A2,0,0)+4")),
                number(14.0, "General", Some("A3*2")),
            ],
            // Another value than here; without a value; the time decides.
            vec![
                number(1.0, "General", Some("A2+1")),
                FileCell {
                    f: Some("_xlfn.IFNA(A2,1)".into()),
                    ..FileCell::default()
                },
            ],
            vec![
                number(45_000.0, "yyyy-mm-dd", Some("TODAY()")),
                number(10.0, "General", Some("SUM(A2,\nA3)")),
            ],
        ],
    }];
    let (sheets, issues) = import(&file);
    assert_eq!(
        sheets[0].rows,
        [
            ["N", "9"],
            ["3", "=A2*2"],
            ["7.00", "=A3*2"],
            ["1", "=IFNA(A2,1)"],
            ["=TODAY()", "=SUM(A2, A3)"],
        ]
    );
    let lost: Vec<(Loss, &str)> = issues
        .iter()
        .map(|issue| (issue.kind, issue.cell.as_str()))
        .collect();
    assert_eq!(
        lost,
        [
            (Loss::FormulaValue, "B1"),
            (Loss::FormulaValue, "A3"),
            (Loss::FormulaValue, "A4"),
        ]
    );
}

#[test]
fn numbers_keep_their_value_whatever_their_format() {
    let import_one = |cells: Vec<FileCell>| {
        let mut rows = vec![vec![text("H")]];
        rows.extend(cells.into_iter().map(|cell| vec![cell]));
        let (sheets, issues) = import(&[FileSheet {
            name: "S".into(),
            cells: rows,
        }]);
        let texts: Vec<String> = sheets[0].rows[1..]
            .iter()
            .map(|row| row[0].clone())
            .collect();
        let kinds: Vec<Loss> = issues.iter().map(|issue| issue.kind).collect();
        (texts, kinds)
    };
    let (texts, lost) = import_one(vec![
        number(0.123_456, "0%", None),
        number(1234.0, "#,##0", None),
        number(
            -1234.5,
            "_-* #,##0.00\\ [$Kč-405]_-;-* #,##0.00\\ [$Kč-405]_-",
            None,
        ),
        number(46_381.0, "mm-dd-yy", None),
        number(46_381.5, "d/m/yyyy h:mm", None),
        number(1.5, "[h]:mm", None),
        number(5.0, "0 \"pcs\"", None),
        number(0.25, "# ?/?", None),
        text("=not a formula"),
        text("5"),
    ]);
    assert_eq!(
        texts,
        [
            "12.3456%",
            "1,234",
            "-1,234.50 Kč",
            "2026-12-25",
            "2026-12-25 12:00",
            "36:00",
            "5",
            "0.25",
            " =not a formula",
            "5",
        ]
    );
    assert_eq!(
        lost,
        [
            Loss::Look,
            Loss::Look,
            Loss::Look,
            Loss::Look,
            Loss::Look,
            Loss::TextFormula,
            Loss::TextNumber,
        ],
        "the percentage, two dates, the pieces, the fraction and the text with ="
    );
    // Alone, `1,234` would be read as a decimal comma.
    assert_eq!(import_one(vec![number(1234.0, "#,##0", None)]).0, ["1234"]);
}

#[test]
fn a_text_with_a_date_in_it_is_named_both_ways() {
    let request = r#"{"op":"export","sheets":[{"name":"S","formulas":true,"rows":[["a","b"],["2026-03-08","=\"Due \"&A2"],["15 %","=A3*A3"]]}]}"#;
    let out: serde_json::Value =
        serde_json::from_str(&pkm_core::sheet_exchange::exchange_json(request.as_bytes()).unwrap())
            .unwrap();
    assert_eq!(
        out["issues"],
        serde_json::json!([{ "kind": "joined", "sheet": 0, "cell": "B2" }])
    );
    // The same formula with the value that Excel has for it stays a formula.
    let mut sheets = out["sheets"].clone();
    sheets[0]["cells"][1][1]["v"] = serde_json::json!("Due 46089");
    let request = serde_json::json!({ "op": "import", "sheets": sheets }).to_string();
    let back: serde_json::Value =
        serde_json::from_str(&pkm_core::sheet_exchange::exchange_json(request.as_bytes()).unwrap())
            .unwrap();
    assert_eq!(back["sheets"][0]["rows"][1][1], "=\"Due \"&A2");
    assert_eq!(
        back["issues"],
        serde_json::json!([{ "kind": "joined", "sheet": 0, "cell": "B2" }])
    );
}

#[test]
fn what_a_text_or_a_time_loses_on_the_way_in_is_named() {
    let time = |value| number(value, "h:mm:ss", None);
    let file = FileSheet {
        name: "Log".into(),
        cells: vec![
            vec![text("What"), text("When")],
            vec![text("=foo"), time(45_296.0 / 86_400.0)],
            vec![text("a=b"), time(0.5 + 0.5 / 86_400.0)],
            vec![
                text("ok"),
                number(46_000.0 + 43_200.5 / 86_400.0, "yyyy-mm-dd hh:mm:ss", None),
            ],
            vec![
                text("ok"),
                number(46_000.524_259_259_3, "yyyy-mm-dd hh:mm:ss", None),
            ],
            vec![text("ok"), number(1.0 / 3.0, "0.0%", None)],
            // A formula that is not known here leaves its value.
            vec![
                FileCell {
                    f: Some("NOSUCH(1)".into()),
                    ..text("=x")
                },
                number(0.25 + 0.25 / 86_400.0, "h:mm:ss", Some("NOSUCH(2)")),
            ],
        ],
    };
    let (made, issues) = import(&[file]);
    assert_eq!(made[0].rows[1][0], " =foo");
    assert_eq!(made[0].rows[2][1], "12:00:01");
    let of = |kind: Loss| -> Vec<&str> {
        let found = issues.iter().filter(|issue| issue.kind == kind);
        found.map(|issue| issue.cell.as_str()).collect()
    };
    assert_eq!(of(Loss::TextFormula), ["A2", "A7"]);
    let look = of(Loss::Look);
    for cell in ["B3", "B4", "B7"] {
        assert!(look.contains(&cell), "{cell} in {look:?}");
    }
    for cell in ["B2", "B5"] {
        assert!(!look.contains(&cell), "{cell} in {look:?}");
    }
}
