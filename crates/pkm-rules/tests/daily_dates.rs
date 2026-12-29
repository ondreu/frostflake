//! What a save adds to a daily note, and how a host tells that a note is one.

use pkm_rules::{DailyPlace, plan_saved};

const NOW: &str = "2026-12-20T10:00:00";

fn place<'a>(daily_notes: Option<&'a str>) -> DailyPlace<'a> {
    DailyPlace {
        rule: None,
        daily_notes,
        periodic_notes: None,
    }
}

fn saved(before: &str, after: &str, day: Option<&str>) -> String {
    let types = pkm_objects::object_notebook_types();
    let mut text = after.to_owned();
    if let Some(splice) = plan_saved(before, after, types.get("Daily"), day, NOW) {
        text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    text
}

#[test]
fn a_daily_note_is_told_by_its_place_or_its_type() {
    let day = Some("2026-03-05".to_owned());
    assert_eq!(place(None).day("Daily/2026-03-05.md", ""), day);
    assert_eq!(place(None).day("Notes/2026-03-05.md", ""), None);
    let typed = "---\ntype: Daily\n---\n";
    assert_eq!(place(None).day("Old/2026-03-05.md", typed), day);
    assert_eq!(place(None).day("Daily/Ideas.md", typed), None);
    let own = place(Some(r#"{"folder":"Journal","format":"DD.MM.YYYY"}"#));
    assert_eq!(own.day("Journal/05.03.2026.md", ""), day);
    assert_eq!(own.day("Journal/45.03.2026.md", ""), None);
}

#[test]
fn an_edit_writes_the_missing_day_and_dates_once() {
    let before = "---\ntype: Daily\n---\nOne\n";
    let first = saved(before, "---\ntype: Daily\n---\nTwo\n", Some("2026-03-05"));
    for line in [
        "date: 2026-03-05\n",
        "created: 2026-03-05\n",
        "updated: 2026-12-20T10:00:00",
    ] {
        assert_eq!(first.matches(line).count(), 1, "{first}");
    }
    assert!(first.ends_with("---\nTwo\n"));
    let second = saved(&first, &first.replace("Two", "Three"), Some("2026-03-05"));
    assert_eq!(second, first.replace("Two", "Three"));
}

#[test]
fn what_the_edit_itself_says_about_a_date_stays() {
    let before =
        "---\ntype: Daily\ndate: 2026-03-05\ncreated: 2026-03-05\nupdated: 2026-03-05\n---\n";
    let after = before.replace("date: 2026-03-05\nc", "date: 2020-01-01\nc");
    assert!(saved(before, &after, Some("2026-03-05")).contains("\ndate: 2020-01-01\n"));
    // Taken out on purpose: this save does not put it back.
    let without = before.replace("date: 2026-03-05\nc", "c");
    assert!(!saved(before, &without, Some("2026-03-05")).contains("\ndate:"));
    assert_eq!(saved(before, before, Some("2026-03-05")), before);
}

/// The first word of a daily note without properties starts at the byte where
/// its date goes: two patches there would be refused as overlapping.
#[test]
fn the_day_and_an_edit_at_the_very_start_are_one_patch() {
    use pkm_objects::{dates, schema::ByteSplice};
    let before = "Notes of day 2.\n";
    for (end, text) in [(5, "**Notes**"), (0, "My "), (0, "---\nmood: good\n---\n")] {
        let edit = ByteSplice {
            start_byte: 0,
            end_byte: end,
            replacement: text.into(),
        };
        let after = dates::apply(before, std::slice::from_ref(&edit));
        let splice = plan_saved(before, &after, None, Some("2026-12-27"), "").unwrap();
        let wanted = dates::apply(&after, std::slice::from_ref(&splice));
        assert!(wanted.contains("date: 2026-12-27\n"));
        let patches = dates::with_splice(before, &[edit], splice);
        assert_eq!(dates::apply(before, &patches), wanted);
        assert!(
            patches
                .windows(2)
                .all(|two| two[0].start_byte < two[1].start_byte),
            "{patches:?}"
        );
    }
}
