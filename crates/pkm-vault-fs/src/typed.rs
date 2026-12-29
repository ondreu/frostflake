//! Typed creates: `create_note` batch items that a vault profile turns into
//! ordinary creates (see `pkm_profile` and `plan.md`, "Vault profiles").
//!
//! A batch resolves its typed items once, before anything is written, at
//! one `now` for the whole batch, which the batch journal keeps so a resend
//! lands on the same paths. Any typed item that cannot be made fails the
//! whole batch with nothing written.

use std::{
    io,
    path::{Component, Path, PathBuf},
};

use cap_fs_ext::DirExt;
use pkm_profile::{Additions, LocalTime, NewNote, Profile, ProfileError, Value};
use serde::Serialize;

use crate::{
    Vault, VaultError,
    batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest},
    search::fold,
};

/// Without a configured profile: one plain Note type at the vault's root.
pub(crate) fn default_profile() -> Profile {
    Profile::plain()
}

/// What `Vault::create_note` made: the note's vault path and revision.
#[derive(Debug, Serialize)]
pub struct NoteReceipt {
    pub path: String,
    pub revision: String,
}

/// One planned plain-note create: where it goes and its exact bytes.
#[derive(Debug)]
pub struct NotePlanInternal {
    pub path: String,
    pub source: String,
}

/// The planned create `Vault::create_note` writes (re-exported for hosts
/// that dry-run the same planning).
pub type NotePlan = NotePlanInternal;

/// What one `create_note` / template plan made, for hosts that dry-run it.
impl NotePlanInternal {
    pub fn path(&self) -> &str {
        &self.path
    }
    pub fn source(&self) -> &str {
        &self.source
    }
}

/// A template plan with the caret position (`{{cursor}}` in the rendered
/// template), for hosts that open the created note at the marker.
#[derive(Debug)]
pub struct TemplatePlan {
    pub path: String,
    pub source: String,
    /// Byte offset of `{{cursor}}` in `source`, when the template wrote one.
    pub cursor_byte: Option<usize>,
}

impl TemplatePlan {
    /// The plain create plan (path and source), dropping the caret offset.
    pub fn into_note_plan(self) -> NotePlanInternal {
        NotePlanInternal {
            path: self.path,
            source: self.source,
        }
    }
}

fn type_error(item_id: &str, code: &'static str, message: impl Into<String>) -> VaultError {
    VaultError::NoteType {
        item_id: item_id.to_owned(),
        code,
        message: message.into(),
    }
}

/// The batch's local time as RFC 3339 with its offset (and zone name, when
/// known): the caller's `now`, or the current time in `time_zone`, or in
/// this system's zone.
pub fn resolve_now(now: Option<&str>, time_zone: Option<&str>) -> Result<String, VaultError> {
    let invalid = |message: String| type_error("(batch)", "invalid_now", message);
    if let Some(now) = now {
        let pieces = jiff::fmt::temporal::Pieces::parse(now)
            .map_err(|error| invalid(format!("now must be RFC 3339 with an offset: {error}")))?;
        if pieces.offset().is_none() || pieces.time().is_none() {
            return Err(invalid(
                "now must include a time and a UTC offset, such as 2026-03-07T09:05:00+01:00"
                    .into(),
            ));
        }
        return Ok(now.to_owned());
    }
    let zoned = match time_zone {
        Some(name) => jiff::Timestamp::now()
            .in_tz(name)
            .map_err(|error| invalid(format!("unknown time zone {name:?}: {error}")))?,
        None => jiff::ZonedDateTime::now(),
    };
    Ok(zoned.to_string())
}

/// The wall-clock fields of a resolved `now`, in its own offset.
pub(crate) fn local_time(now: &str) -> Result<LocalTime, VaultError> {
    let pieces = jiff::fmt::temporal::Pieces::parse(now)
        .map_err(|error| type_error("(batch)", "invalid_now", error.to_string()))?;
    let date = pieces.date();
    let time = pieces.time().unwrap_or_default();
    Ok(LocalTime {
        year: u16::try_from(date.year()).unwrap_or(0),
        month: date.month() as u8,
        day: date.day() as u8,
        hour: time.hour() as u8,
        minute: time.minute() as u8,
    })
}

