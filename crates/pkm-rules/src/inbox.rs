use pkm_inbox::{CaptureError, DEFAULT_CAPTURE_FOLDER};
use pkm_objects::notebook::object_capture;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    Condition, NoteFacts, Preview, Rule, RuleError, check_folder, check_key, clean_folder,
    in_folder, typed,
};

/// Where a capture goes once it is dealt with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DoneTo {
    #[default]
    Stay,
    Trash,
    Folder,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SetProperty {
    pub property: String,
    pub value: String,
}

/// What dealing with a capture does: where it goes, and a property it gets.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Done {
    #[serde(default)]
    pub to: DoneTo,
    /// For [`DoneTo::Folder`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set: Option<SetProperty>,
}

impl Done {
    /// The folder, when this moves captures to one.
    pub fn folder(&self) -> Option<String> {
        (self.to == DoneTo::Folder).then(|| clean_folder(self.folder.as_deref().unwrap_or("")))
    }

    /// The property as it is written.
    pub fn property(&self) -> Option<(String, Value)> {
        self.set
            .as_ref()
            .map(|set| (set.property.trim().to_owned(), typed(&set.value)))
    }

    /// `done` is the vault's own way (`flag` without one); any other mode is
    /// taken by its name.
    pub fn chosen(inbox: &InboxRules, mode: &str, folder: &str) -> Option<Self> {
        match (mode, &inbox.done) {
            ("done", Some(done)) => Some(done.clone()),
            ("done", None) => Self::from_mode("flag", folder),
            _ => Self::from_mode(mode, folder),
        }
    }

    /// The old name of a processing mode, as MCP and earlier settings use it.
    pub fn from_mode(mode: &str, folder: &str) -> Option<Self> {
        let set = |property: &str, value: &str| {
            Some(SetProperty {
                property: property.into(),
                value: value.into(),
            })
        };
        let to_folder = || {
            Some(match clean_folder(folder) {
                empty if empty.is_empty() => pkm_inbox::DEFAULT_PROCESSED_FOLDER.to_owned(),
                folder => folder,
            })
        };
        Some(match mode {
            "flag" => Self {
                set: set("processed", "true"),
                ..Self::default()
            },
            "replace" => Self {
                set: set("inbox", "processed"),
                ..Self::default()
            },
            "move" => Self {
                to: DoneTo::Folder,
                folder: to_folder(),
                set: None,
            },
            "archive" => Self {
                to: DoneTo::Folder,
                folder: to_folder(),
                set: set("processed", "true"),
            },
            "trash" => Self {
                to: DoneTo::Trash,
                ..Self::default()
            },
            _ => return None,
        })
    }

    pub fn check(&self) -> Result<(), RuleError> {
        if let Some(folder) = self.folder() {
            check_folder(&folder)?;
        }
        if let Some(set) = &self.set {
            check_key(set.property.trim())?;
            if set.value.trim().is_empty() {
                return Err(RuleError::new(
                    "invalid_property",
                    "Write the value the property gets.",
                ));
            }
        }
        if self.to == DoneTo::Stay && self.set.is_none() {
            return Err(RuleError::new(
                "empty_done",
                "Choose at least one thing that happens to a finished capture.",
            ));
        }
        Ok(())
    }

    /// Whether the note looks as this leaves it.
    fn holds(&self, note: &NoteFacts<'_>) -> bool {
        self.folder()
            .is_some_and(|folder| in_folder(note.path, &folder))
            || self
                .set
                .as_ref()
                .is_some_and(|set| note.has(set.property.trim(), Some(set.value.trim())))
    }
}

/// The vault's Inbox: which notes are in it, and what finishing one does.
/// Either can be missing, and is then as it always was.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InboxRules {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<Rule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<Done>,
}

impl InboxRules {
    pub fn is_empty(&self) -> bool {
        self.rule.is_none() && self.done.is_none()
    }

    pub(crate) fn check(&self, objects: bool) -> Result<(), RuleError> {
        if let Some(rule) = &self.rule {
            rule.check(false)?;
        }
        if let Some(done) = &self.done {
            done.check()?;
        }
        if self.is_empty() {
            return Ok(());
        }
        // A capture made now must be in the Inbox, or it would vanish.
        let plan = capture(self, objects, None, &SAMPLE)
            .map_err(|error| RuleError::new("not_followed", error.to_string()))?;
        let path = pkm_inbox::capture_path(&plan.folder, "Capture", 1);
        let note = NoteFacts::new(&path, &plan.source);
        if inbox_source(self, &note).is_some() {
            return Ok(());
        }
        Err(if self.finished(&note) {
            RuleError::new(
                "starts_finished",
                "A new capture would already count as finished. Choose another folder or value for finished captures.",
            )
        } else {
            RuleError::new(
                "not_followed",
                "No note can meet all of these at once, so a new capture would not be in the Inbox.",
            )
        })
    }

    /// Dealt with already: marked the ways the app marks one, or as this
    /// vault's own setting leaves it. Such a note is never in the Inbox.
    fn finished(&self, note: &NoteFacts<'_>) -> bool {
        note.text("processed").eq_ignore_ascii_case("true")
            || note.text("inbox").eq_ignore_ascii_case("processed")
            || self.done.as_ref().is_some_and(|done| done.holds(note))
    }

    pub fn preview(&self, templates: &str, preview: &mut Preview, path: &str, source: &str) {
        let note = NoteFacts::new(path, source);
        if self.lists(templates, &note).is_some() {
            preview.found(path);
        } else if self
            .rule
            .as_ref()
            .is_some_and(|rule| !crate::is_template(path, templates) && rule.matches(&note))
        {
            preview.finished += 1;
        }
    }

