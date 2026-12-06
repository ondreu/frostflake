use std::{
    ffi::OsStr,
    fs,
    io::{self, Read, Write},
    ops::Range,
    path::{Path, PathBuf},
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, MetadataExt, OpenOptions},
};
use cap_tempfile::TempFile;
use pkm_core::{EditError, Note, Revision};
use rustix::{
    fs::{Mode, OFlags, RenameFlags, mkdirat, openat, renameat_with},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    EditReceipt, PruneCandidate, PruneOptions, PruneReport, RecoveryReport, RecoveryStatus,
    RecoveryVersion, Vault, VaultError, audit::PlannedWrite, linux_metadata,
};

const JOURNAL: &str = "intent.json";
const EXCHANGE: &str = "exchange.md";
const APPLIED: &str = "applied";
const ACKNOWLEDGED: &str = "acknowledged";
/// Version of the evidence a review revision covers.
const REVIEW_RULE: &str = "recovery-review-v2";
/// Prefix of a record directory moved aside while it is being removed.
const QUARANTINE: &str = "prune-";

pub(super) struct RecoveryStore {
    state: Dir,
    vault_id: FileId,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct FileId {
    device: u64,
    inode: u64,
}

impl From<Metadata> for FileId {
    fn from(metadata: Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Intent {
    vault: FileId,
    path: PathBuf,
    base_revision: String,
    proposed: String,
    proposed_revision: String,
    metadata: String,
    original: FileId,
    staged: FileId,
}

struct Prepared {
    id: String,
    directory: Dir,
    intent: Intent,
}

struct Snapshot {
    note: Note,
    identity: FileId,
    metadata: String,
}

impl Snapshot {
    fn read(directory: &Dir, name: &OsStr) -> io::Result<Self> {
        let (note, file) = read_entry(directory, name)?;
        Ok(Self {
            note,
            identity: file.metadata()?.into(),
            metadata: linux_metadata::fingerprint(&file)?,
        })
    }

    fn matches(&self, id: FileId, revision: &str, metadata: &str) -> bool {
        self.identity == id
            && self.note.revision().to_string() == revision
            && self.metadata == metadata
    }
}

impl Vault {
    /// Opens a synthetic Linux vault with durable recovery for existing-note edits.
    ///
    /// The caller supplies an existing, private directory outside the vault on the same
    /// filesystem. Recovery records keep both the proposed text and the displaced entry.
    pub fn open_with_recovery(
        root: impl AsRef<Path>,
        state: impl AsRef<Path>,
    ) -> Result<Self, VaultError> {
        let root = fs::canonicalize(root)?;
        let state = fs::canonicalize(state)?;
        if state.starts_with(&root) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "recovery state must be outside the vault",
            )
            .into());
        }
        let mut vault = Self::open_with_batch_state(&root, &state)?;
        let state = Dir::open_ambient_dir(state, ambient_authority())?;
        let state_metadata = state.dir_metadata()?;
        let vault_id = FileId::from(vault.root.dir_metadata()?);
        if state_metadata.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "recovery state must be private",
            )
            .into());
        }
        if state_metadata.dev() != vault_id.device {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "recovery state must share the vault filesystem",
            )
            .into());
        }
        vault.batch_store.as_mut().unwrap().bounded_lock_wait = true;
        vault.recovery = Some(RecoveryStore { state, vault_id });
        Ok(vault)
    }
}

impl RecoveryStore {
    pub(super) fn try_clone(&self) -> std::io::Result<Self> {
        Ok(Self {
            state: self.state.try_clone()?,
            vault_id: self.vault_id,
        })
    }

    pub(super) fn edit(
        &self,
        vault: &Vault,
        path: &Path,
        expected: Revision,
        range: Range<usize>,
        replacement: &str,
        recovery_id: Option<String>,
    ) -> Result<EditReceipt, VaultError> {
        self.ensure_reviewed(vault, path)?;
        let (directory, name) = vault.note_location(path)?;
        let (base, original) = read_entry(&directory, name)?;
        let proposed = base.apply_edit(expected, range, replacement)?;
        if proposed == base {
            return Ok(EditReceipt {
                note: proposed,
                recovery_id: None,
            });
        }
        let id = recovery_id.unwrap_or_else(Self::new_id);
        let prepared = self.prepare_with_id(id, path, &base, &original, &proposed)?;
        crate::crash_point("recovery_prepared");
        prepared
            .verify_target(&directory, name)
            .and_then(|()| Ok(prepared.exchange(&directory, name)?))
            .and_then(|()| {
                crate::crash_point("recovery_exchanged");
                prepared.finish(vault, &directory)
            })
            .map_err(|_| VaultError::RecoveryRequired {
                id: prepared.id.clone(),
            })?;
        Ok(EditReceipt {
            note: proposed,
            recovery_id: Some(prepared.id),
        })
    }

    pub(super) fn new_id() -> String {
        Uuid::new_v4().simple().to_string()
    }

    #[cfg(test)]
    fn prepare(
        &self,
        path: &Path,
        base: &Note,
        original: &File,
        proposed: &Note,
    ) -> io::Result<Prepared> {
        self.prepare_with_id(Self::new_id(), path, base, original, proposed)
    }

