// Outcomes are returned by value; rejection is a normal, cold path.
#![allow(clippy::result_large_err)]

use std::{
    collections::HashSet,
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use pkm_core::{EditError, Note, Revision};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::{
    SAVE_LOCK, Vault, VaultError,
    search::{fold, visit_files},
};

#[derive(Clone, Deserialize, JsonSchema, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BatchRequest {
    pub batch_id: String,
    pub items: Vec<BatchItem>,
    /// Why the client makes these changes, for the audit log: one line of at
    /// most 200 characters, without note text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The local time `create_note` items use, RFC 3339 with the UTC offset
    /// (`2026-03-07T09:05:00+01:00`). Without it, the current time in
    /// `time_zone`, or in the system's zone; the first apply fixes it, so a
    /// resend creates the same paths.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    /// An IANA time zone (`Europe/Prague`) for `now` when it is not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
}

#[derive(Clone, Deserialize, JsonSchema, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BatchItem {
    pub item_id: String,
    /// The note's path. A `create_note` item may leave it empty: the vault
    /// profile places the note; when given, it must be that place.
    #[serde(default)]
    pub path: String,
    pub operation: BatchOperation,
}

#[derive(Clone, Deserialize, JsonSchema, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum BatchOperation {
    Create {
        source: String,
        /// Set for creates resolved from `create_note`: missing folders on
        /// the path are created.
        #[serde(skip)]
        create_folders: bool,
    },
    /// Creates a note of a type from the vault profile: its folder, file
    /// name, properties, and template, with `{{date}}` and the like from the
    /// batch's `now`. `metadata` may set only the properties the type
    /// declares (not `title` or `type`); every required property must end up
    /// with a value. A note of the same name anywhere is an error (`exists`
    /// or `equivalent_exists`), never a second note.
    CreateNote {
        note_type: String,
        title: String,
        #[serde(default)]
        metadata: serde_json::Map<String, serde_json::Value>,
        /// Text after the type's template.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
    },
    Edit {
        expected_revision: String,
        start_byte: usize,
        end_byte: usize,
        replacement: String,
    },
    AppendTask {
        expected_revision: String,
        line: String,
    },
    /// Moves or renames the note, sheet (`.csv`), canvas (`.canvas`), or
    /// base (`.base`) to `new_path`, which keeps the extension (the folder
    /// must exist and the name must be free), and updates every link to it
    /// in notes and every canvas file card that shows it. `link_updates`
    /// must equal the list `preview_batch` returns for the same move; the move
    /// is rejected with `links_changed` otherwise. A move must be the only item
    /// of its batch.
    Move {
        expected_revision: String,
        new_path: String,
        #[serde(default)]
        link_updates: Vec<crate::moves::LinkUpdate>,
    },
    /// Renames the tag `from` and every tag below it to `to` in the notes
    /// this client may read: inline `#tags` and `tags`/`tag` frontmatter
    /// items, byte for byte, merging into an existing `to` (see
    /// `docs/tags.md`). The item's `path` stays empty, and it must be the only
    /// item of its batch. `plan` must equal the plan `preview_batch` returns
    /// for the same rename; it is rejected with `tags_changed` otherwise.
    RenameTag {
        from: String,
        to: String,
        #[serde(default)]
        plan: String,
    },
    /// Sets and removes top-level frontmatter keys; every other byte stays.
    SetFrontmatter {
        expected_revision: String,
        #[serde(default)]
        set: serde_json::Map<String, serde_json::Value>,
        #[serde(default)]
        remove: Vec<String>,
    },
    /// Deletes the note, sheet (`.csv`), canvas (`.canvas`), base
    /// (`.base`), or plain Excalidraw drawing at `path`, only while it is
    /// still at `expected_revision`. Inbound links are not rewritten:
    /// they break, and `preview_batch` and the applied outcome list them
    /// as `broken_links`. A concurrent change to a linking note after the
    /// preview may add broken links the preview did not list. A delete
    /// must be the only item of its batch, like a move, because the broken
    /// links are planned against the vault on disk.
    Delete { expected_revision: String },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BatchOutcome {
    Applied {
        revision: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recovery_id: Option<String>,
        /// Inbound links a delete broke, as `preview_batch` listed them
        /// (recomputed at apply time from the vault on disk).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        broken_links: Vec<crate::BrokenLink>,
        /// Notes whose link updates were not applied because they changed
        /// after the move was planned; fix their links by hand.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        link_conflicts: Vec<String>,
        /// Notes a tag rename did not change because they changed after the
        /// plan was checked; rename their tags by hand.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tag_conflicts: Vec<String>,
        /// Notes carrying the tag that a tag rename left alone, with reasons.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skipped_notes: Vec<crate::tag_rename::SkippedNote>,
        /// A delete's file, moved to the trash instead of removed: where
        /// it waits (`.trash/<original path>`, numbered on repeats).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        trash_path: Option<String>,
    },
    Skipped {
        reason: String,
        revision: Option<String>,
    },
    Rejected {
        reason: String,
        expected_revision: Option<String>,
        current_revision: Option<String>,
        related_path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recovery_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        link_problems: Vec<crate::LinkProblem>,
    },
}

#[derive(Serialize)]
pub struct BatchItemResult {
    pub item_id: String,
    pub path: String,
    #[serde(flatten)]
    pub outcome: BatchOutcome,
}

#[derive(Serialize)]
pub struct BatchResult {
    pub batch_id: String,
    pub items: Vec<BatchItemResult>,
    /// The time `create_note` items used, when the batch has any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
}

/// What applying one item would do, without writing.
#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PreviewOutcome {
    WouldApply {
        /// The revision the item expects, or `None` when it creates a note.
        current_revision: Option<String>,
        planned_revision: String,
        /// The replaced bytes as UTF-8 offsets in the note the item sees.
        start_byte: usize,
        end_byte: usize,
        removed: String,
        inserted: String,
        /// Where a move puts the note.
        #[serde(skip_serializing_if = "Option::is_none")]
        new_path: Option<String>,
        /// The link updates a move needs; copy them into `apply_batch`.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        link_updates: Vec<crate::moves::LinkUpdate>,
        /// The byte updates of a tag rename, by note.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        tag_updates: Vec<crate::moves::LinkUpdate>,
        /// Notes carrying the tag that a tag rename leaves alone.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        skipped_notes: Vec<crate::tag_rename::SkippedNote>,
        /// The plan of a tag rename; copy it into `apply_batch`.
        #[serde(skip_serializing_if = "Option::is_none")]
        plan: Option<String>,
        /// The inbound links a delete would break.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        broken_links: Vec<crate::BrokenLink>,
        /// Where a delete would move the file in the trash.
        #[serde(skip_serializing_if = "Option::is_none")]
        trash_path: Option<String>,
    },
    WouldSkip {
        reason: String,
        revision: Option<String>,
    },
    Rejected {
        reason: String,
        expected_revision: Option<String>,
        current_revision: Option<String>,
        related_path: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        link_problems: Vec<crate::LinkProblem>,
    },
}

#[derive(Debug, Serialize)]
pub struct PreviewItem {
    pub item_id: String,
    pub path: String,
    #[serde(flatten)]
    pub outcome: PreviewOutcome,
}

#[derive(Debug, Serialize)]
pub struct BatchPreview {
    pub batch_id: String,
    pub items: Vec<PreviewItem>,
    /// The time `create_note` items used, when the batch has any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
}

/// One journaled batch as [`Vault::inspected_batch`] reads it: the original
/// request (when the journal kept it) and each item's recorded outcome and
/// replaced bytes.
#[derive(Clone)]
pub struct InspectedBatch {
    pub request: Option<BatchRequest>,
    pub entries: Vec<Option<InspectedEntry>>,
}

/// One journal entry as inspection sees it: the outcome and the bytes the
/// item replaced (captured at apply time).
#[derive(Clone)]
pub struct InspectedEntry {
    pub outcome: Option<BatchOutcome>,
    pub before_bytes: Option<Vec<u8>>,
}

/// One item of a journaled batch with the bytes it replaced, for
/// `explain_change` and `undo_batch`. `before_bytes` is the base note's
/// bytes as the apply captured them into the journal (for a delete, the
/// deleted note's bytes); it is `None` for creates (nothing replaced) and
/// for journals written before replaced bytes were kept — undo refuses
/// those as `not_undoable` rather than guessing.
#[derive(Debug)]
pub struct InspectedItem {
    pub item_id: String,
    pub path: String,
    /// `create`, `edit`, `append_task`, `set_frontmatter`, `move`,
    /// `tag_rename`, or `delete`.
    pub kind: String,
    /// `applied`, `skipped`, or `rejected`.
    pub status: String,
    pub base_revision: Option<String>,
    pub after_revision: Option<String>,
    pub new_path: Option<String>,
    /// For a move: the path it moved from.
    pub moved_from: Option<String>,
    /// Other notes the item changed (a move's link updates, a tag rename's
    /// notes): their paths, after the move where applicable.
    pub other_paths: Vec<String>,
    /// The bytes the item replaced, as captured at apply time into the
    /// journal (see [`InspectedItem`]).
    pub before_bytes: Option<Vec<u8>>,
}

/// Reads a journaled batch and resolves each item's replaced bytes from
/// the journal, captured at apply time. Callers treat a missing
/// `before_bytes` on an applied edit/delete as `not_undoable`.
pub fn inspected_batch_bytes(
    vault: &Vault,
    batch_id: &str,
) -> Result<crate::digest::InspectedBatchBytes, VaultError> {
    let inspected = vault
        .inspected_batch(batch_id)?
        .ok_or(VaultError::UndoNotFound)?;
    let request = inspected.request.clone();
    let mut items = Vec::new();
    for (index, item) in request
        .as_ref()
        .map(|r| r.items.clone())
        .unwrap_or_default()
        .iter()
        .enumerate()
    {
        let entry = inspected.entries.get(index).cloned().flatten();
        let outcome = entry.as_ref().and_then(|entry| entry.outcome.clone());
        let captured = entry.and_then(|entry| entry.before_bytes);
        let (status, after_revision) = match &outcome {
            Some(BatchOutcome::Applied { revision, .. }) => {
                ("applied".to_owned(), Some(revision.clone()))
            }
            Some(BatchOutcome::Skipped { .. }) => ("skipped".to_owned(), None),
            Some(BatchOutcome::Rejected { .. }) => ("rejected".to_owned(), None),
            None => ("pending".to_owned(), None),
        };
        let (base_revision, new_path, kind) = match &item.operation {
            BatchOperation::Create { .. } | BatchOperation::CreateNote { .. } => {
                (None, None, "create")
            }
            BatchOperation::Edit {
                expected_revision, ..
            } => (Some(expected_revision.clone()), None, "edit"),
            BatchOperation::AppendTask {
                expected_revision, ..
            } => (Some(expected_revision.clone()), None, "append_task"),
            BatchOperation::SetFrontmatter {
                expected_revision, ..
            } => (Some(expected_revision.clone()), None, "set_frontmatter"),
            BatchOperation::Move {
                expected_revision,
                new_path,
                ..
            } => (
                Some(expected_revision.clone()),
                Some(new_path.clone()),
                "move",
            ),
            BatchOperation::RenameTag { .. } => (None, None, "tag_rename"),
            BatchOperation::Delete { expected_revision } => {
                (Some(expected_revision.clone()), None, "delete")
            }
        };
        let (other_paths, moved_from) = match &item.operation {
            BatchOperation::Move {
                new_path,
                link_updates,
                ..
            } => {
                // Link updates name notes at their after-move paths; the
                // moved note's own updates are part of the move itself.
                let mut others: Vec<String> = link_updates
                    .iter()
                    .map(|update| update.path.clone())
                    .filter(|path| path != new_path)
                    .collect();
                others.sort();
                others.dedup();
                (others, Some(item.path.clone()))
            }
            _ => (Vec::new(), None),
        };
        items.push(InspectedItem {
            item_id: item.item_id.clone(),
            path: item.path.clone(),
            kind: kind.to_owned(),
            status,
            base_revision,
            after_revision,
            new_path,
            moved_from,
            other_paths,
            before_bytes: captured,
        });
    }
    Ok(crate::digest::InspectedBatchBytes {
        batch_id: batch_id.to_owned(),
        items,
        has_request: request.is_some(),
    })
}

pub(crate) struct BatchStore {
    directory: Dir,
    /// Derived from the vault path; names the shared lock file.
    pub(crate) namespace: String,
    /// Prefix of journal names: the namespace, or the namespace and a client
    /// key, so an authenticated client never sees another client's receipts.
    journals: String,
    /// Give up on the lock after two seconds instead of waiting (test
    /// recovery mode, where the desktop and MCP share one state directory).
    pub(super) bounded_lock_wait: bool,
}

impl BatchStore {
    /// Lists unfinished journals of this vault for [`Vault::check_state`].
    pub(crate) fn check(&self, check: &mut crate::check::StateCheck) -> io::Result<()> {
        let shared = format!("{}-", self.namespace);
        let client = format!("{}.", self.namespace);
        let mut names: Vec<String> = Vec::new();
        for entry in self.directory.entries()? {
            let name = entry?.file_name();
            if crate::check::is_name(&name, &shared, ".json")
                || crate::check::is_name(&name, &client, ".json")
            {
                names.extend(name.to_str().map(str::to_owned));
            }
        }
        names.sort();
        for name in names {
            let journal = match self.load(&name) {
                Ok(Some(journal)) => journal,
                Ok(None) => continue,
                Err(_) => {
                    check.damaged.push(name);
                    continue;
                }
            };
            let mut unstarted = false;
            for (index, entry) in journal.entries.iter().enumerate() {
                match entry {
                    Some(Entry::Pending {
                        after_revision,
                        recovery_id,
                        link_revisions,
                        ..
                    }) => check
                        .pending_batch_items
                        .push(crate::check::PendingBatchItem {
                            journal: name.clone(),
                            index,
                            after_revision: after_revision.clone(),
                            recovery_id: recovery_id.clone(),
                            link_notes: link_revisions
                                .iter()
                                .map(|(path, _)| path.clone())
                                .collect(),
                        }),
                    Some(Entry::Done(_)) | Some(Entry::DoneWithBytes { .. }) => {}
                    None => unstarted = true,
                }
            }
            if unstarted {
                check.unstarted_batch_journals.push(name);
            }
        }
        Ok(())
    }

    pub(crate) fn set_client(&mut self, client: &str) {
        let key = Note::from_source(client.to_owned()).revision().to_string();
        self.journals = format!("{}.{}", self.namespace, &key[..16]);
    }

    pub(crate) fn try_clone(&self) -> io::Result<Self> {
        Ok(Self {
            directory: self.directory.try_clone()?,
            namespace: self.namespace.clone(),
            journals: self.journals.clone(),
            bounded_lock_wait: self.bounded_lock_wait,
        })
    }

    pub(crate) fn lock(&self) -> io::Result<File> {
        self.lock_with(true)
            .map(|lock| lock.expect("a created lock file exists"))
    }

    /// Takes the lock for reading without creating the lock file, so a
    /// read-only listing works on a full disk. No lock file means no write
    /// has ever run, and state files are replaced atomically, so there is
    /// nothing to wait for.
    pub(crate) fn lock_for_reading(&self) -> io::Result<Option<File>> {
        self.lock_with(false)
    }

