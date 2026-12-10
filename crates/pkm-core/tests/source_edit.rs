use pkm_core::{EditError, Note};

const DAILY_NOTE: &str = concat!(
    "\u{feff}---\r\n",
    "tags: [daily]\r\n",
    "---\r\n\r\n",
    "Résumé paragraph with [[Research|supporting evidence]].\r\n\r\n",
    "- [ ] Check the source [due:: 2026-12-05] [x-import:: preserve]\r\n",
    "%% Private note %%\r\n",
);

#[test]
fn edit_preserves_surrounding_markdown_bytes() {
    let note = Note::from_source(DAILY_NOTE.to_owned());
    assert_eq!(note.source().as_bytes(), DAILY_NOTE.as_bytes());

    let old_text = "Résumé paragraph";
    let start = DAILY_NOTE.find(old_text).unwrap();
    let edited = note
        .apply_edit(
            note.revision(),
            start..start + old_text.len(),
            "Updated text",
        )
        .unwrap();

    let expected = DAILY_NOTE.replacen(old_text, "Updated text", 1);
    assert_eq!(edited.source().as_bytes(), expected.as_bytes());
    assert_ne!(edited.revision(), note.revision());
}

#[test]
fn refuses_edit_based_on_an_older_revision() {
    let before = Note::from_source(DAILY_NOTE.to_owned());
    let current = Note::from_source(format!("{DAILY_NOTE}\r\nWritten externally."));

    let edit = current.apply_edit(before.revision(), 0..0, "Another edit");

    assert_eq!(
        edit,
        Err(EditError::StaleRevision {
            actual: current.revision()
        })
    );
}

#[test]
fn refuses_byte_range_inside_a_multibyte_character() {
    let note = Note::from_source("résumé".to_owned());

    let edit = note.apply_edit(note.revision(), 0..2, "r");

    assert_eq!(edit, Err(EditError::InvalidRange));
}
