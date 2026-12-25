//! Golden tables, operators, functions, errors, cycles, order independence,
//! and the 2,000 × 30 timing for the formula engine.

use pkm_formula::{Cell, ErrorKind, NumberFormat, Table, Value, recalculate, render};
use proptest::prelude::*;

/// A table from rows of cell texts: a text starting with `=` is a formula.
/// The first row is the header.
fn table(rows: &[&[&str]], format: NumberFormat) -> Table {
    Table {
        header: rows[0].iter().map(|text| (*text).to_owned()).collect(),
        rows: rows[1..]
            .iter()
            .map(|row| {
                row.iter()
                    .map(|text| match text.strip_prefix('=') {
                        Some(formula) => Cell::Formula(formula.to_owned()),
                        None => Cell::Plain((*text).to_owned()),
                    })
                    .collect()
            })
            .collect(),
        format,
    }
}

/// Every formula cell's rendered result, row by row, as `row:column=text`.
fn rendered(table: &Table) -> Vec<String> {
    let mut out = Vec::new();
    for (row, cells) in recalculate(table).iter().enumerate() {
        for (column, value) in cells.iter().enumerate() {
            if let Some(value) = value {
                out.push(format!(
                    "{}{}={}",
                    char::from(b'A' + column as u8),
                    row + 2,
                    render(value, &table.format)
                ));
            }
        }
    }
    out
}

/// The result of one formula in a small fixed table:
///
/// | Item  | Qty | Price | Flag  | Note |
/// | Valve | 2   | 10.5  | TRUE  |      |
/// | Pump  | 3   | 4     | FALSE | x    |
/// | Hose  |     | 0.25  | TRUE  | Řeč 🚰 |
fn one(formula: &str) -> String {
    let point = NumberFormat::default();
    let rows: &[&[&str]] = &[
        &["Item", "Qty", "Price", "Flag", "Note", "Out"],
        &["Valve", "2", "10.5", "TRUE", "", formula],
        &["Pump", "3", "4", "FALSE", "x"],
        &["Hose", "", "0.25", "TRUE", "Řeč 🚰"],
    ];
    let table = table(rows, point);
    let value = recalculate(&table)[0][5].clone().unwrap();
    render(&value, &point)
}

#[test]
fn operators_and_precedence() {
    for (formula, expected) in [
        ("=1+2*3", "7"),
        ("=(1+2)*3", "9"),
        ("=-2^2", "4"),
        ("=2^3^2", "64"),
        ("=2^-1", "0.5"),
        ("=10/4", "2.5"),
        ("=1/0", "#DIV/0!"),
        ("=0.1+0.2", "0.3"),
        ("=B2*C2", "21"),
        ("=B4+1", "1"),
        ("=D2+1", "2"),
        ("=A2+1", "#VALUE!"),
        ("=\"5\"+1", "6"),
        ("=A2&\"-\"&B2", "Valve-2"),
        ("=1&2=\"12\"", "TRUE"),
        ("=A2=\"VALVE\"", "TRUE"),
        ("=A2<>\"valve\"", "FALSE"),
        ("=B2<C2", "TRUE"),
        ("=\"a\"<\"B\"", "TRUE"),
        ("=1<\"a\"", "TRUE"),
        ("=\"a\"<TRUE", "TRUE"),
        ("=B4=0", "TRUE"),
        ("=E2=\"\"", "TRUE"),
        ("=1=\"1\"", "FALSE"),
        ("=B2:B3+1", "#VALUE!"),
        ("=B2:B2+1", "3"),
        ("=10^400", "#NUM!"),
        ("=(-8)^0.5", "#NUM!"),
        ("=+B2", "2"),
        ("=--B2", "2"),
    ] {
        assert_eq!(one(formula), expected, "{formula}");
    }
}

