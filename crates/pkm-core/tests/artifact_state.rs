use pkm_core::{
    EditError, Note,
    artifact_state::{MAX_RECORD_BYTES, MAX_STATE_BYTES, Record, RecordData, Section, StateError},
    merge::{Merge, merge3},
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

#[test]
fn concurrent_html_state_appends_union_deterministically_and_keep_surrounding_bytes() {
    let base = format!("<!doctype html>\n{OPEN}\n</script>\n<footer>keep</footer>");
    let ours = base.replace(
        "</script>",
        "{\"id\":\"b\",\"ts\":\"2026-02\",\"d\":\"b\",\"v\":2}\n</script>",
    );
    let theirs = base.replace(
        "</script>",
        "{\"id\":\"a\",\"ts\":\"2026-01\",\"d\":\"a\",\"v\":1}\n</script>",
    );
    let (Merge::Clean(result), Merge::Clean(reverse)) =
        (merge3(&base, &ours, &theirs), merge3(&base, &theirs, &ours))
    else {
        panic!("appends should merge")
    };
    assert_eq!(result, reverse);
    assert!(result.ends_with("</script>\n<footer>keep</footer>"));
    let section = Section::parse(&result).unwrap().unwrap();
    let ids: Vec<_> = section.records().into_iter().map(|r| r.id).collect();
    assert_eq!(ids, ["a", "b"]);
}

#[test]
fn inline_artifact_state_appends_merge_but_replacements_conflict() {
    let base = format!(
        "Before\n```artifact html\n<div>unchanged</div>\n{OPEN}\n{{\"id\":\"old\",\"ts\":\"2025-01\",\"d\":\"d\",\"v\":0}}\n</script>\n```\nAfter\n"
    );
    let ours = base.replace(
        "</script>",
        "{\"id\":\"a\",\"ts\":\"2026-01\",\"d\":\"d\",\"v\":1}\n</script>",
    );
    let theirs = base.replace(
        "</script>",
        "{\"id\":\"b\",\"ts\":\"2026-02\",\"d\":\"d\",\"v\":2}\n</script>",
    );
    assert!(matches!(merge3(&base, &ours, &theirs), Merge::Clean(_)));
    let replacement = base.replace(
        "{\"id\":\"old\",\"ts\":\"2025-01\",\"d\":\"d\",\"v\":0}",
        "{\"id\":\"x\",\"ts\":\"2026-03\",\"d\":\"d\",\"v\":3}",
    );
    let concurrent = base.replace(
        "{\"id\":\"old\",\"ts\":\"2025-01\",\"d\":\"d\",\"v\":0}",
        "{\"id\":\"y\",\"ts\":\"2026-04\",\"d\":\"d\",\"v\":4}",
    );
    assert_eq!(merge3(&base, &replacement, &concurrent), Merge::Conflict);
}

#[test]
fn concurrent_appends_can_merge_in_a_note_with_multiple_artifacts() {
    use pkm_core::merge::{Merge, merge3};
    let artifact = |body: &str| format!("```artifact html\n{OPEN}\n{body}</script>\n```\n");
    let left = "{\"id\":\"left\",\"ts\":\"2026-12-12T08:00:00Z\",\"d\":\"a\",\"v\":true}\n";
    let right = "{\"id\":\"right\",\"ts\":\"2026-12-12T08:00:01Z\",\"d\":\"b\",\"v\":false}\n";
    let note =
        |first: &str, second: &str| format!("# Note\n\n{}\n{}", artifact(first), artifact(second));
    assert_eq!(
        merge3(&note("", ""), &note(left, ""), &note(right, right)),
        Merge::Clean(note(&format!("{left}{right}"), right)),
    );
}
