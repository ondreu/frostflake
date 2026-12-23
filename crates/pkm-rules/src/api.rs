//! The rules as JSON, for the browser's lazy module and the desktop's
//! commands, so neither can read or preview a rule differently.

use pkm_daily::DailySettings;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use crate::{
    DailyRule, Done, DoneTo, InboxRules, NoteFacts, Preview, RuleError, VaultRules, daily_day,
    daily_settings,
    inbox::{NewCapture, capture, group},
    is_daily, stamp_daily,
};

/// The part of the rules file one settings page saves.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Inbox(InboxRules),
    /// `null` takes the rule away.
    Daily(Option<DailyRule>),
}

impl VaultRules {
    /// These rules with one part exchanged.
    pub fn with(mut self, change: Change) -> Self {
        match change {
            Change::Inbox(inbox) => self.inbox = inbox,
            Change::Daily(daily) => self.daily = daily,
        }
        self
    }
}

/// A rule being written, tried on the vault's notes one by one.
pub struct Trial {
    change: Change,
    templates: String,
    next: Option<String>,
    preview: Preview,
}

impl Trial {
    /// Refuses a rule that could not be saved. `day` and `settings` name the
    /// daily note a preview shows as the next one.
    pub fn new(
        change: Change,
        objects: bool,
        templates: &str,
        settings: &DailySettings,
        day: &str,
    ) -> Result<Self, RuleError> {
        VaultRules::parse(None)?
            .with(change.clone())
            .text(objects, templates)?;
        let next = match &change {
            Change::Daily(Some(daily)) => {
                pkm_daily::daily_path(day, &daily_settings(Some(daily), settings)).ok()
            }
            _ => None,
        };
        Ok(Self {
            change,
            templates: templates.to_owned(),
            next,
            preview: Preview::default(),
        })
    }

    pub fn note(&mut self, path: &str, source: &str) {
        match &self.change {
            Change::Inbox(inbox) => {
                inbox.preview(&self.templates, &mut self.preview, path, source);
            }
            Change::Daily(Some(daily)) => {
                daily.preview(&self.templates, &mut self.preview, path, source);
            }
            Change::Daily(None) => {}
        }
    }

    pub fn finish(self) -> Value {
        let mut value = json!(self.preview);
        value["next"] = json!(self.next);
        value
    }
}

/// `.frostflake/tasks.json` with another filter tag; everything else in the
/// file stays. "" makes every checkbox a task.
pub fn tasks_with_filter(text: Option<&str>, filter: &str) -> Result<String, RuleError> {
    let bad = |message: String| RuleError::new("invalid_task_settings", message);
    let mut fields: Map<String, Value> = match text.filter(|text| !text.trim().is_empty()) {
        None => Map::new(),
        Some(text) => serde_json::from_str(text).map_err(|error| bad(error.to_string()))?,
    };
    let tag = filter.trim().trim_start_matches('#');
    let filter = if tag.is_empty() {
        String::new()
    } else {
        let rule = crate::Rule {
            matching: crate::Match::All,
            conditions: vec![crate::Condition::Tag(tag.to_owned())],
            new: 0,
        };
        rule.check(false)?;
        format!("#{tag}")
    };
    fields.insert("filter".into(), Value::String(filter));
    let text = serde_json::to_string_pretty(&fields).unwrap_or_default() + "\n";
    pkm_core::tasks::task_settings(Some(&text)).map_err(bad)?;
    Ok(text)
}

/// The parts of one request, each read where it is used: a type for each
/// question costs the browser's module far more than it is worth.
struct Asked(Map<String, Value>);

impl Asked {
    fn take<T: DeserializeOwned>(&mut self, name: &str) -> Result<T, RuleError> {
        let value = self.0.remove(name).unwrap_or(Value::Null);
        serde_json::from_value(value)
            .map_err(|error| RuleError::new("invalid_request", format!("{name}: {error}")))
    }
}

