use std::{
    ffi::OsStr,
    fmt,
    io::{self, Read, Write},
    ops::Range,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, OpenOptions},
};
use pkm_core::{EditError, Note, Revision};
use pkm_objects::PropertyKindMismatch;
use staging::StagedFile;

mod access;
mod ai_files;
mod app_vaults;
mod attachments;
mod audit;
mod base_rows;
mod bases;
mod found_tasks;
pub use base_rows::Stop;
pub use bases::{BaseClock, BaseSource};
pub use found_tasks::{Column, MOST_TASKS, TaskAsk, TaskTally, TasksFound};
mod batch;
#[cfg(any(windows, test))]
mod busy;
mod canvases;
mod check;
mod comments;
mod companions;
mod conflicts;
mod conventions;
mod daily;
mod dated;
mod digest;
#[cfg(feature = "disk-index")]
mod disk_index;
#[cfg(feature = "disk-index")]
pub use disk_index::{index_size, remove_index};
mod durable;
mod edit_sessions;
pub mod file_lock;
// Without the index on the disk there is one kind of index.
#[cfg_attr(
    not(feature = "disk-index"),
    allow(irrefutable_let_patterns, unused_variables)
)]
mod find;
pub mod folders;
mod inbox;
mod link_update;
#[cfg(target_os = "linux")]
mod linux_metadata;
mod listing;
mod many;
pub use many::{ChangedNote, Each, PropertyChange, Written};
mod mermaids;
mod move_done;
mod move_task;
mod moves;
mod note_cache;
mod paths;
#[cfg(feature = "fill-counters")]
#[doc(hidden)]
pub use note_cache::fill_count as fill_count_for_tests;
pub use paths::{PathAsk, PathsFound};
mod backup;
mod export;
mod note_info;
mod object_transactions;
mod objects;
pub use object_transactions::{
    ObjectOperationReceipt, SchemaChangeFile, SchemaChangePlan, TypeChangePlan,
};
pub use pkm_retrieval::bulk::{BulkChange, BulkPlan, RenameScope, Selection};
mod pinned;
#[cfg(any(target_os = "linux", windows))]
mod recovery;
mod recovery_report;
mod rename;
mod restore;
mod rules;
pub mod sandbox;
mod sealed;
mod search;
mod seed;
mod sheets;
pub mod snapshots;
mod staging;
pub mod storage_use;
mod sync_replica;
mod tag_rename;
mod tag_tree;
mod templates;
mod trash;
pub use pkm_retrieval::metadata::TagMatch;
pub use pkm_retrieval::tags::{TagNode, TagTree};
pub use tag_rename::SkippedNote;
mod typed;
pub use sync_replica::SyncListing;
mod tasks;
mod vector_store;
mod versions;
mod walk;
#[cfg(windows)]
mod windows;
pub use access::FolderScope;
pub use app_vaults::{
    VaultLocation, batch_state_dir, default_folder, finish_removals, index_root, is_shared_storage,
    load_vault_location, open_app_vault, remove_vault, save_vault_location, shared_vault_location,
    snapshot_root, validate_vault_folder, vault_location, vault_name, vault_path, vaults_root,
};
pub use attachments::{AttachmentInfo, AttachmentReceipt, FileInfo, FolderImportReport};
pub use audit::{
    AuditPhase, AuditRecord, AuditSink, FileAuditLog, MAX_REASON_CHARS, read_audit_log, vault_id,
};
pub use backup::{
    BACKUP_PREFIX, BACKUP_SCHEMA, BackupFile, BackupManifest, BackupReport, MANIFEST_NAME,
    ManifestEntry, Notebook, backup_name, backups_of, create_backup, list_backups, prune_backups,
    write_backup,
};
pub use batch::{
    BatchItem, BatchOperation, BatchOutcome, BatchPreview, BatchRequest, BatchResult,
    InspectedBatch, InspectedEntry, InspectedItem, PreviewItem, PreviewOutcome, batch_fingerprint,
    inspected_batch_bytes,
};
pub use canvases::{CardReceipt, is_canvas_path};
pub use check::{PendingBatchItem, StateCheck, UnpairedIntent};
pub use conflicts::{ConflictCopy, Resolution, ResolveReceipt};
pub use daily::{DailyNoteEntry, DailyNotePage, DailyNoteReceipt};
pub use dated::{DateQuery, DateSource, DatedNote, DatedPage};
pub use digest::{
    BatchExplanation, ChangeEntry, ChangeKind, ChangePage, CompleteTaskReceipt, EditTaskRequest,
    ExplainedItem, ExtractPlan, ExtractProblem, LinkSuggestion, MAX_CHANGE_LIMIT, MAX_REVIEW_TASKS,
    MAX_SUGGEST_LIMIT, ReviewTask, SeenTask, TaskAction, UndoItem, UndoPlan, WeeklyReview,
};
pub use durable::SYNC_POINTS;
pub use export::{
    ExportProgress, ExportRecord, ExportReport, check_export, export_vault, write_export,
};
pub use find::{Found, FoundByMeaning, Reading};
pub use inbox::{ProcessedReceipt, capture_name};
pub use link_update::{BrokenLink, LinkEdit, LinkPlan, LinkProblem};
pub use listing::{ListEntry, ListKind, ListPage, MAX_LIST_LIMIT};
pub use mermaids::MermaidReceipt;
pub use move_done::{MoveDoneReceipt, MoveDoneRequest};
pub use move_task::{MoveTaskReceipt, MoveTaskRequest};
pub use moves::LinkUpdate;
pub use note_info::{Backlink, BrokenLinkPage, NoteMetadata, NoteRange, ResolvedLink, read_window};
pub use objects::{
    BaseOutcome, ObjectCreate, PROPERTY_TYPES_PATH, RenamePreview, TypeReceipt,
    check_property_type_kind,
};
pub use pinned::{PinnedEntry, PinnedReceipt};
pub use pkm_core::conventions::{
    Confidence, Conventions, DailyConventions, ObjectCandidate, PropertyHint, PropertyKind,
    SkippedFile, TaskCounts, TaskSyntax,
};
pub use pkm_daily::{DailyError, DailySettings};
pub use pkm_retrieval::metadata::Task;
pub use pkm_retrieval::metadata::{Frontmatter, Link, LinkKind};
pub use pkm_rules::{InboxEntry, InboxGroup};
pub use recovery_report::{
    PruneCandidate, PruneOptions, PruneReport, RecoveryReport, RecoveryStatus, RecoverySummary,
    RecoveryVersion,
};
pub use restore::{ArchiveInfo, Restored, check_archive, restore_archive};
pub use search::{
    Citation, CitationResult, DenseState, IndexStatus, PropertyFilter, SearchCriteria, SearchHit,
    SearchMode, SearchPage, WarmedIndex,
};
pub use seed::{SeedFile, seed_plan};
pub use sheets::{CellReceipt, SheetPage, is_not_markdown_path, is_sheet_path};
pub use snapshots::{
    DeletedFile, LocalHistory, Retention, Snapshot, SnapshotPruneReport, SnapshotStore,
    merge_versions,
};
pub use tasks::{
    AddTaskFields, AddTaskReceipt, ConvertTaskReceipt, DEFAULT_GLOBAL_FILTER, MAX_TASK_LIMIT,
    QueryTaskGroup, QueryTaskHit, TASKS_SETTINGS_PATH, TaskHit, TaskPage, TaskQuery,
    TaskQueryResult, TaskStateFilter, convert_batch_id,
};
pub use templates::{
    TemplateCreateReceipt, TemplateEntry, TemplateInsert, TemplateInsertPlan,
    TemplateInsertReceipt, TemplateList,
};
pub use trash::RestoreReceipt;
pub use typed::{
    NotePlan, NoteReceipt, NoteTypeInfo, NoteTypes, PropertyDefault, TemplatePlan, app_config_dir,
    default_profile_path, find_profile, profile_hash, read_profile, resolve_now, time_zone_of,
};
pub use vector_store::{default_index_dir, remove_vectors};
pub use versions::{ComparedVersionLine, HistoryError, HistorySource, VersionComparison};

