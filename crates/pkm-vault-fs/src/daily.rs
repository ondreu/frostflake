//! Daily notes through the shared write path: one note per day, created from
//! a template, with the unfinished tasks of the latest earlier note carried
//! over; listing and carry-over read only, and an external vault opened
//! read-only never creates.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use cap_fs_ext::DirExt;

use pkm_core::Note;
use pkm_daily::{DailyError, DailySettings};
use pkm_objects::dates::DAILY;
use pkm_objects::notebook::{NotebookKind, object_daily};
use pkm_objects::{ObjectTemplate, plan_object};
use pkm_rules::{DailyRule, daily_day};
use serde::Serialize;

use crate::batch::{BatchItem, BatchOperation, BatchOutcome, BatchRequest};
use crate::{Vault, VaultError};
use pkm_objects::LocalTime;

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
fn parse_cursor(
    cursor: &str,
    settings: &DailySettings,
    rule: Option<&DailyRule>,
) -> Result<(String, String), VaultError> {
    let (date, path) = cursor.split_once('\t').ok_or(VaultError::InvalidCursor)?;
    if path.is_empty() || daily_day(rule, settings, path).as_deref() != Some(date) {
        return Err(VaultError::InvalidCursor);
    }
    Ok((date.to_owned(), path.to_owned()))
}

impl Vault {
    /// The vault's rule for daily notes, and the caller's settings with that
    /// rule's folder and name format over them. Rules nobody can read must not
    /// keep the user from today's note: the settings alone hold then.
    pub(crate) fn ruled(
        &self,
        settings: &DailySettings,
    ) -> Result<(Option<DailyRule>, DailySettings), VaultError> {
        let rule = self.rules_or_none()?.daily;
        let settings = pkm_rules::daily_settings(rule.as_ref(), settings);
        Ok((rule, settings))
    }

    /// Where the daily note of `date` is or will be: with a rule of the
    /// vault's own, any note it finds for that day comes first.
    pub(crate) fn daily_note_path(
        &self,
        date: &str,
        settings: &DailySettings,
    ) -> Result<String, VaultError> {
        let (rule, settings) = self.ruled(settings)?;
        let path = pkm_daily::daily_path(date, &settings).map_err(VaultError::Daily)?;
        if rule.is_none() {
            return Ok(path);
        }
        let mut found: Vec<String> = self
            .days_by_name(rule.as_ref(), &settings)?
            .into_iter()
            .filter(|(day, _)| day == date)
            .map(|(_, path)| path)
            .collect();
        // Its own place first, then the order the listing shows.
        found.sort_by(|a, b| (*b == path).cmp(&(*a == path)).then_with(|| b.cmp(a)));
        found.retain(|path| self.is_daily(rule.as_ref(), path));
        Ok(found.into_iter().next().unwrap_or(path))
    }

    fn is_daily(&self, rule: Option<&DailyRule>, path: &str) -> bool {
        match rule {
            Some(daily) if !daily.rule.only_folders() => self
                .read_note(path)
                .is_ok_and(|note| pkm_rules::is_daily(rule, path, note.source())),
            _ => pkm_rules::is_daily(rule, path, ""),
        }
    }

    /// Opens the daily note of `date`, creating it from the settings' template
    /// when it does not exist, through the shared batch write path. A rule of
    /// the vault's own decides which note is the day's, where a new one goes
    /// and what it gets. An existing note is never changed. `writable` is the
    /// host's write permission: without it a missing note is refused with
    /// `read_only`.
    pub fn daily_note(
        &self,
        date: &str,
        settings: &DailySettings,
        now: Option<&str>,
        writable: bool,
    ) -> Result<DailyNoteReceipt, VaultError> {
        let path = self.daily_note_path(date, settings)?;
        let (rule, settings) = self.ruled(settings)?;
        self.open_daily(date, path, rule.as_ref(), &settings, now, writable)
    }

    /// [`Vault::daily_note`] exactly under `settings`, for an MCP caller who
    /// names them: the vault's own rule is left out.
    pub fn daily_note_under(
        &self,
        date: &str,
        settings: &DailySettings,
        now: Option<&str>,
        writable: bool,
    ) -> Result<DailyNoteReceipt, VaultError> {
        let path = pkm_daily::daily_path(date, settings).map_err(VaultError::Daily)?;
        self.open_daily(date, path, None, settings, now, writable)
    }

    /// [`Vault::daily_note`] for a capture, with nobody there to ask. `None`
    /// where the note would have to be made and the vault keeps its daily
    /// notes elsewhere than the settings say: the Daily view asks the user
    /// about that first. Notes of objects take the template of their type.
    pub fn daily_note_unasked(
        &self,
        date: &str,
        settings: &DailySettings,
        now: Option<&str>,
    ) -> Result<Option<DailyNoteReceipt>, VaultError> {
        match self.daily_note(date, settings, now, false) {
            Err(VaultError::ReadOnly) => {}
            found => return found.map(Some),
        }
        if self.rules()?.daily.is_none()
            && self
                .detected_daily_settings()
                .is_some_and(|own| own.folder != settings.folder || own.format != settings.format)
        {
            return Ok(None);
        }
        let mut settings = settings.clone();
        if self.notebook_kind()? == NotebookKind::Objects {
            settings.template = None;
        }
        self.daily_note(date, &settings, now, true).map(Some)
    }

