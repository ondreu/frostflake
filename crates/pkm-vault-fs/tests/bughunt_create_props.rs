//! Bughunt 2026-12-11 (D): `createNote` title handling.
//!
//! Titles with `/ \ : * ? " < > |`, leading dots, trailing spaces, very
//! long titles, duplicate titles (including titles that sanitize to the
//! same file name), and templates with missing variables. A title is
//! made a safe file name by one shared rule (`pkm_template::file_name_part`);
//! whatever it produces must be a portable path segment, must never
//! overwrite, and titles with nothing usable must be refused cleanly.

use std::fs;

use pkm_template::file_name_part;
use pkm_vault_fs::Vault;
use proptest::prelude::*;

const NOW: &str = "2026-12-11T10:00:00+01:00[Europe/Prague]";

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// For any title text, the sanitized file-name part is either empty
    /// or a portable segment on every platform (<= 255 UTF-16 units, no
    /// forbidden char, no trailing dot/space, not a reserved device name
    /// as a whole segment once `.md` is appended).
    #[test]
    fn file_name_part_always_portable(title in ".*") {
        let part = file_name_part(&title);
        if part.is_empty() {
            return Ok(());
        }
        prop_assert!(part.encode_utf16().count() <= 255, "too long: {part:?} from {title:?}");
        let segment = format!("{part}.md");
        prop_assert!(
            pkm_core::portable::check_segment(&segment).is_ok(),
            "segment {segment:?} from title {title:?} refused"
        );
        // No separator or control character survives.
        prop_assert!(!part.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\0']), "{part:?}");
        prop_assert!(!part.chars().any(char::is_control), "{part:?}");
    }

    /// Sanitizing is idempotent: a safe name stays itself.
    #[test]
    fn file_name_part_is_idempotent(title in ".*") {
        let once = file_name_part(&title);
        let twice = file_name_part(&once);
        prop_assert_eq!(once, twice);
    }
}

#[test]
fn forbidden_characters_become_dashes() {
    assert_eq!(file_name_part("a/b"), "a-b");
    assert_eq!(file_name_part("a\\b"), "a-b");
    assert_eq!(file_name_part("a:b*c?d\"e<f>g|h"), "a-b-c-d-e-f-g-h");
    assert_eq!(file_name_part("a/b\\c:d"), "a-b-c-d");
}

#[test]
fn leading_dots_and_trailing_spaces_are_trimmed() {
    assert_eq!(file_name_part("..hidden"), "hidden");
    assert_eq!(file_name_part("..."), "");
    assert_eq!(file_name_part("name   "), "name");
    assert_eq!(file_name_part("  name  "), "name");
    assert_eq!(file_name_part(". . ."), "");
    // Interior dots/spaces stay.
    assert_eq!(file_name_part("my.note v2"), "my.note v2");
}

#[test]
fn reserved_titles_get_the_underscore_prefix() {
    assert_eq!(file_name_part("CON"), "_CON");
    assert_eq!(file_name_part("nul.md"), "_nul.md");
    assert_eq!(file_name_part("COM1"), "_COM1");
    assert_eq!(file_name_part("lpt9 report"), "lpt9 report"); // stem is whole name with space: not reserved
    assert_eq!(file_name_part("CONSOLE"), "CONSOLE");
}

#[test]
fn very_long_titles_truncate_to_120_bytes_at_a_char_boundary() {
    let long = "a".repeat(500);
    let part = file_name_part(&long);
    assert_eq!(part.len(), 120);
    // Multi-byte chars: truncation must land on a boundary.
    let emoji = "😀".repeat(200);
    let part = file_name_part(&emoji);
    assert!(part.len() <= 120);
    assert!(part.chars().count() == 30, "{part:?}");
    // Truncation must not leave a trailing dot or space.
    let dotted = format!("{}....{}", "a".repeat(118), "b".repeat(50));
    let part = file_name_part(&dotted);
    assert!(!part.ends_with('.') && !part.ends_with(' '), "{part:?}");
}

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(f: &Fixture) -> Vault {
    Vault::open_with_batch_state(f.root.path(), f.state.path().join("batch")).unwrap()
}