static SAVE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) use link_update::MOVABLE_EXTENSIONS;

/// Crash points for interruption tests, debug builds only: when
/// `PKM_TEST_CRASH_AT` names this point, the process aborts here without
/// unwinding, as a `kill -9` would. Release builds ignore the variable.
pub const CRASH_POINTS: &[&str] = &[
    "staged",
    "audit_intent",
    "audit_written",
    "batch_pending",
    "batch_applied",
    "recovery_prepared",
    "recovery_exchanged",
    "move_renamed",
    "folder_link_written",
    "object_journal_written",
    "object_file_written",
    "object_copies_written",
    "object_receipt_written",
    "folder_case_staged",
    "folder_renamed",
    "move_link_updated",
    "create_link_updated",
    "move_pinned_updated",
    "tag_rename_note",
    "conflict_resolved_saved",
    "conflict_note_written",
    "many_staged",
    "many_replaced",
    "companion_copied",
    "delete_moved",
    "deleted_forever",
];

#[inline]
pub(crate) fn crash_point(name: &'static str) {
    debug_assert!(CRASH_POINTS.contains(&name));
    #[cfg(debug_assertions)]
    if std::env::var("PKM_TEST_CRASH_AT").is_ok_and(|point| point == name) {
        eprintln!("pkm: aborting at crash point {name}");
        std::process::abort();
    }
}

#[derive(Debug)]
pub enum VaultError {
    InvalidNotePath,
    NotRegularFile,
    InvalidCursor,
    CursorExpired,
    InvalidSearchCriteria,
    BatchUnavailable,
    InvalidBatch,
    BatchIdReused,
    RecoveryUnavailable,
    RecoveryNotFound,
    RecoveryChanged,
    FolderChanged,
    RecoveryRequired {
        id: String,
    },
    /// The path is not under `.frostflake/`, so it is not a vault config file.
    InvalidConfigPath,
    /// The path is outside the client's folder scope.
    OutOfScope,
    /// Opening this vault read-only, an Inbox capture or processing act
    /// would write, so it was refused.
    InboxReadOnly,
    /// A capture cannot be planned: its source or title is unusable.
    Capture(pkm_inbox::CaptureError),
    /// The processing mode is not done, flag, replace, move, archive, or trash.
    InvalidInboxMode(String),
    /// The vault's own rules for the Inbox or daily notes cannot be read, or
    /// a new one cannot be followed.
    Rule(pkm_rules::RuleError),
    InvalidScope,
    /// A write could not be recorded in the audit log, so it was not made.
    AuditUnavailable,
    InvalidReason,
    /// Moves are not available in Linux test-recovery mode.
    MoveUnavailable,
    /// A typed create (`create_note` item) cannot be made; nothing in the
    /// batch was written.
    NoteType {
        item_id: String,
        code: &'static str,
        message: String,
    },
    /// The vault is open read-only, so a daily note that does not exist yet
    /// is not created.
    ReadOnly,
    /// Whoever asked does not want to know any more.
    Stopped,
    /// A daily-note setting or date is unusable.
    Daily(pkm_daily::DailyError),
    /// The shared write path refused a daily-note create; the message names
    /// the batch item's reason.
    DailyRejected(String),
    /// An object could not be created from a vault type; the message is in
    /// words, and `code` is stable for hosts. Nothing was written.
    Object {
        code: &'static str,
        message: String,
        related_path: Option<String>,
        /// Set when the refusal is a property-kind mismatch, so hosts can
        /// name the property, its declared kind, and the given value.
        detail: Option<PropertyKindMismatch>,
    },
    /// The vault's `.frostflake/tasks.json` is not valid task settings.
    InvalidTaskSettings(String),
    /// A pinned-note operation was refused by the pure planner (the stored
    /// pin file is malformed, the path is not pinnable, the note is already
    /// pinned or not pinned, or the position is out of range). The code is
    /// the planner's.
    Pinned {
        code: &'static str,
        message: String,
    },
    /// The text of a task must fit on one non-empty line.
    InvalidTaskText(String),
    /// A `tasks` query block the core subset cannot run; the message
    /// names the offending line and the block source is never modified.
    InvalidTaskQuery(String),
    /// A `.base` file that cannot be read as a base; the message is in words.
    InvalidBase(String),
    /// A `.csv` file that cannot be read as a sheet, or a cell outside it;
    /// the message is in words.
    InvalidSheet(String),
    /// A canvas card edit that cannot be planned.
    Canvas(pkm_core::canvas::CanvasError),
    /// A mermaid edit that cannot be planned.
    Mermaid(pkm_mermaid::EditError),
    /// A comment edit the shared core refused (its range, target, or text).
    Comment(pkm_core::comments::CommentError),
    /// An artifact selector or state operation was refused by the core.
    Artifact(pkm_core::artifact::ArtifactError),
    ArtifactPlan(String),
    Hearth(String),
    /// An attachment larger than the caller's limit (`size` is the file's
    /// size, or the bytes seen when it grew while being read).
    TooLarge {
        size: u64,
        limit: u64,
    },
    /// An attachment read as text whose bytes are not UTF-8.
    NotText,
    /// An attachment import (`import_attachment`) cannot be made; nothing
    /// was written. The code is the core planner's (`invalid_attachment_name`,
    /// `too_large`) or a write refusal mapped like an object's.
    Attachment {
        code: &'static str,
        message: String,
    },
    /// A trash operation named a path outside `.trash/`, or a sidecar
    /// that names a hidden path: refused before anything is touched.
    InvalidTrashPath,
    /// The file is not a conflict copy that sync or the mesh made.
    NotAConflictCopy,
    /// The note of a conflict copy is gone, and a file that looks like it
    /// is at this path: restoring the copy would duplicate the note.
    ConflictNoteMoved(String),
    /// The note at a conflict copy's path shares almost no text with the
    /// copy, so it may be a different note: its bytes are not replaced.
    ConflictNoteReplaced,
    /// Version history was asked of a vault with no history source: an
    /// unsynced local vault keeps no earlier versions (T17).
    NoHistory,
    /// The note has history, but no retained version carries this
    /// revision (T17).
    VersionNotFound,
    /// No journaled batch has this id (explain/undo asked of a batch this
    /// client never applied, or one without batch state).
    UndoNotFound,
    /// An undo was refused because a note this batch wrote has changed
    /// since (the paths are named); nothing was written.
    UndoConflict(Vec<String>),
    /// An undo was refused because the batch changed files this host
    /// cannot restore byte-exactly (the paths are named); nothing was
    /// written.
    NotUndoable(Vec<String>),
    Io(io::Error),
    Edit(EditError),
}