    fn prepare_with_id(
        &self,
        id: String,
        path: &Path,
        base: &Note,
        original: &File,
        proposed: &Note,
    ) -> io::Result<Prepared> {
        let metadata = original.metadata()?;
        if metadata.permissions().readonly() || metadata.nlink() != 1 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "expected a writable note with one hard link",
            ));
        }
        if metadata.dev() != self.vault_id.device {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "note and recovery state must share a filesystem",
            ));
        }
        let fingerprint = linux_metadata::fingerprint(original)?;
        let unpublished = format!(".preparing-{}", Self::new_id());
        mkdirat(&self.state, unpublished.as_str(), Mode::RWXU)?;
        let prepared = self.stage_record(
            &unpublished,
            id,
            path,
            base,
            original,
            proposed,
            metadata,
            fingerprint,
        );
        if prepared.is_err() {
            // Nothing was published, so nothing refers to the staging
            // directory; a full disk must not leave it behind.
            let _ = self.state.remove_dir_all(&unpublished);
        }
        prepared
    }

    #[allow(clippy::too_many_arguments)]
    fn stage_record(
        &self,
        unpublished: &str,
        id: String,
        path: &Path,
        base: &Note,
        original: &File,
        proposed: &Note,
        metadata: Metadata,
        fingerprint: String,
    ) -> io::Result<Prepared> {
        let directory = self.state.open_dir_nofollow(unpublished)?;
        let mut staged =
            directory.open_with(EXCHANGE, OpenOptions::new().write(true).create_new(true))?;
        staged.write_all(proposed.source().as_bytes())?;
        linux_metadata::copy(original, &staged, metadata.permissions())?;
        if linux_metadata::fingerprint(&staged)? != fingerprint {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "note metadata changed during staging",
            ));
        }
        staged.sync_all()?;

        let intent = Intent {
            vault: self.vault_id,
            path: path.to_owned(),
            base_revision: base.revision().to_string(),
            proposed: proposed.source().to_owned(),
            proposed_revision: proposed.revision().to_string(),
            metadata: fingerprint,
            original: metadata.into(),
            staged: staged.metadata()?.into(),
        };
        let mut journal = TempFile::new(&directory)?;
        journal.write_all(&crate::sealed::seal(&intent)?)?;
        journal.as_file().sync_all()?;
        journal.replace(JOURNAL)?;
        sync_directory(&directory)?;
        renameat_with(
            &self.state,
            unpublished,
            &self.state,
            id.as_str(),
            RenameFlags::NOREPLACE,
        )
        .map_err(io::Error::from)?;
        sync_directory(&self.state)?;
        Ok(Prepared {
            id,
            directory,
            intent,
        })
    }

    pub(super) fn reports(&self, vault: &Vault) -> Result<Vec<RecoveryReport>, VaultError> {
        let mut reports = self
            .records()?
            .iter()
            .filter(|record| record.readable(vault))
            .map(|record| record.report(vault))
            .collect::<Result<Vec<_>, _>>()?;
        reports.sort_by(|left, right| left.id.cmp(&right.id));
        Ok(reports)
    }

    pub(super) fn ensure_reviewed(&self, vault: &Vault, path: &Path) -> Result<(), VaultError> {
        for record in self.records()? {
            if record.intent.path != path {
                continue;
            }
            let report = record.report(vault)?;
            if report.status == RecoveryStatus::Applied {
                // An exchange observed as applied after a restart has no
                // marker yet; record the conclusion before the live note
                // moves on, so the record stays applied.
                record.mark_applied()?;
            } else if !report.acknowledged {
                return Err(VaultError::RecoveryRequired { id: report.id });
            }
        }
        Ok(())
    }

    fn records(&self) -> Result<Vec<Prepared>, VaultError> {
        let mut records = Vec::new();
        for entry in self.state.entries()? {
            let name = entry?.file_name();
            if let Some(id) = name.to_str()
                && let Some(record) = self.load(id)?
            {
                records.push(record);
            }
        }
        Ok(records)
    }

    fn load(&self, id: &str) -> Result<Option<Prepared>, VaultError> {
        if !Uuid::try_parse(id).is_ok_and(|uuid| uuid.simple().to_string() == id) {
            return Ok(None);
        }
        let directory = match self.state.open_dir_nofollow(id) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let journal = match directory.open_with(
            JOURNAL,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let mut bytes = Vec::new();
        let mut journal = journal;
        journal.read_to_end(&mut bytes)?;
        let intent: Intent = crate::sealed::unseal(&bytes, "recovery intent")?;
        Ok((intent.vault == self.vault_id).then(|| Prepared {
            id: id.into(),
            directory,
            intent,
        }))
    }

    pub(super) fn report(
        &self,
        vault: &Vault,
        id: &str,
    ) -> Result<Option<RecoveryReport>, VaultError> {
        self.load(id)?
            .filter(|record| record.readable(vault))
            .map(|record| record.report(vault))
            .transpose()
    }

    pub(super) fn acknowledge(
        &self,
        vault: &Vault,
        id: &str,
        revision: &str,
    ) -> Result<RecoveryReport, VaultError> {
        let record = self
            .load(id)?
            .filter(|record| record.readable(vault))
            .ok_or(VaultError::RecoveryNotFound)?;
        vault.check_write(&record.intent.path)?;
        let report = record.report(vault)?;
        if report.review_revision != revision {
            return Err(VaultError::RecoveryChanged);
        }
        if matches!(report.live, RecoveryVersion::Unreadable(_))
            || matches!(report.displaced, Some(RecoveryVersion::Unreadable(_)))
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "recovery contains an unreadable version",
            )
            .into());
        }
        let mut marker = TempFile::new(&record.directory)?;
        marker.write_all(revision.as_bytes())?;
        marker.as_file().sync_all()?;
        marker.replace(ACKNOWLEDGED)?;
        sync_directory(&record.directory)?;
        record.report(vault)
    }

    /// Lists records needing attention for [`Vault::check_state`].
    pub(super) fn check(
        &self,
        vault: &Vault,
        check: &mut crate::check::StateCheck,
    ) -> Result<(), VaultError> {
        let mut names: Vec<String> = Vec::new();
        for entry in self.state.entries()? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                names.extend(entry.file_name().to_str().map(str::to_owned));
            }
        }
        names.sort();
        for name in names {
            if name.starts_with(QUARANTINE) {
                check.quarantined_recovery.push(name);
            } else if name.starts_with(".preparing-") {
                check.unpublished_recovery.push(name);
            } else if Uuid::try_parse(&name).is_ok_and(|uuid| uuid.simple().to_string() == name) {
                let report = match self.load(&name) {
                    Ok(Some(record)) => record.report(vault),
                    Ok(None) => continue,
                    Err(error) => Err(error),
                };
                match report {
                    // An acknowledged `prepared` record was abandoned.
                    Ok(report)
                        if report.status != RecoveryStatus::Applied && !report.acknowledged =>
                    {
                        check.recovery_needing_review.push(name);
                    }
                    Ok(_) => {}
                    Err(_) => check.damaged.push(name),
                }
            }
        }
        Ok(())
    }

    /// See [`Vault::prune_recovery`]. The caller holds the write locks.
    pub(super) fn prune(
        &self,
        vault: &Vault,
        options: &PruneOptions,
        reason: Option<&str>,
        now: std::time::SystemTime,
    ) -> Result<PruneReport, VaultError> {
        self.restore_quarantined()?;
        let now_ms = now
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis() as i128);
        let quiet_ms = options.quiet.as_millis() as i128;
        // Every record of a path counts for "newest", readable or not.
        let mut records: Vec<(i128, Prepared)> = self
            .records()?
            .into_iter()
            .map(|record| Ok((record.created_ms()?, record)))
            .collect::<io::Result<_>>()?;
        records.sort_by(|(left_time, left), (right_time, right)| {
            (&left.intent.path, std::cmp::Reverse(*left_time), &left.id).cmp(&(
                &right.intent.path,
                std::cmp::Reverse(*right_time),
                &right.id,
            ))
        });
        let mut candidates = Vec::new();
        let mut kept_for_path = 0;
        let mut previous_path: Option<PathBuf> = None;
        for (_, record) in records {
            if previous_path.as_ref() != Some(&record.intent.path) {
                previous_path = Some(record.intent.path.clone());
                kept_for_path = 0;
            }
            if kept_for_path < options.keep_per_path {
                kept_for_path += 1;
                continue;
            }
            if !record.readable(vault) {
                continue;
            }
            let report = record.report(vault)?;
            let last_modified = record.last_modified_ms()?;
            // A modification time in the future disqualifies a record.
            let quiet = last_modified <= now_ms && now_ms - last_modified >= quiet_ms;
            if quiet && eligible(&report) {
                candidates.push((record, report, last_modified));
            }
        }
        let mut pruned = Vec::new();
        let mut changed = Vec::new();
        let mut listed = Vec::new();
        for (record, report, last_modified) in candidates {
            let writable = vault.check_write(&record.intent.path).is_ok();
            let chosen = options
                .only
                .as_ref()
                .is_none_or(|only| only.contains(&record.id));
            if !options.dry_run && writable && chosen {
                let base = record
                    .intent
                    .base_revision
                    .parse()
                    .map_err(|_| io::Error::other("invalid recovery base revision"))?;
                let path = record.intent.path.to_string_lossy();
                let removed = vault.audited(
                    PlannedWrite {
                        kind: "recovery_prune",
                        batch: None,
                        path: &path,
                        new_path: None,
                        base: Some(base),
                        planned: report.proposed.revision(),
                        start: 0,
                        end: 0,
                        inserted: 0,
                        reason,
                    },
                    || self.remove(vault, &record, &report.review_revision),
                    |_| Some(record.id.clone()),
                );
                match removed {
                    Ok(()) => pruned.push(record.id.clone()),
                    Err(VaultError::RecoveryChanged) => changed.push(record.id.clone()),
                    Err(error) => return Err(error),
                }
            }
            listed.push(PruneCandidate {
                id: record.id.clone(),
                path: record.intent.path.clone(),
                status: report.status,
                acknowledged: report.acknowledged,
                last_modified_ms: u64::try_from(last_modified).unwrap_or(0),
                writable,
            });
        }
        Ok(PruneReport {
            dry_run: options.dry_run,
            candidates: listed,
            pruned,
            changed,
        })
    }

    /// Moves the record aside, checks it again through its open directory,
    /// and removes it, or moves it back when its evidence changed.
    fn remove(&self, vault: &Vault, record: &Prepared, expected: &str) -> Result<(), VaultError> {
        let quarantine = format!("{QUARANTINE}{}", record.id);
        renameat_with(
            &self.state,
            record.id.as_str(),
            &self.state,
            quarantine.as_str(),
            RenameFlags::NOREPLACE,
        )
        .map_err(io::Error::from)?;
        sync_directory(&self.state)?;
        let report = record.report(vault);
        let unchanged = report
            .as_ref()
            .is_ok_and(|report| report.review_revision == expected && eligible(report));
        if !unchanged {
            renameat_with(
                &self.state,
                quarantine.as_str(),
                &self.state,
                record.id.as_str(),
                RenameFlags::NOREPLACE,
            )
            .map_err(io::Error::from)?;
            sync_directory(&self.state)?;
            report?;
            return Err(VaultError::RecoveryChanged);
        }
        self.state.remove_dir_all(&quarantine)?;
        sync_directory(&self.state)?;
        Ok(())
    }

    /// Moves back records left aside by a removal that stopped midway, so
    /// they are judged again like any other record.
    fn restore_quarantined(&self) -> io::Result<()> {
        let mut restored = false;
        for entry in self.state.entries()? {
            let name = entry?.file_name();
            let Some(id) = name.to_str().and_then(|name| name.strip_prefix(QUARANTINE)) else {
                continue;
            };
            if !Uuid::try_parse(id).is_ok_and(|uuid| uuid.simple().to_string() == id) {
                continue;
            }
            match renameat_with(&self.state, &name, &self.state, id, RenameFlags::NOREPLACE) {
                Ok(()) => restored = true,
                // A record with the same id exists; leave both for review.
                Err(Errno::EXIST) => {}
                Err(error) => return Err(error.into()),
            }
        }
        if restored {
            sync_directory(&self.state)?;
        }
        Ok(())
    }
}

