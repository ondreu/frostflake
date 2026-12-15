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
    io::{self, Read, Write},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions;
use cap_tempfile::TempDir;
use pkm_core::Note;
use pkm_objects::{ObjectTemplate, ObjectType, TypeSet, plan_object, plan_type_base};
use serde::Serialize;

use crate::{
    Vault, VaultError,
    audit::PlannedWrite,
    batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, BatchResult},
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
        .map_err(|error| object_error(error.code(), error.to_string()))?;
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

    fn create_base(&self, path: &str, bytes: &[u8]) -> BaseOutcome {
        let text = String::from_utf8_lossy(bytes).into_owned();
        let revision = Note::from_source(text.clone()).revision().to_string();
        let write = || -> Result<(), VaultError> {
            let (directory, name) = self.movable_location(Path::new(path))?;
            let temp = TempDir::new_in(&directory)?;
            let mut file = temp.create("base")?;
            file.write_all(bytes)?;
            crate::durable::sync_file(&file, "created_base")?;
            drop(file);
            temp.hard_link("base", &directory, name)?;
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
