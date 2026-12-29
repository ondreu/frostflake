//! Daily notes, shared by every host: a note per day at a path rendered from
//! a moment-style format, created from a template, with the unfinished tasks
//! of the latest earlier daily note carried over.
//!
//! Nothing here touches the file system: the hosts read the template and the
//! earlier notes and write the result through their shared write path.

use serde::{Deserialize, Serialize};

use pkm_retrieval::metadata;
use pkm_template::{
    DateFormatError, DatePart, LocalTime, MORE_VARIABLES, RenderedTemplate, VARIABLES, Vars,
    date_parts, format_date as moment_date, format_parts, parse_date, parse_parts,
    render_keeping_unknown, render_note_template,
};

/// Where daily notes live when the settings name no folder.
pub const DEFAULT_FOLDER: &str = "Daily";
/// The date format the daily notes view, the desktop, and the MCP tools use
/// when the settings name none: one note per day at `YYYY-MM-DD.md`.
pub const DEFAULT_FORMAT: &str = "YYYY-MM-DD";
/// The heading the carried-over tasks go under.
pub const CARRIED_OVER_HEADING: &str = "## Carried over";

/// The daily-notes settings, as the UI stores and passes them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct DailySettings {
    /// Vault-relative folder; `""` is the vault root.
    pub folder: String,
    /// Moment-style date format: `YYYY`, `MM`, `DD`, `ddd`, `dddd`, `MMM`,
    /// and `MMMM`, with `/` creating subfolders. Other letters are refused,
    /// so a typo cannot become text in the path.
    pub format: String,
    /// Vault path of the template note, or `null` for an empty note.
    pub template: Option<String>,
    /// Whether the unfinished tasks of the latest earlier daily note are
    /// copied into a new note.
    pub carry_over: bool,
}

impl Default for DailySettings {
    fn default() -> Self {
        Self {
            folder: DEFAULT_FOLDER.to_owned(),
            format: DEFAULT_FORMAT.to_owned(),
            template: None,
            carry_over: false,
        }
    }
}

/// Why a daily-note operation cannot run. Every case is a code the hosts
/// and the MCP tools return as is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DailyError {
    /// The folder, format, template path, or a rendered path is unusable.
    InvalidSettings(String),
    /// Not a calendar date in `YYYY-MM-DD` form.
    InvalidDate(String),
    /// The template's folder is not in the vault.
    TemplateFolderMissing(String),
    /// The template file is not in the vault.
    TemplateFileMissing(String),
    /// A template insert range is outside the note or not on a char boundary.
    InvalidRange(String),
    /// The target note's frontmatter cannot be merged into.
    InvalidFrontmatter(String),
    /// The template's own frontmatter cannot be read for a merge.
    InvalidTemplate(String),
}

impl DailyError {
    /// The error code the hosts return: `invalid_settings`, `invalid_date`,
    /// `template_folder_missing`, `template_missing`, `invalid_range`,
    /// `invalid_frontmatter`, or `invalid_template`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidSettings(_) => "invalid_settings",
            Self::InvalidDate(_) => "invalid_date",
            Self::TemplateFolderMissing(_) => "template_folder_missing",
            Self::TemplateFileMissing(_) => "template_missing",
            Self::InvalidRange(_) => "invalid_range",
            Self::InvalidFrontmatter(_) => "invalid_frontmatter",
            Self::InvalidTemplate(_) => "invalid_template",
        }
    }
}

impl std::fmt::Display for DailyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidSettings(message) => formatter.write_str(message),
            Self::InvalidDate(date) => {
                write!(
                    formatter,
                    "{date:?} is not a calendar date in YYYY-MM-DD form"
                )
            }
            Self::TemplateFolderMissing(folder) => {
                write!(
                    formatter,
                    "the template folder {folder:?} is not in the vault"
                )
            }
            Self::TemplateFileMissing(path) => {
                write!(formatter, "the template note {path:?} is not in the vault")
            }
            Self::InvalidRange(message)
            | Self::InvalidFrontmatter(message)
            | Self::InvalidTemplate(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for DailyError {}

/// A daily note the caller should write: its vault path and rendered source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DailyPlan {
    pub path: String,
    pub source: String,
    /// How many tasks were carried over.
    pub carried: usize,
}

/// A format that names one note per day: a year, a month, and a day.
fn parse_format(format: &str) -> Result<Vec<DatePart>, DailyError> {
    let parts = date_parts(format).map_err(|error| match error {
        DateFormatError::InvalidFormat(message) => DailyError::InvalidSettings(message),
        DateFormatError::InvalidDate(date) => DailyError::InvalidDate(date),
    })?;
    let has = |wanted: &DatePart| parts.contains(wanted);
    if !(has(&DatePart::Year) && has(&DatePart::Month) && has(&DatePart::Day)) {
        return Err(DailyError::InvalidSettings(format!(
            "{format:?} must name a year (YYYY), a month (MM), and a day (DD)"
        )));
    }
    Ok(parts)
}