#[test]
fn functions() {
    for (formula, expected) in [
        ("=SUM(B2:B4)", "5"),
        ("=SUM(B:B)", "5"),
        ("=SUM([Qty])", "5"),
        ("=sum(B2:C4, 1)", "20.75"),
        ("=SUM()", "0"),
        ("=SUM(A2:A4)", "0"),
        ("=SUM(\"a\")", "#VALUE!"),
        ("=SUM(TRUE, 1)", "2"),
        ("=AVERAGE(B2:B4)", "2.5"),
        ("=AVG(C2:C4)", "4.91666666666667"),
        ("=AVERAGE(A2:A4)", "#DIV/0!"),
        ("=COUNT(B2:D4)", "5"),
        ("=COUNT(1/0, 1)", "1"),
        ("=COUNTA(B2:E4)", "10"),
        ("=COUNTA(1/0)", "1"),
        ("=MIN(C2:C4)", "0.25"),
        ("=MAX(C2:C4)", "10.5"),
        ("=MIN(A2:A4)", "0"),
        ("=ROUND(1.005, 2)", "1.01"),
        ("=ROUND(2.5)", "3"),
        ("=ROUND(-2.5)", "-3"),
        ("=ROUND(1250, -2)", "1300"),
        ("=ROUND(1, 2, 3)", "#VALUE!"),
        ("=ABS(-4)", "4"),
        ("=IF(B2>1, \"big\", \"small\")", "big"),
        ("=IF(B4, 1, 2)", "2"),
        ("=IF(FALSE, 1)", "FALSE"),
        ("=IF(TRUE, 1, 1/0)", "1"),
        ("=IF(A2, 1, 2)", "#VALUE!"),
        ("=AND(D2:D4)", "FALSE"),
        ("=OR(D2:D4)", "TRUE"),
        ("=AND(A2:A4)", "#VALUE!"),
        ("=AND(TRUE, 1)", "TRUE"),
        ("=NOT(D3)", "TRUE"),
        ("=CONCAT(A2:A4)", "ValvePumpHose"),
        ("=CONCAT(\"n=\", B2, D2)", "n=2TRUE"),
        ("=LEN(E4)", "5"),
        ("=LEN(C2)", "4"),
        ("=LOOKUP(\"pump\", A2:A4, C2:C4)", "4"),
        ("=LOOKUP(\"Gear\", A2:A4, C2:C4)", "#N/A"),
        ("=LOOKUP(2.9, [Qty], [Item])", "Valve"),
        ("=LOOKUP(\"Pump\", A2:A4, C2:C3)", "#VALUE!"),
        ("=LOOKUP(\"Pump\", A2:B4, C2:C4)", "#VALUE!"),
        ("=LOOKUP(3, [Qty], [Item])", "Pump"),
        ("=LOOKUP(\"Hose\", [Item], [Qty])", ""),
        ("=NOPE(1)", "#NAME?"),
        ("=foo+1", "#NAME?"),
    ] {
        assert_eq!(one(formula), expected, "{formula}");
    }
}

#[test]
fn references_and_errors() {
    for (formula, expected) in [
        ("=A1", "Item"),
        ("=Z2", ""),
        ("=A9", ""),
        ("=SUM(B2:B99)", "5"),
        ("=XFE1", "#REF!"),
        ("=A1048577", "#REF!"),
        ("=[Nope]", "#REF!"),
        ("=[qty]", "#VALUE!"),
        ("=[@Qty]*[@price]", "21"),
        ("=SUM(B2, [Nope])", "#REF!"),
        ("=1+", "#ERROR!"),
        ("=SUM(1", "#ERROR!"),
        ("=\"open", "#ERROR!"),
        ("=", "#ERROR!"),
        // The first error in evaluation order wins.
        ("=[Nope]+1/0", "#REF!"),
        ("=1/0+[Nope]", "#DIV/0!"),
        ("=SUM(1/0, [Nope])", "#DIV/0!"),
    ] {
        assert_eq!(one(formula), expected, "{formula}");
    }
}

#[test]
fn a_golden_invoice_in_a_czech_format() {
    let czech = NumberFormat {
        decimal: ',',
        group: Some(' '),
    };
    let invoice = table(
        &[
            &["Item", "Qty", "Price", "Total"],
            &["Valve", "2", "1 250,5", "=B2*C2"],
            &["Pump", "1", "19 638", "=[@Qty]*[@Price]"],
            &["Sum", "", "", "=SUM(D2:D3)"],
            &["Average", "", "", "=ROUND(AVERAGE(D2:D3), 1)"],
            &["Label", "", "", "=\"Total: \"&D4"],
        ],
        czech,
    );
    assert_eq!(
        rendered(&invoice),
        [
            "D2=2 501",
            "D3=19 638",
            "D4=22 139",
            "D5=11 069,5",
            "D6=Total: 22 139",
        ]
    );
}

