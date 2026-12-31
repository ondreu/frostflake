//! Pure rules for detecting an existing vault's own conventions. No filesystem
//! access lives here: the vault crate walks once and feeds these functions the
//! file names and the first bytes of notes, so the same rules can run in WebAssembly.
//!
//! Cost limits are part of the contract and live here so every host applies the
//! same ones:
//!
//! - at most [`MAX_NOTES`] notes are opened per detection;
//! - at most [`MAX_BYTES_PER_NOTE`] bytes are read from each note (the frontmatter
//!   region; task lines after it are counted only inside that prefix);
//! - at most [`MAX_CONFIG_BYTES`] bytes are read from each configuration file.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// Maximum number of notes opened by one detection.
pub const MAX_NOTES: usize = 500;
/// Maximum bytes read from one note. Long notes are sampled, not read whole.
pub const MAX_BYTES_PER_NOTE: usize = 8 * 1024;
/// Maximum bytes read from one `.obsidian` configuration file.
pub const MAX_CONFIG_BYTES: u64 = 64 * 1024;
/// Minimum number of notes before a shared value or folder becomes an object type.
pub const MIN_OBJECT_NOTES: usize = 3;
/// Minimum number of date-named notes before daily notes are inferred.
pub const MIN_DAILY_NOTES: usize = 2;

/// Emoji fields the Tasks plugin adds to a checkbox line.
const TASKS_EMOJIS: &[&str] = &["📅", "⏳", "🛫", "✅", "➕", "🔁", "🆔"];

/// Where a detected convention came from.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Confidence {
    /// An Obsidian or plugin configuration file said so.
    Configured,
    /// No configuration was found; note names were sampled instead.
    #[default]
    Inferred,
}

/// Daily-note conventions of the vault.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DailyConventions {
    /// Vault-relative folder; `""` is the root.
    pub folder: String,
    /// Moment-style date format (for example `YYYY-MM-DD`).
    pub date_format: String,
    /// Vault-relative template path, when one is configured.
    pub template: Option<String>,
    pub confidence: Confidence,
    /// Date-shaped note names among the sampled names.
    pub matched_notes: usize,
    /// All note names examined (not only the [`MAX_NOTES`] opened ones).
    pub sampled_notes: usize,
    /// `matched_notes / sampled_notes`, between 0 and 1.
    pub match_share: f64,
}

/// Which task syntax has evidence in the sampled notes.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSyntax {
    #[default]
    None,
    Plain,
    Dataview,
    TasksPlugin,
}

/// Counts of checkbox lines in the sampled note prefixes.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct TaskCounts {
    pub checkboxes: usize,
    /// Checkboxes carrying a Tasks-plugin emoji field.
    pub tasks_plugin: usize,
    /// Checkboxes carrying a Dataview `[key:: value]` field.
    pub dataview: usize,
    /// Checkboxes with no plugin fields.
    pub plain: usize,
}

impl TaskCounts {
    /// Adds another note's counts to these.
    pub fn merge(&mut self, other: &Self) {
        self.checkboxes += other.checkboxes;
        self.tasks_plugin += other.tasks_plugin;
        self.dataview += other.dataview;
        self.plain += other.plain;
    }

    /// The syntax with the most evidence. A tie between the two plugin syntaxes
    /// resolves to the Tasks plugin; no field-bearing checkbox at all is `plain`
    /// when checkboxes exist, otherwise `none`.
    pub fn syntax(&self) -> TaskSyntax {
        match self.tasks_plugin.cmp(&self.dataview) {
            std::cmp::Ordering::Greater => TaskSyntax::TasksPlugin,
            std::cmp::Ordering::Less => TaskSyntax::Dataview,
            std::cmp::Ordering::Equal if self.tasks_plugin > 0 => TaskSyntax::TasksPlugin,
            std::cmp::Ordering::Equal if self.checkboxes > 0 => TaskSyntax::Plain,
            std::cmp::Ordering::Equal => TaskSyntax::None,
        }
    }
}

/// Kind inferred from the values a property holds.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PropertyKind {
    Text,
    Number,
    Date,
    Checkbox,
    List,
}

impl PropertyKind {
    /// Stable label for UIs and JSON.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Number => "number",
            Self::Date => "date",
            Self::Checkbox => "checkbox",
            Self::List => "list",
        }
    }
}

