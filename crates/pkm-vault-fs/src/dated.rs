//! Finding notes by the day they are about, which is not when the file was
//! written: the day a property names, else the day of a daily note, else a
//! date in the file name.

use pkm_daily::{DailyError, DailySettings};
use pkm_rules::daily_day;
use serde::Serialize;
use serde_json::Value;

use crate::search::visit_notes;
use crate::{Vault, VaultError};

/// The property that names a note's day when the caller names none.
const DATE_PROPERTY: &str = "date";

/// Which days to look for; see [`Vault::notes_by_date`].
#[derive(Debug, Default)]
pub struct DateQuery<'a> {
    /// The first and last day, `YYYY-MM-DD`, both included.
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    /// Only notes under this folder.
    pub folder: Option<&'a str>,
    /// The frontmatter property that names the day, instead of `date`.
    pub property: Option<&'a str>,
    pub cursor: Option<&'a str>,
    pub limit: usize,
}

/// Where a note's day was read from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DateSource {
    Property,
    DailyNote,
    FileName,
}

#[derive(Debug, Serialize)]
pub struct DatedNote {
    pub path: String,
    pub date: String,
    pub date_from: DateSource,
}

/// A page of notes, by day and then path.
#[derive(Debug, Serialize)]
pub struct DatedPage {
    pub notes: Vec<DatedNote>,
    /// Every note in the range, on all pages.
    pub total: usize,
    /// Pass back to get the next page; absent on the last.
    pub next_cursor: Option<String>,
}

/// `text` when it is a calendar date in `YYYY-MM-DD` form.
fn calendar_day(text: &str) -> Option<String> {
    pkm_daily::format_date(text, "YYYY-MM-DD")
        .ok()
        .filter(|day| day == text)
}

/// The day a property value starts with: a date, or a date and time.
fn value_day(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    let day = calendar_day(text.get(..10)?)?;
    matches!(text.as_bytes().get(10), None | Some(b'T' | b't' | b' ')).then_some(day)
}

/// The first `YYYY-MM-DD` in the file name that is not part of a longer
/// number.
fn name_day(path: &str) -> Option<String> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let bytes = name.as_bytes();
    let digit = |at: usize| bytes.get(at).is_some_and(u8::is_ascii_digit);
    (0..bytes.len().saturating_sub(9)).find_map(|at| {
        if (at > 0 && digit(at - 1)) || digit(at + 10) {
            return None;
        }
        calendar_day(name.get(at..at + 10)?)
    })
}

impl Vault {
    /// The notes this client may read whose day lies in the range. A note's
    /// day is, in this order: what its date property says, its day as a
    /// daily note under `settings` and the vault's own rule, or a date in
    /// its file name. A note with none of these is never listed.
    pub fn notes_by_date(
        &self,
        settings: &DailySettings,
        query: DateQuery<'_>,
    ) -> Result<DatedPage, VaultError> {
        let bound = |day: Option<&str>| {
            day.map(|day| {
                calendar_day(day)
                    .ok_or_else(|| VaultError::Daily(DailyError::InvalidDate(day.to_owned())))
            })
            .transpose()
        };
        let (from, to) = (bound(query.from)?, bound(query.to)?);
        if from.is_none() && to.is_none() {
            return Err(VaultError::Attachment {
                code: "invalid_request",
                message: "give from, to, or both (YYYY-MM-DD)".into(),
            });
        }
        if let (Some(from), Some(to)) = (&from, &to)
            && from > to
        {
            return Err(VaultError::Attachment {
                code: "invalid_request",
                message: format!("from {from} is after to {to}"),
            });
        }
        let after = query
            .cursor
            .map(|cursor| {
                let (day, path) = cursor.split_once(':').ok_or(VaultError::InvalidCursor)?;
                let day = calendar_day(day).ok_or(VaultError::InvalidCursor)?;
                Ok::<_, VaultError>((day, path.to_owned()))
            })
            .transpose()?;
        let folder = query.folder.unwrap_or("").trim_matches('/');
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let property = query.property.unwrap_or(DATE_PROPERTY);
        let (rule, settings) = self.ruled(settings)?;
        let templates = self.templates_folder();

        let mut found = Vec::new();
        let mut visited = Vec::new();
        let mut under_folder = false;
        self.read_ahead("dates", |_, note| {
            note.properties();
        })?;
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                visited.push(path.to_owned());
                if !path.starts_with(&prefix) {
                    return Ok(());
                }
                under_folder = true;
                let Some(note) = self.cached_note(directory, name.as_ref(), path)? else {
                    return Ok(());
                };
                let by_property = note
                    .properties()
                    .iter()
                    .find(|(key, _)| key.eq_ignore_ascii_case(property))
                    .and_then(|(_, value)| value_day(value));
                let by_daily = || {
                    if rule.is_some() && pkm_rules::is_template(path, &templates) {
                        return None;
                    }
                    daily_day(rule.as_ref(), &settings, path)
                        .filter(|_| pkm_rules::is_daily(rule.as_ref(), path, &note.source))
                };
                let day = by_property
                    .map(|day| (day, DateSource::Property))
                    .or_else(|| by_daily().map(|day| (day, DateSource::DailyNote)))
                    .or_else(|| name_day(path).map(|day| (day, DateSource::FileName)));
                if let Some((date, date_from)) = day
                    && from.as_ref().is_none_or(|from| &date >= from)
                    && to.as_ref().is_none_or(|to| &date <= to)
                {
                    found.push(DatedNote {
                        path: path.to_owned(),
                        date,
                        date_from,
                    });
                }
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        if !prefix.is_empty() && !under_folder {
            self.require_folder(folder)?;
        }
        found.sort_by(|a, b| (&a.date, &a.path).cmp(&(&b.date, &b.path)));
        let total = found.len();
        if let Some((day, path)) = &after {
            found.retain(|note| (&note.date, &note.path) > (day, path));
        }
        let more = found.len() > query.limit;
        found.truncate(query.limit);
        let next_cursor = more
            .then(|| {
                found
                    .last()
                    .map(|note| format!("{}:{}", note.date, note.path))
            })
            .flatten();
        Ok(DatedPage {
            notes: found,
            total,
            next_cursor,
        })
    }
}