impl Prepared {
    fn readable(&self, vault: &Vault) -> bool {
        self.intent
            .path
            .to_str()
            .is_some_and(|path| vault.access.can_read(path))
    }

    /// The newest modification time among the record's files and the
    /// directory itself, in milliseconds since the Unix epoch.
    fn last_modified_ms(&self) -> io::Result<i128> {
        let mut newest = millis(&self.directory.dir_metadata()?);
        for entry in self.directory.entries()? {
            newest = newest.max(millis(&entry?.metadata()?));
        }
        Ok(newest)
    }

    /// When the intent was written, to order a path's records.
    fn created_ms(&self) -> io::Result<i128> {
        Ok(millis(&self.directory.symlink_metadata(JOURNAL)?))
    }

    fn verify_target(&self, directory: &Dir, name: &OsStr) -> Result<(), VaultError> {
        let (current, file) = read_entry(directory, name)?;
        if current.revision().to_string() != self.intent.base_revision {
            return Err(EditError::StaleRevision {
                actual: current.revision(),
            }
            .into());
        }
        let metadata = file.metadata()?;
        if metadata.nlink() != 1
            || FileId::from(metadata) != self.intent.original
            || linux_metadata::fingerprint(&file)? != self.intent.metadata
        {
            return Err(VaultError::RecoveryRequired {
                id: self.id.clone(),
            });
        }
        Ok(())
    }