/// A property shared by the notes of a candidate, with its inferred kind and
/// the number of notes in the group that carry it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct PropertyHint {
    pub name: String,
    pub kind: PropertyKind,
    pub notes: usize,
}

/// A group of notes that look like one object type.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct ObjectCandidate {
    /// The shared `type`/`category` value, or the folder's name.
    pub name: String,
    /// Vault-relative folder holding most of the notes.
    pub folder: String,
    pub common_properties: Vec<PropertyHint>,
    /// Path of a matching template, if one exists; the vault crate checks it.
    pub template: Option<String>,
    pub note_count: usize,
}

/// A file that was seen but could not be used.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct SkippedFile {
    /// Vault-relative path, or `"."` for a failed directory walk.
    pub path: String,
    /// Short reason: `invalid_json`, `too_large`, `unreadable`, `walk_error`.
    pub reason: String,
}

/// Everything detection found. Serialized as-is by MCP and future hosts.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Conventions {
    pub daily: Option<DailyConventions>,
    pub templates_folder: Option<String>,
    pub tasks: TaskCounts,
    pub object_candidates: Vec<ObjectCandidate>,
    /// Sorted `.base` paths found in the walk.
    pub bases: Vec<String>,
    /// Vault-relative files actually read, including sampled notes.
    pub read_files: Vec<String>,
    /// Files skipped, with a reason. Invalid configuration is never an error.
    pub skipped_files: Vec<SkippedFile>,
}

/// What one sampled note prefix contributed to the shared rules.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NoteFacts {
    pub path: String,
    /// Top-level frontmatter keys and their raw values, in source order.
    pub properties: Vec<(String, String)>,
    pub tasks: TaskCounts,
}

impl NoteFacts {
    /// The note's vault-relative folder, `""` at the root.
    pub fn folder(&self) -> &str {
        folder_of(&self.path)
    }
}

/// The vault-relative folder of a path, `""` at the root.
pub fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

fn unquote(value: &str) -> &str {
    let value = value.trim();
    let quoted = (value.starts_with('"') && value.ends_with('"'))
        || (value.starts_with('\'') && value.ends_with('\''));
    if quoted && value.len() >= 2 {
        value[1..value.len() - 1].trim()
    } else {
        value
    }
}