impl fmt::Display for VaultError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidNotePath => {
                formatter.write_str("expected a relative supported text-file path")
            }
            Self::InvalidTrashPath => {
                formatter.write_str("expected a path inside the vault trash (.trash/)")
            }
            Self::NotRegularFile => formatter.write_str("note must be a regular file"),
            Self::InvalidCursor => formatter.write_str("invalid search cursor"),
            Self::CursorExpired => {
                formatter.write_str("search results changed; start a new search")
            }
            Self::InvalidSearchCriteria => {
                formatter.write_str("invalid search criteria (check the date range)")
            }
            Self::BatchUnavailable => {
                formatter.write_str("configure PKM_BATCH_STATE outside the vault")
            }
            Self::InvalidBatch => {
                formatter.write_str("expected 1–6 items with unique nonempty IDs")
            }
            Self::BatchIdReused => {
                formatter.write_str("batch ID was already used with a different request")
            }
            Self::RecoveryUnavailable => formatter.write_str(
                "test recovery is unavailable: it is not enabled for this vault, or this platform or volume lacks what it needs (an atomic exchange on Linux, hard links on Windows)",
            ),
            Self::RecoveryNotFound => formatter.write_str("recovery record was not found"),
            Self::RecoveryChanged => {
                formatter.write_str("recovery versions changed; review them again")
            }
            Self::FolderChanged => formatter.write_str("the folder or a related file changed; review the plan again"),
            Self::RecoveryRequired { id } => write!(formatter, "review recovery record {id}"),
            Self::InvalidConfigPath => {
                formatter.write_str("a vault config path must be under .frostflake/")
            }
            Self::OutOfScope => {
                formatter.write_str("the path is outside this client's folder scope")
            }
            Self::InboxReadOnly => formatter.write_str(
                "this vault is open read-only, so the capture was not written",
            ),
            Self::Capture(error) => fmt::Display::fmt(error, formatter),
            Self::InvalidInboxMode(mode) => {
                write!(formatter, "the processing mode {mode:?} is not done, flag, replace, move, archive, or trash")
            }
            Self::Rule(error) => fmt::Display::fmt(error, formatter),
            Self::InvalidScope => formatter.write_str(
                "expected vault-relative folders, with the write scope inside the read scope",
            ),
            Self::AuditUnavailable => {
                formatter.write_str("the write could not be recorded in the audit log")
            }
            Self::MoveUnavailable => {
                formatter.write_str("moves are not available in test-recovery mode")
            }
            Self::NoteType {
                item_id, message, ..
            } => write!(formatter, "item {item_id}: {message}; nothing was written"),
            Self::Object {
                message,
                related_path,
                ..
            } => {
                write!(formatter, "{message}")?;
                if let Some(path) = related_path {
                    write!(formatter, " ({path})")?;
                }
                Ok(())
            }
            Self::Canvas(error) => fmt::Display::fmt(error, formatter),
            Self::Mermaid(error) => formatter.write_str(&error.message),
            Self::Comment(error) => fmt::Display::fmt(error, formatter),
            Self::Artifact(error) => fmt::Display::fmt(error, formatter),
            Self::ArtifactPlan(message) => formatter.write_str(message),
            Self::Hearth(message) => formatter.write_str(message),
            Self::ReadOnly => formatter.write_str("the vault is open in read-only mode"),
            Self::Stopped => formatter.write_str("the question was withdrawn"),
            Self::Daily(error) => fmt::Display::fmt(error, formatter),
            Self::DailyRejected(reason) => {
                write!(formatter, "the daily note was not written: {reason}")
            }
            Self::Attachment { message, .. } => formatter.write_str(message),
            Self::NotAConflictCopy => formatter
                .write_str("this file is not a conflict copy; its name has no (conflict …) part"),
            Self::ConflictNoteMoved(path) => write!(
                formatter,
                "the note seems to be at {path} now, renamed or moved; restoring the copy would \
                 duplicate it, so nothing was written"
            ),
            Self::ConflictNoteReplaced => formatter.write_str(
                "the note at this path shares almost no text with the copy, so it may be a \
                 different note; nothing was written",
            ),
            Self::NoHistory => formatter.write_str(
                "this vault keeps no version history: it is not synced, \
                 so earlier versions are not available",
            ),
            Self::VersionNotFound => formatter.write_str("no retained version has this revision"),
            Self::UndoNotFound => formatter.write_str("no journaled batch has this id"),
            Self::UndoConflict(paths) => write!(
                formatter,
                "a note this batch wrote has changed since ({}); nothing was undone",
                paths.join(", ")
            ),
            Self::NotUndoable(paths) => write!(
                formatter,
                "this batch changed files that cannot be restored byte-exactly ({}); nothing was undone",
                paths.join(", ")
            ),
            Self::InvalidTaskSettings(message) | Self::InvalidTaskText(message) => {
                formatter.write_str(message)
            }
            Self::Pinned { message, .. } => formatter.write_str(message),
            Self::InvalidTaskQuery(message) => formatter.write_str(message),
            Self::InvalidBase(message) | Self::InvalidSheet(message) => {
                formatter.write_str(message)
            }
            Self::TooLarge { size, limit } => write!(
                formatter,
                "the file is {size} bytes, more than the {limit}-byte limit"
            ),
            Self::NotText => formatter.write_str("the file is not UTF-8 text"),
            Self::InvalidReason => write!(
                formatter,
                "expected a single-line reason of at most {MAX_REASON_CHARS} characters"
            ),
            Self::Io(error) => {
                // An operating-system message carries the absolute vault
                // path; hosts show this text to users and agents, so name
                // the failure by kind instead (the stable code is unchanged).
                // A message authored in this crate carries no path and is
                // shown as written.
                if sealed::is_damaged(error) {
                    formatter.write_str(
                        "a saved recovery or batch file is damaged and was not used",
                    )
                } else if durable::is_sync_failed(error) {
                    formatter.write_str("the change was saved but could not be confirmed on disk")
                } else if error.raw_os_error().is_some() {
                    formatter.write_str(match error.kind() {
                        io::ErrorKind::NotFound => "the file was not found in the vault",
                        io::ErrorKind::PermissionDenied => {
                            "permission was denied by the file system"
                        }
                        io::ErrorKind::AlreadyExists => "a file with this name already exists",
                        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => {
                            "there is no room left on the disk"
                        }
                        io::ErrorKind::InvalidData => "the file could not be read as text",
                        io::ErrorKind::WouldBlock | io::ErrorKind::ResourceBusy => {
                            "the vault is busy; try again"
                        }
                        _ => "the vault could not be read or written",
                    })
                } else {
                    fmt::Display::fmt(error, formatter)
                }
            }
            Self::Edit(error) => fmt::Display::fmt(error, formatter),
        }
    }
}

impl std::error::Error for VaultError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Edit(error) => Some(error),
            _ => None,
        }
    }
}

impl VaultError {
    /// A write became visible but could not be synced to disk.
    pub fn is_sync_failed(&self) -> bool {
        matches!(self, Self::Io(error) if durable::is_sync_failed(error))
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidNotePath => "invalid_note_path",
            Self::InvalidConfigPath => "invalid_config_path",
            Self::NotRegularFile => "not_regular_file",
            Self::InvalidCursor => "invalid_cursor",
            Self::CursorExpired => "cursor_expired",
            Self::InvalidSearchCriteria => "invalid_search_criteria",
            Self::BatchUnavailable => "batch_unavailable",
            Self::InvalidBatch => "invalid_batch",
            Self::BatchIdReused => "idempotency_key_reuse",
            Self::RecoveryUnavailable => "recovery_unavailable",
            Self::RecoveryNotFound => "recovery_not_found",
            Self::RecoveryChanged => "recovery_changed",
            Self::FolderChanged => "folder_changed",
            Self::RecoveryRequired { .. } => "recovery_required",
            Self::OutOfScope => "out_of_scope",
            Self::InboxReadOnly => "read_only",
            Self::Capture(error) => error.code(),
            Self::InvalidInboxMode(_) => "invalid_mode",
            Self::Rule(error) => error.code,
            Self::InvalidScope => "invalid_scope",
            Self::AuditUnavailable => "audit_unavailable",
            Self::InvalidReason => "invalid_reason",
            Self::MoveUnavailable => "move_unavailable",
            Self::Attachment { code, .. } => code,
            Self::InvalidTrashPath => "invalid_trash_path",
            Self::NotAConflictCopy => "not_a_conflict_copy",
            Self::ConflictNoteMoved(_) => "conflict_note_moved",
            Self::ConflictNoteReplaced => "conflict_note_replaced",
            Self::NoHistory => "no_history",
            Self::VersionNotFound => "version_not_found",
            Self::UndoNotFound => "undo_not_found",
            Self::UndoConflict(_) => "undo_conflict",
            Self::NotUndoable(_) => "not_undoable",
            Self::NoteType { code, .. } => code,
            Self::ReadOnly => "read_only",
            Self::Stopped => "stopped",
            Self::Daily(error) => error.code(),
            Self::DailyRejected(_) => "daily_refused",
            Self::Object { code, .. } => code,
            Self::InvalidTaskSettings(_) => "invalid_task_settings",
            Self::Pinned { code, .. } => code,
            Self::InvalidTaskText(_) => "invalid_task_text",
            Self::InvalidTaskQuery(_) => "invalid_task_query",
            Self::InvalidBase(_) => "invalid_base",
            Self::InvalidSheet(_) => "invalid_sheet",
            Self::TooLarge { .. } => "too_large",
            Self::NotText => "not_text",
            Self::Canvas(error) => error.code(),
            Self::Mermaid(error) => error.code,
            Self::Comment(error) => error.code(),
            Self::Artifact(error) => error.code(),
            Self::ArtifactPlan(_) => "invalid_artifact",
            Self::Hearth(message) if message == "state_conflict" => "state_conflict",
            Self::Hearth(_) => "invalid_hearth",
            Self::Edit(EditError::StaleRevision { .. }) => "conflict",
            Self::Edit(EditError::InvalidRange) => "invalid_byte_range",
            Self::Edit(EditError::OverlappingPatches) => "overlapping_patches",
            Self::Io(error) if sealed::is_damaged(error) => "damaged_state",
            Self::Io(error) if durable::is_sync_failed(error) => "sync_failed",
            Self::Io(error) => match error.kind() {
                io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => "storage_full",
                io::ErrorKind::NotFound => "note_not_found",
                io::ErrorKind::InvalidData => "invalid_note_encoding",
                io::ErrorKind::PermissionDenied => "permission_denied",
                io::ErrorKind::AlreadyExists => "note_exists",
                io::ErrorKind::WouldBlock => "vault_busy",
                _ => "vault_io_error",
            },
        }
    }
}

