//! Objects: notes created from a vault's object types, and their bases.
//!
//! A type's definition lives in its template file in the vault's templates
//! folder. Plain frontmatter names the type and holds its properties (a
//! preset is the value, a variable an empty value); a tiny `frostflake:`
//! block carries only what frontmatter cannot say — plural, icon, link
//! targets. Property kinds are vault-wide in `.obsidian/types.json`.
//! Creating an object reads the type and its template note, plans the note
//! with `pkm-objects` (definition keys never reach the note), and writes it
//! through the batch path. The type's base is a real `.base` file beside its
//! folder, created with the type; a hand-edited base is never overwritten.

use std::{
    collections::BTreeMap,
    io::{self, Read, Write},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions;
use pkm_core::conventions::templates_from_configs;
use pkm_core::{EditError, Note, Revision};
use pkm_objects::{
    ObjectError, ObjectTemplate, ObjectType, PropertyKind, PropertyKindMismatch, TypeSet,
    derived_base, generated_template, plan_object, plan_type_base, plural_of,
    property_kind_from_registry, replan_type_base, sync_template,
};
use serde::Serialize;
use serde_json::{Map, Value as Json};

use crate::{
    Vault, VaultError,
    audit::PlannedWrite,
    batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, BatchResult},
    rename::rename_no_replace,
};

pub(crate) use pkm_objects::schema::{property_kind_registry_word, set_property_type_text};

/// The vault-wide property-type registry in Obsidian's own format.
pub const PROPERTY_TYPES_PATH: &str = ".obsidian/types.json";

/// The most one template or registry file may be; both are hand-sized.
pub(crate) const MAX_BYTES: u64 = 1 << 20;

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
    /// Where the template's `{{cursor}}` was, in bytes from the start.
    pub cursor_byte: Option<usize>,
}

pub(crate) fn object_error(code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::Object {
        code,
        message: message.into(),
        related_path: None,
        detail: None,
    }
}

pub(crate) fn object_kind_error(error: PropertyKindMismatch) -> VaultError {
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
        "exists" | "case_collision" => "exists",
        "equivalent_folder_exists" => "equivalent_folder_exists",
        "out_of_scope" => "out_of_scope",
        "not_a_note" => "unsafe_path",
        _ => "object_create_failed",
    }
}

impl Vault {
    /// Reads the notebook kind without following symlinks or creating files.
    pub fn notebook_kind(&self) -> Result<pkm_objects::notebook::NotebookKind, VaultError> {
        use pkm_objects::notebook::{NOTEBOOK_PATH, NotebookKind};
        let marker = self.read_vault_file(NOTEBOOK_PATH, 4096)?;
        NotebookKind::from_marker(marker.as_deref())
            .map_err(|error| object_error("invalid_notebook", error.to_string()))
    }

    /// The vault's templates folder from its own Obsidian config (core
    /// Templates, then Templater), else `Templates`.
    pub fn templates_folder(&self) -> String {
        let core = self
            .read_vault_file(".obsidian/templates.json", 64 * 1024)
            .ok()
            .flatten()
            .and_then(|bytes| String::from_utf8(bytes).ok());
        let templater = self
            .read_vault_file(".obsidian/plugins/templater-obsidian/data.json", 64 * 1024)
            .ok()
            .flatten()
            .and_then(|bytes| String::from_utf8(bytes).ok());
        templates_from_configs(core.as_deref(), templater.as_deref())
            .map(|folder| folder.trim_end_matches('/').to_owned())
            .unwrap_or_else(|| "Templates".to_owned())
    }

    /// The conventional template path for a type name.
    pub fn conventional_template_path(&self, type_name: &str) -> String {
        let folder = self.templates_folder();
        if folder.is_empty() {
            format!("{type_name}.md")
        } else {
            format!("{folder}/{type_name}.md")
        }
    }

    /// Every definition template in the templates folder: `(path, source)`.
    pub(crate) fn definition_templates(&self) -> Vec<(String, String)> {
        let mut out = self.template_notes();
        out.retain(|(_, text)| pkm_objects::has_definition(text));
        out
    }

    /// Every note directly in the templates folder: `(path, source)`.
    fn template_notes(&self) -> Vec<(String, String)> {
        let folder = self.templates_folder();
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let mut out = Vec::new();
        for path in self.all_note_paths() {
            if !path.starts_with(&prefix) || path[prefix.len()..].contains('/') {
                continue;
            }
            if let Ok(Some(bytes)) = self.read_vault_file(&path, MAX_BYTES)
                && let Ok(text) = String::from_utf8(bytes)
            {
                out.push((path, text));
            }
        }
        out.sort();
        out
    }

    /// The vault's object types from their template definitions, validated
    /// as one set. A vault without definitions declares no types.
    pub fn object_types(&self) -> Result<TypeSet, VaultError> {
        let notebook = self.notebook_kind()?;
        let templates = self.template_notes();
        let registry = self.property_types().unwrap_or_default();
        let mut types = Vec::new();
        for (path, source) in &templates {
            let Some(definition) = pkm_objects::definition_of(source) else {
                continue;
            };
            let (_, body, _) = split_frontmatter(source).unwrap_or_default();
            let mut kind = definition
                .into_type(path, &[])
                .map_err(|message| object_error("invalid_type", message))?;
            kind.template_body = Some(body);
            if notebook == pkm_objects::notebook::NotebookKind::Objects {
                kind.folder.clone_from(&kind.plural);
                kind.base = notebook.type_base(&kind);
            }
            // Kinds come vault-wide: an explicit registry entry wins;
            // otherwise a variable's kind is inferred from that key's values
            // in other notes. Presets already carry their own value, so only
            // unregistered variables infer.
            for property in &mut kind.properties {
                if property.kind == PropertyKind::Link {
                    continue;
                }
                if let Some(word) = registry.get(&property.key).and_then(Json::as_str) {
                    property.take_kind(property_kind_from_registry(word));
                } else if property.default.is_none()
                    && let Some(word) = self.infer_property_type(&property.key)
                {
                    property.take_kind(property_kind_from_registry(word));
                }
                property.drop_unfit_hints();
            }
            (kind.templates, kind.default_template) = pkm_objects::further_templates(
                templates
                    .iter()
                    .map(|(path, source)| (path.as_str(), source.as_str())),
                &kind.name,
            );
            if kind.view.columns.is_empty() {
                kind.view.columns = kind
                    .properties
                    .iter()
                    .map(|property| property.key.clone())
                    .collect();
            }
            types.push(kind);
        }
        validate_type_set(&types)?;
        Ok(TypeSet { version: 1, types })
    }