    fn exchange(&self, directory: &Dir, name: &OsStr) -> io::Result<()> {
        renameat_with(
            &self.directory,
            EXCHANGE,
            directory,
            name,
            RenameFlags::EXCHANGE,
        )
        .map_err(|error| match error {
            Errno::XDEV | Errno::INVAL | Errno::NOSYS | Errno::NOTSUP => {
                io::Error::new(io::ErrorKind::Unsupported, error)
            }
            other => other.into(),
        })
    }

    fn sync_exchange(&self, live_directory: &Dir) -> io::Result<()> {
        let live = sync_directory(live_directory);
        let recovery = sync_directory(&self.directory);
        live.and(recovery)
    }

    fn finish(&self, vault: &Vault, live_directory: &Dir) -> Result<(), VaultError> {
        self.sync_exchange(live_directory)?;
        if self.report(vault)?.status != RecoveryStatus::Applied {
            return Err(VaultError::RecoveryRequired {
                id: self.id.clone(),
            });
        }
        Ok(self.mark_applied()?)
    }

    fn mark_applied(&self) -> io::Result<()> {
        if self
            .directory
            .symlink_metadata(APPLIED)
            .is_ok_and(|metadata| metadata.is_file())
        {
            return Ok(());
        }
        self.directory
            .open_with(APPLIED, OpenOptions::new().write(true).create_new(true))?
            .sync_all()?;
        sync_directory(&self.directory)
    }

    fn report(&self, vault: &Vault) -> Result<RecoveryReport, VaultError> {
        let proposed = Note::from_source(self.intent.proposed.clone());
        if proposed.revision().to_string() != self.intent.proposed_revision {
            return Err(
                io::Error::new(io::ErrorKind::InvalidData, "invalid recovery proposal").into(),
            );
        }
        let live = match vault.note_location(&self.intent.path) {
            Ok((directory, name)) => Snapshot::read(&directory, name),
            Err(VaultError::Io(error)) => Err(error),
            Err(error) => return Err(error),
        };
        let slot_name = OsStr::new(EXCHANGE);
        let slot_identity = self.directory.symlink_metadata(slot_name).map(FileId::from);
        let staged = slot_identity
            .as_ref()
            .is_ok_and(|id| *id == self.intent.staged);
        let displaced = (!staged).then(|| Snapshot::read(&self.directory, slot_name));
        let completed = self
            .directory
            .symlink_metadata(APPLIED)
            .is_ok_and(|metadata| metadata.is_file());
        let status = if staged {
            RecoveryStatus::Prepared
        } else if (completed
            || live.as_ref().is_ok_and(|snapshot| {
                snapshot.matches(
                    self.intent.staged,
                    &self.intent.proposed_revision,
                    &self.intent.metadata,
                )
            }))
            && displaced
                .as_ref()
                .and_then(|entry| entry.as_ref().ok())
                .is_some_and(|snapshot| {
                    snapshot.matches(
                        self.intent.original,
                        &self.intent.base_revision,
                        &self.intent.metadata,
                    )
                })
        {
            RecoveryStatus::Applied
        } else {
            RecoveryStatus::NeedsReview
        };
        let displaced_fingerprint = displaced
            .as_ref()
            .and_then(|entry| entry.as_ref().ok())
            .map(snapshot_key);
        let displaced_error = displaced
            .as_ref()
            .and_then(|entry| entry.as_ref().err())
            .map(|error| error.kind().to_string());
        // The review covers the record's own evidence, not the live note:
        // after the exchange every earlier descriptor points at the displaced
        // inode, so a late write changes its fingerprint, while a later
        // change of the live path comes from a new open and is caught by the
        // revision check. Later revision-checked edits therefore keep an
        // acknowledgment valid. The rule version keeps acknowledgments stored
        // under an earlier rule from matching.
        let revision = serde_json::to_string(&(
            REVIEW_RULE,
            &self.id,
            status,
            &self.intent.base_revision,
            &self.intent.proposed_revision,
            displaced_fingerprint,
            displaced_error,
        ))
        .map_err(io::Error::other)?;
        let review_revision = Note::from_source(revision).revision().to_string();
        let acknowledged = match self.directory.open_with(
            ACKNOWLEDGED,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(mut marker) => {
                let mut saved = String::new();
                marker.read_to_string(&mut saved)?;
                saved == review_revision
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        Ok(RecoveryReport {
            id: self.id.clone(),
            path: self.intent.path.clone(),
            base_revision: self.intent.base_revision.clone(),
            status,
            proposed,
            live: version(live),
            displaced_path: (!staged && slot_identity.is_ok())
                .then(|| PathBuf::from(&self.id).join(EXCHANGE)),
            displaced: displaced.map(version),
            review_revision,
            acknowledged,
        })
    }
}

fn read_entry(directory: &Dir, name: &OsStr) -> io::Result<(Note, File)> {
    let descriptor = openat(
        directory,
        name,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )?;
    let mut file = File::from_std(descriptor.into());
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "expected a regular note file",
        ));
    }
    let mut source = String::new();
    file.read_to_string(&mut source)?;
    Ok((Note::from_source(source), file))
}

fn millis(metadata: &Metadata) -> i128 {
    i128::from(metadata.mtime()) * 1000 + i128::from(metadata.mtime_nsec()) / 1_000_000
}

/// `applied`, or `needs_review` with a current acknowledgment. `prepared`
/// records are never removed, acknowledged or not.
fn eligible(report: &RecoveryReport) -> bool {
    report.status == RecoveryStatus::Applied
        || (report.status == RecoveryStatus::NeedsReview && report.acknowledged)
}

fn snapshot_key(snapshot: &Snapshot) -> (FileId, String, &str) {
    (
        snapshot.identity,
        snapshot.note.revision().to_string(),
        &snapshot.metadata,
    )
}