impl From<io::Error> for VaultError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<EditError> for VaultError {
    fn from(error: EditError) -> Self {
        Self::Edit(error)
    }
}

/// What an edit's old bytes are to the version history.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Replaced {
    /// Always a version.
    Version,
    /// One of the many saves of a writing session, here or on another device.
    Typing,
}

pub struct EditReceipt {
    pub note: Note,
    pub recovery_id: Option<String>,
    /// Where the save also wrote the object's `updated`, and by how much
    /// that moved the text behind it.
    stamp: Option<(usize, isize)>,
}

impl EditReceipt {
    /// Where a byte of the text as the caller planned it is in the saved note.
    pub fn saved_at(&self, byte: usize) -> usize {
        edit_sessions::moved_by(self.stamp, byte)
    }
}

/// A validated saved Hearth layout and its full-file revision.
#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultHearthSnapshot {
    pub layout: pkm_core::hearth::HearthLayout,
    pub revision: String,
}

pub struct Vault {
    root: Dir,
    /// The vault's ambient path, for handing a file to the operating system.
    root_path: PathBuf,
    batch_store: Option<batch::BatchStore>,
    /// Private local snapshots of replaced bytes, outside the vault.
    snapshots: Option<Arc<snapshots::SnapshotStore>>,
    /// Shared with views of this vault, so each client ranks from one cache.
    dense: Arc<std::sync::RwLock<Option<Arc<search::DenseIndex>>>>,
    terms: Arc<search::TermCache>,
    /// The note search people use, shared by every view.
    finder: Arc<find::Finder>,
    access: access::Access,
    audit: Option<audit::Audit>,
    /// The audit log file reads consult, when the host set one
    /// (`set_audit_log_path`); the write sink's path is the fallback.
    audit_log_path: Option<PathBuf>,
    /// File revisions from earlier sync scans, by size and times.
    sync_hashes: Arc<sync_replica::HashCache>,
    /// Each note's tags by size and times, for the tag tree.
    tag_cache: Arc<tag_tree::TagCache>,
    /// Parsed notes by path under file stamps, shared by whole-vault scans.
    note_cache: Arc<note_cache::NoteParseCache>,
    /// The rows of bases, for the folders this client may read.
    base_rows: Arc<base_rows::BaseRows>,
    /// What is known of the tasks, for the folders this client may read.
    known_tasks: Arc<found_tasks::KnownTasks>,
    known_inbox: Arc<Mutex<rules::KnownInbox>>,
    /// The paths questions about names are answered from.
    path_list: Arc<paths::PathList>,
    /// Held by the one graph that is being made from the index on the disk.
    #[cfg(feature = "disk-index")]
    graphs: Arc<Mutex<()>>,
    /// Which notes this app session has already marked as updated.
    edit_sessions: Arc<edit_sessions::EditSessions>,
    /// The vault profile for typed creates; see [`Vault::set_profile`].
    profile: Arc<pkm_profile::Profile>,
    #[cfg(any(target_os = "linux", windows))]
    recovery: Option<recovery::RecoveryStore>,
}

/// The local time as formulas count it, for `TODAY` and `NOW`.
fn local_now() -> f64 {
    let now = jiff::ZonedDateTime::now();
    let [year, month, day] = [
        i64::from(now.year()),
        i64::from(now.month()),
        i64::from(now.day()),
    ];
    let seconds =
        f64::from(now.hour()) * 3_600.0 + f64::from(now.minute()) * 60.0 + f64::from(now.second());
    pkm_core::sheet::day_number(year, month, day) + seconds / 86_400.0
}

impl Vault {
    /// The vault's folder on this device, for read-only host information
    /// such as encryption-at-rest detection.
    pub fn root_path(&self) -> &Path {
        &self.root_path
    }

    /// Another handle on the same vault for a different client. It shares
    /// the search caches, batch journal, recovery state, and write locks, and
    /// starts with this vault's scopes and audit; narrow them with
    /// [`Vault::set_scopes`] and [`Vault::set_audit`].
    pub fn view(&self) -> Result<Self, VaultError> {
        Ok(Self {
            root: self.root.try_clone()?,
            root_path: self.root_path.clone(),
            batch_store: self
                .batch_store
                .as_ref()
                .map(batch::BatchStore::try_clone)
                .transpose()?,
            snapshots: self.snapshots.clone(),
            dense: Arc::clone(&self.dense),
            terms: Arc::clone(&self.terms),
            finder: Arc::clone(&self.finder),
            access: self.access.clone(),
            audit: self.audit.clone(),
            audit_log_path: self.audit_log_path.clone(),
            sync_hashes: Arc::clone(&self.sync_hashes),
            tag_cache: Arc::clone(&self.tag_cache),
            note_cache: Arc::clone(&self.note_cache),
            base_rows: Arc::clone(&self.base_rows),
            known_tasks: Arc::clone(&self.known_tasks),
            known_inbox: Arc::clone(&self.known_inbox),
            path_list: Arc::clone(&self.path_list),
            #[cfg(feature = "disk-index")]
            graphs: Arc::clone(&self.graphs),
            edit_sessions: Arc::clone(&self.edit_sessions),
            profile: Arc::clone(&self.profile),
            #[cfg(any(target_os = "linux", windows))]
            recovery: self
                .recovery
                .as_ref()
                .map(recovery::RecoveryStore::try_clone)
                .transpose()?,
        })
    }

    /// Keeps this handle's batch journals apart from other clients': the same
    /// batch id from another client is a different batch, and a replay never
    /// returns another client's receipt. Without it, journals are shared by
    /// every handle of the vault, as between the desktop and a local MCP
    /// client. Writes still share one lock.
    pub fn set_batch_client(&mut self, client: &str) {
        if let Some(store) = &mut self.batch_store {
            store.set_client(client);
        }
    }

    /// The profile typed creates (`create_note` batch items) follow. It is
    /// app configuration outside the vault; without one, the only type is a
    /// plain Note at the vault's root.
    pub fn set_profile(&mut self, profile: pkm_profile::Profile) {
        self.profile = Arc::new(profile);
    }

    pub fn profile(&self) -> &pkm_profile::Profile {
        &self.profile
    }

