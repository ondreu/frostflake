//! Revision-checked folder operations and their private recovery journal.
//! A file that is no note, such as a picture or a PDF, moves and goes to the
//! Trash the same way: it is a tree of one entry.

use pkm_retrieval::link_update::{LinkEdit, LinkProblem};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum FolderAction {
    Move { path: String, new_path: String },
    Delete { path: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FolderEntry {
    pub path: String,
    /// Exact byte revision, or null for a directory.
    pub revision: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FolderPlan {
    pub action: FolderAction,
    pub from: String,
    pub to: String,
    pub entries: Vec<FolderEntry>,
    pub links: Vec<LinkEdit>,
    pub problems: Vec<LinkProblem>,
    /// Links in properties that stay as they are (see `LinkPlan::unwritten`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unwritten: Vec<LinkProblem>,
    pub collisions: Vec<String>,
    pub revision: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct FolderReceipt {
    pub id: String,
    pub from: String,
    pub to: String,
}

use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    io::{self, Read, Write},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use pkm_core::{
    EditError, Note, Revision, companion::companion_owner, paths::path_key, trash::TrashMeta,
};
use pkm_retrieval::link_update::{
    apply_link_edits, folder_destination, plan_folder_links, valid_folder_path,
};
use sha2::{Digest, Sha256};

use crate::{
    SAVE_LOCK, Vault, VaultError, batch::BatchStore, commit_note, crash_point, durable, load_note,
    rename::rename_no_replace, search::visit_files_and_companions, stage_note, staging::StagedFile,
};

type Documents = BTreeMap<String, String>;
type LinkInputs = (Documents, Vec<String>);

#[derive(Deserialize, Serialize)]
struct Change {
    path: String,
    before: Option<String>,
    after: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Transaction {
    receipt: FolderReceipt,
    identity: (u64, u64),
    before: Vec<FolderEntry>,
    changes: Vec<Change>,
}

fn invalid(message: &'static str) -> VaultError {
    io::Error::new(io::ErrorKind::InvalidInput, message).into()
}

fn exists() -> VaultError {
    io::Error::new(io::ErrorKind::AlreadyExists, "folder destination exists").into()
}

fn stale() -> VaultError {
    VaultError::FolderChanged
}

fn missing(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::NotFound
}

fn read_file(directory: &Dir, name: &OsStr) -> io::Result<File> {
    let file = directory.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected a regular file",
        ));
    }
    Ok(file)
}

fn parent_and_name(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

#[cfg(windows)]
const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;

/// Files that have their own revision-checked move and delete (`batch.rs`),
/// which know the note in them.
fn has_own_move(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|kind| {
            ["md", "csv", "canvas", "base", "excalidraw"]
                .iter()
                .any(|own| kind.eq_ignore_ascii_case(own))
        })
}

fn extension(path: &str) -> Option<String> {
    Some(Path::new(path).extension()?.to_str()?.to_lowercase())
}

fn is_canvas(path: &str) -> bool {
    extension(path).as_deref() == Some("canvas")
}

fn file_revision(directory: &Dir, name: &OsStr) -> io::Result<String> {
    let mut file = read_file(directory, name)?;
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn tree_identity(directory: &Dir) -> io::Result<(u64, u64)> {
    let metadata = directory.dir_metadata()?;
    Ok((metadata.dev(), metadata.ino()))
}

fn draft_name(receipt: &FolderReceipt) -> String {
    let (parent, _) = parent_and_name(&receipt.from);
    join_path(parent, &format!(".pkm-folder-{}", receipt.id))
}

fn join_path(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn inside(path: &str, folder: &str) -> bool {
    path == folder
        || path
            .strip_prefix(folder)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

fn pending_name(store: &BatchStore) -> String {
    format!("folder.{}.pending", store.namespace)
}

fn receipt_name(store: &BatchStore, id: &str) -> String {
    format!("folder.{}.{id}", store.namespace)
}

fn map_entry(entry: &FolderEntry, tx: &Transaction) -> FolderEntry {
    let path = folder_destination(&entry.path, &tx.receipt.from, &tx.receipt.to);
    let revision = tx
        .changes
        .iter()
        .find(|change| change.path == entry.path)
        .and_then(|change| change.after.as_ref())
        .map(|text| Revision::of(text.as_bytes()).to_string())
        .or_else(|| entry.revision.clone());
    FolderEntry { path, revision }
}

impl Vault {
    /// Previews exact link byte ranges and the complete source tree. No state
    /// is created by a preview, including for a read-only client.
    pub fn plan_folder(&self, action: FolderAction) -> Result<FolderPlan, VaultError> {
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _file = self
            .batch_store
            .as_ref()
            .map(BatchStore::lock_for_reading)
            .transpose()?;
        self.build_folder_plan(action).map(|(plan, _)| plan)
    }

    pub(crate) fn folder_directory(&self, path: &str, create: bool) -> io::Result<Dir> {
        let mut directory = self.root.try_clone()?;
        for component in path.split('/').filter(|part| !part.is_empty()) {
            match directory.open_dir_nofollow(component) {
                Ok(child) => directory = child,
                Err(error) if create && missing(&error) => {
                    match directory.create_dir(component) {
                        Ok(()) => durable::sync_directory_after(&directory, "created_folder")?,
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(error) => return Err(error),
                    }
                    directory = directory.open_dir_nofollow(component)?;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(directory)
    }

    fn exact_tree(&self, path: &str) -> io::Result<Option<Dir>> {
        let mut directory = self.root.try_clone()?;
        for name in path.split('/').filter(|part| !part.is_empty()) {
            // Compare the actual spelling of every component. Besides
            // distinguishing both sides of a case-only rename, this keeps
            // the source prefix identical to the paths found by link walks.
            let name = OsStr::new(name);
            let mut found = false;
            for entry in directory.entries()? {
                if entry?.file_name() == name {
                    found = true;
                    break;
                }
            }
            if !found {
                return Ok(None);
            }
            directory = directory.open_dir_nofollow(name)?;
        }
        Ok(Some(directory))
    }

    /// The folder and name of a file at exactly this spelling.
    fn exact_file<'path>(&self, path: &'path str) -> io::Result<Option<(Dir, &'path OsStr)>> {
        let (parent, name) = parent_and_name(path);
        let name = OsStr::new(name);
        let Some(directory) = self.exact_tree(parent)? else {
            return Ok(None);
        };
        for entry in directory.entries()? {
            let entry = entry?;
            if entry.file_name() == name {
                return Ok(entry.file_type()?.is_file().then_some((directory, name)));
            }
        }
        Ok(None)
    }

    /// Which folder or file on the disk stands at `path`.
    fn entry_identity(&self, path: &str) -> io::Result<Option<(u64, u64)>> {
        if let Some((directory, name)) = self.exact_file(path)? {
            let metadata = read_file(&directory, name)?.metadata()?;
            return Ok(Some((metadata.dev(), metadata.ino())));
        }
        self.exact_tree(path)?
            .map(|directory| tree_identity(&directory))
            .transpose()
    }

    fn folder_inventory(&self, path: &str) -> Result<Vec<FolderEntry>, VaultError> {
        fn walk(
            directory: &Dir,
            path: &str,
            entries: &mut Vec<FolderEntry>,
        ) -> Result<(), VaultError> {
            entries.push(FolderEntry {
                path: path.into(),
                revision: None,
            });
            let mut keys = BTreeSet::new();
            for entry in directory.entries()? {
                let entry = entry?;
                let name = entry.file_name();
                let kind = entry.file_type()?;
                let child = join_path(
                    path,
                    name.to_str()
                        .ok_or_else(|| invalid("non-Unicode entry in folder"))?,
                );
                let shown = name.to_str().unwrap_or_default();
                // The properties of a canvas, drawing or table go along.
                let companion = companion_owner(shown).filter(|_| kind.is_file());
                if !valid_folder_path(companion.as_deref().unwrap_or(shown)) {
                    return Err(invalid("hidden, system or nonportable entry in folder"));
                }
                if !keys.insert(path_key(name.to_str().unwrap_or_default())) {
                    return Err(invalid("folder contains colliding names"));
                }
                #[cfg(windows)]
                {
                    use cap_std::fs::MetadataExt as _;
                    if entry.metadata()?.file_attributes() & HIDDEN_OR_SYSTEM != 0 {
                        return Err(invalid("hidden or system entry in folder"));
                    }
                }
                if kind.is_dir() {
                    let child_dir = directory.open_dir_nofollow(&name)?;
                    walk(&child_dir, &child, entries)?;
                } else if kind.is_file() {
                    entries.push(FolderEntry {
                        path: child,
                        revision: Some(file_revision(directory, &name)?),
                    });
                } else {
                    return Err(invalid("symlink or special entry in folder"));
                }
            }
            Ok(())
        }
        if let Some((directory, name)) = self.exact_file(path)? {
            #[cfg(windows)]
            {
                use cap_std::fs::MetadataExt as _;
                if directory.symlink_metadata(name)?.file_attributes() & HIDDEN_OR_SYSTEM != 0 {
                    return Err(invalid("hidden or system file"));
                }
            }
            return Ok(vec![FolderEntry {
                path: path.into(),
                revision: Some(file_revision(&directory, name)?),
            }]);
        }
        let directory = self.exact_tree(path)?.ok_or_else(|| {
            io::Error::new(io::ErrorKind::NotFound, "source folder does not exist")
        })?;
        #[cfg(windows)]
        {
            use cap_std::fs::MetadataExt as _;
            if directory.dir_metadata()?.file_attributes() & HIDDEN_OR_SYSTEM != 0 {
                return Err(invalid("hidden or system folder"));
            }
        }
        let mut entries = Vec::new();
        walk(&directory, path, &mut entries)?;
        entries.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(entries)
    }

    /// The notes of the vault and the paths of all its files.
    pub(crate) fn folder_documents(&self) -> Result<LinkInputs, VaultError> {
        self.link_documents(false)
    }

    /// The same, with the canvases among the notes when asked for them.
    fn link_documents(&self, canvases: bool) -> Result<LinkInputs, VaultError> {
        let mut notes = BTreeMap::new();
        let mut paths = Vec::new();
        visit_files_and_companions(
            &self.root,
            &crate::access::Access::default(),
            &mut |directory, name, path| {
                // Properties may link to what moves; no link leads to them.
                if !name.starts_with('.') {
                    paths.push(path.to_owned());
                }
                let canvas = canvases && is_canvas(path);
                if canvas || extension(path).as_deref() == Some("md") {
                    let mut file = read_file(directory, OsStr::new(name))?;
                    let mut bytes = Vec::new();
                    Read::by_ref(&mut file)
                        .take(crate::MAX_NOTE_BYTES + 1)
                        .read_to_end(&mut bytes)?;
                    if bytes.len() as u64 > crate::MAX_NOTE_BYTES {
                        // A canvas the app cannot open has no cards it shows.
                        if canvas {
                            return Ok(());
                        }
                        return Err(VaultError::TooLarge {
                            size: bytes.len() as u64,
                            limit: crate::MAX_NOTE_BYTES,
                        });
                    }
                    if let Ok(source) = String::from_utf8(bytes) {
                        notes.insert(path.to_owned(), source);
                    }
                }
                Ok(())
            },
        )?;
        paths.sort();
        Ok((notes, paths))
    }

    fn folder_collisions(&self, from: &str, to: &str) -> Result<Vec<String>, VaultError> {
        let (parent, name) = parent_and_name(to);
        let (from_parent, from_name) = parent_and_name(from);
        let directory = self.folder_directory(parent, false)?;
        let key = path_key(name);
        let mut collisions = Vec::new();
        for entry in directory.entries()? {
            let entry = entry?;
            let entry_name = entry.file_name();
            if let Some(entry_name) = entry_name.to_str()
                && path_key(entry_name) == key
                && !(from_parent == parent && from_name == entry_name && from != to)
            {
                let path = join_path(parent, entry_name);
                collisions.push(if self.access.can_read(&path) {
                    path
                } else {
                    String::new()
                });
            }
        }
        collisions.sort();
        Ok(collisions)
    }

    fn trash_folder_target(&self, from: &str) -> Result<String, VaultError> {
        let (_, leaf) = parent_and_name(from);
        for entry in self.root.entries()? {
            let name = entry?.file_name();
            if let Some(name) = name.to_str() {
                let key = path_key(name);
                if matches!(key.as_str(), ".trash" | ".trash-meta") && name != key {
                    return Err(invalid("Trash has a conflicting directory spelling"));
                }
            }
        }
        let existing = match self.folder_directory(".trash", false) {
            Ok(directory) => directory
                .entries()?
                .map(|entry| entry.map(|entry| path_key(&entry.file_name().to_string_lossy())))
                .collect::<io::Result<BTreeSet<_>>>()?,
            Err(error) if missing(&error) => BTreeSet::new(),
            Err(error) => return Err(error.into()),
        };
        // A file keeps its extension: `Plan (2).png`.
        let (stem, ending) = match leaf.rfind('.') {
            Some(dot) if dot > 0 && self.exact_file(from)?.is_some() => leaf.split_at(dot),
            _ => (leaf, ""),
        };
        for number in 1_u64.. {
            let candidate = if number == 1 {
                leaf.to_owned()
            } else {
                format!("{stem} ({number}){ending}")
            };
            if !existing.contains(&path_key(&candidate)) {
                if !valid_folder_path(&candidate) {
                    return Err(invalid("trash destination name is too long"));
                }
                return Ok(format!(".trash/{candidate}"));
            }
        }
        unreachable!("finite directory entries cannot exhaust trash names")
    }

    fn build_folder_plan(
        &self,
        action: FolderAction,
    ) -> Result<(FolderPlan, LinkInputs), VaultError> {
        let (from, target) = match &action {
            FolderAction::Move { path, new_path } => (path, Some(new_path)),
            FolderAction::Delete { path } => (path, None),
        };
        if !valid_folder_path(from) {
            return Err(invalid("invalid source folder"));
        }
        self.check_write(Path::new(from))?;
        let entries = self.folder_inventory(from)?;
        let is_file = matches!(entries.as_slice(), [entry] if entry.revision.is_some());
        if is_file
            && (has_own_move(from)
                || target.is_some_and(|target| extension(target) != extension(from)))
        {
            return Err(invalid("not a file this operation moves"));
        }
        let mut links = Vec::new();
        let mut problems = Vec::new();
        let mut unwritten = Vec::new();
        let mut notes = Documents::new();
        let mut paths = Vec::new();
        let (to, collisions) = if let Some(target) = target {
            let from_key = path_key(from);
            let target_key = path_key(target);
            if !valid_folder_path(target)
                || from == target
                || (from_key != target_key && inside(&target_key, &from_key))
                || (from_key == target_key && parent_and_name(from).0 != parent_and_name(target).0)
            {
                return Err(invalid("invalid folder destination"));
            }
            self.check_write(Path::new(target))?;
            let (parent, _) = parent_and_name(target);
            if !parent.is_empty() && self.exact_tree(parent)?.is_none() {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "destination folder does not exist",
                )
                .into());
            }
            let collisions = self.folder_collisions(from, target)?;
            if collisions.is_empty() {
                (notes, paths) = self.link_documents(true)?;
                let (canvases, sources): (Vec<_>, Vec<_>) = notes
                    .iter()
                    .map(|(p, s)| (p.clone(), s.clone()))
                    .partition(|(path, _)| is_canvas(path));
                let plan = plan_folder_links(&sources, &canvases, &paths, from, target);
                problems = plan.problems;
                unwritten = plan.unwritten;
                for edit in plan.edits {
                    let original = folder_destination(&edit.path, target, from);
                    if self.access.can_write(&edit.path) && self.access.can_write(&original) {
                        links.push(edit);
                    } else {
                        problems.push(LinkProblem {
                            path: edit.path,
                            start_byte: edit.start_byte,
                            end_byte: edit.end_byte,
                            reason: "outside_write_scope".into(),
                        });
                    }
                }
                for problem in problems.iter_mut().chain(&mut unwritten) {
                    if !self.access.can_read(&problem.path) {
                        problem.path.clear();
                        problem.start_byte = 0;
                        problem.end_byte = 0;
                    }
                }
            }
            (target.clone(), collisions)
        } else {
            (self.trash_folder_target(from)?, Vec::new())
        };
        let observed: BTreeMap<_, _> = notes
            .iter()
            .map(|(path, text)| (path, Revision::of(text.as_bytes()).to_string()))
            .collect();
        let mut plan = FolderPlan {
            from: from.clone(),
            action,
            to,
            entries,
            links,
            problems,
            unwritten,
            collisions,
            revision: String::new(),
        };
        plan.revision = crate::batch::batch_fingerprint(&(&plan, observed, &paths))?;
        Ok((plan, (notes, paths)))
    }

    /// Applies a reviewed plan once all names and byte revisions match.
    pub fn apply_folder(&self, expected: &FolderPlan) -> Result<FolderReceipt, VaultError> {
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _file = store.lock()?;
        self.recover_folder_locked(store)?;
        let (plan, (notes, paths)) = self.build_folder_plan(expected.action.clone())?;
        if &plan != expected {
            return Err(stale());
        }
        if !plan.collisions.is_empty() {
            return Err(exists());
        }
        if !plan.problems.is_empty() {
            return Err(invalid("unresolved folder link problems"));
        }
        let mut grouped: BTreeMap<&str, Vec<&LinkEdit>> = BTreeMap::new();
        for edit in &plan.links {
            grouped.entry(&edit.path).or_default().push(edit);
        }
        let mut changes = Vec::new();
        for (path, edits) in grouped {
            let path = folder_destination(path, &plan.to, &plan.from);
            let before = notes.get(&path).ok_or_else(stale)?;
            changes.push(Change {
                path,
                before: Some(before.clone()),
                after: Some(apply_link_edits(before, &edits)),
            });
        }
        if matches!(plan.action, FolderAction::Delete { .. }) {
            self.folder_directory(".trash", true)?;
            let deleted_at_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |time| {
                    i64::try_from(time.as_millis()).unwrap_or(i64::MAX)
                });
            for entry in plan
                .entries
                .iter()
                .filter(|entry| entry.revision.is_some() && companion_owner(&entry.path).is_none())
            {
                let path = folder_destination(&entry.path, &plan.from, &plan.to);
                let path =
                    pkm_core::trash::trash_meta_path(&path).ok_or(VaultError::InvalidTrashPath)?;
                let after = serde_json::to_string(&TrashMeta {
                    original_path: entry.path.clone(),
                    deleted_at_ms,
                })
                .map_err(io::Error::other)?;
                changes.push(Change {
                    path,
                    before: None,
                    after: Some(after),
                });
            }
        }
        let identity = self.entry_identity(&plan.from)?.ok_or_else(stale)?;
        let transaction = Transaction {
            receipt: FolderReceipt {
                id: format!("{:016x}", crate::staging::random()),
                from: plan.from,
                to: plan.to,
            },
            identity,
            before: plan.entries,
            changes,
        };
        let check_links =
            matches!(plan.action, FolderAction::Move { .. }).then_some((notes, paths));
        self.run_folder_transaction(store, &transaction, check_links)
    }

    /// Reverses exactly the completed operation, including its link bytes.
    /// Later modifications or a newly occupied original path block Undo.
    pub fn undo_folder(&self, id: &str) -> Result<FolderReceipt, VaultError> {
        if id.len() != 16 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(invalid("invalid folder receipt"));
        }
        let store = self
            .batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)?;
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _file = store.lock()?;
        self.recover_folder_locked(store)?;
        let saved: Transaction = store
            .load_record(&receipt_name(store, id), "folder receipt")?
            .ok_or(VaultError::RecoveryNotFound)?;
        let FolderReceipt { from, to, .. } = &saved.receipt;
        self.check_write(Path::new(from))?;
        if !to.starts_with(".trash/") {
            self.check_write(Path::new(to))?;
        }
        for change in &saved.changes {
            if !change.path.starts_with(".trash-meta/") {
                self.check_write(Path::new(&change.path))?;
                self.check_write(Path::new(&folder_destination(&change.path, from, to)))?;
            }
        }
        let undo_id = format!("{id}-undo");
        if let Some(done) =
            store.load_record::<Transaction>(&receipt_name(store, &undo_id), "folder receipt")?
        {
            return Ok(done.receipt);
        }
        if !self.folder_collisions(to, from)?.is_empty() {
            return Err(exists());
        }
        let mut before: Vec<_> = saved
            .before
            .iter()
            .map(|entry| map_entry(entry, &saved))
            .collect();
        before.sort_by(|a, b| a.path.cmp(&b.path));
        let changes = saved
            .changes
            .into_iter()
            .map(|change| Change {
                path: folder_destination(&change.path, from, to),
                before: change.after,
                after: change.before,
            })
            .collect();
        let undo = Transaction {
            receipt: FolderReceipt {
                id: undo_id,
                from: to.clone(),
                to: from.clone(),
            },
            identity: saved.identity,
            before,
            changes,
        };
        self.run_folder_transaction(store, &undo, None)
    }

    /// Rolls back an interrupted uncommitted operation when a writable
    /// client opens the vault. The private journal is shared by clients
    /// that share the vault's existing batch state directory.
    pub fn recover_folder_operations(&self) -> Result<(), VaultError> {
        let Some(store) = &self.batch_store else {
            return Ok(());
        };
        let _guard = SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let _file = store.lock_for_reading()?;
        self.recover_folder_locked(store)
    }

    fn run_folder_transaction(
        &self,
        store: &BatchStore,
        tx: &Transaction,
        observed: Option<LinkInputs>,
    ) -> Result<FolderReceipt, VaultError> {
        if self.folder_inventory(&tx.receipt.from)? != tx.before
            || self.entry_identity(&tx.receipt.from)? != Some(tx.identity)
        {
            return Err(stale());
        }
        for change in &tx.changes {
            if self.read_change(&change.path)? != change.before {
                return Err(stale());
            }
        }
        let pending = pending_name(store);
        let committed = receipt_name(store, &tx.receipt.id);
        store.save_record(&pending, &Some(tx))?;
        let apply: Result<(), VaultError> = (|| {
            for change in &tx.changes {
                self.write_change(&change.path, &change.before, &change.after)?;
                crash_point("folder_link_written");
                #[cfg(test)]
                tests::AFTER_CHANGE.with(|hook| {
                    if let Some(hook) = hook.take() {
                        hook();
                    }
                });
            }
            if let Some((mut observed, paths)) = observed {
                for change in &tx.changes {
                    if let Some(after) = &change.after {
                        observed.insert(change.path.clone(), after.clone());
                    }
                }
                if self.link_documents(true)? != (observed, paths) {
                    return Err(stale());
                }
            }
            let mut expected = tx.before.clone();
            for entry in &mut expected {
                if let Some(change) = tx.changes.iter().find(|change| change.path == entry.path)
                    && let Some(after) = &change.after
                {
                    entry.revision = Some(Revision::of(after.as_bytes()).to_string());
                }
            }
            if self.folder_inventory(&tx.receipt.from)? != expected
                || self.tree_at(&tx.receipt.from, tx.identity)? != Some(true)
            {
                return Err(stale());
            }
            if !self
                .folder_collisions(&tx.receipt.from, &tx.receipt.to)?
                .is_empty()
            {
                return Err(exists());
            }
            if path_key(&tx.receipt.from) == path_key(&tx.receipt.to) {
                let stage = draft_name(&tx.receipt);
                self.rename_tree(&tx.receipt.from, &stage)?;
                crash_point("folder_case_staged");
                self.rename_tree(&stage, &tx.receipt.to)?;
            } else {
                self.rename_tree(&tx.receipt.from, &tx.receipt.to)?;
            }
            crash_point("folder_renamed");
            let mut relocated = tx
                .before
                .iter()
                .map(|entry| map_entry(entry, tx))
                .collect::<Vec<_>>();
            relocated.sort_by(|a, b| a.path.cmp(&b.path));
            if self.folder_inventory(&tx.receipt.to)? != relocated {
                return Err(stale());
            }
            store.save_record(&committed, tx)?;
            Ok(())
        })();
        if let Err(error) = apply {
            self.recover_folder_locked(store)?;
            return Err(error);
        }
        store.save_record(&pending, &Option::<Transaction>::None)?;
        self.edit_sessions.moved(&tx.receipt.from, &tx.receipt.to);
        // In the Trash a note keeps its pin, so Undo needs nothing.
        if ![&tx.receipt.from, &tx.receipt.to]
            .iter()
            .any(|path| path.starts_with(".trash/"))
        {
            self.repin_folder(&tx.receipt.from, &tx.receipt.to);
        }
        Ok(tx.receipt.clone())
    }

    fn tree_at(&self, path: &str, identity: (u64, u64)) -> Result<Option<bool>, VaultError> {
        Ok(self
            .entry_identity(path)?
            .map(|current| current == identity))
    }

    fn recover_folder_locked(&self, store: &BatchStore) -> Result<(), VaultError> {
        let pending = pending_name(store);
        let Some(Some(tx)) =
            store.load_record::<Option<Transaction>>(&pending, "folder journal")?
        else {
            return Ok(());
        };
        if store
            .load_record::<Transaction>(&receipt_name(store, &tx.receipt.id), "folder receipt")?
            .is_none()
        {
            let FolderReceipt { from, to, .. } = &tx.receipt;
            if self.tree_at(from, tx.identity)? != Some(true) {
                let stage = draft_name(&tx.receipt);
                let current = if self.tree_at(&stage, tx.identity)? == Some(true) {
                    stage
                } else if self.tree_at(to, tx.identity)? == Some(true) {
                    // A case-insensitive volume needs the same intermediate
                    // name when rolling back a completed case-only rename.
                    if path_key(from) == path_key(to) {
                        self.rename_tree(to, &stage)?;
                        stage
                    } else {
                        to.clone()
                    }
                } else {
                    return Err(stale());
                };
                self.rename_tree(&current, from)?;
            }
            for change in tx.changes.iter().rev() {
                if self.read_change(&change.path)? == change.after {
                    self.write_change(&change.path, &change.after, &change.before)?;
                }
            }
        }
        store.save_record(&pending, &Option::<Transaction>::None)?;
        Ok(())
    }

    fn rename_tree(&self, from: &str, to: &str) -> Result<(), VaultError> {
        let (from_parent, from_name) = parent_and_name(from);
        let (to_parent, to_name) = parent_and_name(to);
        let source = self.exact_tree(from_parent)?.ok_or_else(stale)?;
        let target = self.exact_tree(to_parent)?.ok_or_else(stale)?;
        rename_no_replace(&source, OsStr::new(from_name), &target, OsStr::new(to_name))?;
        durable::sync_directory_after(&source, "move_directories")?;
        if from_parent != to_parent {
            durable::sync_directory_after(&target, "move_directories")?;
        }
        Ok(())
    }

    pub(crate) fn read_change(&self, path: &str) -> Result<Option<String>, VaultError> {
        let (parent, name) = parent_and_name(path);
        let result = self
            .folder_directory(parent, false)
            .and_then(|directory| read_file(&directory, OsStr::new(name)));
        match result {
            Ok(mut file) => {
                let mut text = String::new();
                file.read_to_string(&mut text)?;
                Ok(Some(text))
            }
            Err(error) if missing(&error) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn write_change(
        &self,
        path: &str,
        before: &Option<String>,
        after: &Option<String>,
    ) -> Result<(), VaultError> {
        self.write_journal_change(path, before, after, true)
    }

    /// The caller can defer syncing directories until all data files are
    /// durable. It must sync every affected parent before publishing success.
    pub(crate) fn write_journal_change(
        &self,
        path: &str,
        before: &Option<String>,
        after: &Option<String>,
        sync_directory: bool,
    ) -> Result<(), VaultError> {
        let (parent, name) = parent_and_name(path);
        let directory = self.folder_directory(parent, before.is_none())?;
        let name = OsStr::new(name);
        match (before, after) {
            (Some(before), Some(after)) => {
                let expected = Revision::of(before.as_bytes());
                let (current, original) = load_note(&directory, name)?;
                if current.revision() != expected {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                let staged = stage_note(&directory, &Note::from_source(after.clone()), &original)?;
                drop(original);
                if sync_directory {
                    commit_note(staged, &directory, name, expected)?;
                } else {
                    crate::replace_note(staged, &directory, name, expected)?;
                }
            }
            (None, Some(after)) => {
                let mut file = StagedFile::new(&directory)?;
                file.write_all(after.as_bytes())?;
                durable::sync_file(file.as_file(), "created_file")?;
                file.commit_new(name)?;
                if sync_directory {
                    durable::sync_directory_after(&directory, "created_file_directory")?;
                }
            }
            (Some(_), None) => {
                if self.read_change(path)? != *before {
                    return Err(stale());
                }
                directory.remove_file(name)?;
                if sync_directory {
                    durable::sync_directory_after(&directory, "deleted_file_directory")?;
                }
            }
            (None, None) => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, fs, process::Command};

    thread_local! {
        pub(super) static AFTER_CHANGE: Cell<Option<Box<dyn FnOnce()>>> = const { Cell::new(None) };
    }

    use super::*;

    const INBOUND: &str = "\u{feff}Heading 🧪\r\n[[Old/Sub/Branch#Topic|alias]]\r\n[branch](Old/Sub/Branch.md#Topic)\r\n[asset](Old/Sub/blob.bin)\r\n";
    const INSIDE: &str = "\u{feff}# Topic\r\n[home](../../Home.md)\r\n[asset](blob.bin)\r\n";

    fn fixture(root: &Path) {
        fs::create_dir_all(root.join("Old/Sub/Empty")).unwrap();
        fs::create_dir(root.join("Dest")).unwrap();
        fs::write(root.join("Home.md"), INBOUND).unwrap();
        fs::write(root.join("Old/Sub/Branch.md"), INSIDE).unwrap();
        fs::write(root.join("Old/Sub/blob.bin"), [0, 255, 7]).unwrap();
    }

    fn movement(path: &str, new_path: &str) -> FolderAction {
        FolderAction::Move {
            path: path.into(),
            new_path: new_path.into(),
        }
    }

    #[test]
    fn pins_follow_a_moved_folder_and_come_back_with_undo() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        fs::write(root.path().join("Older.md"), "").unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let mut revision = None;
        for path in ["Older.md", "Old/Sub/Branch.md", "Home.md"] {
            revision = Some(
                vault
                    .pin_note(path, None, revision.as_deref(), None)
                    .unwrap()
                    .revision,
            );
        }
        let pins = || -> Vec<_> {
            let list = vault.list_pinned().unwrap().pinned;
            list.into_iter()
                .map(|pin| (pin.path, pin.missing))
                .collect()
        };
        let named = |paths: [&str; 3], missing| {
            paths.map(|path| (path.to_owned(), missing && path.contains('/')))
        };
        let plan = vault.plan_folder(movement("Old", "Dest/New")).unwrap();
        let moved = vault.apply_folder(&plan).unwrap();
        assert_eq!(
            pins(),
            named(["Older.md", "Dest/New/Sub/Branch.md", "Home.md"], false)
        );
        vault.undo_folder(&moved.id).unwrap();
        let before = named(["Older.md", "Old/Sub/Branch.md", "Home.md"], false);
        assert_eq!(pins(), before);

        let delete = FolderAction::Delete { path: "Old".into() };
        let deleted = vault
            .apply_folder(&vault.plan_folder(delete).unwrap())
            .unwrap();
        assert_eq!(
            pins(),
            named(["Older.md", "Old/Sub/Branch.md", "Home.md"], true)
        );
        vault.undo_folder(&deleted.id).unwrap();
        assert_eq!(pins(), before);
    }

    #[test]
    fn folder_move_updates_both_directions_and_undo_restores_exact_bytes() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let plan = vault.plan_folder(movement("Old", "Dest/New")).unwrap();
        assert_eq!(plan.entries.len(), 5);
        assert_eq!(plan.links.len(), 4);
        assert!(plan.collisions.is_empty());
        assert!(plan.problems.is_empty());
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            INBOUND.as_bytes()
        );

        let result = vault.apply_folder(&plan).unwrap();
        assert!(!root.path().join("Old").exists());
        assert!(root.path().join("Dest/New/Sub/Empty").is_dir());
        assert_eq!(
            fs::read(root.path().join("Dest/New/Sub/blob.bin")).unwrap(),
            [0, 255, 7]
        );
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            INBOUND.replace("Old/Sub/", "Dest/New/Sub/").as_bytes(),
        );
        assert_eq!(
            fs::read(root.path().join("Dest/New/Sub/Branch.md")).unwrap(),
            INSIDE
                .replace("../../Home.md", "../../../Home.md")
                .as_bytes(),
        );
        vault.undo_folder(&result.id).unwrap();
        assert!(!root.path().join("Dest/New").exists());
        assert!(root.path().join("Old/Sub/Empty").is_dir());
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            INBOUND.as_bytes()
        );
        assert_eq!(
            fs::read(root.path().join("Old/Sub/Branch.md")).unwrap(),
            INSIDE.as_bytes()
        );
    }

    #[test]
    fn folder_delete_numbers_collisions_and_trash_undo_restores_tree() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        fs::create_dir_all(root.path().join(".trash/OLD")).unwrap();
        fs::write(root.path().join(".trash/OLD/keep.bin"), [1]).unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let plan = vault
            .plan_folder(FolderAction::Delete { path: "Old".into() })
            .unwrap();
        assert_eq!(plan.to, ".trash/Old (2)");
        let receipt = vault.apply_folder(&plan).unwrap();
        assert!(root.path().join(".trash/Old (2)/Sub/Empty").is_dir());
        let mut listed: Vec<_> = vault
            .list_trash()
            .unwrap()
            .into_iter()
            .map(|entry| entry.original_path)
            .collect();
        listed.sort();
        assert_eq!(
            listed,
            ["OLD/keep.bin", "Old/Sub/Branch.md", "Old/Sub/blob.bin"]
        );
        assert_eq!(
            fs::read(root.path().join(".trash/Old (2)/Sub/blob.bin")).unwrap(),
            [0, 255, 7]
        );
        vault.undo_folder(&receipt.id).unwrap();
        assert!(root.path().join("Old/Sub/Empty").is_dir());
        assert!(!root.path().join(".trash/Old (2)").exists());
        assert_eq!(vault.list_trash().unwrap().len(), 1);
        assert_eq!(
            fs::read(root.path().join(".trash/OLD/keep.bin")).unwrap(),
            [1]
        );
    }

    #[test]
    fn folder_refuses_collisions_descendants_hidden_entries_and_stale_bytes() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        fs::create_dir(root.path().join("Dest/NEW")).unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let collision = vault.plan_folder(movement("Old", "Dest/New")).unwrap();
        assert_eq!(collision.collisions, ["Dest/NEW"]);
        assert!(vault.apply_folder(&collision).is_err());
        assert!(vault.plan_folder(movement("Old", "Old/Sub/Child")).is_err());
        assert!(vault.plan_folder(movement("Old", "Dest/AUX")).is_err());

        let plan = vault.plan_folder(movement("Old", "Dest/Other")).unwrap();
        let external = "\u{feff}External 🧪\r\n[[Old/Sub/Branch]]\r\n";
        fs::write(root.path().join("Home.md"), external).unwrap();
        assert!(vault.apply_folder(&plan).is_err());
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            external.as_bytes()
        );
        assert!(root.path().join("Old/Sub/Empty").is_dir());

        fs::write(root.path().join("Old/.system"), "keep").unwrap();
        assert!(vault.plan_folder(movement("Old", "Dest/Other")).is_err());
    }

    #[test]
    fn folder_external_edit_during_apply_rolls_back_earlier_rewrites() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let plan = vault.plan_folder(movement("Old", "Dest/New")).unwrap();
        let home = root.path().join("Home.md");
        let external = "\u{feff}External copy\r\n[[Old/Sub/Branch]]\r\n";
        AFTER_CHANGE
            .with(|hook| hook.set(Some(Box::new(move || fs::write(home, external).unwrap()))));

        assert!(vault.apply_folder(&plan).is_err());
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            external.as_bytes()
        );
        assert_eq!(
            fs::read(root.path().join("Old/Sub/Branch.md")).unwrap(),
            INSIDE.as_bytes()
        );
        assert!(!root.path().join("Dest/New").exists());
    }

    #[cfg(unix)]
    #[test]
    fn folder_never_follows_a_symlink() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fixture(root.path());
        let unchanged = outside.path().join("Keep.md");
        fs::write(&unchanged, INBOUND).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("Old/Sub/Outside")).unwrap();
        let vault = Vault::open(root.path()).unwrap();
        assert!(vault.plan_folder(movement("Old", "Dest/New")).is_err());
        assert_eq!(fs::read(unchanged).unwrap(), INBOUND.as_bytes());
    }

    #[test]
    fn folder_delete_refuses_a_trash_case_alias() {
        let root = tempfile::tempdir().unwrap();
        fixture(root.path());
        fs::create_dir(root.path().join(".TRASH")).unwrap();
        let vault = Vault::open(root.path()).unwrap();
        assert!(
            vault
                .plan_folder(FolderAction::Delete { path: "Old".into() })
                .is_err()
        );
        assert_eq!(
            fs::read(root.path().join("Old/Sub/blob.bin")).unwrap(),
            [0, 255, 7]
        );
    }

    #[test]
    fn folder_planner_requires_exact_parent_spelling() {
        let root = tempfile::tempdir().unwrap();
        fixture(root.path());
        let vault = Vault::open(root.path()).unwrap();
        assert!(vault.plan_folder(movement("old/Sub", "Dest/Sub")).is_err());
        assert!(vault.plan_folder(movement("Old/Sub", "dest/Sub")).is_err());
        assert!(vault.plan_folder(movement("Old/Sub", "Dest/Sub")).is_ok());
    }

    #[test]
    fn folder_case_only_rename_uses_exact_spelling() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fixture(root.path());
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let plan = vault.plan_folder(movement("Old", "OLD")).unwrap();
        let receipt = vault.apply_folder(&plan).unwrap();
        assert!(vault.exact_tree("OLD").unwrap().is_some());
        assert!(vault.exact_tree("Old").unwrap().is_none());
        vault.undo_folder(&receipt.id).unwrap();
        assert!(vault.exact_tree("Old").unwrap().is_some());
        assert!(vault.exact_tree("OLD").unwrap().is_none());
    }

    #[test]
    fn folder_crash_driver() {
        let Some(root) = std::env::var_os("PKM_FOLDER_CRASH_ROOT") else {
            return;
        };
        let root = Path::new(&root);
        let vault = Vault::open_with_batch_state(root.join("vault"), root.join("state")).unwrap();
        let target = std::env::var("PKM_FOLDER_CRASH_TARGET").unwrap();
        let from = std::env::var("PKM_FOLDER_CRASH_FROM").unwrap_or_else(|_| "Old".into());
        let plan = vault.plan_folder(movement(&from, &target)).unwrap();
        vault.apply_folder(&plan).unwrap();
        panic!("folder crash point did not fire");
    }

    #[test]
    #[cfg(debug_assertions)]
    fn folder_recovery_rolls_back_link_write_case_stage_and_tree_rename() {
        for (point, target) in [
            ("folder_link_written", "Dest/New"),
            ("folder_case_staged", "OLD"),
            ("folder_renamed", "Dest/New"),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().join("vault");
            let state = directory.path().join("state");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&state).unwrap();
            fixture(&root);
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "folders::tests::folder_crash_driver",
                    "--nocapture",
                ])
                .env("PKM_FOLDER_CRASH_ROOT", directory.path())
                .env("PKM_FOLDER_CRASH_TARGET", target)
                .env("PKM_TEST_CRASH_AT", point)
                .output()
                .unwrap();
            assert!(!output.status.success());
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                stderr.contains(&format!("aborting at crash point {point}")),
                "{stderr}"
            );
            let vault = Vault::open_with_batch_state(&root, &state).unwrap();
            vault.recover_folder_operations().unwrap();
            vault.recover_folder_operations().unwrap();
            assert!(vault.exact_tree(target).unwrap().is_none());
            assert!(root.join("Old/Sub/Empty").is_dir());
            assert_eq!(fs::read(root.join("Home.md")).unwrap(), INBOUND.as_bytes());
            assert_eq!(
                fs::read(root.join("Old/Sub/Branch.md")).unwrap(),
                INSIDE.as_bytes()
            );
            assert_eq!(
                fs::read(root.join("Old/Sub/blob.bin")).unwrap(),
                [0, 255, 7]
            );
        }
    }

    const PICTURE: [u8; 5] = [0x89, b'P', 0, 255, 7];
    const CARD: &str = r#"{"nodes":[{"id":"a","type":"file","file":"Assets/pic.png","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    const EMBED: &str = "\u{feff}![[pic.png|200]]\r\n![p](Assets/pic.png)\r\n";

    fn pictures(root: &Path) {
        fs::create_dir_all(root.join("Assets")).unwrap();
        fs::create_dir(root.join("Dest")).unwrap();
        fs::write(root.join("Assets/pic.png"), PICTURE).unwrap();
        fs::write(root.join("Home.md"), EMBED).unwrap();
        fs::write(root.join("Map.canvas"), CARD).unwrap();
    }

    fn unchanged(root: &Path) {
        assert_eq!(fs::read(root.join("Assets/pic.png")).unwrap(), PICTURE);
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), EMBED.as_bytes());
        assert_eq!(fs::read(root.join("Map.canvas")).unwrap(), CARD.as_bytes());
    }

    #[test]
    fn a_picture_is_renamed_with_its_links_and_undo_restores_exact_bytes() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        pictures(root.path());
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        for target in ["Assets/sea.png", "Dest/pic.png", "Assets/PIC.png"] {
            let plan = vault
                .plan_folder(movement("Assets/pic.png", target))
                .unwrap();
            assert_eq!((plan.entries.len(), plan.problems.len()), (1, 0));
            let receipt = vault.apply_folder(&plan).unwrap();
            assert_eq!(fs::read(root.path().join(target)).unwrap(), PICTURE);
            assert!(vault.exact_file("Assets/pic.png").unwrap().is_none());
            let home = fs::read_to_string(root.path().join("Home.md")).unwrap();
            // Links are read without regard to case, so that rename leaves them.
            let written = if target == "Assets/PIC.png" {
                "Assets/pic.png"
            } else {
                target
            };
            assert!(home.contains(&format!("![p]({written})")), "{home}");
            assert_eq!(
                fs::read_to_string(root.path().join("Map.canvas")).unwrap(),
                CARD.replace("Assets/pic.png", target)
            );
            vault.undo_folder(&receipt.id).unwrap();
            unchanged(root.path());
        }
    }

    #[test]
    fn a_deleted_picture_is_listed_in_the_trash_and_comes_back() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        pictures(root.path());
        fs::create_dir(root.path().join(".trash")).unwrap();
        fs::write(root.path().join(".trash/pic.png"), b"older").unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        let delete = || {
            let plan = vault
                .plan_folder(FolderAction::Delete {
                    path: "Assets/pic.png".into(),
                })
                .unwrap();
            vault.apply_folder(&plan).unwrap()
        };
        let receipt = delete();
        assert_eq!(receipt.to, ".trash/pic (2).png");
        assert_eq!(
            fs::read(root.path().join(".trash/pic.png")).unwrap(),
            b"older"
        );
        vault.undo_folder(&receipt.id).unwrap();
        unchanged(root.path());

        let receipt = delete();
        assert!(!root.path().join("Assets/pic.png").exists());
        let listed = vault.list_trash().unwrap();
        let entry = listed
            .iter()
            .find(|entry| entry.trash_path == receipt.to)
            .unwrap();
        assert_eq!(entry.original_path, "Assets/pic.png");
        assert_eq!(
            vault.restore_from_trash(&receipt.to).unwrap().path,
            "Assets/pic.png"
        );
        unchanged(root.path());
    }

    #[test]
    fn a_file_move_refuses_notes_new_kinds_taken_names_and_changed_bytes() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        pictures(root.path());
        fs::write(root.path().join("Dest/pic.png"), b"other").unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        assert!(
            vault
                .plan_folder(movement("Home.md", "Dest/Home.md"))
                .is_err()
        );
        assert!(
            vault
                .plan_folder(movement("Assets/pic.png", "Assets/pic.md"))
                .is_err()
        );
        let taken = vault
            .plan_folder(movement("Assets/pic.png", "Dest/pic.png"))
            .unwrap();
        assert_eq!(taken.collisions, ["Dest/pic.png"]);
        assert!(vault.apply_folder(&taken).is_err());
        unchanged(root.path());

        let plan = vault
            .plan_folder(movement("Assets/pic.png", "Assets/sea.png"))
            .unwrap();
        fs::write(root.path().join("Assets/pic.png"), b"edited elsewhere").unwrap();
        assert!(vault.apply_folder(&plan).is_err());
        assert_eq!(
            fs::read(root.path().join("Assets/pic.png")).unwrap(),
            b"edited elsewhere"
        );
        assert_eq!(
            fs::read(root.path().join("Home.md")).unwrap(),
            EMBED.as_bytes()
        );
    }

    #[test]
    #[cfg(debug_assertions)]
    fn an_interrupted_picture_move_rolls_back() {
        for (point, target) in [
            ("folder_link_written", "Dest/pic.png"),
            ("folder_case_staged", "Assets/PIC.png"),
            ("folder_renamed", "Dest/pic.png"),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().join("vault");
            let state = directory.path().join("state");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&state).unwrap();
            pictures(&root);
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "folders::tests::folder_crash_driver",
                    "--nocapture",
                ])
                .env("PKM_FOLDER_CRASH_ROOT", directory.path())
                .env("PKM_FOLDER_CRASH_FROM", "Assets/pic.png")
                .env("PKM_FOLDER_CRASH_TARGET", target)
                .env("PKM_TEST_CRASH_AT", point)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                stderr.contains(&format!("aborting at crash point {point}")),
                "{stderr}"
            );
            let vault = Vault::open_with_batch_state(&root, &state).unwrap();
            vault.recover_folder_operations().unwrap();
            assert!(vault.exact_file(target).unwrap().is_none());
            unchanged(&root);
        }
    }
}