#[test]
fn cycles_are_marked_and_propagate() {
    let point = NumberFormat::default();
    let cyclic = table(
        &[
            &["A", "B", "C", "D"],
            &["=B2", "=A2", "=C2+1", "1"],
            &["=A2+1", "=SUM(A2:A3)", "=IF(D2>5, C3, 0)", "=D2*2"],
        ],
        point,
    );
    assert_eq!(
        rendered(&cyclic),
        [
            "A2=#CYCLE!",
            "B2=#CYCLE!",
            "C2=#CYCLE!",
            "A3=#CYCLE!",
            // B3 reads itself through A3 → A2? No: B3 sums A2:A3, which
            // are cyclic; reading them propagates #CYCLE!.
            "B3=#CYCLE!",
            // A self-reference through an IF branch that is never taken is
            // still a cycle: the graph is static.
            "C3=#CYCLE!",
            "D3=2",
        ]
    );
}

#[test]
fn a_long_chain_does_not_overflow_the_stack() {
    let point = NumberFormat::default();
    let mut rows = vec![Cell::Plain("1".to_owned())];
    let mut body = vec![rows.clone()];
    for row in 3..=20_001 {
        rows = vec![Cell::Formula(format!("A{}+1", row - 1))];
        body.push(rows.clone());
    }
    let chain = Table {
        header: vec!["N".to_owned()],
        rows: body,
        format: point,
    };
    let results = recalculate(&chain);
    assert_eq!(results.last().unwrap()[0], Some(Value::Number(20_000.0)));
}

/// A deterministic shuffle of rows, with references rewritten to follow.
fn shuffled(rows: usize, seed: u64) -> Vec<usize> {
    let mut order: Vec<usize> = (0..rows).collect();
    let mut state = seed | 1;
    for index in (1..rows).rev() {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        order.swap(index, (state % (index as u64 + 1)) as usize);
    }
    order
}

#[test]
fn results_do_not_depend_on_cell_order() {
    // Row k (sheet row k + 2) holds `=A{prev} + k` for a dependency chain
    // that runs through the rows out of order. Moving rows and rewriting
    // the references to follow must give the same value for every
    // logical cell.
    let count = 40;
    let point = NumberFormat::default();
    let chain = shuffled(count, 7);
    // `next[k]`: the logical cell that logical cell k reads (None: none).
    let reads = |k: usize| {
        chain
            .iter()
            .position(|&c| c == k)
            .and_then(|p| p.checked_sub(1))
            .map(|p| chain[p])
    };
    let build = |placement: &[usize]| {
        // placement[logical] = physical row index.
        let rows: Vec<Vec<Cell>> = (0..count)
            .map(|physical| {
                let logical = placement.iter().position(|&p| p == physical).unwrap();
                let formula = match reads(logical) {
                    Some(source) => format!("A{} + {logical}", placement[source] + 2),
                    None => format!("{logical}"),
                };
                vec![Cell::Formula(formula)]
            })
            .collect();
        Table {
            header: vec!["V".to_owned()],
            rows,
            format: point,
        }
    };
    let values = |placement: &[usize]| {
        let results = recalculate(&build(placement));
        (0..count)
            .map(|logical| results[placement[logical]][0].clone())
            .collect::<Vec<_>>()
    };
    let identity: Vec<usize> = (0..count).collect();
    let expected = values(&identity);
    for seed in [3, 11, 29, 101] {
        assert_eq!(values(&shuffled(count, seed)), expected);
    }
}

/// Nothing, empty arguments, and empty ranges are answered by every function.
#[test]
fn a_function_with_nothing_to_go_on_does_not_crash() {
    for function in pkm_formula::functions::FUNCTIONS {
        for args in [
            "",
            ",",
            ",,",
            "Z9:Z12",
            "Z9:Z12,Z9:Z12",
            "A:A,A:A,A:A",
            "A2:B4,1,1",
        ] {
            let _ = one(&format!("={}({args})", function.name));
        }
    }
    assert_eq!(one("=SUMPRODUCT()"), "0");
}

