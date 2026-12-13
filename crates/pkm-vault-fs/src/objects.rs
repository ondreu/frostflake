//! Objects: notes created from a vault's object types, and their bases.
//!
//! The type definitions live in `.frostflake/types.json` inside the vault
//! (see `docs/objects.md`). Creating an object reads the type and its
//! template note, plans the note with `pkm-objects`, and writes it through
//! the batch path, so it gets the journal, audit, folder creation, scopes,
//! and collision rules of every other write. The type's base is written
//! afterwards with the same staged, audited write; a base that differs from
//! the generated one is reported, never overwritten.

use std::{
    collections::BTreeMap,
    ffi::OsStr,
    io::{self, Read, Write},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions;
use pkm_core::{EditError, Note, Revision};
use pkm_objects::{
    ObjectError, ObjectTemplate, ObjectType, PropertyKindMismatch, TypeSet, plan_object,
    plan_type_base,
};
use serde::Serialize;
use serde_json::{Map, Value as Json};

use crate::{
    Vault, VaultError,
    audit::PlannedWrite,
    batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, BatchResult},
    staging::StagedFile,
};

/// Where a Frostflake vault keeps its object types, relative to the root.
/// Settings writes it; the app only reads it here. Hidden, so Obsidian
/// ignores it and the vault's own listings skip it.
pub const TYPES_PATH: &str = ".frostflake/types.json";

/// The most the type file or one template may be; both are hand-sized.
const MAX_DEFINITION_BYTES: u64 = 1 << 20;

/// What happened to the type's base when an object was created.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BaseOutcome {
    Created {
        path: String,
        revision: String,
    },
    Unchanged {
        path: String,
    },
    /// The file differs from the generated base: the user edited it, so it
    /// stays as it is. Settings can offer a deliberate replace later.
    Modified {
        path: String,
    },
    Failed {
        path: String,
        message: String,
    },
}

/// A created object.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ObjectCreate {
    pub path: String,
    pub revision: String,
    pub base: BaseOutcome,
}

fn object_error(code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::Object {
        code,
        message: message.into(),
        related_path: None,
        detail: None,
    }
}

fn object_kind_error(error: PropertyKindMismatch) -> VaultError {
    VaultError::Object {
        code: error.code(),
        message: error.to_string(),
        related_path: None,
        detail: Some(error),
    }
}

/// The stable code of a rejected batch item. Unknown reasons become
/// `object_create_failed` rather than an invented code.
fn batch_code(reason: &str) -> &'static str {
    match reason {
        "exists" => "exists",
        "equivalent_exists" => "equivalent_exists",
        "equivalent_folder_exists" => "equivalent_folder_exists",
        "out_of_scope" => "out_of_scope",
        "not_a_note" => "unsafe_path",
        _ => "object_create_failed",
    }
}

impl Vault {
    /// The vault's object types, read from `.frostflake/types.json`.
    pub fn object_types(&self) -> Result<TypeSet, VaultError> {
        let Some(bytes) = self
            .read_vault_file(TYPES_PATH, MAX_DEFINITION_BYTES)
            .map_err(|error| object_error("invalid_json", format!("types.json: {error}")))?
        else {
            return Err(object_error(
                "unknown_type",
                "this vault has no .frostflake/types.json, so it declares no object types",
            ));
        };
        let text = String::from_utf8(bytes)
            .map_err(|_| object_error("invalid_json", "types.json is not UTF-8 text"))?;
        TypeSet::parse(&text).map_err(|error| object_error(error.code(), error.to_string()))
    }

    /// Normalizes a frontmatter `set` against the note's declared object type,
    /// using the same core check as `create_object`. A note without a `type`,
    /// a vault without types, or a key the type does not declare is left to
    /// the frontmatter writer's own rules. This runs before a batch writes.
    pub(crate) fn checked_frontmatter(
        &self,
        source: &str,
        set: &Map<String, Json>,
    ) -> Result<Map<String, Json>, VaultError> {
        let fields = pkm_retrieval::metadata::frontmatter(source).and_then(|block| block.value);
        let Some(type_name) = fields
            .as_ref()
            .and_then(|fields| fields.get("type"))
            .and_then(Json::as_str)
        else {
            return Ok(set.clone());
        };
        let types = match self.object_types() {
            Ok(types) => types,
            // No usable declarations: the frontmatter writer's own rules apply.
            Err(_) => return Ok(set.clone()),
        };
        let Some(kind) = types.get(type_name) else {
            return Ok(set.clone());
        };
        let mut checked = Map::new();
        for (key, value) in set {
            let normalized = match kind.properties.iter().find(|property| property.key == *key) {
                Some(property) => pkm_objects::property_value(key, property.kind, value)
                    .map_err(object_kind_error)?,
                None => value.clone(),
            };
            checked.insert(key.clone(), normalized);
        }
        Ok(checked)
    }