/// `date` (a calendar date in `YYYY-MM-DD` form) written with a moment-style
/// format: `YYYY`, `MM`, `DD`, `ddd`, `dddd`, `MMM`, and `MMMM`.
pub fn format_date(date: &str, format: &str) -> Result<String, DailyError> {
    moment_date(date, format).map_err(|error| match error {
        DateFormatError::InvalidDate(date) => DailyError::InvalidDate(date),
        DateFormatError::InvalidFormat(message) => DailyError::InvalidSettings(message),
    })
}

/// The folder of the settings, validated: `""` (the vault root) or a
/// portable, visible, vault-relative folder.
fn folder_of(settings: &DailySettings) -> Result<String, DailyError> {
    let folder = settings.folder.trim_end_matches('/');
    if folder.is_empty() {
        return Ok(String::new());
    }
    if folder.starts_with('/')
        || pkm_core::portable::check_relative_path(folder).is_err()
        || folder.split('/').any(|part| part.starts_with('.'))
    {
        return Err(DailyError::InvalidSettings(format!(
            "the daily-notes folder {folder:?} is not a portable vault-relative folder"
        )));
    }
    Ok(folder.to_owned())
}

/// Checks the settings without a date: the folder is a portable visible
/// vault-relative folder and the format names one note per day.
pub fn validate(settings: &DailySettings) -> Result<(), DailyError> {
    folder_of(settings)?;
    parse_format(&settings.format)?;
    Ok(())
}

/// The vault path of the daily note for `date` (`YYYY-MM-DD`).
pub fn daily_path(date: &str, settings: &DailySettings) -> Result<String, DailyError> {
    let Some(date) = parse_date(date) else {
        return Err(DailyError::InvalidDate(date.to_owned()));
    };
    let folder = folder_of(settings)?;
    let parts = parse_format(&settings.format)?;
    let name = format_parts(date, &parts);
    let path = if folder.is_empty() {
        name
    } else {
        format!("{folder}/{name}")
    };
    if pkm_core::portable::check_relative_path(&path).is_err() {
        return Err(DailyError::InvalidSettings(format!(
            "{path:?} is not a portable note path"
        )));
    }
    if path.split('/').any(|part| part.starts_with('.')) {
        return Err(DailyError::InvalidSettings(format!(
            "{path:?} would be hidden"
        )));
    }
    Ok(format!("{path}.md"))
}

/// The date (`YYYY-MM-DD`) a vault path names, or `None` when the path is
/// not a daily note of these settings.
pub fn daily_date(path: &str, settings: &DailySettings) -> Option<String> {
    let folder = folder_of(settings).ok()?;
    let parts = parse_format(&settings.format).ok()?;
    let relative = if folder.is_empty() {
        path
    } else {
        path.strip_prefix(folder.as_str())?.strip_prefix('/')?
    };
    let (name, extension) = relative.rsplit_once('.')?;
    if !extension.eq_ignore_ascii_case("md") {
        return None;
    }
    let date = parse_parts(name, &parts)?;
    // The names (weekday, month) and the digit widths have to agree with the
    // date, or the file is not a note of this format.
    if format_parts(date, &parts) != name {
        return None;
    }
    Some(format!("{:04}-{:02}-{:02}", date.0, date.1, date.2))
}

/// A template with Obsidian's daily-note variables: `{{date}}`,
/// `{{date:FORMAT}}`, `{{title}}`, and `{{time}}`, and the others every
/// template has. Names nobody knows stay as written.
pub fn render_template(
    template: &str,
    date: &str,
    time: &str,
    title: &str,
) -> Result<String, DailyError> {
    let Some((year, month, day)) = parse_date(date) else {
        return Err(DailyError::InvalidDate(date.to_owned()));
    };
    let (hour, minute) = time
        .split_once(':')
        .and_then(|(hour, minute)| Some((hour.parse().ok()?, minute.parse().ok()?)))
        .unwrap_or((0, 0));
    let vars = Vars::new(
        title,
        "Daily",
        LocalTime {
            year: u16::try_from(year).unwrap_or(0),
            month: month as u8,
            day: day as u8,
            hour,
            minute,
        },
    )
    .with_time(time);
    let recognized: Vec<&str> = VARIABLES.into_iter().chain(MORE_VARIABLES).collect();
    render_keeping_unknown(template, &vars, &recognized, str::to_owned).map_err(|error| match error
    {
        pkm_template::TemplateError::InvalidFormat(message) => DailyError::InvalidSettings(message),
        other => DailyError::InvalidSettings(other.to_string()),
    })
}

