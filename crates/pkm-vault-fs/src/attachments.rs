//! Reads of attachments: vault files that are not notes (images, PDFs, media,
//! office files, and other text or binary files), and the writes of whole
//! files: an import, which never overwrites, and the replacement of a file
//! still at the revision the caller read. Every path is validated the same way.

use std::{
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use pkm_core::{
    companion::{companion_owner, companion_path},
    file_kind::{FileKind, SNIFF_LEN, classify},
};

use sha2::Digest;

use crate::{Vault, VaultError};

/// The receipt of an attachment import: where the file landed and the
/// text the note inserts for it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct AttachmentReceipt {
    pub path: String,
    pub embed: String,
}

/// What an [`Vault::attachment_info`] read reports: the file's exact size
/// and revision (the hash of its bytes, as everywhere) and its kind. The
/// bytes themselves are [`Vault::read_attachment`]'s.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct AttachmentInfo {
    pub path: String,
    pub size: u64,
    pub file_kind: FileKind,
    pub revision: String,
}

/// Size and modification time of one vault file, for the side panel's Info.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct FileInfo {
    /// Bytes on disk.
    pub size: u64,
    /// Last modification, in milliseconds since the Unix epoch; `None` when
    /// the file system keeps no such time.
    pub modified: Option<i64>,
}

/// The outcome of an [`Vault::import_folder`]: every source path that
/// landed and its final vault path, and every source path that did not
/// with its reason (`hidden`, `invalid_path`, `too_large`).
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct FolderImportReport {
    pub copied: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

fn attachment_error(code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::Attachment {
        code,
        message: message.into(),
    }
}

/// What an import brings: bytes already in memory, or a source of `size`
/// bytes that is read once, piece by piece.
pub(crate) enum Incoming<'a> {
    Bytes(&'a [u8]),
    Stream { source: &'a mut dyn Read, size: u64 },
}

impl Incoming<'_> {
    pub(crate) fn size(&self) -> u64 {
        match self {
            Self::Bytes(bytes) => bytes.len() as u64,
            Self::Stream { size, .. } => *size,
        }
    }
}

/// The revision of everything `source` gives, and how much that was; each
/// piece goes to `target` too.
pub(crate) fn copy_hashed(
    source: &mut dyn Read,
    target: &mut dyn Write,
) -> std::io::Result<(pkm_core::Revision, u64)> {
    let mut hash = sha2::Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut copied = 0;
    loop {
        let read = match source.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        hash.update(&buffer[..read]);
        target.write_all(&buffer[..read])?;
        copied += read as u64;
    }
    let revision = format!("{:x}", hash.finalize())
        .parse()
        .map_err(std::io::Error::other)?;
    Ok((revision, copied))
}

/// Copies `source` into a hidden staged file in `directory` and syncs it.
/// One that gives more or less than `size` bytes was cut off or changed
/// while it was read, and leaves nothing.
pub(crate) fn stage_stream<'dir>(
    directory: &'dir Dir,
    source: &mut dyn Read,
    size: u64,
) -> Result<(crate::staging::StagedFile<'dir>, pkm_core::Revision), VaultError> {
    let mut staged = crate::staging::StagedFile::new(directory)?;
    let (revision, copied) = copy_hashed(&mut source.take(size.saturating_add(1)), &mut staged)?;
    if copied != size {
        return Err(attachment_error(
            "copy_incomplete",
            "The file changed or stopped being readable while it was copied, so it was not added.",
        ));
    }
    crate::durable::sync_file(staged.as_file(), "created_file")?;
    Ok((staged, revision))
}

/// Refuses when the folder a long file was copied into is no longer the one
/// at its path: renamed meanwhile, it would take the file along.
pub(crate) fn same_folder(copied_into: &Dir, now: &Dir) -> Result<(), VaultError> {
    let (one, other) = (copied_into.dir_metadata()?, now.dir_metadata()?);
    if (one.dev(), one.ino()) == (other.dev(), other.ino()) {
        return Ok(());
    }
    Err(attachment_error(
        "copy_incomplete",
        "The folder was moved while the file was copied into it, so the file was not added.",
    ))
}

/// The segments of a vault-relative path that names a file: relative, made of
/// normal components only, with no empty, `.`, `..`, or hidden segment, and
/// no backslash or NUL. The path must also be portable (see
/// `pkm_core::portable`), so a name Windows cannot hold or a drive, UNC, or
/// alternate-stream name is refused on every platform.
fn segments(path: &str) -> Result<Vec<&str>, VaultError> {
    if path.is_empty() || path.contains(['\\', '\0']) {
        return Err(VaultError::InvalidNotePath);
    }
    if pkm_core::portable::check_relative_path(path).is_err() {
        return Err(VaultError::InvalidNotePath);
    }
    let segments: Vec<&str> = path.split('/').collect();
    for segment in &segments {
        if segment.is_empty() || *segment == "." || *segment == ".." || segment.starts_with('.') {
            return Err(VaultError::InvalidNotePath);
        }
    }
    if !Path::new(path)
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err(VaultError::InvalidNotePath);
    }
    Ok(segments)
}

/// Opens a folder of the vault without following a symbolic link. A link, or
/// anything else that is not a folder, is `InvalidNotePath`.
fn open_folder(directory: &Dir, name: &str) -> Result<Dir, VaultError> {
    if !directory.symlink_metadata(name)?.is_dir() {
        return Err(VaultError::InvalidNotePath);
    }
    Ok(directory.open_dir_nofollow(name)?)
}

