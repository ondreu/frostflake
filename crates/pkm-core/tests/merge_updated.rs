//! Two devices edited the same object: `updated` keeps the later time.

use pkm_core::merge::{Merge, conflict_info, merge3};

fn note(updated: &str, status: &str, body: &str) -> String {
    format!("---\ntype: Book\nupdated: {updated}\nstatus: {status}\n---\n# Dune\n\n{body}\n")
}

const BASE: &str = "2026-12-20T08:00:00+01:00";
const EARLY: &str = "2026-12-22T10:00:00+01:00";
/// Earlier on the clock face, later as a moment.
const LATE: &str = "2026-12-22T09:30:00Z";

#[test]
fn the_later_time_wins_in_both_directions_with_both_edits() {
    let base = note(BASE, "Reading", "First.\n\nSecond.\n\nThird.");
    let ours = note(EARLY, "Read", "First.\n\nSecond.\n\nThird.");
    let theirs = note(LATE, "Reading", "First, changed.\n\nSecond.\n\nThird.");
    let wanted = Merge::Clean(note(LATE, "Read", "First, changed.\n\nSecond.\n\nThird."));
    assert_eq!(merge3(&base, &ours, &theirs), wanted);
    assert_eq!(merge3(&base, &theirs, &ours), wanted);
}

#[test]
fn a_first_time_an_equal_moment_and_crlf_settle_the_same_way() {
    let base = note("", "Reading", "Text.");
    let (ours, theirs) = (
        note(EARLY, "Reading", "Text."),
        note(LATE, "Reading", "Text."),
    );
    assert_eq!(merge3(&base, &ours, &theirs), Merge::Clean(theirs.clone()));
    let crlf = |text: &str| text.replace('\n', "\r\n");
    assert_eq!(
        merge3(&crlf(&base), &crlf(&theirs), &crlf(&ours)),
        Merge::Clean(crlf(&theirs))
    );
    let same = note("2026-12-22T10:30:00+01:00", "Reading", "Text.");
    assert_eq!(merge3(&base, &same, &theirs), merge3(&base, &theirs, &same));
}

#[test]
fn a_change_on_one_side_only_is_taken_as_it_is() {
    // The other device's clock ran ahead before; the newer edit still counts.
    let base = note(LATE, "Reading", "Text.");
    let ours = note(EARLY, "Reading", "Text.");
    let theirs = note(LATE, "Read", "Text.");
    assert_eq!(
        merge3(&base, &ours, &theirs),
        Merge::Clean(note(EARLY, "Read", "Text."))
    );
}

#[test]
fn a_real_conflict_does_not_name_updated() {
    let base = note(BASE, "Reading", "Text.");
    let ours = note(EARLY, "Read", "Text.");
    let theirs = note(LATE, "Lent", "Text.");
    assert_eq!(merge3(&base, &ours, &theirs), Merge::Conflict);
    let info = conflict_info(&base, &ours, &theirs).unwrap();
    assert_eq!((info.ours, info.theirs), (ours.clone(), theirs.clone()));
    assert!(!info.ranges.is_empty());
    // The same words in the body: only the body is named.
    let ours = note(EARLY, "Reading", "Mine.");
    let theirs = note(LATE, "Reading", "Yours.");
    let info = conflict_info(&base, &ours, &theirs).unwrap();
    assert_eq!(info.ranges.len(), 1);
    assert_eq!(&ours[info.ranges[0].ours.clone()], "Mine.\n");
}

#[test]
fn words_that_are_no_time_still_ask() {
    let base = note("a while ago", "Reading", "Text.");
    let ours = note("yesterday", "Reading", "Text.");
    let theirs = note("today", "Reading", "Text.");
    assert_eq!(merge3(&base, &ours, &theirs), Merge::Conflict);
}

#[test]
fn text_joined_at_the_end_meets_an_edit_at_the_start() {
    let note = |date: &str, first: &str, end: &str| {
        format!(
            "---\ntype: Book\nauthor: Herbert\ncreated: 1965-08-01\nupdated: {date}\n---\n{first}\n\nMiddle line.\n\nLast line.\n{end}"
        )
    };
    let base = note("2020-01-01", "First line.", "");
    let joined = "\nSecond text.\n\nIts end.\n";
    for (one, two, later) in [
        (
            "2026-12-22T20:50:16+00:00",
            "2026-12-22T20:50:16+00:00",
            "2026-12-22T20:50:16+00:00",
        ),
        (
            "2026-12-22T20:50:16+00:00",
            "2026-12-22T20:50:17+00:00",
            "2026-12-22T20:50:17+00:00",
        ),
    ] {
        let ours = note(one, "First line.", joined);
        let theirs = note(two, "First line, phone.", "");
        for merged in [merge3(&base, &ours, &theirs), merge3(&base, &theirs, &ours)] {
            let whole = note(later, "First line, phone.", joined);
            assert!(
                matches!(&merged, Merge::Clean(text) if *text == whole),
                "{merged:?}"
            );
        }
    }
}

#[test]
fn what_only_looks_like_a_time_never_wins() {
    let base = note(BASE, "Reading", "Text.");
    let theirs = note(LATE, "Reading", "Text.");
    for odd in [
        "2026-12-22T10:00:00-99:99",
        "2026-12-23T10:00:00+1:00",
        "2026-12-23T10:00:00.1234567890Z",
        "2026-12-23T10:00:00Z\n  and more",
    ] {
        let ours = note(odd, "Reading", "Text.");
        assert_eq!(merge3(&base, &ours, &theirs), Merge::Conflict, "{odd}");
        assert_eq!(merge3(&base, &theirs, &ours), Merge::Conflict, "{odd}");
    }
}

#[test]
fn a_quoted_key_is_the_same_property() {
    let quoted = |updated: &str, status: &str, key: &str| {
        note(updated, status, "Text.").replace("updated:", key)
    };
    let both = |base: &str, ours: &str, theirs: &str, wanted: &str| {
        for merged in [merge3(base, ours, theirs), merge3(base, theirs, ours)] {
            assert_eq!(merged, Merge::Clean(wanted.to_owned()));
        }
    };
    for key in ["\"updated\":", "'updated':", "updated :"] {
        // Written so on both devices, and on one of them.
        let base = quoted(BASE, "Reading", key);
        let wanted = quoted(LATE, "Read", key);
        let ours = quoted(EARLY, "Read", key);
        both(&base, &ours, &quoted(LATE, "Reading", key), &wanted);
        let plain = note(BASE, "Reading", "Text.");
        both(&plain, &ours, &note(LATE, "Reading", "Text."), &wanted);
        both(
            &plain,
            &quoted(BASE, "Read", key),
            &note(LATE, "Reading", "Text."),
            &wanted,
        );

        // A conflict elsewhere does not name it either.
        let theirs = quoted(LATE, "Reading", key).replace("Text.", "Yours.");
        let ours = quoted(EARLY, "Reading", key).replace("Text.", "Mine.");
        let info = conflict_info(&base, &ours, &theirs).unwrap();
        assert_eq!(info.ranges.len(), 1);
        assert_eq!(&ours[info.ranges[0].ours.clone()], "Mine.\n");
    }
}