/// Renders a plain note template for a *new* note (create-from-template):
/// every built-in variable (`title`, `type`, `date`, `year`, `month`,
/// `day`, `time` as HH:MM, `datetime`), `{{date:FORMAT}}`, and `{{cursor}}`
/// (removed; its byte offset in the rendered text is kept). Unknown
/// variables stay as written. The caller appends its `body` after the
/// rendered text (with the usual blank-line join) and creates frontmatter
/// exactly as the template wrote it.
pub fn render_note(
    template: &str,
    title: &str,
    kind: &str,
    time: &str,
    date: &str,
) -> Result<RenderedTemplate, DailyError> {
    let Some((year, month, day)) = parse_date(date) else {
        return Err(DailyError::InvalidDate(date.to_owned()));
    };
    // The caller's local time as HH:MM also fills the LocalTime, so
    // `{{datetime}}` carries the real clock time (not midnight).
    let (hour, minute) = time
        .split_once(':')
        .and_then(|(h, m)| Some((h.parse::<u8>().ok()?, m.parse::<u8>().ok()?)))
        .unwrap_or((0, 0));
    let vars = Vars::new(
        title,
        kind,
        LocalTime {
            year: u16::try_from(year).unwrap_or(0),
            month: month as u8,
            day: day as u8,
            hour,
            minute,
        },
    )
    .with_time(time);
    render_note_template(template, &vars).map_err(|error| match error {
        pkm_template::TemplateError::InvalidFormat(message) => DailyError::InvalidSettings(message),
        other => DailyError::InvalidSettings(other.to_string()),
    })
}

/// One byte patch of a note (`start_byte..end_byte` replaced), in the
/// transaction shape every host already writes with.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct InsertPatch {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// What an insert-template plan makes: the patches for the target note and
/// the final byte offset of `{{cursor}}` (or of the insertion point).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InsertPlan {
    pub patches: Vec<InsertPatch>,
    pub cursor_byte: usize,
}

/// Lines of a note with their byte ranges (`\n` endings kept, `\r` stays).
fn line_ranges(source: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start = 0;
    for (index, byte) in source.bytes().enumerate() {
        if byte == b'\n' {
            ranges.push((start, index + 1));
            start = index + 1;
        }
    }
    if start < source.len() {
        ranges.push((start, source.len()));
    }
    ranges
}

fn line_text(source: &str, range: (usize, usize)) -> &str {
    source[range.0..range.1].trim_end_matches(['\r', '\n'])
}

/// The frontmatter block of a note that *starts* with `---`: the byte range
/// of the whole block (both delimiter lines) and of its body lines. A note
/// whose first line is `---` but has no closing `---` line is refused.
fn frontmatter_range(source: &str) -> Result<Option<(usize, usize, usize, usize)>, DailyError> {
    let lines = line_ranges(source);
    let Some(first) = lines.first() else {
        return Ok(None);
    };
    let bom = source.starts_with('\u{feff}') as usize * 3;
    // With a BOM the first line still reads `---` (the BOM is not text).
    let first_text = line_text(source, *first)
        .strip_prefix('\u{feff}')
        .unwrap_or_else(|| line_text(source, *first));
    if first_text != "---" {
        return Ok(None);
    }
    for (index, range) in lines.iter().enumerate().skip(1) {
        if line_text(source, *range) == "---" {
            let body_start = first.1;
            let body_end = range.0;
            let end = lines.get(index + 1).map_or(source.len(), |line| line.0);
            return Ok(Some((bom, body_start, body_end, end)));
        }
    }
    Err(DailyError::InvalidFrontmatter(
        "the note's frontmatter has no closing --- line".into(),
    ))
}

/// The top-level keys of a YAML block, in order, with the byte span of each
/// key's lines (continuation lines included). Invalid YAML is refused.
fn yaml_key_spans(block: &str) -> Result<Vec<(String, usize, usize)>, DailyError> {
    let lines = line_ranges(block);
    let mut spans: Vec<(String, usize, usize)> = Vec::new();
    for (start, end) in lines {
        let text = line_text(block, (start, end));
        let key = text.split(':').next().unwrap_or("").trim();
        let plain = !key.is_empty()
            && !text.starts_with([' ', '\t', '-', '#'])
            && key
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'));
        if plain {
            spans.push((key.to_owned(), start, end));
        } else if let Some(last) = spans.last_mut() {
            last.2 = end;
        }
    }
    Ok(spans)
}