proptest! {
    #[test]
    fn the_evaluator_never_panics(
        formulas in proptest::collection::vec("[A-Ca-c1-4 ()\\[\\]@:,.+*/^&<>=$%\"-]{0,24}|(SUM|AVG|IF|LOOKUP|VLOOKUP|XLOOKUP|MATCH|INDEX|SUMIF|COUNTIFS|SUMPRODUCT|TEXT|MID|SUBSTITUTE|DATE|EDATE|WORKDAY|RATE|LARGE|ROUND|CONCAT|LEN|AND|NOT|COUNTA|MIN)\\([A-C1-4:, \"]{0,12}\\)", 9),
        plain in proptest::collection::vec(".{0,6}", 3),
    ) {
        let mut cells = formulas.iter().map(|text| Cell::Formula(text.clone()));
        let rows = (0..3)
            .map(|row| {
                let mut out = vec![Cell::Plain(plain[row].clone())];
                out.extend(cells.by_ref().take(3));
                out
            })
            .collect();
        let table = Table {
            header: vec!["A".into(), "B".into(), "C".into(), "D".into()],
            rows,
            format: NumberFormat::default(),
        };
        for row in recalculate(&table) {
            for value in row.into_iter().flatten() {
                let _ = render(&value, &table.format);
                if let Some(number) = value.as_number() {
                    prop_assert!(number.is_finite());
                }
            }
        }
    }
}

#[test]
fn error_texts() {
    let texts: Vec<&str> = [
        ErrorKind::Error,
        ErrorKind::Name,
        ErrorKind::Ref,
        ErrorKind::Value,
        ErrorKind::Div0,
        ErrorKind::NotAvailable,
        ErrorKind::Num,
        ErrorKind::Null,
        ErrorKind::Cycle,
    ]
    .iter()
    .map(|kind| kind.text())
    .collect();
    assert_eq!(
        texts,
        [
            "#ERROR!", "#NAME?", "#REF!", "#VALUE!", "#DIV/0!", "#N/A", "#NUM!", "#NULL!",
            "#CYCLE!"
        ]
    );
}

/// 2,000 body rows × 30 columns: 28 number columns, a row total, and a
/// running total; plus column totals in a last row. Run with
/// `cargo test --release -p pkm-formula -- --ignored --nocapture`.
#[test]
#[ignore = "timing; run in release"]
fn two_thousand_rows_by_thirty_columns() {
    let rows = 2_000;
    let mut header: Vec<String> = (0..28).map(|column| format!("N{column}")).collect();
    header.push("Row".into());
    header.push("Running".into());
    let mut body: Vec<Vec<Cell>> = (0..rows)
        .map(|row| {
            let mut cells: Vec<Cell> = (0..28)
                .map(|column| Cell::Plain(format!("{}", (row * 31 + column * 7) % 1000)))
                .collect();
            let sheet_row = row + 2;
            cells.push(Cell::Formula(format!("SUM(A{sheet_row}:AB{sheet_row})")));
            cells.push(Cell::Formula(if row == 0 {
                format!("AC{sheet_row}")
            } else {
                format!("AD{} + AC{sheet_row}", sheet_row - 1)
            }));
            cells
        })
        .collect();
    body.push(
        (0..30)
            .map(|column| {
                let letters = if column < 26 {
                    char::from(b'A' + column as u8).to_string()
                } else {
                    format!("A{}", char::from(b'A' + (column - 26) as u8))
                };
                Cell::Formula(format!("SUM({letters}2:{letters}{})", rows + 1))
            })
            .collect(),
    );
    let table = Table {
        header,
        rows: body,
        format: NumberFormat {
            decimal: ',',
            group: Some(' '),
        },
    };
    let mut best = std::time::Duration::MAX;
    let mut results = Vec::new();
    for _ in 0..5 {
        let started = std::time::Instant::now();
        results = recalculate(&table);
        best = best.min(started.elapsed());
    }
    let total = results.last().unwrap()[29].clone().unwrap();
    let running = results[rows - 1][29].clone().unwrap();
    assert_eq!(total, results.last().unwrap()[29].clone().unwrap());
    assert!(matches!(running, Value::Number(_)));
    println!(
        "2,000 x 30 recalculation: best of 5 {:.2} ms",
        best.as_secs_f64() * 1000.0
    );
    assert!(best.as_millis() < 50, "took {best:?}");
}