    /// The body's text of one definition template, for editing flows.
    pub fn type_definition(
        &self,
        type_name: &str,
    ) -> Result<Option<(ObjectType, String, String)>, VaultError> {
        let set = self.object_types()?;
        let Some(kind) = set.get(type_name) else {
            return Ok(None);
        };
        let (text, revision) = self.type_template_file(&kind.template)?;
        Ok(Some((kind.clone(), text, revision)))
    }

    /// The raw text and revision of a definition template.
    pub fn type_template_file(&self, path: &str) -> Result<(String, String), VaultError> {
        let Some(bytes) = self.read_vault_file(path, MAX_BYTES)? else {
            return Err(object_error(
                "missing_template",
                format!("the template {path:?} is not in this vault"),
            ));
        };
        let text = String::from_utf8(bytes)
            .map_err(|_| object_error("invalid_template", "the template is not UTF-8 text"))?;
        let revision = Note::from_source(text.clone()).revision().to_string();
        Ok((text, revision))
    }

    /// Creates a type: derives what the name leaves open, validates the
    /// whole set, then writes the generated template (created only when
    /// missing) and the type's base (created only when missing; a
    /// hand-edited base is reported, never overwritten). `dry_run` writes
    /// nothing and previews the paths.
    pub fn create_type(
        &self,
        mut kind: ObjectType,
        dry_run: bool,
    ) -> Result<TypeReceipt, VaultError> {
        if kind.template.is_empty() {
            kind.template = self.conventional_template_path(&kind.name);
        }
        if kind.plural.is_empty() {
            kind.plural = plural_of(&kind.name);
        }
        if kind.folder.is_empty() {
            kind.folder = kind.plural.clone();
        }
        let notebook = self.notebook_kind()?;
        if notebook == pkm_objects::notebook::NotebookKind::Objects {
            kind.folder.clone_from(&kind.plural);
            kind.base = notebook.type_base(&kind);
        } else if kind.base.is_empty() {
            kind.base = derived_base(&kind);
        }
        let mut types: Vec<ObjectType> = self
            .object_types()
            .map(|set| set.types().to_vec())
            .unwrap_or_default();
        if types.iter().any(|value| value.name == kind.name) {
            return Err(object_error(
                "invalid_type",
                format!("a type called {:?} already exists", kind.name),
            ));
        }
        // First define: work out the vault-wide types this definition would
        // add, then apply them in memory. Nothing is written until the whole
        // type set has been validated, and a dry run writes nothing at all.
        let mut updates = Vec::new();
        if !dry_run {
            updates = self.inferred_type_updates(&kind)?;
            let registry = self.property_types()?;
            for property in &mut kind.properties {
                if property.kind == PropertyKind::Link {
                    continue;
                }
                let word = registry
                    .get(&property.key)
                    .and_then(Json::as_str)
                    .or_else(|| {
                        let (_, word) = updates.iter().find(|(key, _)| *key == property.key)?;
                        Some(word)
                    });
                if let Some(word) = word {
                    property.take_kind(property_kind_from_registry(word));
                }
            }
        }
        types.push(kind.clone());
        let body = kind.template_body.clone();
        let parsed = validate_type_set(&types)?;
        let mut kind = parsed.get(&kind.name).unwrap().clone();
        if kind.template_body.is_none() {
            kind.template_body = body;
        }
        let mut receipt = TypeReceipt {
            name: kind.name.clone(),
            template_path: kind.template.clone(),
            template: "created".into(),
            base: kind.base.clone(),
            notes_updated: 0,
            notes_skipped: Vec::new(),
            warnings: Vec::new(),
        };
        if dry_run {
            receipt.template = "would_create".into();
            return Ok(receipt);
        }
        for (key, word) in &updates {
            let revision = self.property_types_revision()?;
            if let Err(error) = self.set_property_type(key, Some(word), revision.as_deref()) {
                receipt
                    .warnings
                    .push(format!("{key}: its type could not be recorded ({error})"));
            }
        }
        self.check_write(Path::new(&kind.template))?;
        let text = generated_template(&kind);
        receipt.template = self.write_template_text(&kind.template, &text, None)?;
        match ensure_base_file(self, &kind) {
            BaseOutcome::Modified { .. } => receipt.warnings.push(format!(
                "the base {} was edited by hand, so it was left as it is",
                kind.base
            )),
            BaseOutcome::Failed { message, .. } => receipt
                .warnings
                .push(format!("the base could not be written: {message}")),
            _ => {}
        }
        Ok(receipt)
    }

    /// Updates a type: regenerates its template in step with the new
    /// definition (added properties appear, renamed follow, hand edits
    /// preserved) and updates the base columns. Revision-checked.
    pub fn update_type(
        &self,
        original_name: &str,
        mut next: ObjectType,
        expected_revision: &str,
        dry_run: bool,
    ) -> Result<TypeReceipt, VaultError> {
        let set = self.object_types()?;
        let Some(before) = set.get(original_name).cloned() else {
            return Err(object_error(
                "unknown_type",
                format!("no object type is called {original_name:?}"),
            ));
        };
        let (text, revision) = self.type_template_file(&before.template)?;
        if revision != expected_revision {
            return Err(conflict_error(&before.template));
        }
        if next.template.is_empty() {
            next.template = before.template.clone();
        }
        if next.plural.is_empty() {
            next.plural = before.plural.clone();
        }
        if next.folder.is_empty() {
            next.folder = before.folder.clone();
        }
        if next.base.is_empty() {
            next.base = before.base.clone();
        }
        if next.template_body.is_none() {
            next.template_body = before.template_body.clone();
        }
        let mut types: Vec<ObjectType> = set
            .types()
            .iter()
            .filter(|value| value.name != original_name)
            .cloned()
            .collect();
        // A caller that lists the properties without saying who keeps the
        // dates does not take them away from the app.
        for property in &mut next.properties {
            property.auto |= property.kind == PropertyKind::Date
                && pkm_objects::dates::keeps(&before, &property.key);
        }
        types.push(next.clone());
        validate_type_set(&types)?;
        let receipt = TypeReceipt {
            name: next.name.clone(),
            template_path: next.template.clone(),
            template: if dry_run {
                "would_update".into()
            } else {
                "updated".into()
            },
            base: next.base.clone(),
            notes_updated: 0,
            notes_skipped: Vec::new(),
            warnings: Vec::new(),
        };
        if dry_run {
            return Ok(receipt);
        }
        let synced = sync_template(&text, &before, &next);
        self.write_template_text(&next.template, &synced, Some(expected_revision))?;
        sync_base_columns(self, &before, &next);
        Ok(receipt)
    }