    /// Opens an existing vault directory without writing to it.
    pub fn open(root: impl AsRef<Path>) -> Result<Self, VaultError> {
        let root = root.as_ref();
        pkm_core::sheet::set_clock(local_now);
        Ok(Self {
            root: Dir::open_ambient_dir(root, ambient_authority())?,
            root_path: root.to_path_buf(),
            batch_store: None,
            snapshots: None,
            dense: Arc::default(),
            terms: Arc::default(),
            finder: Arc::default(),
            access: access::Access::default(),
            audit: None,
            audit_log_path: None,
            sync_hashes: Arc::default(),
            tag_cache: Arc::default(),
            note_cache: Arc::default(),
            base_rows: Arc::default(),
            known_tasks: Arc::default(),
            known_inbox: Arc::default(),
            path_list: Arc::default(),
            #[cfg(feature = "disk-index")]
            graphs: Arc::default(),
            edit_sessions: Arc::default(),
            profile: Arc::new(typed::default_profile()),
            #[cfg(any(target_os = "linux", windows))]
            recovery: None,
        })
    }

    pub fn read_note(&self, path: impl AsRef<Path>) -> Result<Note, VaultError> {
        self.check_read(path.as_ref())?;
        let (directory, name) = self.note_location(path.as_ref())?;
        let (note, _) = load_note(&directory, name)?;
        Ok(note)
    }

    /// The revision of a vault config file, or `None` when it does not exist.
    /// Config files are the vault's own, so client folder scopes do not apply,
    /// as for [`Vault::read_vault_file`].
    pub fn config_revision(&self, path: &str) -> Result<Option<Revision>, VaultError> {
        if !pkm_core::paths::is_config_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        Ok(self
            .read_vault_file(path, pkm_sync::excludes::MAX_SETTINGS_BYTES)?
            .map(|bytes| Revision::of(&bytes)))
    }

    /// The text of a vault config file under `.frostflake/`, or `None` when it
    /// does not exist. Scopes do not apply, as for [`Vault::config_revision`];
    /// bytes that are not UTF-8 fail with `not_text`.
    pub fn read_config(&self, path: &str) -> Result<Option<String>, VaultError> {
        if !pkm_core::paths::is_config_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        self.read_vault_file(path, pkm_sync::excludes::MAX_SETTINGS_BYTES)?
            .map(|bytes| String::from_utf8(bytes).map_err(|_| VaultError::NotText))
            .transpose()
    }

    /// Reads the single Hearth layout file, validating its schema while
    /// retaining unknown fields. No file is created when the layout is absent.
    pub fn read_hearth_layout(&self) -> Result<Option<VaultHearthSnapshot>, VaultError> {
        let Some(source) = self.read_config(pkm_core::hearth::LAYOUT_PATH)? else {
            return Ok(None);
        };
        let layout = pkm_core::hearth::validate_layout(&source)
            .map_err(|error| VaultError::Hearth(error.to_string()))?;
        Ok(Some(VaultHearthSnapshot {
            revision: Revision::of(source.as_bytes()).to_string(),
            layout,
        }))
    }

    /// Validates and writes Hearth's fixed layout path with a full-file CAS.
    /// Existing cards are deliberately left in place when the layout drops
    /// their IDs, so removal and reset remain recoverable.
    pub fn write_hearth_layout(
        &self,
        layout: &pkm_core::hearth::HearthLayout,
        expected: Option<Revision>,
    ) -> Result<VaultHearthSnapshot, VaultError> {
        let source = pkm_core::hearth::serialize_layout(layout)
            .map_err(|error| VaultError::Hearth(error.to_string()))?;
        let layout = pkm_core::hearth::validate_layout(&source)
            .map_err(|error| VaultError::Hearth(error.to_string()))?;
        if source.len() as u64 > pkm_sync::excludes::MAX_SETTINGS_BYTES {
            return Err(VaultError::TooLarge {
                size: source.len() as u64,
                limit: pkm_sync::excludes::MAX_SETTINGS_BYTES,
            });
        }
        self.write_config(pkm_core::hearth::LAYOUT_PATH, expected, &source)?;
        Ok(VaultHearthSnapshot {
            layout,
            revision: Revision::of(source.as_bytes()).to_string(),
        })
    }

    /// Reads a standalone Hearth artifact by card ID. Its private storage path
    /// is constructed from the shared validator and never accepted from callers.
    pub fn read_hearth_card(&self, id: &str) -> Result<Note, VaultError> {
        let path = pkm_core::hearth::card_path(id)
            .ok_or_else(|| VaultError::Hearth("unsafe_card_id".into()))?;
        let bytes = self
            .read_vault_file(&path, pkm_core::artifact::MAX_ARTIFACT_BYTES as u64)?
            .ok_or_else(|| VaultError::Io(io::Error::from(io::ErrorKind::NotFound)))?;
        let source = String::from_utf8(bytes).map_err(|_| VaultError::NotText)?;
        pkm_core::artifact::validate_source(&source, &pkm_core::artifact::Selection::File)
            .map_err(VaultError::Artifact)?;
        Ok(Note::from_source(source))
    }

    /// Creates or replaces one Hearth card with an exact ID and revision CAS.
    /// This operation cannot address arbitrary files inside `.frostflake/`.
    pub fn write_hearth_card(
        &self,
        id: &str,
        source: &str,
        expected: Option<Revision>,
    ) -> Result<Note, VaultError> {
        let path = pkm_core::hearth::card_path(id)
            .ok_or_else(|| VaultError::Hearth("unsafe_card_id".into()))?;
        pkm_core::artifact::validate_source(source, &pkm_core::artifact::Selection::File)
            .map_err(VaultError::Artifact)?;
        self.write_config_limited(
            &path,
            expected,
            source,
            pkm_core::artifact::MAX_ARTIFACT_BYTES as u64,
        )?;
        Ok(Note::from_source(source.to_owned()))
    }

    /// Reads a Hearth card's public artifact snapshot, with the exact source
    /// revision retained separately for the later host CAS.
    pub fn read_hearth_artifact(
        &self,
        id: &str,
    ) -> Result<(Note, pkm_core::artifact::Snapshot), VaultError> {
        let note = self.read_hearth_card(id)?;
        let artifact =
            pkm_core::artifact::snapshot(note.source(), &pkm_core::artifact::Selection::File)
                .map_err(VaultError::Artifact)?;
        Ok((note, artifact))
    }

