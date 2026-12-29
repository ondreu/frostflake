use pkm_core::conventions::daily_from_configs;
use pkm_daily::DailySettings;
use pkm_objects::{ObjectType, dates, schema};
use serde::{Deserialize, Serialize};

use crate::{NoteFacts, Preview, Rule, RuleError};

/// Which notes are daily notes, and how a day is written in their names.
/// The day always comes from the name.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DailyRule {
    pub rule: Rule,
    pub format: String,
}

impl DailyRule {
    pub(crate) fn check(&self) -> Result<(), RuleError> {
        self.rule.check(true)?;
        let settings = daily_settings(Some(self), &DailySettings::default());
        let day = "2026-01-02";
        let path = pkm_daily::daily_path(day, &settings)
            .map_err(|error| RuleError::new("invalid_settings", error.to_string()))?;
        let source = stamp_daily(Some(self), String::new(), day)?;
        if daily_day(Some(self), &settings, &path).as_deref() != Some(day) {
            return Err(RuleError::new(
                "invalid_settings",
                "The file name must say the year, the month and the day.",
            ));
        }
        if !is_daily(Some(self), &path, &source) {
            return Err(RuleError::new(
                "not_followed",
                "No note can meet all of these at once, so a new daily note would not be found.",
            ));
        }
        Ok(())
    }

    pub fn preview(&self, templates: &str, preview: &mut Preview, path: &str, source: &str) {
        if crate::is_template(path, templates) || !self.rule.matches(&NoteFacts::new(path, source))
        {
            return;
        }
        if daily_day(Some(self), &DailySettings::default(), path).is_some() {
            preview.found(path);
        } else {
            preview.undated += 1;
        }
    }
}

/// The settings a daily note is made with: the rule's folder and format over
/// the caller's.
pub fn daily_settings(rule: Option<&DailyRule>, settings: &DailySettings) -> DailySettings {
    let mut settings = settings.clone();
    if let Some(daily) = rule {
        settings.format = daily.format.trim().to_owned();
        if let Some(folder) = daily.rule.new_folder() {
            settings.folder = folder.to_owned();
        }
    }
    settings
}

/// The day a path is named after. Without a rule only under the settings'
/// folder; with one anywhere, from as many last parts as the format has.
pub fn daily_day(rule: Option<&DailyRule>, settings: &DailySettings, path: &str) -> Option<String> {
    let Some(daily) = rule else {
        return pkm_daily::daily_date(path, settings);
    };
    let format = daily.format.trim();
    let depth = format.matches('/').count();
    let start = path
        .rmatch_indices('/')
        .nth(depth)
        .map_or(0, |(at, _)| at + 1);
    pkm_daily::daily_date(
        &path[start..],
        &DailySettings {
            folder: String::new(),
            format: format.to_owned(),
            ..DailySettings::default()
        },
    )
}

/// Whether a note with a day in its name is a daily note.
pub fn is_daily(rule: Option<&DailyRule>, path: &str, source: &str) -> bool {
    rule.is_none_or(|daily| daily.rule.matches(&NoteFacts::new(path, source)))
}

/// A new daily note with what the rule asks for.
pub fn stamp_daily(
    rule: Option<&DailyRule>,
    source: String,
    day: &str,
) -> Result<String, RuleError> {
    match rule {
        Some(daily) => daily.rule.stamp(source, day),
        None => Ok(source),
    }
}

/// What a vault says about its daily notes, for a host that only knows a path:
/// its own rules, then Obsidian's settings, then `Daily/` with the day.
pub struct DailyPlace<'a> {
    pub rule: Option<&'a DailyRule>,
    pub daily_notes: Option<&'a str>,
    pub periodic_notes: Option<&'a str>,
}

impl DailyPlace<'_> {
    /// The day the note at `path` is about, when it is a daily note.
    pub fn day(&self, path: &str, source: &str) -> Option<String> {
        let own = DailySettings::default();
        let found = if self.rule.is_some() {
            daily_day(self.rule, &own, path).filter(|_| is_daily(self.rule, path, source))
        } else {
            daily_from_configs(self.daily_notes, self.periodic_notes)
                .and_then(|found| {
                    let settings = DailySettings {
                        folder: found.folder,
                        format: found.date_format,
                        ..DailySettings::default()
                    };
                    pkm_daily::daily_date(path, &settings)
                })
                .or_else(|| pkm_daily::daily_date(path, &own))
        };
        found.or_else(|| {
            // A page of the type Daily is one wherever it was moved to.
            let name = path.rsplit('/').next().unwrap_or(path);
            let anywhere = DailySettings {
                folder: String::new(),
                ..own
            };
            pkm_daily::daily_date(name, &anywhere)
                .filter(|_| dates::type_of(source).as_deref() == Some(dates::DAILY))
        })
    }
}

/// What the app adds to the text an edit turned `before` into: `updated` of an
/// object whose type keeps it, and in a daily note the day it is about and
/// `created` where they are missing. A value the edit itself changed stays.
pub fn plan_saved(
    before: &str,
    after: &str,
    kind: Option<&ObjectType>,
    day: Option<&str>,
    now: &str,
) -> Option<schema::ByteSplice> {
    if before == after {
        return None;
    }
    let mut text = after.to_owned();
    let put = |text: &mut String, splice: Option<schema::ByteSplice>| {
        if let Some(splice) = splice {
            text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        }
    };
    if let Some(day) = day
        && dates::same_value(before, after, dates::DAY)
    {
        text = pkm_daily::with_date(text, day);
    }
    if let Some(kind) = kind {
        if let Some(day) = day
            && dates::keeps(kind, dates::CREATED)
            && dates::same_value(before, after, dates::CREATED)
        {
            let splice = dates::plan_created(&text, day);
            put(&mut text, splice);
        }
        if dates::keeps(kind, dates::UPDATED) && dates::same_value(before, after, dates::UPDATED) {
            let splice = dates::plan_updated(&text, &text, now);
            put(&mut text, splice);
        }
    }
    (text != after).then(|| schema::difference(after, &text))
}