/// The IANA zone named in a resolved `now`, if any.
pub fn time_zone_of(now: &str) -> Option<String> {
    let pieces = jiff::fmt::temporal::Pieces::parse(now).ok()?;
    match pieces.time_zone_annotation()?.kind() {
        jiff::fmt::temporal::TimeZoneAnnotationKind::Named(name) => Some(name.as_str().to_owned()),
        _ => None,
    }
}

impl Vault {
    /// The note a `create_note` item would create at `now` (a resolved
    /// time, see [`resolve_now`]), without checking the vault.
    pub fn plan_note(
        &self,
        item_id: &str,
        note_type: &str,
        title: &str,
        metadata: &serde_json::Map<String, serde_json::Value>,
        body: Option<&str>,
        now: &str,
    ) -> Result<NewNote, VaultError> {
        if self.notebook_kind()? == pkm_objects::notebook::NotebookKind::Objects {
            let set = self.object_types()?;
            let kind = set
                .get(note_type)
                .ok_or_else(|| type_error(item_id, "unknown_type", "Unknown object type."))?;
            let template = self.read_template(kind)?;
            let mut vars = std::collections::BTreeMap::new();
            for (key, value) in metadata {
                let property = kind
                    .properties
                    .iter()
                    .find(|property| property.key == *key)
                    .ok_or_else(|| {
                        type_error(
                            item_id,
                            "unknown_metadata",
                            format!("Unknown property {key:?}."),
                        )
                    })?;
                let value = pkm_objects::property_value(key, property.value_kind(), value)
                    .map_err(crate::objects::object_kind_error)?;
                vars.insert(
                    key.clone(),
                    match value {
                        serde_json::Value::String(text) => text,
                        other => other.to_string(),
                    },
                );
            }
            let mut plan = pkm_objects::plan_object(
                pkm_objects::ObjectTemplate {
                    kind,
                    source: &template,
                },
                title,
                local_time(now)?,
                &vars,
            )
            .map_err(|error| type_error(item_id, error.code(), error.to_string()))?;
            if let Some(body) = body.filter(|body| !body.is_empty()) {
                plan.source.push_str("\n\n");
                plan.source.push_str(body);
            }
            return Ok(NewNote {
                path: plan.path,
                source: self.with_new_dates(plan.source, now)?,
                metadata: Vec::new(),
                missing_required: Vec::new(),
            });
        }
        let error = |error: ProfileError| type_error(item_id, error.code(), error.to_string());
        let additions = Additions::from_json(metadata, body).map_err(error)?;
        let mut note = self
            .profile
            .new_note_with(note_type, title, local_time(now)?, &additions)
            .map_err(error)?;
        note.source = self.with_new_dates(note.source, now)?;
        Ok(note)
    }

    /// Replaces every `create_note` item with the plain create it stands
    /// for. Fails, before anything is written, when any cannot be made.
    pub(crate) fn resolve_typed(
        &self,
        request: &mut BatchRequest,
        now: &str,
    ) -> Result<(), VaultError> {
        for item in &mut request.items {
            let BatchOperation::CreateNote {
                note_type,
                title,
                metadata,
                body,
            } = &item.operation
            else {
                continue;
            };
            let note = self.plan_note(
                &item.item_id,
                note_type,
                title,
                metadata,
                body.as_deref(),
                now,
            )?;
            if !note.missing_required.is_empty() {
                return Err(type_error(
                    &item.item_id,
                    "missing_required",
                    format!(
                        "the {note_type} type requires {}",
                        note.missing_required.join(", ")
                    ),
                ));
            }
            if !item.path.is_empty() && item.path != note.path {
                return Err(type_error(
                    &item.item_id,
                    "path_mismatch",
                    format!("the type places this note at {:?}", note.path),
                ));
            }
            item.path = note.path;
            item.operation = BatchOperation::Create {
                source: note.source,
                create_folders: true,
            };
        }
        Ok(())
    }