/// Plans inserting a rendered template into `target` at `at_byte`
/// (replacing `at_byte..at_byte + replace_len`): the template's
/// frontmatter keys merge into the target's without duplicating or
/// overwriting, and the template body lands at the insertion point. Every
/// byte outside those two ranges is kept. Patches use original-note
/// coordinates. A range inside the target's frontmatter clamps to just
/// after it. `{{cursor}}` in frontmatter falls back to the insertion point.
pub fn plan_insert_template(
    target: &str,
    rendered: &RenderedTemplate,
    at_byte: usize,
    replace_len: usize,
) -> Result<InsertPlan, DailyError> {
    if target.get(at_byte..at_byte + replace_len).is_none() {
        return Err(DailyError::InvalidRange(format!(
            "the insert range {at_byte}..{} is not in the note",
            at_byte + replace_len
        )));
    }
    let bom = target.starts_with('\u{feff}') as usize * 3;
    let (has_frontmatter, body_end, front_end) = match frontmatter_range(target)? {
        Some((_, _, body_end, front_end)) => (true, body_end, front_end),
        None => (false, 0, 0),
    };
    // The template's own block and body, sliced once. The body is inserted
    // exactly as written after the closing `---` line (its leading blank
    // line included): the template author controls the bytes, the planner
    // never trims them away.
    let (template_block, template_body, template_front_end) =
        match frontmatter_range(&rendered.text) {
            Ok(Some((_, t_body_start, t_body_end, t_end))) => (
                rendered.text[t_body_start..t_body_end].to_owned(),
                rendered.text[t_end..].to_owned(),
                t_end,
            ),
            Ok(None) => (String::new(), rendered.text.clone(), 0),
            Err(DailyError::InvalidFrontmatter(message)) => {
                return Err(DailyError::InvalidTemplate(message));
            }
            Err(error) => return Err(error),
        };
    let has_template_frontmatter = template_front_end > 0;
    let template_keys = if has_template_frontmatter {
        yaml_key_spans(&template_block).map_err(|error| match error {
            DailyError::InvalidFrontmatter(message) => DailyError::InvalidTemplate(message),
            other => other,
        })?
    } else {
        Vec::new()
    };
    let insert_at = if has_frontmatter && at_byte < front_end {
        front_end
    } else {
        at_byte
    };
    // A clamped range replaces nothing: the selection inside frontmatter
    // cannot be replaced, so the insert becomes a pure insertion after it.
    let insert_end = if insert_at != at_byte {
        insert_at
    } else {
        at_byte + replace_len
    };
    let (frontmatter_shift, frontmatter_patch): (usize, Option<InsertPatch>) =
        if template_keys.is_empty() {
            (0, None)
        } else if has_frontmatter {
            let target_block = &target[bom + 4..body_end];
            let existing: Vec<String> = yaml_key_spans(target_block)
                .map(|spans| spans.into_iter().map(|(key, _, _)| key).collect())
                .unwrap_or_default();
            let eol = if target[..front_end].contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let mut merged = String::new();
            let mut seen = std::collections::BTreeSet::new();
            for (key, start, end) in &template_keys {
                if existing.contains(key) || !seen.insert(key.clone()) {
                    continue;
                }
                merged.push_str(template_block[*start..*end].trim_end_matches(['\r', '\n']));
                merged.push_str(eol);
            }
            let shift = merged.len();
            let patch = if merged.is_empty() {
                None
            } else {
                Some(InsertPatch {
                    start_byte: body_end,
                    end_byte: body_end,
                    replacement: merged,
                })
            };
            (shift, patch)
        } else {
            let eol = if template_block.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let mut block = String::from("---");
            block.push_str(eol);
            let mut seen = std::collections::BTreeSet::new();
            for (key, start, end) in &template_keys {
                if !seen.insert(key.clone()) {
                    continue;
                }
                block.push_str(template_block[*start..*end].trim_end_matches(['\r', '\n']));
                block.push_str(eol);
            }
            block.push_str("---");
            block.push_str(eol);
            let shift = block.len();
            (
                shift,
                Some(InsertPatch {
                    start_byte: bom,
                    end_byte: bom,
                    replacement: block,
                }),
            )
        };
    let mut patches: Vec<InsertPatch> = frontmatter_patch.clone().into_iter().collect();
    patches.push(InsertPatch {
        start_byte: insert_at,
        end_byte: insert_end,
        replacement: template_body,
    });
    patches.sort_by_key(|patch| patch.start_byte);
    // Final caret byte: insertion point, plus the merge shift when the
    // frontmatter patch is written before it, plus the in-body marker offset.
    let shift_before = if frontmatter_patch
        .as_ref()
        .is_some_and(|patch| patch.start_byte <= insert_at)
    {
        frontmatter_shift
    } else {
        0
    };
    let cursor_byte = match rendered.cursor_byte {
        Some(byte) if byte >= template_front_end => {
            insert_at + shift_before + (byte - template_front_end)
        }
        _ => insert_at + shift_before,
    };
    Ok(InsertPlan {
        patches,
        cursor_byte,
    })
}

