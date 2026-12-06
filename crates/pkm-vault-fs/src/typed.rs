//! Typed creates: `create_note` batch items that a vault profile turns into
//! ordinary creates (see `pkm_profile` and `plan.md`, "Vault profiles").
//!
//! A batch resolves its typed items once, before anything is written, at
//! one `now` for the whole batch, which the batch journal keeps so a resend
//! lands on the same paths. Any typed item that cannot be made fails the
//! whole batch with nothing written.

use std::{
    io,
    path::{Component, Path},
};

use cap_fs_ext::DirExt;
use pkm_profile::{Additions, LocalTime, NewNote, Preset, Profile, ProfileError, Value};

use crate::{
    Vault, VaultError,
    batch::{BatchOperation, BatchRequest},
    search::fold,
};

/// Without a configured profile: one plain Note type at the vault's root.
pub(crate) fn default_profile() -> Profile {
    Profile {
        preset: Preset::Kepano,
        nesting: 0,
        structure: 0,
        custom_types: Vec::new(),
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
fn local_time(now: &str) -> Result<LocalTime, VaultError> {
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

fn additions(
    item_id: &str,
    metadata: &serde_json::Map<String, serde_json::Value>,
    body: Option<&str>,
) -> Result<Additions, VaultError> {
    let scalar = |key: &str, value: &serde_json::Value| -> Result<String, VaultError> {
        match value {
            serde_json::Value::String(text) => Ok(text.clone()),
            serde_json::Value::Number(number) => Ok(number.to_string()),
            serde_json::Value::Bool(flag) => Ok(flag.to_string()),
            serde_json::Value::Null => Ok(String::new()),
            _ => Err(type_error(
                item_id,
                "invalid_metadata",
                format!("{key:?} must be text, a number, true or false, or a list of those"),
            )),
        }
    };
    let mut values = Vec::with_capacity(metadata.len());
    for (key, value) in metadata {
        let value = match value {
            serde_json::Value::Array(items) => Value::List(
                items
                    .iter()
                    .map(|item| scalar(key, item))
                    .collect::<Result<_, _>>()?,
            ),
            value => Value::Text(scalar(key, value)?),
        };
        values.push((key.clone(), value));
    }
    Ok(Additions {
        metadata: values,
        body: body.map(str::to_owned),
    })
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
        let additions = additions(item_id, metadata, body)?;
        self.profile
            .new_note_with(note_type, title, local_time(now)?, &additions)
            .map_err(|error| {
                let code = match &error {
                    ProfileError::UnknownType(_) => "unknown_type",
                    ProfileError::UnknownMetadata(_) | ProfileError::InvalidMetadata(_) => {
                        "invalid_metadata"
                    }
                    ProfileError::EmptyTitle => "invalid_title",
                    ProfileError::InvalidFolder(_) => "unsafe_path",
                    ProfileError::UnknownVariable(_)
                    | ProfileError::Unclosed(_)
                    | ProfileError::InvalidLevel => "invalid_profile",
                };
                type_error(item_id, code, error.to_string())
            })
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
