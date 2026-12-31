//! The Inbox capture definition, processing plans, and capture bytes:
//! one definition, byte-identical on every surface.
use pkm_inbox::{
    CaptureError, capture_source, is_capture, move_target, plan_archive, plan_move_into_note,
    plan_process, plan_turn_into_task, render_capture,
};

fn props(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[test]
fn capture_definition_matches_the_ui_rule() {
    assert_eq!(
        capture_source(&props(&[("inbox", "agent")])).as_deref(),
        Some("agent")
    );
    assert_eq!(
        capture_source(&props(&[("inbox", " Agent ")])).as_deref(),
        Some("Agent")
    );
    // processed markers: the source itself, or the flag.
    assert!(capture_source(&props(&[("inbox", "processed")])).is_none());
    assert!(capture_source(&props(&[("inbox", "PROCESSED")])).is_none());
    assert!(capture_source(&props(&[("inbox", "agent"), ("processed", "true")])).is_none());
    assert!(capture_source(&props(&[("inbox", "agent"), ("processed", "TRUE")])).is_none());
    assert!(is_capture(&props(&[
        ("inbox", "agent"),
        ("processed", "false")
    ])));
    // No usable source: not a capture.
    assert!(!is_capture(&props(&[("title", "x")])));
    assert!(!is_capture(&props(&[("inbox", "")])));
    assert!(!is_capture(&props(&[("inbox", "  ")])));
}

#[test]
fn processing_plans_follow_the_mode() {
    let flags = plan_process("flag", "Inbox/Capture.md", "Inbox/Processed");
    assert_eq!(flags, pkm_inbox::ProcessPlan::Flag);
    assert_eq!(
        plan_process("replace", "Inbox/Capture.md", "Inbox/Processed"),
        pkm_inbox::ProcessPlan::Replace
    );
    assert_eq!(
        plan_process("move", "Inbox/Capture.md", "Inbox/Processed"),
        pkm_inbox::ProcessPlan::Move("Inbox/Processed/Capture.md".into())
    );
    assert_eq!(
        plan_process("archive", "Inbox/Capture.md", "Inbox/Processed"),
        pkm_inbox::ProcessPlan::Archive("Inbox/Processed/Capture.md".into())
    );
    // Unknown mode refuses, never defaults.
    assert_eq!(
        plan_process("bogus", "Inbox/Capture.md", "Inbox/Processed"),
        pkm_inbox::ProcessPlan::Invalid
    );
    // Folder sanitising matches the UI's moveTarget exactly.
    assert_eq!(
        move_target("Inbox/Capture.md", ""),
        "Inbox/Processed/Capture.md"
    );
    assert_eq!(
        move_target("deep/nested/Capture.md", "/Inbox//Processed/"),
        "Inbox/Processed/Capture.md"
    );
    assert_eq!(
        move_target("Capture.md", "../Inbox/Processed"),
        "Inbox/Processed/Capture.md"
    );
    assert_eq!(
        move_target("Capture.md", "Archive\\Done"),
        "Archive/Done/Capture.md"
    );
}

#[test]
fn archive_is_move_then_flag() {
    let plan = plan_archive("Inbox/Capture.md", "Inbox/Processed");
    assert_eq!(plan.new_path, "Inbox/Processed/Capture.md");
    // The flag edit is the same one Process uses in flag mode.
    assert_eq!(plan.flag, pkm_inbox::ProcessPlan::Flag);
}

#[test]
fn capture_bytes_are_the_mcp_bytes() {
    let source = render_capture(
        "Pump check",
        "Photograph the nameplate.\n",
        "mobile",
        "2026-12-09T08:15:00Z",
        &["idea".into()],
    )
    .unwrap();
    assert_eq!(
        source,
        "---\ntitle: Pump check\ninbox: mobile\ncreated: 2026-12-09T08:15:00Z\ntags:\n  - idea\n---\n\nPhotograph the nameplate.\n"
    );
    // No tags key when there are none; empty body leaves the block alone.
    let bare = render_capture("Idea", "", "agent", "2026-12-09T08:15:00Z", &[]).unwrap();
    assert_eq!(
        bare,
        "---\ntitle: Idea\ninbox: agent\ncreated: 2026-12-09T08:15:00Z\n---\n"
    );
    // A title with a colon and quotes round-trips through the serializer.
    let quoted = render_capture(
        "Pump: \"check\"",
        "Body",
        "agent",
        "2026-12-09T08:15:00Z",
        &[],
    )
    .unwrap();
    assert!(
        quoted.starts_with("---\ntitle: \"Pump: \\\"check\\\"\"\n"),
        "{quoted}"
    );
    assert!(quoted.ends_with("Body\n"));
    // An invalid source and an empty title refuse; any other title is kept
    // as it was typed, also when no file could be called that.
    assert!(matches!(
        render_capture("Idea", "", "bad source", "2026-12-09T08:15:00Z", &[]),
        Err(CaptureError::InvalidSource(_))
    ));
    assert!(matches!(
        render_capture(" \n", "", "agent", "2026-12-09T08:15:00Z", &[]),
        Err(CaptureError::EmptyTitle)
    ));
    let odd = render_capture("a/b  c?", "", "agent", "2026-12-09T08:15:00Z", &[]).unwrap();
    assert!(odd.starts_with("---\ntitle: \"a/b  c?\"\n"), "{odd}");
    assert!(render_capture("!!!", "", "agent", "2026-12-09T08:15:00Z", &[]).is_ok());
}

#[test]
fn turn_into_task_composes_the_first_line() {
    let capture =
        "---\ntitle: Pump check\ninbox: mobile\n---\n\nPhotograph the nameplate.\nSecond line.\n";
    assert_eq!(
        plan_turn_into_task(capture).unwrap(),
        "Photograph the nameplate."
    );
    // A heading-only capture has nothing to turn into a task.
    let heading_only = "---\ninbox: agent\n---\n\n# Just a heading\n";
    assert!(plan_turn_into_task(heading_only).is_err());
    // A word with a # is text, and the line under a title makes a heading of it.
    let tag =
        "\u{feff}---\r\ninbox: agent\r\n...\r\n\r\nTitle\r\n===\r\n\r\n***\r\n#idea buy  milk\r\n";
    assert_eq!(plan_turn_into_task(tag).unwrap(), "#idea buy milk");
    let empty = "---\ninbox: agent\n---\n\n";
    assert!(plan_turn_into_task(empty).is_err());
}

#[test]
fn move_into_note_strips_frontmatter_and_appends() {
    let capture = "---\ntitle: Idea\ninbox: agent\ncreated: 2026-12-09\n---\n\nIdea body.\n";
    let append = plan_move_into_note("Meeting notes.md", "# Notes\n\nFirst.\n", capture).unwrap();
    assert_eq!(append.replacement, "\nIdea body.\n");
    assert!(!append.replacement.contains("inbox:"));
    // No trailing newline on the target: one is added, then the blank line.
    let no_nl = plan_move_into_note("Notes.md", "# Notes", capture).unwrap();
    assert_eq!(no_nl.replacement, "\n\nIdea body.\n");
    // CRLF target keeps its endings; the append uses LF after the blank line.
    let crlf = plan_move_into_note("Notes.md", "# Notes\r\n", capture).unwrap();
    assert_eq!(crlf.replacement, "\r\nIdea body.\n");
}

/// The cases the web's own copy of these rules is held to as well.
#[test]
fn names_are_the_ones_every_surface_gives() {
    let cases: serde_json::Value = serde_json::from_str(include_str!("names.json")).unwrap();
    let rows = |name: &str| cases[name].as_array().unwrap().clone();
    for row in rows("capture_file_name") {
        assert_eq!(
            pkm_inbox::capture_file_name(row[0].as_str().unwrap()).as_deref(),
            row[1].as_str(),
            "{row}"
        );
    }
    for row in rows("capture_path") {
        let number = usize::try_from(row[2].as_u64().unwrap()).unwrap();
        assert_eq!(
            pkm_inbox::capture_path(row[0].as_str().unwrap(), row[1].as_str().unwrap(), number),
            row[3].as_str().unwrap()
        );
    }
    for row in rows("has_capture_name") {
        assert_eq!(
            pkm_inbox::has_capture_name(row[0].as_str().unwrap()),
            row[1].as_bool().unwrap(),
            "{row}"
        );
    }
    for row in rows("title_file_name") {
        assert_eq!(
            pkm_inbox::title_file_name(row[0].as_str().unwrap()).as_deref(),
            row[1].as_str(),
            "{row}"
        );
    }
    for row in rows("capture_title") {
        assert_eq!(
            pkm_inbox::capture_title(row[0].as_str().unwrap()),
            row[1].as_str().unwrap(),
            "{row}"
        );
    }
}