    fn lock_with(&self, create: bool) -> io::Result<Option<File>> {
        let lock = match self.directory.open_with(
            format!("{}.lock", self.namespace),
            OpenOptions::new()
                .write(true)
                .create(create)
                .follow(FollowSymlinks::No),
        ) {
            Ok(lock) => lock.into_std(),
            Err(error) if !create && error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        if self.bounded_lock_wait {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            loop {
                match crate::file_lock::try_lock(&lock) {
                    Ok(()) => break,
                    Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                        std::thread::sleep(std::time::Duration::from_millis(25));
                    }
                    // Past the deadline the holder is simply slow, not gone:
                    // fall through to the blocking lock instead of failing
                    // the write (BUG-D2, desktop-explore).
                    Err(fs::TryLockError::WouldBlock) => {
                        crate::file_lock::lock(&lock)?;
                        break;
                    }
                    Err(error) => return Err(error.into()),
                }
            }
        } else {
            crate::file_lock::lock(&lock)?;
        }
        Ok(Some(lock))
    }

    fn load(&self, name: &str) -> io::Result<Option<Journal>> {
        self.load_record(name, "batch journal")
    }

    pub(crate) fn load_record<T: serde::de::DeserializeOwned + Serialize>(
        &self,
        name: &str,
        description: &str,
    ) -> io::Result<Option<T>> {
        match self.directory.open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(mut file) => {
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes)?;
                crate::sealed::unseal(&bytes, description).map(Some)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn save(&self, name: &str, journal: &Journal) -> io::Result<()> {
        self.save_record(name, journal)
    }

    pub(crate) fn save_record(&self, name: &str, record: &impl Serialize) -> io::Result<()> {
        let mut staged = crate::staging::StagedFile::new(&self.directory)?;
        staged.write_all(&crate::sealed::seal(record)?)?;
        crate::durable::sync_file(staged.as_file(), "journal_file")?;
        staged.replace(name)?;
        crate::durable::sync_directory_after(&self.directory, "journal_directory")
    }

    /// Commits an already durable record in the same private directory.
    pub(crate) fn publish_record(&self, pending: &str, receipt: &str) -> io::Result<()> {
        crate::rename::rename_no_replace(
            &self.directory,
            pending.as_ref(),
            &self.directory,
            receipt.as_ref(),
        )?;
        crate::durable::sync_directory_after(&self.directory, "journal_directory")
    }
}

#[derive(Deserialize, Serialize)]
struct Journal {
    request_hash: String,
    entries: Vec<Option<Entry>>,
    /// The resolved `now` of a batch with `create_note` items, or the time a
    /// caller-planned batch first used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    now: Option<String>,
    /// Identity of the caller inputs of a caller-planned batch (an object or
    /// a capture). A resend with the same fingerprint keeps this journal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input_fingerprint: Option<String>,
    /// The full batch request, kept so a past batch can be explained and
    /// undone byte-exactly (the bytes each item replaced) after the fact.
    /// Absent in journals written before this field existed; those batches
    /// can be explained from the audit log but not undone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request: Option<BatchRequest>,
}

#[derive(Deserialize, Serialize)]
enum Entry {
    Pending {
        after_revision: String,
        #[serde(default)]
        recovery_id: Option<String>,
        /// For a move: each linking note's planned revision after its updates;
        /// for a tag rename, each changed note's.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        link_revisions: Vec<(String, String)>,
        /// For a tag rename: the updates still to apply on a replay.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tag_updates: Vec<crate::moves::LinkUpdate>,
        /// For a delete: the inbound links it breaks, recomputed on a
        /// replay from the vault on disk.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        broken_links: Vec<crate::BrokenLink>,
        /// For a move or delete of a pinned note: the pin file's planned
        /// text and the base it was planned from, so a replay finishes the
        /// pin update. Absent when the note is not pinned.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pinned: Option<(String, String)>,
        /// The bytes this item replaces (its base note, or a deleted
        /// note's bytes), so a later undo can restore them byte-exactly.
        /// Captured at apply time, before the write; absent in journals
        /// written before this field existed, which undo refuses.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_bytes: Option<Vec<u8>>,
    },
    Done(BatchOutcome),
    /// A finished item that also keeps the bytes it replaced, so undo can
    /// restore them byte-exactly after the pending entry is gone.
    DoneWithBytes {
        outcome: BatchOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_bytes: Option<Vec<u8>>,
    },
}

pub(crate) enum Prepared {
    /// The note, and whether missing folders on its path are created.
    Create(Note, bool),
    Edit {
        note: Note,
        base: Revision,
        start: usize,
        end: usize,
        replacement: String,
    },
    Move(crate::moves::PlannedMove),
    RenameTag(crate::tag_rename::PlannedTagRename),
    Delete(PlannedDelete),
}

/// A planned delete: the file's revision before removal and the inbound
/// links it would break.
pub(crate) struct PlannedDelete {
    pub(crate) base: Revision,
    pub(crate) trash_path: String,
    pub(crate) broken_links: Vec<crate::BrokenLink>,
    /// The pin file's new text and its planned revision, when the deleted
    /// note was pinned: the entry is removed in the same batch.
    pub(crate) pinned: Option<(Revision, String)>,
    /// The deleted file's bytes, captured at plan time so undo can
    /// re-create it byte-exactly.
    pub(crate) before_bytes: Option<Vec<u8>>,
}

/// A batch that holds a move, a delete, or a tag rename holds nothing
/// else, because each plans against the vault on disk.
fn alone_rule(items: &[BatchItem]) -> bool {
    items.len() > 1
        && items.iter().any(|item| {
            matches!(
                item.operation,
                BatchOperation::Move { .. }
                    | BatchOperation::RenameTag { .. }
                    | BatchOperation::Delete { .. }
            )
        })
}

impl BatchItem {
    /// The path a successful item leaves its result at.
    fn written_path(&self) -> &str {
        match &self.operation {
            BatchOperation::Move { new_path, .. } => new_path,
            _ => &self.path,
        }
    }
}

impl Prepared {
    fn revision(&self) -> String {
        match self {
            Self::Create(note, _) | Self::Edit { note, .. } => note.revision().to_string(),
            Self::Move(planned) => planned.note.revision().to_string(),
            Self::RenameTag(planned) => planned.plan.clone(),
            Self::Delete(planned) => planned.base.to_string(),
        }
    }

    pub(crate) fn planned_write<'a>(
        &self,
        item: &'a BatchItem,
        batch_id: &'a str,
        reason: Option<&'a str>,
    ) -> crate::audit::PlannedWrite<'a> {
        let kind = match item.operation {
            BatchOperation::Create { .. } | BatchOperation::CreateNote { .. } => "create",
            BatchOperation::Edit { .. } => "edit",
            BatchOperation::AppendTask { .. } => "append_task",
            BatchOperation::SetFrontmatter { .. } => "set_frontmatter",
            BatchOperation::Move { .. } => "move",
            BatchOperation::RenameTag { .. } => "tag_rename",
            BatchOperation::Delete { .. } => "delete",
        };
        let (base, planned, start, end, inserted) = match self {
            Self::Create(note, _) => (None, note.revision(), 0, 0, note.source().len()),
            Self::Edit {
                note,
                base,
                start,
                end,
                replacement,
            } => (
                Some(*base),
                note.revision(),
                *start,
                *end,
                replacement.len(),
            ),
            Self::Move(planned) => (Some(planned.base), planned.base, 0, 0, 0),
            Self::Delete(planned) => (Some(planned.base), planned.base, 0, 0, 0),
            Self::RenameTag(_) => unreachable!("tag renames apply through apply_tag_rename"),
        };
        crate::audit::PlannedWrite {
            kind,
            batch: Some((batch_id, &item.item_id)),
            path: &item.path,
            new_path: None,
            base,
            planned,
            start,
            end,
            inserted,
            reason,
        }
    }
}

/// A stable identity for the caller inputs of a caller-planned write. `now`
/// is deliberately absent: it is a time hint fixed at the first attempt in
/// the journal, not part of the request's identity.
pub fn batch_fingerprint(inputs: &impl serde::Serialize) -> Result<String, VaultError> {
    let text = serde_json::to_string(inputs).map_err(io::Error::other)?;
    Ok(Note::from_source(text).revision().to_string())
}

pub(crate) fn journal_name(store: &BatchStore, batch_id: &str) -> String {
    let key = Note::from_source(batch_id.to_owned()).revision();
    format!("{}-{key}.json", store.journals)
}

impl Vault {
    /// Checks every frontmatter edit in a batch against the note's declared
    /// object type before anything is written. The normalized values replace
    /// the caller's, so the write path needs no second copy of the rule.
    pub(crate) fn normalize_property_kinds(
        &self,
        request: &mut BatchRequest,
    ) -> Result<(), VaultError> {
        for item in &mut request.items {
            let BatchOperation::SetFrontmatter { set, .. } = &mut item.operation else {
                continue;
            };
            let Ok(note) = self.read_note(Path::new(&item.path)) else {
                continue;
            };
            *set = self.checked_frontmatter(note.source(), set)?;
        }
        Ok(())
    }