    /// Previews a rename: the exact notes carrying the old `type:`.
    pub fn preview_rename_type(&self, from: &str, to: &str) -> Result<RenamePreview, VaultError> {
        let set = self.object_types()?;
        let Some(before) = set.get(from) else {
            return Err(object_error(
                "unknown_type",
                format!("no object type is called {from:?}"),
            ));
        };
        let notes = self.notes_with_type(from);
        let notebook = self.notebook_kind()?;
        let base_path = if notebook == pkm_objects::notebook::NotebookKind::Objects {
            notebook.file_path(&format!("{}.base", plural_of(to)), None)
        } else if before.base == derived_base(before) {
            let folder = if before.folder == before.plural {
                plural_of(to)
            } else {
                before.folder.clone()
            };
            if folder.is_empty() {
                format!("{to}.base")
            } else {
                format!("{folder}/{to}.base")
            }
        } else {
            before.base.clone()
        };
        Ok(RenamePreview {
            from: from.to_owned(),
            to: to.to_owned(),
            note_count: notes.len(),
            notes,
            base_path,
        })
    }

    /// Renames a type: notes' `type:` fields in revision-checked batches,
    /// the folder followed by batch moves with link updates when it was the
    /// plural, the new template at its conventional path (the old file
    /// stays), link targets in other definitions following, and the base
    /// filter updated (regenerated when generated, filter-patched when
    /// hand-edited). Notes that changed meanwhile are skipped and reported.
    pub fn rename_type(
        &self,
        from: &str,
        to: &str,
        expected_revision: &str,
        batch_id: &str,
        dry_run: bool,
    ) -> Result<TypeReceipt, VaultError> {
        let set = self.object_types()?;
        let Some(before) = set.get(from).cloned() else {
            return Err(object_error(
                "unknown_type",
                format!("no object type is called {from:?}"),
            ));
        };
        let (text, revision) = self.type_template_file(&before.template)?;
        if revision != expected_revision {
            return Err(conflict_error(&before.template));
        }
        let preview = self.preview_rename_type(from, to)?;
        let mut next = before.clone();
        next.name = to.to_owned();
        next.plural = plural_of(to);
        if before.folder == before.plural {
            next.folder = next.plural.clone();
        }
        // An object notebook has no use for the old definition: left behind it
        // would stay in the list as an empty type of the old name.
        let in_place = self.notebook_kind()? == pkm_objects::notebook::NotebookKind::Objects;
        next.template = if !in_place && before.template == self.conventional_template_path(from) {
            self.conventional_template_path(to)
        } else {
            before.template.clone()
        };
        next.base = preview.base_path.clone();
        let mut types: Vec<ObjectType> = set
            .types()
            .iter()
            .map(|value| {
                if value.name == from {
                    next.clone()
                } else {
                    let mut kind = value.clone();
                    for property in &mut kind.properties {
                        if property.kind == PropertyKind::Link
                            && property.target.as_deref() == Some(from)
                        {
                            property.target = Some(to.to_owned());
                        }
                    }
                    kind
                }
            })
            .collect();
        validate_type_set(&types)?;
        types.retain(|value| value.name != from || value.name == to);
        let mut receipt = TypeReceipt {
            name: to.to_owned(),
            template_path: next.template.clone(),
            template: if dry_run {
                "would_rename".into()
            } else {
                "renamed".into()
            },
            base: next.base.clone(),
            notes_updated: 0,
            notes_skipped: Vec::new(),
            warnings: Vec::new(),
        };
        if dry_run {
            receipt.notes_updated = preview.note_count;
            return Ok(receipt);
        }
        let synced = sync_template(&text, &before, &next);
        // Notes' type: fields in one batch.
        let mut items = Vec::new();
        for (index, path) in preview.notes.iter().enumerate() {
            let Ok(note) = self.read_note(path) else {
                receipt.notes_skipped.push(format!("{path}: unreadable"));
                continue;
            };
            let mut set_map = Map::new();
            set_map.insert("type".into(), Json::String(to.to_owned()));
            items.push(BatchItem {
                item_id: format!("type-{index}"),
                path: path.clone(),
                operation: BatchOperation::SetFrontmatter {
                    expected_revision: note.revision().to_string(),
                    set: set_map,
                    remove: Vec::new(),
                },
            });
        }
        if !items.is_empty() && self.can_batch() {
            for (part, items) in items.chunks(crate::batch::MOST_ITEMS).enumerate() {
                let request = BatchRequest {
                    batch_id: if part == 0 {
                        batch_id.to_owned()
                    } else {
                        format!("{batch_id}-{part}")
                    },
                    items: items.to_vec(),
                    reason: Some(format!("rename the {from} type to {to}")),
                    now: None,
                    time_zone: None,
                };
                let result = match self.apply_batch(request) {
                    Ok(result) => result,
                    // Nothing has changed yet.
                    Err(error) if part == 0 => return Err(error),
                    // Some notes have the new name already, so the type gets it too.
                    Err(error) => {
                        for item in items {
                            receipt
                                .notes_skipped
                                .push(format!("{}: {error}", item.path));
                        }
                        continue;
                    }
                };
                for item in result.items {
                    match item.outcome {
                        BatchOutcome::Applied { .. } => receipt.notes_updated += 1,
                        BatchOutcome::Skipped { reason, .. }
                        | BatchOutcome::Rejected { reason, .. } => receipt
                            .notes_skipped
                            .push(format!("{}: {reason}", item.path)),
                    }
                }
            }
        }
        // Folder move (plural folder only): a direct move under the save
        // lock, with the same link rewrites a batch move plans. A batch
        // move is refused in a recovery session (MoveUnavailable) and is
        // unavailable without batch state, while the desktop session that
        // renames types runs in exactly that recovery shape; the direct
        // move works in every session and stays revision-checked.
        if before.folder == before.plural && next.folder != before.folder {
            for path in preview.notes.clone() {
                let Some((folder, name)) = path.rsplit_once("/") else {
                    continue;
                };
                if folder != before.folder {
                    continue;
                }
                let target = format!("{}/{name}", next.folder);
                if self
                    .read_vault_file(&target, MAX_BYTES)
                    .ok()
                    .flatten()
                    .is_some()
                {
                    receipt
                        .notes_skipped
                        .push(format!("{path}: a note already stands at {target}"));
                    continue;
                }
                if ensure_parent_dir(self, &format!("{target}.keep")).is_err() {
                    receipt
                        .notes_skipped
                        .push(format!("{path}: the new folder could not be created"));
                    continue;
                }
                match self.move_note_direct(&path, &target, batch_id) {
                    Ok(left) => receipt.warnings.extend(left.into_iter().map(|place| {
                        let owner = pkm_core::companion::companion_owner(&place);
                        let place = owner.unwrap_or(place);
                        format!("a link to {target} in {place} could not be updated")
                    })),
                    Err(error) => receipt.notes_skipped.push(format!("{path}: {error}")),
                }
            }
        }
        // Template at the new conventional path; the old file stays.
        if next.template != before.template {
            self.write_template_text(&next.template, &synced, None)?;
        } else {
            self.write_template_text(&next.template, &synced, Some(expected_revision))?;
        }
        // Other definitions whose links pointed at the old name follow.
        for value in set.types() {
            if value.name == from {
                continue;
            }
            if !value.properties.iter().any(|property| {
                property.kind == PropertyKind::Link && property.target.as_deref() == Some(from)
            }) {
                continue;
            }
            let mut linked = value.clone();
            for property in &mut linked.properties {
                if property.kind == PropertyKind::Link && property.target.as_deref() == Some(from) {
                    property.target = Some(to.to_owned());
                }
            }
            if let Ok((linked_text, linked_revision)) = self.type_template_file(&value.template) {
                let linked_synced = sync_template(&linked_text, value, &linked);
                let _ = self.write_template_text(
                    &value.template,
                    &linked_synced,
                    Some(&linked_revision),
                );
            }
        }
        // Base filter.
        sync_base_after_rename(self, &before, &next);
        Ok(receipt)
    }