    /// [`inbox_source`] for a listing: the user's own rule does not take the
    /// vault's templates.
    pub fn lists(&self, templates: &str, note: &NoteFacts<'_>) -> Option<String> {
        if self.rule.is_some() && crate::is_template(note.path, templates) {
            return None;
        }
        inbox_source(self, note)
    }
}

/// Where the capture came from, or `None` when the note is not in the Inbox.
/// The text is empty for a note that does not say.
pub fn inbox_source(inbox: &InboxRules, note: &NoteFacts<'_>) -> Option<String> {
    if inbox.finished(note) {
        return None;
    }
    if let Some(rule) = &inbox.rule {
        return rule.matches(note).then(|| {
            Some(note.text("source"))
                .filter(|source| !source.is_empty())
                .unwrap_or_else(|| note.text("inbox"))
        });
    }
    // No rule: an object notebook's Inbox item, or an `inbox` property.
    if note.text("type") == "Inbox item" && note.path.starts_with("Inbox/") {
        let source = note.text("source");
        return Some(if source.is_empty() {
            "capture".to_owned()
        } else {
            source
        });
    }
    let source = note.text("inbox");
    (!source.is_empty()).then_some(source)
}

/// One capture of the listing: where it is, what it is called, where it came
/// from, when it was captured, and its preview line.
#[derive(Debug, Serialize)]
pub struct InboxEntry {
    pub path: String,
    /// Its `title`, else its file name: a new capture's file is only numbered.
    pub title: String,
    pub source: String,
    pub created: String,
    pub preview: String,
}

/// The captures of one source, newest first.
#[derive(Debug, Serialize)]
pub struct InboxGroup {
    pub source: String,
    pub notes: Vec<InboxEntry>,
}

impl InboxRules {
    /// The note as the listing shows it, when it is in the Inbox.
    pub fn entry(&self, templates: &str, note: &NoteFacts<'_>) -> Option<InboxEntry> {
        let file = note.path.rsplit('/').next().unwrap_or(note.path);
        Some(InboxEntry {
            path: note.path.to_owned(),
            title: Some(note.text("title"))
                .filter(|title| !title.is_empty())
                .unwrap_or_else(|| file.strip_suffix(".md").unwrap_or(file).to_owned()),
            source: self.lists(templates, note)?,
            created: note.text("created"),
            preview: pkm_inbox::plan_turn_into_task(note.source).unwrap_or_default(),
        })
    }
}

/// The captures grouped by source, newest first inside each group and groups
/// by their newest note: the order every surface shows.
pub fn group(entries: impl IntoIterator<Item = InboxEntry>) -> Vec<InboxGroup> {
    let mut by_source = std::collections::BTreeMap::<String, Vec<InboxEntry>>::new();
    for entry in entries {
        by_source
            .entry(entry.source.clone())
            .or_default()
            .push(entry);
    }
    let mut groups: Vec<InboxGroup> = by_source
        .into_iter()
        .map(|(source, mut notes)| {
            notes.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| b.path.cmp(&a.path)));
            InboxGroup { source, notes }
        })
        .collect();
    groups.sort_by(|a, b| {
        let newest = |group: &InboxGroup| {
            group
                .notes
                .first()
                .map_or_else(String::new, |note| note.created.clone())
        };
        newest(b)
            .cmp(&newest(a))
            .then_with(|| a.source.cmp(&b.source))
    });
    groups
}

/// One capture to be written.
#[derive(Clone, Copy, Debug)]
pub struct NewCapture<'a> {
    pub title: &'a str,
    pub body: &'a str,
    pub source: &'a str,
    pub created: &'a str,
    pub tags: &'a [String],
}

const SAMPLE: NewCapture<'static> = NewCapture {
    title: "Capture",
    body: "",
    source: "app",
    created: "2026-01-01T09:00:00+00:00",
    tags: &[],
};

/// Where a capture goes and what is written there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CapturePlan {
    pub folder: String,
    pub source: String,
}

/// A capture as the vault's rule wants it. `folder` is a caller's own
/// choice; in an object notebook the rule (or Inbox) decides.
pub fn capture(
    inbox: &InboxRules,
    objects: bool,
    folder: Option<&str>,
    new: &NewCapture<'_>,
) -> Result<CapturePlan, CaptureError> {
    let mut text =
        pkm_inbox::render_capture(new.title, new.body, new.source, new.created, new.tags)?;
    let rule = inbox.rule.as_ref();
    let marks = |key: &str| {
        rule.is_some_and(|rule| {
            rule.for_new()
                .iter()
                .any(|condition| matches!(condition, Condition::Property(name, _) if name == key))
        })
    };
    if objects {
        text = object_capture(&text);
    } else if rule.is_some()
        && !marks("inbox")
        && let Some((head, rest)) = text.split_once("\ninbox:")
    {
        // The mark is the user's own now; where it came from is still told.
        text = format!("{head}\nsource:{rest}");
    }
    if let Some(rule) = rule {
        // The block was just rendered, so it can always be added to.
        text = rule.stamp(text.clone(), new.source).unwrap_or(text);
    }
    let folder = folder
        .filter(|_| !objects)
        .map(|folder| folder.trim().trim_matches('/'))
        .or_else(|| rule.and_then(Rule::new_folder))
        .unwrap_or(DEFAULT_CAPTURE_FOLDER);
    Ok(CapturePlan {
        folder: folder.to_owned(),
        source: text,
    })
}