fn text_field<'a>(value: &'a serde_json::Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(serde_json::Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn configured_daily(
    value: &serde_json::Value,
) -> Option<(Option<String>, Option<String>, Option<String>)> {
    let folder = text_field(value, &["folder", "dailyFolder"]).map(str::to_owned);
    let format = text_field(value, &["format", "dateFormat"]).map(str::to_owned);
    let template = text_field(value, &["template"]).map(str::to_owned);
    if folder.is_none() && format.is_none() && template.is_none() {
        return None;
    }
    Some((folder, format, template))
}

/// Daily settings from `.obsidian/daily-notes.json` and the Periodic Notes
/// plugin's `data.json`. Invalid JSON is ignored; the core plugin wins per
/// field, and a disabled Periodic Notes daily section is skipped.
pub fn daily_from_configs(
    daily_json: Option<&str>,
    periodic_json: Option<&str>,
) -> Option<DailyConventions> {
    let parse = |json: Option<&str>| -> Option<serde_json::Value> {
        json.and_then(|json| serde_json::from_str(json).ok())
    };
    let core = parse(daily_json).and_then(|value| configured_daily(&value));
    let periodic = parse(periodic_json).and_then(|value| {
        let daily = value.get("daily")?;
        if daily.get("enabled").and_then(serde_json::Value::as_bool) == Some(false) {
            return None;
        }
        configured_daily(daily)
    });
    let combined = match (core, periodic) {
        (Some(core), Some(periodic)) => (
            core.0.or(periodic.0),
            core.1.or(periodic.1),
            core.2.or(periodic.2),
        ),
        (Some(core), None) => core,
        (None, Some(periodic)) => periodic,
        (None, None) => return None,
    };
    Some(DailyConventions {
        // Obsidian's own format is YYYY-MM-DD when no file names one.
        folder: combined.0.unwrap_or_default(),
        date_format: combined.1.unwrap_or_else(|| "YYYY-MM-DD".to_owned()),
        template: combined.2,
        confidence: Confidence::Configured,
        matched_notes: 0,
        sampled_notes: 0,
        match_share: 0.0,
    })
}

/// The shared templates folder from Obsidian's core Templates config, falling
/// back to the Templater plugin's `templates_folder`.
pub fn templates_from_configs(
    templates_json: Option<&str>,
    templater_json: Option<&str>,
) -> Option<String> {
    let parse = |json: Option<&str>| -> Option<serde_json::Value> {
        json.and_then(|json| serde_json::from_str(json).ok())
    };
    let core =
        parse(templates_json).and_then(|value| text_field(&value, &["folder"]).map(str::to_owned));
    let templater = parse(templater_json)
        .and_then(|value| text_field(&value, &["templates_folder"]).map(str::to_owned));
    core.or(templater)
}

fn valid_date(year: u32, month: u32, day: u32) -> bool {
    if !(1000..=9999).contains(&year) || !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    day <= days[month as usize - 1]
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// The date format of a note name, if the whole stem is a date. Ordered from
/// the most specific to the most ambiguous; only the first match counts.
pub fn date_format_of(name: &str) -> Option<&'static str> {
    let stem = std::path::Path::new(name).file_stem()?.to_str()?;
    // Date patterns are ASCII; never slice a multibyte character boundary.
    if !stem.is_ascii() {
        return None;
    }
    if stem.len() == 10 {
        let year = &stem[..4];
        let middle = &stem[5..7];
        let day = &stem[8..10];
        if !digits(year) || !digits(middle) || !digits(day) {
            return None;
        }
        let separator = stem.as_bytes()[4] as char;
        if stem.as_bytes()[7] as char != separator || !matches!(separator, '-' | '_' | '.') {
            return None;
        }
        if valid_date(year.parse().ok()?, middle.parse().ok()?, day.parse().ok()?) {
            return Some(match separator {
                '-' => "YYYY-MM-DD",
                '_' => "YYYY_MM_DD",
                _ => "YYYY.MM.DD",
            });
        }
    }
    if stem.len() == 8 && digits(stem) {
        let year = stem[..4].parse().ok()?;
        let month = stem[4..6].parse().ok()?;
        let day = stem[6..8].parse().ok()?;
        return valid_date(year, month, day).then_some("YYYYMMDD");
    }
    if stem.len() == 10 && stem.as_bytes()[2] as char == '-' && stem.as_bytes()[5] as char == '-' {
        let first = &stem[..2];
        let middle = &stem[3..5];
        let year = &stem[6..10];
        if !digits(first) || !digits(middle) || !digits(year) {
            return None;
        }
        // With a first component above 12 the day-first reading is unambiguous.
        let (year, month, day, format) = if first.parse::<u32>().ok()? > 12 {
            (
                year.parse().ok()?,
                middle.parse().ok()?,
                first.parse().ok()?,
                "DD-MM-YYYY",
            )
        } else {
            (
                year.parse().ok()?,
                first.parse().ok()?,
                middle.parse().ok()?,
                "MM-DD-YYYY",
            )
        };
        return valid_date(year, month, day).then_some(format);
    }
    None
}

/// Infers daily settings from note names when no configuration was found.
/// Requires at least [`MIN_DAILY_NOTES`] matches so one date-named note does not
/// turn the feature on. The folder and format are the most common among matches.
pub fn infer_daily(names: &[String]) -> Option<DailyConventions> {
    let mut matched = 0;
    let mut folders: BTreeMap<&str, usize> = BTreeMap::new();
    let mut formats: BTreeMap<&'static str, usize> = BTreeMap::new();
    for name in names {
        let Some(format) = date_format_of(name) else {
            continue;
        };
        matched += 1;
        *folders.entry(folder_of(name)).or_default() += 1;
        *formats.entry(format).or_default() += 1;
    }
    if matched < MIN_DAILY_NOTES || names.is_empty() {
        return None;
    }
    let most = |counts: BTreeMap<&str, usize>| -> String {
        counts
            .into_iter()
            .max_by_key(|(name, count)| (*count, (*name).to_owned()))
            .map_or_else(String::new, |(name, _)| name.to_owned())
    };
    let folder = most(folders);
    let format = formats
        .into_iter()
        .max_by_key(|(format, count)| (*count, format.len()))
        .map_or_else(|| "YYYY-MM-DD".to_owned(), |(format, _)| format.to_owned());
    Some(DailyConventions {
        folder,
        date_format: format,
        template: None,
        confidence: Confidence::Inferred,
        matched_notes: matched,
        sampled_notes: names.len(),
        match_share: matched as f64 / names.len() as f64,
    })
}

/// Counts the tasks of a text by how they write their fields.
fn count_tasks(text: &str) -> TaskCounts {
    let mut counts = TaskCounts::default();
    if !text.contains('[') {
        return counts;
    }
    let tree = pkm_syntax::parse(text);
    for task in pkm_syntax::query::tasks(text, &tree) {
        let line = text[task.range.end..].lines().next().unwrap_or_default();
        counts.checkboxes += 1;
        if TASKS_EMOJIS.iter().any(|emoji| line.contains(emoji)) {
            counts.tasks_plugin += 1;
        } else if line.contains("::") && line.contains(['[', '(']) {
            counts.dataview += 1;
        } else {
            counts.plain += 1;
        }
    }
    counts
}

/// Parses the frontmatter prefix of a note and counts the tasks in it. A note
/// without frontmatter still contributes its task counts.
pub fn parse_note_prefix(prefix: &str) -> NoteFacts {
    let mut properties: Vec<(String, String)> = Vec::new();
    let (front, body) = match pkm_syntax::front::block(prefix) {
        Some(block) => (block.body.clone(), &prefix[block.end()..]),
        None => {
            // The prefix may end before the properties do.
            let first = pkm_syntax::front::line_ranges(prefix, 0..prefix.len()).next();
            let cut = first.filter(|line| {
                let line = prefix[line.clone()].trim_start_matches('\u{feff}');
                line.trim_end() == "---"
            });
            match cut {
                Some(line) => (line.end..prefix.len(), ""),
                None => (0..0, prefix),
            }
        }
    };
    let mut open_list: Option<usize> = None;
    for line in prefix[front].lines() {
        let trimmed = line.trim();
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(index) = open_list
                && let Some(item) = trimmed.strip_prefix("- ")
            {
                let value = &mut properties[index].1;
                *value = match value.strip_suffix(']') {
                    Some("[") => format!("[{item}]"),
                    Some(rest) => format!("{rest}, {item}]"),
                    None => continue,
                };
            }
            continue;
        }
        open_list = None;
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            if key.is_empty() {
                continue;
            }
            let value = value.trim();
            if value.is_empty() {
                properties.push((key.to_owned(), "[]".to_owned()));
                open_list = Some(properties.len() - 1);
            } else {
                properties.push((key.to_owned(), value.to_owned()));
            }
        }
    }
    NoteFacts {
        path: String::new(),
        properties,
        tasks: count_tasks(body),
    }
}

