//! Version-history façade (T17) on a synthetic vault: listing and
//! reading go through the caller's history source with read-scope
//! checks; restoring writes the old bytes as a new version through the
//! ordinary revision-checked edit, leaving every other file's bytes
//! untouched; an unsynced vault answers the typed `no_history`.

use std::{collections::BTreeMap, fs};

use pkm_core::versions::NoteVersion;
use pkm_vault_fs::{FolderScope, HistoryError, HistorySource, Vault, VaultError};

const FIRST: &str = "\u{feff}# Plan\r\n\r\nfirst\r\n";
const SECOND: &str = "\u{feff}# Plan\r\n\r\nsecond\r\n";

/// A history source with two retained versions of Plan.md, newest first.
struct TwoVersions;

impl HistorySource for TwoVersions {
    fn versions(&self, path: &str) -> Result<Vec<NoteVersion>, HistoryError> {
        if path != "Plan.md" {
            return Err(HistoryError::NoHistory);
        }
        Ok(vec![
            NoteVersion {
                revision: pkm_core::Revision::of(SECOND.as_bytes()).to_string(),
                time: "2026-12-12 02.00".into(),
                device: "Phone".into(),
                size: SECOND.len() as u64,
            },
            NoteVersion {
                revision: pkm_core::Revision::of(FIRST.as_bytes()).to_string(),
                time: "2026-12-12 01.00".into(),
                device: "Phone".into(),
                size: FIRST.len() as u64,
            },
        ])
    }

    fn version_bytes(&self, path: &str, revision: &str) -> Result<Vec<u8>, HistoryError> {
        if path == "Plan.md" && revision == pkm_core::Revision::of(FIRST.as_bytes()).to_string() {
            return Ok(FIRST.as_bytes().to_vec());
        }
        if path == "Plan.md" && revision == pkm_core::Revision::of(SECOND.as_bytes()).to_string() {
            return Ok(SECOND.as_bytes().to_vec());
        }
        Err(HistoryError::NotFound)
    }
}

struct NoSource;

impl HistorySource for NoSource {
    fn versions(&self, _path: &str) -> Result<Vec<NoteVersion>, HistoryError> {
        Err(HistoryError::NoHistory)
    }

    fn version_bytes(&self, _path: &str, _revision: &str) -> Result<Vec<u8>, HistoryError> {
        Err(HistoryError::NoHistory)
    }
}

fn vault() -> (tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Plan.md"), SECOND).unwrap();
    fs::write(root.path().join("Other.md"), "untouched\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    (root, vault)
}

fn bytes_outside(root: &std::path::Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in fs::read_dir(root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() && path.file_name().unwrap() != "Plan.md" {
            files.insert(
                path.file_name().unwrap().to_string_lossy().into_owned(),
                fs::read(&path).unwrap(),
            );
        }
    }
    files
}

#[test]
fn restore_writes_the_old_bytes_as_a_new_version_and_touches_nothing_else() {
    let (root, vault) = vault();
    let before = bytes_outside(root.path());
    let listed = vault.note_versions(&TwoVersions, "Plan.md").unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].device, "Phone");
    assert_eq!(listed[1].size, FIRST.len() as u64);
    let receipt = vault
        .restore_note_version(&TwoVersions, "Plan.md", &listed[1].revision)
        .unwrap();
    assert_eq!(receipt.note.source(), FIRST);
    assert_eq!(
        fs::read(root.path().join("Plan.md")).unwrap(),
        FIRST.as_bytes()
    );
    assert_eq!(bytes_outside(root.path()), before);
    // The restored content is a real new version: listing it again
    // shows the restored bytes at the first revision.
    let bytes = vault
        .read_note_version(&TwoVersions, "Plan.md", &listed[1].revision)
        .unwrap();
    assert_eq!(bytes, FIRST.as_bytes());
}

#[test]
fn an_unsynced_vault_answers_no_history() {
    let (_root, vault) = vault();
    let error = vault.note_versions(&NoSource, "Plan.md").unwrap_err();
    assert_eq!(error.code(), "no_history");
    let error = vault
        .read_note_version(&NoSource, "Plan.md", "abc")
        .unwrap_err();
    assert_eq!(error.code(), "no_history");
}

#[test]
fn history_outside_the_read_scope_is_refused() {
    let (root, _vault) = vault();
    let mut scoped = Vault::open(root.path()).unwrap();
    scoped
        .set_scopes(Some(FolderScope::new(&["Elsewhere"]).unwrap()), None)
        .unwrap();
    let error = scoped.note_versions(&TwoVersions, "Plan.md").unwrap_err();
    assert!(matches!(error, VaultError::OutOfScope));
    drop(scoped);
    drop(root);
}

#[test]
fn compare_note_versions_lines_up_the_current_and_the_selected_version() {
    let (_root, vault) = vault();
    let listed = vault.note_versions(&TwoVersions, "Plan.md").unwrap();
    let compared = vault
        .compare_note_version(&TwoVersions, "Plan.md", &listed[1].revision)
        .unwrap();
    // FIRST is the older version; SECOND is the note now at the path.
    assert_eq!(compared.revision, listed[1].revision);
    let sides: Vec<(&str, &str)> = compared
        .lines
        .as_deref()
        .unwrap()
        .iter()
        .map(|line| (line.side.as_str(), line.text.as_str()))
        .collect();
    assert_eq!(
        sides,
        [
            ("same", "# Plan"),
            ("same", ""),
            ("note", "second"),
            ("copy", "first"),
        ]
    );
}