fn version(snapshot: io::Result<Snapshot>) -> RecoveryVersion {
    match snapshot {
        Ok(snapshot) => RecoveryVersion::Note(snapshot.note),
        Err(error) if error.kind() == io::ErrorKind::NotFound => RecoveryVersion::Missing,
        Err(error) => RecoveryVersion::Unreadable(error),
    }
}

fn sync_directory(directory: &Dir) -> io::Result<()> {
    directory.open(".")?.sync_all()
}

#[cfg(test)]
mod tests {
    use std::{fs::OpenOptions as StdOptions, os::unix::fs::DirBuilderExt};

    use super::*;

    const NAME: &str = "note.md";
    const BASE: &str = "\u{feff}Original résumé\r\n";
    const PROPOSED: &str = "\u{feff}Proposed résumé\r\n";
    const EXTERNAL: &str = "\u{feff}External résumé\r\n";

    struct Fixture {
        root: tempfile::TempDir,
        vault: PathBuf,
        state: PathBuf,
    }

    impl Fixture {
        fn new() -> io::Result<Self> {
            let root = tempfile::tempdir()?;
            let vault = root.path().join("vault");
            let state = root.path().join("state");
            fs::create_dir(&vault)?;
            fs::DirBuilder::new().mode(0o700).create(&state)?;
            fs::write(vault.join(NAME), BASE)?;
            Ok(Self { root, vault, state })
        }

        fn open(&self) -> Result<Vault, VaultError> {
            Vault::open_with_recovery(&self.vault, &self.state)
        }

        fn prepared(&self, vault: &Vault) -> Result<Prepared, VaultError> {
            let (directory, name) = vault.note_location(Path::new(NAME))?;
            let (base, original) = read_entry(&directory, name)?;
            Ok(vault.recovery.as_ref().unwrap().prepare(
                Path::new(NAME),
                &base,
                &original,
                &Note::from_source(PROPOSED.into()),
            )?)
        }

        fn replace(&self, source: &str) -> io::Result<()> {
            let other = self.vault.join("outside.tmp");
            fs::write(&other, source)?;
            fs::rename(other, self.vault.join(NAME))
        }

        fn report(&self) -> Result<RecoveryReport, VaultError> {
            let mut reports = self.open()?.recovery_reports()?;
            assert_eq!(reports.len(), 1);
            Ok(reports.remove(0))
        }
    }

    fn assert_source(version: &RecoveryVersion, expected: &str) {
        assert!(
            matches!(version, RecoveryVersion::Note(note) if note.source() == expected),
            "{version:?}"
        );
    }

    #[test]
    fn recovery_survives_abrupt_process_exit_on_either_side_of_exchange()
    -> Result<(), Box<dyn std::error::Error>> {
        const CHILD_ROOT: &str = "PKM_RECOVERY_TEST_CHILD_ROOT";
        const CHILD_EXCHANGE: &str = "PKM_RECOVERY_TEST_CHILD_EXCHANGE";
        const EXIT_WITHOUT_CLEANUP: i32 = 73;
        if let Some(root) = std::env::var_os(CHILD_ROOT) {
            let root = PathBuf::from(root);
            let vault = Vault::open_with_recovery(root.join("vault"), root.join("state"))?;
            let path = Path::new(NAME);
            let (directory, name) = vault.note_location(path)?;
            let (base, original) = read_entry(&directory, name)?;
            let prepared = vault.recovery.as_ref().unwrap().prepare(
                path,
                &base,
                &original,
                &Note::from_source(PROPOSED.into()),
            )?;
            if std::env::var_os(CHILD_EXCHANGE).is_some() {
                prepared.verify_target(&directory, name)?;
                prepared.exchange(&directory, name)?;
            }
            std::process::exit(EXIT_WITHOUT_CLEANUP);
        }

        for exchange in [false, true] {
            let fixture = Fixture::new()?;
            let mut external = StdOptions::new()
                .write(true)
                .open(fixture.vault.join(NAME))?;
            let mut child = std::process::Command::new(std::env::current_exe()?);
            child.args(["--exact", "recovery::tests::recovery_survives_abrupt_process_exit_on_either_side_of_exchange"])
                .env(CHILD_ROOT, fixture.root.path()).env_remove(CHILD_EXCHANGE);
            if exchange {
                child.env(CHILD_EXCHANGE, "1");
            }
            let child = child.output()?;
            assert_eq!(child.status.code(), Some(EXIT_WITHOUT_CLEANUP), "{child:?}");
            let report = fixture.report()?;
            if exchange {
                assert_eq!(report.status, RecoveryStatus::Applied);
                assert_source(&report.live, PROPOSED);
                assert_source(report.displaced.as_ref().unwrap(), BASE);

                // The writer stopped before recording completion, but another
                // editor can still save through the original descriptor.
                external.set_len(0)?;
                external.write_all(EXTERNAL.as_bytes())?;
                external.sync_all()?;
                for _ in 0..2 {
                    let reopened = fixture.report()?;
                    assert_eq!(reopened.id, report.id);
                    assert_eq!(reopened.status, RecoveryStatus::NeedsReview);
                    assert_source(&reopened.live, PROPOSED);
                    assert_source(reopened.displaced.as_ref().unwrap(), EXTERNAL);
                    assert_eq!(reopened.proposed.source(), PROPOSED);
                }
            } else {
                assert_eq!(report.status, RecoveryStatus::Prepared);
                assert_source(&report.live, BASE);
            }
            assert_eq!(report.proposed.source(), PROPOSED);
        }
        Ok(())
    }

    #[test]
    fn reopening_before_exchange_reports_prepared_and_leaves_the_live_path_alone()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        let id = prepared.id.clone();
        drop(prepared);
        drop(vault);