fn is_date_value(value: &str) -> bool {
    let head = value.get(..10).unwrap_or(value);
    let rest = &value[head.len()..];
    if !rest.is_empty() && !rest.starts_with('T') && !rest.starts_with(' ') {
        return false;
    }
    if !head.is_ascii() {
        return false;
    }
    let bytes = head.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    valid_date(
        head[..4].parse().unwrap_or(0),
        head[5..7].parse().unwrap_or(0),
        head[8..10].parse().unwrap_or(0),
    )
}

fn classify_value(value: &str) -> PropertyKind {
    let value = unquote(value);
    if value.starts_with('[') && value.ends_with(']') {
        return PropertyKind::List;
    }
    if matches!(
        value.to_ascii_lowercase().as_str(),
        "true" | "false" | "yes" | "no"
    ) {
        return PropertyKind::Checkbox;
    }
    if is_date_value(value) {
        return PropertyKind::Date;
    }
    if value.parse::<f64>().is_ok() {
        return PropertyKind::Number;
    }
    PropertyKind::Text
}

/// The kind supported by most values of a property. Ties prefer the more
/// specific kinds (date, number, checkbox, list) over plain text.
pub fn infer_kind(values: &[&str]) -> PropertyKind {
    let mut votes: BTreeMap<PropertyKind, usize> = BTreeMap::new();
    for value in values {
        *votes.entry(classify_value(value)).or_default() += 1;
    }
    let priority = |kind: PropertyKind| match kind {
        PropertyKind::Date => 5,
        PropertyKind::Number => 4,
        PropertyKind::Checkbox => 3,
        PropertyKind::List => 2,
        PropertyKind::Text => 1,
    };
    votes
        .into_iter()
        .max_by_key(|(kind, count)| (*count, priority(*kind)))
        .map_or(PropertyKind::Text, |(kind, _)| kind)
}