impl Vault {
    /// Opens the attachment at `path` for reading: the path is validated, the
    /// folder scope is checked before any file is touched, and the file must
    /// be a regular file reached without following a symbolic link.
    fn open_attachment(&self, path: &str) -> Result<File, VaultError> {
        let segments = segments(path)?;
        self.check_read(Path::new(path))?;
        let Some((name, folders)) = segments.split_last() else {
            return Err(VaultError::InvalidNotePath);
        };
        let mut directory = self.root.try_clone()?;
        for folder in folders {
            directory = open_folder(&directory, folder)?;
        }
        if !directory.symlink_metadata(name)?.is_file() {
            return Err(VaultError::NotRegularFile);
        }
        let file = directory.open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        )?;
        if !file.metadata()?.is_file() {
            return Err(VaultError::NotRegularFile);
        }
        Ok(file)
    }

    /// A seekable read-only stream and the size of that same open file.
    pub fn stream_attachment(
        &self,
        path: &str,
    ) -> Result<(impl Read + std::io::Seek + use<>, u64), VaultError> {
        let file = self.open_attachment(path)?;
        let size = file.metadata()?.len();
        Ok((file, size))
    }

    /// The kind of an attachment, from its name and its first bytes (at most
    /// [`SNIFF_LEN`] are read).
    pub fn file_kind(&self, path: &str) -> Result<FileKind, VaultError> {
        let file = self.open_attachment(path)?;
        let mut head = Vec::with_capacity(SNIFF_LEN);
        file.take(SNIFF_LEN as u64).read_to_end(&mut head)?;
        Ok(classify(path, &head))
    }

    /// The exact bytes of an attachment. A file larger than `max_bytes` is
    /// `TooLarge` and nothing is returned.
    pub fn read_attachment(&self, path: &str, max_bytes: u64) -> Result<Vec<u8>, VaultError> {
        let mut file = self.open_attachment(path)?;
        let size = file.metadata()?.len();
        if size > max_bytes {
            return Err(VaultError::TooLarge {
                size,
                limit: max_bytes,
            });
        }
        let mut bytes = Vec::with_capacity(usize::try_from(size).unwrap_or(0));
        // Read one byte past the limit: a file that grew since the metadata
        // call is still refused.
        std::io::Read::by_ref(&mut file)
            .take(max_bytes.saturating_add(1))
            .read_to_end(&mut bytes)?;
        let read = bytes.len() as u64;
        if read > max_bytes {
            return Err(VaultError::TooLarge {
                size: read,
                limit: max_bytes,
            });
        }
        Ok(bytes)
    }

    /// The text of an attachment, with a byte order mark kept. Bytes that are
    /// not UTF-8 are `NotText`; a file over `max_bytes` is `TooLarge`.
    pub fn read_text(&self, path: &str, max_bytes: u64) -> Result<String, VaultError> {
        let bytes = self.read_attachment(path, max_bytes)?;
        String::from_utf8(bytes).map_err(|_| VaultError::NotText)
    }

    /// Every visible regular file this client may read, as vault-relative
    /// paths sorted by path: the candidates for an attachment link. Hidden
    /// entries are skipped; nothing is opened.
    pub fn list_files(&self) -> Result<Vec<String>, VaultError> {
        let mut paths = Vec::new();
        crate::search::visit_files(&self.root, "", &self.access, false, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        })?;
        paths.sort();
        Ok(paths)
    }

    /// Imports one external file's bytes into the vault (T5b): the folder
    /// and unique name are planned in the core
    /// ([`pkm_core::attachments::plan_attachment`] — an external Obsidian
    /// vault's `attachmentFolderPath`, else our default folder), and the
    /// bytes are written for a path that does not exist yet and never
    /// follow a symbolic link. A taken name gains ` 1`, ` 2`, …; nothing is
    /// ever overwritten. `folder` (an explorer drop target) wins over the
    /// setting; `note_path` is the note the file is pasted into.
    pub fn import_attachment(
        &self,
        bytes: &[u8],
        name: &str,
        folder: Option<&str>,
        note_path: Option<&str>,
    ) -> Result<AttachmentReceipt, VaultError> {
        self.plan_and_write_attachment(
            Incoming::Bytes(bytes),
            name,
            folder,
            note_path,
            64 * 1024 * 1024,
            None,
        )
    }

    /// Like [`Vault::import_attachment`] with the caller's size limit
    /// (the desktop caps imported bytes here, in words).
    pub fn import_attachment_limited(
        &self,
        bytes: &[u8],
        name: &str,
        folder: Option<&str>,
        note_path: Option<&str>,
        limit: u64,
    ) -> Result<AttachmentReceipt, VaultError> {
        self.plan_and_write_attachment(Incoming::Bytes(bytes), name, folder, note_path, limit, None)
    }

    /// Like [`Vault::import_attachment_limited`] with the device's
    /// attachment-folder setting (Settings → Files, in the Obsidian
    /// spellings): it names the folder only in our own vaults, exactly as
    /// the web host plans it, so an external vault's own
    /// `attachmentFolderPath` still wins on every host.
    pub fn import_attachment_with_setting(
        &self,
        bytes: &[u8],
        name: &str,
        folder: Option<&str>,
        note_path: Option<&str>,
        limit: u64,
        device_setting: Option<&str>,
    ) -> Result<AttachmentReceipt, VaultError> {
        self.plan_and_write_attachment(
            Incoming::Bytes(bytes),
            name,
            folder,
            note_path,
            limit,
            device_setting,
        )
    }

    /// Like [`Vault::import_attachment_with_setting`] for a file of any
    /// length: `source` is copied piece by piece, never held in memory, and
    /// notes can be saved meanwhile. It must give exactly `size` bytes;
    /// otherwise nothing is left in the vault.
    pub fn import_attachment_from(
        &self,
        source: &mut dyn Read,
        size: u64,
        name: &str,
        folder: Option<&str>,
        note_path: Option<&str>,
        device_setting: Option<&str>,
    ) -> Result<AttachmentReceipt, VaultError> {
        let incoming = Incoming::Stream { source, size };
        self.plan_and_write_attachment(incoming, name, folder, note_path, u64::MAX, device_setting)
    }

    fn plan_and_write_attachment(
        &self,
        incoming: Incoming<'_>,
        name: &str,
        folder: Option<&str>,
        note_path: Option<&str>,
        limit: u64,
        device_setting: Option<&str>,
    ) -> Result<AttachmentReceipt, VaultError> {
        pkm_core::attachments::check_attachment_name(name)
            .map_err(|error| attachment_error(error.code(), error.to_string()))?;
        let size = incoming.size();
        if size > limit {
            let error = pkm_core::attachments::AttachmentError::TooLarge { size, limit };
            return Err(attachment_error(error.code(), error.to_string()));
        }
        let notebook = self.notebook_kind()?;
        if notebook == pkm_objects::notebook::NotebookKind::Objects {
            // Only a template of a file is put where it is asked for.
            let path = match folder {
                Some("Templates") => notebook.file_path(&format!("Templates/{name}"), None),
                _ => notebook.file_path(name, None),
            };
            let folder = path.rsplit_once('/').ok_or(VaultError::InvalidNotePath)?.0;
            self.check_write(Path::new(folder))?;
            let taken = self.attachment_taken_names(folder)?;
            let plan = pkm_core::attachments::plan_attachment(
                name,
                size,
                limit,
                None,
                Some(folder),
                None,
                &taken,
            )
            .map_err(|error| attachment_error(error.code(), error.to_string()))?;
            if folder == "Attachments" {
                self.create_file_object_from(&plan.path, incoming)?;
            } else {
                self.write_incoming(&plan.path, incoming)?;
            }
            return Ok(AttachmentReceipt {
                path: plan.path,
                embed: plan.embed,
            });
        }
        // The Obsidian setting, when the vault has one: read without
        // following links, exactly like the vault's own configuration.
        let app_json = self
            .read_vault_file(".obsidian/app.json", 1024 * 1024)
            .ok()
            .flatten()
            .and_then(|bytes| String::from_utf8(bytes).ok());
        let obsidian = match app_json.as_deref() {
            Some(text) => pkm_core::attachments::obsidian_attachment_folder(text)
                .map_err(|error| attachment_error(error.code(), error.to_string()))?,
            None => None,
        };
        let target_folder = if let Some(explicit) = folder {
            pkm_core::attachments::attachment_folder(Some(explicit), None, note_path)
        } else if let Some(obsidian_folder) = obsidian.as_deref() {
            pkm_core::attachments::attachment_folder(None, Some(obsidian_folder), note_path)
        } else if let Some(setting) = device_setting {
            // Our own vaults: the device setting names the folder, planned
            // by the same core rule the web host uses.
            let parsed = pkm_core::attachments::folder_setting(Some(setting))
                .map_err(|error| attachment_error(error.code(), error.to_string()))?;
            pkm_core::attachments::resolve_folder_setting(&parsed, note_path)
        } else {
            pkm_core::attachments::attachment_folder(None, None, note_path)
        }
        .map_err(|error| attachment_error(error.code(), error.to_string()))?;
        self.check_write(Path::new(&target_folder))?;
        // Names already in use in the target folder, so the planned name
        // is free: a file, a folder, or a link at the candidate path all
        // count as taken.
        let taken = self.attachment_taken_names(&target_folder)?;
        let plan = pkm_core::attachments::plan_attachment(
            name,
            size,
            limit,
            None,
            Some(&target_folder),
            None,
            &taken,
        )
        .map_err(|error| attachment_error(error.code(), error.to_string()))?;
        self.write_incoming(&plan.path, incoming)?;
        Ok(AttachmentReceipt {
            path: plan.path,
            embed: plan.embed,
        })
    }

    /// The entry names in `folder` (vault-relative, `""` for the root),
    /// created durably when missing: the candidates an import must not
    /// reuse. A folder spelled differently on disk up to case is not
    /// borrowed: the planned path keeps the caller's spelling.
    fn attachment_taken_names(&self, folder: &str) -> Result<Vec<String>, VaultError> {
        let mut directory = self.root.try_clone()?;
        if !folder.is_empty() {
            for part in folder.split('/') {
                match directory.open_dir_nofollow(part) {
                    Ok(next) => directory = next,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        directory.create_dir(part)?;
                        crate::durable::sync_directory_after(&directory, "created_folder")?;
                        directory = directory.open_dir_nofollow(part)?;
                    }
                    Err(error) => return Err(error.into()),
                }
            }
        }
        let mut names = Vec::new();
        for entry in directory.entries()? {
            names.push(entry?.file_name().to_string_lossy().into_owned());
        }
        Ok(names)
    }

    /// Writes `bytes` at the planned `path`, which does not exist and is
    /// reached without following any symbolic link: staged under a hidden
    /// name next to the target and committed without replacing, so a race
    /// that creates the path meanwhile refuses instead of overwriting.
    fn write_attachment_file(&self, path: &str, bytes: &[u8]) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        let guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| std::io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(crate::batch::BatchStore::lock)
            .transpose()?;
        self.keep_links_locked(path)?;
        let result = self.audited(
            crate::audit::PlannedWrite {
                kind: "create",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: pkm_core::Revision::of(bytes),
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: Some("imported attachment"),
            },
            || {
                let (directory, name) = self.sync_location(path)?;
                self.clear_leftover(path)?;
                let mut staged = crate::staging::StagedFile::new(&directory)?;
                staged.write_all(bytes)?;
                crate::durable::sync_file(staged.as_file(), "created_file")?;
                staged.commit_new(name).map_err(|error| {
                    use std::io::ErrorKind;
                    if error.kind() == ErrorKind::AlreadyExists {
                        attachment_error("exists", "the file already exists")
                    } else {
                        VaultError::from(error)
                    }
                })?;
                crate::durable::sync_directory_after(&directory, "created_directory")?;
                Ok(())
            },
            |_| None,
        );
        drop(guard);
        result
    }

    fn write_incoming(&self, path: &str, incoming: Incoming<'_>) -> Result<(), VaultError> {
        match incoming {
            Incoming::Bytes(bytes) => self.write_attachment_file(path, bytes),
            Incoming::Stream { source, size } => self.write_attachment_stream(path, source, size),
        }
    }

    /// [`Vault::write_attachment_file`] for a source read piece by piece. It
    /// is staged before the save lock is taken: a long copy keeps no note
    /// from being saved. What refuses the path refuses it before the copy,
    /// and is asked again after it.
    fn write_attachment_stream(
        &self,
        path: &str,
        source: &mut dyn Read,
        size: u64,
    ) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        let locked = || {
            crate::SAVE_LOCK
                .lock()
                .map_err(|_| std::io::Error::other("vault save lock is poisoned"))
        };
        {
            let _guard = locked()?;
            self.keep_links_locked(path)?;
        }
        let (directory, name) = self.sync_location(path)?;
        let (staged, planned) = stage_stream(&directory, source, size)?;
        let _guard = locked()?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(crate::batch::BatchStore::lock)
            .transpose()?;
        self.keep_links_locked(path)?;
        self.audited(
            crate::audit::PlannedWrite {
                kind: "create",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned,
                start: 0,
                end: 0,
                inserted: usize::try_from(size).unwrap_or(usize::MAX),
                reason: Some("imported attachment"),
            },
            || {
                same_folder(&directory, &self.sync_location(path)?.0)?;
                self.clear_leftover(path)?;
                staged.commit_new(name).map_err(|error| {
                    if error.kind() == std::io::ErrorKind::AlreadyExists {
                        attachment_error("exists", "the file already exists")
                    } else {
                        VaultError::from(error)
                    }
                })?;
                crate::durable::sync_directory_after(&directory, "created_directory")?;
                Ok(())
            },
            |()| None,
        )
    }

    /// Replaces an attachment's bytes (an annotated PDF, a picture edited
    /// again) if the file is still at `expected`: staged beside it, synced,
    /// checked once more, and renamed over it. A file changed or removed
    /// since it was read is refused and stays as it is. Notes and the other
    /// text formats have their own writers, so they are refused here. The
    /// replaced bytes go to the local versions first, and when they cannot be
    /// stored there nothing is written (`original_not_kept`). Only `own_copy`,
    /// a marked copy whose original is another file, needs no such place.
    /// Returns the new revision.
    pub fn replace_attachment(
        &self,
        path: &str,
        bytes: &[u8],
        expected: pkm_core::Revision,
        limit: u64,
        own_copy: bool,
    ) -> Result<pkm_core::Revision, VaultError> {
        let planned = pkm_core::Revision::of(bytes);
        if bytes.len() as u64 > limit {
            return Err(VaultError::TooLarge {
                size: bytes.len() as u64,
                limit,
            });
        }
        // The path, the read scope, and that no link leads there.
        drop(self.open_attachment(path)?);
        self.check_write(Path::new(path))?;
        // A picture by a picture, a PDF by a PDF: anything else is refused.
        let same_family = |now: &[u8]| {
            let kind = |of: &[u8]| classify(path, &of[..of.len().min(SNIFF_LEN)]);
            matches!(
                (kind(now), kind(bytes)),
                (FileKind::Image { .. }, FileKind::Image { .. }) | (FileKind::Pdf, FileKind::Pdf)
            )
        };
        let refused = || {
            attachment_error(
                "not_replaceable",
                "only a picture is replaced by a picture, and a PDF by a PDF",
            )
        };
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| std::io::Error::other("vault save lock is poisoned"))?;
        let _journal = self
            .batch_store
            .as_ref()
            .map(crate::batch::BatchStore::lock)
            .transpose()?;
        let (directory, name) = self.sync_location(path)?;
        let unchanged = || -> Result<(Vec<u8>, File), VaultError> {
            let (current, file) = crate::sync_replica::load_bytes(&directory, name)?;
            // Of the very bytes whose revision is checked.
            if !same_family(&current) {
                return Err(refused());
            }
            let actual = pkm_core::Revision::of(&current);
            if actual != expected {
                return Err(pkm_core::EditError::StaleRevision { actual }.into());
            }
            Ok((current, file))
        };
        // Checked before anything is planned, so a stale write leaves no
        // audit record.
        let (current, original) = unchanged()?;
        let permissions = original.metadata()?.permissions();
        // Windows cannot rename over a file this process holds open.
        drop(original);
        if permissions.readonly() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "the file is read-only",
            )
            .into());
        }
        if planned == expected {
            return Ok(planned);
        }
        if own_copy {
            self.snapshot_before_write(path, &current, "edit", false);
        } else {
            self.keep_replaced(path, &current, planned)?;
        }
        drop(current);
        self.audited(
            crate::audit::PlannedWrite {
                kind: "edit",
                batch: None,
                path,
                new_path: None,
                base: Some(expected),
                planned,
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: Some("annotated file"),
            },
            || {
                let mut staged = crate::staging::StagedFile::new(&directory)?;
                staged.write_all(bytes)?;
                staged.as_file().set_permissions(permissions.clone())?;
                crate::durable::sync_file(staged.as_file(), "staged_file")?;
                crate::crash_point("staged");
                // A program outside the app may have saved while this was staged.
                drop(unchanged()?);
                staged.replace(name)?;
                crate::durable::sync_directory_after(&directory, "note_directory")?;
                Ok(planned)
            },
            |_| None,
        )
    }

    /// The absolute path of an attachment, for the operating system to open
    /// with its default application. The file must lie inside the vault and
    /// inside this client's read scope, and its canonical path must stay inside
    /// the canonical vault root, so a link out of the vault never resolves.
    pub fn external_path(&self, path: &str) -> Result<PathBuf, VaultError> {
        // Validates the path, the scope, and that the file is a regular file
        // reached without links.
        drop(self.open_attachment(path)?);
        let file = std::fs::canonicalize(self.root_path.join(path))?;
        let root = std::fs::canonicalize(&self.root_path)?;
        if !file.starts_with(&root) {
            return Err(VaultError::InvalidNotePath);
        }
        Ok(file)
    }

    /// The absolute path of a folder, for the operating system to show. Same
    /// path, scope and link rules as [`Vault::external_path`].
    pub fn external_folder(&self, path: &str) -> Result<PathBuf, VaultError> {
        self.check_read(Path::new(path))?;
        let mut directory = self.root.try_clone()?;
        for folder in segments(path)? {
            directory = open_folder(&directory, folder)?;
        }
        let folder = std::fs::canonicalize(self.root_path.join(path))?;
        if !folder.starts_with(std::fs::canonicalize(&self.root_path)?) {
            return Err(VaultError::InvalidNotePath);
        }
        Ok(folder)
    }

    /// Size and modification time of one file (any kind, notes included),
    /// read from its metadata without reading its bytes. Same path, scope
    /// and link rules as [`Vault::read_attachment`].
    pub fn file_info(&self, path: &str) -> Result<FileInfo, VaultError> {
        let metadata = self.open_attachment(path)?.metadata()?;
        let modified = metadata
            .modified()
            .ok()
            .map(cap_std::time::SystemTime::into_std)
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|since| i64::try_from(since.as_millis()).ok());
        Ok(FileInfo {
            size: metadata.len(),
            modified,
        })
    }

    /// Size, kind and revision of one attachment, without returning its
    /// bytes: the revision is the hash of the exact bytes, so a caller can
    /// tell whether the file changed since it last looked. Same path,
    /// scope and link rules as [`Vault::read_attachment`].
    pub fn attachment_info(&self, path: &str) -> Result<AttachmentInfo, VaultError> {
        let mut file = self.open_attachment(path)?;
        let mut head = Vec::with_capacity(SNIFF_LEN);
        (&file).take(SNIFF_LEN as u64).read_to_end(&mut head)?;
        let kind = classify(path, &head);
        // The revision covers every byte, hashed as it streams so a large
        // file is never held whole just to be described; the size counts
        // the same bytes, so a file that grew meanwhile is described as
        // read here.
        let mut digest: sha2::Sha256 = Digest::new();
        digest.update(&head);
        let mut total = head.len() as u64;
        let mut rest = [0u8; 8192];
        loop {
            let read = file.read(&mut rest)?;
            if read == 0 {
                break;
            }
            digest.update(&rest[..read]);
            total += read as u64;
        }
        Ok(AttachmentInfo {
            path: path.to_owned(),
            size: total,
            file_kind: kind,
            revision: format!("{:x}", digest.finalize()),
        })
    }

    /// Imports a whole folder's files into the vault, keeping the shape:
    /// each source-relative path lands at the same vault-relative path,
    /// never overwriting — a taken path (in the vault, or planned earlier
    /// in this import) gains ` 1`, ` 2`, …. Hidden entries (any segment
    /// starting with `.`, so nothing of `.obsidian/` or `.frostflake/`
    /// comes over) and paths that are not plain relative paths are
    /// skipped and named, but the properties of a canvas, drawing or table go
    /// where it goes; a file over `limit` is skipped as `too_large`.
    /// Every write goes through the attachment write path (staged,
    /// link-free, audited), so one file cannot follow a link out of the
    /// vault or replace another's bytes.
    pub fn import_folder(
        &self,
        files: &[(String, Vec<u8>)],
        limit: u64,
    ) -> Result<FolderImportReport, VaultError> {
        // The properties of a canvas, drawing or table are written after their
        // file, beside wherever it went; without it they are a hidden file.
        let given: std::collections::HashSet<&str> =
            files.iter().map(|(path, _)| path.as_str()).collect();
        let (companions, files): (Vec<_>, Vec<_>) = files.iter().partition(|(path, _)| {
            companion_owner(path).is_some_and(|owner| given.contains(owner.as_str()))
        });
        let mut written = std::collections::HashMap::new();
        let sources: Vec<String> = files.iter().map(|(path, _)| path.clone()).collect();
        let taken = self.list_files()?;
        let plan = pkm_core::attachments::plan_folder_import(&taken, &sources);
        let mut report = FolderImportReport {
            copied: Vec::new(),
            skipped: plan.skipped.clone(),
        };
        // Both lists keep the caller's order: walk the sources once,
        // consuming the plan's copied and skipped entries in order (they
        // were built in that order), so each file meets its own entry.
        let mut copied = plan.copied.iter();
        let mut skipped = plan
            .skipped
            .iter()
            .map(|(path, reason)| (path.as_str(), reason.as_str()));
        for (source, bytes) in files {
            if let Some((skipped_source, _)) = skipped.clone().next()
                && skipped_source == source.as_str()
            {
                // The planner already reported it; the source column
                // keeps the caller's spelling.
                skipped.next();
                continue;
            }
            let Some(target) = copied.next() else {
                continue;
            };
            if bytes.len() as u64 > limit {
                report
                    .skipped
                    .push((source.clone(), "too_large".to_owned()));
                continue;
            }
            self.check_write(Path::new(target))?;
            match self.write_attachment_file(target, bytes) {
                Err(error) if error.code() == "link_problems" => {
                    report
                        .skipped
                        .push((source.clone(), "link_problems".to_owned()));
                }
                done => {
                    done?;
                    report.copied.push(target.clone());
                    written.insert(source.as_str(), target.as_str());
                }
            }
        }
        for (source, bytes) in companions {
            let target = companion_owner(source)
                .and_then(|owner| companion_path(written.get(owner.as_str())?));
            match target {
                Some(target) if bytes.len() as u64 <= crate::MAX_NOTE_BYTES => {
                    self.create_file_bytes(&target, bytes)?;
                }
                Some(_) => report
                    .skipped
                    .push((source.clone(), "too_large".to_owned())),
                None => report.skipped.push((source.clone(), "hidden".to_owned())),
            }
        }
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::FolderScope;

    fn fixture() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("Attachments")).unwrap();
        fs::create_dir_all(root.path().join(".app")).unwrap();
        fs::create_dir_all(root.path().join("Projects")).unwrap();
        fs::write(root.path().join("Attachments/a b.pdf"), b"%PDF-1.7\n").unwrap();
        fs::write(root.path().join("Attachments/raw.bin"), [0xFF, 0x00, 0xFE]).unwrap();
        fs::write(root.path().join("Attachments/text.txt"), "Ca\u{e9}\n").unwrap();
        fs::write(root.path().join("Attachments/bom.txt"), "\u{feff}hi").unwrap();
        fs::write(root.path().join("Attachments/bad.txt"), [b'a', 0xC3, b'(']).unwrap();
        fs::write(root.path().join(".app/x"), "hidden").unwrap();
        fs::write(root.path().join("Projects/p.pdf"), "in scope").unwrap();
        fs::write(root.path().join("Secret.pdf"), "outside").unwrap();
        fs::write(root.path().join("Note.md"), "# Note\n").unwrap();
        root
    }

    #[cfg(unix)]
    fn outside() -> tempfile::TempDir {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("passwd"), "outside the vault").unwrap();
        outside
    }

    #[test]
    fn seeks_beyond_the_whole_file_limit() {
        use std::io::{Seek, SeekFrom};
        let root = fixture();
        let mut file = std::fs::File::create(root.path().join("clip.mp4")).unwrap();
        let offset = 70 * 1024 * 1024;
        file.seek(SeekFrom::Start(offset)).unwrap();
        file.write_all(b"tail").unwrap();
        drop(file);
        let vault = Vault::open(root.path()).unwrap();
        let (mut stream, size) = vault.stream_attachment("clip.mp4").unwrap();
        assert_eq!(size, offset + 4);
        stream.seek(SeekFrom::Start(offset)).unwrap();
        let mut bytes = [0; 4];
        stream.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"tail");
        assert!(vault.stream_attachment("../clip.mp4").is_err());
    }

    #[test]
    fn reads_bytes_exactly_and_refuses_a_too_large_file() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        assert_eq!(
            vault.read_attachment("Attachments/raw.bin", 64).unwrap(),
            [0xFF, 0x00, 0xFE]
        );
        match vault.read_attachment("Attachments/raw.bin", 2) {
            Err(VaultError::TooLarge { size: 3, limit: 2 }) => {}
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(
            VaultError::TooLarge { size: 3, limit: 2 }.code(),
            "too_large"
        );
        assert_eq!(
            vault
                .read_attachment("Attachments/raw.bin", 3)
                .unwrap()
                .len(),
            3
        );
    }

    #[test]
    fn read_text_keeps_the_bom_and_refuses_invalid_utf8() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        assert_eq!(
            vault.read_text("Attachments/text.txt", 1024).unwrap(),
            "Ca\u{e9}\n"
        );
        assert_eq!(
            vault.read_text("Attachments/bom.txt", 1024).unwrap(),
            "\u{feff}hi"
        );
        match vault.read_text("Attachments/bad.txt", 1024) {
            Err(error @ VaultError::NotText) => assert_eq!(error.code(), "not_text"),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn file_kind_reads_the_head_and_the_name() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        assert_eq!(
            vault.file_kind("Attachments/a b.pdf").unwrap(),
            FileKind::Pdf
        );
        assert_eq!(
            vault.file_kind("Attachments/raw.bin").unwrap(),
            FileKind::Other {
                mime: "application/octet-stream".to_owned(),
            }
        );
    }

    #[test]
    fn external_path_accepts_a_file_inside_the_vault() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        let path = vault.external_path("Attachments/a b.pdf").unwrap();
        assert!(path.is_absolute());
        assert!(path.starts_with(fs::canonicalize(root.path()).unwrap()));
        assert!(path.ends_with("Attachments/a b.pdf"));
    }

    #[test]
    fn external_path_refuses_unsafe_or_unknown_paths() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        for path in [
            "../x",
            "/etc/passwd",
            "a/../b",
            ".app/x",
            "a//b",
            "C:\\x",
            "Attachments\\a b.pdf",
            "Attachments/./a b.pdf",
            "Attachments/",
            "",
            "Attachments",
            "Attachments/missing.pdf",
            "Attachments/nul\0.pdf",
        ] {
            assert!(vault.external_path(path).is_err(), "{path:?} accepted");
        }
        // Names that Windows cannot hold, or that would leave the vault or
        // reach an alternate stream there, are refused before any file is
        // touched: the error is InvalidNotePath even though the files are
        // missing.
        for path in [
            "CON.pdf",
            "Attachments/nul.txt",
            "Attachments/aux",
            "Attachments/a b.pdf:Zone.Identifier",
            "C:x.pdf",
            "C:/x.pdf",
            "//server/share/x.pdf",
            "Attachments/x.pdf.",
            "Attachments/x.pdf ",
            "Attachments/a<b.pdf",
            "Attachments/com1.pdf",
        ] {
            assert!(
                matches!(vault.external_path(path), Err(VaultError::InvalidNotePath)),
                "{path:?} not refused as an invalid path"
            );
        }
        assert!(matches!(
            vault.external_path("../x"),
            Err(VaultError::InvalidNotePath)
        ));
        assert!(matches!(
            vault.external_path("Attachments"),
            Err(VaultError::NotRegularFile)
        ));
        assert!(matches!(
            vault.external_path("Attachments/missing.pdf"),
            Err(VaultError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound
        ));
    }

    #[cfg(unix)]
    #[test]
    fn links_never_resolve_out_of_or_inside_the_vault() {
        use std::os::unix::fs::symlink;

        let root = fixture();
        let outside = outside();
        symlink(
            outside.path().join("passwd"),
            root.path().join("Attachments/link.pdf"),
        )
        .unwrap();
        symlink(outside.path(), root.path().join("Linked")).unwrap();
        symlink(
            root.path().join("Attachments/a b.pdf"),
            root.path().join("Attachments/inside.pdf"),
        )
        .unwrap();
        let vault = Vault::open(root.path()).unwrap();

        for path in [
            "Attachments/link.pdf",
            "Linked/passwd",
            "Attachments/inside.pdf",
        ] {
            assert!(vault.external_path(path).is_err(), "{path} accepted");
            assert!(vault.read_attachment(path, 1024).is_err(), "{path} read");
            assert!(vault.file_kind(path).is_err(), "{path} kind");
            assert!(vault.stream_attachment(path).is_err());
        }
        assert!(matches!(
            vault.external_path("Attachments/link.pdf"),
            Err(VaultError::NotRegularFile)
        ));
        assert!(matches!(
            vault.external_path("Linked/passwd"),
            Err(VaultError::InvalidNotePath)
        ));
        assert!(vault.external_path("Attachments/a b.pdf").is_ok());
        assert!(vault.external_folder("Linked").is_err());
    }

    #[test]
    fn external_folder_accepts_a_folder_of_the_vault_and_nothing_else() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        assert!(
            vault
                .external_folder("Attachments")
                .unwrap()
                .ends_with("Attachments")
        );
        for path in [
            "",
            "..",
            "../x",
            "/etc",
            "Attachments/..",
            "Attachments/a b.pdf",
            "Missing",
            ".git",
        ] {
            assert!(vault.external_folder(path).is_err(), "{path:?} accepted");
        }
    }

    #[test]
    fn attachment_info_reports_size_kind_and_revision() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        let info = vault.attachment_info("Attachments/a b.pdf").unwrap();
        assert_eq!(info.path, "Attachments/a b.pdf");
        assert_eq!(info.size, 9);
        assert_eq!(info.file_kind, FileKind::Pdf);
        assert_eq!(
            info.revision,
            pkm_core::Revision::of(b"%PDF-1.7\n").to_string()
        );
        assert!(vault.attachment_info("Attachments/missing.pdf").is_err());
        assert!(matches!(
            vault
                .attachment_info("Attachments/raw.bin")
                .unwrap()
                .file_kind,
            FileKind::Other { .. }
        ));
    }

    #[test]
    fn replace_attachment_writes_only_over_the_revision_that_was_read() {
        let root = fixture();
        let snapshots = tempfile::tempdir().unwrap();
        let mut vault = Vault::open(root.path()).unwrap();
        vault.set_snapshot_root(snapshots.path()).unwrap();
        let file = root.path().join("Attachments/a b.pdf");
        let read = pkm_core::Revision::of(b"%PDF-1.7\n");
        let next = vault
            .replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nnote", read, 64, false)
            .unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"%PDF-1.7\nnote");
        assert_eq!(next, pkm_core::Revision::of(b"%PDF-1.7\nnote"));
        // The replaced bytes are kept in the local versions.
        let kept = vault.note_snapshots("Attachments/a b.pdf");
        assert_eq!(vault.read_note_snapshot(&kept[0]).unwrap(), b"%PDF-1.7\n");

        // Changed by another program: refused with the revision it has now.
        fs::write(&file, b"%PDF-1.7\nelsewhere").unwrap();
        match vault.replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nlost", next, 64, false) {
            Err(VaultError::Edit(pkm_core::EditError::StaleRevision { actual })) => {
                assert_eq!(actual, pkm_core::Revision::of(b"%PDF-1.7\nelsewhere"));
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(fs::read(&file).unwrap(), b"%PDF-1.7\nelsewhere");

        // Removed by another program: it does not come back.
        let now = pkm_core::Revision::of(b"%PDF-1.7\nelsewhere");
        fs::remove_file(&file).unwrap();
        assert!(
            vault
                .replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nx", now, 64, false)
                .is_err()
        );
        assert!(!file.exists());
        // Nothing staged is left behind.
        assert!(
            fs::read_dir(root.path().join("Attachments"))
                .unwrap()
                .all(|entry| !entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with('.'))
        );
    }

    #[test]
    fn an_original_that_cannot_be_stored_is_not_written_over() {
        let root = fixture();
        let file = root.path().join("Attachments/a b.pdf");
        let read = pkm_core::Revision::of(b"%PDF-1.7\n");
        let mut vault = Vault::open(root.path()).unwrap();
        let refused = |vault: &Vault| {
            let error = vault
                .replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nnote", read, 64, false)
                .unwrap_err();
            assert_eq!(error.code(), "original_not_kept");
            assert_eq!(fs::read(&file).unwrap(), b"%PDF-1.7\n");
        };
        // No place for versions at all.
        refused(&vault);
        // A place that takes nothing: its folder for bytes is gone.
        let snapshots = tempfile::tempdir().unwrap();
        vault.set_snapshot_root(snapshots.path()).unwrap();
        fs::remove_dir(snapshots.path().join("blobs")).unwrap();
        fs::write(snapshots.path().join("blobs"), b"").unwrap();
        refused(&vault);
        // A copy whose original is another file may be written all the same.
        vault
            .replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nnote", read, 64, true)
            .unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"%PDF-1.7\nnote");
    }

    #[test]
    fn the_original_comes_back_byte_for_byte_after_edits_pruning_and_a_rename() {
        let root = fixture();
        let snapshots = tempfile::tempdir().unwrap();
        let mut vault = Vault::open(root.path()).unwrap();
        vault.set_snapshot_root(snapshots.path()).unwrap();
        let original = b"%PDF-1.7\n\x00\xff first".to_vec();
        let old = root.path().join("Attachments/a b.pdf");
        fs::write(&old, &original).unwrap();
        let mut now = pkm_core::Revision::of(&original);
        for bytes in [b"%PDF-1.7\none".as_slice(), b"%PDF-1.7\ntwo"] {
            now = vault
                .replace_attachment("Attachments/a b.pdf", bytes, now, 64, false)
                .unwrap();
        }
        // Another program gives it another name, and it is marked again.
        fs::rename(&old, root.path().join("Attachments/new.pdf")).unwrap();
        now = vault
            .replace_attachment("Attachments/new.pdf", b"%PDF-1.7\nthree", now, 64, false)
            .unwrap();
        let kinds = |vault: &Vault| -> Vec<String> {
            vault
                .attachment_versions("Attachments/new.pdf")
                .unwrap()
                .into_iter()
                .map(|row| row.kind)
                .collect()
        };
        assert_eq!(kinds(&vault), ["edit", "edit", "original"]);
        // Years later the first name still has what leads to the original, and
        // it is there under the new name too, whatever went between.
        let retention = crate::Retention {
            recent_days: -1,
            daily_days: -1,
            monthly: false,
            max_bytes: 0,
            deleted_days: 0,
        };
        for bytes in [b"%PDF-1.7\nfour".as_slice(), b"%PDF-1.7\nfive"] {
            now = vault
                .replace_attachment("Attachments/new.pdf", bytes, now, 64, false)
                .unwrap();
        }
        vault.prune_snapshots(&retention).unwrap();
        assert_eq!(kinds(&vault), ["edit", "original"]);
        let first = pkm_core::Revision::of(&original).to_string();
        let bytes = vault
            .attachment_version("Attachments/new.pdf", &first)
            .unwrap();
        assert_eq!(bytes, original);
        // Restoring is a write like any other: what it replaces is kept too.
        vault
            .replace_attachment("Attachments/new.pdf", &bytes, now, 64, false)
            .unwrap();
        assert_eq!(
            fs::read(root.path().join("Attachments/new.pdf")).unwrap(),
            original
        );
    }

    #[test]
    fn replace_attachment_refuses_notes_links_scopes_and_large_files() {
        let root = fixture();
        let snapshots = tempfile::tempdir().unwrap();
        let mut vault = Vault::open(root.path()).unwrap();
        vault.set_snapshot_root(snapshots.path()).unwrap();
        let note = pkm_core::Revision::of(b"# Note\n");
        for bytes in [b"%PDF-1.7\n".as_slice(), b"# Changed\n"] {
            let error = vault
                .replace_attachment("Note.md", bytes, note, 64, false)
                .unwrap_err();
            assert_eq!(error.code(), "not_replaceable");
        }
        assert_eq!(fs::read(root.path().join("Note.md")).unwrap(), b"# Note\n");
        let pdf = pkm_core::Revision::of(b"%PDF-1.7\n");
        assert_eq!(
            vault
                .replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nlong", pdf, 4, false)
                .unwrap_err()
                .code(),
            "too_large"
        );
        // At its right revision, too, a picture stays a picture and a PDF a PDF.
        let picture = root.path().join("Attachments/form.png");
        fs::write(&picture, b"\x89PNG\r\n\x1a\n").unwrap();
        let png = pkm_core::Revision::of(b"\x89PNG\r\n\x1a\n");
        for (path, bytes, read) in [
            ("Attachments/form.png", b"%PDF-1.7\n".as_slice(), png),
            ("Attachments/a b.pdf", b"\x89PNG\r\n\x1a\n", pdf),
            ("Note.md", b"\x89PNG\r\n\x1a\n", note),
        ] {
            let error = vault
                .replace_attachment(path, bytes, read, 64, false)
                .unwrap_err();
            assert_eq!(error.code(), "not_replaceable", "{path}");
        }
        assert_eq!(fs::read(&picture).unwrap(), b"\x89PNG\r\n\x1a\n");
        // A picture may change its format.
        vault
            .replace_attachment("Attachments/form.png", b"\xff\xd8\xff\xe0", png, 64, false)
            .unwrap();
        // A picture's or PDF's bytes never become something else.
        assert_eq!(
            vault
                .replace_attachment("Attachments/raw.bin", b"%PDF-1.7\n", pdf, 64, false)
                .unwrap_err()
                .code(),
            "not_replaceable"
        );
        vault
            .set_scopes(None, Some(FolderScope::new(&["Projects"]).unwrap()))
            .unwrap();
        assert!(matches!(
            vault.replace_attachment("Attachments/a b.pdf", b"%PDF-1.7\nx", pdf, 64, false),
            Err(VaultError::OutOfScope)
        ));
        assert_eq!(
            fs::read(root.path().join("Attachments/a b.pdf")).unwrap(),
            b"%PDF-1.7\n"
        );
    }

    #[test]
    fn import_folder_copies_the_shape_and_never_overwrites() {
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        let report = vault
            .import_folder(
                &[
                    ("Imported/a.md".to_owned(), b"# A\n".to_vec()),
                    ("Imported/pic.png".to_owned(), b"\x89PNG".to_vec()),
                    (
                        "Attachments/a b.pdf".to_owned(),
                        b"replacement bytes".to_vec(),
                    ),
                    (".obsidian/app.json".to_owned(), b"{}".to_vec()),
                ],
                64 * 1024 * 1024,
            )
            .unwrap();
        assert_eq!(
            report.copied,
            vec![
                "Imported/a.md".to_owned(),
                "Imported/pic.png".to_owned(),
                "Attachments/a b 1.pdf".to_owned(),
            ]
        );
        assert_eq!(
            report.skipped,
            vec![(".obsidian/app.json".to_owned(), "hidden".to_owned())]
        );
        // The existing file kept its bytes; the import landed beside it.
        assert_eq!(
            vault.read_attachment("Attachments/a b.pdf", 64).unwrap(),
            b"%PDF-1.7\n"
        );
        assert_eq!(
            vault.read_attachment("Attachments/a b 1.pdf", 64).unwrap(),
            b"replacement bytes"
        );
        assert_eq!(
            vault.read_attachment("Imported/a.md", 64).unwrap(),
            b"# A\n"
        );
        // An over-limit file is skipped and named, not written.
        let report = vault
            .import_folder(&[("big.bin".to_owned(), vec![0u8; 10])], 4)
            .unwrap();
        assert!(report.copied.is_empty());
        assert_eq!(
            report.skipped,
            vec![("big.bin".to_owned(), "too_large".to_owned())]
        );
    }

    #[test]
    fn a_device_setting_names_the_folder_only_in_our_own_vaults() {
        // Our vault: the device setting applies (beside the note).
        let root = fixture();
        let vault = Vault::open(root.path()).unwrap();
        let receipt = vault
            .import_attachment_with_setting(
                b"bytes",
                "pic.png",
                None,
                Some("Note.md"),
                1024,
                Some("./"),
            )
            .unwrap();
        assert_eq!(receipt.path, "pic.png");
        assert_eq!(receipt.embed, "![[pic.png]]");
        // An invalid device setting is refused, never silently replaced.
        assert!(
            vault
                .import_attachment_with_setting(
                    b"b",
                    "x.png",
                    None,
                    Some("Note.md"),
                    1024,
                    Some("../x")
                )
                .is_err()
        );
        // An external Obsidian vault's own setting wins over the device's.
        let root = fixture();
        fs::create_dir_all(root.path().join(".obsidian")).unwrap();
        fs::write(
            root.path().join(".obsidian/app.json"),
            "{\"attachmentFolderPath\": \"Assets\"}",
        )
        .unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let receipt = vault
            .import_attachment_with_setting(
                b"bytes",
                "pic.png",
                None,
                Some("Note.md"),
                1024,
                Some("./"),
            )
            .unwrap();
        assert_eq!(receipt.path, "Assets/pic.png");
    }

    #[test]
    fn readers_refuse_paths_outside_the_read_scope() {
        let root = fixture();
        let mut vault = Vault::open(root.path()).unwrap();
        vault
            .set_scopes(Some(FolderScope::new(&["Projects"]).unwrap()), None)
            .unwrap();
        assert!(vault.external_path("Projects/p.pdf").is_ok());
        assert!(matches!(
            vault.stream_attachment("Secret.pdf"),
            Err(VaultError::OutOfScope)
        ));
        assert_eq!(
            vault.read_attachment("Projects/p.pdf", 64).unwrap(),
            b"in scope"
        );
        assert!(matches!(
            vault.external_path("Secret.pdf"),
            Err(VaultError::OutOfScope)
        ));
        assert!(matches!(
            vault.read_attachment("Attachments/a b.pdf", 64),
            Err(VaultError::OutOfScope)
        ));
        assert!(matches!(
            vault.file_kind("Attachments/a b.pdf"),
            Err(VaultError::OutOfScope)
        ));
    }

    /// Gives `size` bytes without holding them.
    fn long(size: u64) -> impl Read {
        std::io::repeat(7).take(size)
    }

    #[test]
    fn a_file_over_64_mb_is_copied_whole_and_a_cut_off_one_leaves_nothing() {
        const SIZE: u64 = 70 * 1024 * 1024;
        for objects in [false, true] {
            let (root, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
            if objects {
                let seed = pkm_objects::seed::object_seed_plan("2026-12-20", false);
                vault.seed_with("2026-12-20", &seed).unwrap();
            }
            let bring = |given: u64| {
                vault.import_attachment_from(&mut long(given), SIZE, "Film.mp4", None, None, None)
            };
            let before = vault.list_files().unwrap();
            for wrong in [SIZE - 1, SIZE + 1] {
                assert_eq!(bring(wrong).unwrap_err().code(), "copy_incomplete");
            }
            assert_eq!(vault.list_files().unwrap(), before);
            let first = bring(SIZE).unwrap();
            assert_eq!(first.path, "Attachments/Film.mp4");
            assert_eq!(first.embed, "![[Attachments/Film.mp4]]");
            // The second one never replaces the first.
            assert_eq!(bring(SIZE).unwrap().path, "Attachments/Film 1.mp4");
            let mut file = fs::File::open(root.path().join(&first.path)).unwrap();
            let there = copy_hashed(&mut file, &mut std::io::sink()).unwrap();
            assert_eq!(
                there,
                copy_hashed(&mut long(SIZE), &mut std::io::sink()).unwrap()
            );
            let made = vault.list_files().unwrap().len() - before.len();
            assert_eq!(made, if objects { 4 } else { 2 }, "with a File object each");
            let hidden = fs::read_dir(root.path().join("Attachments")).unwrap();
            assert_eq!(hidden.count(), 2, "no staged file is left");
        }
    }

    /// Renames a folder once the copy is under way.
    struct Renaming<'a>(&'a Path, std::io::Take<std::io::Repeat>);

    impl Read for Renaming<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            let _ = fs::rename(self.0.join("Attachments"), self.0.join("Moved"));
            self.1.read(buffer)
        }
    }

    #[test]
    fn a_file_whose_folder_moved_during_the_copy_goes_nowhere() {
        for objects in [false, true] {
            let (root, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
            if objects {
                let seed = pkm_objects::seed::object_seed_plan("2026-12-20", false);
                vault.seed_with("2026-12-20", &seed).unwrap();
            }
            let mut source = Renaming(root.path(), std::io::repeat(7).take(1000));
            let brought =
                vault.import_attachment_from(&mut source, 1000, "Film.mp4", None, None, None);
            // Windows does not let a folder go while a file in it is open.
            let moved = root.path().join("Moved").exists();
            assert!(moved || cfg!(windows));
            assert_eq!(brought.is_err(), moved, "{brought:?}");
            let there = vault.list_files().unwrap();
            let kept = there.iter().any(|path| path.contains("Film"));
            assert_eq!(kept, !moved, "{there:?}");
        }
    }
}