        let report = fixture.report()?;
        assert_eq!(report.id, id);
        assert_eq!(report.status, RecoveryStatus::Prepared);
        assert_source(&report.live, BASE);
        assert_eq!(report.proposed.source(), PROPOSED);
        assert!(report.displaced.is_none());
        assert_eq!(fs::read_to_string(fixture.vault.join(NAME))?, BASE);
        Ok(())
    }

    #[test]
    fn reopening_after_exchange_keeps_a_last_instant_external_rename_and_a_second_replacement()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        let (directory, name) = vault.note_location(Path::new(NAME))?;
        prepared.verify_target(&directory, name)?;

        fixture.replace(EXTERNAL)?;
        prepared.exchange(&directory, name)?;
        drop(prepared);
        drop(vault);
        // Reopening never needs a completion marker or an automatic reverse exchange.
        let report = fixture.report()?;
        assert_eq!(report.status, RecoveryStatus::NeedsReview);
        assert_source(&report.live, PROPOSED);
        assert_source(report.displaced.as_ref().unwrap(), EXTERNAL);

        fixture.replace("Second external version\n")?;
        let report = fixture.report()?;
        assert_eq!(report.status, RecoveryStatus::NeedsReview);
        assert_source(&report.live, "Second external version\n");
        assert_source(report.displaced.as_ref().unwrap(), EXTERNAL);
        assert_eq!(report.proposed.source(), PROPOSED);
        assert_eq!(
            fs::read_to_string(fixture.state.join(report.displaced_path.unwrap()))?,
            EXTERNAL
        );
        Ok(())
    }

    #[test]
    fn normal_edit_retains_the_displaced_inode_for_a_later_open_handle_write()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let base = vault.read_note(NAME)?;
        let mut external = StdOptions::new()
            .write(true)
            .open(fixture.vault.join(NAME))?;

        let edited = vault.edit_note(NAME, base.revision(), 0..base.source().len(), PROPOSED)?;
        assert_eq!(edited.source(), PROPOSED);
        assert_eq!(fixture.report()?.status, RecoveryStatus::Applied);

        external.set_len(0)?;
        external.write_all(EXTERNAL.as_bytes())?;
        external.sync_all()?;
        let report = fixture.report()?;
        assert_eq!(report.status, RecoveryStatus::NeedsReview);
        assert_source(&report.live, PROPOSED);
        assert_source(report.displaced.as_ref().unwrap(), EXTERNAL);
        fs::remove_file(fixture.state.join(report.displaced_path.unwrap()))?;
        let report = fixture.report()?;
        assert_eq!(report.status, RecoveryStatus::NeedsReview);
        assert!(matches!(report.displaced, Some(RecoveryVersion::Missing)));
        assert_source(&report.live, PROPOSED);
        Ok(())
    }

    #[test]
    fn a_later_successful_edit_does_not_invalidate_a_completed_record()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let base = vault.read_note(NAME)?;
        let first = vault.edit_note(NAME, base.revision(), 0..base.source().len(), PROPOSED)?;
        vault.edit_note(
            NAME,
            first.revision(),
            0..first.source().len(),
            "Another edit\n",
        )?;

        let reports = fixture.open()?.recovery_reports()?;
        assert_eq!(reports.len(), 2);
        assert!(
            reports
                .iter()
                .all(|report| report.status == RecoveryStatus::Applied)
        );
        Ok(())
    }

    #[test]
    fn finish_returns_the_recovery_id_after_a_competing_write()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        let (directory, name) = vault.note_location(Path::new(NAME))?;
        prepared.verify_target(&directory, name)?;
        fixture.replace(EXTERNAL)?;
        prepared.exchange(&directory, name)?;

        assert!(
            matches!(prepared.finish(&vault, &directory), Err(VaultError::RecoveryRequired { id }) if id == prepared.id)
        );
        let report = fixture.report()?;
        assert_eq!(report.id, prepared.id);
        assert_source(report.displaced.as_ref().unwrap(), EXTERNAL);
        Ok(())
    }

    #[test]
    fn hard_linked_note_is_rejected_without_writing_a_recovery_record()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let base = vault.read_note(NAME)?;
        let alias = fixture.vault.join("alias.md");
        fs::hard_link(fixture.vault.join(NAME), &alias)?;

        let error = vault
            .edit_note(NAME, base.revision(), 0..base.source().len(), PROPOSED)
            .unwrap_err();
        assert_eq!(error.code(), "permission_denied");
        assert_eq!(fs::read_to_string(alias)?, BASE);
        assert_eq!(fs::read_to_string(fixture.vault.join(NAME))?, BASE);
        assert!(vault.recovery_reports()?.is_empty());
        Ok(())
    }

    #[test]
    fn deleting_the_live_note_after_target_check_does_not_recreate_it()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        let (directory, name) = vault.note_location(Path::new(NAME))?;
        prepared.verify_target(&directory, name)?;
        fs::remove_file(fixture.vault.join(NAME))?;

        assert_eq!(
            prepared.exchange(&directory, name).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        let report = fixture.report()?;
        assert_eq!(report.status, RecoveryStatus::Prepared);
        assert!(matches!(report.live, RecoveryVersion::Missing));
        assert_eq!(report.proposed.source(), PROPOSED);
        Ok(())
    }

    #[test]
    fn acknowledgment_is_bound_to_versions_and_releases_a_blocked_note()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let current = vault.read_note(NAME)?;
        let mut external = StdOptions::new()
            .write(true)
            .open(fixture.vault.join(NAME))?;
        let receipt = vault.edit_note_with_receipt(
            NAME,
            current.revision(),
            0..current.source().len(),
            PROPOSED,
        )?;
        let id = receipt.recovery_id.unwrap();
        let before = vault.recovery_report(&id)?;

        external.set_len(0)?;
        external.write_all(EXTERNAL.as_bytes())?;
        external.sync_all()?;
        assert!(matches!(
            vault.acknowledge_recovery(&id, &before.review_revision),
            Err(VaultError::RecoveryChanged)
        ));
        let current = vault.read_note(NAME)?;
        assert!(matches!(
            vault.edit_note(NAME, current.revision(), 0..0, "another "),
            Err(VaultError::RecoveryRequired { id: blocked }) if blocked == id
        ));
        let review = vault.recovery_report(&id)?;
        let acknowledged = vault.acknowledge_recovery(&id, &review.review_revision)?;
        assert!(acknowledged.acknowledged);
        assert_source(acknowledged.displaced.as_ref().unwrap(), EXTERNAL);
        let next = vault.edit_note(NAME, current.revision(), 0..0, "another ")?;

        // Later revision-checked edits move the live note without undoing
        // the review.
        let review = vault.recovery_report(&id)?;
        assert!(review.acknowledged);
        assert_eq!(review.review_revision, acknowledged.review_revision);
        let next = vault.edit_note(NAME, next.revision(), 0..0, "third ")?;
        assert_eq!(fs::read_to_string(fixture.vault.join(NAME))?, next.source());

        // A further late write into the displaced inode needs a new review.
        external.set_len(0)?;
        use std::io::{Seek, SeekFrom};
        external.seek(SeekFrom::Start(0))?;
        external.write_all(b"later")?;
        external.sync_all()?;
        assert!(!vault.recovery_report(&id)?.acknowledged);
        assert!(matches!(
            vault.edit_note(NAME, next.revision(), 0..0, "fourth "),
            Err(VaultError::RecoveryRequired { id: blocked }) if blocked == id
        ));
        assert_eq!(fs::read_to_string(fixture.vault.join(NAME))?, next.source());
        Ok(())
    }

    #[test]
    fn an_exchange_found_after_a_crash_stays_applied_through_later_edits()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        let (directory, name) = vault.note_location(Path::new(NAME))?;
        prepared.verify_target(&directory, name)?;
        // The process stops after the exchange, before the applied marker.
        prepared.exchange(&directory, name)?;
        drop(vault);

        let vault = fixture.open()?;
        assert_eq!(fixture.report()?.status, RecoveryStatus::Applied);
        let live = vault.read_note(NAME)?;
        assert_eq!(live.source(), PROPOSED);
        let edited = vault.edit_note(NAME, live.revision(), 0..0, "next ")?;
        vault.edit_note(NAME, edited.revision(), 0..0, "again ")?;
        let reports = vault.recovery_reports()?;
        assert_eq!(reports.len(), 3);
        assert!(
            reports
                .iter()
                .all(|report| report.status == RecoveryStatus::Applied),
            "{reports:?}"
        );
        Ok(())
    }

    #[test]
    fn acknowledging_a_prepared_record_abandons_its_proposal()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let prepared = fixture.prepared(&vault)?;
        drop(vault);

        let vault = fixture.open()?;
        let report = vault.recovery_report(&prepared.id)?;
        assert_eq!(report.status, RecoveryStatus::Prepared);
        let live = vault.read_note(NAME)?;
        assert!(matches!(
            vault.edit_note(NAME, live.revision(), 0..0, "x"),
            Err(VaultError::RecoveryRequired { .. })
        ));
        vault.acknowledge_recovery(&prepared.id, &report.review_revision)?;
        let edited = vault.edit_note(NAME, live.revision(), 0..0, "x")?;
        assert_eq!(edited.source(), format!("x{BASE}"));
        assert_eq!(
            fs::read_to_string(fixture.vault.join(NAME))?,
            edited.source()
        );
        let report = vault.recovery_report(&prepared.id)?;
        assert_eq!(report.status, RecoveryStatus::Prepared);
        assert!(report.acknowledged);
        Ok(())
    }

    const DAY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

    fn prune(
        vault: &Vault,
        keep_per_path: usize,
        dry_run: bool,
        after: std::time::Duration,
    ) -> Result<PruneReport, VaultError> {
        let options = PruneOptions {
            quiet: 7 * DAY,
            keep_per_path,
            dry_run,
            only: None,
        };
        let now = std::time::SystemTime::now() + after;
        vault
            .recovery
            .as_ref()
            .unwrap()
            .prune(vault, &options, None, now)
    }

    /// Five applied edits of `other.md`, oldest first, and one late write
    /// into the note's displaced inode.
    fn history(
        fixture: &Fixture,
        vault: &Vault,
    ) -> Result<(String, Vec<String>), Box<dyn std::error::Error>> {
        fs::write(fixture.vault.join("other.md"), "# Other\n")?;
        let mut ids = Vec::new();
        for step in 0..5 {
            let note = vault.read_note("other.md")?;
            let receipt = vault.edit_note_with_receipt(
                "other.md",
                note.revision(),
                0..0,
                &format!("{step} "),
            )?;
            ids.push(receipt.recovery_id.unwrap());
            // Distinct creation times order the records.
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let base = vault.read_note(NAME)?;
        let mut external = StdOptions::new()
            .write(true)
            .open(fixture.vault.join(NAME))?;
        let late = vault
            .edit_note_with_receipt(NAME, base.revision(), 0..base.source().len(), PROPOSED)?
            .recovery_id
            .unwrap();
        external.set_len(0)?;
        external.write_all(EXTERNAL.as_bytes())?;
        external.sync_all()?;
        Ok((late, ids))
    }

    fn files(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut files: Vec<_> = fs::read_dir(root)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                let bytes = fs::read(&path).unwrap();
                (path, bytes)
            })
            .collect();
        files.sort();
        files
    }

    #[test]
    fn pruning_keeps_new_quiet_and_unreviewed_records() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let (late, ids) = history(&fixture, &vault)?;
        let notes = files(&fixture.vault);

        // Nothing is quiet yet.
        assert!(
            prune(&vault, 0, true, std::time::Duration::ZERO)?
                .candidates
                .is_empty()
        );
        // After the quiet period the two oldest applied records of other.md
        // are candidates; the newest three and the unreviewed record stay.
        let listed = prune(&vault, 3, true, 8 * DAY)?;
        let candidates: Vec<&str> = listed.candidates.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(candidates, [ids[1].as_str(), ids[0].as_str()]);
        assert!(
            listed
                .candidates
                .iter()
                .all(|c| c.writable && c.status == RecoveryStatus::Applied)
        );
        assert!(listed.pruned.is_empty());
        let unreviewed = prune(&vault, 0, true, 8 * DAY)?;
        assert!(unreviewed.candidates.iter().all(|c| c.id != late));
        assert_eq!(unreviewed.candidates.len(), 5);

        // An acknowledged record becomes a candidate.
        let review = vault.recovery_report(&late)?;
        vault.acknowledge_recovery(&late, &review.review_revision)?;
        assert!(
            prune(&vault, 0, true, 8 * DAY)?
                .candidates
                .iter()
                .any(|c| c.id == late)
        );

        // With `only`, removal is limited to the ids given.
        let store = vault.recovery.as_ref().unwrap();
        let limited = store.prune(
            &vault,
            &PruneOptions {
                quiet: 7 * DAY,
                keep_per_path: 0,
                dry_run: false,
                only: Some(vec![ids[0].clone()]),
            },
            None,
            std::time::SystemTime::now() + 8 * DAY,
        )?;
        assert_eq!(limited.pruned, [ids[0].clone()]);
        assert!(fixture.state.join(&ids[1]).exists());

        // Removal takes only the listed records; notes are untouched.
        let removed = prune(&vault, 3, false, 8 * DAY)?;
        assert_eq!(removed.pruned, [ids[1].clone()]);
        assert!(removed.changed.is_empty());
        for id in &ids[..2] {
            assert!(!fixture.state.join(id).exists());
        }
        for id in ids[2..].iter().chain([&late]) {
            assert!(fixture.state.join(id).join(JOURNAL).exists());
        }
        assert_eq!(files(&fixture.vault), notes);
        assert_eq!(vault.recovery_reports()?.len(), 4);
        Ok(())
    }

    #[test]
    fn pruning_refuses_future_times_and_restores_changed_or_interrupted_records()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        let vault = fixture.open()?;
        let (_, ids) = history(&fixture, &vault)?;
        let store = vault.recovery.as_ref().unwrap();

        // A file dated in the future disqualifies its record.
        let future = std::time::SystemTime::now() + 30 * DAY;
        fs::File::options()
            .write(true)
            .open(fixture.state.join(&ids[0]).join(APPLIED))?
            .set_modified(future)?;
        let listed = prune(&vault, 3, true, 8 * DAY)?;
        assert_eq!(listed.candidates.len(), 1);
        assert_eq!(listed.candidates[0].id, ids[1]);

        // A record whose evidence no longer matches is moved back.
        let record = store.load(&ids[1])?.unwrap();
        assert!(matches!(
            store.remove(&vault, &record, "outdated"),
            Err(VaultError::RecoveryChanged)
        ));
        assert!(fixture.state.join(&ids[1]).join(JOURNAL).exists());
        assert!(
            !fixture
                .state
                .join(format!("{QUARANTINE}{}", ids[1]))
                .exists()
        );

        // A record left aside by an interrupted removal is restored and
        // judged again.
        fs::rename(
            fixture.state.join(&ids[1]),
            fixture.state.join(format!("{QUARANTINE}{}", ids[1])),
        )?;
        assert_eq!(vault.recovery_reports()?.len(), 5);
        let listed = prune(&vault, 3, true, 8 * DAY)?;
        assert_eq!(listed.candidates.len(), 1);
        assert!(fixture.state.join(&ids[1]).join(JOURNAL).exists());
        assert_eq!(vault.recovery_reports()?.len(), 6);
        Ok(())
    }

    #[test]
    fn recovery_records_and_pruning_follow_scopes_and_are_audited()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new()?;
        for folder in ["Team", "Private"] {
            fs::create_dir(fixture.vault.join(folder))?;
            fs::write(fixture.vault.join(folder).join("n.md"), "# Note\n")?;
        }
        let vault = fixture.open()?;
        let mut ids = std::collections::BTreeMap::new();
        for folder in ["Team", "Private"] {
            let path = format!("{folder}/n.md");
            let note = vault.read_note(&path)?;
            let id = vault
                .edit_note_with_receipt(&path, note.revision(), 0..0, "x")?
                .recovery_id
                .unwrap();
            ids.insert(folder, id);
        }

        let mut scoped = vault.view()?;
        scoped.set_scopes(
            Some(crate::FolderScope::new(&["Team", "Private"])?),
            Some(crate::FolderScope::new(&["Team"])?),
        )?;
        let log = fixture.root.path().join("audit.jsonl");
        scoped.set_audit(
            std::sync::Arc::new(crate::FileAuditLog::open(&log, &fixture.vault)?),
            "pruner",
            "vault",
        );
        let mut team_only = vault.view()?;
        team_only.set_scopes(Some(crate::FolderScope::new(&["Team"])?), None)?;

        // Records outside the read scope are invisible.
        let visible: Vec<String> = team_only
            .recovery_reports()?
            .into_iter()
            .map(|report| report.id)
            .collect();
        assert_eq!(visible, [ids["Team"].clone()]);
        assert!(matches!(
            team_only.recovery_report(&ids["Private"]),
            Err(VaultError::RecoveryNotFound)
        ));
        let review = vault.recovery_report(&ids["Private"])?;
        assert!(matches!(
            team_only.acknowledge_recovery(&ids["Private"], &review.review_revision),
            Err(VaultError::RecoveryNotFound)
        ));
        assert!(matches!(
            scoped.acknowledge_recovery(&ids["Private"], &review.review_revision),
            Err(VaultError::OutOfScope)
        ));
        let options = PruneOptions {
            quiet: 7 * DAY,
            keep_per_path: 0,
            dry_run: false,
            only: None,
        };
        let later = std::time::SystemTime::now() + 8 * DAY;
        let store = vault.recovery.as_ref().unwrap();
        let listed = store.prune(
            &team_only,
            &PruneOptions {
                dry_run: true,
                ..options.clone()
            },
            None,
            later,
        )?;
        assert_eq!(listed.candidates.len(), 1);
        assert_eq!(listed.candidates[0].id, ids["Team"]);

        // Removal needs the write scope; a readable record outside it stays.
        let removed = store.prune(&scoped, &options, Some("weekly cleanup"), later)?;
        assert_eq!(removed.candidates.len(), 2);
        assert_eq!(removed.pruned, [ids["Team"].clone()]);
        let private = removed
            .candidates
            .iter()
            .find(|c| c.id == ids["Private"])
            .unwrap();
        assert!(!private.writable);
        assert!(fixture.state.join(&ids["Private"]).exists());
        assert!(!fixture.state.join(&ids["Team"]).exists());

        let records = crate::read_audit_log(&log)?;
        assert_eq!(records.len(), 2);
        for record in &records {
            assert_eq!(record.kind, "recovery_prune");
            assert_eq!(record.client, "pruner");
            assert_eq!(record.path, "Team/n.md");
            assert_eq!(record.reason.as_deref(), Some("weekly cleanup"));
        }
        assert_eq!(records[1].outcome.as_deref(), Some("applied"));
        assert_eq!(
            records[1].recovery_id.as_deref(),
            Some(ids["Team"].as_str())
        );
        assert!(!fs::read_to_string(&log)?.contains("# Note"));
        Ok(())
    }
}