fn common_properties(notes: &[&NoteFacts], skip: &[&str]) -> Vec<PropertyHint> {
    let Some(first) = notes.first() else {
        return Vec::new();
    };
    let mut keys: BTreeSet<&str> = first
        .properties
        .iter()
        .map(|(key, _)| key.as_str())
        .filter(|key| !skip.contains(key))
        .collect();
    for note in &notes[1..] {
        let present: BTreeSet<&str> = note
            .properties
            .iter()
            .map(|(key, _)| key.as_str())
            .collect();
        keys.retain(|key| present.contains(key));
    }
    keys.into_iter()
        .filter_map(|key| {
            let values: Vec<&str> = notes
                .iter()
                .filter_map(|note| {
                    note.properties
                        .iter()
                        .find(|(name, _)| name == key)
                        .map(|(_, value)| value.as_str())
                })
                .collect();
            (!values.is_empty()).then(|| PropertyHint {
                name: key.to_owned(),
                kind: infer_kind(&values),
                notes: values.len(),
            })
        })
        .collect()
}

fn most_common<'a>(folders: impl Iterator<Item = &'a str>) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for folder in folders {
        *counts.entry(folder).or_default() += 1;
    }
    counts
        .into_iter()
        .max_by_key(|(folder, count)| (*count, (*folder).to_owned()))
        .map_or_else(String::new, |(folder, _)| folder.to_owned())
}

/// Groups sampled notes into likely object types: a shared `type`/`category`
/// value with at least [`MIN_OBJECT_NOTES`] notes, or a folder with at least
/// that many notes and at least two shared property keys. Notes inside
/// `templates_folder` are shapes, not instances, and are skipped. Candidates
/// are deduplicated by name and folder and sorted.
pub fn object_candidates(
    notes: &[NoteFacts],
    templates_folder: Option<&str>,
) -> Vec<ObjectCandidate> {
    let mut by_value: BTreeMap<String, Vec<&NoteFacts>> = BTreeMap::new();
    let mut by_folder: BTreeMap<&str, Vec<&NoteFacts>> = BTreeMap::new();
    for note in notes {
        // A template is a shape, not an instance of the type it describes.
        if templates_folder
            .filter(|folder| !folder.is_empty())
            .is_some_and(|folder| {
                note.folder() == folder || note.folder().starts_with(&format!("{folder}/"))
            })
        {
            continue;
        }
        by_folder.entry(note.folder()).or_default().push(note);
        for key in ["type", "category"] {
            if let Some((_, value)) = note.properties.iter().find(|(name, _)| name == key) {
                let value = unquote(value);
                if !value.is_empty() {
                    by_value.entry(value.to_owned()).or_default().push(note);
                }
            }
        }
    }
    let mut found: BTreeSet<(String, String)> = BTreeSet::new();
    let mut candidates = Vec::new();
    for (name, members) in by_value {
        if members.len() < MIN_OBJECT_NOTES {
            continue;
        }
        let folder = most_common(members.iter().map(|note| note.folder()));
        if !found.insert((name.clone(), folder.clone())) {
            continue;
        }
        candidates.push(ObjectCandidate {
            name,
            folder,
            common_properties: common_properties(&members, &["type", "category"]),
            template: None,
            note_count: members.len(),
        });
    }
    for (folder, members) in by_folder {
        if members.len() < MIN_OBJECT_NOTES {
            continue;
        }
        let shared = common_properties(&members, &[]);
        if shared.len() < 2 {
            continue;
        }
        let name = folder.rsplit('/').next().unwrap_or(folder).to_owned();
        if !found.insert((name.clone(), folder.to_owned())) {
            continue;
        }
        candidates.push(ObjectCandidate {
            name,
            folder: folder.to_owned(),
            common_properties: shared,
            template: None,
            note_count: members.len(),
        });
    }
    candidates.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.folder.cmp(&b.folder)));
    candidates
}

