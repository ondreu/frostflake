use std::{
    collections::BTreeMap,
    ffi::OsStr,
    io::{self, Write},
    path::Path,
};

use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use pkm_core::Revision;
use pkm_objects::value_kind;
use pkm_objects::{
    PropertyKind,
    notebook::NotebookKind,
    property_kind_from_registry,
    schema::{
        ByteSplice, SchemaChange, TypeChangeMode, plan_base_schema_edit, plan_link_retarget,
        plan_schema_edit, plan_template_schema_edit, plan_template_schema_edit_as,
        plan_type_frontmatter,
    },
};
use pkm_retrieval::bulk::{BulkChange, BulkPlan, BulkVault};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    SAVE_LOCK, Vault, VaultError,
    attachments::{Incoming, copy_hashed, same_folder, stage_stream},
    batch::{
        BatchItem, BatchOperation, BatchOutcome, BatchStore, batch_fingerprint, journal_name,
        valid_id,
    },
    crash_point,
    objects::{
        PROPERTY_TYPES_PATH, parse_property_types, property_kind_registry_word,
        set_property_type_text,
    },
    tasks::ConvertTaskReceipt,
};

#[derive(Clone, Debug, Serialize)]
pub struct SchemaChangeFile {
    pub path: String,
    pub expected_revision: String,
    pub splice: Option<ByteSplice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub former_value: Option<Value>,
    /// Where the file goes, when the change renames it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SchemaChangePlan {
    pub id: String,
    /// The type's templates, its objects and its overview (`.base`).
    pub files: Vec<SchemaChangeFile>,
    /// The overview's revision; none when the type has no overview.
    pub base_revision: Option<String>,
    pub registry_revision: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct TypeChangePlan {
    pub id: String,
    pub from: String,
    pub to: String,
    pub expected_revision: String,
    pub frontmatter: ByteSplice,
    /// Properties the new type does not have; they stay in the note.
    pub kept: Vec<String>,
    pub links: Vec<crate::LinkEdit>,
    /// Links in properties that cannot be written and stay as they are.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unwritten: Vec<crate::LinkProblem>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ObjectOperationReceipt {
    pub id: String,
    pub files: Vec<String>,
    /// Files an undo left as they are, because they changed since.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept: Vec<String>,
}

impl ObjectOperationReceipt {
    fn new(id: String, files: Vec<String>) -> Self {
        Self {
            id,
            files,
            kept: Vec::new(),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Change {
    path: String,
    before: Option<String>,
    after: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Operation {
    Schema,
    Type,
    Bulk,
    File,
    Task,
}

#[derive(Deserialize, Serialize)]
struct Relocation {
    from: String,
    to: String,
}

#[derive(Deserialize, Serialize)]
struct BinaryCreate {
    path: String,
    revision: String,
    identity: (u64, u64),
}

#[derive(Deserialize, Serialize)]
struct Transaction {
    operation: Operation,
    receipt: ObjectOperationReceipt,
    changes: Vec<Change>,
    relocation: Option<Relocation>,
    binary: Option<BinaryCreate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    task: Option<TaskMove>,
}

/// A task line that becomes a note: `changes` hold the note, then the line.
#[derive(Deserialize, Serialize)]
struct TaskMove {
    /// What the caller asked for, so an id is not reused for another task.
    inputs: String,
    /// The line as it was, and the link to the new note.
    line: String,
    link: String,
    receipt: ConvertTaskReceipt,
}

impl TaskMove {
    /// Whether `note` still holds the task itself, so the copy may go.
    fn is_still_in(&self, note: &str) -> bool {
        has_lines(note, &self.line) && !note.contains(&self.link)
    }
}

/// A planned conversion, before anything is written.
pub(crate) struct TaskConversion {
    pub path: String,
    pub source: String,
    pub note_path: String,
    pub note: pkm_core::Note,
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

fn error(code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::Object {
        code,
        message: message.into(),
        related_path: None,
        detail: None,
    }
}

fn stale() -> VaultError {
    error(
        "conflict",
        "The notebook changed. Preview the operation again.",
    )
}

fn pending_name(store: &BatchStore) -> String {
    format!("object.{}.pending", store.namespace)
}

fn receipt_name(store: &BatchStore, id: &str) -> String {
    format!("object.{}.{id}", store.namespace)
}

fn save_lock() -> Result<std::sync::MutexGuard<'static, ()>, VaultError> {
    SAVE_LOCK
        .lock()
        .map_err(|_| io::Error::other("vault save lock is poisoned").into())
}

impl Vault {
    /// Previews the template, every matching object and their exact byte
    /// edits. The ID binds the request to that inventory and its revisions.
    pub fn preview_schema_change(
        &self,
        type_name: &str,
        change: &SchemaChange,
    ) -> Result<SchemaChangePlan, VaultError> {
        let _guard = save_lock()?;
        let _file = self
            .batch_store
            .as_ref()
            .map(BatchStore::lock_for_reading)
            .transpose()?;
        let (mut plan, _) = self.build_schema_change(type_name, change)?;
        plan.id = preview_id(&plan.id);
        Ok(plan)
    }

    /// Rebuilds the plan under the write lock and refuses a stale preview
    /// before writing. Retrying a committed ID returns its original receipt.
    pub fn apply_schema_change(
        &self,
        type_name: &str,
        change: &SchemaChange,
        id: &str,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.require_object_notebook()?;
        let store = self.object_store()?;
        validate_id(id)?;
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        if let Some(saved) = self.object_receipt(store, id, Operation::Schema)? {
            return Ok(saved.receipt);
        }
        let (plan, mut transaction) = self.build_schema_change(type_name, change)?;
        if !id.starts_with(&plan.id) {
            return Err(stale());
        }
        transaction.receipt.id = id.to_owned();
        self.run_object_transaction(store, &transaction, None)
    }

    /// Restores the exact original bytes if all affected files are still at
    /// the revisions installed by the operation.
    pub fn undo_schema_change(&self, id: &str) -> Result<ObjectOperationReceipt, VaultError> {
        self.undo_object_transaction(Operation::Schema, id, false)
    }

    fn require_object_notebook(&self) -> Result<(), VaultError> {
        if self.notebook_kind()? != NotebookKind::Objects {
            return Err(error(
                "not_object_notebook",
                "This operation requires an object notebook.",
            ));
        }
        self.require_whole_vault()
    }

    fn require_whole_vault(&self) -> Result<(), VaultError> {
        if self.read_scope().is_some() || self.write_scope().is_some() {
            return Err(VaultError::OutOfScope);
        }
        Ok(())
    }

    /// A rename in the notes a base lists needs no types.
    fn require_bulk(&self, change: &BulkChange) -> Result<(), VaultError> {
        if matches!(change, BulkChange::RenameProperty { only: Some(_), .. }) {
            self.require_whole_vault()
        } else {
            self.require_object_notebook()
        }
    }

    fn build_schema_change(
        &self,
        type_name: &str,
        action: &SchemaChange,
    ) -> Result<(SchemaChangePlan, Transaction), VaultError> {
        self.require_object_notebook()?;
        action
            .validate()
            .map_err(|code| error(code, "Invalid property action."))?;
        // This transaction needs only the requested type's definition.
        // Building the full registry would infer every unregistered property
        // by walking the vault separately, even for an unrelated schema edit.
        let mut definitions: Vec<_> = self
            .definition_templates()
            .into_iter()
            .filter_map(|(path, source)| Some((path, pkm_objects::definition_of(&source)?)))
            .collect();
        let at = definitions
            .iter()
            .position(|(_, definition)| definition.name == type_name)
            .ok_or_else(|| error("unknown_type", "Unknown object type."))?;
        let (template, definition) = definitions.swap_remove(at);
        if let SchemaChange::Add {
            target: Some(target),
            ..
        }
        | SchemaChange::Define {
            target: Some(target),
            ..
        } = action
            && target != type_name
            && !definitions.iter().any(|(_, other)| other.name == *target)
        {
            return Err(error("unknown_type", "The link points at no known type."));
        }
        let removes_type = matches!(action, SchemaChange::RemoveType {});
        if removes_type
            && let Some((_, other)) = definitions.iter().find(|(_, other)| {
                other
                    .properties
                    .iter()
                    .any(|property| property.target.as_deref() == Some(type_name))
            })
        {
            return Err(error(
                "type_in_use",
                format!("{:?} links to this type.", other.name),
            ));
        }
        if let SchemaChange::RenameType { to, plural } = action
            && definitions.iter().any(|(_, other)| {
                let taken = if other.plural.is_empty() {
                    pkm_objects::plural_of(&other.name)
                } else {
                    other.plural.clone()
                };
                other.name == *to || taken.to_lowercase() == plural.to_lowercase()
            })
        {
            return Err(error("exists", "Another type already has this name."));
        }
        let declared = definition
            .properties
            .iter()
            .find(|property| property.key == action.key());
        let registry_before = self.read_change(PROPERTY_TYPES_PATH)?;
        let registry = registry_before
            .as_deref()
            .map(parse_property_types)
            .transpose()?
            .unwrap_or_default();
        let kind_at_key = |key| registry.get(key).and_then(Value::as_str);
        let entry = match action {
            SchemaChange::Add {
                key, kind, many, ..
            } => {
                if declared.is_some() {
                    return Err(error(
                        "property_exists",
                        "This type already declares the property.",
                    ));
                }
                Some((
                    key.as_str(),
                    property_kind_registry_word(value_kind(*kind, *many)),
                    *kind,
                ))
            }
            SchemaChange::Rename { to, .. } => {
                let property = declared.ok_or_else(|| {
                    error(
                        "unknown_property",
                        "This type does not declare the property.",
                    )
                })?;
                if definition
                    .properties
                    .iter()
                    .any(|property| property.key == *to)
                {
                    return Err(error(
                        "property_exists",
                        "This type already declares the destination property.",
                    ));
                }
                let says = property.own || property.kind == PropertyKind::Link;
                let word = kind_at_key(action.key())
                    .or_else(|| {
                        property
                            .preset
                            .is_none()
                            .then(|| self.infer_property_type(action.key()))
                            .flatten()
                    })
                    .filter(|_| !says)
                    .unwrap_or_else(|| {
                        property_kind_registry_word(value_kind(property.kind, property.many))
                    });
                let kind = if says {
                    property.kind
                } else {
                    property_kind_from_registry(word)
                };
                Some((to.as_str(), word, kind))
            }
            SchemaChange::Move { .. } => {
                declared.ok_or_else(|| {
                    error(
                        "unknown_property",
                        "This type does not declare the property.",
                    )
                })?;
                None
            }
            SchemaChange::RemoveType {} | SchemaChange::RenameType { .. } => None,
            SchemaChange::Remove { .. }
            | SchemaChange::RenameChoice { .. }
            | SchemaChange::Define { .. } => {
                declared.ok_or_else(|| {
                    error(
                        "unknown_property",
                        "This type does not declare the property.",
                    )
                })?;
                match action {
                    SchemaChange::Define {
                        key, kind, many, ..
                    } => Some((
                        key.as_str(),
                        property_kind_registry_word(value_kind(*kind, *many)),
                        *kind,
                    )),
                    _ => None,
                }
            }
        };
        // The kind this type has to say itself, since the rest of the vault
        // means something else by the key. A link says it anyway.
        let mut own = None;
        let registry_after = if let Some((key, word, kind)) = entry {
            let defines = matches!(action, SchemaChange::Define { .. });
            let shared = definitions
                .iter()
                .any(|(_, other)| other.properties.iter().any(|property| property.key == key));
            let differs = if let Some(existing) = registry.get(key) {
                !existing.as_str().is_some_and(|existing| {
                    existing == word
                        || property_kind_registry_word(property_kind_from_registry(existing))
                            == word
                })
            } else {
                // Not registered yet: another type may still read the same
                // key as something else.
                shared
                    && declared.filter(|_| defines).is_some_and(|property| {
                        let current = if property.target.is_none() && property.preset.is_none() {
                            self.infer_property_type(key)
                        } else {
                            Some(property_kind_registry_word(value_kind(
                                property.kind,
                                property.many,
                            )))
                        };
                        current.is_some_and(|current| current != word)
                    })
            };
            // A property only this type has takes its kind along.
            if differs && (shared || !defines) {
                own = (kind != PropertyKind::Link).then_some(kind);
                registry_before.clone()
            } else if differs || !registry.contains_key(key) {
                Some(set_property_type_text(
                    registry_before.as_deref(),
                    key,
                    Some(word),
                ))
            } else {
                registry_before.clone()
            }
        } else {
            registry_before.clone()
        };

        let mut files = Vec::new();
        let mut changes = Vec::new();
        let mut paths = Vec::new();
        crate::search::visit_notes(&self.root, "", &self.access, &mut |_, _, path| {
            paths.push(path.to_owned());
            Ok(())
        })?;
        paths.sort();
        for path in paths {
            let note = self.read_note(&path)?;
            let is_template = path == template;
            if !is_template
                && !pkm_retrieval::metadata::frontmatter(note.source())
                    .and_then(|block| block.value)
                    .and_then(|values| {
                        values
                            .get("type")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                    })
                    .is_some_and(|name| name == type_name)
            {
                if let SchemaChange::RenameType { to, .. } = action
                    && definitions.iter().any(|(other, _)| *other == path)
                    && let Some(splice) = plan_link_retarget(note.source(), type_name, to)
                        .map_err(|code| error(code, format!("Could not edit {path}.")))?
                {
                    let mut after = note.source().to_owned();
                    after.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
                    files.push(SchemaChangeFile {
                        path: path.clone(),
                        expected_revision: note.revision().to_string(),
                        splice: Some(splice),
                        former_value: None,
                        to: None,
                    });
                    changes.push(Change {
                        path,
                        before: Some(note.source().to_owned()),
                        after: Some(after),
                    });
                }
                continue;
            }
            let edit = if is_template && entry.is_some() {
                plan_template_schema_edit_as(note.source(), action, own)
            } else if is_template {
                plan_template_schema_edit(note.source(), action)
            } else {
                plan_schema_edit(note.source(), action)
            }
            .map_err(|code| error(code, format!("Could not edit frontmatter in {path}.")))?;
            let mut after = note.source().to_owned();
            if let Some(splice) = &edit.splice {
                after.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
            }
            if is_template {
                let definition = pkm_objects::definition_of(&after)
                    .ok_or_else(|| error("invalid_template", "The edited template is invalid."))?;
                if matches!(
                    action,
                    SchemaChange::Remove { .. } | SchemaChange::Rename { .. }
                ) && definition
                    .properties
                    .iter()
                    .any(|property| property.key == action.key())
                {
                    return Err(error(
                        "unsupported_frontmatter_layout",
                        "The property is also declared in the template's link metadata.",
                    ));
                }
            }
            let removed = removes_type
                && (is_template
                    || pkm_objects::template_of(note.source()).as_deref() == Some(type_name));
            files.push(SchemaChangeFile {
                path: path.clone(),
                expected_revision: note.revision().to_string(),
                splice: edit.splice,
                former_value: edit.former_value,
                to: None,
            });
            changes.push(Change {
                path,
                before: Some(note.source().to_owned()),
                after: (!removed).then_some(after),
            });
        }
        if !files.iter().any(|file| file.path == template) {
            return Err(error(
                "missing_template",
                "The type's template is unavailable.",
            ));
        }
        let is_object = |change: &Change| change.after.is_some();
        let mut base_revision = None;
        if let Ok(mut kind) = definition.into_type(&template, &[]) {
            let path = NotebookKind::Objects.type_base(&kind);
            if let Some(before) = self.read_change(&path)? {
                let after = plan_base_schema_edit(&before, type_name, action);
                if let SchemaChange::RenameType { plural, .. } = action {
                    kind.plural.clone_from(plural);
                }
                let to = NotebookKind::Objects.type_base(&kind);
                // Reviewed like every other file: an edit after the preview
                // makes the plan stale instead of being written over.
                let revision = Revision::of(before.as_bytes()).to_string();
                files.push(SchemaChangeFile {
                    path: path.clone(),
                    expected_revision: revision.clone(),
                    splice: (after != before)
                        .then(|| pkm_objects::schema::difference(&before, &after)),
                    former_value: None,
                    to: (to != path).then(|| to.clone()),
                });
                base_revision = Some(revision);
                if removes_type && !changes.iter().any(is_object) {
                    // With no object left it is a list of nothing, and would
                    // be in the way of a new type of this name.
                    changes.push(Change {
                        path,
                        before: Some(before),
                        after: None,
                    });
                } else if to != path {
                    // The overview is named after the type, so its saved
                    // views move along.
                    if self.read_change(&to)?.is_some() {
                        return Err(error("exists", "Another overview already has this name."));
                    }
                    changes.push(Change {
                        path: to,
                        before: None,
                        after: Some(after),
                    });
                    changes.push(Change {
                        path,
                        before: Some(before),
                        after: None,
                    });
                } else if after != before {
                    changes.push(Change {
                        path,
                        before: Some(before),
                        after: Some(after),
                    });
                }
            }
        }
        let registry_revision = registry_before
            .as_deref()
            .map(|text| Revision::of(text.as_bytes()).to_string());
        changes.push(Change {
            path: PROPERTY_TYPES_PATH.into(),
            before: registry_before,
            after: registry_after,
        });
        let id = batch_fingerprint(&(
            "schema",
            type_name,
            action,
            &files,
            &base_revision,
            &registry_revision,
        ))?;
        let transaction = Transaction {
            operation: Operation::Schema,
            relocation: None,
            binary: None,
            task: None,
            receipt: ObjectOperationReceipt {
                id: id.clone(),
                files: changes
                    .iter()
                    .filter(|change| change.before != change.after)
                    .map(|change| change.path.clone())
                    .collect(),
                kept: Vec::new(),
            },
            changes,
        };
        Ok((
            SchemaChangePlan {
                id,
                files,
                base_revision,
                registry_revision,
            },
            transaction,
        ))
    }

    pub fn preview_type_change(
        &self,
        path: &str,
        new_type: &str,
        mode: &TypeChangeMode,
    ) -> Result<TypeChangePlan, VaultError> {
        let _guard = save_lock()?;
        let _file = self
            .batch_store
            .as_ref()
            .map(BatchStore::lock_for_reading)
            .transpose()?;
        let (mut plan, _) = self.build_type_change(path, new_type, mode)?;
        plan.id = preview_id(&plan.id);
        Ok(plan)
    }

    pub fn apply_type_change(
        &self,
        path: &str,
        new_type: &str,
        mode: &TypeChangeMode,
        id: &str,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.require_object_notebook()?;
        validate_id(id)?;
        let store = self.object_store()?;
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        if let Some(saved) = self.object_receipt(store, id, Operation::Type)? {
            return Ok(saved.receipt);
        }
        let (plan, mut transaction) = self.build_type_change(path, new_type, mode)?;
        if !id.starts_with(&plan.id) {
            return Err(stale());
        }
        transaction.receipt.id = id.to_owned();
        self.run_object_transaction(store, &transaction, None)
    }

    pub fn undo_type_change(&self, id: &str) -> Result<ObjectOperationReceipt, VaultError> {
        self.undo_object_transaction(Operation::Type, id, false)
    }

    fn build_type_change(
        &self,
        path: &str,
        new_type: &str,
        mode: &TypeChangeMode,
    ) -> Result<(TypeChangePlan, Transaction), VaultError> {
        self.require_object_notebook()?;
        validate_path(path)?;
        let types = self.object_types()?;
        if types
            .types()
            .iter()
            .any(|kind| kind.template == path || kind.templates.iter().any(|extra| extra == path))
        {
            return Err(error("invalid_object", "A template is a type definition."));
        }
        let kind = types
            .get(new_type)
            .ok_or_else(|| error("unknown_type", "Unknown object type."))?;
        let note = self.read_note(path)?;
        let to = NotebookKind::Objects.file_path(path, Some(&kind.plural));
        validate_path(&to)?;
        let relocation = if to == path {
            None
        } else {
            if let Some((_, code)) = self.case_collision(Path::new(&to), None)? {
                return Err(error(code, "The destination already exists."));
            }
            if self.read_change(&to)?.is_some() {
                return Err(error("exists", "The destination already exists."));
            }
            Some(Relocation {
                from: path.to_owned(),
                to: to.clone(),
            })
        };
        let link_plan = if relocation.is_some() {
            self.plan_move_links(path, &to)?
        } else {
            crate::LinkPlan::default()
        };
        if !link_plan.problems.is_empty() {
            return Err(error(
                "link_problems",
                "Moving the note would change existing link targets.",
            ));
        }
        let original_splice = plan_type_frontmatter(note.source(), kind, mode)
            .map_err(|code| error(code, "Could not map the object's frontmatter."))?
            .splice;
        let mut edits = BTreeMap::<&str, Vec<(usize, usize, &str)>>::new();
        for link in &link_plan.edits {
            let at = if link.path == to { path } else { &link.path };
            edits
                .entry(at)
                .or_default()
                .push((link.start_byte, link.end_byte, &link.inserted));
        }

        // Links carried inside mapped properties use their relocated target.
        // Recompute the frontmatter after applying the existing link planner.
        let mut changes = Vec::new();
        let own = edits.remove(path).unwrap_or_default();
        for link in link_plan.edits.iter().filter(|link| link.path == to) {
            if note.source().get(link.start_byte..link.end_byte) != Some(link.removed.as_str()) {
                return Err(stale());
            }
        }
        let linked = crate::moves::apply_edits(note.source(), &own);
        let pkm_objects::schema::TypeEdit { splice, kept } =
            plan_type_frontmatter(&linked, kind, mode)
                .map_err(|code| error(code, "Could not map the relocated frontmatter."))?;
        let mut after = linked;
        after.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        changes.push(Change {
            path: path.into(),
            before: Some(note.source().into()),
            after: Some(after),
        });
        for (path, edits) in edits {
            // The hidden note with the properties of a canvas, drawing or
            // table follows like any other; no other hidden file does.
            let owner = pkm_core::companion::companion_owner(path);
            validate_path(owner.as_deref().unwrap_or(path))?;
            let before = self.read_change(path)?.ok_or_else(stale)?;
            for link in link_plan.edits.iter().filter(|link| link.path == path) {
                if before.get(link.start_byte..link.end_byte) != Some(link.removed.as_str()) {
                    return Err(stale());
                }
            }
            let after = crate::moves::apply_edits(&before, &edits);
            changes.push(Change {
                path: path.into(),
                before: Some(before),
                after: Some(after),
            });
        }
        if relocation.is_some()
            && let Some((revision, after)) = self.pinned_after(path, Some(&to))?
        {
            let before = self.read_change(pkm_core::pinned::PINNED_PATH)?;
            if before.as_deref().map(|text| Revision::of(text.as_bytes())) != revision {
                return Err(stale());
            }
            changes.push(Change {
                path: pkm_core::pinned::PINNED_PATH.into(),
                before,
                after: Some(after),
            });
        }
        let id = batch_fingerprint(&("type", path, &to, new_type, mode, &changes))?;
        let plan = TypeChangePlan {
            id: id.clone(),
            from: path.into(),
            to,
            expected_revision: note.revision().to_string(),
            frontmatter: ByteSplice {
                replacement: splice.replacement,
                ..original_splice
            },
            kept,
            links: link_plan.edits,
            unwritten: link_plan.unwritten,
        };
        let mut files: Vec<_> = changes.iter().map(|change| change.path.clone()).collect();
        if let Some(relocation) = &relocation {
            files.push(relocation.to.clone());
        }
        Ok((
            plan,
            Transaction {
                operation: Operation::Type,
                receipt: ObjectOperationReceipt::new(id, files),
                changes,
                relocation,
                binary: None,
                task: None,
            },
        ))
    }

    /// Previews a change to many objects: every file it writes, what it will
    /// ask and what stays as it is. Writes nothing.
    pub fn preview_bulk_change(&self, change: &BulkChange) -> Result<BulkPlan, VaultError> {
        let _guard = save_lock()?;
        let _file = self
            .batch_store
            .as_ref()
            .map(BatchStore::lock_for_reading)
            .transpose()?;
        let (mut plan, _) = self.build_bulk_change(change)?;
        plan.id = preview_id(&plan.id);
        Ok(plan)
    }

    /// Writes all of a previewed change or nothing. A notebook that changed
    /// since the preview is refused before the first write.
    pub fn apply_bulk_change(
        &self,
        change: &BulkChange,
        id: &str,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.require_bulk(change)?;
        validate_id(id)?;
        let store = self.object_store()?;
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        if let Some(saved) = self.object_receipt(store, id, Operation::Bulk)? {
            return Ok(saved.receipt);
        }
        let (plan, mut transaction) = self.build_bulk_change(change)?;
        if !id.starts_with(&plan.id) {
            return Err(stale());
        }
        if !plan.decided() {
            return Err(error(
                "undecided",
                "Choose a value for every property that differs.",
            ));
        }
        transaction.receipt.id = id.to_owned();
        self.run_object_transaction(store, &transaction, None)
    }

    /// Restores every file of the change. When one of them was changed since,
    /// nothing is; with `keep` that file stays and is named, as long as the
    /// change only edited files where they are.
    pub fn undo_bulk_change(
        &self,
        id: &str,
        keep: bool,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.undo_object_transaction(Operation::Bulk, id, keep)
    }

    fn build_bulk_change(
        &self,
        change: &BulkChange,
    ) -> Result<(BulkPlan, Transaction), VaultError> {
        self.require_bulk(change)?;
        let (notes, paths) = self.folder_documents()?;
        let read = |extension: &str| -> Result<Vec<(String, String)>, VaultError> {
            let mut found = Vec::new();
            for path in &paths {
                if path.to_ascii_lowercase().ends_with(extension)
                    && let Some(text) = self.read_change(path)?
                {
                    found.push((path.clone(), text));
                }
            }
            Ok(found)
        };
        let merges_objects = matches!(change, BulkChange::MergeObjects { .. });
        let vault = BulkVault {
            // These leave every file where it is.
            canvases: if matches!(
                change,
                BulkChange::AddDates { .. }
                    | BulkChange::RenameProperty { .. }
                    | BulkChange::ChangeKind { .. }
                    | BulkChange::DefaultTemplate { .. }
                    | BulkChange::FillProperty { .. }
            ) {
                Vec::new()
            } else {
                read(".canvas")?
            },
            bases: read(".base")?,
            templates: self.templates_folder(),
            registry: self.read_change(PROPERTY_TYPES_PATH)?,
            pinned: self.read_change(pkm_core::pinned::PINNED_PATH)?,
            trash: if merges_objects {
                let mut taken = self.vault_paths_snapshot();
                taken.retain(|path| path.starts_with(".trash/"));
                taken
            } else {
                Vec::new()
            },
            now: crate::edit_sessions::note_time(&crate::typed::resolve_now(None, None)?)?,
            now_ms: crate::trash::now_ms(),
            notes: notes.into_iter().collect(),
            paths,
        };
        let plan =
            pkm_retrieval::bulk::plan(&vault, change).map_err(|refused| VaultError::Object {
                code: refused.code,
                message: match &refused.at {
                    Some(at) => format!("The change cannot be made because of {at:?}."),
                    None => "The change cannot be made.".into(),
                },
                related_path: refused.at,
                detail: None,
            })?;
        let mut changes = Vec::new();
        for file in &plan.files {
            let before = match file.expected_revision {
                Some(_) => Some(self.read_change(&file.path)?.ok_or_else(stale)?),
                None => None,
            };
            if before
                .as_deref()
                .map(|text| Revision::of(text.as_bytes()).to_string())
                != file.expected_revision
            {
                return Err(stale());
            }
            if before.is_none() && !file.path.starts_with('.') {
                validate_path(&file.path)?;
                if let Some((_, code)) = self.case_collision(Path::new(&file.path), None)? {
                    return Err(error(code, format!("{:?} already exists.", file.path)));
                }
            }
            let after = match (&file.splice, &before) {
                (Some(splice), Some(before)) => {
                    let mut text = before.clone();
                    text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
                    Some(text)
                }
                (None, Some(before)) if file.to.is_some() => Some(before.clone()),
                _ => file.source.clone(),
            };
            let after = match &file.to {
                Some(to) => {
                    if !to.starts_with('.') {
                        validate_path(to)?;
                    }
                    if self.read_change(to)?.is_some() {
                        return Err(stale());
                    }
                    changes.push(Change {
                        path: to.clone(),
                        before: None,
                        after,
                    });
                    None
                }
                None => after,
            };
            changes.push(Change {
                path: file.path.clone(),
                before,
                after,
            });
        }
        let transaction = Transaction {
            operation: Operation::Bulk,
            receipt: ObjectOperationReceipt::new(
                plan.id.clone(),
                changes.iter().map(|change| change.path.clone()).collect(),
            ),
            changes,
            relocation: None,
            binary: None,
            task: None,
        };
        Ok((plan, transaction))
    }

    /// Creates an attachment and its File wrapper under the same journal.
    pub fn create_file_object(
        &self,
        attachment: &str,
        bytes: &[u8],
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.create_file_object_from(attachment, Incoming::Bytes(bytes))
    }

    /// A streamed file is copied before any lock is taken, so a long copy
    /// keeps no note from being saved; one that is refused then leaves nothing.
    pub(crate) fn create_file_object_from(
        &self,
        attachment: &str,
        incoming: Incoming<'_>,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        self.require_object_notebook()?;
        validate_path(attachment)?;
        let now = crate::typed::resolve_now(None, None)?;
        // A type or a template that cannot be read keeps no file out.
        let types = self.object_types().ok();
        let kind = types.as_ref().and_then(|types| types.get("File"));
        let template = kind.and_then(|kind| self.read_template(kind).ok());
        let (wrapper, source) = match (kind, &template) {
            (Some(kind), Some(source)) => pkm_objects::notebook::file_object(
                attachment,
                pkm_objects::ObjectTemplate { kind, source },
                crate::typed::local_time(&now)?,
            ),
            _ => pkm_objects::notebook::file_wrapper(attachment),
        }
        .ok_or_else(|| {
            error(
                "invalid_attachment_name",
                "The attachment cannot be linked from a File object.",
            )
        })?;
        validate_path(&wrapper)?;
        let source = self.with_new_dates(source, &now)?;
        let store = self.object_store()?;
        let (parent, _) = attachment
            .rsplit_once('/')
            .ok_or(VaultError::InvalidNotePath)?;
        let early;
        let incoming = match incoming {
            Incoming::Bytes(bytes) if bytes.len() > 64 * 1024 * 1024 => {
                return Err(VaultError::TooLarge {
                    size: bytes.len() as u64,
                    limit: 64 * 1024 * 1024,
                });
            }
            Incoming::Bytes(bytes) => Err(bytes),
            Incoming::Stream { source, size } => {
                for path in [attachment, &wrapper] {
                    self.check_write(Path::new(path))?;
                }
                {
                    let _guard = save_lock()?;
                    for path in [attachment, &wrapper] {
                        self.keep_links_locked(path)?;
                    }
                }
                early = self.folder_directory(parent, true)?;
                Ok(stage_stream(&early, source, size)?)
            }
        };
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        // The object of a file that was deleted: it has the file back.
        let kept = self
            .read_change(&wrapper)?
            .filter(|kept| pkm_objects::notebook::is_object_of(kept, attachment));
        let new = [Some(attachment), kept.is_none().then_some(&*wrapper)];
        for path in new.into_iter().flatten() {
            if let Some((_, code)) = self.case_collision(Path::new(path), None)? {
                return Err(error(code, "The File object path is already taken."));
            }
        }
        for path in [attachment, &wrapper] {
            self.keep_links_locked(path)?;
        }
        let directory;
        let (staged, revision) = match incoming {
            Ok(staged) => {
                same_folder(staged.0.directory(), &self.folder_directory(parent, false)?)?;
                staged
            }
            Err(bytes) => {
                directory = self.folder_directory(parent, true)?;
                let mut staged = crate::staging::StagedFile::new(&directory)?;
                staged.write_all(bytes)?;
                crate::durable::sync_file(staged.as_file(), "created_file")?;
                (staged, Revision::of(bytes))
            }
        };
        let metadata = staged.as_file().metadata()?;
        let identity = (metadata.dev(), metadata.ino());
        let revision = revision.to_string();
        // The same file may come again after it was deleted.
        let mut id = batch_fingerprint(&("file", attachment, &revision, &wrapper))?;
        let mut again = 1;
        while self.object_receipt(store, &id, Operation::File)?.is_some() {
            again += 1;
            id = batch_fingerprint(&("file", attachment, &revision, &wrapper, again))?;
        }
        self.run_object_transaction(
            store,
            &Transaction {
                operation: Operation::File,
                receipt: ObjectOperationReceipt::new(id, vec![attachment.into(), wrapper.clone()]),
                changes: vec![Change {
                    path: wrapper,
                    after: Some(kept.clone().unwrap_or(source)),
                    before: kept,
                }],
                relocation: None,
                binary: Some(BinaryCreate {
                    path: attachment.into(),
                    revision,
                    identity,
                }),
                task: None,
            },
            Some(staged),
        )
    }

    /// Writes a task's new note and the link in its line's place, or neither.
    /// Both are checked before the first write; the journal undoes a half
    /// that was written, also after a crash. The same `batch_id` with the
    /// same `inputs` returns the first attempt's receipt.
    pub(crate) fn run_task_conversion(
        &self,
        batch_id: &str,
        inputs: String,
        plan: impl FnOnce() -> Result<TaskConversion, VaultError>,
    ) -> Result<ConvertTaskReceipt, VaultError> {
        if !valid_id(batch_id) {
            return Err(VaultError::InvalidBatch);
        }
        let store = self.object_store()?;
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        // The journal's name carries the client, so no client meets another's.
        let id = batch_fingerprint(&("task", journal_name(store, batch_id)))?;
        if let Some(saved) = self.object_receipt(store, &id, Operation::Task)? {
            return match saved.task {
                Some(task) if task.inputs == inputs => Ok(task.receipt),
                _ => Err(VaultError::BatchIdReused),
            };
        }
        let planned = plan()?;
        // Taking the task out is an edit of its note.
        let link = planned.start_byte..planned.end_byte;
        let stamped = self.stamp_edit(
            &planned.note_path,
            planned.note.source(),
            &link,
            &planned.replacement,
        );
        let link_start = crate::edit_sessions::moved_by(
            stamped.as_ref().map(|edit| edit.moves),
            planned.start_byte,
        );
        let (range, replacement, time) = match stamped {
            Some(edit) => (edit.range, edit.replacement, edit.time),
            None => (link, planned.replacement.clone(), None),
        };
        self.check_write(Path::new(&planned.path))?;
        self.check_write(Path::new(&planned.note_path))?;
        let before = planned.note.source().to_owned();
        let items = [
            BatchItem {
                item_id: "object".into(),
                path: planned.path.clone(),
                operation: BatchOperation::Create {
                    source: planned.source.clone(),
                    create_folders: true,
                },
            },
            BatchItem {
                item_id: "line".into(),
                path: planned.note_path.clone(),
                operation: BatchOperation::Edit {
                    expected_revision: planned.note.revision().to_string(),
                    start_byte: range.start,
                    end_byte: range.end,
                    replacement: replacement.clone(),
                },
            },
        ];
        let mut prepared = Vec::new();
        for item in &items {
            prepared.push(self.prepare(item).map_err(|outcome| match &outcome {
                BatchOutcome::Rejected { reason, .. } if reason == "conflict" => {
                    match self.read_note(&item.path) {
                        Ok(note) => VaultError::Edit(pkm_core::EditError::StaleRevision {
                            actual: note.revision(),
                        }),
                        Err(error) => error,
                    }
                }
                other => VaultError::InvalidTaskText(format!(
                    "the task was not converted: {}",
                    serde_json::to_string(other).unwrap_or_default()
                )),
            })?);
        }
        let line = before[planned.start_byte..planned.end_byte].to_owned();
        let mut after = before.clone();
        after.replace_range(range, &replacement);
        let written = &planned.replacement;
        let link = written
            .find("[[")
            .and_then(|start| Some(&written[start..start + written[start..].find("]]")? + 2]))
            .unwrap_or(written)
            .to_owned();
        let transaction = Transaction {
            operation: Operation::Task,
            receipt: ObjectOperationReceipt::new(
                id,
                vec![planned.path.clone(), planned.note_path.clone()],
            ),
            task: Some(TaskMove {
                inputs,
                line,
                link,
                receipt: ConvertTaskReceipt {
                    path: planned.path.clone(),
                    revision: Revision::of(planned.source.as_bytes()).to_string(),
                    note: planned.note_path.clone(),
                    note_revision: Revision::of(after.as_bytes()).to_string(),
                    start_byte: link_start,
                    end_byte: link_start + planned.replacement.len(),
                },
            }),
            // The note first: a line must never link to a note that is not there.
            changes: vec![
                Change {
                    path: planned.path,
                    before: None,
                    after: Some(planned.source),
                },
                Change {
                    path: planned.note_path,
                    before: Some(before),
                    after: Some(after),
                },
            ],
            relocation: None,
            binary: None,
        };
        self.audited(
            prepared[0].planned_write(&items[0], batch_id, None),
            || {
                self.audited(
                    prepared[1].planned_write(&items[1], batch_id, None),
                    || self.run_object_transaction(store, &transaction, None),
                    |_| None,
                )
            },
            |_| None,
        )?;
        let receipt = transaction
            .task
            .expect("a conversion keeps its receipt")
            .receipt;
        self.edit_sessions.saved(&receipt.note, time);
        Ok(receipt)
    }

    /// Ends an interrupted conversion. With both halves in place it is done.
    /// The new note is taken back only while the task's line is still in its
    /// note; whatever else happened since, two copies are better than none.
    fn recover_task(
        &self,
        store: &BatchStore,
        transaction: &Transaction,
        task: &TaskMove,
    ) -> Result<(), VaultError> {
        let pending = pending_name(store);
        if let [object, line] = transaction.changes.as_slice()
            && self.read_change(&object.path)? == object.after
        {
            // A note that cannot be read may hold the link.
            let note = self.read_change(&line.path).ok().flatten();
            if note == line.after {
                store.publish_record(&pending, &receipt_name(store, &transaction.receipt.id))?;
                return Ok(());
            }
            if note.is_some_and(|note| task.is_still_in(&note)) {
                self.write_change(&object.path, &object.after, &object.before)?;
            }
        }
        store.save_record(&pending, &Option::<Transaction>::None)?;
        Ok(())
    }

    /// Finds the File note by its link, even when its filename was changed.
    pub fn find_file_wrapper(&self, attachment: &str) -> Result<Option<String>, VaultError> {
        if self.notebook_kind()? != NotebookKind::Objects {
            return Ok(None);
        }
        validate_path(attachment)?;
        self.check_read(Path::new(attachment))?;
        let target = format!("[[{attachment}]]");
        for path in self.all_note_paths() {
            if path.starts_with("Templates/") {
                continue;
            }
            let Ok(note) = self.read_note(&path) else {
                continue;
            };
            if pkm_retrieval::metadata::frontmatter(note.source())
                .and_then(|block| block.value)
                .is_some_and(|values| {
                    values["type"].as_str() == Some("File")
                        && values["file"].as_str() == Some(&target)
                })
            {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }

    /// The file a File object is about; `None` for any other note.
    pub fn file_of_object(&self, path: &str) -> Option<String> {
        if self.notebook_kind().ok()? != NotebookKind::Objects {
            return None;
        }
        let note = self.read_note(path).ok()?;
        let values = pkm_retrieval::metadata::frontmatter(note.source())?.value?;
        if values["type"].as_str() != Some("File") {
            return None;
        }
        let file = values["file"]
            .as_str()?
            .strip_prefix("[[")?
            .strip_suffix("]]")?;
        Some(file.to_owned())
    }

    /// Moves the file of a File object that has just been deleted to the trash
    /// too, and says where it is now. It stays when another object shows it.
    pub fn trash_file_of_object(&self, file: &str) -> Result<Option<String>, VaultError> {
        let is_note = Path::new(file)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
        if is_note || self.file_info(file).is_err() || self.find_file_wrapper(file)?.is_some() {
            return Ok(None);
        }
        let plan = self.plan_folder(crate::folders::FolderAction::Delete { path: file.into() })?;
        if !plan.problems.is_empty() || !plan.collisions.is_empty() {
            return Ok(None);
        }
        Ok(Some(self.apply_folder(&plan)?.to))
    }

    /// Makes the File object of a file that came without one, from sync or
    /// from another program. `None` when its path cannot be linked. Two devices
    /// that do it at once write the same bytes, so it says nothing of when.
    pub fn give_file_object(&self, file: &str) -> Result<Option<String>, VaultError> {
        self.require_object_notebook()?;
        validate_path(file)?;
        self.check_read(Path::new(file))?;
        let Some((wanted, source)) = pkm_objects::notebook::object_of_file(file) else {
            return Ok(None);
        };
        // No lock is held: writing the object takes it, and never replaces a
        // file that came meanwhile.
        let (directory, name) = self.file_location(file)?;
        if !directory.symlink_metadata(name)?.is_file() {
            return Err(VaultError::InvalidNotePath);
        }
        let stem = wanted.strip_suffix(".md").unwrap_or(&wanted);
        for number in 1..1_000 {
            let path = if number == 1 {
                wanted.clone()
            } else {
                format!("{stem} {number}.md")
            };
            validate_path(&path)?;
            if let Some(there) = self.read_change(&path)? {
                if pkm_objects::notebook::is_object_of(&there, file) {
                    return Ok(Some(path));
                }
                continue;
            }
            if self.case_collision(Path::new(&path), None)?.is_some() {
                continue;
            }
            self.check_write(Path::new(&path))?;
            self.create_file_bytes(&path, source.as_bytes())?;
            return Ok(Some(path));
        }
        Err(VaultError::InvalidNotePath)
    }

    fn object_store(&self) -> Result<&BatchStore, VaultError> {
        self.batch_store
            .as_ref()
            .ok_or(VaultError::BatchUnavailable)
    }

    fn object_receipt(
        &self,
        store: &BatchStore,
        id: &str,
        operation: Operation,
    ) -> Result<Option<Transaction>, VaultError> {
        let transaction =
            store.load_record::<Transaction>(&receipt_name(store, id), "object receipt")?;
        if transaction
            .as_ref()
            .is_some_and(|saved| saved.operation != operation)
        {
            return Err(error(
                "invalid_receipt",
                "This receipt is for a different operation.",
            ));
        }
        Ok(transaction)
    }

    fn undo_object_transaction(
        &self,
        operation: Operation,
        id: &str,
        keep: bool,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        if operation == Operation::Bulk {
            // A rename from a base works in any notebook.
            self.require_whole_vault()?;
        } else {
            self.require_object_notebook()?;
        }
        let store = self.object_store()?;
        validate_id(id)?;
        let _guard = save_lock()?;
        let _file = store.lock()?;
        self.recover_object_locked(store)?;
        let saved = self
            .object_receipt(store, id, operation)?
            .ok_or_else(|| error("invalid_receipt", "No matching operation receipt."))?;
        let undo_id = format!("{id}-undo");
        if let Some(undo) = self.object_receipt(store, &undo_id, operation)? {
            return Ok(undo.receipt);
        }
        let mut transaction = saved;
        transaction.receipt.id = undo_id;
        if let Some(relocation) = &mut transaction.relocation {
            for change in &mut transaction.changes {
                if change.path == relocation.from {
                    change.path.clone_from(&relocation.to);
                }
            }
            std::mem::swap(&mut relocation.from, &mut relocation.to);
        }
        for change in &mut transaction.changes {
            std::mem::swap(&mut change.before, &mut change.after);
        }
        let edits = |change: &Change| change.before.is_some() && change.after.is_some();
        if keep && transaction.relocation.is_none() && transaction.changes.iter().all(edits) {
            let mut back = Vec::new();
            for change in std::mem::take(&mut transaction.changes) {
                // A file that cannot be read any more is not this change's to replace.
                if self.read_change(&change.path).ok().flatten() == change.before {
                    back.push(change);
                } else {
                    transaction.receipt.kept.push(change.path);
                }
            }
            if back.is_empty() {
                return Err(stale());
            }
            transaction.receipt.files = back.iter().map(|change| change.path.clone()).collect();
            transaction.changes = back;
        }
        self.run_object_transaction(store, &transaction, None)
    }

    fn run_object_transaction(
        &self,
        store: &BatchStore,
        transaction: &Transaction,
        staged_attachment: Option<crate::staging::StagedFile<'_>>,
    ) -> Result<ObjectOperationReceipt, VaultError> {
        for change in &transaction.changes {
            self.check_write(Path::new(&change.path))?;
            if self.read_change(&change.path)? != change.before {
                return Err(stale());
            }
        }
        if let Some(relocation) = &transaction.relocation {
            self.check_write(Path::new(&relocation.to))?;
            if self.read_change(&relocation.to)?.is_some() {
                return Err(stale());
            }
        }
        if let Some(binary) = &transaction.binary {
            self.check_write(Path::new(&binary.path))?;
            let (parent, name) = binary
                .path
                .rsplit_once('/')
                .ok_or(VaultError::InvalidNotePath)?;
            match self.folder_directory(parent, false)?.symlink_metadata(name) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Ok(_) => return Err(stale()),
                Err(error) => return Err(error.into()),
            }
        }
        let pending = pending_name(store);
        store.save_record(&pending, &Some(transaction))?;
        crash_point("object_journal_written");
        let applied = (|| {
            if let Some(binary) = &transaction.binary {
                let staged = staged_attachment
                    .ok_or_else(|| error("invalid_object", "Missing staged attachment."))?;
                let (parent, name) = binary
                    .path
                    .rsplit_once('/')
                    .ok_or(VaultError::InvalidNotePath)?;
                // Nothing refuses any more: what an earlier file left goes.
                self.clear_leftover(&binary.path)?;
                staged.commit_new(OsStr::new(name))?;
                let directory = self.folder_directory(parent, false)?;
                crate::durable::sync_directory_after(&directory, "created_directory")?;
                crash_point("object_file_written");
            }
            if transaction.operation == Operation::Schema {
                self.write_schema_files(&transaction.changes.iter().collect::<Vec<_>>(), false)?;
            } else if transaction.operation == Operation::Bulk {
                // A file goes only once everything it held is somewhere else.
                let (gone, written): (Vec<_>, Vec<_>) = transaction
                    .changes
                    .iter()
                    .partition(|change| change.after.is_none());
                self.write_schema_files(&written, true)?;
                crash_point("object_copies_written");
                self.write_schema_files(&gone, true)?;
            } else {
                for change in &transaction.changes {
                    self.write_object_change(change, true, false)?;
                }
            }
            if let Some(relocation) = &transaction.relocation {
                self.relocate_object(&relocation.from, &relocation.to)?;
                crash_point("object_file_written");
            }
            for change in &transaction.changes {
                let path = transaction
                    .relocation
                    .as_ref()
                    .filter(|relocation| relocation.from == change.path)
                    .map_or(change.path.as_str(), |relocation| relocation.to.as_str());
                if self.read_change(path)? != change.after {
                    return Err(stale());
                }
            }
            if let Some(binary) = &transaction.binary
                && !self.attachment_is_installed(binary)?
            {
                return Err(stale());
            }
            store.publish_record(&pending, &receipt_name(store, &transaction.receipt.id))?;
            crash_point("object_receipt_written");
            match (&transaction.operation, &transaction.relocation) {
                // What a type keeps may have changed with it.
                (Operation::Schema | Operation::Bulk, _) => self.edit_sessions.clear(),
                (_, Some(moved)) => self.edit_sessions.moved(&moved.from, &moved.to),
                _ => {}
            }
            Ok(())
        })();
        if let Err(failure) = applied {
            self.recover_object_locked(store)?;
            return Err(failure);
        }
        Ok(transaction.receipt.clone())
    }

    fn write_object_change(
        &self,
        change: &Change,
        sync_directory: bool,
        moved: bool,
    ) -> Result<(), VaultError> {
        if change.before == change.after {
            return Ok(());
        }
        if let Some(before) = &change.before {
            self.snapshot_before_write(
                &change.path,
                before.as_bytes(),
                "object_change",
                change.after.is_none() && !moved,
            );
        }
        self.write_journal_change(&change.path, &change.before, &change.after, sync_directory)?;
        crash_point("object_file_written");
        #[cfg(test)]
        tests::AFTER_CHANGE.with(|hook| {
            if let Some(hook) = hook.take() {
                hook();
            }
        });
        Ok(())
    }

    /// Writes many files at once. `moved` files that go are in another place
    /// already, so they are not listed as deleted.
    fn write_schema_files(&self, changes: &[&Change], moved: bool) -> Result<(), VaultError> {
        let changed: Vec<_> = changes
            .iter()
            .copied()
            .filter(|change| change.after != change.before)
            .collect();
        if changed.is_empty() {
            return Ok(());
        }
        // The journal is durable and these paths are distinct. Windows
        // needs both a file flush and a write-through rename per file,
        // so allow more outstanding I/O there. Elsewhere, flush files
        // concurrently and sync each parent once before the receipt.
        const WRITE_WORKERS: usize = if cfg!(windows) { 64 } else { 8 };
        let chunk_size = changed.len().div_ceil(WRITE_WORKERS).max(16);
        std::thread::scope(|scope| {
            let workers: Vec<_> = changed
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || {
                        for change in chunk {
                            self.write_object_change(change, false, moved)?;
                        }
                        Ok::<(), VaultError>(())
                    })
                })
                .collect();
            for worker in workers {
                worker
                    .join()
                    .map_err(|_| io::Error::other("schema write worker stopped"))??;
            }
            Ok::<(), VaultError>(())
        })?;
        let parents: std::collections::BTreeSet<_> = changed
            .iter()
            .map(|change| {
                change
                    .path
                    .rsplit_once('/')
                    .map_or("", |(parent, _)| parent)
            })
            .collect();
        for path in parents {
            let directory = self.folder_directory(path, false)?;
            crate::durable::sync_directory_after(&directory, "note_directory")?;
        }
        Ok(())
    }

    fn attachment_is_installed(&self, binary: &BinaryCreate) -> Result<bool, VaultError> {
        let (parent, name) = binary
            .path
            .rsplit_once('/')
            .ok_or(VaultError::InvalidNotePath)?;
        let directory = match self.folder_directory(parent, false) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        let metadata = match directory.symlink_metadata(name) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        if !metadata.is_file() || (metadata.dev(), metadata.ino()) != binary.identity {
            return Ok(false);
        }
        // Read piece by piece: it may be longer than the memory.
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        let mut file = directory.open_with(name, &options)?;
        let (revision, _) = copy_hashed(&mut file, &mut io::sink())?;
        Ok(revision.to_string() == binary.revision)
    }

    fn relocate_object(&self, from: &str, to: &str) -> Result<(), VaultError> {
        let (from_parent, from_name) = from.rsplit_once('/').unwrap_or(("", from));
        let (to_parent, to_name) = to.rsplit_once('/').unwrap_or(("", to));
        let source = self.folder_directory(from_parent, false)?;
        let target = self.folder_directory(to_parent, true)?;
        crate::rename::rename_no_replace(
            &source,
            OsStr::new(from_name),
            &target,
            OsStr::new(to_name),
        )?;
        crate::durable::sync_directory_after(&source, "move_directories")?;
        crate::durable::sync_directory_after(&target, "move_directories")?;
        Ok(())
    }

    /// Called by writable hosts before opening the notebook for edits.
    pub fn recover_object_operations(&self) -> Result<(), VaultError> {
        let Some(store) = &self.batch_store else {
            return Ok(());
        };
        let _guard = save_lock()?;
        let _file = store.lock_for_reading()?;
        self.recover_object_locked(store)
    }

    fn recover_object_locked(&self, store: &BatchStore) -> Result<(), VaultError> {
        let pending = pending_name(store);
        let Some(Some(transaction)) =
            store.load_record::<Option<Transaction>>(&pending, "object journal")?
        else {
            return Ok(());
        };
        if self
            .object_receipt(store, &transaction.receipt.id, transaction.operation)?
            .is_none()
        {
            if let Some(task) = &transaction.task {
                return self.recover_task(store, &transaction, task);
            }
            if let Some(relocation) = &transaction.relocation
                && self.read_change(&relocation.from)?.is_none()
            {
                let moved = transaction
                    .changes
                    .iter()
                    .find(|change| change.path == relocation.from)
                    .ok_or_else(|| error("invalid_receipt", "The journal has no source note."))?;
                if self.read_change(&relocation.to)? != moved.after {
                    return Err(stale());
                }
                self.relocate_object(&relocation.to, &relocation.from)?;
            }
            for change in transaction.changes.iter().rev() {
                if change.before != change.after && self.read_change(&change.path)? == change.after
                {
                    self.write_change(&change.path, &change.after, &change.before)?;
                }
            }
            if let Some(binary) = &transaction.binary
                && self.attachment_is_installed(binary)?
            {
                let (parent, name) = binary
                    .path
                    .rsplit_once('/')
                    .ok_or(VaultError::InvalidNotePath)?;
                let directory = self.folder_directory(parent, false)?;
                directory.remove_file(name)?;
                crate::durable::sync_directory_after(&directory, "deleted_file_directory")?;
            }
        }
        store.save_record(&pending, &Option::<Transaction>::None)?;
        Ok(())
    }
}

fn preview_id(fingerprint: &str) -> String {
    format!(
        "{fingerprint}-{:016x}{:016x}",
        crate::staging::random(),
        crate::staging::random()
    )
}

fn validate_id(id: &str) -> Result<(), VaultError> {
    if id.split_once('-').is_some_and(|(fingerprint, nonce)| {
        fingerprint.len() == 64
            && nonce.len() == 32
            && fingerprint
                .bytes()
                .chain(nonce.bytes())
                .all(|byte| byte.is_ascii_hexdigit())
    }) {
        Ok(())
    } else {
        Err(error("invalid_receipt", "Invalid object operation ID."))
    }
}

fn validate_path(path: &str) -> Result<(), VaultError> {
    pkm_core::portable::check_relative_path(path).map_err(|_| VaultError::InvalidNotePath)?;
    if path.split('/').any(|part| part.starts_with('.')) {
        return Err(VaultError::InvalidNotePath);
    }
    Ok(())
}

/// Whether `lines` (a task and its detail) stand in the note, whole and together.
fn has_lines(note: &str, lines: &str) -> bool {
    let wanted: Vec<&str> = lines.lines().collect();
    let note: Vec<&str> = note.lines().collect();
    note.windows(wanted.len().max(1)).any(|at| at == wanted)
}

#[cfg(test)]
mod tests {
    use super::*;

    thread_local! {
        pub(super) static AFTER_CHANGE: std::cell::Cell<Option<Box<dyn FnOnce()>>> =
            const { std::cell::Cell::new(None) };
    }

    const TASK_NOTE: &str = "\u{feff}# Plan\r\n- [ ] Call Ada #task [due:: 2026-12-30]\r\n  Her number\r\n\r\n  is new.\r\ntail";
    const TASK_LINKED: &str = "\u{feff}# Plan\r\n- [[Call Ada]]\r\ntail";

    fn task_vault(root: &Path) -> Vault {
        for folder in ["vault", "state"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        Vault::open_with_batch_state(root.join("vault"), root.join("state")).unwrap()
    }

    fn convert(vault: &Vault, id: &str) -> Result<ConvertTaskReceipt, VaultError> {
        let revision = Revision::of(TASK_NOTE.as_bytes()).to_string();
        vault.convert_task(id, "Plan.md", Some(&revision), Some(2), None, None)
    }

    #[test]
    fn a_refused_note_leaves_the_task_line() {
        let directory = tempfile::tempdir().unwrap();
        let mut vault = task_vault(directory.path());
        std::fs::create_dir(directory.path().join("vault/Own")).unwrap();
        let note = directory.path().join("vault/Own/Plan.md");
        std::fs::write(&note, TASK_NOTE).unwrap();
        // This client may change the note, but not write into `Tasks/`.
        let scope = crate::FolderScope::new(&["Own"]).unwrap();
        vault.set_scopes(None, Some(scope)).unwrap();
        let refused = vault
            .convert_task("c1", "Own/Plan.md", None, Some(2), None, None)
            .unwrap_err();
        assert_eq!(refused.code(), "out_of_scope");
        assert_eq!(std::fs::read_to_string(&note).unwrap(), TASK_NOTE);
        assert!(!directory.path().join("vault/Tasks").exists());
        // The refusal is not remembered: the same id may try again.
        vault.set_scopes(None, None).unwrap();
        vault
            .convert_task("c1", "Own/Plan.md", None, Some(2), None, None)
            .unwrap();
        assert_eq!(std::fs::read_to_string(&note).unwrap(), TASK_LINKED);
    }

    #[test]
    fn a_line_that_cannot_be_written_takes_the_new_note_back() {
        let directory = tempfile::tempdir().unwrap();
        let vault = task_vault(directory.path());
        let note = directory.path().join("vault/Plan.md");
        std::fs::write(&note, TASK_NOTE).unwrap();
        // Another program saves the note between the two writes.
        let theirs = format!("{TASK_NOTE}\r\nmore");
        let (path, text) = (note.clone(), theirs.clone());
        AFTER_CHANGE.set(Some(Box::new(move || std::fs::write(path, text).unwrap())));
        assert_eq!(convert(&vault, "c1").unwrap_err().code(), "conflict");
        assert_eq!(std::fs::read_to_string(&note).unwrap(), theirs);
        assert!(!directory.path().join("vault/Tasks/Call Ada.md").exists());
    }

    #[test]
    fn a_retry_answers_for_the_first_attempt() {
        let directory = tempfile::tempdir().unwrap();
        let vault = task_vault(directory.path());
        let note = directory.path().join("vault/Plan.md");
        std::fs::write(&note, TASK_NOTE).unwrap();
        let first = convert(&vault, "c1").unwrap();
        assert_eq!(convert(&vault, "c1").unwrap(), first);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), TASK_LINKED);
        let other = vault.convert_task("c1", "Plan.md", None, Some(7), None, None);
        assert!(matches!(other, Err(VaultError::BatchIdReused)));
        assert!(!directory.path().join("vault/Tasks/Call Ada 2.md").exists());
    }

    #[test]
    fn task_crash_driver() {
        if let Some(root) = std::env::var_os("PKM_TASK_CRASH_ROOT") {
            let _ = convert(&task_vault(Path::new(&root)), "c1");
            panic!("task crash point did not fire");
        }
    }

    #[test]
    #[cfg(debug_assertions)]
    fn a_conversion_cut_short_never_loses_the_task() {
        let object = "vault/Tasks/Call Ada.md";
        // What the note holds at the next start, and whether the copy stays.
        for (point, found, stays) in [
            ("object_journal_written", TASK_NOTE.to_owned(), false),
            ("object_file_written", TASK_NOTE.to_owned(), false),
            ("object_file_written", format!("{TASK_NOTE}\r\nmore"), false),
            ("object_file_written", TASK_LINKED.to_owned(), true),
            (
                "object_file_written",
                format!("{TASK_LINKED}\r\nmore"),
                true,
            ),
            ("object_file_written", "rewritten".to_owned(), true),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            task_vault(root);
            let note = root.join("vault/Plan.md");
            std::fs::write(&note, TASK_NOTE).unwrap();
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "object_transactions::tests::task_crash_driver",
                    "--nocapture",
                ])
                .env("PKM_TASK_CRASH_ROOT", root)
                .env("PKM_TEST_CRASH_AT", point)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                stderr.contains(&format!("aborting at crash point {point}")),
                "{stderr}"
            );
            assert_eq!(root.join(object).exists(), point == "object_file_written");
            std::fs::write(&note, &found).unwrap();
            let vault = task_vault(root);
            vault.recover_object_operations().unwrap();
            vault.recover_object_operations().unwrap();
            assert_eq!(std::fs::read_to_string(&note).unwrap(), found);
            assert_eq!(root.join(object).exists(), stays, "{point} {found:?}");
            // The retry with the first id ends in one note and one link.
            if found == TASK_NOTE || found == TASK_LINKED {
                assert_eq!(convert(&vault, "c1").unwrap().path, "Tasks/Call Ada.md");
                assert_eq!(std::fs::read_to_string(&note).unwrap(), TASK_LINKED);
                assert!(!root.join("vault/Tasks/Call Ada 2.md").exists());
            }
        }
    }

    #[test]
    fn schema_journal_recovers_after_each_publication_step() {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path()).unwrap();
        vault.seed_object_notebook(false).unwrap();
        std::fs::create_dir(root.path().join("Notes")).unwrap();
        for index in 0..3 {
            std::fs::write(
                root.path().join(format!("Notes/{index}.md")),
                "---\ntype: Note\n---\nbody",
            )
            .unwrap();
        }
        let action = SchemaChange::Add {
            key: "weight".into(),
            kind: pkm_objects::PropertyKind::Number,
            preset: Some(3.into()),
            target: None,
            choices: None,
            stars: None,
            many: false,
            auto: false,
        };
        let (_, transaction) = vault.build_schema_change("Note", &action).unwrap();
        let store = vault.object_store().unwrap();
        let pending = pending_name(store);
        let receipt = receipt_name(store, &transaction.receipt.id);
        for count in 0..=transaction.changes.len() {
            store.save_record(&pending, &Some(&transaction)).unwrap();
            for change in transaction.changes.iter().take(count) {
                vault
                    .write_change(&change.path, &change.before, &change.after)
                    .unwrap();
            }
            vault.recover_object_operations().unwrap();
            vault.recover_object_operations().unwrap();
            for change in &transaction.changes {
                assert_eq!(vault.read_change(&change.path).unwrap(), change.before);
            }
        }
        store.save_record(&pending, &Some(&transaction)).unwrap();
        vault
            .write_schema_files(&transaction.changes.iter().collect::<Vec<_>>(), false)
            .unwrap();
        store.publish_record(&pending, &receipt).unwrap();
        assert!(
            store
                .load_record::<Transaction>(&pending, "pending")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            vault
                .object_receipt(store, &transaction.receipt.id, Operation::Schema)
                .unwrap()
                .unwrap()
                .receipt
                .id,
            transaction.receipt.id
        );
        vault.recover_object_operations().unwrap();
        for change in &transaction.changes {
            assert_eq!(vault.read_change(&change.path).unwrap(), change.after);
        }
    }
}