    fn open_daily(
        &self,
        date: &str,
        path: String,
        rule: Option<&DailyRule>,
        settings: &DailySettings,
        now: Option<&str>,
        writable: bool,
    ) -> Result<DailyNoteReceipt, VaultError> {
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
        let objects = self.notebook_kind()? == NotebookKind::Objects;
        let earlier = if settings.carry_over {
            self.earlier_daily(rule, settings, date)?
        } else {
            Vec::new()
        };
        let now = crate::typed::resolve_now(now, None)?;
        let clock = crate::typed::local_time(&now)?;
        let time = format!("{:02}:{:02}", clock.hour, clock.minute);
        let template = match template {
            None if objects => self.typed_day(&path, date, clock),
            template => template,
        };
        let plan = pkm_daily::plan_daily_note(settings, date, &time, template.as_deref(), &earlier)
            .map_err(VaultError::Daily)?;
        let source = pkm_rules::stamp_daily(rule, plan.source, date).map_err(VaultError::Rule)?;
        let source = if objects {
            object_daily(&source)
        } else {
            source
        };
        let source = self.with_new_dates(source, &now)?;
        let created = self.create_daily_note(&path, &source)?;
        Ok(DailyNoteReceipt { path, created })
    }

    /// The daily notes, newest first, `limit` per page: those the vault's own
    /// rule finds, or those of the settings' folder. Files that are not daily
    /// notes of the format are skipped.
    pub fn list_daily_notes(
        &self,
        settings: &DailySettings,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DailyNotePage, VaultError> {
        let (rule, settings) = self.ruled(settings)?;
        self.daily_page(rule.as_ref(), &settings, cursor, limit)
    }

    /// [`Vault::list_daily_notes`] exactly under `settings`.
    pub fn list_daily_notes_under(
        &self,
        settings: &DailySettings,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DailyNotePage, VaultError> {
        self.daily_page(None, settings, cursor, limit)
    }

    fn daily_page(
        &self,
        rule: Option<&DailyRule>,
        settings: &DailySettings,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DailyNotePage, VaultError> {
        pkm_daily::validate(settings).map_err(VaultError::Daily)?;
        let limit = limit.clamp(1, MAX_DAILY_LIMIT);
        let cursor = cursor
            .map(|cursor| parse_cursor(cursor, settings, rule))
            .transpose()?;
        let mut found = self.daily_paths(rule, settings)?;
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

    /// Every daily note as `(date, path)`, in no order.
    fn daily_paths(
        &self,
        rule: Option<&DailyRule>,
        settings: &DailySettings,
    ) -> Result<Vec<(String, String)>, VaultError> {
        let mut found = self.days_by_name(rule, settings)?;
        if rule.is_some() {
            found.retain(|(_, path)| self.is_daily(rule, path));
        }
        Ok(found)
    }

    /// The notes whose names say a day: in the settings' folder, or with a
    /// rule anywhere outside the templates.
    fn days_by_name(
        &self,
        rule: Option<&DailyRule>,
        settings: &DailySettings,
    ) -> Result<Vec<(String, String)>, VaultError> {
        pkm_daily::validate(settings).map_err(VaultError::Daily)?;
        if rule.is_some() {
            let templates = self.templates_folder();
            return Ok(self
                .markdown_paths()?
                .into_iter()
                .filter(|path| !pkm_rules::is_template(path, &templates))
                .filter_map(|path| Some((daily_day(rule, settings, &path)?, path)))
                .collect());
        }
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
        rule: Option<&DailyRule>,
        settings: &DailySettings,
        date: &str,
    ) -> Result<Vec<(String, String)>, VaultError> {
        let mut found = self.daily_paths(rule, settings)?;
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let mut earlier = Vec::new();
        for (found_date, path) in found {
            if found_date.as_str() < date {
                // The planner knows a day by its place under the settings.
                let place =
                    pkm_daily::daily_path(&found_date, settings).map_err(VaultError::Daily)?;
                earlier.push((place, self.read_note(&path)?.into_source()));
            }
        }
        Ok(earlier)
    }

    /// What the template of the type Daily makes of this day. `None` where
    /// there is no such type or it cannot be used: that must not keep the
    /// user from today's note.
    fn typed_day(&self, path: &str, date: &str, clock: LocalTime) -> Option<String> {
        let set = self.object_types().ok()?;
        let kind = set.get(DAILY)?;
        let template = self.read_template(kind).ok()?;
        let mut numbers = date.split('-');
        let day = LocalTime {
            year: numbers.next()?.parse().ok()?,
            month: numbers.next()?.parse().ok()?,
            day: numbers.next()?.parse().ok()?,
            ..clock
        };
        let name = path.rsplit('/').next()?.strip_suffix(".md")?;
        let template = ObjectTemplate {
            kind,
            source: &template,
        };
        let made = plan_object(template, name, day, &BTreeMap::new()).ok()?;
        Some(made.source)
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
