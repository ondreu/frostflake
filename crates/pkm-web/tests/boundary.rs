use pkm_web::{EditOutcome, apply_patches, revision};
use serde_json::{Value, json};

const DAILY: &str = "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\nCafé notes 👋🏽 with [[Research]].\r\n- [ ] Review [due:: 2026-12-05]\r\n%% hidden %%\r\n";

const TWO_UNIT_FIXTURE: &str =
    include_str!("../../pkm-core/tests/fixtures/transaction/two-unit.json");

/// A one-element patch list, the way the editor sends a single range.
fn one(start: usize, end: usize, replacement: &str) -> Vec<u8> {
    json!([{ "startByte": start, "endByte": end, "replacement": replacement }])
        .to_string()
        .into_bytes()
}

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
    } = apply_patches(
        DAILY.as_bytes(),
        &current,
        &one(start, end, "Updated notes"),
    )
    else {
        panic!("edit was not applied");
    };
    assert_eq!(source, DAILY.replacen("Café notes", "Updated notes", 1));
    assert_eq!(Some(next), revision(source.as_bytes()));

    assert_eq!(
        apply_patches(source.as_bytes(), &current, &one(0, 0, "x")),
        EditOutcome::Conflict {
            current_revision: revision(source.as_bytes()).unwrap()
        }
    );
}

#[test]
fn several_patches_apply_together_or_not_at_all() {
    let current = revision(DAILY.as_bytes()).unwrap();
    let first = DAILY.find("Café").unwrap();
    let second = DAILY.find("Review").unwrap();
    let patches = json!([
        { "startByte": first, "endByte": first + "Café".len(), "replacement": "Tea" },
        { "startByte": second, "endByte": second + "Review".len(), "replacement": "Check" }
    ])
    .to_string();
    let EditOutcome::Applied { source, .. } =
        apply_patches(DAILY.as_bytes(), &current, patches.as_bytes())
    else {
        panic!("patches were not applied");
    };
    assert_eq!(
        source,
        DAILY
            .replacen("Café", "Tea", 1)
            .replacen("Review", "Check", 1)
    );

    // One bad patch in the list writes nothing.
    let bad = json!([
        { "startByte": first, "endByte": first + 1, "replacement": "" },
        { "startByte": 10_000, "endByte": 10_001, "replacement": "" }
    ])
    .to_string();
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, bad.as_bytes()),
        EditOutcome::InvalidRange
    );
}

#[test]
fn planned_fixture_applies_to_the_expected_bytes() {
    let fixture: Value = serde_json::from_str(TWO_UNIT_FIXTURE).unwrap();
    let source = fixture["source"].as_str().unwrap();
    let request = json!({ "steps": fixture["steps"] }).to_string();

    let answer: Value = serde_json::from_str(&pkm_core::transaction::plan_transaction_json(
        source, &request,
    ))
    .unwrap();
    assert_eq!(answer["patches"], fixture["patches"]);

    let current = revision(source.as_bytes()).unwrap();
    let patches = answer["patches"].to_string();
    let EditOutcome::Applied {
        revision: next,
        source: edited,
    } = apply_patches(source.as_bytes(), &current, patches.as_bytes())
    else {
        panic!("the fixture patches were not applied");
    };
    assert_eq!(edited, fixture["expected"].as_str().unwrap());
    assert_eq!(Some(next), revision(edited.as_bytes()));
}

#[test]
fn stale_revision_conflicts_and_overlap_is_refused() {
    let current = revision(DAILY.as_bytes()).unwrap();
    let stale = "0".repeat(64);
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &stale, &one(0, 0, "x")),
        EditOutcome::Conflict {
            current_revision: current.clone()
        }
    );

    let overlapping = json!([
        { "startByte": 0, "endByte": 5, "replacement": "" },
        { "startByte": 3, "endByte": 8, "replacement": "" }
    ])
    .to_string();
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, overlapping.as_bytes()),
        EditOutcome::Overlap
    );
}

#[test]
fn rejects_invalid_input() {
    let current = revision(DAILY.as_bytes()).unwrap();
    let emoji = DAILY.find('👋').unwrap();
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, &one(emoji + 1, emoji + 2, "")),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, &one(5, 4, "")),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, &one(0, 1_000, "")),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, b"not json"),
        EditOutcome::InvalidRange
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current, b"[\xff]"),
        EditOutcome::InvalidUtf8
    );
    assert_eq!(
        apply_patches(b"\xff", &current, &one(0, 0, "")),
        EditOutcome::InvalidUtf8
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), &current.to_uppercase(), &one(0, 0, "")),
        EditOutcome::InvalidRevision
    );
    assert_eq!(
        apply_patches(DAILY.as_bytes(), "abc", &one(0, 0, "")),
        EditOutcome::InvalidRevision
    );
    assert_eq!(revision(b"\xc3"), None);
}

#[cfg(feature = "bench")]
#[test]
fn reparse_bench_accepts_a_small_edit_and_refuses_an_out_of_range_one() {
    let source = "# Note\n\nA short paragraph.\n";
    let (status, json) = pkm_web::reparse_bench(source.as_bytes(), 0, 0, b"# ");
    assert_eq!(status, pkm_web::status::OK);
    let answer: Value = serde_json::from_str(&json).unwrap();
    assert!(answer["nodes"].as_u64().unwrap() > 0, "{answer}");

    let (status, _) = pkm_web::reparse_bench(source.as_bytes(), 0, source.len() + 1, b"x");
    assert_eq!(status, pkm_web::status::INVALID_RANGE);
}