    /// Creates one plain note (T5): the type's folder, file name, and
    /// template from [`Vault::plan_note`] — the same planner MCP
    /// `create_note` uses — written through the batch create path, so the
    /// bytes and the refusal codes (`exists`, `equivalent_exists`, the
    /// template and title refusals) match MCP for the same request.
    /// `folder` places the note instead of the type's folder when given;
    /// `template_path` renders that vault note (the shared template
    /// renderer, planned here) instead of the type's template, with `body`
    /// appended after it.
    pub fn create_note(
        &self,
        title: &str,
        folder: Option<&str>,
        body: &str,
        template_path: Option<&str>,
        now: &str,
    ) -> Result<crate::NoteReceipt, VaultError> {
        let now = resolve_now(Some(now), None)?;
        let notebook = self.notebook_kind()?;
        let mut planned = if let Some(template) = template_path {
            self.plan_note_from_template(title, folder, body, template, &now)?
        } else {
            let note =
                self.plan_note("note", "Note", title, &empty_metadata(), Some(body), &now)?;
            let path = match folder {
                Some(folder) => {
                    let folder = validated_note_folder(folder)?;
                    let name = note
                        .path
                        .rsplit('/')
                        .next()
                        .ok_or(VaultError::InvalidNotePath)?;
                    if folder.is_empty() {
                        name.to_owned()
                    } else {
                        format!("{folder}/{name}")
                    }
                }
                None => note.path.clone(),
            };
            if !note.missing_required.is_empty() {
                // The plain Note type declares nothing required; a
                // configured profile's Note may. MCP refuses the same
                // way (missing_required), never half-creates.
                return Err(type_error(
                    "note",
                    "missing_required",
                    format!(
                        "the Note type requires {}",
                        note.missing_required.join(", ")
                    ),
                ));
            }
            crate::NotePlan {
                path,
                source: note.source,
            }
        };
        if notebook == pkm_objects::notebook::NotebookKind::Objects {
            let type_name = pkm_retrieval::metadata::frontmatter(&planned.source)
                .and_then(|block| block.value)
                .and_then(|fields| {
                    fields
                        .get("type")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| "Note".into());
            let set = self.object_types()?;
            let kind = set.get(&type_name).ok_or_else(|| {
                type_error(
                    "note",
                    "unknown_type",
                    "The template names an unknown object type.",
                )
            })?;
            planned.path = notebook.file_path(&planned.path, Some(&kind.plural));
            if let Some(edit) = pkm_retrieval::metadata::edit_frontmatter(
                &planned.source,
                &serde_json::Map::from_iter([("type".into(), type_name.into())]),
                &[],
            )
            .map_err(|code| type_error("note", code, "Invalid frontmatter."))?
            {
                planned
                    .source
                    .replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
            }
        }
        planned.source = self.with_new_dates(planned.source, &now)?;
        // A fresh batch id per call: a resend of MCP's create_note replays
        // its journal, but this host create is a new user action — a second
        // one must refuse `exists`, never silently succeed.
        let stamp = format!(
            "note-{}-{}",
            crate::batch::batch_fingerprint(&(title, folder, body, template_path, &now))?,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let request = BatchRequest {
            batch_id: stamp.clone(),
            items: vec![BatchItem {
                item_id: "note".into(),
                path: planned.path.clone(),
                operation: BatchOperation::Create {
                    source: planned.source,
                    create_folders: true,
                },
            }],
            reason: Some("New note".into()),
            now: Some(now),
            time_zone: None,
        };
        let result = self.apply_batch_with_fingerprint(request, &stamp)?;
        let item = result
            .items
            .into_iter()
            .next()
            .ok_or(VaultError::InvalidBatch)?;
        match item.outcome {
            BatchOutcome::Applied { revision, .. } => Ok(crate::NoteReceipt {
                path: planned.path,
                revision,
            }),
            BatchOutcome::Rejected {
                reason,
                related_path,
                ..
            } => {
                let code: &'static str = if reason == "equivalent_exists"
                    && related_path.as_deref() == Some(planned.path.as_str())
                {
                    "exists"
                } else {
                    match reason.as_str() {
                        // The batch's collision reasons, as MCP reports them.
                        "exists" => "exists",
                        "equivalent_exists" => "equivalent_exists",
                        "equivalent_folder_exists" => "equivalent_folder_exists",
                        "case_collision" => "exists",
                        "out_of_scope" => "out_of_scope",
                        "unportable_path" | "invalid_note_path" => "unsafe_path",
                        _ => "not_created",
                    }
                };
                Err(type_error(
                    "note",
                    code,
                    format!("the note was not created: {reason}"),
                ))
            }
            BatchOutcome::Skipped { reason, .. } => Err(type_error(
                "note",
                "not_created",
                format!("the note was not created: {reason}"),
            )),
        }
    }

    /// Plans a note from a vault template: the template's text rendered with
    /// the shared note-template variables (every built-in, `{{date:FORMAT}}`,
    /// `{{cursor}}`), the caller's `body` appended after it, at
    /// `folder/title.md` (the title made a safe file name exactly as a typed
    /// create makes it). A missing template is `template_missing`; a missing
    /// folder is `template_folder_missing`, as daily notes refuse them.
    /// `kind` is the `{{type}}` value (empty for a plain new note). The
    /// returned plan carries the `{{cursor}}` byte offset, when written.
    pub fn plan_note_from_template(
        &self,
        title: &str,
        folder: Option<&str>,
        body: &str,
        template_path: &str,
        now: &str,
    ) -> Result<crate::NotePlan, VaultError> {
        Ok(self
            .plan_template_note(title, folder, body, template_path, "", now)?
            .into_note_plan())
    }

    /// [`Vault::plan_note_from_template`] with the `{{type}}` value and the
    /// cursor position kept.
    pub fn plan_template_note(
        &self,
        title: &str,
        folder: Option<&str>,
        body: &str,
        template_path: &str,
        kind: &str,
        now: &str,
    ) -> Result<TemplatePlan, VaultError> {
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = pkm_profile::file_name_part(&title);
        if name.is_empty() || !name.chars().any(char::is_alphanumeric) {
            return Err(type_error(
                "note",
                "invalid_title",
                "the title has no characters a file name can use",
            ));
        }
        let parent = template_path.rsplit_once('/').map_or("", |(p, _)| p);
        if !self.daily_folder_exists(parent)? {
            return Err(type_error(
                "note",
                "template_folder_missing",
                format!("the template folder {parent:?} is not in the vault"),
            ));
        }
        let template = match self.read_note(template_path) {
            Ok(note) => note.into_source(),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Err(type_error(
                    "note",
                    "template_missing",
                    format!("the template note {template_path:?} is not in the vault"),
                ));
            }
            Err(VaultError::NotRegularFile) => {
                return Err(type_error(
                    "note",
                    "template_missing",
                    format!("the template note {template_path:?} is not in the vault"),
                ));
            }
            Err(error) => return Err(error),
        };
        let clock = local_time(now)?;
        let date = format!("{:04}-{:02}-{:02}", clock.year, clock.month, clock.day);
        let time = format!("{:02}:{:02}", clock.hour, clock.minute);
        let rendered = pkm_daily::render_note(&template, &title, kind, &time, &date)
            .map_err(|error| type_error("note", error.code(), error.to_string()))?;
        let mut source = rendered.text;
        let cursor_byte = rendered.cursor_byte;
        if !body.is_empty() {
            if !source.is_empty() && !source.ends_with('\n') {
                source.push('\n');
            }
            if !source.is_empty() && !source.ends_with("\n\n") {
                source.push('\n');
            }
            source.push_str(body);
            if !body.ends_with('\n') {
                source.push('\n');
            }
        }
        let folder = validated_note_folder(folder.unwrap_or(""))?;
        let path = if folder.is_empty() {
            format!("{name}.md")
        } else {
            format!("{folder}/{name}.md")
        };
        Ok(TemplatePlan {
            path,
            source,
            cursor_byte,
        })
    }
}

fn empty_metadata() -> serde_json::Map<String, serde_json::Value> {
    serde_json::Map::new()
}

/// The folder a plain create places its note in: vault-relative segments
/// only, never hidden, never escaping. `""` (or only slashes) is the root.
fn validated_note_folder(folder: &str) -> Result<String, VaultError> {
    let folder = folder.trim_matches('/');
    if folder.is_empty() {
        return Ok(String::new());
    }
    if folder
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.'))
    {
        return Err(type_error(
            "note",
            "unsafe_path",
            format!("{folder:?} is not a folder in the vault"),
        ));
    }
    pkm_core::portable::check_relative_path(folder).map_err(|_| {
        type_error(
            "note",
            "unsafe_path",
            format!("{folder:?} is not a folder in the vault"),
        )
    })?;
    Ok(folder.to_owned())
}

/// Whether the batch has typed items, so it needs a `now`.
pub(crate) fn has_typed(request: &BatchRequest) -> bool {
    request
        .items
        .iter()
        .any(|item| matches!(item.operation, BatchOperation::CreateNote { .. }))
}

impl Vault {
    /// Walks the folders of a new note at `path`, creating missing ones when
    /// `create` is set. Folders that exist must be plain folders (never
    /// symlinks). A missing folder whose name matches an existing sibling up
    /// to case or Unicode form is not created: returns that sibling's path,
    /// so the note never lands beside a near-duplicate folder.
    pub(crate) fn new_note_folders(
        &self,
        path: &Path,
        create: bool,
    ) -> Result<Option<String>, VaultError> {
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        if !Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        {
            return Err(VaultError::InvalidNotePath);
        }
        let mut directory = self.root.try_clone()?;
        let mut prefix = String::new();
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            let folder_name = folder.to_str().ok_or(VaultError::InvalidNotePath)?;
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let key = fold(folder_name);
                    for entry in directory.entries()? {
                        let entry = entry?;
                        let other = entry.file_name();
                        if other.to_str().is_some_and(|other| fold(other) == key) {
                            return Ok(Some(format!("{prefix}{}", other.to_string_lossy())));
                        }
                    }
                    if !create {
                        // Nothing deeper exists yet, so nothing else can collide.
                        return Ok(None);
                    }
                    directory.create_dir(folder)?;
                    crate::durable::sync_directory_after(&directory, "created_folder")?;
                    directory = directory.open_dir_nofollow(folder)?;
                }
                Err(error) => return Err(error.into()),
            }
            prefix.push_str(folder_name);
            prefix.push('/');
        }
        Ok(None)
    }
}