    /// Writes only the state-section patch of a Hearth card, guarded by both
    /// the card's full revision and (for replacements) the state revision.
    pub fn write_hearth_artifact(
        &self,
        id: &str,
        file_revision: Revision,
        edit: &pkm_core::artifact::StateEdit,
    ) -> Result<(Note, pkm_core::artifact::Snapshot), VaultError> {
        let current = self.read_hearth_card(id)?;
        if current.revision() != file_revision {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let selection = pkm_core::artifact::Selection::File;
        let patch = match edit {
            pkm_core::artifact::StateEdit::Append { record } => {
                pkm_core::artifact::append_state(current.source(), &selection, record)
            }
            pkm_core::artifact::StateEdit::Replace {
                expected_state_revision,
                records,
            } => {
                let expected = expected_state_revision
                    .parse::<Revision>()
                    .map_err(|_| VaultError::ArtifactPlan("invalid_state_revision".into()))?;
                pkm_core::artifact::replace_state(current.source(), &selection, expected, records)
            }
        }
        .map_err(VaultError::Artifact)?;
        pkm_core::artifact::validate_patch(current.source(), &selection, &patch)
            .map_err(VaultError::Artifact)?;
        let updated = current.apply_patches(file_revision, &[patch])?;
        let updated = self.write_hearth_card(id, updated.source(), Some(file_revision))?;
        let artifact = pkm_core::artifact::snapshot(updated.source(), &selection)
            .map_err(VaultError::Artifact)?;
        Ok((updated, artifact))
    }

    /// Writes a vault config file atomically, only if it still has `expected`
    /// (`None`: it must not exist). Bytes are stored exactly as given; a
    /// stale revision writes nothing and returns the `conflict` code.
    pub fn write_config(
        &self,
        path: &str,
        expected: Option<Revision>,
        text: &str,
    ) -> Result<(), VaultError> {
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // Sync in another process replaces this file under the same lock.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.write_config_locked(path, expected, text)
    }

    /// [`write_config`] for a caller already holding the save lock (the pin
    /// writes and their batch journal), so the lock is never taken twice.
    pub(crate) fn write_config_locked(
        &self,
        path: &str,
        expected: Option<Revision>,
        text: &str,
    ) -> Result<(), VaultError> {
        self.write_config_locked_limited(
            path,
            expected,
            text,
            pkm_sync::excludes::MAX_SETTINGS_BYTES,
        )
    }

    fn write_config_limited(
        &self,
        path: &str,
        expected: Option<Revision>,
        text: &str,
        limit: u64,
    ) -> Result<(), VaultError> {
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        // Sync in another process replaces this file under the same lock.
        let _journal = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        self.write_config_locked_limited(path, expected, text, limit)
    }

    fn write_config_locked_limited(
        &self,
        path: &str,
        expected: Option<Revision>,
        text: &str,
        limit: u64,
    ) -> Result<(), VaultError> {
        if !pkm_core::paths::is_config_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        let current = self
            .read_vault_file(path, limit)?
            .map(|bytes| Revision::of(&bytes));
        if current != expected {
            return Err(EditError::StaleRevision {
                actual: current.unwrap_or_else(|| Revision::of(&[])),
            }
            .into());
        }
        let (directory, name) = self.config_location(path)?;
        let mut staged = StagedFile::new(&directory)?;
        staged.write_all(text.as_bytes())?;
        durable::sync_file(staged.as_file(), "staged_file")?;
        // Close the read/stage window for an editor outside this process.
        // The atomic rename remains the commit point; if bytes changed while
        // the replacement was prepared, discard it and report the new hash.
        let latest = self
            .read_vault_file(path, limit)?
            .map(|bytes| Revision::of(&bytes));
        if latest != expected {
            return Err(EditError::StaleRevision {
                actual: latest.unwrap_or_else(|| Revision::of(&[])),
            }
            .into());
        }
        staged.replace(&name)?;
        durable::sync_directory_after(&directory, "config_directory")?;
        Ok(())
    }

    /// Opens (creating when missing) the folder of a config file, with the
    /// file's name in it. Symlinks are never followed.
    fn config_location(&self, path: &str) -> Result<(Dir, String), VaultError> {
        let rest = path
            .strip_prefix(&format!("{}/", pkm_core::paths::CONFIG_FOLDER))
            .ok_or(VaultError::InvalidConfigPath)?;
        if !pkm_core::paths::is_config_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        let mut parts = rest.split('/').collect::<Vec<_>>();
        let name = parts.pop().ok_or(VaultError::InvalidConfigPath)?.to_owned();
        let folders = std::iter::once(pkm_core::paths::CONFIG_FOLDER).chain(parts);
        let mut directory = self.root.try_clone()?;
        for folder in folders {
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::AlreadyExists
                    ) =>
                {
                    if error.kind() == io::ErrorKind::NotFound {
                        directory.create_dir(folder)?;
                        durable::sync_directory_after(&directory, "config_folder")?;
                    }
                    directory = directory.open_dir_nofollow(folder)?;
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok((directory, name))
    }

    /// Updates an existing note using an atomic replacement after validating its revision.
    /// The caller retains the proposed edit if the revision is stale. Editors outside this
    /// process can still change the path after the final check and before replacement.
    pub fn edit_note(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<Note, VaultError> {
        self.edit_note_with_receipt(path, expected_revision, range, replacement)
            .map(|receipt| receipt.note)
    }

    pub fn edit_note_with_receipt(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<EditReceipt, VaultError> {
        self.edit_note_with_reason(path, expected_revision, range, replacement, None)
    }

    /// Like [`Vault::edit_note_with_receipt`], recording `reason` in the
    /// audit log when one is configured. This is the user's edit, or an
    /// agent's on their behalf: the first one of a session also writes the
    /// object's `updated`, in the same write, so the returned note can hold
    /// more than `replacement` says.
    pub fn edit_note_with_reason(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
        reason: Option<&str>,
    ) -> Result<EditReceipt, VaultError> {
        self.edit_stamped(
            path.as_ref(),
            expected_revision,
            range,
            replacement,
            reason,
            Replaced::Version,
        )
    }

    fn edit_stamped(
        &self,
        path: &Path,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
        reason: Option<&str>,
        replaced: Replaced,
    ) -> Result<EditReceipt, VaultError> {
        self.check_write(path)?;
        let name = path.to_str().ok_or(VaultError::InvalidNotePath)?;
        let stamped = self
            .read_note(path)
            .ok()
            .filter(|current| current.revision() == expected_revision)
            .and_then(|current| self.stamp_edit(name, current.source(), &range, replacement));
        let (receipt, time) = match stamped {
            Some(edit) => (
                EditReceipt {
                    stamp: Some(edit.moves),
                    ..self.edit_note_as_given(
                        path,
                        expected_revision,
                        edit.range,
                        &edit.replacement,
                        reason,
                        replaced,
                    )?
                },
                edit.time,
            ),
            None => (
                self.edit_note_as_given(
                    path,
                    expected_revision,
                    range,
                    replacement,
                    reason,
                    replaced,
                )?,
                None,
            ),
        };
        if receipt.note.revision() != expected_revision {
            self.edit_sessions.saved(name, time);
        }
        Ok(receipt)
    }

    /// Writes exactly these bytes: a change that is not the user's edit, such
    /// as a version from another device.
    pub(crate) fn edit_note_as_given(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
        reason: Option<&str>,
        replaced: Replaced,
    ) -> Result<EditReceipt, VaultError> {
        let path = path.as_ref();
        self.check_write(path)?;
        audit::valid_reason(reason)?;
        // Snapshot the exact bytes being replaced before any write path,
        // including the recovery and audited paths below. Identical bytes
        // dedupe, so a second hook elsewhere cannot add a duplicate row.
        if let Ok(current) = self.read_note(path) {
            let name = path.to_str().ok_or(VaultError::InvalidNotePath)?;
            let bytes = current.source().as_bytes();
            match current.apply_edit(expected_revision, range.clone(), replacement) {
                Ok(next) if replaced == Replaced::Typing => {
                    self.snapshot_before_save(name, bytes, next.source().as_bytes(), "edit");
                }
                _ => self.snapshot_before_write(name, bytes, "edit", false),
            }
        }
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _journal_guard = self
            .batch_store
            .as_ref()
            .map(batch::BatchStore::lock)
            .transpose()?;
        if !self.is_audited() {
            return self.edit_locked(path, expected_revision, range, replacement, None);
        }
        // Plan first, so a stale or invalid edit writes no audit records.
        let current = self.read_note(path)?;
        let planned = current.apply_edit(expected_revision, range.clone(), replacement)?;
        if planned == current {
            return Ok(EditReceipt {
                stamp: None,
                note: planned,
                recovery_id: None,
            });
        }
        let display = path.to_str().ok_or(VaultError::InvalidNotePath)?;
        self.audited(
            audit::PlannedWrite {
                kind: "edit",
                batch: None,
                path: display,
                new_path: None,
                base: Some(expected_revision),
                planned: planned.revision(),
                start: range.start,
                end: range.end,
                inserted: replacement.len(),
                reason,
            },
            || self.edit_locked(path, expected_revision, range.clone(), replacement, None),
            |receipt| receipt.recovery_id.clone(),
        )
    }

    /// Applies a sorted, non-overlapping patch list as one revision-checked
    /// write: every patch or none. The patches are folded into a single
    /// replacement over the current bytes (the bytes between patches copied
    /// as they are), so the durable write, recovery, batching, and audit
    /// paths are those of [`Vault::edit_note_with_reason`]. The fold reads
    /// the note first; the write re-checks the revision under the save
    /// lock, so a change between the two is refused as a conflict.
    pub fn edit_note_patches(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        patches: &[pkm_core::transaction::Patch],
        reason: Option<&str>,
    ) -> Result<EditReceipt, VaultError> {
        self.edit_patches(
            path.as_ref(),
            expected_revision,
            patches,
            reason,
            Replaced::Version,
        )
    }

    /// Like [`Vault::edit_note_patches`], for what an editor saves by itself
    /// while someone types: what it replaces is a version of its own only as
    /// [`SnapshotStore::record_save`] says. Every other edit, a restore or an
    /// agent's above all, always leaves the version it replaced.
    pub fn save_typing(
        &self,
        path: impl AsRef<Path>,
        expected_revision: Revision,
        patches: &[pkm_core::transaction::Patch],
    ) -> Result<EditReceipt, VaultError> {
        self.edit_patches(
            path.as_ref(),
            expected_revision,
            patches,
            None,
            Replaced::Typing,
        )
    }

    fn edit_patches(
        &self,
        path: &Path,
        expected_revision: Revision,
        patches: &[pkm_core::transaction::Patch],
        reason: Option<&str>,
        replaced: Replaced,
    ) -> Result<EditReceipt, VaultError> {
        self.check_write(path)?;
        let current = self.read_note(path)?;
        match current.compose_patches(expected_revision, patches)? {
            Some((range, replacement)) => self.edit_stamped(
                path,
                expected_revision,
                range,
                &replacement,
                reason,
                replaced,
            ),
            None => Ok(EditReceipt {
                stamp: None,
                note: current,
                recovery_id: None,
            }),
        }
    }

    fn edit_locked(
        &self,
        path: &Path,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
        _recovery_id: Option<String>,
    ) -> Result<EditReceipt, VaultError> {
        #[cfg(any(target_os = "linux", windows))]
        if let Some(recovery) = &self.recovery {
            return recovery.edit(
                self,
                path,
                expected_revision,
                range,
                replacement,
                _recovery_id,
            );
        }
        let (directory, name) = self.note_location(path)?;
        let (note, original) = load_note(&directory, name)?;
        let edited = note.apply_edit(expected_revision, range, replacement)?;
        if edited != note {
            let staged = stage_note(&directory, &edited, &original)?;
            // Windows cannot rename over a file this process holds open.
            drop(original);
            crash_point("staged");
            commit_note(staged, &directory, name, expected_revision)?;
        }
        Ok(EditReceipt {
            stamp: None,
            note: edited,
            recovery_id: None,
        })
    }

    /// The folder and file name of a note, sheet, or canvas.
    fn note_location<'path>(&self, path: &'path Path) -> Result<(Dir, &'path OsStr), VaultError> {
        // Notes, sheets (CSV), canvases (JSON Canvas), Excalidraw drawings,
        // standalone HTML artifacts and Base definitions (`.base`): text
        // files read and written with the same revision and path rules.
        // The Base definition editor plans byte patches through this path.
        //
        // The hidden note with the properties of a canvas, drawing or table
        // is read and written as a note, but moves only with its file.
        let owner = path.to_str().and_then(pkm_core::companion::companion_owner);
        if let (Some(owner), Some(name)) = (owner, path.file_name()) {
            let (directory, _) = self.location(Path::new(&owner), MOVABLE_EXTENSIONS)?;
            return Ok((directory, name));
        }
        self.location(path, &["md", "csv", "canvas", "excalidraw", "html", "base"])
    }

    /// The folder and file name of a file a batch `move` may move: a note,
    /// sheet, or canvas, or a base (`.base`), which is moved but never
    /// read or written as a note.
    pub(crate) fn movable_location<'path>(
        &self,
        path: &'path Path,
    ) -> Result<(Dir, &'path OsStr), VaultError> {
        self.location(path, MOVABLE_EXTENSIONS)
    }

    /// Reads a file a batch `move` may move (see
    /// [`Vault::movable_location`]) with the note rules.
    pub(crate) fn read_movable(&self, path: impl AsRef<Path>) -> Result<Note, VaultError> {
        self.check_read(path.as_ref())?;
        let (directory, name) = self.movable_location(path.as_ref())?;
        let (note, _) = load_note(&directory, name)?;
        Ok(note)
    }

    fn location<'path>(
        &self,
        path: &'path Path,
        extensions: &[&str],
    ) -> Result<(Dir, &'path OsStr), VaultError> {
        // On Windows a name such as `note.md:x`, `nul.md`, or `note.md.`
        // would open an alternate data stream, a device, or another file.
        #[cfg(windows)]
        if path
            .to_str()
            .is_none_or(|path| pkm_core::portable::check_relative_path(path).is_err())
        {
            return Err(VaultError::InvalidNotePath);
        }
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        // A hidden segment (`.obsidian`, `.frostflake`, `.git`, any dot-name,
        // including the file name itself) is never a note path: listing,
        // search, daily notes, and folder scopes already refuse them, and
        // without this check a whole-vault client could read, create, edit,
        // move, or delete notes inside app config folders (SECRET-01). Sync
        // replication goes through `file_location`, so synced hidden files
        // (`.obsidian` notes and settings) still replicate.
        if name.to_str().is_none_or(|name| name.starts_with('.')) {
            return Err(VaultError::InvalidNotePath);
        }
        if !Path::new(name).extension().is_some_and(|extension| {
            extensions
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        }) {
            return Err(VaultError::InvalidNotePath);
        }
        let mut directory = self.root.try_clone()?;
        let folders: Vec<&std::ffi::OsStr> = components
            .map(|component| match component {
                Component::Normal(folder) => Ok(folder),
                _ => Err(VaultError::InvalidNotePath),
            })
            .collect::<Result<_, _>>()?;
        // Refuse a hidden folder before opening any of them, so the refusal
        // does not depend on which folders exist on disk.
        if folders
            .iter()
            .any(|folder| folder.to_str().is_none_or(|folder| folder.starts_with('.')))
        {
            return Err(VaultError::InvalidNotePath);
        }
        for folder in folders {
            directory = directory.open_dir_nofollow(folder)?;
        }
        Ok((directory, name))
    }
}

/// The largest note (`.md`, sheet, canvas, or drawing) read whole into
/// memory, in bytes. A larger file is refused with `TooLarge` instead of
/// being loaded unbounded (SECRET-02).
pub const MAX_NOTE_BYTES: u64 = 16 * 1024 * 1024;

fn load_note(directory: &Dir, name: &OsStr) -> Result<(Note, File), VaultError> {
    if !directory.symlink_metadata(name)?.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    let mut file = directory.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(VaultError::NotRegularFile);
    }
    // Refuse an oversized note before reading: a multi-gigabyte file with a
    // note extension must not be loaded whole into memory. One byte past
    // the limit is read so a file that grew since the metadata call is
    // still refused, like `read_attachment`.
    let size = metadata.len();
    if size > MAX_NOTE_BYTES {
        return Err(VaultError::TooLarge {
            size,
            limit: MAX_NOTE_BYTES,
        });
    }
    let mut bytes = Vec::with_capacity(size.min(MAX_NOTE_BYTES) as usize);
    std::io::Read::by_ref(&mut file)
        .take(MAX_NOTE_BYTES.saturating_add(1))
        .read_to_end(&mut bytes)?;
    let read = bytes.len() as u64;
    if read > MAX_NOTE_BYTES {
        return Err(VaultError::TooLarge {
            size: read,
            limit: MAX_NOTE_BYTES,
        });
    }
    let text = String::from_utf8(bytes)
        .map_err(|error| VaultError::Io(io::Error::new(io::ErrorKind::InvalidData, error)))?;
    Ok((Note::from_source(text), file))
}