    /// Moves one note to its renamed folder without the batch journal:
    /// plans the move (links included) with the same planner a batch
    /// uses, then renames under the save lock and applies each link
    /// update revision-checked. Works in plain, batch, and recovery
    /// sessions alike, where a batch move would be refused or fail. Returns
    /// the files with a link that could not follow.
    fn move_note_direct(
        &self,
        path: &str,
        target: &str,
        batch_id: &str,
    ) -> Result<Vec<String>, VaultError> {
        let note = self.read_note(path)?;
        let expected = note.revision().to_string();
        let item = BatchItem {
            item_id: "move".into(),
            path: path.to_owned(),
            operation: BatchOperation::Move {
                expected_revision: expected.clone(),
                new_path: target.to_owned(),
                link_updates: Vec::new(),
            },
        };
        let read = |p: &Path| self.read_note(p);
        let planned = self
            .plan_move(&item, &expected, target, &read)
            .map_err(|outcome| match outcome {
                BatchOutcome::Rejected { reason, .. } => VaultError::Io(io::Error::other(format!(
                    "move of {path} refused: {reason}"
                ))),
                BatchOutcome::Skipped { reason, .. } => VaultError::Io(io::Error::other(format!(
                    "move of {path} skipped: {reason}"
                ))),
                BatchOutcome::Applied { .. } => {
                    VaultError::Io(io::Error::other(format!("move of {path} was not planned")))
                }
            })?;
        let batch = (batch_id.to_owned(), "move".to_owned());
        let reason = Some("move notes with the renamed type");
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let (from_dir, from_name) = self.movable_location(Path::new(path))?;
        let (to_dir, to_name) = self.movable_location(Path::new(target))?;
        self.audited(
            PlannedWrite {
                kind: "move",
                batch: Some((&batch.0, &batch.1)),
                path,
                new_path: Some(target),
                base: Some(planned.base),
                planned: planned.base,
                start: 0,
                end: 0,
                inserted: 0,
                reason,
            },
            || {
                let (current, _) = crate::load_note(&from_dir, from_name)?;
                if current.revision() != planned.base {
                    return Err(EditError::StaleRevision {
                        actual: current.revision(),
                    }
                    .into());
                }
                rename_no_replace(&from_dir, from_name, &to_dir, to_name)?;
                crate::durable::sync_directory_after(&from_dir, "move_directories")?;
                crate::durable::sync_directory_after(&to_dir, "move_directories")?;
                Ok::<(), VaultError>(())
            },
            |_| None,
        )?;
        crate::crash_point("move_renamed");
        let mut grouped: BTreeMap<&str, Vec<&crate::moves::LinkUpdate>> = BTreeMap::new();
        for update in &planned.updates {
            grouped
                .entry(update.path.as_str())
                .or_default()
                .push(update);
        }
        // The note has moved whatever happens here, so one that changed
        // meanwhile is named and the others still follow.
        let mut left = planned.unwritten;
        for (link_path, updates) in grouped {
            match self.apply_link_updates(
                link_path,
                &updates,
                Some((&batch.0, &batch.1)),
                reason,
                "link_update",
            ) {
                Ok(()) => {}
                Err(error) if error.is_sync_failed() => return Err(error),
                Err(_) if left.iter().any(|path| path == link_path) => {}
                Err(_) => left.push(link_path.to_owned()),
            }
            crate::crash_point("move_link_updated");
        }
        if let Some((base, text)) = &planned.pinned {
            self.apply_pinned_update(*base, text, (&batch.0, &batch.1), reason)?;
        }
        Ok(left)
    }

    /// Removes a type: deletes its template when it is still exactly the
    /// generated one; notes and base stay untouched. Reports how many
    /// notes carry the type.
    pub fn remove_type(
        &self,
        name: &str,
        expected_revision: &str,
        dry_run: bool,
    ) -> Result<TypeReceipt, VaultError> {
        let set = self.object_types()?;
        let Some(before) = set.get(name).cloned() else {
            return Err(object_error(
                "unknown_type",
                format!("no object type is called {name:?}"),
            ));
        };
        if set.types().iter().any(|value| {
            value.name != name
                && value.properties.iter().any(|property| {
                    property.kind == PropertyKind::Link && property.target.as_deref() == Some(name)
                })
        }) {
            return Err(object_error(
                "invalid_type",
                format!("another type still links to {name:?}; change those links first"),
            ));
        }
        let (text, revision) = self.type_template_file(&before.template)?;
        if revision != expected_revision {
            return Err(conflict_error(&before.template));
        }
        let notes = self.notes_with_type(name);
        let mut receipt = TypeReceipt {
            name: name.to_owned(),
            template_path: before.template.clone(),
            template: "removed".into(),
            base: before.base.clone(),
            notes_updated: notes.len(),
            notes_skipped: Vec::new(),
            warnings: Vec::new(),
        };
        if dry_run {
            receipt.template = "would_remove".into();
            return Ok(receipt);
        }
        if text == generated_template(&before) {
            self.delete_vault_file(&before.template)?;
        } else {
            receipt.template = "kept".into();
            receipt
                .warnings
                .push("the template was edited by hand, so it was kept".into());
        }
        Ok(receipt)
    }

    /// The notes carrying `type_name`, by their frontmatter `type:`.
    pub fn notes_with_type(&self, type_name: &str) -> Vec<String> {
        let template_path = self
            .object_types()
            .ok()
            .and_then(|set| set.get(type_name).map(|kind| kind.template.clone()));
        let mut out = Vec::new();
        for path in self.all_note_paths() {
            if let Ok(Some(bytes)) = self.read_vault_file(&path, MAX_BYTES)
                && let Ok(source) = String::from_utf8(bytes)
                && let Some(block) = pkm_retrieval::metadata::frontmatter(&source)
                && let Some(values) = block.value
                && values.get("type").and_then(Json::as_str) == Some(type_name)
                && template_path.as_deref() != Some(path.as_str())
            {
                out.push(path);
            }
        }
        out.sort();
        out
    }

