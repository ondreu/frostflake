use pkm_core::{EditError, Note};

const DAILY_NOTE: &str = concat!(
    "\u{feff}---\r\n",
    "tags: [journal]\r\n",
    "---\r\n\r\n",
    "Original paragraph with [[Research|source]].\r\n\r\n",
    "- [ ] Verify source [due:: 2026-12-05] [x-import:: keep]\r\n",
    "%% Private note %%\r\n",
);

#[test]
fn edit_preserves_surrounding_markdown_bytes() {
    let note = Note::from_source(DAILY_NOTE.to_owned());
    assert_eq!(note.source().as_bytes(), DAILY_NOTE.as_bytes());

    let old_text = "Original paragraph";
    let start = DAILY_NOTE.find(old_text).unwrap();
    let edited = note
        .apply_edit(note.revision(), start..start + old_text.len(), "Fresh text")
        .unwrap();

    let expected = DAILY_NOTE.replacen(old_text, "Fresh text", 1);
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
    let note = Note::from_source("naïve".to_owned());

    let edit = note.apply_edit(note.revision(), 0..3, "n");

    assert_eq!(edit, Err(EditError::InvalidRange));
}