/// Answers one request about the rules file's `text`:
///
/// - `read`, `save {objects, change, templates}`, `preview {objects, change, templates,
///   settings, day, notes}` (`notes` are `[path, source]` pairs);
/// - `inbox {templates, notes}`: the Inbox among them, grouped as every
///   surface lists it; `capture {objects, folder, title, body, source,
///   created, tags}`; `finish {mode, folder}`: what finishing one does;
/// - `daily_settings {settings}`: those a daily note is made with, and
///   whether notes must be read to know the daily ones; `daily_days
///   {settings, templates, paths}`: the days the paths are named after;
///   `daily_only {notes}`; `daily_stamp {source, day}`;
/// - `task_filter {filter}`: `text` is the task settings file here.
pub fn call(text: Option<&str>, request: Value) -> Result<Value, RuleError> {
    type Notes = Vec<(String, String)>;
    let Value::Object(fields) = request else {
        return Err(RuleError::new("invalid_request", "A request is an object."));
    };
    let mut asked = Asked(fields);
    let op: String = asked.take("op")?;
    if op == "task_filter" {
        let filter: String = asked.take("filter")?;
        return Ok(json!({ "text": tasks_with_filter(text, &filter)? }));
    }
    let rules = VaultRules::parse(text);
    Ok(match op.as_str() {
        "read" => json!(rules?),
        "save" => {
            let change: Change = asked.take("change")?;
            let objects: bool = asked.take("objects")?;
            let templates: String = asked.take("templates")?;
            json!({ "text": rules?.with(change).text(objects, &templates)? })
        }
        "preview" => {
            let templates: String = asked.take("templates")?;
            let day: String = asked.take("day")?;
            let mut trial = Trial::new(
                asked.take("change")?,
                asked.take("objects")?,
                &templates,
                &asked.take("settings")?,
                &day,
            )?;
            for (path, source) in &asked.take::<Notes>("notes")? {
                trial.note(path, source);
            }
            trial.finish()
        }
        "inbox" => {
            let inbox = rules?.inbox;
            let templates: String = asked.take("templates")?;
            let notes: Notes = asked.take("notes")?;
            json!(group(notes.iter().filter_map(|(path, source)| {
                inbox.entry(&templates, &NoteFacts::new(path, source))
            })))
        }
        "capture" => {
            // Rules nobody can read must not cost the user a thought.
            let inbox = rules.map(|rules| rules.inbox).unwrap_or_default();
            let folder: Option<String> = asked.take("folder")?;
            let title: String = asked.take("title")?;
            let body: String = asked.take("body")?;
            let source: String = asked.take("source")?;
            let created: String = asked.take("created")?;
            let tags: Vec<String> = asked.take("tags")?;
            let new = NewCapture {
                title: &title,
                body: &body,
                source: &source,
                created: &created,
                tags: &tags,
            };
            json!(
                capture(&inbox, asked.take("objects")?, folder.as_deref(), &new)
                    .map_err(|error| RuleError::new(error.code(), error.to_string()))?
            )
        }
        "finish" => {
            let mode: String = asked.take("mode")?;
            let folder: String = asked.take("folder")?;
            let done = Done::chosen(&rules?.inbox, &mode, &folder).ok_or_else(|| {
                RuleError::new(
                    "invalid_mode",
                    format!("The processing mode {mode} is not known."),
                )
            })?;
            json!({
                "trash": done.to == DoneTo::Trash,
                "folder": done.folder(),
                "set": done.property().into_iter().collect::<Map<_, _>>(),
            })
        }
        "daily_settings" => {
            let daily = rules?.daily;
            json!({
                "settings": daily_settings(daily.as_ref(), &asked.take("settings")?),
                "ruled": daily.is_some(),
                "reads": daily.is_some_and(|daily| !daily.rule.only_folders()),
            })
        }
        "daily_days" => {
            let daily = rules?.daily;
            let templates: String = asked.take("templates")?;
            let settings = daily_settings(daily.as_ref(), &asked.take("settings")?);
            pkm_daily::validate(&settings)
                .map_err(|error| RuleError::new(error.code(), error.to_string()))?;
            json!(
                asked
                    .take::<Vec<String>>("paths")?
                    .iter()
                    .filter(|path| daily.is_none() || !crate::is_template(path, &templates))
                    .filter_map(|path| daily_day(daily.as_ref(), &settings, path)
                        .map(|date| json!({ "date": date, "path": path })))
                    .collect::<Vec<_>>()
            )
        }
        "daily_only" => {
            let daily = rules?.daily;
            json!(
                asked
                    .take::<Notes>("notes")?
                    .iter()
                    .filter(|(path, source)| is_daily(daily.as_ref(), path, source))
                    .map(|(path, _)| path)
                    .collect::<Vec<_>>()
            )
        }
        "daily_stamp" => {
            let day: String = asked.take("day")?;
            json!(stamp_daily(
                rules?.daily.as_ref(),
                asked.take("source")?,
                &day
            )?)
        }
        _ => {
            return Err(RuleError::new(
                "invalid_request",
                format!("{op} is not a request."),
            ));
        }
    })
}