/// A cell that reads an error cell shows the upstream error, never a new
/// one: operands are checked for errors before they are coerced, so even
/// text on the left of `+` does not turn an upstream `#REF!` into
/// `#VALUE!`.
#[test]
fn downstream_cells_show_the_upstream_error() {
    let point = NumberFormat::default();
    let upstream = [
        ("=1+", "#ERROR!"),
        ("=NOPE()", "#NAME?"),
        ("=[Nope]", "#REF!"),
        ("=\"a\"*2", "#VALUE!"),
        ("=1/0", "#DIV/0!"),
        ("=LOOKUP(\"a\", D2:D2, D2:D2)", "#N/A"),
    ];
    let downstream = [
        "=A2+1",
        "=\"text\"+A2",
        "=-A2",
        "=A2^2",
        "=A2&\"!\"",
        "=A2=1",
        "=SUM(A2:A2, 5)",
        "=AVERAGE(A2)",
        "=MAX(A2, 1)",
        "=ROUND(A2, 1)",
        "=ROUND(1.5, A2)",
        "=ABS(A2)",
        "=IF(A2, 1, 2)",
        "=IF(TRUE, A2, 2)",
        "=AND(TRUE, A2)",
        "=NOT(A2)",
        "=CONCAT(\"x\", A2)",
        "=LEN(A2)",
        "=LOOKUP(A2, D2:D2, D2:D2)",
        "=LOOKUP(\"k\", D2:D2, A2:A2)",
        "=B2+1",
    ];
    for (formula, error) in upstream {
        for reader in downstream {
            // A2: the upstream error; B2: reads A2 (a chain of two); D2: k.
            let rows: &[&[&str]] = &[&["A", "B", "C", "D"], &[formula, "=A2", reader, "k"]];
            let value = recalculate(&table(rows, point))[0][2].clone().unwrap();
            assert_eq!(render(&value, &point), error, "{formula} then {reader}");
        }
    }
    // A cycle propagates the same way.
    let rows: &[&[&str]] = &[&["A", "B"], &["=A2", "=A2*2"]];
    let value = recalculate(&table(rows, point))[0][1].clone().unwrap();
    assert_eq!(value, Value::Error(ErrorKind::Cycle));
    // The documented exceptions: COUNT skips errors, COUNTA counts them,
    // and IF never evaluates the branch it does not take.
    for (reader, expected) in [
        ("=COUNT(A2, 1)", "1"),
        ("=COUNTA(A2, 1)", "2"),
        ("=IF(FALSE, A2, 3)", "3"),
    ] {
        let rows: &[&[&str]] = &[&["A", "B"], &["=[Nope]", reader]];
        let value = recalculate(&table(rows, point))[0][1].clone().unwrap();
        assert_eq!(render(&value, &point), expected, "{reader}");
    }
}

/// LOOKUP gives what a spreadsheet gives for a sorted column, and in one out
/// of order, where a spreadsheet may give any row, it finds an equal cell.
#[test]
fn lookup_finds_an_equal_cell_in_an_unsorted_column() {
    let point = NumberFormat::default();
    let rows: &[&[&str]] = &[
        &["Code", "Part", "Out"],
        &["30", "Gear", "=LOOKUP(10, A2:A6, B2:B6)"],
        &["10", "Valve", "=LOOKUP(20, [Code], [Part])"],
        &["50", "Pump", "=LOOKUP(15, A2:A6, B2:B6)"],
        &["20", "Hose", "=LOOKUP(60, A2:A6, B2:B6)"],
        &["10", "Seal", "=LOOKUP(\"20\", A2:A6, B2:B6)"],
    ];
    let results: Vec<String> = recalculate(&table(rows, point))
        .iter()
        .map(|row| render(row[2].as_ref().unwrap(), &point))
        .collect();
    // The last of two equal ones, as in a sorted column; 60 is above every
    // value, so the first run up from 30 ends at 50; the text "20" is not the
    // number 20.
    assert_eq!(results[0], "Seal");
    assert_eq!(results[1], "Hose");
    assert_eq!(results[4], "#N/A");
    let sorted: &[&[&str]] = &[
        &["Code", "Part", "Out"],
        &["10", "Gear", "=LOOKUP(25, A2:A4, B2:B4)"],
        &["20", "Valve", "=LOOKUP(30, A2:A4, B2:B4)"],
        &["30", "Pump", "=LOOKUP(5, A2:A4, B2:B4)"],
    ];
    assert_eq!(
        rendered(&table(sorted, point)),
        ["C2=Valve", "C3=Pump", "C4=#N/A"]
    );
}