/// The expected template path for a candidate, when a templates folder is
/// known. The vault crate checks whether the file actually exists.
pub fn template_path(templates_folder: Option<&str>, name: &str) -> Option<String> {
    let folder = templates_folder?;
    let folder = folder.trim_end_matches('/');
    Some(if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    })
}

/// Obsidian's core daily-notes configuration, read by both filesystem and
/// browser hosts.
pub const DAILY_NOTES: &str = ".obsidian/daily-notes.json";
/// The Periodic Notes plugin's configuration.
pub const PERIODIC_NOTES: &str = ".obsidian/plugins/periodic-notes/data.json";
/// Obsidian's core Templates configuration.
pub const TEMPLATES: &str = ".obsidian/templates.json";
/// The Templater plugin's configuration.
pub const TEMPLATER: &str = ".obsidian/plugins/templater-obsidian/data.json";

const DETECTION_CONFIGS: [&str; 4] = [DAILY_NOTES, PERIODIC_NOTES, TEMPLATES, TEMPLATER];

/// What a host without a filesystem feeds to [`detect_from_files`].
///
/// The host owns storage and reading: it supplies UTF-8 text for the files it
/// could read (note entries carry only a bounded prefix), every note path it
/// can see, and the files it skipped. Nothing here reads or writes a file.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct DetectionFiles {
    /// Vault-relative path and text, in the host's own order. Config files
    /// should come first so their rules win over sampled note names.
    pub files: Vec<(String, String)>,
    /// Every visible note path, including notes whose prefix was not sampled.
    #[serde(default)]
    pub note_names: Vec<String>,
    /// Files the host saw but could not use, with a short reason.
    #[serde(default)]
    pub skipped: Vec<SkippedFile>,
}

fn detection_prefix(text: &str) -> &str {
    if text.len() <= MAX_BYTES_PER_NOTE {
        return text;
    }
    let mut end = MAX_BYTES_PER_NOTE;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let head = &text[..end];
    head.rfind('\n').map_or(head, |at| &head[..at + 1])
}