#[test]
fn create_note_sanitizes_hostile_titles_and_refuses_empty_ones() {
    let f = fixture();
    let vault = open(&f);
    let receipt = vault
        .create_note("a/b:c*d?e", None, "body\n", None, NOW)
        .unwrap();
    assert_eq!(receipt.path, "a-b-c-d-e.md");
    assert!(f.root.path().join(&receipt.path).exists());

    for title in ["", "   ", "...", "***", "???", "/", "\\\\"] {
        let err = vault.create_note(title, None, "", None, NOW).unwrap_err();
        assert_eq!(err.code(), "invalid_title", "title {title:?}");
    }
}

#[test]
fn create_note_refuses_a_second_create_that_sanitizes_to_the_same_name() {
    let f = fixture();
    let vault = open(&f);
    let first = vault
        .create_note("a/b", None, "first\n", None, NOW)
        .unwrap();
    assert_eq!(first.path, "a-b.md");
    // "a-b" and "a\\b" sanitize to the same file: both must refuse
    // `exists`, never overwrite.
    for title in ["a-b", "a\\b", "A-B"] {
        let err = vault
            .create_note(title, None, "second\n", None, NOW)
            .unwrap_err();
        assert_eq!(err.code(), "exists", "title {title:?}: {err:?}");
    }
    let bytes = fs::read(f.root.path().join("a-b.md")).unwrap();
    // The heading keeps the caller's title as written; only the file
    // name is sanitized.
    assert_eq!(bytes, b"# a/b\n\nfirst\n".to_vec());
}

#[test]
fn create_note_template_missing_variables_are_kept_literal() {
    let f = fixture();
    fs::create_dir_all(f.root.path().join("Templates")).unwrap();
    fs::write(
        f.root.path().join("Templates/Meet.md"),
        "# {{title}}\n\nWeather: {{weather}}\nDate: {{date}}\n",
    )
    .unwrap();
    let vault = open(&f);
    let receipt = vault
        .create_note("Standup", None, "", Some("Templates/Meet.md"), NOW)
        .unwrap();
    let bytes = fs::read_to_string(f.root.path().join(&receipt.path)).unwrap();
    // Daily-template semantics: known variables render, unknown ones stay
    // as written (never silently dropped, never an error).
    assert!(bytes.contains("# Standup"), "{bytes:?}");
    assert!(bytes.contains("{{weather}}"), "{bytes:?}");
    assert!(bytes.contains("2026-12-11"), "{bytes:?}");
}

#[test]
fn create_note_from_template_refuses_titles_without_usable_characters() {
    let f = fixture();
    fs::create_dir_all(f.root.path().join("Templates")).unwrap();
    fs::write(f.root.path().join("Templates/T.md"), "# {{title}}\n").unwrap();
    let vault = open(&f);
    for title in ["... ", "***"] {
        let err = vault
            .create_note(title, None, "", Some("Templates/T.md"), NOW)
            .unwrap_err();
        assert_eq!(err.code(), "invalid_title", "title {title:?}");
    }
}

#[test]
fn create_note_long_title_lands_at_a_portable_path() {
    let f = fixture();
    let vault = open(&f);
    let title = "x".repeat(400);
    let receipt = vault.create_note(&title, None, "", None, NOW).unwrap();
    let segment = receipt.path.rsplit('/').next().unwrap();
    assert!(
        pkm_core::portable::check_segment(segment).is_ok(),
        "{segment:?}"
    );
    assert!(f.root.path().join(&receipt.path).exists());
}

#[test]
fn create_note_folder_traversal_is_refused() {
    let f = fixture();
    let vault = open(&f);
    for folder in ["../evil", "a/../b", ".obsidian", "a//b"] {
        let err = vault
            .create_note("N", Some(folder), "", None, NOW)
            .unwrap_err();
        assert_eq!(err.code(), "unsafe_path", "folder {folder:?}: {err:?}");
    }
    assert!(!f.root.path().join("../evil/N.md").exists());
}

#[test]
fn create_note_emoji_only_title_is_refused_cleanly() {
    // Current rule: a title needs at least one alphanumeric character.
    // An emoji-only title is refused with `invalid_title` (nothing
    // written), never a panic or a nameless file.
    let f = fixture();
    let vault = open(&f);
    let err = vault.create_note("😀🎉", None, "", None, NOW).unwrap_err();
    assert_eq!(err.code(), "invalid_title");
    assert!(fs::read_dir(f.root.path()).unwrap().next().is_none());
}