    /// The raw text of `.frostflake/types.json` and its revision (the same
    /// scheme as a note's); both `None` when the vault has no such file.
    /// Unlike [`Vault::object_types`] it does not validate, so the settings
    /// editor can show a hand-broken file.
    pub fn object_types_file(&self) -> Result<(Option<String>, Option<String>), VaultError> {
        let Some(bytes) = self.read_vault_file(TYPES_PATH, MAX_DEFINITION_BYTES)? else {
            return Ok((None, None));
        };
        let text = String::from_utf8(bytes)
            .map_err(|_| object_error("invalid_json", "types.json is not UTF-8 text"))?;
        let revision = Note::from_source(text.clone()).revision().to_string();
        Ok((Some(text), Some(revision)))
    }

    /// Validates `source` as an object type file and writes it as
    /// `.frostflake/types.json` by a staged, synced write, only while the
    /// file is at `expected_revision` (`None`: it must not exist). Returns
    /// the new revision.
    ///
    /// Errors, all before any write: `read_only` (`writable` is false),
    /// `out_of_scope` (the client may not write the file), `invalid_json`,
    /// `unsupported_version`, `invalid_type`, `too_large`, and `conflict`
    /// for a stale revision (the current one is in the error, as for a note;
    /// a missing file reads as the revision of empty text, an unparsable
    /// expected revision as stale).
    pub fn save_object_types(
        &self,
        source: &str,
        expected_revision: Option<&str>,
        writable: bool,
    ) -> Result<String, VaultError> {
        if !writable {
            return Err(VaultError::ReadOnly);
        }
        self.check_write(Path::new(TYPES_PATH))?;
        TypeSet::parse(source).map_err(|error| object_error(error.code(), error.to_string()))?;
        if source.len() as u64 > MAX_DEFINITION_BYTES {
            return Err(VaultError::TooLarge {
                size: source.len() as u64,
                limit: MAX_DEFINITION_BYTES,
            });
        }
        let planned = Note::from_source(source.to_owned()).revision();
        let expected = expected_revision.map(str::parse::<Revision>);
        let write = || self.write_types_file(source, expected.as_ref());
        self.audited(
            PlannedWrite {
                kind: "save_object_types",
                batch: None,
                path: TYPES_PATH,
                new_path: None,
                base: expected
                    .as_ref()
                    .and_then(|expected| expected.as_ref().ok().copied()),
                planned,
                start: 0,
                end: 0,
                inserted: source.len(),
                reason: None,
            },
            write,
            |_| None,
        )?;
        Ok(planned.to_string())
    }

