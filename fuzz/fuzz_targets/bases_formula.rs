//! Bases/formula parsing: arbitrary bytes as a `.base` file must
//! parse or refuse without panicking, and an accepted base
//! evaluated over synthetic notes must be deterministic. The same
//! input as a table formula must parse to an expression and
//! recalculate over a fixed synthetic table without panicking or
//! growing beyond the table.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_formula::parser::parse as parse_formula;
use pkm_formula::{Cell, NumberFormat, Table, recalculate};
use pkm_retrieval::bases::{Base, NoteInput};

fuzz_target!(|data: &[u8]| {
    let Ok(source) = std::str::from_utf8(data) else {
        return;
    };
    // Bases: parse or refuse; evaluation is deterministic.
    if let Ok(base) = Base::parse(source) {
        let notes = vec![
            NoteInput {
                path: "A.md".into(),
                size: 3,
                mtime_ms: Some(0),
                ctime_ms: Some(0),
                text: "---\nstatus: open\n---\nbody\n".into(),
            },
            NoteInput {
                path: "B.md".into(),
                size: 3,
                mtime_ms: Some(0),
                ctime_ms: Some(0),
                text: "---\nstatus: done\n---\nbody\n".into(),
            },
        ];
        let first = base.query(0, &notes, 0);
        let second = base.query(0, &notes, 0);
        assert_eq!(
            first.total, second.total,
            "base evaluation must be deterministic"
        );
        assert!(
            first.total <= notes.len(),
            "base result exceeds the note set"
        );
    }
    // Formula: parse is total; recalculation stays inside the table.
    let expr = parse_formula(source);
    let _ = format!("{expr:?}");
    let table = Table {
        header: vec!["A".into(), "B".into()],
        rows: vec![vec![
            Cell::Plain("2".into()),
            Cell::Formula(source.to_string()),
        ]],
        format: NumberFormat::default(),
    };
    let values = recalculate(&table);
    assert_eq!(values.len(), 1);
    assert_eq!(values[0].len(), 2);
});
