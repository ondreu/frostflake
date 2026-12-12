use pkm_core::{
    EditError, Note,
    artifact_state::{MAX_RECORD_BYTES, MAX_STATE_BYTES, Record, RecordData, Section, StateError},
};
use serde_json::json;

const OPEN: &str = r#"<script type="application/json" data-frostflake-state="ndjson">"#;

fn artifact(newline: &str, body: &str) -> String {
    format!("\u{feff}<p>Čau</p>{newline}{OPEN}{newline}{body}</script>{newline}<p>end</p>")
}

fn value(id: &str, ts: &str, content: serde_json::Value) -> Record {
    Record {
        id: id.into(),
        data: RecordData::Value {
            ts: ts.into(),
            d: "device".into(),
            v: content,
        },
    }
}

#[test]
fn append_preserves_crlf_and_escapes_markup() {
    let source = artifact("\r\n", "hand-edited line\r\n");
    let section = Section::parse(&source).unwrap().unwrap();
    let record = value("one", "2026-12-12T08:00:00Z", json!("</script><img>"));
    let patch = section.append(&record).unwrap();
    assert_eq!(patch.start_byte, source.find("</script>").unwrap());
    assert_eq!(patch.start_byte, patch.end_byte);
    assert!(patch.replacement.ends_with("\r\n"));
    assert!(patch.replacement.contains(r"\u003c/script>\u003cimg>"));

    let note = Note::from_source(source.clone());
    let saved = note.apply_patches(note.revision(), &[patch]).unwrap();
    assert!(
        saved
            .source()
            .starts_with(&source[..source.find("</script>").unwrap()])
    );
    assert!(saved.source().ends_with("</script>\r\n<p>end</p>"));
    let changed = Section::parse(saved.source()).unwrap().unwrap();
    assert_eq!(changed.records(), vec![record]);
    assert_eq!(
        section.content_without_state(),
        changed.content_without_state()
    );
    assert_ne!(section.revision(), changed.revision());
}

#[test]
fn read_applies_tombstones_and_orders_by_timestamp_then_id() {
    let source = artifact(
        "\n",
        concat!(
            "{\"id\":\"z\",\"ts\":\"2026-12-12T08:00:00Z\",\"d\":\"device\",\"v\":null}\n",
            "{\"id\":\"removed\",\"ts\":\"2026-12-12T07:00:00Z\",\"d\":\"device\",\"v\":true}\n",
            "{\"id\":\"a\",\"ts\":\"2026-12-12T08:00:00Z\",\"d\":\"device\",\"v\":false}\n",
            "malformed\n",
            "{\"id\":\"delete\",\"del\":\"removed\"}\n",
        ),
    );
    let section = Section::parse(&source).unwrap().unwrap();
    let ids: Vec<_> = section
        .records()
        .into_iter()
        .map(|record| record.id)
        .collect();
    assert_eq!(ids, ["a", "z"]);
}

#[test]
fn replace_retains_malformed_lines_and_refuses_a_stale_state_revision() {
    let unrecognized = concat!(
        "keep this hand edit   \n",
        "{\"id\":\"new-format\",\"ts\":\"now\",\"d\":\"device\",\"v\":null,\"extra\":true}\n",
    );
    let source = artifact("\n", unrecognized);
    let section = Section::parse(&source).unwrap().unwrap();
    let records = [value("one", "2026-12-12T08:00:00Z", json!(false))];
    let patch = section.replace(section.revision(), &records).unwrap();
    assert!(patch.replacement.starts_with(unrecognized));

    let note = Note::from_source(source.clone());
    let saved = note
        .apply_patches(note.revision(), std::slice::from_ref(&patch))
        .unwrap();
    let changed = Section::parse(saved.source()).unwrap().unwrap();
    assert_eq!(changed.records(), records);
    assert_eq!(
        changed.replace(section.revision(), &[]),
        Err(StateError::StateConflict)
    );

    let external = Note::from_source(source.replace("Čau", "external edit"));
    assert!(matches!(
        external.apply_patches(note.revision(), &[patch]),
        Err(EditError::StaleRevision { .. })
    ));
}

#[test]
fn writes_refuse_duplicate_ids_and_enforce_both_caps() {
    let source = artifact(
        "\n",
        "{\"id\":\"one\",\"ts\":\"now\",\"d\":\"device\",\"v\":null}\n",
    );
    let section = Section::parse(&source).unwrap().unwrap();
    assert_eq!(
        section.append(&value("one", "now", json!(1))),
        Err(StateError::DuplicateId)
    );
    let large = value("two", "now", json!("x".repeat(MAX_RECORD_BYTES)));
    assert_eq!(section.append(&large), Err(StateError::StateFull));

    let body = format!("{}\n", "x".repeat(MAX_STATE_BYTES - 1));
    let full = artifact("\n", &body);
    let section = Section::parse(&full).unwrap().unwrap();
    assert_eq!(
        section.append(&value("two", "now", json!(null))),
        Err(StateError::StateFull)
    );
    assert_eq!(
        section.replace(section.revision(), &[large]),
        Err(StateError::StateFull)
    );
}

#[test]
fn ambiguous_sections_are_refused() {
    assert!(Section::parse("<p>no state</p>").unwrap().is_none());
    for source in [
        format!("{OPEN}\nmissing close"),
        format!("{OPEN}\n</SCRIPT>\n</script>"),
        format!("{OPEN}\n</script>\n{OPEN}\n</script>"),
    ] {
        assert!(matches!(
            Section::parse(&source),
            Err(StateError::InvalidSection)
        ));
    }
}