/// Where the apps and MCP look for a vault's profile when none is named:
/// app configuration outside the vault (`PKM_PROFILE_DIR`, else
/// `profiles` in [`app_config_dir`]), in a file named by the vault's ID.
pub fn default_profile_path(vault: &Path) -> Option<PathBuf> {
    let dir =
        env_dir("PKM_PROFILE_DIR").or_else(|| app_config_dir().map(|dir| dir.join("profiles")))?;
    Some(dir.join(format!("{}.json", crate::vault_id(vault))))
}

/// The app's configuration folder, outside every vault, shared by the apps
/// and MCP: `PKM_CONFIG_DIR` (tests point it at a private folder), else
/// `$XDG_CONFIG_HOME/frostflake`, `~/.config/frostflake`, or
/// `%APPDATA%\frostflake`.
pub fn app_config_dir() -> Option<PathBuf> {
    config_dir_from(env_dir)
}

fn config_dir_from(var: impl Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    var("PKM_CONFIG_DIR")
        .or_else(|| var("XDG_CONFIG_HOME").map(|dir| dir.join("frostflake")))
        .or_else(|| var("HOME").map(|dir| dir.join(".config/frostflake")))
        .or_else(|| var("APPDATA").map(|dir| dir.join("frostflake")))
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Reads and checks a profile file (JSON).
pub fn read_profile(path: &Path) -> Result<Profile, VaultError> {
    let invalid = |message: String| -> VaultError {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("the profile file is not valid: {message}"),
        )
        .into()
    };
    let text = std::fs::read(path)?;
    let profile: Profile =
        serde_json::from_slice(&text).map_err(|error| invalid(error.to_string()))?;
    profile
        .check()
        .map_err(|error| invalid(error.to_string()))?;
    Ok(profile)
}

