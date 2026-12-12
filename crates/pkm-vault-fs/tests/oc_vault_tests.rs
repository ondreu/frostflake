//! Focused tests for public helpers in pkm-vault-fs that had no direct
//! integration test: sheet/canvas path predicates, folder scopes,
//! vault identity/fingerprint, time resolution, index dir, and name rules.

use std::path::Path;

use pkm_vault_fs::{
    FolderScope, batch_fingerprint, default_index_dir, is_canvas_path, is_not_markdown_path,
    is_sheet_path, resolve_now, time_zone_of, vault_id, vault_name, vault_path, vaults_root,
};

#[test]
fn sheet_and_canvas_path_predicates_are_extension_only_and_case_insensitive() {
    for path in ["Data.csv", "a/b.CSV", "x.y.csv"] {
        assert!(is_sheet_path(path), "{path}");
    }
    for path in ["Data.tsv", "Data.csv.md", "csv", ".csv", "Notes.md", ""] {
        assert!(!is_sheet_path(path), "{path}");
    }
    for path in ["Map.canvas", "a/b.CANVAS"] {
        assert!(is_canvas_path(path), "{path}");
        assert!(is_not_markdown_path(path), "{path}");
    }
    for path in ["Map.md", "Map.canvas.md", "canvas", ""] {
        assert!(!is_canvas_path(path), "{path}");
    }
    assert!(is_not_markdown_path("Data.CsV"));
    assert!(!is_not_markdown_path("Notes.md"));
    assert!(!is_not_markdown_path("Data.tsv"));
}

#[test]
fn folder_scope_contains_and_covers_are_component_wise() {
    let scope = FolderScope::new(&["Projects"]).unwrap();
    assert!(scope.contains("Projects/Plan.md"));
    assert!(!scope.contains("Projects2/Plan.md"));
    // The folder path itself lies inside the scope (starts_with is reflexive).
    assert!(scope.contains("Projects"));
    assert!(!scope.contains("../Projects/Plan.md"));
    let whole = FolderScope::new(&[""]).unwrap();
    assert!(whole.contains("Any/Deep/Note.md"));
    assert!(whole.covers(&scope));
    assert!(!scope.covers(&whole));
    assert_eq!(whole.folders(), vec!["".to_string()]);
    let multi = FolderScope::new(&["B", "A"]).unwrap();
    assert_eq!(multi.folders(), vec!["A".to_string(), "B".to_string()]);
    for bad in ["", "/abs", "../up", "a/../b", ".hidden"] {
        if bad.is_empty() {
            // "" as a folder means whole vault; empty list of folders is bad (see below).
            continue;
        }
        assert!(FolderScope::new(&[bad]).is_err(), "{bad}");
    }
    let empty: [&str; 0] = [];
    assert!(FolderScope::new(&empty).is_err());
}

#[test]
fn vault_id_is_stable_short_hex_and_path_sensitive() {
    let a = vault_id(Path::new("some/vault"));
    assert_eq!(a.len(), 16);
    assert!(
        a.chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
    assert_eq!(a, vault_id(Path::new("some/vault")));
    assert_ne!(a, vault_id(Path::new("some/other")));
    assert_ne!(a, vault_id(Path::new("some/vault/")));
}

#[test]
fn batch_fingerprint_is_deterministic_and_input_sensitive() {
    let one = batch_fingerprint(&serde_json::json!({"a": 1, "b": [1, 2]})).unwrap();
    assert_eq!(one.len(), 64);
    assert_eq!(
        one,
        batch_fingerprint(&serde_json::json!({"a": 1, "b": [1, 2]})).unwrap()
    );
    assert_ne!(
        one,
        batch_fingerprint(&serde_json::json!({"a": 1, "b": [1, 3]})).unwrap()
    );
    assert_ne!(
        batch_fingerprint(&"x").unwrap(),
        batch_fingerprint(&"y").unwrap()
    );
    // Empty input is still a stable 64-hex fingerprint (of "null"/"[]"/"" JSON).
    let empty = batch_fingerprint(&serde_json::json!([])).unwrap();
    assert_eq!(empty.len(), 64);
}

#[test]
fn resolve_now_accepts_only_offset_with_time_and_zone_names_round_trip() {
    let zoned = "2026-03-07T09:05:00+01:00[Europe/Prague]";
    assert_eq!(resolve_now(Some(zoned), None).unwrap(), zoned);
    assert_eq!(time_zone_of(zoned).as_deref(), Some("Europe/Prague"));
    assert_eq!(
        resolve_now(Some("2026-03-07T09:05:00Z"), None).unwrap(),
        "2026-03-07T09:05:00Z"
    );
    assert_eq!(time_zone_of("2026-03-07T09:05:00Z"), None);
    assert_eq!(time_zone_of("not a time"), None);
    for bad in [
        "2026-03-07",
        "2026-03-07T09:05:00",
        "2026-13-07T09:05:00+01:00",
        "garbage",
        "",
    ] {
        assert!(resolve_now(Some(bad), None).is_err(), "{bad:?}");
    }
    assert!(resolve_now(None, Some("No/Such_Zone_XYZ")).is_err());
    let generated = resolve_now(None, Some("UTC")).unwrap();
    assert!(generated.contains('T'), "{generated}");
}

#[test]
fn vault_name_and_paths_trim_and_reject_separators() {
    assert_eq!(vault_name("  Notes  ").unwrap(), "Notes");
    assert_eq!(vault_name("Můj vault").unwrap(), "Můj vault");
    for bad in ["", "   ", ".", "..", "a/b", "a\\b", "a\0b"] {
        assert!(vault_name(bad).is_err(), "{bad:?}");
    }
    let app = Path::new("/tmp/app-data");
    assert_eq!(vaults_root(app), app.join("vaults"));
    assert_eq!(vault_path(app, "Notes").unwrap(), app.join("vaults/Notes"));
    assert!(vault_path(app, "../escape").is_err());
}

#[test]
fn default_index_dir_is_none_when_off_and_stable_otherwise() {
    // Env-dependent: only assert the "off" contract and shape when enabled.
    // The test process may inherit PKM_INDEX_CACHE; save/restore around it.
    let saved = std::env::var_os("PKM_INDEX_CACHE");
    // SAFETY: single-threaded assertion w.r.t. other tests in this binary is
    // not guaranteed; keep the mutation window tiny and restore immediately.
    unsafe { std::env::set_var("PKM_INDEX_CACHE", "off") };
    assert_eq!(default_index_dir(Path::new("/any/vault")), None);
    match saved {
        Some(value) => unsafe { std::env::set_var("PKM_INDEX_CACHE", value) },
        None => unsafe { std::env::remove_var("PKM_INDEX_CACHE") },
    }
    if let Some(dir) = default_index_dir(Path::new("/any/vault")) {
        let text = dir.to_string_lossy();
        assert!(text.contains("frostflake"), "{text}");
        assert_eq!(dir, default_index_dir(Path::new("/any/vault")).unwrap());
    }
}