/// The plan for the daily note of `date`: its path, its source (the template
/// with `time` and its own title, then the unfinished tasks of the latest
/// earlier note of `earlier` when carry-over is on), and how many tasks were
/// carried over.
///
/// `earlier` holds `(path, source)` pairs; entries that are not daily notes
/// of these settings are ignored.
pub fn plan_daily_note(
    settings: &DailySettings,
    date: &str,
    time: &str,
    template: Option<&str>,
    earlier: &[(String, String)],
) -> Result<DailyPlan, DailyError> {
    let path = daily_path(date, settings)?;
    let title = path
        .rsplit_once('/')
        .map_or(path.as_str(), |(_, name)| name)
        .strip_suffix(".md")
        .unwrap_or(&path);
    let mut source = render_template(template.unwrap_or_default(), date, time, title)?;
    let mut carried = 0;
    if settings.carry_over {
        // Every earlier daily note, newest first: a task carries from the
        // newest note that still has it open, unless a newer note (or the
        // new note's own template text) already carries the same trimmed
        // task line in any state — a settled copy (`[x]`/`[-]`) blocks the
        // older open one, so skipping a day loses nothing and finishing a
        // task is never undone by an older copy. Walking stops at the
        // first note that would add nothing new.
        let mut notes: Vec<(String, &str, &String)> = earlier
            .iter()
            .filter_map(|(path, earlier_source)| {
                let found = daily_date(path, settings)?;
                (found.as_str() < date).then_some((found, path.as_str(), earlier_source))
            })
            .collect();
        notes.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(a.1)));
        let key = |line: &str| -> String {
            // The task's identity is its text without the checkbox state:
            // a settled `[x]`/`[-]` copy blocks the older open one.
            let text = line.trim();
            let text = text
                .strip_prefix("- [")
                .and_then(|rest| rest.split_once(']').map(|(_, tail)| tail))
                .unwrap_or(text);
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase()
        };
        let mut seen: std::collections::HashSet<String> = source
            .lines()
            .map(key)
            .filter(|line| {
                line.contains("[ ]")
                    || line.contains("[/]")
                    || line.contains("[x]")
                    || line.contains("[-]")
            })
            .collect();
        let mut tasks: Vec<String> = Vec::new();
        for (_, _, earlier_source) in &notes {
            let mut added = false;
            for task in metadata::tasks(earlier_source) {
                let Some(line) = earlier_source.get(task.start_byte..task.end_byte) else {
                    continue;
                };
                let task_key = key(line);
                if seen.contains(&task_key) {
                    continue;
                }
                seen.insert(task_key);
                if task.state == "open" || task.state == "in_progress" {
                    tasks.push(line.to_owned());
                    added = true;
                }
            }
            if !added {
                break;
            }
        }
        carried = tasks.len();
        if carried > 0 {
            if !source.is_empty() {
                if !source.ends_with('\n') {
                    source.push('\n');
                }
                source.push('\n');
            }
            source.push_str(CARRIED_OVER_HEADING);
            source.push_str("\n\n");
            for task in tasks {
                source.push_str(&task);
                source.push('\n');
            }
        }
    }
    Ok(DailyPlan {
        path,
        source: with_date(source, date),
        carried,
    })
}

/// A new daily note's text with its day in the `date` property. A template's
/// own value stays, a blank one is filled, and frontmatter nobody can read is
/// left as the template wrote it.
pub fn with_date(mut source: String, date: &str) -> String {
    let fields = metadata::frontmatter(&source).and_then(|front| front.value);
    let own = fields.as_ref().and_then(|value| value.as_object());
    let name = own
        .and_then(|fields| fields.keys().find(|key| key.eq_ignore_ascii_case("date")))
        .map_or("date", String::as_str);
    let blank = own.and_then(|fields| fields.get(name)).is_none_or(|value| {
        value.is_null() || value.as_str().is_some_and(|text| text.trim().is_empty())
    });
    if !blank {
        return source;
    }
    let set = std::iter::once((name.to_owned(), date.into())).collect();
    if let Ok(Some(edit)) = metadata::edit_frontmatter(&source, &set, &[]) {
        source.replace_range(edit.start_byte..edit.end_byte, &edit.replacement);
    }
    source
}

