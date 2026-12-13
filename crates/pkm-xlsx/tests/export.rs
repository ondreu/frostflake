//! The exported workbook must be a valid OOXML package with formulas and
//! cached values, and must not depend on a host or a vault.

use pkm_xlsx::{Cell, Sheet, workbook};

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[test]
fn workbook_has_the_expected_package_parts() {
    let bytes = workbook(&[Sheet {
        name: "Budget".into(),
        rows: vec![
            vec![
                Cell::plain("Qty"),
                Cell::plain("Price"),
                Cell::plain("Total"),
            ],
            vec![
                Cell::plain("2"),
                Cell::plain("3"),
                Cell::formula("A2*B2", "6"),
            ],
        ],
    }]);
    assert_eq!(&bytes[..4], &[0x50, 0x4b, 0x03, 0x04]); // local file header
    let whole = text(&bytes);
    assert!(whole.contains("[Content_Types].xml"), "{whole}");
    assert!(whole.contains("xl/worksheets/sheet1.xml"));
    assert!(whole.contains("<f>A2*B2</f><v>6</v>"));
    assert!(whole.contains("name=\"Budget\""));
    // A plain text cell stays text, a number stays numeric.
    assert!(whole.contains("t=\"inlineStr\""));
    assert!(whole.contains("<c r=\"A2\"><v>2</v></c>"));
    // End of central directory, with one entry per part.
    let end = &bytes[bytes.len() - 22..];
    assert_eq!(&end[..4], &[0x50, 0x4b, 0x05, 0x06]);
    assert_eq!(u16::from_le_bytes([end[8], end[9]]), 5);
}

#[test]
fn cell_references_grow_past_z() {
    let bytes = workbook(&[Sheet {
        name: "Wide".into(),
        rows: vec![(0..28).map(|_| Cell::plain("x")).collect()],
    }]);
    let whole = text(&bytes);
    assert!(whole.contains("r=\"AA1\""), "{whole}");
    assert!(whole.contains("r=\"AB1\""), "{whole}");
}