    fn write_types_file(
        &self,
        source: &str,
        expected: Option<&Result<Revision, pkm_core::InvalidRevision>>,
    ) -> Result<(), VaultError> {
        let stale = |current: Option<&[u8]>| -> VaultError {
            let actual = Revision::of(current.unwrap_or_default());
            EditError::StaleRevision { actual }.into()
        };
        let folder = TYPES_PATH.split('/').next().unwrap_or_default();
        let name = TYPES_PATH.rsplit('/').next().unwrap_or_default();
        let directory = match self.root.open_dir_nofollow(folder) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if expected.is_some() {
                    return Err(stale(None));
                }
                match self.root.create_dir(folder) {
                    Ok(()) => {
                        crate::durable::sync_directory_after(&self.root, "types_folder")?;
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error.into()),
                }
                self.root.open_dir_nofollow(folder)?
            }
            Err(error) => return Err(error.into()),
        };
        let current = self.read_vault_file(TYPES_PATH, MAX_DEFINITION_BYTES)?;
        match (&current, expected) {
            (None, None) => {
                let mut staged = StagedFile::new_named(&directory)?;
                staged.write_all(source.as_bytes())?;
                crate::durable::sync_file(staged.as_file(), "saved_types")?;
                staged.commit_new(OsStr::new(name)).map_err(|error| {
                    if error.kind() == io::ErrorKind::AlreadyExists {
                        // Created between the check and the link.
                        stale(Some(b""))
                    } else {
                        error.into()
                    }
                })?;
            }
            (Some(bytes), Some(Ok(expected))) if Revision::of(bytes) == *expected => {
                let permissions = directory.metadata(name)?.permissions();
                if permissions.readonly() {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "types.json is read-only",
                    )
                    .into());
                }
                let mut staged = StagedFile::new(&directory)?;
                staged.write_all(source.as_bytes())?;
                staged.as_file().set_permissions(permissions)?;
                crate::durable::sync_file(staged.as_file(), "saved_types")?;
                staged.replace(name)?;
            }
            _ => return Err(stale(current.as_deref())),
        }
        crate::durable::sync_directory_after(&directory, "saved_types_directory")?;
        Ok(())
    }

    /// Creates one object of `type_name`: the type's folder and file name,
    /// its template rendered with `vars`, and its base.
    pub fn create_object(
        &self,
        batch_id: &str,
        type_name: &str,
        title: &str,
        now: &str,
        vars: &BTreeMap<String, String>,
    ) -> Result<ObjectCreate, VaultError> {
        let set = self.object_types()?;
        let kind = set.get(type_name).ok_or_else(|| {
            object_error(
                "unknown_type",
                format!("no object type is called {type_name:?}"),
            )
        })?;
        // The caller's inputs, not the time: a resend with a later defaulted
        // time must still find the first attempt's journal.
        let fingerprint = crate::batch_fingerprint(&(type_name, title, vars))?;
        let now = self.batch_time(batch_id, &fingerprint, now)?;
        let now = crate::typed::resolve_now(Some(&now), None)
            .map_err(|error| object_error("invalid_now", error.to_string()))?;
        let template = self.read_template(kind)?;
        let planned = plan_object(
            ObjectTemplate {
                kind,
                source: &template,
            },
            title,
            crate::typed::local_time(&now)?,
            vars,
        )
        .map_err(|error| match error {
            ObjectError::PropertyKind(detail) => object_kind_error(detail),
            other => object_error(other.code(), other.to_string()),
        })?;
        let request = BatchRequest {
            batch_id: batch_id.to_owned(),
            items: vec![BatchItem {
                item_id: "object".into(),
                path: planned.path,
                operation: BatchOperation::Create {
                    source: planned.source,
                    create_folders: true,
                },
            }],
            reason: None,
            now: Some(now),
            time_zone: None,
        };
        let result = self
            .apply_batch_with_fingerprint(request, &fingerprint)
            .map_err(|error| match error {
                VaultError::NoteType { code, message, .. } => object_error(code, message),
                other => other,
            })?;
        let (path, revision) = object_from_batch(result)?;
        let base = self.ensure_type_base(kind);
        Ok(ObjectCreate {
            path,
            revision,
            base,
        })
    }

    fn read_template(&self, kind: &ObjectType) -> Result<String, VaultError> {
        let missing = || {
            object_error(
                "missing_template",
                format!(
                    "the template {:?} of the {:?} type cannot be read",
                    kind.template, kind.name
                ),
            )
        };
        let Some(bytes) = self
            .read_vault_file(&kind.template, MAX_DEFINITION_BYTES)
            .map_err(|_| missing())?
        else {
            // A default type whose template file was never written (a vault
            // created before seeding, or a hand-made types.json naming a
            // default type) falls back to the shipped template text, so
            // `create_object` needs no template file to succeed.
            if let Some(shipped) = pkm_objects::default_template(&kind.name)
                && kind.template == format!("Templates/{}.md", kind.name)
            {
                return Ok(shipped.to_owned());
            }
            return Err(missing());
        };
        String::from_utf8(bytes).map_err(|_| missing())
    }

    /// Reads a file inside the vault without following symlinks; `None` when
    /// it does not exist. Settings files are not notes, so client scopes do
    /// not apply: the vault reads its own configuration.
    pub(crate) fn read_vault_file(
        &self,
        path: &str,
        limit: u64,
    ) -> Result<Option<Vec<u8>>, VaultError> {
        let mut parts = path.split('/');
        let name = parts.next_back().ok_or(VaultError::InvalidNotePath)?;
        let mut directory = self.root.try_clone()?;
        for folder in parts {
            if folder.is_empty() {
                return Err(VaultError::InvalidNotePath);
            }
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error.into()),
            }
        }
        let file = match directory.open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(VaultError::NotRegularFile);
        }
        if metadata.len() > limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("{path} is larger than {limit} bytes"),
            )
            .into());
        }
        let mut bytes = Vec::new();
        (&file).read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    }

    fn read_base_file(&self, path: &str) -> Result<Option<Vec<u8>>, VaultError> {
        let (directory, name) = match self.movable_location(Path::new(path)) {
            Ok(location) => location,
            Err(VaultError::InvalidNotePath) => {
                return Err(object_error(
                    "unsafe_path",
                    format!("{path:?} is not a vault .base path"),
                ));
            }
            Err(error) => return Err(error),
        };
        let mut file = match directory.open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        ) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if !file.metadata()?.is_file() {
            return Err(VaultError::NotRegularFile);
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    }

    /// Writes the named type's `.base` when it is missing, with the same
    /// never-overwrite rule as object creation: identical stays
    /// `Unchanged`, a hand-edited base is reported `Modified` and left
    /// alone. This is the browse action for a type whose base was never
    /// created (no object yet, a hand-written `types.json`, a deleted
    /// base); creation writes no note. An unknown type is `unknown_type`.
    pub fn ensure_object_base(&self, type_name: &str) -> Result<BaseOutcome, VaultError> {
        let set = self.object_types()?;
        let kind = set.get(type_name).ok_or_else(|| {
            object_error(
                "unknown_type",
                format!("no object type is called {type_name:?}"),
            )
        })?;
        Ok(self.ensure_type_base(kind))
    }

    fn ensure_type_base(&self, kind: &ObjectType) -> BaseOutcome {
        let path = kind.base.clone();
        if let Err(error) = self.check_write(Path::new(&path)) {
            return BaseOutcome::Failed {
                path,
                message: error.to_string(),
            };
        }
        let planned = plan_type_base(kind);
        match self.read_base_file(&path) {
            Ok(Some(current)) if current == planned.as_bytes() => BaseOutcome::Unchanged { path },
            Ok(Some(_)) => BaseOutcome::Modified { path },
            Ok(None) => self.create_base(&path, planned.as_bytes()),
            Err(error) => BaseOutcome::Failed {
                path,
                message: error.to_string(),
            },
        }
    }

    pub(crate) fn create_base(&self, path: &str, bytes: &[u8]) -> BaseOutcome {
        let text = String::from_utf8_lossy(bytes).into_owned();
        let revision = Note::from_source(text.clone()).revision().to_string();
        let write = || -> Result<(), VaultError> {
            let (directory, name) = self.movable_location(Path::new(path))?;
            crate::staging::StagedFile::commit_created(&directory, name, "base", bytes)?;
            crate::durable::sync_directory_after(&directory, "created_base_directory")?;
            Ok(())
        };
        let outcome = self.audited(
            PlannedWrite {
                kind: "create_base",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: Note::from_source(text).revision(),
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: None,
            },
            write,
            |_| None,
        );
        match outcome {
            Ok(()) => BaseOutcome::Created {
                path: path.into(),
                revision,
            },
            Err(error) if error.code() == "note_exists" => match self.read_base_file(path) {
                Ok(Some(current)) if current == bytes => {
                    BaseOutcome::Unchanged { path: path.into() }
                }
                _ => BaseOutcome::Modified { path: path.into() },
            },
            Err(error) => BaseOutcome::Failed {
                path: path.into(),
                message: error.to_string(),
            },
        }
    }
}

/// The created note's path and revision, or the rejected item's reason.
fn object_from_batch(result: BatchResult) -> Result<(String, String), VaultError> {
    let Some(item) = result.items.into_iter().next() else {
        return Err(object_error(
            "object_create_failed",
            "the batch returned no item",
        ));
    };
    let path = item.path.clone();
    match item.outcome {
        BatchOutcome::Applied { revision, .. } => Ok((path, revision)),
        BatchOutcome::Rejected {
            reason,
            related_path,
            ..
        } => {
            // A file at the planned path is `exists`; `equivalent_exists` is
            // for the same name somewhere else, or a case/Unicode variant.
            let code = if reason == "equivalent_exists"
                && related_path.as_deref() == Some(path.as_str())
            {
                "exists"
            } else {
                batch_code(&reason)
            };
            let mut error = object_error(code, format!("the object was not created: {reason}"));
            if let VaultError::Object {
                related_path: slot, ..
            } = &mut error
            {
                *slot = related_path;
            }
            Err(error)
        }
        BatchOutcome::Skipped { reason, .. } => Err(object_error(
            "object_create_failed",
            format!("the object was not created: {reason}"),
        )),
    }
}