    /// Turns a detected candidate into a type in one step.
    pub fn adopt_candidate(
        &self,
        candidate_name: &str,
        folder: &str,
        dry_run: bool,
    ) -> Result<TypeReceipt, VaultError> {
        let found = self.detect_conventions();
        let Some(candidate) = found
            .object_candidates
            .iter()
            .find(|value| value.name == candidate_name && value.folder == folder)
        else {
            return Err(object_error(
                "unknown_type",
                format!("no detected candidate called {candidate_name:?} in {folder:?}"),
            ));
        };
        let mut kind = ObjectType {
            name: candidate.name.clone(),
            icon: "file".into(),
            // The detected folder IS this type's plural: a compact definition
            // can only say the folder, so adopting keeps the folder the notes
            // already use instead of inventing a plural from the type name.
            plural: folder.to_owned(),
            folder: folder.to_owned(),
            file_name: "{{title}}".into(),
            template: String::new(),
            base: String::new(),
            properties: candidate
                .common_properties
                .iter()
                .filter(|property| property.name != "type" && property.name != "category")
                .map(|property| pkm_objects::Property {
                    key: property.name.clone(),
                    kind: match property.kind.as_str() {
                        "number" => PropertyKind::Number,
                        "date" => PropertyKind::Date,
                        "checkbox" => PropertyKind::Checkbox,
                        "list" => PropertyKind::List,
                        _ => PropertyKind::Text,
                    },
                    target: None,
                    default: None,
                    ..Default::default()
                })
                .collect(),
            view: Default::default(),
            template_body: None,
            ..Default::default()
        };
        if kind.folder.is_empty() {
            kind.folder = kind.plural.clone();
        }
        kind.base = derived_base(&kind);
        kind.template = self.conventional_template_path(&kind.name);
        self.create_type(kind, dry_run)
    }

    /// The vault-wide property types from `.obsidian/types.json`.
    pub fn property_types(&self) -> Result<Map<String, Json>, VaultError> {
        let Some(bytes) = self.read_vault_file(PROPERTY_TYPES_PATH, MAX_BYTES)? else {
            return Ok(Map::new());
        };
        let text = String::from_utf8(bytes)
            .map_err(|_| object_error("invalid_json", ".obsidian/types.json is not UTF-8 text"))?;
        parse_property_types(&text)
    }

