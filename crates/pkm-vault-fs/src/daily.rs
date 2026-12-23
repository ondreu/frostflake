//! Daily notes through the shared write path: one note per day, created from
//! a template, with the unfinished tasks of the latest earlier note carried
//! over; listing and carry-over read only, and an external vault opened
//! read-only never creates.

use std::io;
use std::path::Path;

use cap_fs_ext::DirExt;

use pkm_core::Note;
use pkm_daily::{DailyError, DailySettings};
use serde::Serialize;

use crate::batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest};
use crate::{Vault, VaultError};

/// Daily notes per page at most.
pub const MAX_DAILY_LIMIT: usize = 100;

/// What `daily_note` did: the note's path, and whether it was created.
#[derive(Debug, Serialize)]
pub struct DailyNoteReceipt {
    pub path: String,
    pub created: bool,
}

/// One daily note of a page: its date and vault path.
#[derive(Debug, Serialize)]
pub struct DailyNoteEntry {
    pub date: String,
    pub path: String,
}

/// A page of daily notes, newest first.
#[derive(Debug, Serialize)]
pub struct DailyNotePage {
    pub notes: Vec<DailyNoteEntry>,
    /// Pass back to continue after the last note; `null` on the last page.
    pub next: Option<String>,
}

impl DailyNotePage {
    /// The page's vault paths, in order.
    pub fn paths(&self) -> Vec<String> {
        self.notes.iter().map(|note| note.path.clone()).collect()
    }
}

/// A daily-note page cursor: the date and path of the last returned note.
fn parse_cursor(cursor: &str, settings: &DailySettings) -> Result<(String, String), VaultError> {
    let (date, path) = cursor.split_once('\t').ok_or(VaultError::InvalidCursor)?;
    if path.is_empty() || pkm_daily::daily_date(path, settings).as_deref() != Some(date) {
        return Err(VaultError::InvalidCursor);
    }
    Ok((date.to_owned(), path.to_owned()))
}