    /// Enables batching for clients sharing the same existing state directory.
    pub fn open_with_batch_state(
        root: impl AsRef<Path>,
        state: impl AsRef<Path>,
    ) -> Result<Self, VaultError> {
        let root = fs::canonicalize(root)?;
        let state = fs::canonicalize(state)?;
        if state.starts_with(&root) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "batch state must be outside the vault",
            )
            .into());
        }
        let namespace = Note::from_source(
            root.to_str()
                .ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "vault path must be UTF-8 for batch state",
                    )
                })?
                .to_owned(),
        )
        .revision()
        .to_string();
        let mut vault = Self::open(root)?;
        vault.batch_store = Some(BatchStore {
            directory: Dir::open_ambient_dir(state, ambient_authority())?,
            journals: namespace.clone(),
            namespace,
            bounded_lock_wait: false,
        });
        Ok(vault)
    }

    pub fn can_batch(&self) -> bool {
        self.batch_store.is_some()
    }

    /// Applies an ordered batch and records each item separately before moving to the next.
    /// Plans a batch with the same validation as [`Vault::apply_batch`] and
    /// reports each item's outcome and exact change without writing anything,
    /// journal included. Items see the planned results of earlier items. The
    /// preview ignores whether the batch ID was already applied.
    pub fn preview_batch(&self, request: &BatchRequest) -> Result<BatchPreview, VaultError> {
        let mut ids = HashSet::new();
        if !valid_id(&request.batch_id)
            || !(1..=6).contains(&request.items.len())
            || request
                .items
                .iter()
                .any(|item| !valid_id(&item.item_id) || !ids.insert(&item.item_id))
        {
            return Err(VaultError::InvalidBatch);
        }
        crate::audit::valid_reason(request.reason.as_deref())?;
        let mut typed_now = None;
        let mut working = if crate::typed::has_typed(request) {
            let now =
                crate::typed::resolve_now(request.now.as_deref(), request.time_zone.as_deref())?;
            let mut resolved = request.clone();
            self.resolve_typed(&mut resolved, &now)?;
            typed_now = Some(now);
            resolved
        } else {
            request.clone()
        };
        self.normalize_property_kinds(&mut working)?;
        let request = &working;
        let planned: std::cell::RefCell<std::collections::HashMap<String, Note>> =
            Default::default();
        let mut items = Vec::with_capacity(request.items.len());
        for item in &request.items {
            let read = |path: &Path| -> Result<Note, VaultError> {
                let key = path.to_str().unwrap_or_default();
                match planned.borrow().get(key) {
                    Some(note) => Ok(Note::from_source(note.source().to_owned())),
                    None => self.read_note(path),
                }
            };
            let exists = |path: &str| planned.borrow().contains_key(path);
            let before = read(Path::new(&item.path)).ok();
            let prepared = if alone_rule(&request.items) {
                Err(item.rejected("move_not_alone", None, None))
            } else {
                self.prepare_with(item, &read, &exists)
            };
            let outcome = match prepared {
                Ok(Prepared::Move(planned)) => PreviewOutcome::WouldApply {
                    current_revision: Some(planned.base.to_string()),
                    planned_revision: planned.note.revision().to_string(),
                    start_byte: 0,
                    end_byte: 0,
                    removed: String::new(),
                    inserted: String::new(),
                    new_path: Some(planned.to),
                    link_updates: planned.updates,
                    tag_updates: Vec::new(),
                    skipped_notes: Vec::new(),
                    plan: None,
                    broken_links: Vec::new(),
                    trash_path: None,
                },
                Ok(Prepared::RenameTag(planned)) => PreviewOutcome::WouldApply {
                    current_revision: None,
                    planned_revision: planned.plan.clone(),
                    start_byte: 0,
                    end_byte: 0,
                    removed: String::new(),
                    inserted: String::new(),
                    new_path: None,
                    link_updates: Vec::new(),
                    tag_updates: planned.updates,
                    skipped_notes: planned.skipped,
                    plan: Some(planned.plan),
                    broken_links: Vec::new(),
                    trash_path: None,
                },
                Ok(Prepared::Delete(planned)) => PreviewOutcome::WouldApply {
                    current_revision: Some(planned.base.to_string()),
                    planned_revision: planned.base.to_string(),
                    start_byte: 0,
                    end_byte: 0,
                    removed: String::new(),
                    inserted: String::new(),
                    new_path: None,
                    link_updates: Vec::new(),
                    tag_updates: Vec::new(),
                    skipped_notes: Vec::new(),
                    plan: None,
                    broken_links: planned.broken_links,
                    trash_path: Some(planned.trash_path.clone()),
                },
                Ok(Prepared::Create(note, _)) => {
                    let outcome = PreviewOutcome::WouldApply {
                        current_revision: None,
                        planned_revision: note.revision().to_string(),
                        start_byte: 0,
                        end_byte: 0,
                        removed: String::new(),
                        inserted: note.source().to_owned(),
                        new_path: None,
                        link_updates: Vec::new(),
                        tag_updates: Vec::new(),
                        skipped_notes: Vec::new(),
                        plan: None,
                        broken_links: Vec::new(),
                        trash_path: None,
                    };
                    planned.borrow_mut().insert(item.path.clone(), note);
                    outcome
                }
                Ok(Prepared::Edit {
                    note,
                    base,
                    start,
                    end,
                    replacement,
                }) => {
                    let removed = before
                        .as_ref()
                        .and_then(|before| before.source().get(start..end))
                        .unwrap_or_default()
                        .to_owned();
                    let outcome = PreviewOutcome::WouldApply {
                        current_revision: Some(base.to_string()),
                        planned_revision: note.revision().to_string(),
                        start_byte: start,
                        end_byte: end,
                        removed,
                        inserted: replacement,
                        new_path: None,
                        link_updates: Vec::new(),
                        tag_updates: Vec::new(),
                        skipped_notes: Vec::new(),
                        plan: None,
                        broken_links: Vec::new(),
                        trash_path: None,
                    };
                    planned.borrow_mut().insert(item.path.clone(), note);
                    outcome
                }
                Err(BatchOutcome::Skipped { reason, revision }) => {
                    PreviewOutcome::WouldSkip { reason, revision }
                }
                Err(BatchOutcome::Rejected {
                    reason,
                    expected_revision,
                    current_revision,
                    related_path,
                    link_problems,
                    ..
                }) => PreviewOutcome::Rejected {
                    reason,
                    expected_revision,
                    current_revision,
                    related_path,
                    link_problems,
                },
                Err(BatchOutcome::Applied { .. }) => unreachable!("prepare never applies"),
            };
            items.push(PreviewItem {
                item_id: item.item_id.clone(),
                path: item.path.clone(),
                outcome,
            });
        }
        Ok(BatchPreview {
            batch_id: request.batch_id.clone(),
            items,
            now: typed_now,
        })
    }

    pub fn apply_batch(&self, request: BatchRequest) -> Result<BatchResult, VaultError> {
        self.apply_batch_inner(request, None)
    }

    /// Applies a batch planned from caller inputs. The fingerprint names
    /// those inputs in the journal; build the request with the time from
    /// [`Vault::batch_time`] so a resend is byte-identical.
    pub fn apply_batch_with_fingerprint(
        &self,
        request: BatchRequest,
        fingerprint: &str,
    ) -> Result<BatchResult, VaultError> {
        self.apply_batch_inner(request, Some(fingerprint))
    }

    /// The time a caller-planned resend must use: the first attempt's when
    /// this batch id and input fingerprint are already journaled, the given
    /// time otherwise. A journal with different inputs is a reused key.
    pub fn batch_time(
        &self,
        batch_id: &str,
        fingerprint: &str,
        now: &str,
    ) -> Result<String, VaultError> {
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let name = journal_name(store, batch_id);
        let _guard = store.lock()?;
        match store.load(&name)? {
            Some(journal) if journal.input_fingerprint.as_deref() == Some(fingerprint) => {
                Ok(journal.now.unwrap_or_else(|| now.to_owned()))
            }
            Some(_) => Err(VaultError::BatchIdReused),
            None => Ok(now.to_owned()),
        }
    }

    /// What a batch planned from caller inputs recorded, item by item, when
    /// `batch_id` was journaled with this input fingerprint: `Some` with each
    /// finished item's outcome (`None` for an item not finished), or `None`
    /// when no such batch was journaled. A caller that plans its patch from
    /// the note as it was (such as MCP `edit_drawing`) uses this to replay a
    /// resend after the note moved on, instead of reporting a conflict.
    pub fn journaled_outcomes(
        &self,
        batch_id: &str,
        fingerprint: &str,
    ) -> Result<Option<Vec<Option<BatchOutcome>>>, VaultError> {
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let name = journal_name(store, batch_id);
        let _guard = store.lock()?;
        Ok(match store.load(&name)? {
            Some(journal) if journal.input_fingerprint.as_deref() == Some(fingerprint) => Some(
                journal
                    .entries
                    .iter()
                    .map(|entry| match entry {
                        Some(Entry::Done(outcome)) => Some(outcome.clone()),
                        Some(Entry::DoneWithBytes { outcome, .. }) => Some(outcome.clone()),
                        _ => None,
                    })
                    .collect(),
            ),
            _ => None,
        })
    }

    /// Reads one journaled batch for narration and undo: the original
    /// request and each item's recorded outcome. `None` when no batch with
    /// this id was journaled for this client; `VaultError::BatchUnavailable`
    /// without batch state. A journal written before requests were kept
    /// inspects with `request: None` (explainable from the audit log,
    /// not undoable).
    pub fn inspected_batch(&self, batch_id: &str) -> Result<Option<InspectedBatch>, VaultError> {
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let name = journal_name(store, batch_id);
        let _guard = store.lock_for_reading()?;
        Ok(match store.load(&name)? {
            Some(journal) => Some(InspectedBatch {
                request: journal.request.clone(),
                entries: journal
                    .entries
                    .iter()
                    .map(|entry| match entry {
                        Some(Entry::Done(outcome)) => Some(InspectedEntry {
                            outcome: Some(outcome.clone()),
                            before_bytes: None,
                        }),
                        Some(Entry::DoneWithBytes {
                            outcome,
                            before_bytes,
                        }) => Some(InspectedEntry {
                            outcome: Some(outcome.clone()),
                            before_bytes: before_bytes.clone(),
                        }),
                        Some(Entry::Pending { before_bytes, .. }) => Some(InspectedEntry {
                            outcome: None,
                            before_bytes: before_bytes.clone(),
                        }),
                        None => None,
                    })
                    .collect(),
            }),
            None => None,
        })
    }

    fn apply_batch_inner(
        &self,
        mut request: BatchRequest,
        fingerprint: Option<&str>,
    ) -> Result<BatchResult, VaultError> {
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let mut ids = HashSet::new();
        if !valid_id(&request.batch_id)
            || !(1..=6).contains(&request.items.len())
            || request
                .items
                .iter()
                .any(|item| !valid_id(&item.item_id) || !ids.insert(&item.item_id))
        {
            return Err(VaultError::InvalidBatch);
        }
        crate::audit::valid_reason(request.reason.as_deref())?;
        self.normalize_property_kinds(&mut request)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _journal_guard = store.lock()?;
        let name = journal_name(store, &request.batch_id);
        let payload = serde_json::to_string(&request).map_err(io::Error::other)?;
        let request_hash = Note::from_source(payload).revision().to_string();
        let mut journal = match store.load(&name)? {
            Some(journal)
                if journal.request_hash == request_hash
                    && journal.input_fingerprint.as_deref() == fingerprint =>
            {
                journal
            }
            Some(_) => return Err(VaultError::BatchIdReused),
            None => Journal {
                request_hash,
                entries: request.items.iter().map(|_| None).collect(),
                now: None,
                input_fingerprint: fingerprint.map(str::to_owned),
                request: Some(request.clone()),
            },
        };
        if fingerprint.is_some() && journal.now.is_none() {
            journal.now = request.now.clone();
        }
        if journal.entries.len() != request.items.len() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid batch journal").into());
        }
        let mut request = request;
        if crate::typed::has_typed(&request) {
            // A resend resolves typed items at the first attempt's time, so
            // it plans the same paths and metadata.
            let now = match &journal.now {
                Some(now) => now.clone(),
                None => {
                    crate::typed::resolve_now(request.now.as_deref(), request.time_zone.as_deref())?
                }
            };
            self.resolve_typed(&mut request, &now)?;
            journal.now = Some(now);
        }
        let mut items = Vec::with_capacity(request.items.len());
        let reason = request.reason.as_deref();
        let alone = alone_rule(&request.items);
        // Later items name the revision an earlier one planned, so only a
        // note's last edit may add the object's `updated`.
        let last_edit: std::collections::HashMap<String, usize> = request
            .items
            .iter()
            .enumerate()
            .map(|(index, item)| (item.path.clone(), index))
            .collect();
        for (index, item) in request.items.into_iter().enumerate() {
            let prior = &journal.entries[index];
            let recovered = match prior {
                Some(Entry::Done(outcome)) => Some(outcome.clone()),
                Some(Entry::DoneWithBytes { outcome, .. }) => Some(outcome.clone()),
                Some(Entry::Pending {
                    after_revision,
                    recovery_id: Some(id),
                    ..
                }) => self.recover_batch_item(&item, after_revision, id)?,
                // `read_movable` reads every file a batch item writes: the
                // notes, and a moved sheet, canvas, or base.
                Some(Entry::Pending {
                    after_revision,
                    recovery_id: None,
                    link_revisions,
                    ..
                }) if link_revisions.is_empty()
                    && self
                        .read_movable(item.written_path())
                        .is_ok_and(|note| note.revision().to_string() == *after_revision) =>
                {
                    Some(BatchOutcome::Applied {
                        revision: after_revision.clone(),
                        recovery_id: None,
                        link_conflicts: Vec::new(),
                        tag_conflicts: Vec::new(),
                        skipped_notes: Vec::new(),
                        broken_links: Vec::new(),
                        trash_path: None,
                    })
                }
                Some(Entry::Pending {
                    link_revisions,
                    pinned,
                    ..
                }) if matches!(item.operation, BatchOperation::Move { .. })
                    && self.read_movable(&item.path).is_err()
                    && self.read_movable(item.written_path()).is_ok() =>
                {
                    self.settle_companion(&item.path, item.written_path());
                    // The rename happened; finish the link updates still due.
                    let BatchOperation::Move { link_updates, .. } = &item.operation else {
                        unreachable!("matched a move");
                    };
                    let resumed = self.resume_move(
                        link_updates,
                        link_revisions,
                        item.written_path(),
                        (&request.batch_id, &item.item_id),
                        reason,
                    );
                    // ... and the pin entry, when the moved note was pinned.
                    // A journaled base that no longer parses (damaged or
                    // hand-edited state) is a pin conflict, never a panic.
                    let mut pin_conflicts = match pinned {
                        Some((base, text)) => match base.parse() {
                            Ok(base) => self.resume_pinned(
                                Some((base, text.clone())),
                                (&request.batch_id, &item.item_id),
                                reason,
                            ),
                            Err(_) => vec![pkm_core::pinned::PINNED_PATH.to_owned()],
                        },
                        None => Vec::new(),
                    };
                    Some(match resumed {
                        Ok((revision, mut link_conflicts)) => {
                            link_conflicts.append(&mut pin_conflicts);
                            BatchOutcome::Applied {
                                revision,
                                recovery_id: None,
                                link_conflicts,
                                tag_conflicts: Vec::new(),
                                skipped_notes: Vec::new(),
                                broken_links: Vec::new(),
                                trash_path: None,
                            }
                        }
                        Err(error) => item.failure(error),
                    })
                }
                // A delete interrupted after its move: the file left its
                // path for the trash, so the item applied; report the
                // broken links it planned and where the file waits.
                Some(Entry::Pending {
                    after_revision,
                    broken_links,
                    pinned,
                    ..
                }) if matches!(item.operation, BatchOperation::Delete { .. })
                    && self.read_movable(&item.path).is_err() =>
                {
                    // The pin entry goes with the interrupted delete.
                    let pin_conflicts = match pinned {
                        Some((base, text)) => match base.parse() {
                            Ok(base) => self.resume_pinned(
                                Some((base, text.clone())),
                                (&request.batch_id, &item.item_id),
                                reason,
                            ),
                            Err(_) => vec![pkm_core::pinned::PINNED_PATH.to_owned()],
                        },
                        None => Vec::new(),
                    };
                    let trash_path = self.list_trash().ok().and_then(|entries| {
                        entries
                            .into_iter()
                            .find(|entry| entry.original_path == item.path)
                            .map(|entry| entry.trash_path)
                    });
                    if let Some(trash_path) = &trash_path {
                        self.settle_companion(&item.path, trash_path);
                    }
                    Some(BatchOutcome::Applied {
                        revision: after_revision.clone(),
                        recovery_id: None,
                        link_conflicts: pin_conflicts,
                        tag_conflicts: Vec::new(),
                        skipped_notes: Vec::new(),
                        broken_links: broken_links.clone(),
                        trash_path,
                    })
                }
                // A tag rename finishes the notes still due.
                Some(Entry::Pending {
                    after_revision,
                    link_revisions,
                    tag_updates,
                    ..
                }) if matches!(item.operation, BatchOperation::RenameTag { .. }) => {
                    let tag_conflicts = self.resume_updates(
                        tag_updates,
                        link_revisions,
                        (&request.batch_id, &item.item_id),
                        reason,
                        "tag_rename",
                    );
                    Some(BatchOutcome::Applied {
                        revision: after_revision.clone(),
                        recovery_id: None,
                        link_conflicts: Vec::new(),
                        tag_conflicts,
                        skipped_notes: Vec::new(),
                        broken_links: Vec::new(),
                        trash_path: None,
                    })
                }
                _ => None,
            };
            let outcome = if let Some(outcome) = recovered {
                outcome
            } else if alone {
                item.rejected("move_not_alone", None, None)
            } else {
                match self.prepare(&item) {
                    Ok(Prepared::RenameTag(planned)) => {
                        let BatchOperation::RenameTag { plan, .. } = &item.operation else {
                            unreachable!("only a tag rename plans one");
                        };
                        if *plan != planned.plan {
                            item.rejected("tags_changed", None, None)
                        } else {
                            journal.entries[index] = Some(Entry::Pending {
                                after_revision: planned.plan.clone(),
                                recovery_id: None,
                                link_revisions: planned.revisions.clone(),
                                tag_updates: planned.updates.clone(),
                                broken_links: Vec::new(),
                                pinned: None,
                                before_bytes: None,
                            });
                            store.save(&name, &journal)?;
                            crate::crash_point("batch_pending");
                            match self.apply_tag_rename(
                                &planned.updates,
                                (&request.batch_id, &item.item_id),
                                reason,
                            ) {
                                Ok(tag_conflicts) => BatchOutcome::Applied {
                                    revision: planned.plan.clone(),
                                    recovery_id: None,
                                    link_conflicts: Vec::new(),
                                    tag_conflicts,
                                    skipped_notes: planned.skipped,
                                    broken_links: Vec::new(),
                                    trash_path: None,
                                },
                                Err(error) if error.is_sync_failed() => return Err(error),
                                Err(error) => item.failure(error),
                            }
                        }
                    }
                    Ok(Prepared::Move(planned)) => {
                        let BatchOperation::Move { link_updates, .. } = &item.operation else {
                            unreachable!("only a move plans a move");
                        };
                        let mut requested = link_updates.clone();
                        requested.sort();
                        if requested != planned.updates {
                            item.rejected("links_changed", None, None)
                        } else {
                            journal.entries[index] = Some(Entry::Pending {
                                after_revision: planned.note.revision().to_string(),
                                recovery_id: None,
                                link_revisions: planned.link_revisions.clone(),
                                tag_updates: Vec::new(),
                                broken_links: Vec::new(),
                                pinned: planned
                                    .pinned
                                    .as_ref()
                                    .map(|(base, text)| (base.to_string(), text.clone())),
                                before_bytes: None,
                            });
                            store.save(&name, &journal)?;
                            crate::crash_point("batch_pending");
                            match self.apply_move(
                                &planned,
                                (&request.batch_id, &item.item_id),
                                reason,
                            ) {
                                Ok(link_conflicts) => BatchOutcome::Applied {
                                    revision: planned.note.revision().to_string(),
                                    recovery_id: None,
                                    link_conflicts,
                                    tag_conflicts: Vec::new(),
                                    skipped_notes: Vec::new(),
                                    broken_links: Vec::new(),
                                    trash_path: None,
                                },
                                // Visible but maybe not durable: keep the item
                                // pending, so the same request reports it.
                                Err(error) if error.is_sync_failed() => return Err(error),
                                Err(error) => item.failure(error),
                            }
                        }
                    }
                    Ok(Prepared::Delete(planned)) => {
                        journal.entries[index] = Some(Entry::Pending {
                            after_revision: planned.base.to_string(),
                            recovery_id: None,
                            link_revisions: Vec::new(),
                            tag_updates: Vec::new(),
                            broken_links: planned.broken_links.clone(),
                            pinned: planned
                                .pinned
                                .as_ref()
                                .map(|(base, text)| (base.to_string(), text.clone())),
                            before_bytes: planned.before_bytes.clone(),
                        });
                        store.save(&name, &journal)?;
                        crate::crash_point("batch_pending");
                        match self.apply_delete(
                            &planned,
                            &item.path,
                            (&request.batch_id, &item.item_id),
                            reason,
                        ) {
                            Ok(broken_links) => BatchOutcome::Applied {
                                revision: planned.base.to_string(),
                                recovery_id: None,
                                link_conflicts: Vec::new(),
                                tag_conflicts: Vec::new(),
                                skipped_notes: Vec::new(),
                                broken_links,
                                trash_path: Some(planned.trash_path.clone()),
                            },
                            Err(error) if error.is_sync_failed() => return Err(error),
                            Err(error) => item.failure(error),
                        }
                    }
                    Ok(prepared) => {
                        let edited = matches!(prepared, Prepared::Edit { .. })
                            && last_edit.get(&item.path) == Some(&index);
                        let (prepared, stamped) = if edited {
                            self.stamp_prepared(&item.path, prepared)
                        } else {
                            (prepared, None)
                        };
                        let after_revision = prepared.revision();
                        // The bytes this item replaces, captured before the
                        // write so a later undo restores them byte-exactly.
                        // An edit's base note is read back from the guarded
                        // path (the note is still at its base revision);
                        // a create replaces nothing.
                        let before_bytes = match &prepared {
                            Prepared::Edit { .. } => self
                                .read_note(&item.path)
                                .ok()
                                .map(|note| note.source().as_bytes().to_vec()),
                            _ => None,
                        };
                        if let Some(bytes) = &before_bytes {
                            let deleting = matches!(prepared, Prepared::Delete(_));
                            self.snapshot_before_write(
                                &item.path,
                                bytes,
                                if deleting { "delete" } else { "edit" },
                                deleting,
                            );
                        }
                        let recovery_id =
                            self.batch_recovery_id(&prepared, &name, &journal.request_hash, index);
                        journal.entries[index] = Some(Entry::Pending {
                            after_revision: after_revision.clone(),
                            recovery_id: recovery_id.clone(),
                            link_revisions: Vec::new(),
                            tag_updates: Vec::new(),
                            broken_links: Vec::new(),
                            pinned: None,
                            before_bytes,
                        });
                        store.save(&name, &journal)?;
                        crate::crash_point("batch_pending");
                        let planned = prepared.planned_write(&item, &request.batch_id, reason);
                        let applied = self.audited(
                            planned,
                            || self.apply_prepared(&item.path, prepared, recovery_id),
                            Option::clone,
                        );
                        match applied {
                            Ok(recovery_id) => {
                                if edited {
                                    self.edit_sessions.saved(&item.path, stamped);
                                }
                                BatchOutcome::Applied {
                                    revision: after_revision,
                                    recovery_id,
                                    link_conflicts: Vec::new(),
                                    tag_conflicts: Vec::new(),
                                    skipped_notes: Vec::new(),
                                    broken_links: Vec::new(),
                                    trash_path: None,
                                }
                            }
                            Err(error) if error.is_sync_failed() => return Err(error),
                            Err(error) => item.failure(error),
                        }
                    }
                    Err(outcome) => outcome,
                }
            };
            if !matches!(
                journal.entries[index],
                Some(Entry::Done(_)) | Some(Entry::DoneWithBytes { .. })
            ) {
                if matches!(outcome, BatchOutcome::Applied { .. }) {
                    crate::crash_point("batch_applied");
                }
                // Keep the captured replaced bytes with the finished
                // entry: inspection reads them for undo long after the
                // pending entry is replaced by the outcome.
                let kept_before = match &journal.entries[index] {
                    Some(Entry::Pending { before_bytes, .. }) => before_bytes.clone(),
                    _ => None,
                };
                journal.entries[index] = Some(Entry::DoneWithBytes {
                    outcome: outcome.clone(),
                    before_bytes: kept_before,
                });
                store.save(&name, &journal)?;
            }
            items.push(BatchItemResult {
                item_id: item.item_id,
                path: item.path,
                outcome,
            });
        }
        Ok(BatchResult {
            batch_id: request.batch_id,
            items,
            now: journal.now,
        })
    }

    /// A planned edit with the object's `updated` folded in, when this is
    /// the first save of an editing session (see `edit_sessions`).
    fn stamp_prepared(&self, path: &str, prepared: Prepared) -> (Prepared, Option<String>) {
        let Prepared::Edit {
            base,
            start,
            end,
            replacement,
            ..
        } = &prepared
        else {
            return (prepared, None);
        };
        let stamped = self.read_note(path).ok().and_then(|current| {
            let edit = self.stamp_edit(path, current.source(), &(*start..*end), replacement)?;
            let note = current
                .apply_edit(*base, edit.range.clone(), &edit.replacement)
                .ok()?;
            Some((note, edit))
        });
        match stamped {
            Some((note, edit)) => (
                Prepared::Edit {
                    note,
                    base: *base,
                    start: edit.range.start,
                    end: edit.range.end,
                    replacement: edit.replacement,
                },
                edit.time,
            ),
            None => (prepared, None),
        }
    }

    fn batch_recovery_id(
        &self,
        _prepared: &Prepared,
        _journal: &str,
        _hash: &str,
        _index: usize,
    ) -> Option<String> {
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() && matches!(_prepared, Prepared::Edit { .. }) {
            let fingerprint = Note::from_source(format!("{_journal}:{_hash}:{_index}"))
                .revision()
                .to_string();
            return Some(fingerprint[..32].to_owned());
        }
        None
    }

    fn recover_batch_item(
        &self,
        _item: &BatchItem,
        _revision: &str,
        _id: &str,
    ) -> Result<Option<BatchOutcome>, VaultError> {
        #[cfg(any(target_os = "linux", windows))]
        if let Some(store) = &self.recovery {
            return Ok(store.report(self, _id)?.map(|report| {
                if report.status == crate::RecoveryStatus::Applied {
                    BatchOutcome::Applied {
                        revision: _revision.into(),
                        recovery_id: Some(_id.into()),
                        link_conflicts: Vec::new(),
                        tag_conflicts: Vec::new(),
                        skipped_notes: Vec::new(),
                        broken_links: Vec::new(),
                        trash_path: None,
                    }
                } else {
                    _item.failure(VaultError::RecoveryRequired { id: _id.into() })
                }
            }));
        }
        Err(VaultError::RecoveryUnavailable)
    }

    pub(crate) fn prepare(&self, item: &BatchItem) -> Result<Prepared, BatchOutcome> {
        self.prepare_with(item, &|path: &Path| self.read_note(path), &|_| false)
    }

    /// Validates and plans one item. `read` returns the note an item sees,
    /// and `planned_exists` reports notes created earlier in a previewed batch.
    fn prepare_with(
        &self,
        item: &BatchItem,
        read: &dyn Fn(&Path) -> Result<Note, VaultError>,
        planned_exists: &dyn Fn(&str) -> bool,
    ) -> Result<Prepared, BatchOutcome> {
        // A tag rename reads every note this client may read; its path is
        // empty.
        if let BatchOperation::RenameTag { from, to, .. } = &item.operation {
            return self
                .plan_tag_rename(item, from, to)
                .map(Prepared::RenameTag);
        }
        // A new name must be portable on every platform the vault may sync
        // to. Edits of existing notes are not checked here: a file made on
        // Linux may already carry such a name.
        match &item.operation {
            BatchOperation::Create { .. }
                if pkm_core::portable::check_relative_path(&item.path).is_err() =>
            {
                return Err(item.rejected("unportable_path", None, None));
            }
            BatchOperation::Move { new_path, .. }
                if pkm_core::portable::check_relative_path(new_path).is_err() =>
            {
                return Err(item.rejected("unportable_path", None, None));
            }
            _ => {}
        }
        // A hidden segment (`.obsidian`, `.frostflake`, `.git`, any
        // dot-name) is never a note path, for creates and moves alike:
        // refuse before any folder is created or opened (SECRET-01).
        // `location()` refuses the same for reads and edits.
        let hidden_segment = |path: &str| {
            path.split('/')
                .any(|segment| segment.starts_with('.') && segment != "." && segment != "..")
        };
        match &item.operation {
            // The properties of a canvas, drawing or table that is there.
            BatchOperation::Create { .. }
                if pkm_core::companion::companion_owner(&item.path)
                    .is_some_and(|owner| self.read_movable(owner).is_ok()) => {}
            BatchOperation::Create { .. } if hidden_segment(&item.path) => {
                return Err(item.rejected("invalid_note_path", None, None));
            }
            BatchOperation::Move { new_path, .. } if hidden_segment(new_path) => {
                return Err(item.rejected("invalid_note_path", None, None));
            }
            _ => {}
        }
        let path = Path::new(&item.path);
        self.check_write(path)
            .map_err(|error| item.failure(error))?;
        // A move takes a note, sheet, canvas, or base, with the links to it.
        if let BatchOperation::Move {
            expected_revision,
            new_path,
            ..
        } = &item.operation
        {
            self.movable_location(path)
                .map_err(|error| item.failure(error))?;
            return self
                .plan_move(item, expected_revision, new_path, read)
                .map(Prepared::Move);
        }
        // A delete takes a note, sheet, canvas, base, or plain drawing,
        // like a move. Its broken links are planned against the vault on
        // disk, so the item must be alone in its batch (see `alone_rule`).
        if let BatchOperation::Delete { expected_revision } = &item.operation {
            self.movable_location(path)
                .map_err(|error| item.failure(error))?;
            return self
                .plan_delete(item, expected_revision)
                .map(Prepared::Delete);
        }
        // Other batch items are note operations: a sheet changes cell by
        // cell (`Vault::set_cell`) and a canvas card by card
        // (`Vault::change_canvas`).
        let is_artifact_html = Path::new(&item.path)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("html"));
        let artifact_file_operation = is_artifact_html
            && matches!(
                &item.operation,
                BatchOperation::Create { .. } | BatchOperation::Edit { .. }
            );
        if crate::sheets::is_not_markdown_path(&item.path) && !artifact_file_operation {
            return Err(item.rejected("not_a_note", None, None));
        }
        // Before the folder is opened: a case-insensitive volume would open
        // a folder spelled differently, and on Linux the answer would be a
        // missing folder instead of the folder that is there.
        if let BatchOperation::Create { .. } = &item.operation
            && let Some((related, reason)) = self
                .case_collision(path, None)
                .map_err(|error| item.failure(error))?
        {
            let visible = self.access.can_read(&related).then_some(related);
            return Err(item.rejected(reason, None, visible));
        }
        let name = match &item.operation {
            BatchOperation::Create {
                create_folders: true,
                ..
            } => {
                if let Some(related) = self
                    .new_note_folders(path, false)
                    .map_err(|error| item.failure(error))?
                {
                    let visible = self.access.can_read(&related).then_some(related);
                    return Err(item.rejected("equivalent_folder_exists", None, visible));
                }
                path.file_name()
                    .ok_or_else(|| item.failure(VaultError::InvalidNotePath))?
            }
            operation => match self.note_location(path) {
                Ok((_, name)) => name,
                // A new file whose folder is not there: say so, and which.
                Err(error)
                    if matches!(operation, BatchOperation::Create { .. })
                        && error.code() == "note_not_found" =>
                {
                    let folder = self.missing_folder(&item.path);
                    return Err(item.rejected("folder_not_found", None, folder));
                }
                Err(error) => return Err(item.failure(error)),
            },
        };
        let (expected, start, end, replacement) = match &item.operation {
            BatchOperation::Move { .. }
            | BatchOperation::RenameTag { .. }
            | BatchOperation::Delete { .. } => {
                unreachable!("moves, tag renames, and deletes are planned above")
            }
            BatchOperation::Create {
                source,
                create_folders,
            } => {
                // A companion is named after its file, whatever else is there.
                if pkm_core::companion::companion_owner(&item.path).is_none()
                    && let Some(related) = self
                        .equivalent_path(name)
                        .map_err(|error| item.failure(error))?
                {
                    // Name a related note only when this client may read it.
                    let visible = self.access.can_read(&related.path).then_some(related.path);
                    return Err(item.rejected(related.reason, None, visible));
                }
                if planned_exists(&item.path) {
                    return Err(item.rejected("exists", None, Some(item.path.clone())));
                }
                return Ok(Prepared::Create(
                    Note::from_source(source.clone()),
                    *create_folders,
                ));
            }
            BatchOperation::CreateNote { .. } => {
                // Typed items are resolved to plain creates before planning.
                return Err(item.rejected("unresolved_type", None, None));
            }
            BatchOperation::Edit {
                expected_revision,
                start_byte,
                end_byte,
                replacement,
            } => (
                expected_revision,
                Some(*start_byte),
                Some(*end_byte),
                replacement,
            ),
            BatchOperation::AppendTask {
                expected_revision,
                line,
            } => {
                if !line.starts_with("- [ ] ")
                    || line[6..].trim().is_empty()
                    || line.contains(['\r', '\n'])
                {
                    return Err(item.rejected("invalid_task", None, None));
                }
                (expected_revision, None, None, line)
            }
            BatchOperation::SetFrontmatter {
                expected_revision,
                set,
                remove,
            } => {
                let base: Revision = expected_revision
                    .parse()
                    .map_err(|_| item.rejected("invalid_revision", None, None))?;
                let current = read(path).map_err(|error| item.failure(error))?;
                if current.revision() != base {
                    return Err(item.failure(
                        EditError::StaleRevision {
                            actual: current.revision(),
                        }
                        .into(),
                    ));
                }
                let edit = pkm_retrieval::metadata::edit_frontmatter(current.source(), set, remove)
                    .map_err(|reason| item.rejected(reason, None, None))?;
                let Some(edit) = edit else {
                    return Err(BatchOutcome::Skipped {
                        reason: "unchanged".into(),
                        revision: Some(base.to_string()),
                    });
                };
                let note = current
                    .apply_edit(base, edit.start_byte..edit.end_byte, &edit.replacement)
                    .map_err(|error| item.failure(error.into()))?;
                return Ok(Prepared::Edit {
                    note,
                    base,
                    start: edit.start_byte,
                    end: edit.end_byte,
                    replacement: edit.replacement,
                });
            }
        };
        let base: Revision = expected
            .parse()
            .map_err(|_| item.rejected("invalid_revision", None, None))?;
        let current = read(path).map_err(|error| item.failure(error))?;
        if current.revision() != base {
            return Err(item.failure(
                EditError::StaleRevision {
                    actual: current.revision(),
                }
                .into(),
            ));
        }
        let (start, end, replacement) = match (start, end) {
            (Some(start), Some(end)) => (start, end, replacement.clone()),
            _ => {
                let source = current.source();
                if source
                    .trim_start_matches('\u{feff}')
                    .lines()
                    .any(|line| line == replacement)
                {
                    return Err(BatchOutcome::Skipped {
                        reason: "task_exists".into(),
                        revision: Some(base.to_string()),
                    });
                }
                let newline = source
                    .find('\n')
                    .filter(|offset| source[..*offset].ends_with('\r'))
                    .map_or("\n", |_| "\r\n");
                let prefix =
                    if source.trim_start_matches('\u{feff}').is_empty() || source.ends_with('\n') {
                        ""
                    } else {
                        newline
                    };
                (
                    source.len(),
                    source.len(),
                    format!("{prefix}{replacement}{newline}"),
                )
            }
        };
        let note = current
            .apply_edit(base, start..end, &replacement)
            .map_err(|error| item.failure(error.into()))?;
        if note == current {
            return Err(BatchOutcome::Skipped {
                reason: "unchanged".into(),
                revision: Some(base.to_string()),
            });
        }
        Ok(Prepared::Edit {
            note,
            base,
            start,
            end,
            replacement,
        })
    }

    /// Validates a delete and plans the inbound links it would break.
    /// The file must still be at `expected_revision`; the broken links
    /// come from the shared pure planner over every note this client may
    /// read, so a linking note outside the read scope is not listed (the
    /// same scope the preview applies). Refused in test-recovery mode,
    /// like a move, because a recovered delete has no version to review.
    pub(crate) fn plan_delete(
        &self,
        item: &BatchItem,
        expected_revision: &str,
    ) -> Result<PlannedDelete, BatchOutcome> {
        let base: Revision = expected_revision
            .parse()
            .map_err(|_| item.rejected("invalid_revision", None, None))?;
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(item.rejected("delete_unavailable", None, None));
        }
        let current = self
            .read_movable(&item.path)
            .map_err(|error| item.failure(error))?;
        if current.revision() != base {
            return Err(item.failure(
                EditError::StaleRevision {
                    actual: current.revision(),
                }
                .into(),
            ));
        }
        let mut notes = Vec::new();
        let mut files = Vec::new();
        let mut canvases = Vec::new();
        let mut all_paths = Vec::new();
        visit_files(
            &self.root,
            "",
            &self.access,
            false,
            &mut |directory, name, path| {
                all_paths.push(path.to_owned());
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                match extension.as_deref() {
                    Some("md") => match crate::load_note(directory, name.as_ref()) {
                        Ok((note, _)) => notes.push((path.to_owned(), note.source().to_owned())),
                        Err(VaultError::NotRegularFile) => {}
                        Err(VaultError::Io(error))
                            if matches!(
                                error.kind(),
                                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                            ) => {}
                        Err(error) => return Err(error),
                    },
                    Some("canvas") => {
                        files.push(path.to_owned());
                        if let Ok((note, _)) = crate::load_note(directory, name.as_ref()) {
                            canvases.push((path.to_owned(), note.source().to_owned()));
                        }
                    }
                    Some(kind) if crate::MOVABLE_EXTENSIONS.contains(&kind) => {
                        files.push(path.to_owned());
                    }
                    _ => {}
                }
                Ok(())
            },
        )
        .map_err(|error| item.failure(error))?;
        let broken_links = pkm_retrieval::link_update::plan_broken_links(
            &notes, &files, &canvases, &all_paths, &item.path,
        );
        // A deleted note leaves the pin list in the same batch.
        let pinned = match self.pinned_after(&item.path, None) {
            Ok(Some((base, text))) => match base {
                Some(base) => Some((base, text)),
                None => return Err(item.rejected("invalid_pinned", None, None)),
            },
            Ok(None) => None,
            Err(error) => return Err(item.failure(error)),
        };
        let trash_path = self.free_trash_path(&item.path, &[]);
        Ok(PlannedDelete {
            base,
            trash_path,
            broken_links,
            pinned,
            before_bytes: Some(current.source().as_bytes().to_vec()),
        })
    }

    /// Moves the file into the trash, audited as one `delete` write.
    /// The file is re-read under this call and moved only if it is
    /// still at the planned revision; the trash target is re-planned
    /// here (free of what is on disk now) so a repeat never overwrites
    /// and a reply lost after the move replays instead of re-trashing.
    /// The broken links are recomputed from the vault on disk at that
    /// moment, so a linking note changed since the preview is reported
    /// with its current links. `Ok` reports the broken links; `Err`
    /// leaves the item pending in the journal so the same request
    /// reports it.
    pub(crate) fn apply_delete(
        &self,
        planned: &PlannedDelete,
        path: &str,
        batch: (&str, &str),
        reason: Option<&str>,
    ) -> Result<Vec<crate::BrokenLink>, VaultError> {
        #[cfg(any(target_os = "linux", windows))]
        if self.recovery.is_some() {
            return Err(VaultError::MoveUnavailable);
        }
        let trash_path = self.free_trash_path(path, &[]);
        let (directory, name) = self.movable_location(Path::new(path))?;
        let (trash_directory, trash_name) = {
            let root = self.root_path.clone();
            let target = root.join(&trash_path);
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let parent = target.parent().ok_or(VaultError::InvalidNotePath)?;
            let parent_dir =
                cap_std::fs::Dir::open_ambient_dir(parent, cap_std::ambient_authority())?;
            let file_name = target
                .file_name()
                .ok_or(VaultError::InvalidNotePath)?
                .to_owned();
            (parent_dir, file_name)
        };
        self.bring_companion(path, &trash_path)?;
        let moved = self.audited(
            crate::audit::PlannedWrite {
                kind: "delete",
                batch: Some(batch),
                path,
                new_path: Some(&trash_path),
                base: Some(planned.base),
                planned: planned.base,
                start: 0,
                end: 0,
                inserted: 0,
                reason,
            },
            || {
                let (current, _) = crate::load_note(&directory, name)?;
                // A tombstone with the exact bytes, written before the move,
                // so "Recently deleted" survives even when trash is skipped.
                self.snapshot_before_write(path, current.source().as_bytes(), "delete", true);
                if current.revision() != planned.base {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                crate::rename::rename_no_replace(&directory, name, &trash_directory, &trash_name)?;
                crate::durable::sync_directory_after(&directory, "delete_directory")?;
                crate::durable::sync_directory_after(&trash_directory, "move_directories")?;
                Ok(())
            },
            |_| None,
        );
        if let Err(error) = moved {
            if !error.is_sync_failed() {
                self.leave_companion(path, &trash_path);
            }
            return Err(error);
        }
        crate::crash_point("delete_moved");
        self.settle_companion(path, &trash_path);
        self.write_trash_meta(&trash_path, path);
        // The pin entry for the deleted note, when it was pinned: one
        // audited, revision-checked config write before the outcome is
        // reported. A pin file that changed since the plan surfaces as an
        // error here, leaving the item pending so a resend reports it; the
        // file itself is already gone, exactly like a move's rename.
        if let Some((base, text)) = &planned.pinned {
            self.apply_pinned_update(*base, text, batch, reason)?;
        }
        // Report what the delete breaks now, recomputed from the vault on
        // disk: a linking note changed since the preview may link (or no
        // longer link) differently. The deleted file is already gone, so
        // its own outbound links are not listed.
        let item = BatchItem {
            item_id: batch.1.into(),
            path: path.into(),
            operation: BatchOperation::Delete {
                expected_revision: planned.base.to_string(),
            },
        };
        match self.plan_delete_after_delete(&item, path) {
            Ok(broken) => Ok(broken),
            Err(_) => Ok(planned.broken_links.clone()),
        }
    }

    /// The broken links of the just-deleted file, planned from the vault
    /// as it is now (the file itself is gone). Used only to report what
    /// the delete broke; a failure falls back to the planned list.
    fn plan_delete_after_delete(
        &self,
        item: &BatchItem,
        deleted: &str,
    ) -> Result<Vec<crate::BrokenLink>, BatchOutcome> {
        let mut notes = Vec::new();
        let mut files = Vec::new();
        let mut canvases = Vec::new();
        let mut all_paths = Vec::new();
        visit_files(
            &self.root,
            "",
            &self.access,
            false,
            &mut |directory, name, path| {
                all_paths.push(path.to_owned());
                let extension = Path::new(name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .map(str::to_ascii_lowercase);
                match extension.as_deref() {
                    Some("md") => match crate::load_note(directory, name.as_ref()) {
                        Ok((note, _)) => notes.push((path.to_owned(), note.source().to_owned())),
                        Err(VaultError::NotRegularFile) => {}
                        Err(VaultError::Io(error))
                            if matches!(
                                error.kind(),
                                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                            ) => {}
                        Err(error) => return Err(error),
                    },
                    Some("canvas") => {
                        files.push(path.to_owned());
                        if let Ok((note, _)) = crate::load_note(directory, name.as_ref()) {
                            canvases.push((path.to_owned(), note.source().to_owned()));
                        }
                    }
                    Some(kind) if crate::MOVABLE_EXTENSIONS.contains(&kind) => {
                        files.push(path.to_owned());
                    }
                    _ => {}
                }
                Ok(())
            },
        )
        .map_err(|error| item.failure(error))?;
        // The deleted path is absent from the vault now, so add it back
        // to the resolver's path set: its inbound links still resolve to
        // it in the before picture, which is what "broken" means.
        files.push(deleted.to_owned());
        all_paths.push(deleted.to_owned());
        Ok(pkm_retrieval::link_update::plan_broken_links(
            &notes, &files, &canvases, &all_paths, deleted,
        ))
    }

    fn apply_prepared(
        &self,
        path: &str,
        prepared: Prepared,
        recovery_id: Option<String>,
    ) -> Result<Option<String>, VaultError> {
        match prepared {
            Prepared::Create(note, create_folders) => {
                #[cfg(any(target_os = "linux", windows))]
                if let Some(recovery) = &self.recovery {
                    recovery.ensure_reviewed(self, Path::new(path))?;
                }
                if create_folders
                    && let Some(related) = self.new_note_folders(Path::new(path), true)?
                {
                    // A near-duplicate folder appeared after the plan.
                    return Err(VaultError::NoteType {
                        item_id: String::new(),
                        code: "equivalent_folder_exists",
                        message: format!("a folder named like this exists: {related}"),
                    });
                }
                let (directory, name) = self.note_location(Path::new(path))?;
                crate::staging::StagedFile::commit_created(
                    &directory,
                    name,
                    note.source().as_bytes(),
                )?;
                crate::durable::sync_directory_after(&directory, "created_directory")?;
            }
            Prepared::Edit {
                base,
                start,
                end,
                replacement,
                ..
            } => {
                return Ok(self
                    .edit_locked(Path::new(path), base, start..end, &replacement, recovery_id)?
                    .recovery_id);
            }
            Prepared::Move(_) => unreachable!("moves apply through apply_move"),
            Prepared::Delete(_) => unreachable!("deletes apply through apply_delete"),
            Prepared::RenameTag(_) => {
                unreachable!("tag renames apply through apply_tag_rename")
            }
        }
        Ok(None)
    }

    fn equivalent_path(&self, name: &OsStr) -> Result<Option<Related>, VaultError> {
        self.equivalent_path_except(name, None)
    }

    /// The path of an entry in the folder of `path` whose name equals the
    /// file name of `path` up to case and Unicode form, other than `except`,
    /// with the reason `case_collision`. On Windows and macOS two such names
    /// are one file, so a batch never creates or moves into one. A folder that
    /// does not exist holds no entry. An existing folder on the way spelled
    /// differently on disk (`meetings` for `Meetings`, which a
    /// case-insensitive volume opens anyway) is `equivalent_folder_exists`,
    /// as a missing folder named like an existing one is on Linux.
    pub(crate) fn case_collision(
        &self,
        path: &Path,
        except: Option<&str>,
    ) -> Result<Option<(String, &'static str)>, VaultError> {
        let name = path
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or(VaultError::InvalidNotePath)?;
        let key = pkm_core::paths::path_key(name);
        let mut components: Vec<&OsStr> = Vec::new();
        for component in path.parent().unwrap_or(Path::new("")).components() {
            match component {
                std::path::Component::Normal(folder) => components.push(folder),
                _ => return Err(VaultError::InvalidNotePath),
            }
        }
        let mut directory = self.root.try_clone()?;
        let mut prefix = String::new();
        for folder in components {
            let spelled = folder.to_str().ok_or(VaultError::InvalidNotePath)?;
            let folder_key = pkm_core::paths::path_key(spelled);
            for entry in directory.entries()? {
                let entry = entry?;
                if let Some(on_disk) = entry.file_name().to_str()
                    && on_disk != spelled
                    && pkm_core::paths::path_key(on_disk) == folder_key
                    && entry.file_type()?.is_dir()
                {
                    return Ok(Some((
                        format!("{prefix}{on_disk}"),
                        "equivalent_folder_exists",
                    )));
                }
            }
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error.into()),
            }
            prefix.push_str(folder.to_str().ok_or(VaultError::InvalidNotePath)?);
            prefix.push('/');
        }
        for entry in directory.entries()? {
            let entry = entry?;
            let Some(entry_name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            // The same name exactly is not a case collision: the existence
            // checks report it (`exists`, `equivalent_exists`).
            if entry_name == name || pkm_core::paths::path_key(&entry_name) != key {
                continue;
            }
            let related = format!("{prefix}{entry_name}");
            if except != Some(related.as_str()) {
                return Ok(Some((related, "case_collision")));
            }
        }
        Ok(None)
    }

    /// Like `equivalent_path`, ignoring the file at `except` (a file being
    /// moved does not collide with itself). Only files of the same kind as
    /// `name` (by extension) collide: links name a sheet, canvas, or base
    /// with its extension, so a note and a sheet of the same name are told
    /// apart.
    pub(crate) fn equivalent_path_except(
        &self,
        name: &OsStr,
        except: Option<&str>,
    ) -> Result<Option<Related>, VaultError> {
        let key = name_key(name);
        let loose_key = fold(&key);
        let extension = Path::new(name)
            .extension()
            .map(|extension| extension.to_ascii_lowercase());
        let mut exact: Option<String> = None;
        let mut candidate: Option<String> = None;
        visit_files(
            &self.root,
            "",
            &crate::access::Access::default(),
            false,
            &mut |_, name, path| {
                let same_kind = Path::new(name)
                    .extension()
                    .map(|extension| extension.to_ascii_lowercase())
                    == extension;
                if except == Some(path) || !same_kind {
                    return Ok(());
                }
                let other = name_key(OsStr::new(name));
                let slot = if key == other {
                    &mut exact
                } else if loose_key == fold(&other) {
                    &mut candidate
                } else {
                    return Ok(());
                };
                if slot.as_ref().is_none_or(|current| path < current.as_str()) {
                    *slot = Some(path.to_owned());
                }
                Ok(())
            },
        )?;
        Ok(exact
            .map(|path| Related {
                path,
                reason: "equivalent_exists",
            })
            .or_else(|| {
                candidate.map(|path| Related {
                    path,
                    reason: "equivalent_candidate",
                })
            }))
    }
}