/// The profile named by `explicit`, else the one at the default path when
/// that file exists, else `None` (the built-in default applies).
pub fn find_profile(vault: &Path, explicit: Option<&Path>) -> Result<Option<Profile>, VaultError> {
    if let Some(path) = explicit {
        return read_profile(path).map(Some);
    }
    match default_profile_path(vault) {
        Some(path) if path.is_file() => read_profile(&path).map(Some),
        _ => Ok(None),
    }
}

/// The SHA-256 of a profile's JSON, so every client can show which profile
/// it uses.
pub fn profile_hash(profile: &Profile) -> String {
    let text = serde_json::to_string(profile).unwrap_or_default();
    pkm_core::Note::from_source(text).revision().to_string()
}

/// The note types a client may create, for `list_note_types` and the apps.
#[derive(Debug, Serialize)]
pub struct NoteTypes {
    pub profile_hash: String,
    pub preset: &'static str,
    pub nesting: u8,
    pub structure: u8,
    pub variables: Vec<&'static str>,
    pub types: Vec<NoteTypeInfo>,
}

#[derive(Debug, Serialize)]
pub struct NoteTypeInfo {
    pub name: String,
    pub folder: String,
    pub file_name: String,
    pub metadata: Vec<PropertyDefault>,
    pub required: Vec<String>,
    pub template: String,
    pub additional_properties: bool,
    /// Where a note titled "Example" would go now, when the type can place one.
    pub example_path: Option<String>,
    /// Whether this client may create the type: writes are enabled and the
    /// example path lies in the write scope.
    pub available: bool,
}

