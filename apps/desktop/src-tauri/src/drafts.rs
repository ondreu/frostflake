//! The editor's persistent draft store (WEX-01/WEX-02) and the core merge
//! bridge for the desktop host.
//!
//! Drafts live in the app data folder, never inside the vault: one JSON
//! file per note under `drafts/<vault-id>/<note-hash>.json`, written
//! atomically (a temp file renamed over the target), so a crash mid-write
//! leaves either the old draft or the new one, never a torn file. The
//! vault id is the shared core's (`pkm_vault_fs::vault_id`), so drafts of
//! two vaults never collide. A draft is deleted once it is saved or its
//! conflict is answered.

use std::path::PathBuf;

/// A Source-view replacement carried on the same draft record (AND-02).
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct SourceDraftRecord {
    pub start: i64,
    pub end: i64,
    pub replacement: String,
    #[serde(rename = "baseRevision")]
    pub base_revision: String,
}

/// One unsaved editor draft, as the shared UI stores it (host.ts `NoteDraft`).
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct DraftRecord {
    pub path: String,
    #[serde(rename = "baseRevision")]
    pub base_revision: String,
    #[serde(rename = "baseText")]
    pub base_text: String,
    pub text: String,
    pub time: i64,
    /// Absent on records written before Source-view drafts existed.
    #[serde(default)]
    pub source: Option<SourceDraftRecord>,
}

/// The drafts folder for one vault under the app data folder.
fn vault_drafts_dir(data: &std::path::Path, vault_path: &std::path::Path) -> PathBuf {
    data.join("drafts").join(pkm_vault_fs::vault_id(vault_path))
}

/// The vault's folder was renamed: what was typed and not saved goes with it.
pub fn follow(data: &std::path::Path, old_id: &str, new_id: &str) -> std::io::Result<()> {
    let (from, to) = (
        data.join("drafts").join(old_id),
        data.join("drafts").join(new_id),
    );
    if old_id == new_id || !from.is_dir() {
        return Ok(());
    }
    if to.exists() {
        // Of a vault that was there before; its drafts are not this one's.
        let aside = (1..)
            .map(|count| to.with_extension(format!("old{count}")))
            .find(|aside| !aside.exists())
            .expect("numbers do not run out");
        std::fs::rename(&to, aside)?;
    }
    std::fs::rename(from, to)
}

/// The draft file for one note path: the vault-relative path's core
/// revision (a hash), so no note name ever becomes a filesystem path.
fn draft_file(dir: &std::path::Path, note_path: &str) -> PathBuf {
    let key = pkm_core::Note::from_source(note_path.to_owned())
        .revision()
        .to_string();
    dir.join(format!("{key}.json"))
}

/// Stores `draft` for the open vault, atomically (temp file, then rename).
pub fn put(
    data: &std::path::Path,
    vault_path: &std::path::Path,
    draft: &DraftRecord,
) -> Result<(), String> {
    let dir = vault_drafts_dir(data, vault_path);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let target = draft_file(&dir, &draft.path);
    let temp = dir.join(format!(".{}-{}", std::process::id(), draft.time));
    let bytes = serde_json::to_vec(draft).map_err(|error| error.to_string())?;
    std::fs::write(&temp, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &target).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        error.to_string()
    })?;
    Ok(())
}

/// Reads the stored draft for `note_path`, or `None` when none is held or
/// the stored record is unreadable (a torn or foreign file is treated as
/// absent, never as a draft to restore).
pub fn get(
    data: &std::path::Path,
    vault_path: &std::path::Path,
    note_path: &str,
) -> Option<DraftRecord> {
    let file = draft_file(&vault_drafts_dir(data, vault_path), note_path);
    let bytes = std::fs::read(file).ok()?;
    let draft: DraftRecord = serde_json::from_slice(&bytes).ok()?;
    (draft.path == note_path).then_some(draft)
}

/// Deletes the stored draft for `note_path`; absent is fine. Writes the
/// tombstone first (`<key>.cleared.json` with the clear time): a draft
/// whose `time` predates it is stale history and must never restore on
/// reopen (the gate-c8 resurrection).
pub fn clear(
    data: &std::path::Path,
    vault_path: &std::path::Path,
    note_path: &str,
    cleared_at: Option<i64>,
) {
    let dir = vault_drafts_dir(data, vault_path);
    let _ = std::fs::create_dir_all(&dir);
    let key = pkm_core::Note::from_source(note_path.to_owned())
        .revision()
        .to_string();
    let tombstone_file = dir.join(format!("{key}.cleared.json"));
    let cleared_at = cleared_at.unwrap_or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    });
    let marker = format!("{{\"path\":{note_path:?},\"clearedAt\":{cleared_at}}}");
    let _ = std::fs::write(&tombstone_file, marker);
    let file = draft_file(&dir, note_path);
    let _ = std::fs::remove_file(file);
}

/// The tombstone for `note_path`: when its draft was last cleared, or
/// `None` when never cleared (or the marker is unreadable).
pub fn tombstone(
    data: &std::path::Path,
    vault_path: &std::path::Path,
    note_path: &str,
) -> Option<i64> {
    let dir = vault_drafts_dir(data, vault_path);
    let key = pkm_core::Note::from_source(note_path.to_owned())
        .revision()
        .to_string();
    let bytes = std::fs::read(dir.join(format!("{key}.cleared.json"))).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    value.get("clearedAt")?.as_i64()
}

/// The outcome of one core three-way merge (host.ts `mergeNotes`).
#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum MergeOutcome {
    Clean { clean: bool, text: String },
    Conflict { clean: bool },
}

/// Merges `ours` and `theirs`, two edits of `base`, with the shared core
/// merge (`pkm_core::merge::merge3`, the sync auto-merge rules).
pub fn merge(base: &str, ours: &str, theirs: &str) -> MergeOutcome {
    match pkm_core::merge::merge3(base, ours, theirs) {
        pkm_core::merge::Merge::Clean(text) => MergeOutcome::Clean { clean: true, text },
        pkm_core::merge::Merge::Conflict => MergeOutcome::Conflict { clean: false },
    }
}