fn stage_note<'dir>(
    directory: &'dir Dir,
    note: &Note,
    original: &File,
) -> io::Result<StagedFile<'dir>> {
    let permissions = original.metadata()?.permissions();
    if permissions.readonly() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note is read-only",
        ));
    }
    let mut staged = StagedFile::new(directory)?;
    staged.write_all(note.source().as_bytes())?;
    #[cfg(target_os = "linux")]
    linux_metadata::copy(original, staged.as_file(), permissions)?;
    #[cfg(not(target_os = "linux"))]
    staged.as_file().set_permissions(permissions)?;
    #[cfg(windows)]
    windows::copy_metadata(original, staged.as_file())?;
    durable::sync_file(staged.as_file(), "staged_file")?;
    Ok(staged)
}

fn commit_note(
    staged: StagedFile<'_>,
    directory: &Dir,
    name: &OsStr,
    expected_revision: Revision,
) -> Result<(), VaultError> {
    replace_note(staged, directory, name, expected_revision)?;
    durable::sync_directory_after(directory, "note_directory")?;
    Ok(())
}

fn replace_note(
    staged: StagedFile<'_>,
    directory: &Dir,
    name: &OsStr,
    expected_revision: Revision,
) -> Result<(), VaultError> {
    let (current, current_file) = load_note(directory, name)?;
    if current.revision() != expected_revision {
        return Err(EditError::StaleRevision {
            actual: current.revision(),
        }
        .into());
    }
    if current_file.metadata()?.permissions() != staged.as_file().metadata()?.permissions() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "note permissions changed during save",
        )
        .into());
    }
    #[cfg(target_os = "linux")]
    linux_metadata::verify(&current_file, staged.as_file())?;
    #[cfg(windows)]
    windows::verify(&current_file, staged.as_file())?;
    // Windows cannot rename over a file this process holds open.
    drop(current_file);
    staged.replace(name)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn refuses_to_overwrite_an_attribute_changed_after_staging()
    -> Result<(), Box<dyn std::error::Error>> {
        use rustix::fs::{XattrFlags, fgetxattr, fsetxattr};

        let fixture = tempfile::tempdir()?;
        let path = fixture.path().join("note.md");
        fs::write(&path, "original")?;
        let vault = Vault::open(fixture.path())?;
        let (directory, name) = vault.note_location(Path::new("note.md"))?;
        let (original, file) = load_note(&directory, name)?;
        fsetxattr(&file, "user.example", b"before", XattrFlags::CREATE)?;
        let edited = original.apply_edit(original.revision(), 0..0, "edited ")?;
        let staged = stage_note(&directory, &edited, &file)?;
        fsetxattr(&file, "user.example", b"after", XattrFlags::REPLACE)?;

        assert!(matches!(
            commit_note(staged, &directory, name, original.revision()),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::PermissionDenied
        ));
        let mut buffer = [0; 16];
        let current = fs::File::open(&path)?;
        let length = fgetxattr(&current, "user.example", &mut buffer[..])?;
        assert_eq!(&buffer[..length], b"after");
        assert_eq!(fs::read_to_string(path)?, "original");
        Ok(())
    }

    #[test]
    fn notices_external_save_after_staging() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = tempfile::tempdir()?;
        let note_path = fixture.path().join("note.md");
        fs::write(&note_path, "original")?;
        let vault = Vault::open(fixture.path())?;
        let (directory, name) = vault.note_location(Path::new("note.md"))?;
        let (original, file) = load_note(&directory, name)?;
        let revised = original.apply_edit(original.revision(), 0..0, "proposed ")?;
        let staged = stage_note(&directory, &revised, &file)?;
        // Windows refuses a rename over a file still open here.
        drop(file);

        let outside_save = fixture.path().join("outside-save.tmp");
        fs::write(&outside_save, "edited externally")?;
        fs::rename(outside_save, &note_path)?;

        let actual = Note::from_source("edited externally".to_owned()).revision();
        assert!(matches!(
            commit_note(staged, &directory, name, original.revision()),
            Err(VaultError::Edit(EditError::StaleRevision { actual: revision })) if revision == actual
        ));
        assert_eq!(fs::read_to_string(note_path)?, "edited externally");
        assert_eq!(fixture.path().read_dir()?.count(), 1);
        Ok(())
    }

    /// Android denies the `linkat` commit of anonymous staging, so saves use named staging there.
    #[test]
    fn named_staging_saves_and_cleans_up_like_android() -> Result<(), Box<dyn std::error::Error>> {
        let _named = staging::force_named_staging();
        let fixture = tempfile::tempdir()?;
        let daily = fixture.path().join("Daily");
        fs::create_dir(&daily)?;
        let source = "\u{feff}# Today\r\n\r\nCaf\u{e9} plan 👋🏽\r\n- [ ] Task\r\n";
        fs::write(daily.join("note.md"), source)?;
        let vault = Vault::open(fixture.path())?;
        let note = vault.read_note("Daily/note.md")?;
        let start = source.find("plan").unwrap();

        let edited = vault.edit_note(
            "Daily/note.md",
            note.revision(),
            start..start + 4,
            "outline",
        )?;
        assert_eq!(edited.source(), source.replacen("plan", "outline", 1));
        assert_eq!(
            fs::read(daily.join("note.md"))?,
            source.replacen("plan", "outline", 1).into_bytes()
        );
        assert_eq!(daily.read_dir()?.count(), 1);

        fs::write(daily.join("note.md"), "Changed outside.\r\n")?;
        assert!(matches!(
            vault.edit_note("Daily/note.md", edited.revision(), 0..0, "stale "),
            Err(VaultError::Edit(EditError::StaleRevision { .. }))
        ));
        assert_eq!(
            fs::read_to_string(daily.join("note.md"))?,
            "Changed outside.\r\n"
        );
        assert_eq!(daily.read_dir()?.count(), 1);
        Ok(())
    }

    /// SECRET-01: a note path through a hidden folder (`.obsidian`,
    /// `.frostflake`, `.git`, any dot-folder) is refused on every platform:
    /// with no folder scope the whole-vault client could otherwise read,
    /// create, edit, move, or delete notes inside app config folders.
    /// Sync replication uses `file_location`, not `location`, so synced
    /// hidden files are unaffected.
    #[test]
    fn hidden_folder_note_paths_are_refused() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = tempfile::tempdir()?;
        fs::create_dir(fixture.path().join(".obsidian"))?;
        fs::write(fixture.path().join(".obsidian/hidden.md"), "hidden\n")?;
        fs::create_dir(fixture.path().join(".frostflake"))?;
        fs::write(fixture.path().join(".frostflake/cfg.md"), "cfg\n")?;
        fs::create_dir_all(fixture.path().join("Notes/.hidden"))?;
        fs::write(fixture.path().join("Notes/.hidden/inner.md"), "inner\n")?;
        fs::write(fixture.path().join(".hidden.md"), "dotfile\n")?;
        let vault = Vault::open(fixture.path())?;
        for path in [
            ".obsidian/hidden.md",
            ".frostflake/cfg.md",
            ".hidden.md",
            "Notes/.hidden/inner.md",
        ] {
            assert!(
                matches!(vault.read_note(path), Err(VaultError::InvalidNotePath)),
                "{path} read"
            );
            assert!(
                matches!(
                    vault.edit_note(path, Revision::of(b"hidden\n"), 0..0, "x"),
                    Err(VaultError::InvalidNotePath)
                ),
                "{path} edit"
            );
        }
        // The bytes on disk are untouched, and a visible note still works.
        assert_eq!(
            fs::read_to_string(fixture.path().join(".obsidian/hidden.md"))?,
            "hidden\n"
        );
        fs::write(fixture.path().join("visible.md"), "visible\n")?;
        assert_eq!(vault.read_note("visible.md")?.source(), "visible\n");
        Ok(())
    }

    /// SECRET-02: a note file larger than the cap is refused with
    /// `TooLarge` instead of being read whole into memory.
    #[test]
    fn oversized_note_is_refused() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = tempfile::tempdir()?;
        let path = fixture.path().join("big.md");
        fs::write(&path, vec![b'x'; MAX_NOTE_BYTES as usize + 1])?;
        let vault = Vault::open(fixture.path())?;
        assert!(matches!(
            vault.read_note("big.md"),
            Err(VaultError::TooLarge {
                limit: MAX_NOTE_BYTES,
                ..
            })
        ));
        Ok(())
    }
}
