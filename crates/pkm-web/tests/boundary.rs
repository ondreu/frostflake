use pkm_web::{EditOutcome, apply_edit, revision};

const DAILY: &str = "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\nCafé notes 👋🏽 with [[Research]].\r\n- [ ] Review [due:: 2026-12-05]\r\n%% hidden %%\r\n";

#[test]
fn revision_matches_core_and_is_lowercase_hex() {
    let revision = revision(DAILY.as_bytes()).unwrap();
    let core = pkm_core::Note::from_source(DAILY.to_owned())
        .revision()
        .to_string();
    assert_eq!(revision, core);
    assert_eq!(revision.len(), 64);
    assert!(
        revision
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    );
}

#[test]
fn edit_preserves_other_bytes_and_reports_conflicts() {
    let current = revision(DAILY.as_bytes()).unwrap();
    let start = DAILY.find("Café").unwrap();
    let end = start + "Café notes".len();
    let EditOutcome::Applied {
        revision: next,
        source,
    } = apply_edit(
        DAILY.as_bytes(),
        &current,
        start,
        end,
        "Updated notes".as_bytes(),
    )
    else {
        panic!("edit was not applied");
    };
    assert_eq!(source, DAILY.replacen("Café notes", "Updated notes", 1));
    assert_eq!(Some(next), revision(source.as_bytes()));

    assert_eq!(
        apply_edit(source.as_bytes(), &current, 0, 0, b"x"),
        EditOutcome::Conflict {
            current_revision: revision(source.as_bytes()).unwrap()
        }
    );
}

#[test]
fn rejects_invalid_input() {
    let current = revision(DAILY.as_bytes()).unwrap();
    let emoji = DAILY.find('👋').unwrap();
    assert_eq!(
        apply_edit(DAILY.as_bytes(), &current, emoji + 1, emoji + 2, b""),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_edit(DAILY.as_bytes(), &current, 5, 4, b""),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_edit(DAILY.as_bytes(), &current, 0, 1_000, b""),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_edit(b"\xff", &current, 0, 0, b""),
        EditOutcome::InvalidUtf8
    );
    assert_eq!(
        apply_edit(DAILY.as_bytes(), &current.to_uppercase(), 0, 0, b""),
        EditOutcome::InvalidRevision
    );
    assert_eq!(
        apply_edit(DAILY.as_bytes(), "abc", 0, 0, b""),
        EditOutcome::InvalidRevision
    );
    assert_eq!(revision(b"\xc3"), None);
}
