use pkm_core::{EditError, Note};

const DAILY_NOTE: &str = concat!(
    "\u{feff}---\r\n",
    "tags: [deník]\r\n",
    "---\r\n\r\n",
    "Původní odstavec s [[Výzkum|podkladem]].\r\n\r\n",
    "- [ ] Prověřit zdroj [due:: 2026-12-05] [x-import:: zachovat]\r\n",
    "%% Soukromá poznámka %%\r\n",
);

#[test]
fn edit_preserves_surrounding_markdown_bytes() {
    let note = Note::from_source(DAILY_NOTE.to_owned());
    assert_eq!(note.source().as_bytes(), DAILY_NOTE.as_bytes());

    let old_text = "Původní odstavec";
    let start = DAILY_NOTE.find(old_text).unwrap();
    let edited = note
        .apply_edit(
            note.revision(),
            start..start + old_text.len(),
            "Čerstvý text",
        )
        .unwrap();

    let expected = DAILY_NOTE.replacen(old_text, "Čerstvý text", 1);
    assert_eq!(edited.source().as_bytes(), expected.as_bytes());
    assert_ne!(edited.revision(), note.revision());
}

#[test]
fn refuses_edit_based_on_an_older_revision() {
    let before = Note::from_source(DAILY_NOTE.to_owned());
    let current = Note::from_source(format!("{DAILY_NOTE}\r\nZapsáno zvenčí."));

    let edit = current.apply_edit(before.revision(), 0..0, "Jiná úprava");

    assert_eq!(
        edit,
        Err(EditError::StaleRevision {
            actual: current.revision()
        })
    );
}

#[test]
fn refuses_byte_range_inside_a_czech_character() {
    let note = Note::from_source("příliš".to_owned());

    let edit = note.apply_edit(note.revision(), 0..2, "p");

    assert_eq!(edit, Err(EditError::InvalidRange));
}