pub(crate) struct Related {
    pub(crate) path: String,
    pub(crate) reason: &'static str,
}

pub(crate) fn name_key(name: &OsStr) -> String {
    Path::new(name)
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .flat_map(char::to_lowercase)
        .nfc()
        .collect()
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 128
}

impl BatchItem {
    pub(crate) fn rejected(
        &self,
        reason: &str,
        current_revision: Option<String>,
        related_path: Option<String>,
    ) -> BatchOutcome {
        let expected_revision = match &self.operation {
            BatchOperation::Create { .. }
            | BatchOperation::CreateNote { .. }
            | BatchOperation::RenameTag { .. } => None,
            BatchOperation::Edit {
                expected_revision, ..
            }
            | BatchOperation::AppendTask {
                expected_revision, ..
            }
            | BatchOperation::SetFrontmatter {
                expected_revision, ..
            }
            | BatchOperation::Move {
                expected_revision, ..
            }
            | BatchOperation::Delete {
                expected_revision, ..
            } => Some(expected_revision.clone()),
        };
        BatchOutcome::Rejected {
            reason: reason.into(),
            expected_revision,
            current_revision,
            related_path,
            recovery_id: None,
            link_problems: Vec::new(),
        }
    }

    pub(crate) fn failure(&self, error: VaultError) -> BatchOutcome {
        match error {
            VaultError::Edit(EditError::StaleRevision { actual }) => {
                self.rejected("conflict", Some(actual.to_string()), None)
            }
            VaultError::RecoveryRequired { id } => {
                let mut outcome = self.rejected("recovery_required", None, None);
                if let BatchOutcome::Rejected { recovery_id, .. } = &mut outcome {
                    *recovery_id = Some(id);
                }
                outcome
            }
            other => self.rejected(other.code(), None, None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-D2 (desktop-explore): in recovery mode the bounded lock wait must
    /// still acquire the lock once the holder releases it after the 2 s
    /// deadline — falling through to `lock()` — instead of erroring out.
    /// RED on the old code: the WouldBlock arm converted the error and the
    /// lock call failed while the holder still held it.
    #[test]
    fn bounded_lock_waits_past_the_deadline_until_the_holder_releases()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let store = BatchStore {
            directory: Dir::open_ambient_dir(dir.path(), ambient_authority())?,
            journals: "probe".into(),
            namespace: "probe".into(),
            bounded_lock_wait: true,
        };
        // Hold the lock from a second handle on a thread, releasing well
        // past the 2 s deadline.
        let holder = store.lock()?;
        let path = dir.path().join("probe.lock");
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(2600));
            drop(holder);
        });
        let started = std::time::Instant::now();
        let lock = store.lock()?;
        let waited = started.elapsed();
        releaser.join().unwrap();
        assert!(
            waited >= std::time::Duration::from_millis(2_000),
            "lock returned after {waited:?} without waiting for the holder"
        );
        drop(lock);
        let _ = path;
        Ok(())
    }

    #[test]
    fn preview_plans_items_in_order_without_writing() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let text = "\u{feff}# Today\r\n";
        fs::write(root.path().join("Today.md"), text)?;
        let vault = Vault::open(root.path())?;
        let base = vault.read_note("Today.md")?.revision().to_string();
        let after_task = Note::from_source(format!("{text}- [ ] Review [[Research]]\r\n"));
        let request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "preview".into(),
            reason: None,
            items: vec![
                BatchItem {
                    item_id: "task".into(),
                    path: "Today.md".into(),
                    operation: BatchOperation::AppendTask {
                        expected_revision: base.clone(),
                        line: "- [ ] Review [[Research]]".into(),
                    },
                },
                BatchItem {
                    item_id: "tag".into(),
                    path: "Today.md".into(),
                    operation: BatchOperation::SetFrontmatter {
                        expected_revision: after_task.revision().to_string(),
                        set: serde_json::json!({"tags": ["daily"]})
                            .as_object()
                            .cloned()
                            .unwrap(),
                        remove: vec![],
                    },
                },
                BatchItem {
                    item_id: "stale".into(),
                    path: "Today.md".into(),
                    operation: BatchOperation::Edit {
                        expected_revision: base.clone(),
                        start_byte: 0,
                        end_byte: 0,
                        replacement: "x".into(),
                    },
                },
                BatchItem {
                    item_id: "create".into(),
                    path: "Research.md".into(),
                    operation: BatchOperation::Create {
                        create_folders: false,
                        source: "Research\n".into(),
                    },
                },
                BatchItem {
                    item_id: "again".into(),
                    path: "Research.md".into(),
                    operation: BatchOperation::Create {
                        create_folders: false,
                        source: "Other\n".into(),
                    },
                },
            ],
        };
        let preview = serde_json::to_value(vault.preview_batch(&request)?)?;
        let items = &preview["items"];
        assert_eq!(items[0]["status"], "would_apply", "{preview}");
        assert_eq!(
            items[0]["planned_revision"],
            after_task.revision().to_string()
        );
        assert_eq!(items[0]["inserted"], "- [ ] Review [[Research]]\r\n");
        assert_eq!(items[1]["status"], "would_apply", "{preview}");
        assert_eq!(items[1]["inserted"], "---\r\ntags: [daily]\r\n---\r\n");
        assert_eq!(items[2]["status"], "rejected", "{preview}");
        assert_eq!(items[2]["reason"], "conflict");
        assert_eq!(items[3]["status"], "would_apply", "{preview}");
        assert_eq!(items[4]["reason"], "exists", "{preview}");
        assert_eq!(fs::read_to_string(root.path().join("Today.md"))?, text);
        assert!(!root.path().join("Research.md").exists());
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn set_frontmatter_edits_keys_replays_and_refuses_unsafe_notes()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let text = "\u{feff}---\r\n# keep me\r\nstatus: draft\r\n---\r\n# Pump\r\nBody\r\n";
        fs::write(root.path().join("Pump.md"), text)?;
        fs::write(root.path().join("Broken.md"), "---\ntags: [x\n---\nBody\n")?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let base = vault.read_note("Pump.md")?.revision().to_string();
        let broken = vault.read_note("Broken.md")?.revision().to_string();
        let set = |value: serde_json::Value| value.as_object().cloned().unwrap();
        let request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "frontmatter".into(),
            reason: None,
            items: vec![
                BatchItem {
                    item_id: "pump".into(),
                    path: "Pump.md".into(),
                    operation: BatchOperation::SetFrontmatter {
                        expected_revision: base.clone(),
                        set: set(serde_json::json!({"status": "reviewed", "tags": ["ops"]})),
                        remove: vec![],
                    },
                },
                BatchItem {
                    item_id: "broken".into(),
                    path: "Broken.md".into(),
                    operation: BatchOperation::SetFrontmatter {
                        expected_revision: broken,
                        set: set(serde_json::json!({"status": "x"})),
                        remove: vec![],
                    },
                },
            ],
        };
        let first = serde_json::to_value(vault.apply_batch(request)?)?;
        assert_eq!(first["items"][0]["status"], "applied", "{first}");
        assert_eq!(first["items"][1]["status"], "rejected", "{first}");
        assert_eq!(
            first["items"][1]["reason"], "invalid_frontmatter",
            "{first}"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Pump.md"))?,
            "\u{feff}---\r\n# keep me\r\nstatus: reviewed\r\ntags: [ops]\r\n---\r\n# Pump\r\nBody\r\n"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Broken.md"))?,
            "---\ntags: [x\n---\nBody\n"
        );
        // A stale revision is a conflict and leaves the note unchanged.
        let stale = serde_json::to_value(vault.apply_batch(BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "frontmatter-stale".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "pump".into(),
                path: "Pump.md".into(),
                operation: BatchOperation::SetFrontmatter {
                    expected_revision: base,
                    set: serde_json::Map::new(),
                    remove: vec!["status".into()],
                },
            }],
        })?)?;
        assert_eq!(stale["items"][0]["reason"], "conflict", "{stale}");
        assert!(fs::read_to_string(root.path().join("Pump.md"))?.contains("status: reviewed"));
        Ok(())
    }

    #[test]
    fn a_replay_finishes_the_link_updates_of_an_interrupted_move()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        for folder in ["Research", "Archive", "Daily", "Procedures"] {
            fs::create_dir(root.path().join(folder))?;
        }
        let spills = "# Spills\n";
        let daily = "Read [[Spills]].\n";
        let kit = "Use [it](../Research/Spills.md).\n";
        fs::write(root.path().join("Research/Spills.md"), spills)?;
        fs::write(root.path().join("Daily/Today.md"), daily)?;
        fs::write(root.path().join("Procedures/Kit.md"), kit)?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let mut request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "interrupted-move".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "move".into(),
                path: "Research/Spills.md".into(),
                operation: BatchOperation::Move {
                    expected_revision: Note::from_source(spills.into()).revision().to_string(),
                    new_path: "Archive/Spill kit.md".into(),
                    link_updates: Vec::new(),
                },
            }],
        };
        let Ok(Prepared::Move(planned)) = vault.prepare(&request.items[0]) else {
            panic!("the move prepares");
        };
        let BatchOperation::Move { link_updates, .. } = &mut request.items[0].operation else {
            unreachable!();
        };
        link_updates.clone_from(&planned.updates);
        assert_eq!(planned.updates.len(), 2);
        // The process stopped after the rename and the first note's update.
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                entries: vec![Some(Entry::Pending {
                    after_revision: planned.note.revision().to_string(),
                    recovery_id: None,
                    link_revisions: planned.link_revisions.clone(),
                    tag_updates: Vec::new(),
                    broken_links: Vec::new(),
                    pinned: None,
                    before_bytes: None,
                })],
            },
        )?;
        fs::rename(
            root.path().join("Research/Spills.md"),
            root.path().join("Archive/Spill kit.md"),
        )?;
        let daily_after = "Read [[Spill kit]].\n";
        fs::write(root.path().join("Daily/Today.md"), daily_after)?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        let replay = serde_json::to_value(reopened.apply_batch(request)?)?;
        assert_eq!(replay["items"][0]["status"], "applied", "{replay}");
        assert!(
            replay["items"][0].get("link_conflicts").is_none(),
            "{replay}"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Daily/Today.md"))?,
            daily_after
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Procedures/Kit.md"))?,
            "Use [it](../Archive/Spill%20kit.md).\n"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Archive/Spill kit.md"))?,
            spills
        );
        assert!(!root.path().join("Research/Spills.md").exists());
        Ok(())
    }

    #[test]
    fn a_replay_with_a_damaged_journaled_pinned_base_reports_a_conflict()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        for folder in ["Research", "Archive", "Daily", "Procedures"] {
            fs::create_dir(root.path().join(folder))?;
        }
        let spills = "# Spills\n";
        fs::write(root.path().join("Research/Spills.md"), spills)?;
        fs::write(root.path().join("Daily/Today.md"), "Read [[Spills]].\n")?;
        fs::write(
            root.path().join("Procedures/Kit.md"),
            "Use [it](../Research/Spills.md).\n",
        )?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let mut request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "interrupted-pinned-move".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "move".into(),
                path: "Research/Spills.md".into(),
                operation: BatchOperation::Move {
                    expected_revision: Note::from_source(spills.into()).revision().to_string(),
                    new_path: "Archive/Spill kit.md".into(),
                    link_updates: Vec::new(),
                },
            }],
        };
        let Ok(Prepared::Move(planned)) = vault.prepare(&request.items[0]) else {
            panic!("the move prepares");
        };
        let BatchOperation::Move { link_updates, .. } = &mut request.items[0].operation else {
            unreachable!();
        };
        link_updates.clone_from(&planned.updates);
        assert!(
            !planned.updates.is_empty(),
            "a linking note plans an update"
        );
        // The process stopped after the rename; the journaled pin base is
        // damaged (not a revision), as a hand-edited state file could be.
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                request: Some(request.clone()),
                entries: vec![Some(Entry::Pending {
                    after_revision: planned.note.revision().to_string(),
                    recovery_id: None,
                    link_revisions: planned.link_revisions.clone(),
                    tag_updates: Vec::new(),
                    broken_links: Vec::new(),
                    pinned: Some(("not-a-revision".into(), "{}\n".into())),
                    before_bytes: None,
                })],
            },
        )?;
        // This crafted interrupted journal keeps the original request for a
        // later explanation, but the interrupted move captured no replaced
        // bytes, so undo must not guess at them.
        let inspected = vault
            .inspected_batch("interrupted-pinned-move")?
            .expect("the crafted journal is inspectable");
        assert_eq!(
            inspected.request.as_ref().map(|r| r.batch_id.as_str()),
            Some("interrupted-pinned-move")
        );
        assert!(
            inspected.entries[0]
                .as_ref()
                .is_some_and(|entry| entry.outcome.is_none() && entry.before_bytes.is_none())
        );
        fs::rename(
            root.path().join("Research/Spills.md"),
            root.path().join("Archive/Spill kit.md"),
        )?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        let replay = serde_json::to_value(reopened.apply_batch(request)?)?;
        assert_eq!(replay["items"][0]["status"], "applied", "{replay}");
        assert_eq!(
            replay["items"][0]["link_conflicts"],
            serde_json::json!([".frostflake/pinned.json"]),
            "{replay}"
        );
        Ok(())
    }

    #[test]
    fn a_replay_with_forged_link_ranges_reports_conflicts_instead_of_panicking()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        for folder in ["Research", "Archive", "Daily", "Procedures"] {
            fs::create_dir(root.path().join(folder))?;
        }
        let spills = "# Spills\n";
        let daily = "Read [[Spills]].\n";
        fs::write(root.path().join("Research/Spills.md"), spills)?;
        fs::write(root.path().join("Daily/Today.md"), daily)?;
        fs::write(
            root.path().join("Procedures/Kit.md"),
            "Use [it](../Research/Spills.md).\n",
        )?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let mut request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "interrupted-forged-move".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "move".into(),
                path: "Research/Spills.md".into(),
                operation: BatchOperation::Move {
                    expected_revision: Note::from_source(spills.into()).revision().to_string(),
                    new_path: "Archive/Spill kit.md".into(),
                    link_updates: Vec::new(),
                },
            }],
        };
        let Ok(Prepared::Move(planned)) = vault.prepare(&request.items[0]) else {
            panic!("the move prepares");
        };
        let BatchOperation::Move { link_updates, .. } = &mut request.items[0].operation else {
            unreachable!();
        };
        link_updates.clone_from(&planned.updates);
        assert_eq!(link_updates.len(), 2);
        // Forge every range past the end of its note (as a resent request
        // matched to a crafted journal could carry), keeping the expected
        // revisions so the resume reaches the range check.
        for update in link_updates.iter_mut() {
            update.start_byte = 10_000;
            update.end_byte = 10_001;
        }
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                request: Some(request.clone()),
                entries: vec![Some(Entry::Pending {
                    after_revision: planned.note.revision().to_string(),
                    recovery_id: None,
                    link_revisions: planned.link_revisions.clone(),
                    tag_updates: Vec::new(),
                    broken_links: Vec::new(),
                    pinned: None,
                    before_bytes: None,
                })],
            },
        )?;
        fs::rename(
            root.path().join("Research/Spills.md"),
            root.path().join("Archive/Spill kit.md"),
        )?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        let replay = serde_json::to_value(reopened.apply_batch(request)?)?;
        assert_eq!(replay["items"][0]["status"], "applied", "{replay}");
        assert_eq!(
            replay["items"][0]["link_conflicts"],
            serde_json::json!(["Daily/Today.md", "Procedures/Kit.md"]),
            "{replay}"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("Daily/Today.md"))?,
            daily
        );
        Ok(())
    }

    fn rename_tag_request(batch_id: &str, plan: &str) -> BatchRequest {
        BatchRequest {
            now: None,
            time_zone: None,
            batch_id: batch_id.into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "rename".into(),
                path: String::new(),
                operation: BatchOperation::RenameTag {
                    from: "project".into(),
                    to: "work".into(),
                    plan: plan.into(),
                },
            }],
        }
    }

    #[test]
    fn a_replay_finishes_an_interrupted_tag_rename_and_skips_changed_notes()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let notes = [
            ("A.md", "#project/a\n", "#work/a\n"),
            (
                "B.md",
                "---\ntags: [project]\n---\n",
                "---\ntags: [work]\n---\n",
            ),
            ("C.md", "x #project\n", "x #work\n"),
        ];
        for (path, source, _) in notes {
            fs::write(root.path().join(path), source)?;
        }
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let Ok(Prepared::RenameTag(planned)) =
            vault.prepare(&rename_tag_request("probe", "").items[0])
        else {
            panic!("the rename prepares");
        };
        let request = rename_tag_request("interrupted-rename", &planned.plan);
        // The process stopped after A was written; then C changed outside.
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                entries: vec![Some(Entry::Pending {
                    after_revision: planned.plan.clone(),
                    recovery_id: None,
                    link_revisions: planned.revisions.clone(),
                    tag_updates: planned.updates.clone(),
                    broken_links: Vec::new(),
                    pinned: None,
                    before_bytes: None,
                })],
            },
        )?;
        fs::write(root.path().join("A.md"), notes[0].2)?;
        let external = "x #project changed\n";
        fs::write(root.path().join("C.md"), external)?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        let replay = serde_json::to_value(reopened.apply_batch(request.clone())?)?;
        assert_eq!(replay["items"][0]["status"], "applied", "{replay}");
        assert_eq!(
            replay["items"][0]["tag_conflicts"],
            serde_json::json!(["C.md"])
        );
        assert_eq!(fs::read_to_string(root.path().join("A.md"))?, notes[0].2);
        assert_eq!(fs::read_to_string(root.path().join("B.md"))?, notes[1].2);
        assert_eq!(fs::read_to_string(root.path().join("C.md"))?, external);
        // A second resend changes nothing and reports the same outcome.
        assert_eq!(
            serde_json::to_value(reopened.apply_batch(request)?)?,
            replay
        );
        assert_eq!(fs::read_to_string(root.path().join("A.md"))?, notes[0].2);
        Ok(())
    }

    #[test]
    fn a_note_changed_during_a_tag_rename_is_reported_not_written()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::write(root.path().join("A.md"), "#project\n")?;
        fs::write(root.path().join("B.md"), "#project/b\n")?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let Ok(Prepared::RenameTag(planned)) =
            vault.prepare(&rename_tag_request("probe", "").items[0])
        else {
            panic!("the rename prepares");
        };
        // B changes between the plan check and its write.
        let external = "#project/b edited elsewhere\n";
        fs::write(root.path().join("B.md"), external)?;
        let conflicts = vault.apply_tag_rename(&planned.updates, ("during", "rename"), None)?;
        assert_eq!(conflicts, ["B.md"]);
        assert_eq!(fs::read_to_string(root.path().join("A.md"))?, "#work\n");
        assert_eq!(fs::read_to_string(root.path().join("B.md"))?, external);
        Ok(())
    }

    /// Journals a planned move as pending and renames the file, as a
    /// process stopped right after the rename leaves it; returns the
    /// request to replay.
    fn interrupt_after_rename(
        vault: &Vault,
        root: &Path,
        from: &str,
        to: &str,
        source: &str,
    ) -> Result<BatchRequest, Box<dyn std::error::Error>> {
        let mut request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: format!("interrupted-{to}"),
            reason: None,
            items: vec![BatchItem {
                item_id: "move".into(),
                path: from.into(),
                operation: BatchOperation::Move {
                    expected_revision: Note::from_source(source.into()).revision().to_string(),
                    new_path: to.into(),
                    link_updates: Vec::new(),
                },
            }],
        };
        let Ok(Prepared::Move(planned)) = vault.prepare(&request.items[0]) else {
            panic!("the move prepares");
        };
        let BatchOperation::Move { link_updates, .. } = &mut request.items[0].operation else {
            unreachable!();
        };
        link_updates.clone_from(&planned.updates);
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                entries: vec![Some(Entry::Pending {
                    after_revision: planned.note.revision().to_string(),
                    recovery_id: None,
                    link_revisions: planned.link_revisions.clone(),
                    tag_updates: Vec::new(),
                    broken_links: Vec::new(),
                    pinned: None,
                    before_bytes: None,
                })],
            },
        )?;
        fs::rename(root.join(from), root.join(to))?;
        Ok(request)
    }

    #[test]
    fn a_replay_finishes_interrupted_moves_of_bases() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        for folder in ["Views", "Data", "Archive"] {
            fs::create_dir(root.path().join(folder))?;
        }
        let base = "views:\r\n  - type: table\r\n    name: Parts\r\n";
        let stock = "\u{feff}views:\n  - type: cards\n    name: Stock\n";
        fs::write(root.path().join("Views/Parts.base"), base)?;
        fs::write(root.path().join("Views/Stock.base"), stock)?;
        fs::write(root.path().join("Data/Index.md"), "Open [[Parts.base]].\n")?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        // A base with a link to it: the rename happened, the link update
        // did not.
        let base_move = interrupt_after_rename(
            &vault,
            root.path(),
            "Views/Parts.base",
            "Archive/Parts view.base",
            base,
        )?;
        // A base nothing links to: only the rename was due.
        let stock_move = interrupt_after_rename(
            &vault,
            root.path(),
            "Views/Stock.base",
            "Archive/Stock.base",
            stock,
        )?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        for request in [base_move, stock_move] {
            let replay = serde_json::to_value(reopened.apply_batch(request)?)?;
            assert_eq!(replay["items"][0]["status"], "applied", "{replay}");
            assert!(
                replay["items"][0].get("link_conflicts").is_none(),
                "{replay}"
            );
        }
        assert_eq!(
            fs::read_to_string(root.path().join("Data/Index.md"))?,
            "Open [[Parts view.base]].\n"
        );
        assert_eq!(
            fs::read(root.path().join("Archive/Parts view.base"))?,
            base.as_bytes()
        );
        assert_eq!(
            fs::read(root.path().join("Archive/Stock.base"))?,
            stock.as_bytes()
        );
        assert!(!root.path().join("Views/Parts.base").exists());
        assert!(!root.path().join("Views/Stock.base").exists());
        Ok(())
    }

    #[test]
    fn recovers_a_pending_write_after_reopening_the_journal()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let path = root.path().join("Today.md");
        let text = "\u{feff}# Today\r\n";
        fs::write(&path, text)?;
        let base = Note::from_source(text.into()).revision().to_string();
        let request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "resume-after-write".into(),
            reason: None,
            items: vec![
                BatchItem {
                    item_id: "daily".into(),
                    path: "Today.md".into(),
                    operation: BatchOperation::AppendTask {
                        expected_revision: base,
                        line: "- [ ] Review [[Research]]".into(),
                    },
                },
                BatchItem {
                    item_id: "research".into(),
                    path: "Research.md".into(),
                    operation: BatchOperation::Create {
                        create_folders: false,
                        source: "Research context".into(),
                    },
                },
            ],
        };
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        let hash = Note::from_source(serde_json::to_string(&request)?)
            .revision()
            .to_string();
        let prepared = vault
            .prepare(&request.items[0])
            .ok()
            .expect("task prepares");
        let after_revision = prepared.revision();
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request: None,
                request_hash: hash,
                entries: vec![
                    Some(Entry::Pending {
                        after_revision,
                        recovery_id: None,
                        link_revisions: Vec::new(),
                        tag_updates: Vec::new(),
                        broken_links: Vec::new(),
                        pinned: None,
                        before_bytes: None,
                    }),
                    None,
                ],
            },
        )?;
        vault.apply_prepared("Today.md", prepared, None)?;
        drop(vault);

        let reopened = Vault::open_with_batch_state(root.path(), state.path())?;
        let replay = reopened.apply_batch(request)?;
        assert!(
            replay
                .items
                .iter()
                .all(|item| matches!(item.outcome, BatchOutcome::Applied { .. }))
        );
        assert_eq!(
            fs::read_to_string(path)?,
            format!("{text}- [ ] Review [[Research]]\r\n")
        );
        assert_eq!(root.path().read_dir()?.count(), 2);
        Ok(())
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn interrupted_batch_uses_the_durable_recovery_id_even_when_live_matches_proposal()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(state.path(), fs::Permissions::from_mode(0o700))?;
        }
        let path = root.path().join("Today.md");
        fs::write(&path, "original")?;
        let vault = Vault::open_with_recovery(root.path(), state.path())?;
        let base = vault.read_note("Today.md")?.revision().to_string();
        let request = BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "interrupted-recovery".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "edit".into(),
                path: "Today.md".into(),
                operation: BatchOperation::Edit {
                    expected_revision: base,
                    start_byte: 0,
                    end_byte: 8,
                    replacement: "planned".into(),
                },
            }],
        };
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        let hash = Note::from_source(serde_json::to_string(&request)?)
            .revision()
            .to_string();
        let prepared = vault
            .prepare(&request.items[0])
            .ok()
            .expect("edit prepares");
        let id = vault.batch_recovery_id(&prepared, &name, &hash, 0).unwrap();
        store.save(
            &name,
            &Journal {
                now: None,
                input_fingerprint: None,
                request: None,
                request_hash: hash,
                entries: vec![Some(Entry::Pending {
                    after_revision: prepared.revision(),
                    recovery_id: Some(id.clone()),
                    link_revisions: Vec::new(),
                    tag_updates: Vec::new(),
                    broken_links: Vec::new(),
                    pinned: None,
                    before_bytes: None,
                })],
            },
        )?;

        let mut external = fs::OpenOptions::new().write(true).open(&path)?;
        assert_eq!(
            vault.apply_prepared("Today.md", prepared, Some(id.clone()))?,
            Some(id.clone())
        );
        external.set_len(0)?;
        external.write_all(b"external")?;
        external.sync_all()?;
        drop(vault);

        let reopened = Vault::open_with_recovery(root.path(), state.path())?;
        let replay = reopened.apply_batch(request)?;
        assert!(matches!(&replay.items[0].outcome,
            BatchOutcome::Rejected { reason, recovery_id: Some(known), .. }
                if reason == "recovery_required" && known == &id));
        assert_eq!(fs::read_to_string(path)?, "planned");
        assert_eq!(reopened.recovery_reports()?.len(), 1);
        Ok(())
    }

    #[test]
    fn a_resent_typed_batch_keeps_the_time_of_its_first_attempt()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        let mut vault = Vault::open_with_batch_state(root.path(), state.path())?;
        vault.set_profile(serde_json::from_value(serde_json::json!({
            "preset": "kepano", "nesting": 0, "structure": 0,
            "custom_types": [{"name": "Meeting", "folder": "Meetings/{{year}}",
                "file_name": "{{date}} {{title}}"}],
        }))?);
        // No `now`: the first attempt resolved the current time and stopped
        // before writing. The resend must use that time, not today's.
        let request: BatchRequest = serde_json::from_value(serde_json::json!({
            "batch_id": "typed",
            "items": [{"item_id": "m", "operation": {
                "kind": "create_note", "note_type": "Meeting", "title": "Review"}}],
        }))?;
        let store = vault.batch_store.as_ref().unwrap();
        let name = format!(
            "{}-{}.json",
            store.namespace,
            Note::from_source(request.batch_id.clone()).revision()
        );
        store.save(
            &name,
            &Journal {
                now: Some("2020-01-02T03:04:00+00:00".into()),
                input_fingerprint: None,
                request: None,
                request_hash: Note::from_source(serde_json::to_string(&request)?)
                    .revision()
                    .to_string(),
                entries: vec![None],
            },
        )?;
        let result = vault.apply_batch(request)?;
        assert_eq!(result.items[0].path, "Meetings/2020/2020-01-02 Review.md");
        assert!(
            root.path()
                .join("Meetings/2020/2020-01-02 Review.md")
                .is_file()
        );
        Ok(())
    }

    fn single_item(path: &str, operation: BatchOperation) -> BatchRequest {
        BatchRequest {
            now: None,
            time_zone: None,
            batch_id: "portable".into(),
            reason: None,
            items: vec![BatchItem {
                item_id: "item".into(),
                path: path.into(),
                operation,
            }],
        }
    }

    fn rejected_reason(vault: &Vault, request: &BatchRequest) -> String {
        let preview = serde_json::to_value(vault.preview_batch(request).unwrap()).unwrap();
        assert_eq!(preview["items"][0]["status"], "rejected", "{preview}");
        preview["items"][0]["reason"].as_str().unwrap().to_owned()
    }

    #[test]
    fn creates_with_unportable_names_are_rejected_before_any_write()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir(root.path().join("Notes"))?;
        let vault = Vault::open(root.path())?;
        for path in [
            "Notes/CON.md",
            "Notes/nul.md",
            "Notes/Plan.md:stream",
            "C:x.md",
            "//server/share/x.md",
            "Notes/Plan.md.",
            "Notes/a<b.md",
            "Notes/a\\b.md",
        ] {
            let request = single_item(
                path,
                BatchOperation::Create {
                    create_folders: true,
                    source: "Body\n".into(),
                },
            );
            assert_eq!(
                rejected_reason(&vault, &request),
                "unportable_path",
                "{path}"
            );
        }
        assert_eq!(fs::read_dir(root.path().join("Notes"))?.count(), 0);
        Ok(())
    }

    /// SECRET-01: creates and moves into hidden folders (`.obsidian`,
    /// `.frostflake`, `.git`, any dot-folder) are rejected before any
    /// folder or file is written, even with `create_folders`.
    #[test]
    fn creates_and_moves_into_hidden_folders_are_rejected() -> Result<(), Box<dyn std::error::Error>>
    {
        let root = tempfile::tempdir()?;
        fs::create_dir(root.path().join(".obsidian"))?;
        fs::create_dir(root.path().join("Notes"))?;
        fs::write(root.path().join("Notes/Plan.md"), "Body\n")?;
        let vault = Vault::open(root.path())?;
        for path in [
            ".obsidian/pwned.md",
            ".frostflake/pwned.md",
            ".git/pwned.md",
            ".hidden/pwned.md",
            "Notes/.hidden/pwned.md",
        ] {
            let request = single_item(
                path,
                BatchOperation::Create {
                    create_folders: true,
                    source: "Body\n".into(),
                },
            );
            assert_eq!(
                rejected_reason(&vault, &request),
                "invalid_note_path",
                "{path}"
            );
            assert!(!root.path().join(path).exists(), "{path} was written");
        }
        assert!(!root.path().join(".hidden").exists());
        assert!(!root.path().join(".frostflake").exists());
        let move_request = single_item(
            "Notes/Plan.md",
            BatchOperation::Move {
                expected_revision: Revision::of(b"Body\n").to_string(),
                new_path: ".obsidian/Plan.md".into(),
                link_updates: Vec::new(),
            },
        );
        assert_eq!(rejected_reason(&vault, &move_request), "invalid_note_path");
        assert!(root.path().join("Notes/Plan.md").exists());
        Ok(())
    }

    #[test]
    fn a_create_beside_a_folder_of_the_same_name_is_a_case_collision()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("Notes/plan.md"))?;
        let vault = Vault::open(root.path())?;
        // Equivalent files are refused by the vault-wide check; a folder of
        // the same name is not a file, so only the folder check sees it.
        let request = single_item(
            "Notes/Plan.md",
            BatchOperation::Create {
                create_folders: false,
                source: "Body\n".into(),
            },
        );
        assert_eq!(rejected_reason(&vault, &request), "case_collision");
        // Listed, not probed: a case-insensitive volume finds the folder
        // under either spelling.
        let names: Vec<_> = fs::read_dir(root.path().join("Notes"))?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<Result<_, _>>()?;
        assert_eq!(names, ["plan.md"]);
        assert!(root.path().join("Notes/plan.md").is_dir());
        Ok(())
    }

    #[test]
    fn a_create_of_an_existing_name_is_reported_as_existing_not_as_a_case_collision()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("Notes"))?;
        fs::write(root.path().join("Notes/Plan.md"), "Kept\n")?;
        let vault = Vault::open(root.path())?;
        let request = single_item(
            "Notes/Plan.md",
            BatchOperation::Create {
                create_folders: false,
                source: "Body\n".into(),
            },
        );
        assert_eq!(rejected_reason(&vault, &request), "equivalent_exists");
        assert_eq!(fs::read(root.path().join("Notes/Plan.md"))?, b"Kept\n");
        Ok(())
    }

    #[test]
    fn a_create_through_a_folder_spelled_differently_on_disk_is_refused()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("meetings/2026"))?;
        let vault = Vault::open(root.path())?;
        // A case-insensitive volume would open `meetings` for `Meetings`
        // and file the note under a path spelled unlike the request.
        let request = single_item(
            "Meetings/2026/Standup.md",
            BatchOperation::Create {
                create_folders: false,
                source: "Body\n".into(),
            },
        );
        assert_eq!(
            rejected_reason(&vault, &request),
            "equivalent_folder_exists"
        );
        let preview = serde_json::to_value(vault.preview_batch(&request)?)?;
        assert_eq!(preview["items"][0]["related_path"], "meetings");
        assert!(
            fs::read_dir(root.path().join("meetings/2026"))?
                .next()
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn a_move_to_a_case_variant_of_a_file_in_its_folder_is_rejected()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("A"))?;
        fs::create_dir_all(root.path().join("B"))?;
        let a_text = "# Moved\n";
        let b_text = "# Target\n";
        fs::write(root.path().join("A/Note.md"), a_text)?;
        fs::write(root.path().join("B/note.md"), b_text)?;
        // On a case-insensitive file system `B/Note.md` is the existing
        // `B/note.md`, so the move would hit the `exists` check instead; the
        // fixture then does not test this rule.
        if root.path().join("B/Note.md").exists() {
            return Ok(());
        }
        let vault = Vault::open(root.path())?;
        let revision = vault.read_note("A/Note.md")?.revision().to_string();
        let request = single_item(
            "A/Note.md",
            BatchOperation::Move {
                expected_revision: revision,
                new_path: "B/Note.md".into(),
                link_updates: vec![],
            },
        );
        assert_eq!(rejected_reason(&vault, &request), "case_collision");
        assert_eq!(fs::read(root.path().join("A/Note.md"))?, a_text.as_bytes());
        assert_eq!(fs::read(root.path().join("B/note.md"))?, b_text.as_bytes());
        Ok(())
    }

    #[test]
    fn a_move_to_an_unportable_name_is_rejected_and_a_case_rename_is_not()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("A"))?;
        let text = "# Note\n";
        fs::write(root.path().join("A/Note.md"), text)?;
        let vault = Vault::open(root.path())?;
        let revision = vault.read_note("A/Note.md")?.revision().to_string();
        let to_reserved = single_item(
            "A/Note.md",
            BatchOperation::Move {
                expected_revision: revision.clone(),
                new_path: "A/CON.md".into(),
                link_updates: vec![],
            },
        );
        assert_eq!(rejected_reason(&vault, &to_reserved), "unportable_path");
        // Renaming only the case of the moved file itself is no collision.
        let to_case = single_item(
            "A/Note.md",
            BatchOperation::Move {
                expected_revision: revision,
                new_path: "A/note.md".into(),
                link_updates: vec![],
            },
        );
        let preview = serde_json::to_value(vault.preview_batch(&to_case)?)?;
        assert_ne!(preview["items"][0]["reason"], "case_collision", "{preview}");
        assert_eq!(fs::read(root.path().join("A/Note.md"))?, text.as_bytes());
        Ok(())
    }

    fn delete_request(batch_id: &str, path: &str, revision: &str) -> BatchRequest {
        BatchRequest {
            batch_id: batch_id.into(),
            reason: None,
            now: None,
            time_zone: None,
            items: vec![BatchItem {
                item_id: "delete".into(),
                path: path.into(),
                operation: BatchOperation::Delete {
                    expected_revision: revision.into(),
                },
            }],
        }
    }

    #[test]
    fn a_delete_previews_its_broken_links_and_applies_only_at_its_revision()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir(root.path().join("Research"))?;
        fs::create_dir(root.path().join("Daily"))?;
        let target = "# Target\r\n";
        let daily = "See [[Target]], [[Target#Head|alias]], [md](../Research/Target.md).\r\n";
        fs::write(root.path().join("Research/Target.md"), target)?;
        fs::write(root.path().join("Daily/Today.md"), daily)?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let base = vault
            .read_movable("Research/Target.md")?
            .revision()
            .to_string();
        let request = delete_request("delete-one", "Research/Target.md", &base);
        let preview = serde_json::to_value(vault.preview_batch(&request)?)?;
        assert_eq!(preview["items"][0]["status"], "would_apply", "{preview}");
        let planned_broken: Vec<crate::BrokenLink> =
            serde_json::from_value(preview["items"][0]["broken_links"].clone()).unwrap();
        let broken = preview["items"][0]["broken_links"]
            .as_array()
            .expect("the preview lists broken links");
        assert_eq!(broken.len(), 3, "{preview}");
        assert!(broken.iter().all(|link| link["path"] == "Daily/Today.md"));
        // The preview writes nothing.
        assert_eq!(
            fs::read_to_string(root.path().join("Research/Target.md"))?,
            target
        );

        // A broken-links list that does not survive a round trip is no
        // use to the caller: the struct must carry it through serde.
        let decoded: Vec<crate::BrokenLink> =
            serde_json::from_value(serde_json::to_value(&planned_broken).unwrap()).unwrap();
        assert_eq!(decoded, planned_broken);

        // A stale revision refuses and removes nothing.
        let stale = serde_json::to_value(vault.apply_batch(delete_request(
            "delete-stale",
            "Research/Target.md",
            &Note::from_source("other".into()).revision().to_string(),
        ))?)?;
        assert_eq!(stale["items"][0]["reason"], "conflict", "{stale}");
        assert!(root.path().join("Research/Target.md").exists());

        let applied = serde_json::to_value(vault.apply_batch(request)?)?;
        assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
        // The recomputed list names the same broken links; after the
        // delete the target no longer resolves, so the resolver still
        // reports them against the deleted path.
        assert_eq!(
            applied["items"][0]["broken_links"]
                .as_array()
                .map(|items| items.len()),
            Some(3),
            "{applied}"
        );
        assert!(!root.path().join("Research/Target.md").exists());
        // The linking note is byte-identical: deleting breaks links, it
        // never edits them.
        assert_eq!(
            fs::read_to_string(root.path().join("Daily/Today.md"))?,
            daily
        );

        // Reapplying the same batch is a replay, not an error.
        let resent = serde_json::to_value(vault.apply_batch(delete_request(
            "delete-one",
            "Research/Target.md",
            &base,
        ))?)?;
        assert_eq!(resent["items"][0]["status"], "applied", "{resent}");
        Ok(())
    }

    #[test]
    fn undo_of_a_delete_moves_the_trash_file_back_not_a_second_copy()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir(root.path().join("A"))?;
        let text = "# Note\n";
        fs::write(root.path().join("A/Note.md"), text)?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let base = vault.read_movable("A/Note.md")?.revision().to_string();
        let applied = vault.apply_batch(delete_request("undo-trash", "A/Note.md", &base))?;
        assert!(matches!(
            applied.items[0].outcome,
            crate::BatchOutcome::Applied { .. }
        ));
        assert_eq!(
            fs::read_to_string(root.path().join(".trash/A/Note.md"))?,
            text
        );
        // The dry-run plan moves the trashed file back; it writes nothing.
        let plan = vault.undo_batch("undo-trash", None, true, None)?;
        assert_eq!(plan.items.len(), 1, "{plan:?}");
        assert_eq!(plan.items[0].action, "move");
        assert_eq!(
            plan.items[0].trash_path.as_deref(),
            Some(".trash/A/Note.md")
        );
        assert!(!root.path().join("A/Note.md").exists());
        let done = vault.undo_batch("undo-trash", None, false, None)?;
        assert_eq!(done.items[0].action, "move");
        assert_eq!(fs::read_to_string(root.path().join("A/Note.md"))?, text);
        // No second copy waits in the trash, and no listing resurrects it.
        assert!(!root.path().join(".trash/A/Note.md").exists());
        assert!(vault.list_trash()?.is_empty());
        Ok(())
    }

    #[test]
    fn a_delete_moves_to_the_trash_and_restore_is_byte_identical()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir(root.path().join("Research"))?;
        // BOM + CRLF: a rename, not a rewrite, must survive the round trip.
        let bytes: &[u8] = b"\xef\xbb\xbf# Caf\xc3\xa9 sources\r\n\r\n[[Target]]\r\n";
        fs::write(root.path().join("Research/Café sources.md"), bytes)?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let base = vault
            .read_movable("Research/Café sources.md")?
            .revision()
            .to_string();
        let preview = serde_json::to_value(vault.preview_batch(&delete_request(
            "trash-preview",
            "Research/Café sources.md",
            &base,
        ))?)?;
        assert_eq!(
            preview["items"][0]["trash_path"], ".trash/Research/Café sources.md",
            "{preview}"
        );
        let applied = serde_json::to_value(vault.apply_batch(delete_request(
            "trash-one",
            "Research/Café sources.md",
            &base,
        ))?)?;
        assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
        assert_eq!(
            applied["items"][0]["trash_path"], ".trash/Research/Café sources.md",
            "{applied}"
        );
        assert!(!root.path().join("Research/Café sources.md").exists());
        assert_eq!(
            fs::read(root.path().join(".trash/Research/Café sources.md"))?,
            bytes
        );
        let listed = vault.list_trash()?;
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(listed[0].original_path, "Research/Café sources.md");
        assert_eq!(listed[0].original_folder, "Research");
        assert!(listed[0].deleted_at_ms > 0);
        let receipt = vault.restore_from_trash(".trash/Research/Café sources.md")?;
        assert_eq!(receipt.path, "Research/Café sources.md");
        assert!(!receipt.taken);
        assert_eq!(
            fs::read(root.path().join("Research/Café sources.md"))?,
            bytes
        );
        assert!(!root.path().join(".trash/Research/Café sources.md").exists());
        assert!(
            !root
                .path()
                .join(".trash-meta/Research/Café sources.md.json")
                .exists()
        );
        Ok(())
    }

    #[test]
    fn repeated_deletes_are_numbered_and_restore_onto_a_taken_path_is_numbered()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir(root.path().join("A"))?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let mut trash_paths = Vec::new();
        for (index, text) in ["one\n", "two\n"].iter().enumerate() {
            fs::write(root.path().join("A/Note.md"), text)?;
            let base = vault.read_movable("A/Note.md")?.revision().to_string();
            let applied = serde_json::to_value(vault.apply_batch(delete_request(
                &format!("trash-repeat-{index}"),
                "A/Note.md",
                &base,
            ))?)?;
            assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
            trash_paths.push(
                applied["items"][0]["trash_path"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
            );
        }
        assert_eq!(
            trash_paths,
            vec![
                ".trash/A/Note.md".to_owned(),
                ".trash/A/Note (2).md".to_owned()
            ]
        );
        assert_eq!(
            fs::read_to_string(root.path().join(".trash/A/Note.md"))?,
            "one\n"
        );
        assert_eq!(
            fs::read_to_string(root.path().join(".trash/A/Note (2).md"))?,
            "two\n"
        );
        // A new note takes the original path: the restore is numbered,
        // the occupant is untouched, and the receipt says so.
        fs::write(root.path().join("A/Note.md"), "occupant\n")?;
        let receipt = vault.restore_from_trash(".trash/A/Note.md")?;
        assert_eq!(receipt.original_path, "A/Note.md");
        assert_eq!(receipt.path, "A/Note (2).md");
        assert!(receipt.taken);
        assert_eq!(
            fs::read_to_string(root.path().join("A/Note (2).md"))?,
            "one\n"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("A/Note.md"))?,
            "occupant\n"
        );
        Ok(())
    }

    #[test]
    fn an_external_vault_trash_option_still_uses_the_vault_trash()
    -> Result<(), Box<dyn std::error::Error>> {
        use pkm_core::trash::obsidian_trash_option;
        assert_eq!(
            format!("{:?}", obsidian_trash_option("{\"trashOption\":\"local\"}")),
            "Local"
        );
        assert_eq!(
            format!(
                "{:?}",
                obsidian_trash_option("{\"trashOption\":\"system\"}")
            ),
            "System"
        );
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join(".obsidian"))?;
        fs::write(
            root.path().join(".obsidian/app.json"),
            "{\"trashOption\":\"system\",\"attachmentFolderPath\":\"./\"}",
        )?;
        fs::write(root.path().join("Note.md"), "# Note\n")?;
        let vault = Vault::open_with_batch_state(root.path(), state.path())?;
        let base = vault.read_movable("Note.md")?.revision().to_string();
        let applied = serde_json::to_value(vault.apply_batch(delete_request(
            "trash-system",
            "Note.md",
            &base,
        ))?)?;
        assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
        // "system" still lands in the vault's .trash, never the OS trash.
        assert_eq!(
            applied["items"][0]["trash_path"], ".trash/Note.md",
            "{applied}"
        );
        assert_eq!(
            fs::read_to_string(root.path().join(".trash/Note.md"))?,
            "# Note\n"
        );
        Ok(())
    }

    #[test]
    fn a_delete_refuses_outside_the_write_scope_and_leaves_the_file()
    -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let state = tempfile::tempdir()?;
        fs::create_dir(root.path().join("Daily"))?;
        let text = "# Today\n";
        fs::write(root.path().join("Daily/Today.md"), text)?;
        let mut vault = Vault::open_with_batch_state(root.path(), state.path())?;
        // The write scope lies inside the read scope but excludes Daily,
        // so check_write refuses the delete before anything is removed.
        vault.set_scopes(
            Some(crate::FolderScope::new(&["Daily"])?),
            Some(crate::FolderScope::new(&["Daily/Sub"])?),
        )?;
        let base = Note::from_source(text.into()).revision().to_string();
        let refused = serde_json::to_value(vault.apply_batch(delete_request(
            "delete-scoped",
            "Daily/Today.md",
            &base,
        ))?)?;
        assert_eq!(refused["items"][0]["status"], "rejected", "{refused}");
        assert_eq!(
            fs::read_to_string(root.path().join("Daily/Today.md"))?,
            text
        );
        Ok(())
    }
}