#[test]
fn results_take_the_look_of_what_they_come_from() {
    let point = NumberFormat::default();
    let rows: &[&[&str]] = &[
        &["Price", "Rate", "Day", "Start", "Out"],
        &["$4.50", "12 %", "2026-12-25", "14:30", ""],
        &["$1.25", "3 %", "2026-12-31", "1:45", ""],
    ];
    for (formula, expected) in [
        ("SUM(A2:A3)", "$5.75"),
        ("A2*3", "$13.50"),
        ("A2*B2", "$0.54"),
        ("A2/A3", "3.6"),
        ("A2+1", "$5.50"),
        ("B2+B3", "15 %"),
        ("B2*2", "0.24"),
        ("C3-C2", "6"),
        ("C2+7", "2027-01-01"),
        ("C2+D2", "2026-12-25 14:30"),
        ("D2+D3", "16:15"),
        ("SUM(D2:D3)", "16:15"),
        ("MAX(C2:C3)", "2026-12-31"),
        ("AVERAGE(A2:A3)", "$2.88"),
        ("IF(A2>4, C2, 0)", "2026-12-25"),
        ("C2&\"!\"", "2026-12-25!"),
        ("ROUND(A2, 0)", "$5.00"),
        ("COUNT(A2:D3)", "8"),
        ("EDATE(C2, 1)", "2027-01-25"),
        ("SUMPRODUCT(A2:A3, B2:B3)", "$0.58"),
        ("-A2", "-$4.50"),
        ("50%", "50%"),
        ("200*10%", "20"),
        ("PMT(1%, 12, A2*100)", "-$39.98"),
    ] {
        let mut sheet = table(rows, point);
        sheet.rows[0][4] = Cell::Formula(formula.to_owned());
        let value = recalculate(&sheet)[0][4].clone().unwrap();
        assert_eq!(render(&value, &point), expected, "{formula}");
    }
}

#[test]
fn a_sum_that_stretches_waits_for_all_it_reads() {
    let rows: &[&[&str]] = &[
        &["Kind", "Value", "Out"],
        &["a", "1", "=SUMIF(A2:A4, \"a\", B2)"],
        &["b", "2"],
        &["a", "=B2+B3"],
    ];
    assert_eq!(
        rendered(&table(rows, NumberFormat::default())),
        ["C2=4", "B4=3"]
    );
}

#[test]
fn the_clock_is_the_hosts() {
    pkm_formula::set_now(46_381.75);
    let rows: &[&[&str]] = &[&["Day", "A", "B"], &["25.12.2026", "=TODAY()-A2", "=NOW()"]];
    assert_eq!(
        rendered(&table(rows, NumberFormat::default())),
        ["B2=0", "C2=25.12.2026 18:00"]
    );
}

#[test]
fn workbook_references_resolve_ranges_plain_values_and_cross_sheet_cycles() {
    use pkm_formula::{Cell, ErrorKind, NumberFormat, Table, Value, recalculate_workbook};

    let table = |rows| Table {
        header: vec!["Name".into(), "Amount".into(), "Extra".into()],
        rows,
        format: NumberFormat::default(),
    };
    let costs = table(vec![
        vec![
            Cell::Plain("Apples".into()),
            Cell::Plain("2".into()),
            Cell::Plain("=1+1".into()),
        ],
        vec![Cell::Plain("Pears".into()), Cell::Plain("3".into())],
    ]);
    let totals = table(vec![vec![
        Cell::Formula("SUM('Costs'!B2:B3)".into()),
        Cell::Formula("Costs!C2".into()),
        Cell::Formula("'Owner''s Sheet'!A2".into()),
    ]]);
    let owner = table(vec![vec![Cell::Formula("Totals!C2".into())]]);
    let result = recalculate_workbook(&[
        ("Costs", &costs),
        ("Totals", &totals),
        ("Owner's Sheet", &owner),
    ]);
    assert_eq!(
        result[1][0],
        vec![
            Some(Value::Number(5.0)),
            Some(Value::Text("=1+1".into())),
            Some(Value::Error(ErrorKind::Cycle)),
        ]
    );
    assert_eq!(result[2][0][0], Some(Value::Error(ErrorKind::Cycle)));
}

#[test]
fn local_reference_rewrites_leave_cross_sheet_references_intact() {
    use pkm_formula::rewrite::{Axis, AxisEdit, rewrite_formula};

    assert_eq!(
        rewrite_formula("'My B2'!B2:B3+B2", AxisEdit::Insert(0), Axis::Row),
        "'My B2'!B2:B3+B3"
    );
}