    /// Infers a property's type from the values of that key in existing
    /// notes, without writing anything. Templates are skipped: their values
    /// are definitions, not object data. A key no note carries has no type.
    /// Priority follows Obsidian's shape check: list, number, checkbox,
    /// date, datetime, else text.
    pub fn infer_property_type(&self, property: &str) -> Option<&'static str> {
        let folder = self.templates_folder();
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let mut seen = false;
        let (mut list, mut number, mut checkbox, mut date, mut datetime) =
            (false, false, false, false, false);
        for path in self.all_note_paths() {
            if !prefix.is_empty() && path.starts_with(&prefix) {
                continue;
            }
            let Ok(Some(bytes)) = self.read_vault_file(&path, MAX_BYTES) else {
                continue;
            };
            let Ok(source) = String::from_utf8(bytes) else {
                continue;
            };
            let Some(block) = pkm_retrieval::metadata::frontmatter(&source) else {
                continue;
            };
            let Some(value) = block.value.and_then(|values| values.get(property).cloned()) else {
                continue;
            };
            match &value {
                Json::Null => continue,
                Json::Array(_) => list = true,
                Json::Number(_) => number = true,
                Json::Bool(_) => checkbox = true,
                Json::String(text) => {
                    let trimmed = text.trim();
                    if trimmed.parse::<f64>().is_ok() {
                        number = true;
                    } else if matches!(trimmed.to_ascii_lowercase().as_str(), "true" | "false") {
                        checkbox = true;
                    } else if value_fits_kind(&value, "date") {
                        date = true;
                    } else if value_fits_kind(&value, "datetime") {
                        datetime = true;
                    }
                }
                _ => {}
            }
            seen = true;
        }
        if !seen {
            return None;
        }
        if list {
            Some("list")
        } else if number {
            Some("number")
        } else if checkbox {
            Some("checkbox")
        } else if date {
            Some("date")
        } else if datetime {
            Some("datetime")
        } else {
            Some("text")
        }
    }

    /// Records an inferred type when the registry has no entry for `property`.
    /// Returns the new revision, or `None` when there was already an entry or
    /// no note to infer from. This is the property-edit half of first use;
    /// [`Vault::create_type`] calls it for every property of a new type.
    pub fn record_inferred_property_type(
        &self,
        property: &str,
    ) -> Result<Option<String>, VaultError> {
        if self.property_types()?.contains_key(property) {
            return Ok(None);
        }
        let Some(kind) = self.infer_property_type(property) else {
            return Ok(None);
        };
        let revision = self.property_types_revision()?;
        self.set_property_type(property, Some(kind), revision.as_deref())
            .map(Some)
    }

    /// The registry entries a new type would add, read-only. Inference uses
    /// existing notes, with the definition's declared kind as the fallback
    /// when no note holds the key. Link targets are not registry types.
    fn inferred_type_updates(
        &self,
        kind: &ObjectType,
    ) -> Result<Vec<(String, String)>, VaultError> {
        let registry = self.property_types()?;
        let mut updates = Vec::new();
        for property in &kind.properties {
            if property.kind == PropertyKind::Link || registry.contains_key(&property.key) {
                continue;
            }
            let inferred = self
                .infer_property_type(&property.key)
                .map(str::to_owned)
                .unwrap_or_else(|| property.registry_word().to_owned());
            updates.push((property.key.clone(), inferred));
        }
        Ok(updates)
    }

    /// Sets (or clears) one vault-wide property type, preserving every
    /// other key. Revision-checked; returns the new revision.
    pub fn set_property_type(
        &self,
        property: &str,
        kind: Option<&str>,
        expected_revision: Option<&str>,
    ) -> Result<String, VaultError> {
        check_property_type_kind(kind)?;
        let (text, revision) = match self.read_vault_file(PROPERTY_TYPES_PATH, MAX_BYTES)? {
            Some(bytes) => {
                let text = String::from_utf8(bytes).map_err(|_| {
                    object_error("invalid_json", ".obsidian/types.json is not UTF-8 text")
                })?;
                let revision = Note::from_source(text.clone()).revision().to_string();
                (Some(text), Some(revision))
            }
            None => (None, None),
        };
        match (expected_revision, &revision) {
            (None, None) => {}
            (Some(expected), Some(actual)) if expected == actual.as_str() => {}
            _ => return Err(conflict_error(PROPERTY_TYPES_PATH)),
        }
        // A malformed or non-object registry is reported, never silently
        // replaced by a one-entry object.
        if let Some(text) = &text {
            let _ = parse_property_types(text)?;
        }
        let next = set_property_type_text(text.as_deref(), property, kind);
        self.check_write(Path::new(PROPERTY_TYPES_PATH))?;
        self.write_hidden_text(PROPERTY_TYPES_PATH, &next, revision.as_deref())
    }

    /// The revision of `.obsidian/types.json`, or None when missing.
    pub fn property_types_revision(&self) -> Result<Option<String>, VaultError> {
        match self.read_vault_file(PROPERTY_TYPES_PATH, MAX_BYTES)? {
            Some(bytes) => Ok(Some(
                Note::from_source(String::from_utf8_lossy(&bytes).into_owned())
                    .revision()
                    .to_string(),
            )),
            None => Ok(None),
        }
    }

    /// The notes whose value for `property` does not fit `kind`.
    pub fn property_type_mismatches(&self, property: &str, kind: &str) -> Vec<String> {
        let mut out = Vec::new();
        for path in self.all_note_paths() {
            if let Ok(Some(bytes)) = self.read_vault_file(&path, MAX_BYTES)
                && let Ok(source) = String::from_utf8(bytes)
                && let Some(block) = pkm_retrieval::metadata::frontmatter(&source)
                && let Some(values) = block.value
                && let Some(value) = values.get(property)
                // A property nobody filled in is of no wrong kind.
                && !value.is_null()
                && !value_fits_kind(value, kind)
                // A day and a moment stand for each other.
                && !(matches!(kind, "date" | "datetime")
                    && (value_fits_kind(value, "date") || value_fits_kind(value, "datetime")))
            {
                out.push(path);
            }
        }
        out.sort();
        out
    }

    /// Sentences naming object properties whose declared kind disagrees
    /// with the vault-wide registry.
    pub fn property_type_conflicts(&self) -> Vec<String> {
        let Ok(registry) = self.property_types() else {
            return Vec::new();
        };
        let Ok(set) = self.object_types() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for kind in set.types() {
            for property in &kind.properties {
                if property.kind == PropertyKind::Link {
                    continue;
                }
                if let Some(registered) = registry.get(&property.key).and_then(Json::as_str) {
                    let declared = property_kind_registry_word(property.value_kind());
                    let date = property.auto && matches!(registered, "date" | "datetime");
                    if registered != declared && !date {
                        out.push(format!(
                            "{}: declared as {} but the vault registry says {}",
                            property.key, declared, registered
                        ));
                    }
                }
            }
        }
        out
    }

    pub(crate) fn all_note_paths(&self) -> Vec<String> {
        let mut paths = Vec::new();
        let _ = crate::search::visit_notes(&self.root, "", &self.access, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        });
        paths
    }

    /// Writes a template file (created only when missing, or replaced at
    /// its revision). Returns `created` or `updated`.
    pub(crate) fn write_template_text(
        &self,
        path: &str,
        text: &str,
        expected_revision: Option<&str>,
    ) -> Result<String, VaultError> {
        self.check_write(Path::new(path))?;
        let current = self.read_vault_file(path, MAX_BYTES)?;
        match (current, expected_revision) {
            (None, _) => {
                self.create_file_bytes(path, text.as_bytes())?;
                Ok("created".into())
            }
            (Some(bytes), Some(expected)) => {
                let revision = Note::from_source(String::from_utf8_lossy(&bytes).into_owned())
                    .revision()
                    .to_string();
                if revision != expected {
                    return Err(conflict_error(path));
                }
                self.replace_file_bytes(path, text.as_bytes(), "template")?;
                Ok("updated".into())
            }
            (Some(_), None) => Err(object_error(
                "exists",
                format!("the file {path:?} already exists"),
            )),
        }
    }

    pub(crate) fn create_file_bytes(&self, path: &str, bytes: &[u8]) -> Result<(), VaultError> {
        self.keep_links(path)?;
        let (directory, name) = ensure_parent_dir(self, path)?;
        let revision = Note::from_source(String::from_utf8_lossy(bytes).into_owned()).revision();
        let write = || -> Result<(), VaultError> {
            crate::staging::StagedFile::commit_created(&directory, &name, bytes)?;
            crate::durable::sync_directory_after(&directory, "created_file_directory")?;
            Ok(())
        };
        self.audited(
            PlannedWrite {
                kind: "create_file",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: revision,
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: None,
            },
            write,
            |_| None,
        )
    }

    pub(crate) fn replace_file_bytes(
        &self,
        path: &str,
        bytes: &[u8],
        _stage: &str,
    ) -> Result<(), VaultError> {
        let (directory, name) = ensure_parent_dir(self, path)?;
        let revision = Note::from_source(String::from_utf8_lossy(bytes).into_owned()).revision();
        let write = || -> Result<(), VaultError> {
            let mut staged = crate::staging::StagedFile::new(&directory)?;
            staged.write_all(bytes)?;
            crate::durable::sync_file(staged.as_file(), "replaced_file")?;
            staged.replace(&name)?;
            crate::durable::sync_directory_after(&directory, "replaced_file_directory")?;
            Ok(())
        };
        self.audited(
            PlannedWrite {
                kind: "replace_file",
                batch: None,
                path,
                new_path: None,
                base: None,
                planned: revision,
                start: 0,
                end: 0,
                inserted: bytes.len(),
                reason: None,
            },
            write,
            |_| None,
        )
    }

    pub(crate) fn delete_vault_file(&self, path: &str) -> Result<(), VaultError> {
        self.check_write(Path::new(path))?;
        let (directory, name) = dir_and_name(self, path)?;
        directory.remove_file(name)?;
        crate::durable::sync_directory_after(&directory, "deleted_file_directory")?;
        Ok(())
    }

    pub(crate) fn write_hidden_text(
        &self,
        path: &str,
        text: &str,
        expected_revision: Option<&str>,
    ) -> Result<String, VaultError> {
        self.check_write(Path::new(path))?;
        let current = self.read_vault_file(path, MAX_BYTES)?;
        match (current, expected_revision) {
            (None, None) => {
                self.create_file_bytes(path, text.as_bytes())?;
            }
            (Some(bytes), Some(expected)) => {
                let revision = Note::from_source(String::from_utf8_lossy(&bytes).into_owned())
                    .revision()
                    .to_string();
                if revision != expected {
                    return Err(conflict_error(path));
                }
                self.replace_file_bytes(path, text.as_bytes(), "property_types")?;
            }
            _ => return Err(conflict_error(path)),
        }
        Ok(Note::from_source(text.to_owned()).revision().to_string())
    }

    pub(crate) fn read_base_bytes(&self, path: &str) -> Option<Vec<u8>> {
        self.read_vault_file(path, MAX_BYTES).ok().flatten()
    }

    /// Normalizes a frontmatter `set` against the note's declared object
    /// type, using the same core check as `create_object`.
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
            Err(_) => return Ok(set.clone()),
        };
        let Some(kind) = types.get(type_name) else {
            return Ok(set.clone());
        };
        let mut checked = Map::new();
        for (key, value) in set {
            let normalized = match kind.properties.iter().find(|property| property.key == *key) {
                Some(property) => pkm_objects::property_value(key, property.value_kind(), value)
                    .map_err(object_kind_error)?,
                None => value.clone(),
            };
            checked.insert(key.clone(), normalized);
        }
        Ok(checked)
    }

    /// Adds a further template to a type, starting as a copy of its own one.
    pub fn create_type_template(&self, type_name: &str, name: &str) -> Result<String, VaultError> {
        let set = self.object_types()?;
        let kind = set.get(type_name).ok_or_else(|| {
            object_error(
                "unknown_type",
                format!("no object type is called {type_name:?}"),
            )
        })?;
        let file = pkm_objects::template_file_name(name)
            .ok_or_else(|| object_error("empty_title", "the template needs a name"))?;
        let path = self.conventional_template_path(file.trim_end_matches(".md"));
        self.check_write(Path::new(&path))?;
        if let Some((_, code)) = self.case_collision(Path::new(&path), None)? {
            return Err(object_error(code, "a template with this name exists"));
        }
        let (source, _) = self.type_template_file(&kind.template)?;
        let text = pkm_objects::extra_template(&source)
            .map_err(|code| object_error(code, "the type's template could not be copied"))?;
        self.create_file_bytes(&path, text.as_bytes())?;
        Ok(path)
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
        self.create_object_from(batch_id, type_name, title, now, vars, None)
    }

    /// As [`Self::create_object`], from one of the type's further templates.
    pub fn create_object_from(
        &self,
        batch_id: &str,
        type_name: &str,
        title: &str,
        now: &str,
        vars: &BTreeMap<String, String>,
        template: Option<&str>,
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
        if template.is_some_and(|path| {
            path != kind.template && !kind.templates.iter().any(|known| known == path)
        }) {
            return Err(object_error(
                "missing_template",
                "this template does not belong to the type",
            ));
        }
        let fingerprint = match template {
            None => crate::batch_fingerprint(&(type_name, title, vars))?,
            Some(path) => crate::batch_fingerprint(&(type_name, title, vars, path))?,
        };
        let now = self.batch_time(batch_id, &fingerprint, now)?;
        let now = crate::typed::resolve_now(Some(&now), None)
            .map_err(|error| object_error("invalid_now", error.to_string()))?;
        let template = match template {
            None => self.read_template(kind)?,
            Some(path) if path == kind.template => self.read_own_template(kind)?,
            Some(path) => self.type_template_file(path)?.0,
        };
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
        let source = self.with_new_dates(planned.source, &now)?;
        let cursor_byte = planned
            .cursor_from_end
            .map(|from_end| source.len() - from_end);
        let request = BatchRequest {
            batch_id: batch_id.to_owned(),
            items: vec![BatchItem {
                item_id: "object".into(),
                path: planned.path,
                operation: BatchOperation::Create {
                    source,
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
            cursor_byte,
        })
    }

    /// The template a new object of the type starts from when none is named.
    pub(crate) fn read_template(&self, kind: &ObjectType) -> Result<String, VaultError> {
        match &kind.default_template {
            Some(path) => Ok(self.type_template_file(path)?.0),
            None => self.read_own_template(kind),
        }
    }

    fn read_own_template(&self, kind: &ObjectType) -> Result<String, VaultError> {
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
            .read_vault_file(&kind.template, MAX_BYTES)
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
        if let Some(folder) = path.rsplit_once('/').map(|(folder, _)| folder) {
            let _ = ensure_parent_dir(self, &format!("{folder}/.keep"));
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
        // A base that is there already is not made, so it takes no links.
        if matches!(self.read_base_file(path), Ok(None))
            && let Err(error) = self.keep_links(path)
        {
            return BaseOutcome::Failed {
                path: path.into(),
                message: error.to_string(),
            };
        }
        let write = || -> Result<(), VaultError> {
            let (directory, name) = self.movable_location(Path::new(path))?;
            crate::staging::StagedFile::commit_created(&directory, name, bytes)?;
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

/// A stale-revision conflict naming the file that changed.
pub(crate) fn conflict_error(path: &str) -> VaultError {
    let actual = Revision::of(b"");
    let _ = path;
    EditError::StaleRevision { actual }.into()
}

pub(crate) fn validate_type_set(types: &[ObjectType]) -> Result<TypeSet, VaultError> {
    let mut json = String::from("{\"version\":1,\"types\":[");
    for (index, kind) in types.iter().enumerate() {
        if index > 0 {
            json.push(',');
        }
        json.push_str(
            &serde_json::to_string(kind)
                .map_err(|error| VaultError::Io(std::io::Error::other(error.to_string())))?,
        );
    }
    json.push_str("]}");
    TypeSet::parse(&json).map_err(|error| object_error(error.code(), error.to_string()))
}

pub(crate) fn split_frontmatter(source: &str) -> Option<(usize, String, String)> {
    let rest = source.strip_prefix('\u{feff}').map_or(source, |rest| rest);
    let offset = source.len() - rest.len();
    let open = if rest.starts_with("---\r\n") {
        5
    } else if rest.starts_with("---\n") {
        4
    } else {
        return None;
    };
    let mut start = open;
    while start <= rest.len() {
        let end = rest[start..].find('\n')? + start;
        if rest[start..end].trim_end_matches('\r') == "---" {
            return Some((
                offset,
                rest[end + 1..].to_owned(),
                rest[open..start].to_owned(),
            ));
        }
        start = end + 1;
    }
    None
}

pub(crate) fn ensure_base_file(vault: &Vault, kind: &ObjectType) -> BaseOutcome {
    vault.ensure_type_base(kind)
}

pub(crate) fn ensure_parent_dir(
    vault: &Vault,
    path: &str,
) -> Result<(cap_std::fs::Dir, std::ffi::OsString), VaultError> {
    dir_and_name(vault, path)
}

pub(crate) fn dir_and_name(
    vault: &Vault,
    path: &str,
) -> Result<(cap_std::fs::Dir, std::ffi::OsString), VaultError> {
    let mut parts = path.split('/');
    let Some(name) = parts.next_back() else {
        return Err(VaultError::InvalidNotePath);
    };
    let folders: Vec<&str> = parts.collect();
    let mut directory = vault.root.try_clone()?;
    for folder in &folders {
        if folder.is_empty() {
            return Err(VaultError::InvalidNotePath);
        }
        match directory.open_dir_nofollow(folder) {
            Ok(next) => directory = next,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                match directory.create_dir(folder) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error.into()),
                }
                directory = directory.open_dir_nofollow(folder)?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok((directory, std::ffi::OsString::from(name)))
}

pub(crate) fn sync_base_columns(vault: &Vault, before: &ObjectType, mut next_owned: &ObjectType) {
    // Resolve the columns the way TypeSet::parse does: an empty list means
    // every declared property.
    let resolved;
    let next: &ObjectType = if next_owned.view.columns.is_empty() {
        resolved = {
            let mut owned = next_owned.clone();
            owned.view.columns = owned
                .properties
                .iter()
                .map(|property| property.key.clone())
                .collect();
            owned
        };
        &resolved
    } else {
        next_owned
    };
    let _ = &mut next_owned;
    let Some(current) = vault.read_base_bytes(&before.base) else {
        let _ = vault.ensure_type_base(next);
        return;
    };
    if let Some(planned) = std::str::from_utf8(&current)
        .ok()
        .and_then(|current| replan_type_base(current, before, next))
    {
        let _ = vault.replace_file_bytes(&next.base, planned.as_bytes(), "base");
        return;
    }
    // Hand-edited: only the generated column lines owned by removed
    // properties are dropped; every other byte stays.
    let text = String::from_utf8_lossy(&current).into_owned();
    let removed: std::collections::BTreeSet<&str> = before
        .properties
        .iter()
        .map(|property| property.key.as_str())
        .filter(|key| !next.properties.iter().any(|property| property.key == *key))
        .collect();
    if removed.is_empty() {
        return;
    }
    let added: Vec<&str> = next
        .properties
        .iter()
        .map(|property| property.key.as_str())
        .filter(|key| {
            !before
                .properties
                .iter()
                .any(|property| property.key == *key)
        })
        .collect();
    let mut out = String::new();
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim();
        let column = trimmed.trim_start_matches("- ").trim();
        if line.starts_with("      - ") && removed.contains(column) {
            continue;
        }
        out.push_str(line);
        let _ = &added;
    }
    if !added.is_empty() {
        // Insert the new columns after the last existing order entry.
        let mut lines: Vec<&str> = out.split_inclusive('\n').collect();
        let mut last_order: Option<usize> = None;
        for (index, line) in lines.iter().enumerate() {
            if line.starts_with("      - ") {
                last_order = Some(index);
            }
        }
        let additions: Vec<String> = added.iter().map(|key| format!("      - {key}\n")).collect();
        if let Some(at) = last_order {
            for (offset, addition) in additions.iter().enumerate() {
                lines.insert(at + 1 + offset, addition.as_str());
            }
            out = lines.concat();
        }
    }
    let _ = vault.replace_file_bytes(&next.base, out.as_bytes(), "base");
}

pub(crate) fn sync_base_after_rename(vault: &Vault, before: &ObjectType, next: &ObjectType) {
    let current = vault.read_base_bytes(&before.base);
    let renamed_filter = |bytes: &[u8]| -> Option<Vec<u8>> {
        let text = String::from_utf8(bytes.to_vec()).ok()?;
        let needle = format!(r#"type == "{}""#, before.name);
        if !text.contains(&needle) {
            return None;
        }
        Some(
            text.replace(&needle, &format!(r#"type == "{}""#, next.name))
                .into_bytes(),
        )
    };
    if next.base != before.base {
        match current {
            Some(bytes) => {
                let moved =
                    renamed_filter(&bytes).unwrap_or_else(|| plan_type_base(next).into_bytes());
                let _ = vault.create_file_bytes(&next.base, &moved);
            }
            None => {
                let _ = vault.ensure_type_base(next);
            }
        }
        return;
    }
    match current {
        Some(bytes) => {
            let planned = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|current| replan_type_base(current, before, next));
            if let Some(planned) = planned {
                let _ = vault.replace_file_bytes(&next.base, planned.as_bytes(), "base");
            } else if let Some(patched) = renamed_filter(&bytes) {
                let _ = vault.replace_file_bytes(&next.base, &patched, "base");
            }
        }
        None => {
            let _ = vault.ensure_type_base(next);
        }
    }
}

pub const PROPERTY_TYPE_KINDS: [&str; 8] = [
    "text", "list", "number", "checkbox", "date", "datetime", "tags", "aliases",
];

/// Refuses a property type kind the registry does not know, as
/// [`Vault::set_property_type`] does; no kind (clearing) is fine.
pub fn check_property_type_kind(kind: Option<&str>) -> Result<(), VaultError> {
    match kind {
        Some(kind) if !PROPERTY_TYPE_KINDS.contains(&kind) => Err(object_error(
            "invalid_type",
            format!(
                "kind {kind:?} is not a property type; use one of {}",
                PROPERTY_TYPE_KINDS.join(", ")
            ),
        )),
        _ => Ok(()),
    }
}

/// What one type operation reports, in the shape every host speaks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TypeReceipt {
    pub name: String,
    pub template_path: String,
    pub template: String,
    pub base: String,
    pub notes_updated: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes_skipped: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// A rename preview: what an apply would do, writing nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RenamePreview {
    pub from: String,
    pub to: String,
    pub note_count: usize,
    pub notes: Vec<String>,
    pub base_path: String,
}

pub(crate) fn value_fits_kind(value: &Json, kind: &str) -> bool {
    match kind {
        "text" => value.is_string(),
        "number" => value.is_number(),
        "checkbox" => value.is_boolean(),
        "date" => value.as_str().is_some_and(|text| {
            text.len() == 10
                && text.as_bytes().get(4) == Some(&b'-')
                && text.as_bytes().get(7) == Some(&b'-')
        }),
        "datetime" => value.as_str().is_some_and(|text| text.contains('T')),
        "list" | "tags" | "aliases" => value.is_array(),
        _ => true,
    }
}

pub(crate) fn parse_property_types(text: &str) -> Result<Map<String, Json>, VaultError> {
    let value: Json = serde_json::from_str(text)
        .map_err(|error| object_error("invalid_json", format!(".obsidian/types.json: {error}")))?;
    match value {
        Json::Object(map) => Ok(map),
        _ => Err(object_error(
            "invalid_json",
            ".obsidian/types.json must be a JSON object of property types",
        )),
    }
}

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
            let code = batch_code(&reason);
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