#[derive(Debug, Serialize)]
pub struct PropertyDefault {
    pub key: String,
    pub default: Value,
}

impl Vault {
    /// The profile's note types; `can_create` says whether this client may
    /// write at all.
    pub fn note_types(&self, can_create: bool) -> Result<NoteTypes, VaultError> {
        let now = resolve_now(None, None)?;
        let empty = serde_json::Map::new();
        let types = self
            .profile
            .object_types()
            .into_iter()
            .map(|kind| {
                let example_path = self
                    .plan_note("example", &kind.name, "Example", &empty, None, &now)
                    .ok()
                    .map(|note| note.path);
                let available = can_create
                    && example_path
                        .as_deref()
                        .is_some_and(|path| self.access.can_write(path));
                NoteTypeInfo {
                    metadata: kind
                        .metadata
                        .into_iter()
                        .map(|(key, default)| PropertyDefault { key, default })
                        .collect(),
                    name: kind.name,
                    folder: kind.folder,
                    file_name: kind.file_name,
                    required: kind.required,
                    template: kind.template,
                    additional_properties: kind.additional_properties,
                    example_path,
                    available,
                }
            })
            .collect();
        Ok(NoteTypes {
            profile_hash: profile_hash(&self.profile),
            preset: self.profile.layout_name(),
            nesting: self.profile.nesting,
            structure: self.profile.structure,
            variables: pkm_profile::VARIABLES.to_vec(),
            types,
        })
    }
}

#[cfg(test)]
mod config_dir_tests {
    use super::*;

    #[test]
    fn pkm_config_dir_comes_before_the_platform_folders() {
        let vars = |set: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                set.iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| PathBuf::from(value))
            }
        };
        const ALL: [(&str, &str); 3] = [
            ("PKM_CONFIG_DIR", "/tmp/test-config"),
            ("XDG_CONFIG_HOME", "/home/a/.xdg"),
            ("HOME", "/home/a"),
        ];
        assert_eq!(
            config_dir_from(vars(&ALL)),
            Some(PathBuf::from("/tmp/test-config"))
        );
        assert_eq!(
            config_dir_from(vars(&ALL[1..])),
            Some(PathBuf::from("/home/a/.xdg/frostflake"))
        );
        assert_eq!(
            config_dir_from(vars(&ALL[2..])),
            Some(PathBuf::from("/home/a/.config/frostflake"))
        );
        assert_eq!(
            config_dir_from(vars(&[("APPDATA", "C:/Users/a/AppData/Roaming")])),
            Some(PathBuf::from("C:/Users/a/AppData/Roaming/frostflake"))
        );
        assert_eq!(config_dir_from(vars(&[])), None);
    }
}