/// Applies the same detection rules to files a host read itself.
///
/// Read-only and bounded by [`MAX_NOTES`] and [`MAX_BYTES_PER_NOTE`]. Invalid
/// configuration is reported in `skipped_files`, never returned as an error.
pub fn detect_from_files(input: DetectionFiles) -> Conventions {
    let mut found = Conventions::default();
    let mut configs: BTreeMap<&str, &str> = BTreeMap::new();
    let mut names: BTreeSet<String> = BTreeSet::new();
    let mut sampled: Vec<NoteFacts> = Vec::new();
    let mut paths: BTreeSet<String> = BTreeSet::new();

    for (path, text) in &input.files {
        paths.insert(path.clone());
        if DETECTION_CONFIGS.contains(&path.as_str()) {
            // A malformed config was still read; report it in both lists.
            found.read_files.push(path.clone());
            if serde_json::from_str::<serde_json::Value>(text).is_err() {
                found.skipped_files.push(SkippedFile {
                    path: path.clone(),
                    reason: "invalid_json".to_owned(),
                });
            } else {
                configs.insert(path, text);
            }
            continue;
        }
        let md = path
            .rsplit('.')
            .next()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
        if md {
            names.insert(path.clone());
            if sampled.len() < MAX_NOTES {
                found.read_files.push(path.clone());
                let mut facts = parse_note_prefix(detection_prefix(text));
                facts.path = path.clone();
                sampled.push(facts);
            }
        } else if path
            .rsplit('.')
            .next()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("base"))
        {
            found.bases.push(path.clone());
        }
    }
    for path in &input.note_names {
        names.insert(path.clone());
        paths.insert(path.clone());
    }
    let names: Vec<String> = names.into_iter().collect();

    found.daily = daily_from_configs(
        configs.get(DAILY_NOTES).copied(),
        configs.get(PERIODIC_NOTES).copied(),
    );
    found.templates_folder = templates_from_configs(
        configs.get(TEMPLATES).copied(),
        configs.get(TEMPLATER).copied(),
    );
    if found.daily.is_none() {
        found.daily = infer_daily(&names);
    }
    for facts in &sampled {
        found.tasks.merge(&facts.tasks);
    }
    found.object_candidates = object_candidates(&sampled, found.templates_folder.as_deref())
        .into_iter()
        .map(|candidate| ObjectCandidate {
            template: found
                .templates_folder
                .as_deref()
                .and_then(|folder| template_path(Some(folder), &candidate.name))
                .filter(|path| paths.contains(path)),
            ..candidate
        })
        .collect();
    found.skipped_files.extend(input.skipped);
    found.bases.sort();
    found.bases.dedup();
    found.read_files.sort();
    found.read_files.dedup();
    found
        .skipped_files
        .sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.reason.cmp(&b.reason)));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_are_documented_and_bounded() {
        assert_eq!(MAX_NOTES, 500);
        assert_eq!(MAX_BYTES_PER_NOTE, 8192);
        assert_eq!(MAX_CONFIG_BYTES, 64 * 1024);
    }

    #[test]
    fn configs_are_read_with_core_taking_precedence_and_bad_json_ignored() {
        let daily = r#"{"folder":"Diary","format":"YYYY-MM-DD","template":"Templates/Day.md"}"#;
        let periodic = r#"{"daily":{"enabled":true,"folder":"Journal","format":"DD.MM.YYYY"}}"#;
        let found = daily_from_configs(Some(daily), Some(periodic)).unwrap();
        assert_eq!(found.folder, "Diary");
        assert_eq!(found.date_format, "YYYY-MM-DD");
        assert_eq!(found.template.as_deref(), Some("Templates/Day.md"));
        assert_eq!(found.confidence, Confidence::Configured);
        let fallback = daily_from_configs(Some("{broken"), Some(periodic)).unwrap();
        assert_eq!(fallback.folder, "Journal");
        assert_eq!(fallback.date_format, "DD.MM.YYYY");
        let disabled = r#"{"daily":{"enabled":false,"folder":"Journal"}}"#;
        assert_eq!(daily_from_configs(None, Some(disabled)), None);
        assert_eq!(daily_from_configs(None, None), None);
    }

    #[test]
    fn templates_folder_comes_from_core_or_templater() {
        assert_eq!(
            templates_from_configs(
                Some(r#"{"folder":"Templates"}"#),
                Some(r#"{"templates_folder":"Tpl"}"#)
            )
            .as_deref(),
            Some("Templates")
        );
        assert_eq!(
            templates_from_configs(Some("{oops"), Some(r#"{"templates_folder":"Tpl"}"#)).as_deref(),
            Some("Tpl")
        );
        assert_eq!(templates_from_configs(None, None), None);
    }

    #[test]
    fn date_names_are_inferred_with_a_share_and_a_folder() {
        let names: Vec<String> = [
            "Journal/2026-03-07.md",
            "Journal/2026-03-08.md",
            "Journal/notes.md",
            "Other/20260309.md",
        ]
        .iter()
        .map(|name| name.to_string())
        .collect();
        let found = infer_daily(&names).unwrap();
        assert_eq!(found.folder, "Journal");
        assert_eq!(found.date_format, "YYYY-MM-DD");
        assert_eq!(found.matched_notes, 3);
        assert_eq!(found.sampled_notes, 4);
        assert!((found.match_share - 0.75).abs() < f64::EPSILON);
        assert_eq!(found.confidence, Confidence::Inferred);
        assert_eq!(infer_daily(&["2026-03-07.md".to_owned()]), None);
        assert_eq!(date_format_of("2026-02-30.md"), None);
    }

    #[test]
    fn task_counts_separate_tasks_plugin_dataview_and_plain() {
        let prefix = "---\ntype: note\n---\n- [ ] due 📅 2026-03-07\n- [x] done ✅\n- [ ] [due:: 2026-03-08] write\n- [ ] plain\n";
        let facts = parse_note_prefix(prefix);
        assert_eq!(facts.tasks.checkboxes, 4);
        assert_eq!(facts.tasks.tasks_plugin, 2);
        assert_eq!(facts.tasks.dataview, 1);
        assert_eq!(facts.tasks.plain, 1);
        assert_eq!(facts.tasks.syntax(), TaskSyntax::TasksPlugin);
        assert_eq!(TaskCounts::default().syntax(), TaskSyntax::None);
    }

    #[test]
    fn frontmatter_property_kinds_are_inferred() {
        let prefix = "---\ntype: book\r\ntitle: Dune\r\npages: 412\r\ndue: 2026-03-07\r\ndone: true\r\ntags: [sci-fi, classic]\r\n---\n";
        let facts = parse_note_prefix(prefix);
        assert_eq!(facts.properties[1], ("title".to_owned(), "Dune".to_owned()));
        assert_eq!(infer_kind(&["412"]), PropertyKind::Number);
        assert_eq!(infer_kind(&["2026-03-07"]), PropertyKind::Date);
        assert_eq!(infer_kind(&["true"]), PropertyKind::Checkbox);
        assert_eq!(infer_kind(&["[a, b]"]), PropertyKind::List);
        assert_eq!(infer_kind(&["Dune"]), PropertyKind::Text);
        assert_eq!(
            infer_kind(&[facts.properties[5].1.as_str()]),
            PropertyKind::List
        );
    }

    #[test]
    fn candidates_group_by_type_and_by_shared_folder_keys() {
        let notes: Vec<NoteFacts> = [
            ("Books/1.md", "type: book\ntitle: Dune\npages: 412"),
            ("Books/2.md", "type: book\ntitle: Emma\npages: 300"),
            (
                "Books/Frankenstein.md",
                "type: book\ntitle: Frank\npages: 200",
            ),
            ("People/Ada.md", "name: Ada\nborn: 1815-12-10"),
            ("People/Grace.md", "name: Grace\nborn: 1906-12-09"),
            ("People/Alan.md", "name: Alan\nborn: 1912-06-23"),
        ]
        .iter()
        .map(|(path, frontmatter)| NoteFacts {
            path: path.to_string(),
            properties: parse_note_prefix(&format!("---\n{frontmatter}\n---\n")).properties,
            tasks: TaskCounts::default(),
        })
        .collect();
        let found = object_candidates(&notes, None);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].name, "Books");
        assert_eq!(found[0].note_count, 3);
        let book_keys: BTreeMap<_, _> = found[0]
            .common_properties
            .iter()
            .map(|property| (property.name.as_str(), property.kind))
            .collect();
        assert_eq!(book_keys.get("pages"), Some(&PropertyKind::Number));
        assert_eq!(book_keys.get("title"), Some(&PropertyKind::Text));
        assert_eq!(found[1].name, "People");
        assert_eq!(found[2].name, "book");
        assert_eq!(found[2].note_count, 3);
        assert_eq!(found[2].folder, "Books");
        assert_eq!(
            template_path(Some("Templates"), "book").as_deref(),
            Some("Templates/book.md")
        );
    }

    #[test]
    fn multibyte_names_and_values_never_panic_a_detection() {
        // Five two-byte characters fill ten bytes; slicing at byte four used
        // to split a character and panic before any date check ran.
        assert_eq!(date_format_of("ééééé.md"), None);
        assert_eq!(classify_value("ééééé"), PropertyKind::Text);
        assert_eq!(
            parse_note_prefix("---\ntype: ééééé\n---\n").properties[0].1,
            "ééééé"
        );
    }

    #[test]
    fn task_syntax_reports_dataview_and_plain_without_plugin_fields() {
        let dataview = TaskCounts {
            checkboxes: 2,
            dataview: 1,
            plain: 1,
            ..TaskCounts::default()
        };
        assert_eq!(dataview.syntax(), TaskSyntax::Dataview);
        let plain = TaskCounts {
            checkboxes: 1,
            plain: 1,
            ..TaskCounts::default()
        };
        assert_eq!(plain.syntax(), TaskSyntax::Plain);
    }

    #[test]
    fn candidates_need_three_notes_and_two_shared_keys() {
        let notes: Vec<NoteFacts> = [
            ("People/A.md", "name: Ada\nborn: 1815-12-10"),
            ("People/B.md", "name: Grace\nborn: 1906-12-09"),
        ]
        .iter()
        .map(|(path, frontmatter)| NoteFacts {
            path: path.to_string(),
            properties: parse_note_prefix(&format!("---\n{frontmatter}\n---\n")).properties,
            tasks: TaskCounts::default(),
        })
        .collect();
        assert!(object_candidates(&notes, None).is_empty());
    }
}