/// The raw lines of checkbox tasks that are still open (`[ ]`) or in
/// progress (`[/]`), in document order.
pub fn carried_tasks(source: &str) -> Vec<String> {
    metadata::tasks(source)
        .into_iter()
        .filter(|task| task.state == "open" || task.state == "in_progress")
        .filter_map(|task| {
            source
                .get(task.start_byte..task.end_byte)
                .map(str::to_owned)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(format: &str) -> DailySettings {
        DailySettings {
            format: format.to_owned(),
            ..DailySettings::default()
        }
    }

    fn code(error: DailyError) -> &'static str {
        error.code()
    }

    #[test]
    fn paths_follow_the_folder_and_format() {
        let plain = DailySettings::default();
        assert_eq!(
            daily_path("2026-12-09", &plain).unwrap(),
            "Daily/2026-12-09.md"
        );
        let nested = settings("YYYY/MM/MMMM/YYYY-MM-DD");
        assert_eq!(
            daily_path("2026-12-09", &nested).unwrap(),
            "Daily/2026/12/December/2026-12-09.md"
        );
        let root = DailySettings {
            folder: String::new(),
            ..DailySettings::default()
        };
        assert_eq!(daily_path("2026-12-09", &root).unwrap(), "2026-12-09.md");
    }

    #[test]
    fn the_weekday_and_month_tokens_use_english_names() {
        assert_eq!(
            format_date("2026-12-09", "ddd dddd MMM MMMM").unwrap(),
            "Wed Wednesday Dec December"
        );
        assert_eq!(format_date("2026-01-04", "ddd").unwrap(), "Sun");
        assert_eq!(format_date("2024-02-29", "MMM").unwrap(), "Feb");
    }

    #[test]
    fn a_format_needs_a_full_date_and_known_tokens() {
        assert_eq!(
            code(daily_path("2026-12-09", &settings("MM-DD")).unwrap_err()),
            "invalid_settings"
        );
        assert_eq!(
            code(daily_path("2026-12-09", &settings("YYYY-MM-DD HH")).unwrap_err()),
            "invalid_settings"
        );
        assert_eq!(
            code(daily_path("2026-12-09", &settings("YYYY-MM-DD [daily]")).unwrap_err()),
            "invalid_settings"
        );
        // Letters that are not one of the seven tokens are refused too.
        assert_eq!(
            code(daily_path("2026-12-09", &settings("[YYYY]-MM-DD")).unwrap_err()),
            "invalid_settings"
        );
    }

    #[test]
    fn an_impossible_date_is_refused() {
        for date in [
            "2026-02-30",
            "2026-13-01",
            "2026-00-10",
            "09.12.2026",
            "2026-1-9",
        ] {
            assert_eq!(
                code(daily_path(date, &DailySettings::default()).unwrap_err()),
                "invalid_date",
                "{date}"
            );
        }
        assert_eq!(
            format_date("2023-02-29", "YYYY").unwrap_err().code(),
            "invalid_date"
        );
    }

    #[test]
    fn a_daily_path_parses_back_to_its_date() {
        let settings = DailySettings::default();
        assert_eq!(
            daily_date("Daily/2026-12-09.md", &settings).as_deref(),
            Some("2026-12-09")
        );
        assert_eq!(
            daily_date("Daily/2026-12-09.MD", &settings).as_deref(),
            Some("2026-12-09")
        );
        for path in [
            "Daily/notes.md",
            "Daily/2026-12-09 extra.md",
            "Daily/2026-12-09.txt",
            "Daily/2026-13-01.md",
            "Other/2026-12-09.md",
            "Daily/2026-12-09",
        ] {
            assert_eq!(daily_date(path, &settings), None, "{path}");
        }
    }

    #[test]
    fn nested_and_named_formats_parse_back() {
        let settings = settings("YYYY/MM/MMMM/dddd/YYYY-MM-DD");
        let path = daily_path("2026-12-09", &settings).unwrap();
        assert_eq!(path, "Daily/2026/12/December/Wednesday/2026-12-09.md");
        assert_eq!(daily_date(&path, &settings).as_deref(), Some("2026-12-09"));
        // The names must agree with the numbers.
        assert_eq!(
            daily_date("Daily/2026/12/December/Thursday/2026-12-09.md", &settings),
            None
        );
    }

    #[test]
    fn a_template_renders_obsidian_variables() {
        let source = render_template(
            "# {{title}}\n\nDate: {{date}} ({{date:dddd, MMMM DD}})\nTime: {{time}}\n",
            "2026-12-09",
            "14:05",
            "2026-12-09",
        )
        .unwrap();
        assert_eq!(
            source,
            "# 2026-12-09\n\nDate: 2026-12-09 (Wednesday, December 09)\nTime: 14:05\n"
        );
        assert_eq!(
            render_template("{{ date }}", "2026-12-09", "14:05", "x").unwrap(),
            "2026-12-09"
        );
    }

    #[test]
    fn a_daily_template_knows_every_variable() {
        assert_eq!(
            render_template(
                "{{weekday}} {{week}} {{tomorrow:D. M.}} {{time:h:mm A}}{{cursor}}",
                "2026-12-31",
                "14:05",
                "x"
            )
            .unwrap(),
            "Thursday 53 1. 1. 2:05 PM"
        );
    }

    #[test]
    fn unknown_template_variables_stay_as_written() {
        assert_eq!(
            render_template("{{weather}} {{date:}}", "2026-12-09", "14:05", "x").unwrap(),
            "{{weather}} {{date:}}"
        );
    }

    #[test]
    fn a_new_daily_note_has_its_day_as_a_property() {
        let made = |template: Option<&str>| {
            plan_daily_note(
                &DailySettings::default(),
                "2026-12-09",
                "08:00",
                template,
                &[],
            )
            .unwrap()
            .source
        };
        assert_eq!(made(None), "---\ndate: 2026-12-09\n---\n");
        assert_eq!(
            made(Some("# {{title}}\n")),
            "---\ndate: 2026-12-09\n---\n# 2026-12-09\n"
        );
        // The template's other properties and its line endings stay.
        assert_eq!(
            made(Some("---\r\ntype: Daily # kept\r\n---\r\nText\r\n")),
            "---\r\ntype: Daily # kept\r\ndate: 2026-12-09\r\n---\r\nText\r\n"
        );
        // A blank one is filled, whatever its case; an own value stays.
        assert_eq!(
            made(Some("---\nDate:\n---\n")),
            "---\nDate: 2026-12-09\n---\n"
        );
        let own = "---\ndate: a day\n---\n";
        assert_eq!(made(Some(own)), own);
        // Frontmatter nobody can read is the template's own business.
        let broken = "---\n[not: a mapping\n---\nText\n";
        assert_eq!(made(Some(broken)), broken);
    }

    #[test]
    fn carry_over_appends_unfinished_tasks_under_one_heading() {
        let earlier = "---\ntags: [daily]\n---\n\n- [ ] Open one\n- [x] Done\n- [/] Working\n- [-] Dropped\n  - [ ] Nested\n";
        let plan = plan_daily_note(
            &carry_over_settings(),
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(plan.carried, 3);
        assert!(plan.source.starts_with(
            "---\ndate: 2026-12-09\n---\n# Daily\n\n## Carried over\n\n- [ ] Open one\n"
        ));
        assert!(plan.source.ends_with("- [/] Working\n  - [ ] Nested\n"));
        assert!(plan.source.contains("## Carried over"));
        assert!(!plan.source.contains("- [x]"));
        assert!(!plan.source.contains("- [-] Dropped"));
    }

    #[test]
    fn carry_over_survives_a_skipped_day_without_resurrecting_settled_tasks() {
        // Day -1 settled "- [ ] Pump check" (it is [x] there); day -3 still
        // has it open. The settled copy blocks the older one. A task only
        // on day -3 still carries.
        let latest = "# Day\n\n- [x] Pump check\n- [ ] Latest only\n";
        let older = "# Day\n\n- [ ] Pump check\n- [ ] Older only\n";
        let plan = plan_daily_note(
            &carry_over_settings(),
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &[
                ("Daily/2026-12-08.md".into(), latest.into()),
                ("Daily/2026-12-06.md".into(), older.into()),
            ],
        )
        .unwrap();
        assert_eq!(plan.carried, 2);
        let source = &plan.source;
        assert!(source.contains("- [ ] Latest only"), "{source}");
        assert!(source.contains("- [ ] Older only"), "{source}");
        assert!(!source.contains("- [ ] Pump check"), "{source}");
    }

    #[test]
    fn carry_over_dedupes_the_same_task_across_days() {
        let latest = "- [ ] Same task\n";
        let older = "- [ ] Same task\n- [ ] Other task\n";
        let plan = plan_daily_note(
            &carry_over_settings(),
            "2026-12-09",
            "08:00",
            Some(""),
            &[
                ("Daily/2026-12-08.md".into(), latest.into()),
                ("Daily/2026-12-07.md".into(), older.into()),
            ],
        )
        .unwrap();
        assert_eq!(plan.carried, 2, "{}", plan.source);
        assert_eq!(
            plan.source.matches("Same task").count(),
            1,
            "{}",
            plan.source
        );
    }

    #[test]
    fn carry_over_reads_crlf_and_bom_notes() {
        let earlier =
            "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\n- [ ] Pump check\r\n- [x] Done\r\n";
        let settings = carry_over_settings();
        let plan = plan_daily_note(
            &settings,
            "2026-12-09",
            "08:00",
            None,
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(
            plan.source,
            "---\ndate: 2026-12-09\n---\n## Carried over\n\n- [ ] Pump check\n"
        );
        assert!(!plan.source.contains('\r'));
    }

    #[test]
    fn carry_over_walks_earlier_notes_newest_first_and_skips_same_day_and_later() {
        let settings = carry_over_settings();
        let earlier = [
            (
                "Daily/2026-12-07.md".to_owned(),
                "- [ ] From the seventh\n".to_owned(),
            ),
            (
                "Daily/2026-12-08.md".to_owned(),
                "- [ ] From the eighth\n".to_owned(),
            ),
            (
                "Daily/2026-12-09.md".to_owned(),
                "- [ ] From today\n".to_owned(),
            ),
            (
                "Daily/2026-12-10.md".to_owned(),
                "- [ ] From tomorrow\n".to_owned(),
            ),
            (
                "Daily/notes.md".to_owned(),
                "- [ ] Not a daily note\n".to_owned(),
            ),
        ];
        let plan = plan_daily_note(&settings, "2026-12-09", "08:00", None, &earlier).unwrap();
        assert_eq!(
            plan.source,
            "---\ndate: 2026-12-09\n---\n## Carried over\n\n- [ ] From the eighth\n- [ ] From the seventh\n"
        );
    }

    #[test]
    fn carry_over_writes_no_heading_without_unfinished_tasks() {
        let settings = carry_over_settings();
        let earlier = "Only prose, and\n- [x] a finished task.\n";
        let plan = plan_daily_note(
            &settings,
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(plan.source, "---\ndate: 2026-12-09\n---\n# Daily\n");
        assert_eq!(plan.carried, 0);
        // No earlier note at all is the same as an empty one.
        let plan = plan_daily_note(&settings, "2026-12-09", "08:00", None, &[]).unwrap();
        assert_eq!(plan.source, "---\ndate: 2026-12-09\n---\n");
    }

    #[test]
    fn carry_over_is_off_by_default() {
        let earlier = [("Daily/2026-12-08.md".to_owned(), "- [ ] Open\n".to_owned())];
        let plan = plan_daily_note(
            &DailySettings::default(),
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &earlier,
        )
        .unwrap();
        assert_eq!(plan.source, "---\ndate: 2026-12-09\n---\n# Daily\n");
        assert_eq!(plan.carried, 0);
    }

    fn carry_over_settings() -> DailySettings {
        DailySettings {
            carry_over: true,
            ..DailySettings::default()
        }
    }

    fn applied(target: &str, plan: &InsertPlan) -> String {
        let mut out = target.to_owned();
        for patch in plan.patches.iter().rev() {
            out.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        }
        out
    }

    #[test]
    fn insert_merges_frontmatter_without_duplicating_and_keeps_every_other_byte() {
        let rendered = render_note(
            "---\ntags: [person]\ncompany: Acme\n---\n\n# {{title}}\n\n{{cursor}}Body.\n",
            "Ada",
            "",
            "09:05",
            "2026-12-09",
        )
        .unwrap();
        let target = "---\ntags: [work]\n---\n\n# Ada\n\nTail.\n";
        let at = target.find("Tail.").unwrap();
        let plan = plan_insert_template(target, &rendered, at, 0).unwrap();
        // The template body (blank line after its `---` included) lands at
        // the caret exactly as written; the merged key joins the frontmatter.
        assert_eq!(
            applied(target, &plan),
            "---\ntags: [work]\ncompany: Acme\n---\n\n# Ada\n\n\n# Ada\n\nBody.\nTail.\n"
        );
        // `{{cursor}}` sat before `Body.`, so the caret lands there,
        // shifted by the one merged frontmatter line.
        let expected = applied(target, &plan).find("Body.").unwrap();
        assert_eq!(plan.cursor_byte, expected);
    }

    #[test]
    fn insert_into_a_note_without_frontmatter_creates_the_block() {
        let rendered = render_note(
            "---\ntags: [person]\n---\n\nText.\n",
            "Ada",
            "",
            "09:05",
            "2026-12-09",
        )
        .unwrap();
        let target = "# Ada\n";
        let plan = plan_insert_template(target, &rendered, target.len(), 0).unwrap();
        assert_eq!(
            applied(target, &plan),
            "---\ntags: [person]\n---\n# Ada\n\nText.\n"
        );
    }

    #[test]
    fn insert_refuses_bad_ranges_and_unclosed_frontmatter_without_writing() {
        let rendered = render_note("Body.\n", "Ada", "", "09:05", "2026-12-09").unwrap();
        assert_eq!(
            plan_insert_template("abc", &rendered, 99, 0)
                .unwrap_err()
                .code(),
            "invalid_range"
        );
        // A range that splits a character is out of bounds.
        assert_eq!(
            plan_insert_template("café", &rendered, 4, 0)
                .unwrap_err()
                .code(),
            "invalid_range"
        );
        assert_eq!(
            plan_insert_template("---\ntags: [a]\n# no close\n", &rendered, 0, 0)
                .unwrap_err()
                .code(),
            "invalid_frontmatter"
        );
        let broken = pkm_template::RenderedTemplate {
            text: "---\ntags: [a]\nno close\n".into(),
            cursor_byte: None,
        };
        assert_eq!(
            plan_insert_template("# A\n", &broken, 0, 0)
                .unwrap_err()
                .code(),
            "invalid_template"
        );
    }

    #[test]
    fn insert_clamps_a_range_inside_frontmatter_and_replaces_a_selection() {
        let rendered = render_note("X\n", "Ada", "", "09:05", "2026-12-09").unwrap();
        let target = "---\ntags: [a]\n---\n\nKeep me.\n";
        // Byte 6 is inside the frontmatter: the insert clamps to just after
        // the closing `---` line (its newline kept), before the blank line.
        let plan = plan_insert_template(target, &rendered, 6, 0).unwrap();
        assert_eq!(
            applied(target, &plan),
            "---\ntags: [a]\n---\nX\n\nKeep me.\n"
        );
        let target = "Before OLD after\n";
        let plan = plan_insert_template(target, &rendered, 7, 3).unwrap();
        assert_eq!(applied(target, &plan), "Before X\n after\n");
    }

    #[test]
    fn insert_keeps_bom_and_crlf_bytes_outside_the_edits() {
        let rendered = render_note(
            "---\ncompany: Acme\n---\n\nBody.\n",
            "Ada",
            "",
            "09:05",
            "2026-12-09",
        )
        .unwrap();
        let target = "\u{feff}---\r\ntags: [work]\r\n---\r\n\r\nTail.\r\n";
        let at = target.find("Tail.").unwrap();
        let plan = plan_insert_template(target, &rendered, at, 0).unwrap();
        // The template body (leading blank line included) keeps its own LF
        // bytes; the merged line uses the target's CRLF; every other byte is
        // the target's own.
        assert_eq!(
            applied(target, &plan),
            "\u{feff}---\r\ntags: [work]\r\ncompany: Acme\r\n---\r\n\r\n\nBody.\nTail.\r\n"
        );
    }
}