impl Vault {
    /// Opens the daily note of `date`, creating it from the settings' template
    /// when it does not exist, through the shared batch write path. An
    /// existing note is never changed. `writable` is the host's write
    /// permission: without it a missing note is refused with `read_only`.
    pub fn daily_note(
        &self,
        date: &str,
        settings: &DailySettings,
        now: Option<&str>,
        writable: bool,
    ) -> Result<DailyNoteReceipt, VaultError> {
        let path = pkm_daily::daily_path(date, settings).map_err(VaultError::Daily)?;
        match self.read_note(&path) {
            Ok(_) => {
                return Ok(DailyNoteReceipt {
                    path,
                    created: false,
                });
            }
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        if !writable {
            return Err(VaultError::ReadOnly);
        }
        self.check_write(Path::new(&path))?;
        let template = settings
            .template
            .as_deref()
            .map(|template| self.daily_template(template))
            .transpose()?;
        let earlier = if settings.carry_over {
            self.earlier_daily(settings, date)?
        } else {
            Vec::new()
        };
        let now = crate::typed::resolve_now(now, None)?;
        let clock = crate::typed::local_time(&now)?;
        let time = format!("{:02}:{:02}", clock.hour, clock.minute);
        let plan = pkm_daily::plan_daily_note(settings, date, &time, template.as_deref(), &earlier)
            .map_err(VaultError::Daily)?;
        let source = self.with_new_dates(plan.source, &now)?;
        let created = self.create_daily_note(&path, &source)?;
        Ok(DailyNoteReceipt { path, created })
    }

    /// The daily notes of the settings' folder, newest first, `limit` per
    /// page. Files that are not daily notes of the format are skipped.
    pub fn list_daily_notes(
        &self,
        settings: &DailySettings,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DailyNotePage, VaultError> {
        pkm_daily::validate(settings).map_err(VaultError::Daily)?;
        let limit = limit.clamp(1, MAX_DAILY_LIMIT);
        let cursor = cursor
            .map(|cursor| parse_cursor(cursor, settings))
            .transpose()?;
        let mut found = self.daily_paths(settings)?;
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let after = |(date, path): &(String, String)| match &cursor {
            None => true,
            Some((cursor_date, cursor_path)) => {
                date < cursor_date || (date == cursor_date && path < cursor_path)
            }
        };
        let selected: Vec<&(String, String)> = found.iter().filter(|entry| after(entry)).collect();
        let more = selected.len() > limit;
        let page = &selected[..selected.len().min(limit)];
        let next = more.then(|| {
            let (date, path) = page.last().expect("a full page");
            format!("{date}\t{path}")
        });
        Ok(DailyNotePage {
            notes: page
                .iter()
                .map(|(date, path)| DailyNoteEntry {
                    date: date.clone(),
                    path: path.clone(),
                })
                .collect(),
            next,
        })
    }

    /// Every daily note of the settings' folder, oldest or newest first
    /// undetermined, as `(date, path)`.
    fn daily_paths(&self, settings: &DailySettings) -> Result<Vec<(String, String)>, VaultError> {
        pkm_daily::validate(settings).map_err(VaultError::Daily)?;
        let folder = settings.folder.trim_end_matches('/');
        let (directory, prefix) = if folder.is_empty() {
            (self.root.try_clone()?, String::new())
        } else {
            if !self.access.may_enter(folder) {
                return Err(VaultError::OutOfScope);
            }
            let mut opened = self.root.try_clone()?;
            for part in folder.split('/') {
                if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
                    return Err(VaultError::InvalidNotePath);
                }
                match opened.open_dir_nofollow(part) {
                    Ok(child) => opened = child,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        return Ok(Vec::new());
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            (opened, format!("{folder}/"))
        };
        let mut found = Vec::new();
        crate::search::visit_files(
            &directory,
            &prefix,
            &self.access,
            true,
            &mut |_, _, path| {
                if let Some(date) = pkm_daily::daily_date(path, settings) {
                    found.push((date, path.to_owned()));
                }
                Ok(())
            },
        )?;
        Ok(found)
    }

    /// Every daily note before `date`, newest first, with its source, for
    /// carry-over: the planner picks tasks newest-first and dedupes them
    /// (a task skipped for a day is still found in an older note; a
    /// settled newer copy blocks the older open one).
    fn earlier_daily(
        &self,
        settings: &DailySettings,
        date: &str,
    ) -> Result<Vec<(String, String)>, VaultError> {
        let mut found = self.daily_paths(settings)?;
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let mut earlier = Vec::new();
        for (found_date, path) in found {
            if found_date.as_str() < date {
                earlier.push((path.clone(), self.read_note(&path)?.into_source()));
            }
        }
        Ok(earlier)
    }

    /// The template note's source; a missing folder or file is a typed error,
    /// never a crash.
    fn daily_template(&self, template: &str) -> Result<String, VaultError> {
        let parent = template.rsplit_once('/').map_or("", |(parent, _)| parent);
        if !self.daily_folder_exists(parent)? {
            return Err(VaultError::Daily(DailyError::TemplateFolderMissing(
                parent.to_owned(),
            )));
        }
        match self.read_note(template) {
            Ok(note) => Ok(note.into_source()),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => Err(
                VaultError::Daily(DailyError::TemplateFileMissing(template.to_owned())),
            ),
            Err(VaultError::NotRegularFile) => Err(VaultError::Daily(
                DailyError::TemplateFileMissing(template.to_owned()),
            )),
            Err(error) => Err(error),
        }
    }

    /// Whether a vault folder exists, looking through symbolic links never.
    pub(crate) fn daily_folder_exists(&self, folder: &str) -> Result<bool, VaultError> {
        let folder = folder.trim_matches('/');
        if folder.is_empty() {
            return Ok(true);
        }
        let mut directory = self.root.try_clone()?;
        for part in folder.split('/') {
            if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
                return Err(VaultError::InvalidNotePath);
            }
            match directory.open_dir_nofollow(part) {
                Ok(child) => directory = child,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                    ) =>
                {
                    return Ok(false);
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(true)
    }

    /// Creates the note through the shared batch write path, as `create_note`
    /// and the desktop's shared text do. `false` when the note appeared
    /// between the existence check and the write: it is then opened, not
    /// rewritten.
    fn create_daily_note(&self, path: &str, source: &str) -> Result<bool, VaultError> {
        let hash = Note::from_source(format!("{path}\n{source}"))
            .revision()
            .to_string();
        let request = BatchRequest {
            batch_id: format!("daily-{}", &hash[..24]),
            items: vec![BatchItem {
                item_id: "daily".into(),
                path: path.to_owned(),
                operation: BatchOperation::Create {
                    source: source.to_owned(),
                    create_folders: true,
                },
            }],
            reason: Some("Daily note".into()),
            now: None,
            time_zone: None,
        };
        let result = self.apply_batch(request)?;
        let item = result
            .items
            .into_iter()
            .next()
            .ok_or(VaultError::InvalidBatch)?;
        match item.outcome {
            BatchOutcome::Applied { .. } => Ok(true),
            BatchOutcome::Rejected { reason, .. } => {
                // A note at the exact path that appeared meanwhile is the one
                // the caller asked to open; anything else is refused.
                if self.read_note(path).is_ok() {
                    Ok(false)
                } else {
                    Err(VaultError::DailyRejected(reason))
                }
            }
            BatchOutcome::Skipped { reason, .. } => Err(VaultError::DailyRejected(reason)),
        }
    }

    /// The daily-notes settings a caller who passes none gets: the
    /// defaults (`Daily/`, `YYYY-MM-DD`), never the detected convention.
    /// A detected vault convention (`.obsidian/daily-notes.json`, the
    /// Periodic Notes plugin, or the date-named notes this vault already
    /// has) is adopted only by an explicit choice — the desktop's
    /// "Use them" action or a caller passing settings — because creating
    /// a note under a convention nobody chose would invent a note the
    /// user never asked for. The one exception is MCP, which resolves
    /// the detected convention itself when its caller omits settings
    /// (the documented behaviour for following an external vault's own
    /// structure); it never goes through this fallback.
    pub fn daily_settings(&self) -> DailySettings {
        DailySettings::default()
    }

    /// The detected daily convention as settings (folder, format,
    /// template; never carry-over), when this vault has one. Only MCP
    /// resolves omitted settings through this — the documented
    /// behaviour for following an external vault's own structure. The
    /// app UI never does: it passes its effective settings, or adopts
    /// the convention only after the user chose "Use them".
    #[doc(hidden)]
    pub fn detected_daily_settings(&self) -> Option<DailySettings> {
        self.detect_conventions()
            .daily
            .map(|detected| DailySettings {
                folder: detected.folder,
                format: detected.date_format,
                template: detected.template,
                carry_over: false,
            })
    }
}
